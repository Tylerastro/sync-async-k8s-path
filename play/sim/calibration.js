/**
 * Two kinds of numbers live here and must not be mixed:
 *   MODEL     parameters of the simulator. Fitted or assumed, never shown as 實測.
 *   MEASURED  results copied from labs/<lab>/README.md, each with its source path. Safe to label 實測.
 */

/** One global parameter set. There are no per-scenario adjustments. */
export const MODEL = Object.freeze({
  // --- load generator: CPU per request of one Locust process = attacker CPU / RPS (labs/a2_attacker_bottleneck)
  clientCpuMs: Object.freeze({
    fast: 0.0486, // 99% / 20,349 RPS
    http: 0.207, // 100% / 4,829 RPS
  }),
  clientSendShare: 0.7, // assumed: part of that CPU spent before the latency clock starts
  networkMs: 0.15, // assumed one-way container-to-container latency

  // --- FastAPI process, CPU milliseconds at zero concurrency
  httpCpuMs: 0.034, // /healthz: 96% / 25,690 RPS (labs/a2_attacker_bottleneck), minus inflightCpuFactor at 300 users
  connectionCpuMs: 0.75, // fitted: accept a new connection (A8, CPU jump while 200 users/s connect)
  handlerCpuMs: 0.06, // fitted: routing, dependencies, session object
  resumeCpuMs: 0.02, // assumed: waking a coroutine or thread after a non-database wait
  loopCallbackCpuMs: 0.007, // assumed: I/O callback that marks a coroutine ready
  dbStepCpuMs: 0.026, // fitted: driver + SQLAlchemy work around each round trip
  referenceRows: 200, // labs/a4_sync_vs_async_db: every /posts request fetches 200 rows
  rowCpuMs: Object.freeze({ raw: 0.047, core: 0.5, orm: 1.1 }), // fitted on A7 (per-request CPU 0.61 / 0.93 / 1.83 ms)
  responseCpuMs: 0.055, // fitted: validate + JSON-encode 200 rows
  threadDispatchCpuMs: 0.157, // fitted: event loop hands work to a thread
  threadWakeCpuMs: 0.07, // fitted: thread switch + GIL hand-over
  errorCpuMs: 0.2, // assumed: raising and formatting an exception
  inflightCpuFactor: 0.38, // fitted: +38% CPU per 1,000 in-flight requests (A8 past 1,000 users, C3 fixed 1 Pod)
  // An idle process pays extra CPU to get going again, so sparse traffic costs more CPU per request than dense
  // traffic: A1 measured 7.5% / 19.6% / 28.6% CPU at 5 / 25 / 48 RPS, i.e. 15 / 8 / 6 ms per request against
  // about 1.7 ms at 480 RPS (labs/a1_locust_basics/results/*/resources.csv, labs/a4_sync_vs_async_db).
  coldStartCpuMs: 2.8, // fitted
  coldStartTauMs: 9.14, // fitted
  // Same for requests to `def` endpoints, which cost more to keep waiting: A4 measured 1.73 / 1.91 / 2.17 / 2.41 ms
  // of CPU per request at 50 / 100 / 200 / 400 users.
  syncInflightCpuFactor: 0.9, // fitted
  // Garbage collection: every gcEveryCpuMs of work the interpreter stops for gcPauseMs. Requests that become ready
  // during the pause then continue as one batch, which is what makes the async runs queue below 100% CPU (A7).
  gcEveryCpuMs: 858, // assumed
  gcPauseMs: 27, // assumed
  gilSwitchMs: 5, // CPython default switch interval (compose.yaml comment)

  // --- PostgreSQL
  dbRoundTripMs: 0.32, // assumed
  dbJitterMs: 0.165, // assumed: mean of an exponential delay added to every round trip
  queryMs: 1.51, // assumed: SELECT of 200 rows
  dbCpuPerTransactionMs: 0.2, // PostgreSQL CPU / RPS, 0.17-0.26 ms (labs/a7_orm_cost/results/*/resources.csv)

  // --- memory (MiB), fitted on the A8 memory curve
  processBaseMiB: 78,
  connectionMiB: 0.033,
  asyncInflightMiB: 0.028,
  syncInflightMiB: 0.105,
  pagingCpuFactor: 1.8, // fitted on the A8 RPS decline after the limit is reached

  // --- compose with no restart policy: the container is gone, the client fails on DNS after about 1.6 s
  deadTargetFailMs: 1600, // labs/a8_step_load: p50 1.5-1.7 s after the container disappeared
});

const A1 = 'labs/a1_locust_basics/README.md';
const A2 = 'labs/a2_attacker_bottleneck/README.md';
const A3 = 'labs/a3_event_loop/README.md';
const A4 = 'labs/a4_sync_vs_async_db/README.md';
const A5 = 'labs/a5_pool_starvation/README.md';
const A6 = 'labs/a6_threadpool/README.md';
const A7 = 'labs/a7_orm_cost/README.md';
const A8 = 'labs/a8_step_load/README.md';

