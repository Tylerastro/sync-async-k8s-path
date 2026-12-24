/** Chapter 0: learning to measure (labs A1, A2). What each one shows follows 「先押注」 in course/00-measure.md. */
import { SCENARIOS } from '../sim/index.js';
import { defineMission, labRun } from './define.js';

const CHAPTER = 'course/00-measure.md';
const within = (value, target, share) => Math.abs(value / target - 1) <= share;

const a1 = defineMission({
  id: 'a1',
  chapter: 0,
  lab: 'A1',
  title: '100 個 users，為什麼不是 100 RPS',
  brief: 'Locust 開 100 個 users，每個 user 收到回應後，隨機等 1–3 秒再發下一個。伺服器大約 0.1 秒回應。整體大約是 50 RPS，不是 100：每個 user 大部分時間都在等待間隔裡。',
  options: [
    { id: 'a', text: '約 100' },
    { id: 'b', text: '約 50' },
    { id: 'c', text: '約 10' },
  ],
  answer: 'b',
  focus: ['load.users', 'load.waitMin', 'pool.size'],
  charts: ['rps', 'users', 'latency', 'pool'],
  formula: 'little',
  compare: [{ key: 'rps' }, { key: 'avgMs' }, { key: 'p95Ms' }],
  runs: [
    labRun('a1_users10', {
      id: 'u10',
      label: '10 users，between(1, 3)',
      task: '先看 10 個人的樣子，直接執行。',
      watch: 'Locust 的「等回應」：同一時間在路上的請求有幾個？其他 user 在等待間隔裡。',
    }),
    labRun('a1_users100', {
      id: 'u100',
      label: '100 users，between(1, 3)',
      task: '把 `users` 從 10 拉到 100。',
      watch: '人數變成 10 倍，RPS 呢？看上面那條式子：一個 user 繞一圈，大部分時間花在哪裡。',
      learner: ['load.users'],
    }),
    {
      id: 'nowait',
      label: '100 users，constant(0)',
      task: '人數不動，把 `wait_time` 換成 `constant(0)`：收到回應就立刻送下一個。',
      watch: 'users 還是 100 個，RPS 卻完全不同。現在每個人都在等回應，連線池前面也開始排隊。',
      learner: ['load.waitMin', 'load.waitMax'],
      config: { ...SCENARIOS.a1_users100.config, load: { ...SCENARIOS.a1_users100.config.load, waitMin: 0, waitMax: 0 } },
      seconds: 40,
      measured: null,
    },
  ],
  check: (r) => [
    { ok: within(r.u100.rps, 100 / (2 + r.u100.avgMs / 1000), 0.05), text: '100 users 的 RPS 和 users ÷ (回應時間 ＋ 等待間隔) 算出來的差不到 5%。' },
    { ok: within(r.u100.rps / r.u10.rps, 10, 0.1), text: 'users 變成 10 倍，RPS 也大約變成 10 倍。' },
    { ok: r.u100.p95Ms < 200, text: 'p95 一直很低：靶機很閒，沒有排隊。限制 RPS 的是 `wait_time`。' },
    { ok: r.nowait.rps > r.u100.rps * 3 && within(r.nowait.rps, 100 / (r.nowait.avgMs / 1000), 0.05), text: '同樣 100 個人，拿掉等待間隔後 RPS 變成 3 倍以上，同一條式子依然成立。' },
  ],
  outcome: (r) => (r.u100.rps > 75 ? 'a' : r.u100.rps > 25 ? 'b' : 'c'),
  explain: [
    "Little's Law：users = RPS × (回應時間 ＋ 等待間隔)。用實測代入：48.15 × (0.0969 ＋ 2.0) = 101，和 100 個 users 差 1%。",
    '每個 user 大部分時間花在等待間隔，不在等伺服器，所以 RPS 由 users 和 `wait_time` 決定，**不是靶機的能力**。真正同時在靶機裡的請求只有 48.15 × 0.0969 ≈ 4.7 個。',
    '`constant(0)` 時每個 user 永遠有一個請求在路上，users 數就等於併發數。A2 到 A7 都用它，才能直接控制「同時有幾個請求在靶機裡」。',
  ],
  hedges: ['課程沒有在 A1 量過 `constant(0)`，那一輪只有模擬。', '實測每輪 40 秒、只跑一次。三輪的 p95 差 20 ms，在 Locust 分桶的精度附近，不要解讀成趨勢。'],
  terms: ['users', 'RPS', '併發'],
  links: { chapter: CHAPTER, labs: ['labs/a1_locust_basics'] },
});

