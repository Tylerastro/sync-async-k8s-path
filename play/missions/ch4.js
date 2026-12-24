/** Chapter 4: scaling out (labs C1, C2, C3). What each one shows follows 「先押注」 in course/04-scale-out.md. */
import { defineMission, METRICS } from './define.js';
import { fullConfig, k8sRun } from './k8s-runs.js';
import { SYMPTOMS } from './symptoms.js';

const CHAPTER = 'course/04-scale-out.md';
const within = (value, target, share) => Math.abs(value / target - 1) <= share;
const metric = (key, result) => METRICS[key].get(result);

const c1 = defineMission({
  id: 'c1',
  chapter: 4,
  lab: 'C1',
  topology: 'k8s',
  title: '加 Pod，吞吐量會線性成長嗎',
  brief: '每個 Pod 1 核，users 跟著 Pod 數等比例增加。1 → 4 個 Pod，RPS 接近 4 倍。',
  options: [
    { id: 'a', text: '2 倍左右' },
    { id: 'b', text: '3 倍左右' },
    { id: 'c', text: '接近 4 倍' },
  ],
  answer: 'c',
  focus: ['k8s.replicas', 'pool.size', 'load.users'],
  charts: ['rps', 'pods', 'podcpu', 'connections', 'latency', 'failures'],
  compare: [{ key: 'rps' }, { key: 'p95Ms', runs: ['one', 'two', 'four'] }, { key: 'readyPods', runs: ['over'] }, { key: 'dbConnections', runs: ['over'] }, { key: 'failures', runs: ['over'] }],
  runs: [
    k8sRun('c1_pods1', {
      id: 'one',
      label: '1 個 Pod，100 users',
      task: '從 1 個 Pod、100 個 users 開始。',
      watch: '交易只有 20 ms，瓶頸在這個 Pod 的 CPU。',
    }),
    k8sRun('c1_pods2', {
      id: 'two',
      label: '2 個 Pod，200 users',
      task: '把 Pod 拖進叢集，變成 2 個。users 會跟著變成 200。',
      watch: 'Service 把新連線分給兩個 Pod。Pod 名字旁邊是它手上的連線數。',
      learner: ['k8s.replicas'],
    }),
    k8sRun('c1_pods4', {
      id: 'four',
      label: '4 個 Pod，400 users',
      task: '再拖 2 個 Pod 進來。連線預算也在看：換版當下會是 5 個 Pod。',
      watch: '每個 Pod 一樣忙。資料庫已經開了 160 條連線。',
      learner: ['k8s.replicas'],
    }),
    k8sRun('c1_overflow', {
      id: 'over',
      label: '4 個 Pod，pool 30',
      task: '把 `pool_size` 從 20 拉到 30。4 × 2 × 30 = 240 條，資料庫只有 200。',
      watch: '第 4 個 Pod 搶不到連線。失敗數是多少？要看哪裡才會發現？',
      learner: ['pool.size'],
    }),
  ],
  check: (r) => [
    { ok: r.two.rps / r.one.rps > 1.8, text: '2 個 Pod 的 RPS 接近 2 倍。' },
    { ok: r.four.rps / r.one.rps > 3.5, text: '4 個 Pod 超過 3.5 倍，沒有看到線性斷掉的地方。' },
    { ok: r.over.failures === 0 && metric('readyPods', r.over) === 3, text: 'pool 30 時只有 3 個 Pod 起得來，而且 0 失敗。' },
    { ok: r.over.rps < 0.9 * r.four.rps, text: '少一個 Pod，RPS 就少一截，錯誤率完全看不出來。' },
  ],
  outcome: (r) => {
    const ratio = r.four.rps / r.one.rps;
    return ratio < 2.5 ? 'a' : ratio < 3.5 ? 'b' : 'c';
  },
  explain: [
    '每多一個 Pod，就多一個 process、多一顆核心。實測 517 → 1,952 RPS，是 3.77 倍、理想線性的 94%。',
    '課程沒有量 5 個以上，原因本身就是答案的一部分：pool 20 時，(4 + 1) × 1 × 2 × 20 = 200，連線預算剛好用完。**先撞到的是連線預算，不是 CPU。**',
    '超出預算時沒有 5xx。Service 只把流量送給 Ready 的 Pod，所以 0 失敗，只是少了一個 Pod：實測 1,539 RPS，是 4 個 Pod 時的 79%。要看 Ready 數才會發現。',
  ],
  hedges: ['每個設定跑兩次、每次 30 秒，表裡的 p95 是兩次各自的值；pool 30 那輪只跑一次、60 秒。', '5 個 Pod 以上沒有量。'],
  terms: ['Pod', 'Deployment', '連線池', 'CrashLoopBackOff'],
  links: { chapter: CHAPTER, labs: ['labs/c1_replicas'] },
});