/**
 * 實測 results keyed by run id. rps is Locust's whole-run Requests/s, cpuPct the whole-run average
 * (100 = one core), unless the field name says otherwise.
 */
export const MEASURED = Object.freeze({
  a1_users10: { source: A1, rps: 4.9, p50Ms: 120, p95Ms: 140, avgMs: 95.8 },
  a1_users50: { source: A1, rps: 24.6, p50Ms: 120, p95Ms: 160, avgMs: 97.5 },
  a1_users100: { source: A1, rps: 48.2, p50Ms: 110, p95Ms: 160, avgMs: 96.9 },

  a2_http: { source: A2, rps: 4829, p95Ms: 19, attackerCpuPct: 100, cpuPct: 23, cpuSteadyPct: 24 },
  a2_fast: { source: A2, rps: 20349, p95Ms: 16, attackerCpuPct: 99, cpuPct: 76, cpuSteadyPct: 81 },
  a2_fast_p4: { source: A2, rps: 25690, p95Ms: 14, attackerCpuPct: 123, cpuPct: 85, cpuSteadyPct: 96 },

  a3_async_sleep: { source: A3, rps: 19.2, p50Ms: 1000, p95Ms: 1000, cpuPct: 4.3, probeCount: 58, probeFailures: 0 },
  a3_sync_sleep: { source: A3, rps: 0.99, p50Ms: 8100, p95Ms: 22000, cpuPct: 2.6, probeCount: 5, probeFailures: 4 },
  a3_cpu: { source: A3, rps: 11.8, p50Ms: 1700, p95Ms: 1700, cpuPct: 94, cpuSteadyPct: 101, probeCount: 12, probeFailures: 2 },

  a4_async_u50: { source: A4, rps: 264, p95Ms: 230, cpuPct: 47 },
  a4_async_u100: { source: A4, rps: 388, p95Ms: 300, cpuPct: 68 },
  a4_async_u200: { source: A4, rps: 484, p95Ms: 510, cpuPct: 79 },
  a4_async_u400: { source: A4, rps: 440, p95Ms: 1100, cpuPct: 80 },
  a4_sync_u50: { source: A4, rps: 312, p95Ms: 210, cpuPct: 54 },
  a4_sync_u100: { source: A4, rps: 283, p95Ms: 500, cpuPct: 54 },
  a4_sync_u200: { source: A4, rps: 263, p95Ms: 1000, cpuPct: 57 },
  a4_sync_u400: { source: A4, rps: 232, p95Ms: 1900, cpuPct: 56 },

  a5_async_pool10: { source: A5, rps: 153, p95Ms: 1400, cpuPct: 37 },
  a5_async_pool20: { source: A5, rps: 294, p95Ms: 770, cpuPct: 46 },
  a5_async_pool50: { source: A5, rps: 529, p95Ms: 440, cpuPct: 79 },
  a5_async_pool100: { source: A5, rps: 562, p95Ms: 430, cpuPct: 92, cpuSteadyPct: 99.5 },
  a5_sync_pool10: { source: A5, rps: 147, p95Ms: 2100, cpuPct: 42 },
  a5_sync_pool20: { source: A5, rps: 299, p95Ms: 830, cpuPct: 61 },
  a5_sync_pool50: { source: A5, rps: 391, p95Ms: 600, cpuPct: 77 },
  a5_sync_pool100: { source: A5, rps: 389, p95Ms: 600, cpuPct: 76 },

  a6_sync_tp20: { source: A6, rps: 149, p95Ms: 1800, cpuPct: 40, cpuSteadyPct: 43 },
  a6_sync_tp40: { source: A6, rps: 265, p95Ms: 1000, cpuPct: 56, cpuSteadyPct: 60 },
  a6_sync_tp80: { source: A6, rps: 377, p95Ms: 660, cpuPct: 77, cpuSteadyPct: 83 },
  a6_sync_tp160: { source: A6, rps: 478, p95Ms: 550, cpuPct: 92, cpuSteadyPct: 103 },
  a6_async_tp20: { source: A6, rps: 493, p95Ms: 510, cpuPct: 81, cpuSteadyPct: 88 },
  a6_async_tp40: { source: A6, rps: 496, p95Ms: 490, cpuPct: 80, cpuSteadyPct: 86 },
  a6_async_tp80: { source: A6, rps: 488, p95Ms: 500, cpuPct: 82, cpuSteadyPct: 88 },
  a6_async_tp160: { source: A6, rps: 479, p95Ms: 520, cpuPct: 81, cpuSteadyPct: 88 },

  a7_async_raw: { source: A7, rps: 806, avgMs: 122, cpuPct: 49, cpuSteadyPct: 51, cpuPerRequestMs: 0.61 },
  a7_async_core: { source: A7, rps: 645, avgMs: 153, cpuPct: 60, cpuSteadyPct: 62, cpuPerRequestMs: 0.93 },
  a7_async_orm: { source: A7, rps: 379, avgMs: 260, cpuPct: 69, cpuSteadyPct: 71, cpuPerRequestMs: 1.83 },
  a7_sync_raw: { source: A7, rps: 352, cpuPct: 39, cpuPerRequestMs: 1.1 },
  a7_sync_core: { source: A7, rps: 342, cpuPct: 44, cpuPerRequestMs: 1.27 },
  a7_sync_orm: { source: A7, rps: 292, cpuPct: 58, cpuPerRequestMs: 1.99 },

  a8_async: {
    source: A8,
    peakOkRps: 483,
    rpsAt1000Users: [473, 480],
    p95MsAt1000Users: [150, 200],
    p95Over1sAtSecond: 185,
    p95Over1sUsers: 1800,
    memoryLimitAtSecond: 193,
    memoryLimitUsers: 3400,
    maxP95Ms: 31000,
    http500: 631,
    requests: 47005,
    survived: true,
    caveat: '631 個 HTTP 500 的原因沒有證實：和連線池預設 30 秒的等待逾時吻合，但這一輪沒有保留靶機 log。',
  },
  a8_sync: {
    source: A8,
    peakOkRps: 404,
    rpsAt1000Users: [373, 395],
    p95MsAt1000Users: [944, 1300],
    p95Over1sAtSecond: 132,
    p95Over1sUsers: 1000,
    memoryLimitAtSecond: 185,
    memoryLimitUsers: 1800,
    containerGoneAtSecond: 205,
    failures: 50837,
    requests: 78415,
    failurePct: 64.8,
    survived: false,
    caveat: '容器為什麼消失沒有證實：記憶體貼著 256 MiB，最可能是 OOM，但這一輪沒有記下 exit code 和 OOMKilled 狀態。',
  },
});

