/**
 * Diagnoses: the other way round. A lab mission says what to change and what happens; a diagnosis shows what a dashboard
 * showed in a lab run and does not say who the bottleneck is. The learner looks at the system as it is, and then has to find
 * the repair: every knob of `focus` is on offer, most of them do not help, and nothing says which one does.
 *
 * The cases of one environment share their options and their knobs, so that neither gives the answer away.
 */
import { SCENARIOS } from '../sim/index.js';
import { mergePartials } from '../sim/k8s/index.js';
import { defineMission, labRun, meetsGoal, METRICS } from './define.js';
import { k8sRun, variant } from './k8s-runs.js';
import { SYMPTOMS } from './symptoms.js';

const CH0 = 'course/00-measure.md';
const CH1 = 'course/01-sync-vs-async.md';
const CH2 = 'course/02-async-limits.md';
const CH4 = 'course/04-scale-out.md';

/** Average over the run once the users are all there. */
function settled(r, key) {
  const tail = r.buckets.slice(5);
  return tail.reduce((sum, b) => sum + (b[key] ?? 0), 0) / tail.length;
}

/**
 * One case. `base` is the lab run that shows the symptom, `repair` the free round: { config: one repair that works, learner,
 * goal, reached: the claim that it worked, task, decoys }. `saw(r)` are the claims about the run as it is.
 */
function diagnosis({ no, base, repair, saw, ...mission }) {
  const asIs = { id: 'asIs', label: '現況', task: '先不改，直接執行。看請求卡在哪裡。', watch: '隊伍排在誰前面？那裡就是瓶頸。', ...base };
  const fix = { id: 'repair', label: '你的修法', free: true, seconds: asIs.seconds, measured: null, watch: '隊伍有沒有變短？目標到了沒？', ...repair };
  return defineMission({
    kind: 'diagnose',
    id: `dx${no}`,
    lab: `診斷 ${no}`,
    runs: [asIs, fix],
    check: (r) => [...saw(r.asIs), { ok: meetsGoal(fix, r.repair), text: repair.reached }],
    ...mission,
    hedges: [...(mission.hedges ?? []), '「你的修法」那一輪是你自己的設定，數字只有模擬，沒有對應的實測。'],
  });
}

const AS_IS = ['asIs'];
/** A difference that only shows in one case's table, added to the known gaps of the run. */
const withGap = (run, text) => ({ ...run, gaps: [...run.gaps, text] });

// --- one container (chapters 0 to 2)

const CONTAINER = {
  chapter: 2,
  options: [
    { id: 'attacker', text: 'Locust（攻擊端）' },
    { id: 'blocked', text: 'event loop 被卡住' },
    { id: 'threads', text: 'threadpool' },
    { id: 'pool', text: '連線池' },
    { id: 'cpu', text: '一個 process 的那顆核心' },
  ],
  focus: ['endpoint.kind', 'server.threadpool', 'pool.size', 'server.layer', 'server.cpuLimit', 'load.client', 'load.processes'],
  charts: ['cpu', 'attacker', 'pool', 'threads', 'lag', 'probe'],
  palette: [],
  /** The order in which the course rules them out: the attacker first, then what waits, then what computes. */
  outcome: ({ asIs: r }) => {
    if (r.attackerCpuPct >= 95) return 'attacker';
    if (settled(r, 'loopLagMs') > 1000 && r.cpuPct < 50) return 'blocked';
    if (r.cpuSteadyPct >= 80) return 'cpu';
    if (settled(r, 'threadsQueued') >= 5) return 'threads';
    return settled(r, 'poolWaiting') >= 5 ? 'pool' : null;
  },
};

const IDLE_ATTACKER = { patch: { load: { client: 'http', processes: 4 } }, why: 'Locust 的 CPU 很低，攻擊端沒有滿。' };
const from = (scenarioId, patch) => mergePartials(SCENARIOS[scenarioId].config, patch);

