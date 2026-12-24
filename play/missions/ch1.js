/** Chapter 1: sync vs async (labs A3, A4, A6). What each one shows follows 「先押注」 in course/01-sync-vs-async.md. */
import { defineMission, labRun } from './define.js';
import { SCENARIOS } from '../sim/index.js';

const CHAPTER = 'course/01-sync-vs-async.md';
const within = (value, target, share) => Math.abs(value / target - 1) <= share;

const a3 = defineMission({
  id: 'a3',
  chapter: 1,
  lab: 'A3',
  title: '一個 blocking 呼叫，凍結整個服務',
  brief: '一個 `async def` 端點裡寫了 `time.sleep(1)`。20 個併發一直打它，RPS 只有 1 左右：event loop 被卡住，請求只能一個接一個。',
  options: [
    { id: 'a', text: '約 20' },
    { id: 'b', text: '約 10' },
    { id: 'c', text: '約 1' },
  ],
  answer: 'c',
  focus: ['endpoint.kind', 'load.users', 'probe.enabled'],
  charts: ['rps', 'latency', 'probe', 'cpu', 'lag', 'threads'],
  palette: [
    { type: 'awaitIO', ms: 1000 },
    { type: 'blockingIO', ms: 1000 },
    { type: 'cpu', ms: 84, note: 'fib(30)' },
  ],
  compare: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'probeCount' }, { key: 'probeFailures' }, { key: 'cpuPct' }],
  runs: [
    labRun('a3_async_sleep', {
      id: 'await',
      label: 'async def，await asyncio.sleep(1)',
      task: '先看正常的樣子：端點裡只有一個 `await asyncio.sleep(1)`，直接執行。',
      watch: '20 個請求同時掛起、同時回來，event loop 一直是綠的。下面的 `/healthz` 只要幾毫秒。',
    }),
    labRun('a3_sync_sleep', {
      id: 'block',
      label: 'async def，time.sleep(1)',
      task: '把 `time.sleep` 拖到 `async def` 裡，放在原本的積木上，替換掉它。',
      watch: 'event loop 變紅的時候，所有人都停在它前面，包括 `/healthz`。同時看 CPU：幾乎是 0。',
      learner: ['endpoint.program'],
    }),
    {
      id: 'thread',
      label: 'def，time.sleep(1)',
      task: '同一個 `time.sleep`，拖到右邊的 `def`。',
      watch: '20 條 thread 被佔住乾等，event loop 沒事，`/healthz` 又通了。',
      learner: ['endpoint.kind'],
      config: { ...SCENARIOS.a3_sync_sleep.config, endpoint: { kind: 'sync', program: [{ type: 'blockingIO', ms: 1000 }] } },
      seconds: 30,
      measured: null, // course/01: 「A3 沒有量『同樣的 time.sleep(1) 寫在 def 端點裡』」
    },
    labRun('a3_cpu', {
      id: 'cpu',
      label: 'async def，fib(30)',
      task: '最後換一種卡法：把 CPU 計算（`fib(30)`，約 84 ms）拖回 `async def`，替換掉 `time.sleep`。',
      watch: '症狀很像，`/healthz` 也變慢，但這次 CPU 是滿的。',
      learner: ['endpoint.kind', 'endpoint.program'],
    }),
  ],
  check: (r) => [
    { ok: within(r.block.rps, 1, 0.1), text: '`time.sleep(1)` 寫在 `async def` 裡，每秒只完成約 1 個請求。' },
    { ok: r.await.probe.failures === 0 && r.block.probe.failures >= 3, text: '不相干的 `/healthz` 也跟著逾時；換成 `await` 就一次都沒有。' },
    { ok: r.block.cpuPct < 10 && r.cpu.cpuPct > 80, text: '兩種卡法靠 CPU 分辨：`time.sleep` 時 CPU 很低，`fib(30)` 時接近一顆核心。' },
    { ok: r.thread.rps > 15 && r.thread.probe.failures === 0, text: '同樣的 `time.sleep(1)` 寫在 `def` 裡，只佔住自己的 thread，`/healthz` 不受影響。' },
  ],
  outcome: (r) => (r.block.rps < 3 ? 'c' : r.block.rps < 15 ? 'b' : 'a'),
  explain: [
    '`time.sleep` 不會交出執行權。event loop 在那 1 秒裡什麼都不能做，20 個請求只能一個接一個睡，所以每秒剛好 1 個。',
    '服務是**閒著卡死**的：CPU 很低、所有請求都慢、連健康檢查都逾時。這個組合就是 event loop 被 blocking I/O 卡住的典型症狀。上了 Kubernetes，它會讓 liveness probe 失敗。',
    '`fib(30)` 沒有任何 `await`，每次佔住 event loop 約 85 ms。寫成 `async def` 對 CPU 計算沒有任何幫助。',
  ],
  hedges: ['課程沒有量「`time.sleep(1)` 寫在 `def` 裡」這一輪，那一欄只有模擬。', '每種設定只跑一次、30 秒。'],
  terms: ['event loop', 'await', 'threadpool', 'RPS'],
  links: { chapter: CHAPTER, labs: ['labs/a3_event_loop'] },
});

