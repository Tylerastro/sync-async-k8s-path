/**
 * One uvicorn worker: one Python process = one event loop + one threadpool + one connection pool per engine,
 * all sharing one interpreter core.
 */
import { Core } from './cpu.js';
import { ConnectionPool } from './database.js';
import { Fifo, PassQueue } from './scheduler.js';
import { MODEL } from './calibration.js';
import { ERROR_OPS, ERROR_OPS_FROM_THREAD, OP } from './program.js';

/** Request stages reported by snapshot(). */
export const STAGE = Object.freeze({
  NET_IN: 'net_in',
  LOOP_QUEUE: 'loop_queue', // ready, waiting for the event loop
  THREAD_QUEUE: 'thread_queue', // waiting for a threadpool token
  CPU_QUEUE: 'cpu_queue', // has a thread, waiting for the GIL
  CPU: 'cpu', // running Python
  BLOCKING: 'blocking', // blocking call: holds its thread (or the whole event loop)
  AWAITING: 'awaiting', // suspended on a non-database await
  POOL_QUEUE: 'pool_queue', // waiting for a pool connection
  DB: 'db', // holding a connection, PostgreSQL working
  TX_QUEUE: 'tx_queue', // holding a client connection, waiting for a pooler's server connection
  NET_OUT: 'net_out',
});

export class Process {
  /**
   * @param {object} o
   * @param {import('./scheduler.js').Scheduler} o.sched
   * @param {string} o.id
   * @param {object} o.config   normalized sim config (server / pool sections are read)
   * @param {object} o.backend  Postgres or a pooler with the same interface
   * @param {import('./container.js').Container} o.container
   * @param {(req: object, status: string) => void} o.onRespond
   */
  constructor({ sched, id, config, backend, container, onRespond }) {
    this.sched = sched;
    this.id = id;
    this.container = container;
    this.onRespond = onRespond;
    this.alive = true;
    this.accepting = true;
    /** Bumped to drop every keep-alive connection at once. */
    this.connectionEpoch = 0;
    this.connections = 0;
    this.inflight = new Set();
    this.syncInflight = 0;
    this.completed = 0;
    this.core = new Core(sched, {
      quota: container.quota,
      sliceMs: MODEL.gilSwitchMs,
      coldMs: container.env.coldStartCpuMs,
      coldTauMs: container.env.coldStartTauMs,
    });

    this.lastGcAt = 0;

    this.loopQueue = container.env.asyncio ? new PassQueue() : new Fifo();
    this.loopBusy = false;
    this.loopCurrent = null;
    this.lagSum = 0;
    this.lagCount = 0;
    this.lagMax = 0;

    this.threads = config.server.threadpool;
    this.threadsInUse = 0;
    this.threadWaiters = new Fifo();

    this.prewarmPools = config.pool.prewarm;
    this.pools = {};
    for (const kind of config.pool.engines === 1 ? ['shared'] : ['async', 'sync']) {
      this.pools[kind] = new ConnectionPool(sched, {
        size: config.pool.size,
        maxOverflow: config.pool.maxOverflow,
        timeoutMs: config.pool.timeoutMs,
        backend,
        onGrant: (req) => this._granted(req),
        onTimeout: (req) => this._fail(req, 'http_500_pool_timeout'),
        onWake: kind === 'sync' || !container.env.asyncio ? null : (req) => this._resume(req, false),
      });
    }
    this.backend = backend;

    this._resume = this._resume.bind(this);
    this._cpuStart = this._cpuStart.bind(this);
    this._stepDone = this._stepDone.bind(this);
    this._granted = this._granted.bind(this);
    this._txGranted = this._txGranted.bind(this);
  }

  /** app/main.py lifespan: fill both pools. False = the process exits during startup. */
  boot() {
    if (!this.prewarmPools) return true;
    return Object.values(this.pools).every((pool) => pool.prewarm());
  }

  poolFor(kind) {
    return this.pools.shared ?? this.pools[kind];
  }

  /** Live knobs that a running process can take without a restart. */
  reconfigure(config) {
    if (this.threads !== config.server.threadpool) {
      this.threads = config.server.threadpool;
      this._wakeThreadWaiters();
    }
    for (const pool of Object.values(this.pools)) {
      pool.setTimeoutMs(config.pool.timeoutMs);
      if (pool.size !== config.pool.size || pool.maxOverflow !== config.pool.maxOverflow) {
        pool.resize(config.pool.size, config.pool.maxOverflow, this.prewarmPools);
      }
    }
  }

