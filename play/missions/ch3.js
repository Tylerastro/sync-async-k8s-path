/** Chapter 3: moving to Kubernetes (labs B2, B3, B4). What each one shows follows 「先押注」 in course/03-kubernetes.md. */
import { defineMission, METRICS } from './define.js';
import { k8sRun, variant } from './k8s-runs.js';

const CHAPTER = 'course/03-kubernetes.md';
const within = (value, target, share) => Math.abs(value / target - 1) <= share;
const metric = (key, result) => METRICS[key].get(result);

const b2 = defineMission({
  id: 'b2',
  chapter: 3,
  lab: 'B2',
  topology: 'k8s',
  title: 'CPU limit 給多一點，會變快嗎',
  brief: '單一 uvicorn worker 的 Pod，CPU limit 從 1 核加到 2 核，sync（40 條 thread）的 RPS 幾乎不變。',
  options: [
    { id: 'a', text: '接近翻倍' },
    { id: 'b', text: '多 20–50%' },
    { id: 'c', text: '幾乎不變' },
  ],
  answer: 'c',
  focus: ['server.cpuLimit', 'endpoint.kind'],
  charts: ['rps', 'cpu', 'latency', 'threads', 'pool', 'lag'],
  palette: [{ type: 'db', holdMs: 50 }],
  compare: [{ key: 'rps' }, { key: 'cpuCores' }, { key: 'p95Ms' }],
  runs: [
    k8sRun('b2_sync_cpu1', {
      id: 'sync1',
      label: 'def，limit 1 核',
      task: '先跑基準：1 個 Pod、1 個 worker、limit 1 核、200 users。',
      watch: '40 條 thread 都有人用，可是 CPU 加起來還是不到 100%。',
    }),
    k8sRun('b2_sync_cpu2', {
      id: 'sync2',
      label: 'def，limit 2 核',
      task: '把 `CPU 上限` 從 1 核拉到 2 核。',
      watch: '配額多了一倍。CPU 那條線有沒有跟著往上？虛線是上一輪。',
      learner: ['server.cpuLimit'],
    }),
    k8sRun('b2_async_cpu2', {
      id: 'async2',
      label: 'async def，limit 2 核',
      task: 'limit 不動，把端點換成 `async def`。',
      watch: 'async 的 event loop 只有一條 thread，它用得到第 2 顆核心嗎？',
      learner: ['endpoint.kind'],
    }),
    k8sRun('b2_async_cpu1', {
      id: 'async1',
      label: 'async def，limit 1 核',
      task: '把 `CPU 上限` 拉回 1 核。',
      watch: '少了一半配額，RPS 有沒有變？',
      learner: ['server.cpuLimit'],
    }),
    k8sRun('b2_async_cpu05', {
      id: 'async05',
      label: 'async def，limit 0.5 核',
      task: '再砍一半：`CPU 上限` 調到 0.5 核。',
      watch: '這次真的不夠了。每 100 ms 只能跑 50 ms，後半段被暫停。',
      learner: ['server.cpuLimit'],
    }),
  ],
  check: (r) => [
    { ok: within(r.sync2.rps, r.sync1.rps, 0.05), text: 'sync 從 1 核加到 2 核，RPS 相差不到 5%。' },
    { ok: within(r.async2.rps, r.async1.rps, 0.05), text: 'async 也一樣，多給的第 2 核用不到。' },
    { ok: r.sync2.cpuSteadyPct <= 105 && r.async2.cpuSteadyPct <= 105, text: 'limit 2 核時，實際用掉的 CPU 還是停在大約 1 核以內。' },
    { ok: r.async05.rps < r.async1.rps * 0.65, text: 'limit 0.5 核時 CPU 才是瓶頸：RPS 掉了三分之一以上。' },
  ],
  outcome: (r) => {
    const gain = r.sync2.rps / r.sync1.rps;
    return gain > 1.6 ? 'a' : gain > 1.15 ? 'b' : 'c';
  },
  explain: [
    'CPU limit 是**配額**，不是核心數。limit 2 核的意思是「每 100 ms 最多用 200 ms 的 CPU 時間」。一個 Python process 同一時間只有一條 thread 在跑 Python 程式碼，多的配額用不到。',
    '所以把單一 Pod 的 limit 加大，買不到吞吐量。要更多吞吐，就要更多 process，這是第 4 章的事。',
    '反過來，limit 給太少會被節流：實測 0.5 核時，九成以上的週期把配額用光、被迫停下，延遲也跟著變長。',
  ],
  hedges: [
    '實測兩次之間就差很多：async 在 1 核的兩次是 542 和 495 RPS。「沒有差別」的意思是差異落在重跑一次的雜訊裡。',
    '「實際用掉的 CPU」的實測值，分母包含 Locust 啟動和收尾的時間，所以偏低；模擬只取穩定的那一段。',
  ],
  terms: ['Pod', 'worker', 'CPU limit', 'threadpool', 'GIL'],
  links: { chapter: CHAPTER, labs: ['labs/b2_resources'] },
});

