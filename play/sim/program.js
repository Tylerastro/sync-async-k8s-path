/**
 * Request programs. A program is what the learner writes inside the endpoint, as an ordered list of blocks:
 *   { type: 'cpu', ms }                                CPU on the interpreter (holds the GIL)
 *   { type: 'awaitIO', ms }                            await asyncio.sleep(...): yields the event loop
 *   { type: 'blockingIO', ms }                         time.sleep(...): blocks the calling thread
 *   { type: 'db', holdMs, cpuMs?, rows? }              one transaction: hold the connection holdMs, fetch `rows`
 *                                                      rows, spend cpuMs turning them into objects
 *                                                      (cpuMs null = the layer preset raw / core / orm)
 * compileProgram() turns it into the micro-operations that Process executes.
 */
import { MODEL } from './calibration.js';

export const OP = Object.freeze({
  CPU: 1, // ms of CPU, keeps the current thread
  BLOCK: 2, // ms of wall time without CPU, keeps the current thread
  AWAIT: 3, // ms of wall time, gives the event loop back (a thread just waits)
  POOL_GET: 4,
  TX_BEGIN: 5,
  DB: 6, // one round trip of `ms` on the held connection
  TX_END: 7,
  POOL_PUT: 8,
  THREAD_GET: 9,
  TO_THREAD: 10,
  TO_LOOP: 11,
  THREAD_PUT: 12,
  RESPOND: 13,
  HOP: 14, // back to the end of the event loop's ready queue (callback first, task step on the next pass)
});

/** CPU to turn `rows` rows into Python objects with the given layer. */
export function rowCpuMs(layer, rows = MODEL.referenceRows) {
  return (MODEL.rowCpuMs[layer] * rows) / MODEL.referenceRows;
}

function pushCpu(ops, ms) {
  const last = ops[ops.length - 1];
  if (last && last.op === OP.CPU) last.ms += ms;
  else ops.push({ op: OP.CPU, ms });
}

/** The event loop first runs the I/O callback, and only on a later pass the task that was waiting for it. */
function pushWake(ops, onLoop) {
  if (!onLoop) return;
  pushCpu(ops, MODEL.loopCallbackCpuMs);
  ops.push({ op: OP.HOP });
}

function pushBlock(ops, block, layer, onLoop) {
  switch (block.type) {
    case 'cpu':
      pushCpu(ops, block.ms);
      return 0;
    case 'awaitIO':
      ops.push({ op: OP.AWAIT, ms: block.ms });
      pushWake(ops, onLoop);
      pushCpu(ops, MODEL.resumeCpuMs);
      return 0;
    case 'blockingIO':
      ops.push({ op: OP.BLOCK, ms: block.ms });
      pushCpu(ops, MODEL.resumeCpuMs);
      return 0;
    case 'db': {
      const step = MODEL.dbStepCpuMs;
      const rtt = MODEL.dbRoundTripMs;
      const rows = block.rows ?? MODEL.referenceRows;
      ops.push({ op: OP.POOL_GET });
      pushCpu(ops, step);
      ops.push({ op: OP.TX_BEGIN }, { op: OP.DB, ms: rtt });
      pushWake(ops, onLoop);
      if (block.holdMs > 0) {
        pushCpu(ops, step);
        ops.push({ op: OP.DB, ms: block.holdMs + rtt });
        pushWake(ops, onLoop);
      }
      pushCpu(ops, step);
      ops.push({ op: OP.DB, ms: rtt + (MODEL.queryMs * rows) / MODEL.referenceRows });
      pushWake(ops, onLoop);
      pushCpu(ops, step + (block.cpuMs ?? rowCpuMs(layer, rows)));
      ops.push({ op: OP.DB, ms: rtt }); // ROLLBACK / COMMIT
      pushWake(ops, onLoop);
      pushCpu(ops, step);
      ops.push({ op: OP.TX_END }, { op: OP.POOL_PUT });
      return rows;
    }
    default:
      throw new Error(`unknown block type: ${block.type}`);
  }
}

/**
 * @param {{kind: 'async'|'sync', program: object[]}} endpoint
 * @param {'raw'|'core'|'orm'} layer
 * @returns {{op: number, ms?: number}[]}
 */
export function compileProgram(endpoint, layer) {
  const ops = [];
  const { kind, program } = endpoint;
  pushCpu(ops, MODEL.httpCpuMs);
  if (program.length > 0) {
    ops.push({ op: OP.HOP });
    pushCpu(ops, MODEL.handlerCpuMs);
  }
  let rows = 0;
  if (kind === 'sync') {
    ops.push({ op: OP.THREAD_GET });
    pushCpu(ops, MODEL.threadDispatchCpuMs);
    ops.push({ op: OP.TO_THREAD });
    pushCpu(ops, MODEL.threadWakeCpuMs);
    for (const block of program) rows += pushBlock(ops, block, layer, kind === 'async');
    ops.push({ op: OP.TO_LOOP });
    pushWake(ops, true);
    ops.push({ op: OP.THREAD_PUT });
    // FastAPI validates the return value of a `def` endpoint in the threadpool again.
    ops.push({ op: OP.THREAD_GET });
    pushCpu(ops, MODEL.threadDispatchCpuMs);
    ops.push({ op: OP.TO_THREAD });
    pushCpu(ops, MODEL.threadWakeCpuMs);
    ops.push({ op: OP.TO_LOOP });
    pushWake(ops, true);
    ops.push({ op: OP.THREAD_PUT });
  } else {
    for (const block of program) rows += pushBlock(ops, block, layer, kind === 'async');
  }
  pushCpu(ops, (MODEL.responseCpuMs * rows) / MODEL.referenceRows);
  ops.push({ op: OP.RESPOND });
  return ops;
}

/** Ops that finish a request with an HTTP 500 from inside the event loop. */
export const ERROR_OPS = Object.freeze([
  { op: OP.CPU, ms: MODEL.errorCpuMs },
  { op: OP.RESPOND },
]);
export const ERROR_OPS_FROM_THREAD = Object.freeze([
  { op: OP.CPU, ms: MODEL.errorCpuMs },
  { op: OP.TO_LOOP },
  { op: OP.THREAD_PUT },
  { op: OP.CPU, ms: MODEL.httpCpuMs },
  { op: OP.RESPOND },
]);