const c1w = defineMission({
  id: 'c1w',
  chapter: 4,
  lab: 'C1 ②',
  topology: 'k8s',
  title: 'uvicorn --workers 4 不就好了',
  brief: '同樣是 4 個 process，「1 Pod × 4 workers」和「4 Pods × 1 worker」的吞吐量差不多。',
  options: [
    { id: 'a', text: 'workers 高（少了 Service 轉發）' },
    { id: 'b', text: '差不多' },
    { id: 'c', text: 'Pods 高' },
  ],
  answer: 'b',
  focus: ['server.workers', 'k8s.replicas', 'server.cpuLimit'],
  charts: ['rps', 'pods', 'probe', 'cpu', 'connections', 'failtypes'],
  compare: [
    { key: 'rps', runs: ['pods', 'workers'] },
    { key: 'dbConnections', label: 'PostgreSQL 看到的連線（最多）', runs: ['pods', 'workers'] },
    { key: 'noReadyPct', runs: ['stuckWorkers', 'stuckPods'] },
    { key: 'probeOk', runs: ['stuckWorkers', 'stuckPods'] },
    { key: 'restarts', runs: ['stuckWorkers', 'stuckPods'] },
  ],
  runs: [
    k8sRun('c1_pods4', {
      id: 'pods',
      label: '4 Pods × 1 worker',
      task: '先跑 4 個 Pod、每個 1 個 worker 當基準。',
      watch: '4 個 process 分在 4 個 Pod 裡，每個都有自己的連線池。',
    }),
    k8sRun('c1_workers4', {
      id: 'workers',
      label: '1 Pod × 4 workers',
      task: '把 `replicas` 減到 1，`uvicorn workers` 加到 4。CPU 和記憶體上限會跟著放大。',
      watch: '同樣 4 個 process，這次擠在一個 Pod 裡。連線預算的「換版當下」變成多少？',
      learner: ['k8s.replicas', 'server.workers'],
    }),
    k8sRun('c1_stuck_workers2', {
      id: 'stuckWorkers',
      label: '卡住：1 Pod × 2 workers',
      task: '換成 B3 那種會卡住 event loop 的流量。把 `uvicorn workers` 調到 2。',
      watch: '兩個 worker 都卡住，這個 Pod 就整個離開 Service，重啟也是一起重啟。',
      learner: ['server.workers'],
    }),
    k8sRun('c1_stuck_pods2', {
      id: 'stuckPods',
      label: '卡住：2 Pods × 1 worker',
      task: '同樣 2 個 process，改成 2 個 Pod：`replicas` 2、`uvicorn workers` 1。',
      watch: '一個 Pod 卡住被拿掉，另一個還能接新連線。看 `/healthz`。',
      learner: ['k8s.replicas', 'server.workers'],
    }),
  ],
  check: (r) => [
    { ok: within(r.workers.rps, r.pods.rps, 0.1), text: '同樣 4 個 process，兩種形狀的 RPS 相差不到 10%。' },
    { ok: metric('dbConnections', r.workers) === metric('dbConnections', r.pods), text: '連線一樣多：每個 worker 都有自己的連線池。' },
    { ok: metric('noReadyPct', r.stuckWorkers) > 2 * metric('noReadyPct', r.stuckPods), text: '被卡住時，1 個 Pod 沒有 Ready 的時間是 2 個 Pod 的兩倍以上。' },
    { ok: metric('probeOk', r.stuckPods) > 5 * metric('probeOk', r.stuckWorkers), text: '分成 2 個 Pod，不相干的 `/healthz` 大多還能成功。' },
  ],
  outcome: (r) => {
    const ratio = r.workers.rps / r.pods.rps;
    return ratio > 1.1 ? 'a' : ratio < 0.9 ? 'c' : 'b';
  },
  explain: [
    '吞吐量看的是 process 數，不是放在幾個 Pod 裡。實測 1,952 vs 1,913 RPS，差距比同一個設定重跑一次還小。',
    '差別在 Kubernetes 看得到什麼。readiness、liveness、Service 分流、重啟，全部以 **Pod** 為單位；它看不到 Pod 裡面的 worker。',
    '換版的單位也變大：maxSurge 1 多出來的是一整個 4-worker 的 Pod，(1 + 1) × 4 × 2 × 20 = 320，超過 200。這是照公式算的，課程沒有實際跑這個換版。',
    '所以在 Kubernetes 上，**一個 Pod 一個 worker、用 replicas 擴展**。`--workers` 適合只能在一台機器上跑一個容器的情況。',
  ],
  hedges: [
    '卡住的兩輪各只跑一次。這種流量讓兩個 worker 都卡住，「只有一個 worker 卡住」沒有測。',
    '實測 1 Pod × N workers 的記憶體峰值平均多 59–61 MiB，差異的組成沒有拆開，模擬也沒有這一項。',
  ],
  terms: ['Pod', 'worker', 'event loop', 'livenessProbe'],
  links: { chapter: CHAPTER, labs: ['labs/c1_replicas'] },
});