const b3 = defineMission({
  id: 'b3',
  chapter: 3,
  lab: 'B3',
  topology: 'k8s',
  title: 'event loop 卡住，probe 救得了嗎',
  brief: 'A3 的 `time.sleep(1)` 卡住 event loop。加上 livenessProbe，讓 Kubernetes 自動重啟容器，失敗率還是差不多。',
  options: [
    { id: 'a', text: '大幅下降' },
    { id: 'b', text: '差不多' },
    { id: 'c', text: '變高' },
  ],
  answer: 'b',
  focus: ['liveness.enabled', 'readiness.enabled', 'endpoint.kind'],
  charts: ['pods', 'probe', 'failtypes', 'rps', 'lag', 'cpu'],
  palette: [{ type: 'awaitIO', ms: 1000 }, { type: 'blockingIO', ms: 1000 }],
  compare: [
    { key: 'ok' },
    { key: 'failures', label: '主端點失敗（送出減成功）' },
    { key: 'probeFailures', label: '/healthz 探針失敗（送出減成功）' },
    { key: 'failurePct' },
    { key: 'restarts' },
    { key: 'noReadyPct' },
  ],
  runs: [
    k8sRun('b3_no_liveness', {
      id: 'readiness',
      label: '只有 readiness',
      task: '先只開 readinessProbe。20 個 users 打一個寫錯的端點：`async def` 裡有 `time.sleep(1)`。',
      watch: '大約第 14 秒，Pod 變成 NotReady，從此回不來。但它手上的舊連線還在，請求照樣一秒做完一個。',
    }),
    k8sRun('b3_liveness', {
      id: 'liveness',
      label: 'readiness 加 liveness',
      task: '打開 `livenessProbe`，讓 kubelet 重啟卡住的容器。',
      watch: '重啟之後馬上 Ready，然後被同樣的流量再卡住一次。看「失敗」多了哪一種。',
      learner: ['liveness.enabled'],
    }),
    {
      id: 'fixed',
      label: '改程式：await asyncio.sleep(1)',
      task: 'probe 不動，改程式：把 `await asyncio.sleep` 拖到 `time.sleep` 上面，換掉它。',
      watch: '同樣等 1 秒，這次 `/healthz` 和 `/readyz` 都回得來。',
      learner: ['endpoint.program'],
      config: variant('b3_liveness', { endpoint: { kind: 'async', program: [{ type: 'awaitIO', ms: 1000 }] } }),
      seconds: 60,
      measured: null, // the labs have no such run on Kubernetes
    },
  ],
  check: (r) => {
    const [without, withLiveness] = [r.readiness, r.liveness].map((x) => metric('failurePct', x));
    return [
      { ok: Math.abs(without - withLiveness) < 15, text: '開不開 liveness，都有一半左右的請求失敗。' },
      { ok: metric('ok', r.liveness) < metric('ok', r.readiness), text: '有 liveness 時完成的請求反而比較少：每次重啟都切斷正在排隊的人。' },
      { ok: metric('restarts', r.liveness) >= 3 && metric('restarts', r.readiness) === 0, text: 'liveness 重啟了 3 次以上，每次都被同樣的流量再卡住。' },
      { ok: metric('noReadyPct', r.readiness) > 80, text: '沒有 liveness 時，八成以上的時間沒有 Ready 的 Pod。' },
      { ok: r.fixed.failures === 0 && metric('restarts', r.fixed) === 0, text: '把 `time.sleep` 換成 `await`，0 失敗、0 重啟。' },
    ];
  },
  outcome: (r) => {
    const change = metric('failurePct', r.liveness) - metric('failurePct', r.readiness);
    return change < -15 ? 'a' : change > 15 ? 'c' : 'b';
  },
  explain: [
    'readiness 失敗，Pod 被拿出 Service，不再分到**新**連線；liveness 失敗，kubelet 重啟容器。兩個都沒有改變「每秒最多完成 1 個」這件事。',
    '實測 150 秒裡，沒有 liveness 完成 147 個，已經貼著上限 150；有 liveness 只完成 131 個。全部失敗率 53.0% 和 52.6%，一樣。',
    'NotReady 只擋新連線。早就建立好的 keep-alive 連線還連在 Pod 上，所以沒有 Ready 的 Pod 時仍然有請求成功。第 4 章的 HPA 會再遇到這件事。',
    'liveness 是給真的死掉、自己不會好的 process 用的保險。過載或被 blocking 呼叫卡住，要改程式碼。',
  ],
  hedges: ['每種設定只跑一次。', '課程沒有在 Kubernetes 上量「改成 `await`」這一輪，那一欄只有模擬。'],
  terms: ['event loop', 'Pod', 'Service', 'readinessProbe', 'livenessProbe', 'kubelet'],
  links: { chapter: CHAPTER, labs: ['labs/b3_probes', 'labs/a3_event_loop'] },
});