const pool = diagnosis({
  ...CONTAINER,
  no: 1,
  title: '很慢，CPU 卻很閒',
  brief: '200 個併發打這個服務，儀表板上的實測是這樣。找出瓶頸，把它修好。',
  answer: 'pool',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }, { key: 'cpuPct', runs: AS_IS }],
  base: labRun('a5_async_pool10', {}),
  repair: {
    task: '自己選旋鈕，讓 RPS 超過 200。',
    reached: '修好之後，RPS 超過 200。',
    goal: [{ key: 'rps', min: 200 }],
    config: from('a5_async_pool10', { pool: { size: 20 } }),
    learner: ['pool.size'],
    decoys: [
      { patch: { server: { threadpool: 160 } }, why: '`async def` 不走 threadpool，加大它沒有人用。' },
      { patch: { server: { cpuLimit: 4 } }, why: 'CPU 連一半都沒用到，多給核心也沒有人去用。' },
      { patch: { endpoint: { kind: 'sync' } }, why: '換成 `def` 還是那 10 條連線，兩種寫法共用同一個池子。' },
      { patch: { server: { layer: 'raw' } }, why: '每個請求借連線的時間短了一點，所以快一點點。池子還是 10 條。' },
      IDLE_ATTACKER,
    ],
  },
  saw: (r) => [
    { ok: r.p95Ms > 1000 && r.cpuPct < 50, text: '現況：p95 超過 1 秒，CPU 不到一半。' },
    { ok: settled(r, 'poolWaiting') > 100 && settled(r, 'threadsQueued') < 1, text: '一百多個請求在等連線，threadpool 沒有人排隊。' },
  ],
  explain: [
    '**怎麼看出來**：p95 很高，CPU 卻不到一半。請求不是做不完，是在等東西。RPS 153 ≈ 10 條連線 ÷ 每次佔用約 65 ms。',
    '`async def` 不走 threadpool，Locust 也很閒，剩下會讓請求等的就是連線池。',
    '修法有兩個方向：加大池子，天花板是 PostgreSQL 的 `max_connections`；或縮短每次佔用連線的時間。實測 pool 10 → 20，RPS 153 → 294。',
  ],
  hedges: ['實測沒有連線池內部的指標，「池子被借光」是用 RPS 反推的。'],
  closing: {
    title: '在正式環境會看到什麼',
    source: CH2,
    rows: [{ see: 'p95 高、CPU 低，sync 和 async 一樣慢', who: '連線池', knob: '加大池子、縮短佔用時間；天花板是資料庫的 max_connections', proof: 'A5' }],
  },
  terms: ['連線池', '併發', 'p95'],
  links: { chapter: CH2, labs: ['labs/a5_pool_starvation'] },
});