  /** CPU cost multiplier: bookkeeping per in-flight request, and paging once memory is over the limit. */
  cpuFactor() {
    const sync = MODEL.syncInflightCpuFactor * this.syncInflight;
    const async = this.container.env.inflightCpuFactor * (this.inflight.size - this.syncInflight);
    return (1 + (sync + async) / 1000) * this.container.pagingFactor * this.container.env.cpuScale;
  }

  /** CPU that is not part of the request's own program: accepting its connection, garbage collection. */
  _extraCpuMs(req) {
    let ms = 0;
    if (req.newConnection) {
      req.newConnection = false;
      ms += MODEL.connectionCpuMs;
    }
    if (this.core.busyMs - this.lastGcAt >= MODEL.gcEveryCpuMs) {
      this.lastGcAt = this.core.busyMs;
      ms += this.container.env.gcPauseMs;
    }
    return ms;
  }

  memoryDemandMiB() {
    const asyncInflight = this.inflight.size - this.syncInflight;
    const load =
      this.connections * MODEL.connectionMiB +
      asyncInflight * MODEL.asyncInflightMiB +
      this.syncInflight * MODEL.syncInflightMiB;
    return MODEL.processBaseMiB + load * this.container.env.loadMemoryScale;
  }

  /** Age of the oldest item still waiting for the event loop, i.e. how long the loop has been stuck. */
  currentLagMs() {
    const head = this.loopQueue.peek();
    return head ? this.sched.now - head.readyAt : 0;
  }

  // ---- requests ----------------------------------------------------------------------------------------------

  /**
   * A request arrived on the socket. `req` needs: id, kind, ops (from compileProgram). With onDone(status) the
   * answer goes there instead of to the load generator, which is how a topology sends its own health probes.
   * onDone never fires when the process dies first.
   */
  receive(req) {
    req.process = this;
    req.pc = 0;
    req.onThread = false;
    req.status = 'ok';
    this.inflight.add(req);
    if (req.kind === 'sync') this.syncInflight++;
    this._toLoop(req, true);
  }

  /** Stop the process. Every in-flight request is dropped; the caller decides what the clients see. */
  kill() {
    const dropped = [...this.inflight];
    this.alive = false;
    this.accepting = false;
    this.connectionEpoch++;
    this.connections = 0;
    this.core.dead = true;
    for (const pool of Object.values(this.pools)) pool.close();
    for (const req of dropped) {
      if (req.inTransaction) this.backend.end(req);
      req.inTransaction = false;
    }
    this.inflight.clear();
    this.syncInflight = 0;
    this.threadsInUse = 0;
    this.loopQueue.clear();
    this.threadWaiters.clear();
    this.loopBusy = false;
    this.loopCurrent = null;
    return dropped;
  }

  _stage(req, stage, ms) {
    req.stage = stage;
    req.stageAt = this.sched.now;
    req.stageMs = ms;
  }

  /** io: a socket or timer made it ready, as opposed to code that already runs. */
  _toLoop(req, io = false) {
    this._stage(req, STAGE.LOOP_QUEUE);
    req.readyAt = this.sched.now;
    this.loopQueue.push(req, io);
    if (!this.loopBusy) this._pumpLoop();
  }

  _pumpLoop() {
    while (!this.loopBusy && this.loopQueue.length > 0) {
      const req = this.loopQueue.shift();
      const lag = this.sched.now - req.readyAt;
      this.lagSum += lag;
      this.lagCount++;
      if (lag > this.lagMax) this.lagMax = lag;
      this.loopBusy = true;
      this.loopCurrent = req;
      this._run(req);
    }
  }

  /** The current request gives the event loop back. */
  _yieldLoop() {
    this.loopBusy = false;
    this.loopCurrent = null;
  }

  /** Whatever the request was waiting for is ready: continue on its thread, or queue for the event loop. */
  _resume(req, io = true) {
    if (!this.alive) return;
    if (req.onThread) this._run(req);
    else this._toLoop(req, io);
  }

