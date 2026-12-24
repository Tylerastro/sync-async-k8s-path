/**
 * The metric tiles: throughput, failures and p95, and the two that name the bottleneck of what is on the canvas. The others
 * wait behind 更多. Every tile leads to one chart of ui/chart-defs.js or ui/k8s-extras.js. DOM-free.
 *
 * { chart, title, get(bucket), format?, unit?(bucket, config) -> small text after the figure, color, floor?,
 *   aside?(bucket) -> small text beside the title, tone?(bucket, config) -> 'bad' | 'warn' | null,
 *   says?(bucket) -> words in place of the figure, or null
 *   bridge?: seconds without a value that are still covered by the one before,
 *   over?: the figure is the average of so many seconds: one second alone jumps about,
 *   whole?(result) -> the figure once the run is over: the one the question goes on with }
 */
import { formatCompact, formatMs, formatNumber } from '../format.js';
import { charts } from '../registry.js';

const MOST = 8;
/** So many show without being asked for. */
export const MAIN = 5;
const n = formatNumber;

function share({ rps, failRps }) {
  const percent = failRps > 0 ? (100 * failRps) / (rps + failRps) : 0;
  return percent > 0 ? `占 ${n(percent, percent < 10 ? 1 : 0)}%` : '';
}
/** The average over the last seconds that have a value, or null. */
export function averageOf(buckets, { get, over }) {
  const values = buckets.slice(-over).map(get).filter((value) => value !== null && value !== undefined);
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
/** Processes that could each fill one core. */
const cores = (b) => Math.max(1, b.processes?.length ?? 1);

export const TILES = Object.freeze({
  rps: { chart: 'rps', title: '成功 RPS', get: (b) => b.rps, format: formatCompact, color: '--series', floor: 10, over: 5, whole: (result) => result.rps },
  failures: { chart: 'failures', title: '失敗', get: (b) => b.failRps, format: formatCompact, unit: () => '/秒', aside: share, color: '--bad', floor: 5, tone: (b) => (b.failRps > 0 ? 'bad' : null) },
  p50: { chart: 'latency', title: 'p50', get: (b) => b.p50WindowMs, format: formatMs, color: '--series', floor: 100 },
  p95: { chart: 'latency', title: 'p95', get: (b) => b.p95WindowMs, format: formatMs, color: '--series', floor: 100 },
  cpu: { chart: 'cpu', title: '靶機 CPU', get: (b) => b.cpuPct, unit: () => '%', color: '--series', floor: 120, tone: (b) => (b.cpuPct >= 95 * cores(b) ? 'warn' : null) },
  podcpu: { chart: 'podcpu', title: '最忙 Pod', get: (b) => charts.get('podcpu').series[0].get(b), unit: () => '% CPU', color: '--series', floor: 110 },

  // A probe takes up to its timeout to answer: a second without one says nothing new. How long it took to be refused is no latency.
  probe: { chart: 'probe', title: '/healthz', get: (b) => b.probe.maxMs, format: formatMs, says: (b) => (b.probe.failed > 0 && b.probe.ok === 0 ? '失敗' : null), bridge: 6, color: '--cyan', floor: 20, tone: (b) => (b.probe.failed > 0 ? 'bad' : null) },
  lag: { chart: 'lag', title: 'loop lag', get: (b) => b.loopLagMs, format: formatMs, color: '--async', floor: 20 },
  threads: { chart: 'threads', title: '等 thread', get: (b) => b.threadsQueued, unit: () => '個', color: '--sync', floor: 10, tone: (b) => (b.threadsQueued >= 1 ? 'warn' : null) },
  pool: { chart: 'pool', title: '等連線池', get: (b) => b.poolWaiting, unit: () => '個', color: '--violet', floor: 10, tone: (b) => (b.poolWaiting >= 1 ? 'warn' : null) },
  pods: { chart: 'pods', title: 'Ready Pod', get: (b) => b.podsReady, unit: (b) => `/ ${n(b.podsDesired)}`, color: '--ok', floor: 4, tone: (b) => (Math.round(b.podsReady) < Math.round(b.podsDesired) ? 'warn' : null) },
  pgbouncer: { chart: 'pgbouncer', title: '等 PgBouncer', get: (b) => b.pgbouncerWaiting, unit: () => '個', color: '--violet', floor: 20, tone: (b) => (b.pgbouncerWaiting >= 1 ? 'warn' : null) },
  hpa: { chart: 'hpa', title: 'HPA 看到的', get: (b) => (b.hpaCpuPct > 0 ? b.hpaCpuPct : null), unit: () => '% CPU', color: '--amber', floor: 100 },
  connections: { chart: 'connections', title: 'DB 連線', get: (b) => b.dbConnections, unit: (b, config) => `/ ${n(config.db.maxConnections)}`, color: '--violet', floor: 10, tone: (b, config) => (b.dbConnections >= 0.98 * config.db.maxConnections ? 'warn' : null) },
  memory: { chart: 'memory', title: '記憶體', get: (b) => b.memoryMiB, unit: () => 'MiB', color: '--ok', floor: 128, tone: (b) => (b.memoryDemandMiB > b.memoryMiB + 0.5 ? 'bad' : null) },
  users: { chart: 'users', title: 'users', get: (b) => b.users, color: '--ink', floor: 10 },
  attacker: { chart: 'attacker', title: 'Locust CPU', get: (b) => b.attackerCpuPct, unit: () => '%', color: '--ink', floor: 120, tone: (b, config) => (b.attackerCpuPct >= 95 * config.load.processes ? 'bad' : null) },
});

const ALWAYS = ['rps', 'failures', 'p95'];
/** Charts that those three lead to under another name. */
const COVERED = new Set(['rps', 'latency', 'failures', 'failtypes']);

/** What the question is about in the order of its author, or what the setup of the free build can run into first. */
function telling({ mission, topology, config }) {
  if (mission) return mission.charts.filter((id) => TILES[id] && !COVERED.has(id));
  const queue = config.endpoint.kind === 'sync' ? 'threads' : 'pool';
  if (topology === 'k8s') return ['podcpu', config.pgbouncer.enabled ? 'pgbouncer' : queue, 'pods', config.hpa.enabled ? 'hpa' : 'lag'];
  return ['cpu', queue, 'lag', 'memory'];
}

/**
 * [{ id, ...tile }] for a state, the first MAIN of them to be shown at once. A cluster looks at its busiest Pod, unless the
 * question is about all of them together.
 */
export function tilesFor(state) {
  const { mission, topology } = state;
  const together = mission ? !mission.charts.includes('podcpu') : topology !== 'k8s';
  const cpu = together ? 'cpu' : 'podcpu';
  const first = telling(state).filter((id) => id !== (together ? 'podcpu' : 'cpu')).slice(0, MOST - ALWAYS.length);
  const more = ['p50', ...(first.includes(cpu) ? [] : [cpu])];
  const two = first.slice(0, MAIN - ALWAYS.length);
  const ids = [...ALWAYS, ...two, ...more, ...first.slice(two.length)].slice(0, MOST);
  return ids.map((id) => ({ id, ...TILES[id], ...(id === 'failures' && topology === 'k8s' ? { chart: 'failtypes' } : {}) }));
}

/** Nothing to see in these while their component is not there. */
const NEEDS = { hpa: (config) => config.hpa.enabled, pgbouncer: (config) => config.pgbouncer.enabled };

/** Charts of the drawer: the ones a question lists, then whatever else a tile leads to; in free build the tiles come first. */
export function chartsFor(state) {
  const tiles = tilesFor(state).map((tile) => tile.chart);
  if (state.mission) return [...new Set([...state.mission.charts, ...tiles])];
  const all = [...charts.values()].filter(({ id, sandbox, when }) => sandbox && (!when || when(state)) && (!NEEDS[id] || NEEDS[id](state.config)));
  const ids = [...new Set([...tiles, ...all.map((chart) => chart.id)])];
  return ids.includes('failtypes') ? ids.filter((id) => id !== 'failures') : ids; // the same failures, by kind
}

/** Round gridline values below `top`: 0 is the axis itself. */
export function gridValues(top) {
  if (!(top > 0)) return [];
  const raw = top / 2.4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = (power < 10 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((k) => k * power).find((k) => k >= raw * 0.999); // 2.5 would read as 3
  const values = [];
  for (let v = step; v <= top * 0.97; v += step) values.push(Number(v.toPrecision(6)));
  return values;
}