const blocked = diagnosis({
  ...CONTAINER,
  no: 2,
  title: '連健康檢查都不回',
  brief: '20 個併發打這個服務，旁邊每 0.5 秒有人打一次 `/healthz`。找出瓶頸，把它修好。',
  answer: 'blocked',
  focus: [...CONTAINER.focus, 'endpoint.program'],
  palette: [{ type: 'blockingIO', ms: 1000 }, { type: 'awaitIO', ms: 1000 }],
  signs: [{ key: 'rps' }, { key: 'cpuPct' }, { key: 'probeFailures', label: '/healthz 逾時', of: 5 }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'probeFailures', runs: AS_IS }, { key: 'cpuPct', runs: AS_IS }],
  base: labRun('a3_sync_sleep', {}),
  repair: {
    task: '自己動手，讓 RPS 超過 15，而且 `/healthz` 不再逾時。',
    reached: '修好之後，RPS 超過 15，`/healthz` 沒有逾時。',
    goal: [{ key: 'rps', min: 15 }, { key: 'probeFailures', max: 0 }],
    config: SCENARIOS.a3_async_sleep.config,
    learner: ['endpoint.program'],
    decoys: [
      { patch: { server: { threadpool: 160 } }, why: '`async def` 裡的 `time.sleep` 不經過 threadpool，它直接佔住 event loop。' },
      { patch: { server: { cpuLimit: 4 } }, why: 'CPU 用不到 3%。不是算不完，是 event loop 在睡覺。' },
      { patch: { pool: { size: 100 }, server: { layer: 'raw' } }, why: '這個端點沒有碰資料庫，連線池和資料存取層都用不到。' },
      { patch: { load: { client: 'fast', processes: 4 } }, why: '攻擊端很閒：20 個 user 都在等回應。' },
    ],
  },
  saw: (r) => [
    { ok: r.rps < 1.5 && r.cpuPct < 10, text: '現況：每秒只做完 1 個請求，CPU 幾乎是 0。' },
    { ok: r.probe.failures > 0, text: '不相干的 `/healthz` 也逾時。' },
  ],
  explain: [
    '**怎麼看出來**：CPU 幾乎是 0，連不相干的 `/healthz` 都逾時。服務是「閒著卡死」，這個組合就是 event loop 被 blocking 呼叫佔住。',
    'RPS 0.99 ≈ 1 ÷ 1 秒：`time.sleep(1)` 一次只能跑一個，其他 19 個請求和探針都排在它後面。',
    '修法：換成會 `await` 的版本，或把端點改回 `def`，讓 FastAPI 丟進 threadpool。實測換成 `await asyncio.sleep(1)` 之後是 19.2 RPS，探針 0 逾時。',
  ],
  closing: {
    title: '在正式環境會看到什麼',
    source: CH1,
    rows: [{ see: '業務端點變慢、`/healthz` 也變慢、CPU 很低', who: '`async def` 裡有 blocking I/O', knob: '改回 `def`、把那一段丟進 thread，或換成 async 版本的函式庫', proof: 'A3 的實驗 A' }],
  },
  terms: ['event loop', 'await', 'threadpool'],
  links: { chapter: CH1, labs: ['labs/a3_event_loop'] },
});

const threads = diagnosis({
  ...CONTAINER,
  no: 3,
  title: '又是很慢，CPU 沒滿',
  brief: '200 個併發打這個服務，儀表板上的實測是這樣。找出瓶頸，把它修好。',
  answer: 'threads',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }, { key: 'cpuPct', runs: AS_IS }],
  base: labRun('a6_sync_tp40', {}),
  repair: {
    task: '自己選旋鈕，讓 RPS 超過 400。',
    reached: '修好之後，RPS 超過 400。',
    goal: [{ key: 'rps', min: 400 }],
    config: SCENARIOS.a6_sync_tp160.config,
    learner: ['server.threadpool'],
    decoys: [
      { patch: { pool: { size: 50 } }, why: '連線池 100 條只借出 40 條左右，改它的大小沒有差別。' },
      { patch: { server: { cpuLimit: 4 } }, why: 'CPU 沒有滿，而且一個 process 本來就只用得到一顆核心。' },
      { patch: { server: { layer: 'raw' } }, why: '每個請求佔 thread 的時間短了一點，所以快一些。門口還是只有 40 條 thread。' },
      IDLE_ATTACKER,
    ],
  },
  saw: (r) => [
    { ok: r.p95Ms > 500 && r.cpuSteadyPct < 80, text: '現況：p95 超過半秒，CPU 沒有滿。' },
    { ok: settled(r, 'threadsQueued') > 100 && settled(r, 'poolWaiting') < 1, text: '一百多個請求在 threadpool 門口排隊，連線池沒有人等。' },
  ],
  explain: [
    '**怎麼看出來**：p95 高、CPU 沒滿，儀表板和連線池不夠時長得一樣。差別在端點是 `def`：每個請求要先拿到一條 thread。RPS 265 ≈ 40 條 thread ÷ 每次佔用約 150 ms。',
    '連線池有 100 條，但 40 條 thread 最多只借得走 40 條。所以要先看請求走哪條路，再看哪個數字先用完。',
    '修法：調大 threadpool，或改成 `async def`。實測 40 → 160 條，RPS 265 → 478，然後撞上一顆核心。',
  ],
  closing: {
    title: '在正式環境會看到什麼',
    source: CH1,
    rows: [{ see: '業務端點變慢、`/healthz` 正常', who: '請求在別處排隊：threadpool、連線池、資料庫本身', knob: 'threadpool：調大 `THREADPOOL_SIZE`，或改成 `async def`', proof: 'A6：40 → 160 條，265 → 478 RPS' }],
  },
  terms: ['threadpool', '連線池', 'GIL'],
  links: { chapter: CH1, labs: ['labs/a6_threadpool'] },
});

