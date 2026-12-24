/**
 * The numbers of the calibration table in the 模型假設 panel: which 實測 number each lab run is held against, and how to
 * read the same number from a simulated run. The simulated side takes about half a minute to compute, so the page reads
 * it from calibration-table.js; `node play/sim/write-calibration-table.js` rewrites that file and a test keeps it fresh.
 */
import { MEASURED, MODEL_GAPS } from './calibration.js';
import { SCENARIOS } from './scenarios.js';
import { runScenario } from './sim.js';
import { C3_WINDOWS, K8S_MEASURED, K8S_MODEL_GAPS, K8S_SCENARIOS, runK8sScenario } from './k8s/index.js';

export const REPORT_SEEDS = [1, 2, 3];

const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const during = (from, to) => (r) => average(r.buckets.filter((b) => b.t > from && b.t <= to).map((b) => b.rps));

const DB_LABEL = { async: 'async def', sync: 'def' };
/** Names of the runs, in the words of the missions. */
const LABELS = [
  [/^a1_users(\d+)$/, (n) => `${n} users`],
  [/^a2_http$/, () => 'HttpUser'],
  [/^a2_fast$/, () => 'FastHttpUser'],
  [/^a2_fast_p4$/, () => 'FastHttpUser × 4 個 process'],
  [/^a3_async_sleep$/, () => 'await asyncio.sleep(1)'],
  [/^a3_sync_sleep$/, () => 'async def 裡的 time.sleep(1)'],
  [/^a3_cpu$/, () => 'async def 裡的 fib(30)'],
  [/^a4_(\w+)_u(\d+)$/, (kind, n) => `${DB_LABEL[kind]}，${n} 併發`],
  [/^a5_(\w+)_pool(\d+)$/, (kind, n) => `${DB_LABEL[kind]}，pool ${n}`],
  [/^a6_(\w+)_tp(\d+)$/, (kind, n) => `${DB_LABEL[kind]}，threadpool ${n}`],
  [/^a7_(\w+)_(\w+)$/, (kind, layer) => `${DB_LABEL[kind]}，${{ raw: 'raw driver', core: 'Core', orm: 'ORM' }[layer]}`],
  [/^a8_(\w+)$/, (kind) => `${DB_LABEL[kind]}，10 → 5,000 users`],
  [/^b1_(\w+)$/, (kind) => DB_LABEL[kind]],
  [/^b2_(\w+)_cpu(\d+)$/, (kind, limit) => `${DB_LABEL[kind]}，limit ${limit === '05' ? '0.5' : limit} 核`],
  [/^b3_liveness$/, () => '有 liveness'],
  [/^b3_no_liveness$/, () => '沒有 liveness'],
  [/^b4_rolling$/, () => 'RollingUpdate + preStop'],
  [/^b4_rolling_no_prestop$/, () => 'RollingUpdate，沒有 preStop'],
  [/^b4_recreate$/, () => 'Recreate'],
  [/^b4_deadlock$/, () => 'pool 50 + maxSurge 1'],
  [/^c1_pods(\d)$/, (n) => `${n} 個 Pod`],
  [/^c1_workers(\d)$/, (n) => `1 個 Pod × ${n} workers`],
  [/^c1_overflow$/, () => '4 個 Pod，pool 30'],
  [/^c1_stuck_workers2$/, () => '卡住：1 個 Pod × 2 workers'],
  [/^c1_stuck_pods2$/, () => '卡住：2 個 Pod'],
  [/^c2_q_direct$/, () => '短交易，直連'],
  [/^c2_q_pgb20$/, () => '短交易，PgBouncer 20'],
  [/^c2_q_pgb20_pool50$/, () => '短交易，PgBouncer 20、pool 50'],
  [/^c2_s_direct$/, () => '100 ms 交易，直連'],
  [/^c2_s_pgb(\d+)$/, (n) => `100 ms 交易，PgBouncer ${n}`],
  [/^c3_fixed(\d)$/, (n) => `固定 ${n} 個 Pod`],
  [/^c3_hpa$/, () => 'HPA，1 到 4 個 Pod'],
  [/^c3_hpa_pool5$/, () => 'HPA，pool 5'],
];

function labelOf(id) {
  for (const [pattern, text] of LABELS) {
    const match = pattern.exec(id);
    if (match) return text(...match.slice(1));
  }
  throw new Error(`no label for ${id}`);
}

/** [{ key, what, measured, read(result) }] of one run. `measured` is a number, or an array of repeated runs. `what` names the number when it is not the RPS of the whole run. */
function numbersOf(id) {
  const k8s = K8S_MEASURED[id];
  if (!k8s) {
    const { rps, peakOkRps } = MEASURED[id];
    return rps ? [{ key: 'rps', what: '', measured: rps, read: (r) => r.rps }] : [{ key: 'peak', what: '最高成功 RPS', measured: peakOkRps, read: (r) => r.peakOkRps }];
  }
  if (k8s.okRpsAt) {
    return C3_WINDOWS.map(([from, to], i) => ({ key: `step${i + 1}`, what: `${i + 1},000 users`, measured: k8s.okRpsAt[i], read: during(from, to) }));
  }
  const numbers = [];
  const rps = k8s.rps ?? k8s.rpsRuns; // two runs whose mean the README does not state stay two numbers
  if (rps) numbers.push({ key: 'rps', what: '', measured: rps, read: (r) => r.rps });
  if (k8s.okRpsBefore) numbers.push({ key: 'before', what: '換版前', measured: k8s.okRpsBefore, read: during(10, 30) });
  if (k8s.okRps) numbers.push({ key: 'okRps', what: '換版卡住時', measured: k8s.okRps, read: during(30, 120) });
  if (k8s.sent) {
    numbers.push({ key: 'ok', what: '主端點成功次數', unit: '次', measured: k8s.ok, read: (r) => r.requests - r.failures });
  }
  if (id.startsWith('b4_') && k8s.failures > 0) numbers.push({ key: 'failures', what: '失敗次數', unit: '次', measured: k8s.failures, read: (r) => r.failures });
  return numbers;
}

/** Every compared number: { id, lab, label, key, what, unit?, measured, source, gaps, read }. */
export const REPORT_ROWS = [...Object.keys(SCENARIOS), ...Object.keys(K8S_SCENARIOS)].flatMap((id) => numbersOf(id).map((number) => ({
  id,
  lab: id.split('_')[0].toUpperCase(),
  label: labelOf(id),
  source: (MEASURED[id] ?? K8S_MEASURED[id]).source,
  gaps: [...MODEL_GAPS, ...K8S_MODEL_GAPS].filter((gap) => gap.runs.includes(id)).map((gap) => gap.text),
  ...number,
})));

/** Simulate one run per seed. Returns { '<id>.<key>': [value per seed] }. */
export function simulateReport(id, seeds = REPORT_SEEDS) {
  const phaseA = SCENARIOS[id];
  const { config, seconds, timeline } = phaseA ?? K8S_SCENARIOS[id];
  const results = seeds.map((seed) => (phaseA ? runScenario : runK8sScenario)(config, seconds, { seed, timeline }));
  return Object.fromEntries(REPORT_ROWS.filter((row) => row.id === id).map((row) => [`${id}.${row.key}`, results.map((r) => Number(row.read(r).toPrecision(4)))]));
}