const a4 = defineMission({
  id: 'a4',
  chapter: 1,
  lab: 'A4',
  title: '打真的資料庫，差多少',
  brief: '連線池 100 條、200 個併發、每個請求在資料庫等 100 ms。FastAPI 預設設定下，async（`async def`）的 RPS 比 sync（`def`）多將近一倍。',
  options: [
    { id: 'a', text: '差不多' },
    { id: 'b', text: 'async 多 30% 左右' },
    { id: 'c', text: 'async 多將近一倍' },
  ],
  answer: 'c',
  focus: ['endpoint.kind', 'load.users', 'server.threadpool', 'pool.size'],
  charts: ['rps', 'latency', 'threads', 'pool', 'cpu', 'failures'],
  palette: [{ type: 'db', holdMs: 100 }, { type: 'awaitIO', ms: 1000 }, { type: 'blockingIO', ms: 1000 }],
  compare: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  runs: [
    labRun('a4_sync_u50', {
      id: 'sync50',
      label: 'def，50 users',
      task: '從 `def`、50 個 users 開始，直接執行。',
      watch: 'threadpool 的 40 條幾乎都有人用，但門口的隊伍還短。',
    }),
    labRun('a4_sync_u200', {
      id: 'sync200',
      label: 'def，200 users',
      task: '把 `users` 從 50 拉到 200。',
      watch: '多出來的 150 人去了哪裡？看 threadpool 前面的隊伍，再看 RPS 有沒有跟著漲。',
      learner: ['load.users'],
    }),
    labRun('a4_async_u200', {
      id: 'async200',
      label: 'async def，200 users',
      task: '人數不變，把端點換成 `async def`：把積木拖到左邊那格，或直接點它的標題。',
      watch: 'threadpool 整塊沒人用。隊伍移到連線池前面，等資料庫的請求從 40 個變成將近 100 個。',
      learner: ['endpoint.kind'],
    }),
    labRun('a4_async_u50', {
      id: 'async50',
      label: 'async def，50 users',
      task: '最後把 `users` 拉回 50，看人少的時候 async 還贏不贏。',
      watch: '等待的人不多，兩種寫法都等得起。RPS 和第 1 輪比一比。',
      learner: ['load.users'],
    }),
  ],
  check: (r) => [
    { ok: r.async200.rps / r.sync200.rps > 1.5, text: '200 併發時，async 的 RPS 是 sync 的 1.5 倍以上。' },
    { ok: r.sync200.rps < r.sync50.rps * 1.05, text: 'sync 在 50 併發就到頂：人數變成 4 倍，RPS 沒有增加。' },
    { ok: r.sync200.p95Ms > r.sync50.p95Ms * 3, text: '多出來的人只是在排隊，sync 的 p95 變成 3 倍以上。' },
    { ok: r.sync50.rps > r.async50.rps, text: '50 併發時反而是 sync 比較快。' },
  ],
  outcome: (r) => {
    const ratio = r.async200.rps / r.sync200.rps;
    return ratio > 1.5 ? 'c' : ratio > 1.15 ? 'b' : 'a';
  },
  explain: [
    "sync 停在 50 併發，因為 threadpool 只有 40 條。用 Little's Law 反推實測：40 ÷ 312 RPS = 每條 thread 被一個請求佔 128 ms，其中 100 ms 在等 `pg_sleep`。第 41 個請求要等前面空出 thread 才能開始。",
    'async 不經過 threadpool，等資料庫時只是一個掛起的 coroutine，所以能同時等到連線池的 100 條。它贏在**同時能等的請求比較多**，不是執行比較快。',
    '但 484 RPS 離連線池算出來的上限（100 ÷ 0.1 秒 = 1,000）還很遠。那時 CPU 已經接近一顆核心，這是第 2 章的主題。',
  ],
  hedges: ['50 併發時 sync 為什麼比 async 快，實測數據解釋不了；模擬能重現這個順序，不代表它找到了原因。', '每個設定只跑一次、30 秒。'],
  terms: ['連線池', 'threadpool', '併發', 'RPS'],
  links: { chapter: CHAPTER, labs: ['labs/a4_sync_vs_async_db'] },
});