const a2 = defineMission({
  id: 'a2',
  chapter: 0,
  lab: 'A2',
  title: '量到的是靶機，還是 Locust',
  brief: '同一台靶機、同一個幾乎不做事的端點 `/healthz`、同樣 300 users，只把 Locust 的 client 從 `HttpUser` 換成 `FastHttpUser`，RPS 就多好幾倍。先滿的是 Locust，不是靶機。',
  options: [
    { id: 'a', text: '差不多' },
    { id: 'b', text: '多 20% 左右' },
    { id: 'c', text: '多好幾倍' },
  ],
  answer: 'c',
  focus: ['load.client', 'load.processes', 'load.users'],
  charts: ['rps', 'latency', 'attacker', 'cpu'],
  formula: 'sides',
  compare: [{ key: 'rps' }, { key: 'attackerCpuPct' }, { key: 'cpuPct' }, { key: 'p95Ms' }],
  runs: [
    labRun('a2_http', {
      id: 'http',
      label: 'HttpUser',
      task: '先用 Locust 預設的 `HttpUser` 打，直接執行。',
      watch: '哪一邊先紅？比較左邊 Locust 自己的 CPU 和中間靶機的 CPU。',
    }),
    labRun('a2_fast', {
      id: 'fast',
      label: 'FastHttpUser',
      task: '把 `Locust client` 換成 `FastHttpUser`，其他都不動。',
      watch: 'RPS 跳上去了，靶機一行程式都沒改。這次 Locust 還有餘裕嗎？',
      learner: ['load.client'],
    }),
    labRun('a2_fast_p4', {
      id: 'p4',
      label: 'FastHttpUser，4 個 process',
      task: 'Locust 還是滿的。把 `Locust processes` 從 1 拉到 4，讓它用 4 顆核心。',
      watch: '換邊了：Locust 有餘裕，靶機的那一顆核心滿了。',
      learner: ['load.processes'],
    }),
  ],
  check: (r) => [
    { ok: r.fast.rps > r.http.rps * 3, text: '只換 client，RPS 就變成 3 倍以上。' },
    { ok: r.http.attackerCpuPct > 95 && r.http.cpuPct < 60, text: '`HttpUser` 時 Locust 的 CPU 是滿的，靶機還有一大半空著。' },
    { ok: r.fast.attackerCpuPct > 95, text: '換成 `FastHttpUser` 之後，先滿的還是 Locust。' },
    { ok: r.p4.attackerCpuPct < 200 && r.p4.cpuSteadyPct > 90, text: '給 Locust 4 個 process，靶機的一顆核心才終於滿了。' },
  ],
  outcome: (r) => {
    const ratio = r.fast.rps / r.http.rps;
    return ratio > 2 ? 'c' : ratio > 1.1 ? 'b' : 'a';
  },
  explain: [
    '第一輪的 4,829 RPS 是 Locust 單一 process 用 `requests` 發請求的上限，和靶機無關。實測時攻擊機 100%、靶機只有 23%。',
    '第三輪攻擊機有 4 顆核心可用，只用了 1.2 顆；靶機穩態 96%，這時才量到靶機。靶機是 1 個 uvicorn worker，也就是一條 event loop，用滿就是**一顆核心**。',
    '三輪實測的 p95 是 19、16、14 ms，幾乎看不出差別。**光看 Locust 報表分辨不出瓶頸在哪一邊**，一定要同時看兩邊的 CPU。後面的 lab 都用單一 process 的 `FastHttpUser`。',
  ],
  hedges: ['`/healthz` 幾乎不做事，量到的是攻擊機加網路加框架的天花板，不代表任何業務端點的能力。', '第三輪靶機已經是瓶頸，所以 25,690 不是 `FastHttpUser` × 4 的上限。', '每種設定只跑一次、30 秒。'],
  terms: ['users', 'RPS'],
  links: { chapter: CHAPTER, labs: ['labs/a2_attacker_bottleneck'] },
});

export default [a1, a2];