const core = diagnosis({
  ...CONTAINER,
  no: 4,
  title: '第二顆核心一直空著',
  brief: '200 個併發打這個服務。容器有 2 顆核心，儀表板上的實測是這樣。找出瓶頸，把它修好。',
  answer: 'cpu',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuSteadyPct', label: '靶機 CPU（2 核 = 200%）' }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }, { key: 'cpuSteadyPct', runs: AS_IS }],
  base: withGap(labRun('a5_async_pool100', {}), '穩態 CPU 模擬約 88%，實測 99.5%。RPS 只差 3%。'),
  repair: {
    task: '自己選旋鈕，讓 RPS 超過 900。',
    reached: '修好之後，RPS 超過 900。',
    goal: [{ key: 'rps', min: 900 }],
    config: from('a5_async_pool100', { server: { layer: 'core' } }),
    learner: ['server.layer'],
    decoys: [
      { patch: { server: { cpuLimit: 4 } }, why: '容器本來就有 2 顆核心，第二顆一直空著：一個 process 只用得到一顆。' },
      { patch: { server: { threadpool: 160 } }, why: '`async def` 不走 threadpool，加大它沒有人用。' },
      { patch: { endpoint: { kind: 'sync' } }, why: '換成 `def`，每個請求還多了 thread 切換的成本，同一顆核心做得更少。' },
      { patch: { pool: { size: 50 } }, why: '池子變小只會更慢。變大也不行：兩個 engine 各 100 條，PostgreSQL 的 200 條已經用完。' },
      IDLE_ATTACKER,
    ],
  },
  saw: (r) => [
    { ok: r.cpuSteadyPct > 80 && r.cpuSteadyPct < 110, text: '現況：CPU 停在一顆核心左右，第二顆沒有用到。' },
    { ok: settled(r, 'loopQueued') > 20, text: '幾十個請求在等 event loop 輪到自己。' },
  ],
  explain: [
    '**怎麼看出來**：容器有 2 顆核心，CPU 卻停在一顆左右（實測穩態 99.5%）。一個 Python process 只用得到一顆，這就是它的上限。',
    '畫面上連線池前面也有隊伍，但那是結果，不是原因：連線借出去之後，要等 event loop 有空才還得回來。實測池子從 50 加到 100，RPS 只多 6%。',
    '單機能做的是降低每個請求的 CPU：ORM 換成 Core 或 raw、少撈資料。再往上就要更多 process，第 3、4 章接著做。',
  ],
  closing: {
    title: '在正式環境會看到什麼',
    source: CH2,
    rows: [{ see: 'CPU 接近一顆核心，RPS 不再跟著併發漲', who: 'event loop 的 CPU', knob: '降低每請求 CPU：Core、raw、少撈資料；天花板是一顆核心', proof: 'A7' }],
  },
  terms: ['worker', 'event loop', 'ORM'],
  links: { chapter: CH2, labs: ['labs/a5_pool_starvation', 'labs/a7_orm_cost'] },
});