const a6 = defineMission({
  id: 'a6',
  chapter: 1,
  lab: 'A6',
  title: '把 threadpool 調大，sync 追得上嗎',
  brief: '承 A4，把 sync 用的 threadpool 從預設的 40 條調到 160 條，sync 就追平 async。',
  options: [
    { id: 'a', text: '還是落後 async 一大截' },
    { id: 'b', text: '追平 async' },
    { id: 'c', text: '超過 async' },
  ],
  answer: 'b',
  focus: ['server.threadpool', 'endpoint.kind', 'pool.size', 'load.users'],
  charts: ['rps', 'latency', 'threads', 'pool', 'cpu', 'memory'],
  palette: [{ type: 'db', holdMs: 100 }, { type: 'awaitIO', ms: 1000 }, { type: 'blockingIO', ms: 1000 }],
  compare: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  runs: [
    labRun('a6_sync_tp40', {
      id: 'tp40',
      label: 'def，threadpool 40',
      task: '先跑一輪 A4 的結尾當基準：`def`、200 users、threadpool 40。',
      watch: '瓶頸在 threadpool 門口。右邊的連線池有 100 條，用掉的不到一半。',
    }),
    labRun('a6_sync_tp160', {
      id: 'tp160',
      label: 'def，threadpool 160',
      task: '把 `threadpool` 從 40 拉到 160。滑桿上的刻度就是目標，也可以直接輸入數字。',
      watch: '隊伍從 threadpool 移到連線池前面，CPU 往一顆核心靠近。',
      learner: ['server.threadpool'],
    }),
    labRun('a6_async_tp160', {
      id: 'async',
      label: 'async def，threadpool 160',
      task: '對照組：其他不動，把端點換成 `async def`。',
      watch: 'threadpool 有 160 條，但一條都沒人用。RPS 和上一輪差多少？',
      learner: ['endpoint.kind'],
    }),
  ],
  check: (r) => [
    { ok: r.tp160.rps > r.tp40.rps * 1.4, text: '一行程式都沒改，只把 threadpool 調大，sync 的 RPS 就多了四成以上。' },
    { ok: within(r.tp160.rps, r.async.rps, 0.15), text: 'threadpool 160 時，sync 和 async 的 RPS 相差不到 15%。' },
    { ok: r.tp160.cpuPct > r.async.cpuPct, text: 'RPS 差不多，但 sync 花的 CPU 比較多。' },
    { ok: r.tp160.cpuPct > 80, text: 'sync 撞上的新牆是一顆核心，不再是 thread。' },
  ],
  outcome: (r) => {
    const ratio = r.tp160.rps / r.async.rps;
    return ratio < 0.85 ? 'a' : ratio > 1.15 ? 'c' : 'b';
  },
  explain: [
    'threadpool 160 時，sync 也能同時等滿連線池的 100 條，「同時能等幾個」這個差距就消失了。',
    '剩下的是每個請求的 Python CPU 工作：把 200 筆 row 轉成物件、驗證、轉 JSON。async 全在 event loop 那條 thread 上做；sync 分在很多條 thread 上，但 GIL 讓它們一次只能跑一條。兩邊撞上同一面牆：**大約一顆核心**。',
    '所以「async 比較快」有一部分其實是「預設 threadpool 40 太小」。每個請求只等 100 ms 時，調大 threadpool 通常是最便宜的第一步。',
  ],
  hedges: ['等待以秒計、同時等上千個請求的情境，課程沒有量。', '每個設定只跑一次、30 秒。'],
  terms: ['threadpool', '連線池', 'GIL'],
  links: { chapter: CHAPTER, labs: ['labs/a6_threadpool'] },
});

export default [a3, a4, a6];