const c2 = defineMission({
  id: 'c2',
  chapter: 4,
  lab: 'C2',
  topology: 'k8s',
  title: 'PgBouncer 解掉什麼、解不掉什麼',
  brief: '4 個 Pod，每個交易在資料庫裡佔住連線 100 ms。在 app 和 PostgreSQL 之間加 PgBouncer（server 連線 20 條），吞吐量反而變低很多。',
  options: [
    { id: 'a', text: '變高' },
    { id: 'b', text: '差不多' },
    { id: 'c', text: '變低很多' },
  ],
  answer: 'c',
  focus: ['pgbouncer.enabled', 'pgbouncer.defaultPoolSize', 'endpoint.kind', 'pool.size', 'k8s.replicas'],
  charts: ['rps', 'pgbouncer', 'connections', 'latency', 'podcpu', 'pool'],
  palette: [{ type: 'db', holdMs: 0, note: '0 ms' }, { type: 'db', holdMs: 100, note: '100 ms' }],
  compare: [{ key: 'rps' }, { key: 'dbConnections' }, { key: 'p95Ms' }, { key: 'waitingClients', runs: ['held20', 'held80', 'short20'] }],
  runs: [
    k8sRun('c2_s_direct', {
      id: 'heldDirect',
      label: '100 ms，直連',
      task: '先看直連：4 個 Pod、400 users，每個交易佔住連線 100 ms。',
      watch: 'PostgreSQL 開了 160 條連線，其中 sync engine 的 80 條一直閒著。',
      measured: { rps: [714, 710] }, // the README gives the two runs without their mean
    }),
    k8sRun('c2_s_pgb20', {
      id: 'held20',
      label: '100 ms，PgBouncer 20 條',
      task: '把 PgBouncer 拖到 app 和 PostgreSQL 中間。',
      watch: 'PostgreSQL 只剩 20 條連線。交易在哪裡排隊？Pod 的 CPU 忙不忙？',
      learner: ['pgbouncer.enabled'],
    }),
    k8sRun('c2_s_pgb80', {
      id: 'held80',
      label: '100 ms，PgBouncer 80 條',
      task: '把 `DEFAULT_POOL_SIZE` 從 20 拉到 80。',
      watch: '隊伍還在 PgBouncer 門口嗎？',
      learner: ['pgbouncer.defaultPoolSize'],
    }),
    k8sRun('c2_q_pgb20', {
      id: 'short20',
      label: '0 ms，PgBouncer 20 條',
      task: '換一種流量：把 `0 ms` 的 DB 查詢拖到原本的積木上。`DEFAULT_POOL_SIZE` 回到 20。',
      watch: '還是只有 20 條，但每個交易幾毫秒就還回來，排隊的人很快輪到。',
      learner: ['endpoint.program'],
    }),
    k8sRun('c2_q_direct', {
      id: 'shortDirect',
      label: '0 ms，直連',
      task: '最後點 PgBouncer，把它拿掉，和直連比一比。',
      watch: '連線變回 160 條。RPS 多了多少？',
      learner: ['pgbouncer.enabled'],
    }),
  ],
  check: (r) => [
    { ok: r.held20.rps < 0.4 * r.heldDirect.rps, text: '交易佔住 100 ms 時，PgBouncer 只給 20 條，RPS 掉到直連的四成以下。' },
    { ok: within(r.held20.rps, 200, 0.15), text: '20 條 ÷ 0.1 秒 = 每秒最多 200 個交易，模擬貼著這個上限。' },
    { ok: within(r.held80.rps, r.heldDirect.rps, 0.1), text: 'server 連線開到 80，就回到直連的水準。' },
    { ok: metric('dbConnections', r.short20) === 20 && metric('dbConnections', r.shortDirect) === 160, text: '交易很短時，PostgreSQL 看到的連線從 160 條降到 20 條。' },
    { ok: r.short20.rps > 8 * r.held20.rps, text: '同樣 20 條連線，交易短的時候 RPS 高出好幾倍。' },
  ],
  outcome: (r) => {
    const ratio = r.held20.rps / r.heldDirect.rps;
    return ratio > 1.15 ? 'a' : ratio > 0.7 ? 'b' : 'c';
  },
  explain: [
    'transaction pooling：app 對 PgBouncer 開的連線很便宜，只有交易進行中才借一條真正的 PostgreSQL 連線。',
    '**解掉的**是閒置連線佔掉的預算。**解不掉的**是真的被佔住的連線：需要的 server 連線 = RPS × 每次佔用時間，PgBouncer 改變不了這個數字。',
    '連線預算因此拆成兩段：所有 Pod 的池子和 `MAX_CLIENT_CONN` 比，`DEFAULT_POOL_SIZE` 和 `max_connections` 比。',
  ],
  hedges: [
    '交易很短時，實測兩者幾乎一樣快（2,366 vs 2,341 RPS），模擬裡 PgBouncer 的代價偏高，以實測為準。',
    '直連 100 ms 那輪，表裡的實測 RPS 是兩次各自的值，課程引用的是平均 712。',
    '這組流量只有讀取，prepared statement 沒有出錯；有 commit 的請求課程沒有實測。',
  ],
  terms: ['PgBouncer', 'transaction pooling', '連線池', 'Pod'],
  links: { chapter: CHAPTER, labs: ['labs/c2_pgbouncer'] },
});