const attacker = diagnosis({
  ...CONTAINER,
  no: 5,
  title: '靶機很閒，RPS 卻上不去',
  brief: '300 個併發打幾乎不做事的 `/healthz`，儀表板上的實測是這樣。再加 users，RPS 也不會更高。找出瓶頸，把它修好。',
  answer: 'attacker',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'attackerCpuPct', runs: AS_IS }, { key: 'cpuPct', runs: AS_IS }],
  base: labRun('a2_http', {}),
  repair: {
    task: '自己選旋鈕，讓 RPS 超過 10,000。',
    reached: '修好之後，RPS 超過 10,000。',
    goal: [{ key: 'rps', min: 10000 }],
    config: SCENARIOS.a2_fast.config,
    learner: ['load.client'],
    decoys: [
      { patch: { server: { cpuLimit: 4 } }, why: '靶機的 CPU 沒有滿，多給核心沒有人用。' },
      { patch: { server: { threadpool: 160, layer: 'raw' }, pool: { size: 100 }, endpoint: { kind: 'sync' } }, why: '`/healthz` 不碰資料庫。靶機這一側沒有任何東西在排隊。' },
    ],
  },
  saw: (r) => [
    { ok: r.attackerCpuPct > 95 && r.cpuPct < 60, text: '現況：Locust 的 CPU 滿了，靶機還有一半以上是空的。' },
    { ok: settled(r, 'loopQueued') < 5 && settled(r, 'poolWaiting') < 1, text: '靶機裡沒有隊伍。' },
  ],
  explain: [
    '**怎麼看出來**：靶機 CPU 只有 23%，延遲也很低，RPS 卻不再漲。靶機沒有任何東西滿了，滿的是 Locust：實測它的 CPU 是 100%。',
    '這個數字量到的是壓測工具的上限，不是靶機的。換成 `FastHttpUser` 之後，同一台靶機是 20,349 RPS。',
    '所以每一份壓測報告都要附攻擊端每個 process 的 CPU。任何一個接近 100%，RPS 就只是靶機能力的下限。',
  ],
  closing: {
    title: '在正式環境會看到什麼',
    source: CH0,
    rows: [{ see: '攻擊端有一個 process 的 CPU 接近 100%，靶機沒有東西滿', who: 'Locust，不是靶機', knob: '換 `FastHttpUser`、加 Locust process；先用 `/healthz` 量天花板', proof: 'A2：4,829 → 20,349 RPS' }],
  },
  terms: ['users', 'RPS', 'p95'],
  links: { chapter: CH0, labs: ['labs/a2_attacker_bottleneck'] },
});

// --- a cluster (chapters 3 and 4)

const busiestPod = (r) => Math.max(...r.buckets.at(-1).processes.map((process) => process.cpuPct));
const allReady = (r) => METRICS.readyPods.get(r) >= r.buckets.at(-1).podsDesired;

const CLUSTER = {
  chapter: 4,
  topology: 'k8s',
  options: [
    { id: 'podcpu', text: '每個 Pod 的 CPU' },
    { id: 'pool', text: '每個 Pod 的連線池' },
    { id: 'budget', text: '連線預算（`max_connections`）' },
    { id: 'pgbouncer', text: 'PgBouncer 的 server 連線' },
  ],
  focus: ['k8s.replicas', 'server.cpuLimit', 'server.workers', 'pool.size', 'db.maxConnections', 'pgbouncer.enabled', 'pgbouncer.defaultPoolSize'],
  charts: ['podcpu', 'pods', 'connections', 'pool', 'pgbouncer'],
  palette: [],
  outcome: ({ asIs: r }) => {
    if (!allReady(r)) return 'budget';
    if (settled(r, 'pgbouncerWaiting') >= 5) return 'pgbouncer';
    if (busiestPod(r) >= 85) return 'podcpu';
    return settled(r, 'poolWaiting') >= 5 ? 'pool' : null;
  },
};

/** The row of the chapter's table that a lab run stands for. */
const symptom = (scenarioId) => {
  const { see, who, knob, proof } = SYMPTOMS.find((row) => row.scenario === scenarioId);
  return { title: '在正式環境會看到什麼', source: CH4, rows: [{ see, who, knob, proof }] };
};

const PLENTY = { patch: { db: { maxConnections: 400 }, pgbouncer: { enabled: true, defaultPoolSize: 150 } }, why: '連線還很夠：PostgreSQL 的 200 條只用了 40 條。' };