  _granted(req, io = true) {
    req.pc++;
    this._resume(req, io);
  }

  _txGranted(req) {
    req.inTransaction = true;
    this._granted(req);
  }

  _cpuStart(req) {
    this._stage(req, STAGE.CPU, req.ops[req.pc].ms);
  }

  /** A CPU or blocking op finished; the request still owns its thread / the event loop. */
  _stepDone(req) {
    if (!this.alive) return;
    req.pc++;
    this._run(req);
    if (!this.loopBusy) this._pumpLoop();
  }

  _waited(req) {
    req.process._granted(req);
  }

  _fail(req, status) {
    if (!this.alive) return;
    req.status = status;
    req.ops = req.onThread ? ERROR_OPS_FROM_THREAD : ERROR_OPS;
    req.pc = 0;
    this._resume(req);
  }

  _wakeThreadWaiters() {
    while (this.threadWaiters.length > 0 && this.threadsInUse < this.threads) {
      this.threadsInUse++;
      this._granted(this.threadWaiters.shift(), false);
    }
  }

  /** Execute ops until the request has to wait for something. */
  _run(req) {
    for (;;) {
      const op = req.ops[req.pc];
      switch (op.op) {
        case OP.CPU:
          this._stage(req, STAGE.CPU_QUEUE);
          this.core.submit((op.ms + this._extraCpuMs(req)) * this.cpuFactor(), this._stepDone, req, this._cpuStart);
          return;
        case OP.BLOCK:
          this._stage(req, STAGE.BLOCKING, op.ms);
          this.sched.at(this.sched.now + op.ms, this._stepDone, req);
          return;
        case OP.AWAIT:
          this._stage(req, STAGE.AWAITING, op.ms);
          this.sched.at(this.sched.now + op.ms, this._waited, req);
          if (!req.onThread) this._yieldLoop();
          return;
        case OP.DB:
          this._stage(req, STAGE.DB, op.ms);
          this.backend.exec(req, op.ms, this._waited, req);
          if (!req.onThread) this._yieldLoop();
          return;
        case OP.POOL_GET: {
          const result = this.poolFor(req.kind).acquire(req);
          if (result === 'refused' || result === 'timeout') {
            req.status = result === 'refused' ? 'http_500_db_refused' : 'http_500_pool_timeout';
            req.ops = req.onThread ? ERROR_OPS_FROM_THREAD : ERROR_OPS;
            req.pc = 0;
            continue;
          }
          if (result === 'wait') {
            this._stage(req, STAGE.POOL_QUEUE);
            if (!req.onThread) this._yieldLoop();
            return;
          }
          break;
        }
        case OP.TX_BEGIN:
          if (!this.backend.begin(req, this._txGranted)) {
            this._stage(req, STAGE.TX_QUEUE);
            if (!req.onThread) this._yieldLoop();
            return;
          }
          req.inTransaction = true;
          break;
        case OP.TX_END:
          req.inTransaction = false;
          this.backend.end(req);
          break;
        case OP.POOL_PUT:
          this.poolFor(req.kind).release();
          break;
        case OP.THREAD_GET:
          if (this.threadsInUse >= this.threads || this.threadWaiters.length > 0) {
            this._stage(req, STAGE.THREAD_QUEUE);
            this.threadWaiters.push(req);
            this._yieldLoop();
            return;
          }
          this.threadsInUse++;
          break;
        case OP.TO_THREAD:
          // The loop moves on; the request continues on its own thread and competes for the GIL.
          req.onThread = true;
          this._yieldLoop();
          break;
        case OP.TO_LOOP:
          req.onThread = false;
          req.pc++;
          this._toLoop(req);
          return;
        case OP.HOP:
          this._yieldLoop();
          req.pc++;
          this._toLoop(req);
          return;
        case OP.THREAD_PUT:
          this.threadsInUse--;
          this._wakeThreadWaiters();
          break;
        case OP.RESPOND:
          this._yieldLoop();
          this.inflight.delete(req);
          if (req.kind === 'sync') this.syncInflight--;
          this.completed++;
          this._stage(req, STAGE.NET_OUT, MODEL.networkMs);
          this.onRespond(req, req.status);
          return;
        default:
          throw new Error(`unknown op ${op.op}`);
      }
      req.pc++;
    }
  }
}