/**
 * Where the model is known to differ from the labs. Show the text next to a comparison that involves one of `runs`.
 * @type {readonly {id: string, runs: string[], text: string}[]}
 */
export const MODEL_GAPS = Object.freeze([
  {
    id: 'low-load-cpu',
    runs: ['a1_users10', 'a1_users50', 'a1_users100', 'a2_http', 'a3_async_sleep', 'a3_sync_sleep'],
    text: '低負載時的 CPU 百分比不準：A1 100 users 模擬約 18%，docker stats 量到 28.6%；A2 HttpUser 模擬約 37%，實測 23%；A3 的 sleep 兩輪模擬不到 1%，實測 2.6–4.3%。RPS 不受影響。',
  },
  {
    id: 'a2-latency',
    runs: ['a2_http'],
    text: 'HttpUser 頂滿時的 p95 不準：模擬約 62 ms，實測 19 ms。模型把請求在 Locust 端排隊的時間也算進延遲。',
  },
  {
    id: 'a3-cpu-probe',
    runs: ['a3_cpu'],
    text: 'CPU 計算那輪，實測的 /healthz 有 2 次逾時，模擬沒有：模型裡 20 個人排隊最多約 1.7 秒，實測最慢的請求到 9.2 秒，原因沒有查明。',
  },
  {
    id: 'pool20-spread',
    runs: ['a5_async_pool20'],
    text: '連線池 20 條時，模擬的 async RPS 會隨亂數種子落在 235–285 之間（實測 294），因為請求會不會聚成同一批取決於運氣。三個種子平均低約 14%。',
  },
  {
    id: 'sync-cpu',
    runs: ['a4_sync_u50', 'a4_sync_u100', 'a4_sync_u200', 'a4_sync_u400', 'a6_sync_tp40', 'a7_sync_core', 'a7_sync_orm'],
    text: 'sync 的 CPU 百分比偏高約 10–20 個百分點（例如 200 併發：模擬約 71%，實測 57%）；RPS 在 ±15% 以內。',
  },
  {
    id: 'a6-sync-160',
    runs: ['a6_sync_tp160'],
    text: 'threadpool 160 時，實測的 sync 和 async 打平（478 vs 479 RPS）；模擬的 sync 約 425，比模擬的 async 還低約 10%。「thread 夠多，sync 就追上來」的方向相同，但沒有完全打平。',
  },
  {
    id: 'a8-sync-collapse',
    runs: ['a8_sync'],
    text: '模擬的 sync 在約 190 秒倒下，比實測的約 205 秒早；倒下前 RPS 也掉得更快。「超過記憶體上限加上等量 swap 就被終止」是模型假設，實測那一輪沒有證實容器消失的原因。',
  },
  {
    id: 'a8-async-tail',
    runs: ['a8_async'],
    text: '模擬裡的 HTTP 500 來自連線池 30 秒逾時；實測那一輪的 500 原因沒有證實。模擬的 500 次數約 500–575，實測 631。',
  },
]);

/** Gaps that apply to one run id. */
export function gapsFor(runId) {
  return MODEL_GAPS.filter((gap) => gap.runs.includes(runId));
}