const podCpu = diagnosis({
  ...CLUSTER,
  no: 6,
  title: '一個 Pod，RPS 上不去',
  brief: '1 個 Pod、CPU limit 1 核，100 個併發。儀表板上的實測是這樣。找出瓶頸，把它修好。',
  answer: 'podcpu',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct', label: 'Pod CPU（整輪平均）' }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }],
  base: k8sRun('c1_pods1', { measured: { cpuPct: [74, 80] } }),
  repair: {
    task: '自己動手，讓 RPS 超過 1,000。',
    reached: '修好之後，RPS 超過 1,000。',
    goal: [{ key: 'rps', min: 1000 }],
    config: variant('c1_pods1', { k8s: { replicas: 2 } }),
    learner: ['k8s.replicas'],
    decoys: [
      { patch: { server: { cpuLimit: 2 } }, why: '一個 process 最多用到大約 1 核，limit 給到 2 也用不到。' },
      { patch: { pool: { size: 50 } }, why: '池子前面的隊伍變短了，RPS 卻只多一成：連線要等 event loop 有空才還得回來，而它的那顆核心已經滿了。' },
      { patch: { server: { workers: 2 } }, why: '多了一個 process，但 CPU limit 還是 1 核，兩個 worker 分同一顆。' },
      PLENTY,
    ],
  },
  saw: (r) => [
    { ok: busiestPod(r) > 85, text: '現況：這個 Pod 的 CPU 貼著 1 核的 limit。' },
    { ok: allReady(r) && METRICS.dbConnections.get(r) < 100, text: 'Pod 是 Ready 的，PostgreSQL 的連線還用不到一半。' },
  ],
  explain: [
    '**怎麼看出來**：只有 1 個 Pod，它的 CPU 貼著 limit。一個 process 一顆核心，所以加大 limit 也用不到（B2 實測 1 → 2 核，519 → 516 RPS）。',
    '連線池前面有隊伍，但那是結果：連線要等 event loop 有空才還得回來。模擬裡把 pool 從 20 加到 50，RPS 只多一成。',
    '要更多吞吐量就要更多 process。實測 1 → 2 個 Pod，517 → 1,010 RPS；同一個 Pod 開 2 個 worker、limit 給 2 核，是 1,012 RPS。',
  ],
  hedges: ['實測的 CPU 是整輪平均，包含 spawn 與收尾，所以只顯示 74–80%；cgroup 量到的節流比例 ≤ 0.4%。', '實測加 Pod 時 users 也等比例增加；這裡的 users 固定是 100。'],
  closing: symptom('c1_pods1'),
  terms: ['Pod', 'CPU limit', 'worker'],
  links: { chapter: CH4, labs: ['labs/c1_replicas', 'labs/b2_resources'] },
});

const budget = diagnosis({
  ...CLUSTER,
  no: 7,
  title: '零失敗，卻少了一份吞吐量',
  brief: '4 個 Pod、400 個併發。儀表板上的實測是這樣。找出瓶頸，把它修好。',
  answer: 'budget',
  signs: [{ key: 'failures' }, { key: 'readyPods', label: 'Ready 的 Pod', of: 4 }, { key: 'dbConnections', label: 'PostgreSQL 連線', of: 200 }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'readyPods', runs: AS_IS }, { key: 'dbConnections', runs: AS_IS }, { key: 'failures', runs: AS_IS }],
  base: k8sRun('c1_overflow', {}),
  repair: {
    task: '自己動手，讓 4 個 Pod 都 Ready，RPS 超過 1,900。',
    reached: '修好之後，4 個 Pod 都 Ready，RPS 超過 1,900。',
    goal: [{ key: 'readyPods', min: 4, label: 'Ready 的 Pod' }, { key: 'rps', min: 1900 }],
    config: variant('c1_overflow', { pool: { size: 20 } }),
    learner: ['pool.size'],
    decoys: [
      { patch: { server: { cpuLimit: 2 } }, why: 'Pod 起不來不是因為 CPU：它在啟動時就搶不到連線。' },
      { patch: { server: { workers: 2 } }, why: '每個 worker 各開一份連線池，預算超得更多。' },
      { patch: { k8s: { replicas: 5 } }, why: '少一個 Pod 就放得下，但吞吐量也少一份；再多加 Pod，一樣搶不到連線。' },
      { patch: { pgbouncer: { enabled: true } }, why: 'PgBouncer 進來之後 Pod 都起得來。但 server 連線預設只有 20 條，交易全在它門口排隊。' },
    ],
  },
  saw: (r) => [
    { ok: !allReady(r) && r.failures === 0, text: '現況：只有 3 個 Pod 起得來，而且 0 失敗。' },
    { ok: METRICS.dbConnections.get(r) === 180, text: 'PostgreSQL 的連線停在 180 條：3 個 Pod × 2 個 engine × 30。' },
  ],
  explain: [
    '**怎麼看出來**：0 失敗，但 Ready 的 Pod 只有 3 / 4，PostgreSQL 的連線停在 180 條。4 × 2 × 30 = 240 條，超過 `max_connections` 的 200。',
    '第 4 個 Pod 啟動時搶不到連線，一直重啟。Service 只把流量送給 Ready 的 Pod，所以沒有錯誤，只是少了一個 Pod：實測 1,539 RPS，是 4 個 Pod 時的 79%。',
    '修法：把 pool 降到預算放得下、提高 `max_connections`，或加 PgBouncer 並把 server 連線開夠。換版時還會多一個 Pod，預算要連它一起算。',
  ],
  hedges: ['這一輪實測只跑一次、60 秒。'],
  closing: symptom('c1_overflow'),
  terms: ['Pod', '連線池', 'CrashLoopBackOff'],
  links: { chapter: CH4, labs: ['labs/c1_replicas'] },
});

