/**
 * Charts by id. A mission lists the ids it wants; the sandbox shows those with `sandbox: true` that pass `when`.
 *
 * { id, title, unit?, series: [{ label, color: '--css-variable', get(bucket) }], floor?: smallest top of the y axis,
 *   limit?(config) -> { value, label } drawn as a reference line, format?(value), sandbox?, when?(state) }
 * The first series is the one drawn again, dimmed, for the previous run.
 */
import { formatCompact, formatMs, formatNumber } from './format.js';
import { registerChart } from './registry.js';

const ENDPOINT = '--series';

registerChart({ id: 'rps', title: 'RPS', series: [{ label: '成功', color: ENDPOINT, get: (b) => b.rps }], floor: 10, format: formatCompact, sandbox: true });
registerChart({
  id: 'latency',
  title: '延遲',
  series: [{ label: 'p95', color: ENDPOINT, get: (b) => b.p95WindowMs }, { label: 'p50', color: '--muted', get: (b) => b.p50WindowMs }],
  floor: 100,
  format: formatMs,
  sandbox: true,
});
registerChart({ id: 'failures', title: '失敗', unit: '次/秒', series: [{ label: '失敗', color: '--bad', get: (b) => b.failRps }], floor: 5, format: formatCompact, sandbox: true });
registerChart({
  id: 'cpu',
  title: '靶機 CPU',
  unit: '%',
  series: [{ label: '每個 process 合計', color: ENDPOINT, get: (b) => b.cpuPct }],
  floor: 120,
  limit: () => ({ value: 100, label: '1 核' }),
  sandbox: true,
});
registerChart({
  id: 'probe',
  title: '/healthz 最慢一次',
  series: [{ label: '旁觀者', color: '--cyan', get: (b) => b.probe.maxMs }],
  floor: 20,
  format: formatMs,
});
registerChart({ id: 'lag', title: 'event loop lag', series: [{ label: '最久等待', color: '--async', get: (b) => b.loopLagMs }], floor: 20, format: formatMs, sandbox: true });
registerChart({
  id: 'threads',
  title: 'threadpool',
  series: [{ label: '排隊', color: '--sync', get: (b) => b.threadsQueued }, { label: '使用中', color: '--muted', get: (b) => b.threadsInUse }],
  floor: 10,
  sandbox: true,
});
registerChart({
  id: 'pool',
  title: '連線池',
  series: [{ label: '等待', color: '--violet', get: (b) => b.poolWaiting }, { label: '使用中', color: '--muted', get: (b) => b.poolInUse }],
  floor: 10,
  sandbox: true,
});
registerChart({
  id: 'connections',
  title: '資料庫連線',
  series: [{ label: '已開', color: '--violet', get: (b) => b.dbConnections }],
  floor: 10,
  limit: (config) => ({ value: config.db.maxConnections, label: 'max' }),
  sandbox: true,
});
registerChart({
  id: 'memory',
  title: '記憶體',
  unit: 'MiB',
  series: [{ label: '使用', color: '--ok', get: (b) => b.memoryMiB }],
  floor: 128,
  limit: (config) => ({ value: config.memory.limitMiB, label: '上限' }),
  sandbox: true,
});
registerChart({ id: 'users', title: 'users', series: [{ label: '在線', color: '--ink', get: (b) => b.users }], floor: 10, sandbox: true });
registerChart({
  id: 'attacker',
  title: '攻擊機 CPU',
  unit: '%',
  series: [{ label: 'Locust', color: '--ink', get: (b) => b.attackerCpuPct }],
  floor: 120,
  limit: () => ({ value: 100, label: '1 核' }),
  sandbox: true,
});

export const defaultFormat = (value) => formatNumber(value);