/** CPU share of the first Pod the HPA added, in the 30 s after it became Ready (or until new users arrive at 270 s). */
function newPodCpu({ events, buckets }) {
  const ready = events.find((e) => e.type === 'pod_ready' && e.t > 0);
  if (!ready) return null;
  const from = ready.t / 1000 + 1;
  const values = buckets.filter((b) => b.t > from && b.t <= Math.min(from + 30, 269)).map((b) => b.processes.find((p) => p.id.startsWith(`${ready.pod}/`))?.cpuPct ?? 0);
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

const c3 = defineMission({
  id: 'c3',
  chapter: 4,
  lab: 'C3',
  topology: 'k8s',
  title: 'HPA 跟得上流量嗎',
  brief: '1,000 個使用者連在 1 個 Pod 上，HPA 加出第 2 個 Pod，它 Ready 了。接下來 30 秒，第 2 個 Pod 幾乎分不到流量。',
  options: [
    { id: 'a', text: '一半' },
    { id: 'b', text: '一小部分' },
    { id: 'c', text: '幾乎沒有' },
  ],
  answer: 'c',
  focus: ['hpa.enabled', 'k8s.replicas', 'pool.size', 'hpa.min', 'hpa.max', 'hpa.targetCpuPct'],
  charts: ['rps', 'podcpu', 'hpa', 'pods', 'latency', 'users', 'pool', 'failtypes'],
  compare: [{ key: 'okRps3000' }, { key: 'p95At3000' }, { key: 'okRps2000' }, { key: 'p95At2000' }],
  runs: [
    k8sRun('c3_fixed1', {
      id: 'fixed1',
      label: '固定 1 個 Pod',
      task: '階梯流量：10 → 100 → 1,000 → 2,000 → 3,000 users，每階 90 秒。先看 1 個 Pod 怎麼倒。這輪很長，可以開 20× 或按「跑完」。',
      watch: '1,000 users 還撐得住。到 2,000 時 RPS 是上升還是下降？',
    }),
    k8sRun('c3_hpa', {
      id: 'hpa',
      label: 'HPA，1 到 4 個 Pod',
      task: '打開 `HPA`，目標 CPU 60%。',
      watch: '第 2 個 Pod Ready 之後，看 `app-r1-2` 的連線數和 CPU。它在等什麼？',
      learner: ['hpa.enabled'],
    }),
    k8sRun('c3_fixed4', {
      id: 'fixed4',
      label: '固定 4 個 Pod',
      task: '關掉 HPA，直接放 4 個 Pod：在使用者連進來之前就準備好。',
      watch: '同樣的階梯。這次每個 Pod 分到的連線一樣多嗎？',
      learner: ['hpa.enabled', 'k8s.replicas'],
    }),
    k8sRun('c3_hpa_pool5', {
      id: 'pool5',
      label: 'HPA，pool 5',
      task: '再打開 HPA，但把 `pool_size` 縮到 5 條。`replicas` 會回到 1。',
      watch: '請求大排長龍，CPU 卻很低。HPA 看得到嗎？',
      learner: ['hpa.enabled', 'pool.size'],
    }),
  ],
  check: (r) => [
    { ok: newPodCpu(r.hpa) !== null && newPodCpu(r.hpa) < 10, text: 'HPA 加出的 Pod Ready 之後，CPU 幾乎是 0，直到新的使用者連進來。' },
    { ok: metric('okRps3000', r.hpa) > 1.3 * metric('okRps3000', r.fixed1) && metric('okRps3000', r.hpa) < 0.9 * metric('okRps3000', r.fixed4), text: '3,000 users 時，HPA 比 1 個 Pod 好，但輸給一開始就有的 4 個 Pod。' },
    { ok: metric('okRps3000', r.fixed1) < metric('okRps2000', r.fixed1), text: '1 個 Pod 過載後，人越多，完成的反而越少。' },
    { ok: metric('p95At3000', r.fixed4) < 300 && r.fixed4.failures === 0, text: '4 個 Pod 撐住 3,000 users：0 失敗，p95 不到 300 ms。' },
    { ok: !r.pool5.events.some((e) => e.type === 'hpa_scaled') && metric('okRps3000', r.pool5) < 100, text: 'pool 5 時每秒做不到 100 個請求，HPA 卻從頭到尾沒有動。' },
  ],
  outcome: (r) => {
    const cpu = newPodCpu(r.hpa);
    return cpu === null ? null : cpu > 30 ? 'a' : cpu > 10 ? 'b' : 'c';
  },
  explain: [
    'Service 分的是**連線**，不是請求。keep-alive 連線建立時落在哪個 Pod，之後每個請求都送到那裡。HPA 加出來的 Pod，只分得到之後才建立的連線。',
    '實測裡，第 2 個 Pod Ready 之後等了 16 秒，到 2,000 users 的新連線進來才開始吃 CPU。在那之前，HPA 從 CPU 超過 70% 到決定擴，已經花了 53 到 65 秒。',
    'HPA 看的是**平均**。實測 2,000 users 時一個 Pod 86%、另一個 41%，HPA 看到的平均 51–58%，沒有理由再擴。不過這不是全部的原因：在這之前的第 270 與 285 秒，HPA 看到 67% 和 68%，已經超過容忍度，也沒有擴，原因沒有查明。',
    '它也只看 CPU。卡在連線池的服務 CPU 很低，HPA 會覺得很閒。',
  ],
  hedges: [
    'HPA 那輪有兩次觀察，擴展時間差 15 秒；第 3 個 Pod 一次來得及、一次來不及。換個時間點跑，3,000 users 時的 Pod 數會不同。',
    'pool 5 那輪用的是修好 port 上限之前的攻擊端，沒有重跑；整輪沒有出現 port 錯誤。',
    '固定 2 個或 3 個 Pod 夠不夠，課程沒有量。其他設定各跑一次。',
  ],
  closing: {
    title: '看到什麼，瓶頸是誰，調哪個旋鈕',
    source: CHAPTER,
    rows: SYMPTOMS.map(({ scenario, patch, ...row }) => ({ ...row, setup: scenario ? fullConfig(scenario, patch) : undefined })),
  },
  terms: ['HPA', 'Pod', 'keep-alive 連線', 'readinessProbe', 'CPU limit'],
  links: { chapter: CHAPTER, labs: ['labs/c3_hpa', 'labs/a8_step_load'] },
});

export default [c1, c1w, c2, c3];