const servers = diagnosis({
  ...CLUSTER,
  no: 8,
  title: 'Pod 很閒，p95 兩秒多',
  brief: '4 個 Pod 經過 PgBouncer 連資料庫，400 個併發，每個交易佔住連線 100 ms。找出瓶頸，把它修好。',
  answer: 'pgbouncer',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct', label: '4 個 Pod 的 CPU 加總' }, { key: 'dbConnections', label: 'PostgreSQL 連線', of: 200 }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }, { key: 'dbConnections', runs: AS_IS }, { key: 'waitingClients', runs: AS_IS }],
  base: k8sRun('c2_s_pgb20', { measured: { cpuPct: [57, 59] } }),
  repair: {
    task: '自己動手，讓 RPS 超過 600。',
    reached: '修好之後，RPS 超過 600。',
    goal: [{ key: 'rps', min: 600 }],
    config: variant('c2_s_pgb20', { pgbouncer: { defaultPoolSize: 80 } }),
    learner: ['pgbouncer.defaultPoolSize'],
    decoys: [
      { patch: { pool: { size: 50 } }, why: 'app 這邊的池子再大，PgBouncer 後面還是只有 20 條 server 連線。' },
      { patch: { k8s: { replicas: 8 } }, why: 'Pod 再多，交易還是擠同樣 20 條 server 連線。' },
      { patch: { server: { cpuLimit: 2, workers: 2 } }, why: 'Pod 的 CPU 很閒，請求在等的是連線。' },
      { patch: { db: { maxConnections: 400 } }, why: 'PostgreSQL 只被用了 20 條，它的上限不是問題。' },
    ],
  },
  saw: (r) => [
    { ok: r.p95Ms > 1500 && busiestPod(r) < 50, text: '現況：p95 超過 1.5 秒，每個 Pod 的 CPU 都不到一半。' },
    { ok: METRICS.dbConnections.get(r) === 20 && settled(r, 'pgbouncerWaiting') > 20, text: 'PostgreSQL 只看到 20 條連線，幾十個 client 在 PgBouncer 門口排隊。' },
  ],
  explain: [
    '**怎麼看出來**：Pod 的 CPU 很閒、p95 兩秒多，PostgreSQL 只看到 20 條連線，剛好是 `DEFAULT_POOL_SIZE`。RPS 187 ≈ 20 條 ÷ 0.1 秒。',
    '交易在 PgBouncer 門口排隊：實測平均 55 個 client 在等。加 Pod、加大 app 的池子，都繞不過這 20 條。',
    '修法：加大 `DEFAULT_POOL_SIZE`，上限是 `max_connections`。實測 20 → 80 條，187 → 728 RPS。',
  ],
  closing: symptom('c2_s_pgb20'),
  terms: ['PgBouncer', 'transaction pooling', '連線池'],
  links: { chapter: CH4, labs: ['labs/c2_pgbouncer'] },
});