const ROLL = [{ t: 30, action: { type: 'rollout' }, learner: true, prompt: '服務跑得很穩。按「換版」，把 2 個 Pod 換成新的。' }];

const b4 = defineMission({
  id: 'b4',
  chapter: 3,
  lab: 'B4',
  topology: 'k8s',
  title: '流量不停，換版會掉多少請求',
  brief: '換版時用 Recreate（先全部停掉再重建），舊 Pod 全部停掉之後 6 秒，新 Pod 就 Ready。使用者感受到的停機卻有一分鐘以上。',
  options: [
    { id: 'a', text: '6 秒左右' },
    { id: 'b', text: '十幾秒' },
    { id: 'c', text: '一分鐘以上' },
  ],
  answer: 'c',
  focus: ['k8s.strategy', 'k8s.preStopSec', 'pool.size', 'k8s.maxSurge', 'k8s.maxUnavailable'],
  charts: ['rps', 'pods', 'failtypes', 'connections', 'latency', 'cpu'],
  compare: [
    { key: 'failures' },
    { key: 'belowHalfSeconds', runs: ['rolling', 'noPreStop', 'recreate'] },
    { key: 'okRpsBefore', runs: ['rolling', 'noPreStop', 'recreate'] },
    { key: 'okRpsAfter', runs: ['rolling', 'noPreStop', 'recreate'] },
    { key: 'rolloutSeconds', runs: ['rolling', 'noPreStop', 'recreate'] },
  ],
  runs: [
    k8sRun('b4_rolling', {
      id: 'rolling',
      label: 'RollingUpdate，preStop 5 秒',
      task: '2 個 Pod、100 users。跑到第 30 秒會停下來等你按「換版」。',
      watch: '先多一個新 Pod，它 Ready 了才停一個舊的。Service 旁邊的失敗數有動嗎？',
      timeline: ROLL,
    }),
    k8sRun('b4_rolling_no_prestop', {
      id: 'noPreStop',
      label: 'RollingUpdate，沒有 preStop',
      task: '把 `preStop sleep` 拉到 0 秒，再換一次版。',
      watch: '舊 Pod 關掉的那幾秒出現「拒絕」。之後 RPS 為什麼一直回不到原來的高度？',
      learner: ['k8s.preStopSec'],
      timeline: ROLL,
    }),
    k8sRun('b4_recreate', {
      id: 'recreate',
      label: 'Recreate',
      task: '換版策略改成 `Recreate`，換版。',
      watch: '新 Pod 很快就 Ready 了，RPS 卻還是 0。看 Service 裡「等不到回應」的人數。',
      learner: ['k8s.strategy'],
      timeline: ROLL,
    }),
    k8sRun('b4_deadlock', {
      id: 'deadlock',
      label: 'RollingUpdate，pool 50',
      task: '策略改回 `RollingUpdate`，把 `pool_size` 從 30 拉到 50。先看連線預算變成什麼顏色，再換版。',
      watch: '多出來的那個新 Pod 一直起不來。舊的 2 個還在服務，所以失敗是 0。',
      learner: ['k8s.strategy', 'pool.size'],
      timeline: ROLL,
    }),
  ],
  check: (r) => [
    { ok: r.rolling.failures === 0, text: 'RollingUpdate 加 preStop：0 失敗。' },
    { ok: r.noPreStop.failures > 0 && metric('okRpsAfter', r.noPreStop) < 0.85 * metric('okRpsBefore', r.noPreStop), text: '拿掉 preStop：失敗不多，但有人卡住，成功 RPS 有一分鐘少了 15% 以上。' },
    { ok: metric('belowHalfSeconds', r.recreate) >= 55, text: 'Recreate：新 Pod 早就 Ready，成功 RPS 卻有將近一分鐘掉到一半以下。' },
    { ok: (r.recreate.failuresByType.timeout ?? 0) >= 90, text: '停機那麼久，是因為幾乎所有人都在等一個已經消失的 Pod，直到逾時。' },
    {
      ok: r.deadlock.failures === 0 && metric('rolloutSeconds', r.deadlock) !== metric('rolloutSeconds', r.deadlock) && r.deadlock.events.some((e) => e.type === 'rollout_deadline_exceeded'),
      text: 'pool 50：0 失敗，但換版永遠不會完成，變成 `ProgressDeadlineExceeded`。',
    },
  ],
  outcome: (r) => {
    const outage = metric('belowHalfSeconds', r.recreate);
    return outage < 9 ? 'a' : outage < 45 ? 'b' : 'c';
  },
  explain: [
    '沒有 Pod 的時間，實測只有 6 秒。停機 61 秒，是因為 100 個請求在舊 Pod 消失時送出、沒有收到任何回應，等滿 60 秒才逾時。**停機多久由用戶端的逾時決定**，不只是 Pod 換多快。',
    '「從 Service 拿掉」和「送 SIGTERM」是同時開始的。preStop 先睡 5 秒，等新連線不再送過來，舊 Pod 才開始關。',
    '連線預算要用換版當下的 Pod 數算：(2 + 1) × 1 × 2 × 50 = 300，超過 200。第 3 個 Pod 啟動時拿不到連線，反覆重啟；`maxUnavailable: 0` 讓舊的 2 個留著，所以這是**部署失敗，不是服務中斷**。只看錯誤率不會發現，要看 `kubectl rollout status`。',
  ],
  hedges: [
    '請求為什麼卡到逾時是推論：連到已經消失的 Pod IP、沒有收到任何回應。課程沒有抓封包證實。',
    '這個靶機啟動時會把連線池預熱到滿，所以預算不夠時新 Pod 馬上失敗。一般服務用到才建立連線，會晚一點才出現 `too many clients`。',
    'pool 50 那輪實測是 0 失敗、508 RPS，第 92 秒標成 `ProgressDeadlineExceeded`。',
    '每種設定只跑一次。',
  ],
  terms: ['Pod', 'Deployment', 'rollout', 'Recreate', 'preStop', 'Service'],
  links: { chapter: CHAPTER, labs: ['labs/b4_rollout'] },
});

export default [b2, b3, b4];
