/**
 * Missions are data plus two pure functions. defineMission() rejects a malformed one at import time; missions.test.js
 * runs every registered mission headless and asserts what it claims.
 *
 * @typedef {object} Run
 * @property {string} id          unique within the mission; key in `results`
 * @property {string} label       short name of the round, e.g. 'def，threadpool 160'
 * @property {string} task        what the learner does to get here (rich text)
 * @property {string} watch       what to look at while it runs (rich text)
 * @property {object} config      partial simulator config
 * @property {number} seconds     simulated length
 * @property {string} [scenarioId]  lab run it reproduces, set by labRun() and k8sRun()
 * @property {string[]} learner   knob keys the learner must change; every other knob is set for them. The first run
 *                                needs none. Ignored where the previous run already had the value.
 * @property {object|null} measured  實測 numbers with `source`, or null when the labs have no such run. An array holds
 *                                the single repeated runs
 * @property {string[]} [gaps]    known differences between model and lab, shown next to the comparison
 * @property {object[]} [timeline]  [{ t, patch? | action?, learner?, prompt? }], see ui/runner.js
 * @property {boolean} [free]     the learner chooses what to change, starting from the round before. `config` is then one
 *                                repair that works: the tests run it and 看一種解法 sets it
 * @property {{key: string, min?: number, max?: number, label?: string}[]} [goal]  what a free round has to reach, keys of METRICS
 * @property {{patch: object, why: string}[]} [decoys]  changes of a free round that do not help, and why (rich text).
 *                                Whoever changed nothing but the knobs of one `patch` gets its `why`
 *
 * @typedef {object} Mission
 * @property {string} id  @property {number} chapter  @property {string} lab  @property {string} title
 * @property {string} [topology]  default 'compose'; a name from ui/topologies.js
 * @property {'diagnose'} [kind]  a diagnosis: the card shows `signs` and does not name the bottleneck, the first round shows the
 *                                system as it is and the last one is `free`. Its `focus` lists every knob on offer, also those
 *                                that do not help
 * @property {{key: string, label?: string, of?: number}[]} [signs]  what a dashboard would show: 實測 numbers of the first round, keys of
 *                                METRICS; `of` is what the number is out of (3 of 4 Pods)
 * @property {string} brief       what the mission shows, said plainly (rich text). A diagnosis says what to do and leaves the
 *                                bottleneck to be found. Nothing is asked: the course asks, in its 「先押注」
 * @property {{id: string, text: string}[]} options  the results the rounds can come to. Of a diagnosis: the bottlenecks, and the
 *                                reveal names the one that is `answer`
 * @property {string} answer      option id: what the lab measured
 * @property {string[]} focus     knob keys shown first in the control panel
 * @property {string[]} charts    chart ids, see ui/chart-defs.js
 * @property {string} [formula]   live equation above the stage, an id of ui/formulas.js; default: none
 * @property {object[]} [palette] handler blocks offered on the stage; default: one of each kind; [] hides them
 * @property {{key: string, label?: string, runs?: string[]}[]} compare  tables of the 模擬 / 實測 comparison, keys of
 *                                METRICS; `runs` limits one to the rounds where the number means something
 * @property {Run[]} runs
 * @property {(results: Record<string, object>) => {ok: boolean, text: string}[]} check  claims, judged on the results
 * @property {(results: Record<string, object>) => string|null} outcome  option id the simulation supports
 * @property {string[]} explain   paragraphs of the reveal (rich text)
 * @property {string[]} [hedges]  limits of the measurement itself
 * @property {object} [closing]   table at the end of a chapter: { title, source, rows: [{ see, who, knob, proof, setup? }] };
 *                                `setup` is a config the learner can take to the sandbox
 * @property {string[]} terms     words of glossary.js the learner meets here, explained on request
 * @property {{chapter: string, labs: string[]}} links  repo-relative paths
 *
 * Rich text: `code` and **strong**, nothing else.
 */
import { gapsFor, SCENARIOS } from '../sim/index.js';
import { GLOSSARY } from './glossary.js';

/** The first second of a run whose bucket passes, or null. */
const firstSecond = (r, test) => r.buckets.find(test)?.t ?? null;

const average = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);
const secondsBetween = (r, from, to) => r.buckets.filter((b) => b.t > from && b.t <= to);
const between = (from, to, key) => (r) => average(secondsBetween(r, from, to).map((b) => b[key]));
/** Median of the 10-second percentiles, as labs/c3_hpa reports it. */
const medianP95 = (from, to) => (r) => {
  const values = secondsBetween(r, from, to).map((b) => b.p95WindowMs).filter((v) => v !== null).sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? null;
};
const highest = (key) => (r) => Math.max(...r.buckets.map((b) => b[key]));
const okBefore = between(10, 30, 'rps');