const pods = diagnosis({
  ...CLUSTER,
  no: 9,
  title: '4 個 Pod 都很閒，還是慢',
  brief: '4 個 Pod 直連資料庫，400 個併發，每個交易佔住連線 100 ms。找出瓶頸，把它修好。',
  answer: 'pool',
  signs: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct', label: '4 個 Pod 的 CPU 加總' }, { key: 'dbConnections', label: 'PostgreSQL 連線', of: 200 }],
  compare: [{ key: 'rps', runs: AS_IS }, { key: 'p95Ms', runs: AS_IS }, { key: 'dbConnections', runs: AS_IS }],
  base: k8sRun('c2_s_direct', { measured: { rps: [714, 710], cpuPct: [133, 129] } }),
  repair: {
    task: '這一題要動兩個地方。讓 RPS 超過 1,100，4 個 Pod 都要 Ready。',
    reached: '修好之後，RPS 超過 1,100，4 個 Pod 都 Ready。',
    goal: [{ key: 'rps', min: 1100 }, { key: 'readyPods', min: 4, label: 'Ready 的 Pod' }],
    config: variant('c2_s_direct', { pool: { size: 50 }, pgbouncer: { enabled: true, defaultPoolSize: 150 } }),
    learner: ['pool.size', 'pgbouncer.enabled', 'pgbouncer.defaultPoolSize'],
    decoys: [
      { patch: { server: { cpuLimit: 2 } }, why: 'Pod 的 CPU 只用了三成，請求在等的是連線。' },
      { patch: { server: { workers: 2 } }, why: '每個 worker 各開一份連線池，預算超過 200 條，有 Pod 起不來。' },
      { patch: { k8s: { replicas: 8 } }, why: '多一個 Pod 就多一份連線池，所以快一點。但 5 個 Pod 就把 PostgreSQL 的 200 條用完了。' },
      { patch: { pool: { size: 50 } }, why: '直連時 4 個 Pod × 2 個 engine × pool 不能超過 200 條，pool 最多 25。先把預算空出來。' },
      { patch: { pgbouncer: { enabled: true } }, why: 'PgBouncer 的 server 連線預設只有 20 條，比直連時用到的 80 條還少。' },
      { patch: { pgbouncer: { enabled: true, defaultPoolSize: 150 } }, why: '預算空出來了，但每個 Pod 的池子還是 20 條：4 × 20 ÷ 0.1 秒，上限沒有變。' },
      { patch: { db: { maxConnections: 400 } }, why: 'PostgreSQL 的上限放寬了，但每個 Pod 的池子還是 20 條。' },
    ],
  },
  saw: (r) => [
    { ok: busiestPod(r) < 50 && r.p95Ms > 500, text: '現況：每個 Pod 的 CPU 都不到一半，p95 卻超過半秒。' },
    { ok: allReady(r) && settled(r, 'poolWaiting') > 100, text: '4 個 Pod 都 Ready，幾百個請求在等自己 Pod 裡的連線。' },
  ],
  explain: [
    '**怎麼看出來**：Pod 的 CPU 只用三成，p95 卻很高。每個 Pod 的 async 池子 20 條，4 個 Pod 共 80 條；RPS 712 ≈ 80 條 ÷ 0.1 秒。',
    '直接加大 pool 會撞上連線預算：4 × 2 × pool ≤ 200，最多 25。PostgreSQL 看到的 160 條裡，有 80 條是 sync engine 開著沒用的。',
    '所以要兩步：先用 PgBouncer 把閒置連線佔掉的預算空出來，server 連線要開夠；再加大每個 Pod 的池子。這個組合課程沒有實測，只有模擬。',
  ],
  hedges: ['表裡的實測 RPS 是兩次各自的值，課程引用的是平均 712。'],
  closing: symptom('c2_s_direct'),
  terms: ['連線池', 'PgBouncer', 'Pod'],
  links: { chapter: CH4, labs: ['labs/c2_pgbouncer', 'labs/c1_replicas'] },
});

export const CONTAINER_CASES = [pool, blocked, threads, core, attacker];
export const CLUSTER_CASES = [podCpu, budget, servers, pods];
