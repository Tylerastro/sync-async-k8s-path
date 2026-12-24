/**
 * Parameters of the Kubernetes layer (K8S_MODEL: fitted or assumed, never 實測) and the results of labs B1-B4 and
 * C1-C3 (K8S_MEASURED: copied from the lab READMEs, each with its source).
 * Phase B/C ran on another platform and another day than phase A. The course does not compare the two, so this layer
 * has its own values for the environment (cpuScale, dbJitterMs). They are the same for every Kubernetes run.
 */
export const K8S_MODEL = Object.freeze({
  // --- environment
  // One set for every Kubernetes run, found by grid searches over the 19 throughput runs of B2, C1 and C2 plus CPU and
  // RPS of one and four Pods in C3. The event loop is modelled in finer detail here (Container env.asyncio), which is
  // why some values differ from MODEL although the software is the same.
  cpuScale: 1.09, // fitted
  coldStartCpuMs: 0.2, // fitted
  coldStartTauMs: 0.3, // fitted
  gcPauseMs: 8, // fitted
  inflightCpuFactor: 0.75, // fitted: one Pod past 1,000 users (labs/c3_hpa)
  loadMemoryScale: 0.85, // fitted: 234 MiB peak at 3,000 users on one Pod (labs/c3_hpa)
  dbTripAdjustMs: -0.3, // fitted: every round trip to PostgreSQL, relative to MODEL.dbRoundTripMs + queryMs
  dbJitterMs: 0.25, // fitted

  // --- Pod start: created -> Ready took 2 s or 6 s in labs/b4_rollout/results/*/pod_lifecycle.csv, 2-6 s in C3.
  // The app needs a moment to start; a first readiness probe that comes too early costs one more period.
  containerCreateMs: 800, // assumed
  appStartMs: 1200, // assumed: import, prewarm the pools, listen
  firstProbeMinMs: 300, // assumed
  firstProbeMaxMs: 1700, // assumed

  // --- restart back-off after a container that ended by itself: 0, 10, 20, 40 ... 300 s
  backoffBaseMs: 10000, // Kubernetes default; labs/b4_rollout/results/deadlock/pods.csv
  backoffMaxMs: 300000, // Kubernetes default
  backoffResetMs: 600000, // Kubernetes default
  backoffSlackMs: 5000, // that run waited 11 s and 25 s

  // --- shutdown and network
  shutdownTickMs: 100, // uvicorn checks for SIGTERM every 0.1 s
  networkTeardownMs: 20, // fitted: container gone -> Pod IP gone (B4 Recreate: 150 refused, then 100 requests that hang)
  endpointSyncMs: 1000, // fitted: readiness change -> kube-proxy forwards accordingly (B4 without preStop)
  refusedMs: 1,
  // Without endpoints kube-proxy rejects new connections with an ICMP error, and only about one client per second got
  // that answer: 138 refusals in 135 s (90 users + 48 probes) and 79 in 67 s (labs/b3_probes), 99 in 88 s (labs/c1_replicas, 1 Pod x 2 workers).
  // That fits Linux' ICMP rate limit; the labs did not verify it. Everybody else hears nothing and retransmits the SYN.
  rejectsPerSecond: 1,
  rejectBurst: 6, // Linux token bucket
  synRetryMs: 1000, // Linux: 1, 2, 4, 8 ... s

  // --- PgBouncer
  pgbouncerCpuMs: 0.02, // per round trip; 18% CPU at 2,341 RPS (labs/c2_pgbouncer)
  pgbouncerHopMs: 0.05, // assumed: extra network hop

  // --- metrics-server
  metricsScrapeMs: 15000, // --metric-resolution=15s, k8s/addons/metrics-server.yaml
});

const B1 = 'labs/b1_first_deploy/README.md';
const B2 = 'labs/b2_resources/README.md';
const B3 = 'labs/b3_probes/README.md';
const B4 = 'labs/b4_rollout/README.md';
const C1 = 'labs/c1_replicas/README.md';
const C2 = 'labs/c2_pgbouncer/README.md';
const C3 = 'labs/c3_hpa/README.md';