/**
 * Numbers a mission may compare. `get` reads a run result; the same key is looked up in run.measured. `tolerance` adds a
 * column with the difference in percent; beyond it the table highlights the row and the run needs a gap text. Latency
 * was never fitted as closely as RPS, so it gets more room.
 */
export const METRICS = {
  rps: { label: 'RPS', get: (r) => r.rps, digits: 0, tolerance: 15 },
  p50Ms: { label: 'p50', unit: 'ms', get: (r) => r.p50Ms, digits: 0, tolerance: 50 },
  p95Ms: { label: 'p95', unit: 'ms', get: (r) => r.p95Ms, digits: 0, tolerance: 50 },
  avgMs: { label: '平均延遲', unit: 'ms', get: (r) => r.avgMs, digits: 0, tolerance: 50 },
  cpuPct: { label: '靶機 CPU', unit: '%', get: (r) => r.cpuPct, digits: 0 },
  attackerCpuPct: { label: '攻擊機 CPU', unit: '%', get: (r) => r.attackerCpuPct, digits: 0 },
  cpuPerRequestMs: { label: '每請求 CPU', unit: 'ms', get: (r) => r.cpuPerRequestMs, digits: 2 },
  probeCount: { label: '/healthz 送出', unit: '次', get: (r) => r.probe.requests, digits: 0 },
  probeFailures: { label: '/healthz 逾時', unit: '次', get: (r) => r.probe.failures, digits: 0 },
  failures: { label: '失敗', unit: '次', get: (r) => r.failures, digits: 0, tolerance: 25 },
  cpuSteadyPct: { label: '靶機 CPU（穩態）', unit: '%', get: (r) => r.cpuSteadyPct, digits: 0 },
  p95Over1sAtSecond: { label: 'p95 第一次超過 1 秒', unit: '秒', get: (r) => firstSecond(r, (b) => b.p95WindowMs > 1000), digits: 0 },
  memoryLimitAtSecond: { label: '記憶體碰到上限', unit: '秒', get: (r) => firstSecond(r, (b) => b.memoryDemandMiB > b.memoryMiB + 0.5), digits: 0 },
  containerGoneAtSecond: { label: '容器消失', unit: '秒', get: (r) => { const oom = r.events.find((e) => e.type === 'oom'); return oom ? Math.round(oom.t / 1000) : null; }, digits: 0 },
  peakOkRps: { label: '最高成功 RPS', get: (r) => r.peakOkRps, digits: 0, tolerance: 15 },

  // Kubernetes labs. Seconds in the names are those of the lab READMEs.
  cpuCores: { label: '實際用掉的 CPU', unit: '核', get: (r) => r.cpuSteadyPct / 100, digits: 2 },
  ok: { label: '主端點成功', unit: '個', get: (r) => r.requests - r.failures, digits: 0 },
  probeOk: { label: '/healthz 成功', unit: '次', get: (r) => r.probe.requests - r.probe.failures, digits: 0 },
  failurePct: { label: '全部請求的失敗率', unit: '%', get: (r) => (100 * (r.failures + r.probe.failures)) / (r.requests + r.probe.requests), digits: 1 },
  restarts: { label: '容器重啟', unit: '次', get: (r) => r.events.filter((e) => e.type === 'restart').length, digits: 0 },
  noReadyPct: { label: '沒有 Ready Pod 的時間', unit: '%', get: (r) => 100 * average(r.buckets.map((b) => Math.max(0, 1 - b.podsReady))), digits: 0 },
  readyPods: { label: '最多幾個 Pod 同時 Ready', unit: '個', get: highest('podsReady'), digits: 0 },
  dbConnections: { label: 'PostgreSQL 看到的連線（最多）', unit: '條', get: highest('dbConnections'), digits: 0 },
  waitingClients: { label: '在 PgBouncer 排隊的 client（平均）', unit: '個', get: between(5, 28, 'pgbouncerWaiting'), digits: 0 },
  okRpsBefore: { label: '換版前的成功 RPS', get: okBefore, digits: 0, tolerance: 15 },
  okRpsAfter: { label: '第 50–95 秒的成功 RPS', get: between(49, 95, 'rps'), digits: 0, tolerance: 15 },
  belowHalfSeconds: { label: '成功 RPS 掉到一半以下', unit: '秒', get: (r) => r.buckets.filter((b) => b.t > 30 && b.rps < 0.5 * okBefore(r)).length, digits: 0 },
  rolloutSeconds: { label: '換版到全部新 Pod Ready', unit: '秒', get: (r) => (r.events.find((e) => e.type === 'rollout_finished')?.ms ?? NaN) / 1000, digits: 0 },
  okRps2000: { label: '2,000 users 時的成功 RPS', get: between(315, 360, 'rps'), digits: 0, tolerance: 15 },
  okRps3000: { label: '3,000 users 時的成功 RPS', get: between(405, 450, 'rps'), digits: 0, tolerance: 15 },
  p95At2000: { label: '2,000 users 時的 p95', unit: 'ms', get: medianP95(315, 360), digits: 0, tolerance: 50 },
  p95At3000: { label: '3,000 users 時的 p95', unit: 'ms', get: medianP95(405, 450), digits: 0, tolerance: 50 },
};

