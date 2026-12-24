/**
 * The inside of one uvicorn worker process: event loop, threadpool and connection pool, and who waits in front of each.
 * Used by the app container and by Pods.
 *
 *   loopState(view, process), poolOf(view, process), idlePoolOf(view, process)
 *   processFigures(view, process, prefix)             a figure for every part, with its block
 *   processRow(view, process, label)                  the same as one figure
 */
import { formatMs, formatNumber } from '../format.js';
import { levelOf, percent, worst } from '../canvas/gauge.js';

/** The pool the current kind of endpoint uses, or null in a mission without a database. */
export function poolOf(view, process) {
  if (!view.usesDatabase) return null;
  return process.pools.find((p) => p.kind === view.config.endpoint.kind) ?? process.pools[0];
}

/** The pool of the other engine, if there is one: nobody borrows from it, but its connections are open all the same. */
export function idlePoolOf(view, process) {
  const used = poolOf(view, process);
  return used ? process.pools.find((p) => p !== used) ?? null : null;
}

/** 'blocked' a blocking call holds the loop, 'strain' requests queue for it and it never rests, 'busy' or 'calm'. */
export function loopState(view, process) {
  const { loop } = process;
  const { t } = view.snapshot;
  const stuck = view.memo(`stuck-${process.id}`, () => ({ at: -Infinity }));
  if (loop.blocked && loop.lagMs > 60) stuck.at = t;
  // Between two blocking calls there is a moment of real work. It is too short to mean anything, and would flicker.
  if (t - stuck.at < 200 && stuck.at <= t) return 'blocked';
  if (loop.queued > 8 && view.cpuOf(process.id) >= 85) return 'strain';
  if (view.snapshot.t > 0 && (loop.busy || view.cpuOf(process.id) > 3)) return 'busy';
  return 'calm';
}

const LOOP_TEXT = { blocked: '卡住了', strain: '忙不過來', busy: '運轉中', calm: '閒著' };

/** Queue of the thing a request waits for: how many, out of the whole process and not the sample. */
const waitingFor = (view, process) => ({ loop: process.loop.queued, threads: process.threads.queued, pool: poolOf(view, process)?.waiting ?? 0 });

/** A whole process in one line, for a container with several of them. */
export function processRow(view, process, label) {
  const state = loopState(view, process);
  const crowd = Object.values(waitingFor(view, process)).reduce((a, b) => a + b, 0);
  const share = view.cpuOf(process.id) / 100;
  return {
    label, value: `${LOOP_TEXT[state]}${crowd > 0 ? `，排隊 ${formatNumber(crowd)}` : ''}`, share, tone: state === 'blocked' ? 'bad' : state === 'strain' || crowd > 5 ? 'warn' : 'async',
    gauge: { value: state === 'blocked' ? '卡住' : percent(share), more: crowd > 0 ? `排隊 ${formatNumber(crowd)}` : '', level: state === 'blocked' ? 'full' : state === 'strain' ? worst(['warn', levelOf(share)]) : levelOf(share, { waiting: crowd > 5 ? crowd : 0, queues: true }) },
  };
}

/** For the inspector and the flat view. */
export function processFigures(view, process, prefix = '') {
  const sync = view.config.endpoint.kind === 'sync';
  const pool = poolOf(view, process);
  const crowd = waitingFor(view, process);
  const state = loopState(view, process);
  const lag = state === 'blocked' ? process.loop.lagMs : view.lagOf(process.id);
  const queued = (n) => (n > 0 ? `，排隊 ${formatNumber(n)}` : '');
  const busy = view.cpuOf(process.id) / 100;
  const loop = state === 'blocked'
    ? { value: '卡住', more: formatMs(lag), level: 'full' }
    : { value: percent(busy), more: lag < 1 ? '' : `等 ${formatMs(lag)}`, level: state === 'strain' ? worst(['warn', levelOf(busy)]) : levelOf(busy) };
  const threads = sync
    ? { value: percent(process.threads.inUse / process.threads.total), more: `${formatNumber(process.threads.inUse)} / ${formatNumber(process.threads.total)}${queued(crowd.threads)}`, level: levelOf(process.threads.inUse / process.threads.total, { waiting: crowd.threads, queues: true }) }
    : { value: '—', more: '沒人用', level: 'off' };
  const rows = [
    { gauge: loop, label: `${prefix}event loop`, value: `${LOOP_TEXT[state]}${lag < 1 ? '' : state === 'blocked' ? ` ${formatMs(lag)}` : `，等 ${formatMs(lag)}`}${queued(crowd.loop)}`, share: view.cpuOf(process.id) / 100, tone: state === 'blocked' ? 'bad' : state === 'strain' ? 'warn' : 'async', brief: { label: `${prefix}loop`, value: crowd.loop > 0 && state !== 'blocked' ? `排隊 ${formatNumber(crowd.loop)}` : LOOP_TEXT[state] } },
    { gauge: threads, label: `${prefix}threadpool`, value: sync ? `${formatNumber(process.threads.inUse)} / ${formatNumber(process.threads.total)}${queued(crowd.threads)}` : '沒人用', share: sync ? process.threads.inUse / process.threads.total : 0, tone: crowd.threads > 0 ? 'warn' : 'sync', brief: { label: `${prefix}thread`, value: sync ? (crowd.threads > 0 ? `排隊 ${formatNumber(crowd.threads)}` : `${formatNumber(process.threads.inUse)} / ${formatNumber(process.threads.total)}`) : '沒人用' }, minor: !sync },
  ];
  if (pool) {
    const total = pool.size + pool.maxOverflow;
    rows.push({ gauge: { value: percent(total > 0 ? pool.inUse / total : 0), more: `${formatNumber(pool.inUse)} / ${formatNumber(total)}${queued(crowd.pool)}`, level: levelOf(total > 0 ? pool.inUse / total : 0, { waiting: crowd.pool, queues: true }) }, label: `${prefix}連線池`, value: `${formatNumber(pool.inUse)} / ${formatNumber(total)}${queued(crowd.pool)}`, share: total > 0 ? pool.inUse / total : 0, tone: crowd.pool > 0 ? 'warn' : 'db', brief: { label: `${prefix}池`, value: crowd.pool > 0 ? `排隊 ${formatNumber(crowd.pool)}` : `${formatNumber(pool.inUse)} / ${formatNumber(total)}` } });
    const idle = idlePoolOf(view, process);
    if (idle?.open > 0) rows.push({ label: `${prefix}${idle.kind === 'sync' ? '`def`' : '`async def`'} 用的池`.replaceAll('`', ''), value: `開著 ${formatNumber(idle.open)}，沒人借`, tone: 'off' });
  }
  return rows;
}