/** 實測, keyed by run id. rps = mean of the repeated runs as the README states it, rpsRuns = the single runs. */
export const K8S_MEASURED = Object.freeze({
  b1_async: { source: B1, rps: 502, rpsRuns: [479, 524.3], p95MsRuns: [490, 480] },
  b1_sync: { source: B1, rps: 365, rpsRuns: [372.1, 358], p95MsRuns: [600, 710] },

  b2_async_cpu05: { source: B2, rps: 307, rpsRuns: [310, 304], p95MsRuns: [740, 760], throttledPct: [96, 95], cpuCores: [0.46, 0.47] },
  b2_async_cpu1: { source: B2, rps: 519, rpsRuns: [542, 495], p95MsRuns: [430, 500], throttledPct: [0, 0], cpuCores: [0.77, 0.77] },
  b2_async_cpu2: { source: B2, rps: 516, rpsRuns: [506, 526], p95MsRuns: [530, 440], throttledPct: [0, 0], cpuCores: [0.78, 0.79] },
  b2_sync_cpu05: { source: B2, rps: 198, rpsRuns: [210, 186], p95MsRuns: [1100, 1200], throttledPct: [91, 97], cpuCores: [0.47, 0.47] },
  b2_sync_cpu1: { source: B2, rps: 395, rpsRuns: [403, 388], p95MsRuns: [570, 600], throttledPct: [28, 24], cpuCores: [0.84, 0.83] },
  b2_sync_cpu2: { source: B2, rps: 381, rpsRuns: [374, 388], p95MsRuns: [650, 600], throttledPct: [0, 0], cpuCores: [0.85, 0.84] },

  b3_liveness: {
    source: B3, ok: 131, sent: 224, resets: 58, refused: 35, probeOk: 7, probeSent: 67, failurePct: 52.6, restarts: 4, restartAtSecond: [34, 60, 98, 132],
    noReadyPct: 44,
  },
  b3_no_liveness: { source: B3, ok: 147, sent: 247, resets: 10, refused: 90, probeOk: 0, probeSent: 66, failurePct: 53, restarts: 0, noReadyPct: 91, notReadyAtSecond: 14 },

  b4_rolling: { source: B4, failures: 0, okRpsBefore: 549, okRpsAfter: 545, rolloutSeconds: 24, belowHalfSeconds: 0 },
  b4_rolling_no_prestop: {
    source: B4, failures: 89, refused: 69, timeouts: 20, okRpsBefore: 541, okRpsAfter: 430, rolloutSeconds: 13, belowHalfSeconds: 0,
  },
  b4_recreate: {
    source: B4, failures: 253, refused: 150, timeouts: 100, okRpsBefore: 551, okRpsAfter: 0, rolloutSeconds: 12, belowHalfSeconds: 61, noPodSeconds: 6,
    caveat: '100 個請求為什麼卡到逾時是推論：連到已經消失的 Pod IP、沒有收到任何回應。這次沒有抓封包證實。',
  },
  b4_deadlock: { source: B4, failures: 0, okRps: 508, restarts: 3, deadlineExceededAtSecond: 92, deadlineExceededAfterSeconds: 62 },

  c1_pods1: { source: C1, rps: 517, rpsRuns: [505, 530], p95MsRuns: [230, 230] },
  c1_pods2: { source: C1, rps: 1010, rpsRuns: [1009, 1011], p95MsRuns: [250, 250] },
  c1_pods3: { source: C1, rpsRuns: [1497, 1473], p95MsRuns: [250, 260] },
  // 160: 「1 Pod × 4 workers × 2 個 engine × 20 = 160，和 4 個 Pod 一樣多」, and results/{pods4,workers4}_r*/pg_conns.csv
  c1_pods4: { source: C1, rps: 1952, rpsRuns: [1969, 1935], p95MsRuns: [250, 250], dbConnections: 160 },
  c1_workers2: { source: C1, rps: 1012, rpsRuns: [1003, 1021], p95MsRuns: [240, 240] },
  c1_workers4: { source: C1, rps: 1913, rpsRuns: [1974, 1853], p95MsRuns: [320, 250], dbConnections: 160 },
  c1_overflow: { source: C1, rps: 1539, failures: 0, readyPods: 3, dbConnections: 180 },
  c1_stuck_workers2: { source: C1, ok: 259, sent: 322, probeOk: 4, probeSent: 85, failurePct: 35.4, restarts: 3, noReadyPct: 58 },
  c1_stuck_pods2: { source: C1, ok: 185, sent: 235, probeOk: 133, probeSent: 156, failurePct: 18.7, restarts: 5, noReadyPct: 16 },

  c2_q_direct: { source: C2, rps: 2366, rpsRuns: [2345, 2387], p95MsRuns: [210, 200], dbConnections: 160 },
  c2_q_pgb20: { source: C2, rps: 2341, rpsRuns: [2346, 2337], p95MsRuns: [220, 220], dbConnections: 20, waitingClients: [47, 47] },
  c2_q_pgb20_pool50: { source: C2, rps: 2137, rpsRuns: [2115, 2159], p95MsRuns: [230, 230], dbConnections: 20, waitingClients: [150, 151] },
  c2_s_direct: { source: C2, rpsRuns: [714, 710], p95MsRuns: [660, 690], dbConnections: 160 },
  c2_s_pgb20: { source: C2, rps: 187, rpsRuns: [186, 188], p95MsRuns: [2300, 2400], dbConnections: 20, waitingClients: [55, 56] },
  c2_s_pgb80: { source: C2, rps: 728, rpsRuns: [729, 728], p95MsRuns: [640, 630], dbConnections: 80, waitingClients: [0, 0] },

  // Second half of each 90 s step: successful RPS, p95, Ready Pods, CPU of all Pods.
  c3_fixed1: { source: C3, okRpsAt: [478, 377, 302], p95MsAt: [160, 6900, 16000], cpuPctAt: [75, 89, 91], peakMemoryMiB: 234, http500: 21 },
  c3_hpa: {
    source: C3, okRpsAt: [478, 622, 637], p95MsAt: [170, 4500, 13000], readyPodsAt: [1.3, 1.8, 1.8], cpuPctAt: [79, 127, 150],
    scaledAtSecond: [240.5, 255.4],
    caveat: 'HPA 那輪有兩次觀察，擴展時間差 15 秒；第 3 個 Pod 一次來得及、一次來不及。換個時間點跑，3,000 users 時的 Pod 數會不同。',
  },
  c3_fixed4: { source: C3, okRpsAt: [482, 963, 1439], p95MsAt: [110, 120, 150], cpuPctAt: [89, 184, 268], failures: 0 },
  c3_hpa_pool5: {
    source: C3, okRpsAt: [62, 60, 61], p95MsAt: [15000, 30000, 25000], cpuPctAt: [20, 25, 21], hpaMaxCpuPct: 28,
    http500: 1107, timeouts: 1716, refused: 162,
    caveat: '這一輪用的是修好 port 上限之前的攻擊端，沒有重跑；整輪沒有出現 port 錯誤。',
  },
});