/** 模擬 against 實測 in percent (repeated runs: their mean), or null when there is nothing to divide by. */
export function differencePct(metric, simulated, measured) {
  if (!metric.tolerance || simulated === null || measured === undefined || measured === null) return null;
  const lab = average([measured].flat());
  if (lab === 0) return simulated === 0 ? 0 : null;
  return (simulated / lab - 1) * 100;
}

/** A run that reproduces a lab scenario: config, length, 實測 values and known gaps come with it. */
export function labRun(scenarioId, extra) {
  const scenario = SCENARIOS[scenarioId];
  if (!scenario) throw new Error(`unknown scenario: ${scenarioId}`);
  return {
    scenarioId,
    config: scenario.config,
    seconds: scenario.seconds,
    measured: scenario.measured,
    gaps: gapsFor(scenarioId).map((gap) => gap.text),
    ...extra,
  };
}

/** A free round's goal against a result: [{ key, label, value, min, max, ok }]. */
export function goalMarks(run, result) {
  return (run.goal ?? []).map(({ key, min, max, label }) => {
    const value = METRICS[key].get(result);
    const ok = value !== null && !Number.isNaN(value) && (min === undefined || value >= min) && (max === undefined || value <= max);
    return { key, label: label ?? METRICS[key].label, value, min, max, ok };
  });
}

/** Did a free round reach what it asks for? */
export const meetsGoal = (run, result) => goalMarks(run, result).every((mark) => mark.ok);

const MISSION_FIELDS = ['id', 'chapter', 'lab', 'title', 'brief', 'options', 'answer', 'focus', 'charts', 'compare', 'runs', 'check', 'outcome', 'explain', 'terms', 'links'];
const RUN_FIELDS = ['id', 'label', 'task', 'watch', 'config', 'seconds'];

export function defineMission(mission) {
  const where = `mission ${mission.id}`;
  for (const field of MISSION_FIELDS) if (mission[field] === undefined) throw new Error(`${where}: missing ${field}`);
  if (!mission.options.some((o) => o.id === mission.answer)) throw new Error(`${where}: answer is not an option`);
  for (const row of mission.compare) if (!METRICS[row.key]) throw new Error(`${where}: unknown metric ${row.key}`);
  for (const term of mission.terms) if (!GLOSSARY[term]) throw new Error(`${where}: ${term} is not in the glossary`);
  for (const sign of mission.signs ?? []) {
    if (!METRICS[sign.key]) throw new Error(`${where}: unknown metric ${sign.key} in signs`);
    if (mission.runs[0].measured?.[sign.key] === undefined) throw new Error(`${where}: sign ${sign.key} has no 實測 in the first round`);
  }
  const ids = new Set();
  const runs = mission.runs.map((run, i) => {
    for (const field of RUN_FIELDS) if (run[field] === undefined) throw new Error(`${where}, run ${run.id}: missing ${field}`);
    if (run.measured === undefined) throw new Error(`${where}, run ${run.id}: measured must be an object or null`);
    if (run.measured && !run.measured.source) throw new Error(`${where}, run ${run.id}: 實測 without a source`);
    if (ids.has(run.id)) throw new Error(`${where}: duplicate run ${run.id}`);
    ids.add(run.id);
    if (run.free) {
      if (i === 0) throw new Error(`${where}, run ${run.id}: a free round needs a round before it`);
      if (!run.goal?.length) throw new Error(`${where}, run ${run.id}: a free round needs a goal`);
      for (const { key } of run.goal) if (!METRICS[key]) throw new Error(`${where}, run ${run.id}: unknown metric ${key} in goal`);
      for (const decoy of run.decoys ?? []) if (!decoy.patch || !decoy.why) throw new Error(`${where}, run ${run.id}: a decoy needs patch and why`);
    }
    return Object.freeze({ gaps: [], timeline: [], learner: [], ...run });
  });
  if (mission.kind === 'diagnose' && !(runs.length >= 2 && runs.at(-1).free && mission.signs?.length)) throw new Error(`${where}: a diagnosis needs signs and a free last round`);
  return Object.freeze({ topology: 'compose', hedges: [], palette: null, signs: [], ...mission, runs: Object.freeze(runs) });
}