/** One number for "實測 RPS": the README's mean, or the mean of its two runs. */
export function measuredRps(runId) {
  const { rps, rpsRuns } = K8S_MEASURED[runId];
  return rps ?? (rpsRuns ? rpsRuns.reduce((a, b) => a + b, 0) / rpsRuns.length : null);
}

/**
 * Where this layer is known to differ from the labs. Show the text next to a comparison that involves one of `runs`.
 * @type {readonly {id: string, runs: string[], text: string}[]}
 */
export const K8S_MODEL_GAPS = Object.freeze([
  {
    id: 'hpa-imbalance',
    runs: ['c3_hpa'],
    text: 'HPA 那輪模擬偏高：2,000 users 約 780 RPS（實測 622），3,000 users 約 890 RPS（實測 637）。模擬裡新連線平均隨機分給兩個 Pod；實測的連線分得更不平均，而且一直在擺動，原因沒有查明。模擬在約第 220 秒擴到 2 個、第 385 秒擴到 3 個，也比實測早。連線分得比較平均，p95 就偏低：2,000 users 時約 2.2 秒（實測 4.5 秒），3,000 users 時約 8.6 秒（實測 13 秒）。',
  },
  {
    id: 'pool5-failures',
    runs: ['c3_hpa_pool5'],
    text: 'pool 5 那輪，RPS、CPU 和「HPA 不動」對得上，失敗的種類和 p95 對不上。整輪失敗，模擬是逾時 2,984、拒絕 185、HTTP 500 只有 2 個；實測是逾時 1,716、拒絕 162、HTTP 500 有 1,107 個。p95 在 2,000 users 時模擬約 14 秒（實測 30 秒），3,000 users 時約 61 秒（實測 25 秒）。原因是模擬的 Pod 從 1,000 users 起一直 NotReady，後來的使用者連不進來，等滿 60 秒才逾時，沒有排進連線池。Pod 只要短暫 Ready 一次，新使用者就會擠進池子：換一個亂數種子，HTTP 500 是 224 個、p95 約 29 秒。',
  },
  {
    id: 'overload-tail',
    runs: ['c3_fixed1'],
    text: '1 個 Pod 過載時，模擬的 RPS 接近實測，尾端延遲與失敗偏高：3,000 users 時 p95 約 30 秒（實測 16 秒），整輪約 970 個 HTTP 500（實測 21 個）。模型裡請求在連線池被插隊的機率偏高。',
  },
  {
    id: 'pool-tail',
    runs: ['b1_async', 'b2_async_cpu05', 'b2_async_cpu1', 'b2_async_cpu2', 'c1_pods1', 'c1_pods2', 'c1_pods3', 'c1_pods4', 'c1_workers2', 'c1_workers4', 'c2_q_direct', 'c2_q_pgb20', 'c2_q_pgb20_pool50', 'c2_s_direct', 'c2_s_pgb80'],
    text: 'RPS 在 ±15% 以內，但 async 的 p95 普遍偏高，約 20–60%：模型裡請求在連線池被插隊的機率比實測高。',
  },
  {
    id: 'pgbouncer-cost',
    runs: ['c2_q_direct', 'c2_q_pgb20', 'c2_q_pgb20_pool50'],
    text: '交易很短時，模擬裡 PgBouncer 用 20 條連線約只有直連的 82%；實測幾乎一樣（2,341 vs 2,366 RPS）。連線數從 160 降到 20 這一點兩邊相同。',
  },
  {
    id: 'stuck-connections',
    runs: ['b3_no_liveness'],
    text: '沒有 liveness 那輪，全部失敗率接近（模擬 48.5%，實測 53%）是巧合，兩邊失敗的東西不同。主端點：實測送出 247 個、失敗 100 個（拒絕 90、切斷 10），模擬送出 149 個、沒有失敗。/healthz 探針：實測送出 66 次、全部失敗，模擬送出 142 次、失敗 141 次。實測有 10 條連線被切斷，原因沒有查明；模型裡沒有這件事，也就沒有這些 user 重連時被拒絕的失敗。',
  },
  {
    id: 'liveness-direction',
    runs: ['b3_liveness'],
    text: '加上 liveness 之後，全部失敗率的方向和實測不同：模擬從 48.5% 升到 57.7%，實測是 53.0% 和 52.6%，幾乎沒變。答案以實測為準：差不多。主端點兩邊接近（模擬成功 129、失敗 92，實測 131、93），差別在探針：模擬送出 91 次、失敗 88 次，實測送出 67 次、失敗 60 次。',
  },
  {
    id: 'stuck-restarts',
    runs: ['c1_stuck_workers2', 'c1_stuck_pods2'],
    text: '被 sync-sleep 卡住的幾輪，模擬的失敗率偏高（2 個 Pod 那輪約 23–32%，實測 18.7%），每次重啟斷掉的連線也比實測多。這幾輪請求數很少，換一個亂數種子就會差好幾個百分點；看順序，不要看精確數字。',
  },
  {
    id: 'no-prestop-refused',
    runs: ['b4_rolling_no_prestop'],
    text: '沒有 preStop 那輪，模擬的失敗偏多：三個亂數種子是 136、110、90 次，實測 89 次，頁面上跑的是最多的那一個。差在被拒絕的連線（模擬約 65–110 次，實測 69 次），次數取決於舊 Pod 剛好在 Service 更新前多久停止。',
  },
  {
    id: 'throttling',
    runs: ['b2_sync_cpu1'],
    text: 'sync 在 limit 1 核時，實測有 24–28% 的週期被節流（多條 thread 偶爾同時跑不持有 GIL 的 C 程式碼）。模型一個 process 最多用 1 核，所以是 0%。',
  },
  {
    id: 'rollout-restarts',
    runs: ['b4_deadlock', 'c1_overflow'],
    text: '啟動失敗的重啟次數和時間只是近似：pool 50 那輪模擬在 120 秒內重啟 4 次（實測 3 次）；4 個 Pod × pool 30 時，實測另外 3 個 Pod 也各重啟過 1–2 次，模擬沒有。',
  },
]);

/** Gaps that apply to one run id. */
export function k8sGapsFor(runId) {
  return K8S_MODEL_GAPS.filter((gap) => gap.runs.includes(runId));
}
