/** Chapter 2: the limits of async (labs A5, A7, A8). What each one shows follows 「先押注」 in course/02-async-limits.md. */
import { MEASURED, SCENARIOS } from '../sim/index.js';
import { defineMission, labRun } from './define.js';

const CHAPTER = 'course/02-async-limits.md';
const within = (value, target, share) => Math.abs(value / target - 1) <= share;

/** A difference that only shows in one mission's table, added to the known gaps of the run. */
const withGap = (run, text) => ({ ...run, gaps: [...run.gaps, text] });

const a5 = defineMission({
  id: 'a5',
  chapter: 2,
  lab: 'A5',
  title: '連線池不夠，寫成 async 也沒用',
  brief: '連線池只有 10 條、200 個併發、每次查詢在資料庫裡等 50 ms。async 和 sync 差不多快：兩種寫法都在等同一個連線池。',
  options: [
    { id: 'a', text: 'async 快很多' },
    { id: 'b', text: '差不多' },
    { id: 'c', text: 'sync 快很多' },
  ],
  answer: 'b',
  focus: ['pool.size', 'endpoint.kind', 'server.threadpool', 'load.users'],
  charts: ['rps', 'pool', 'cpu', 'latency', 'threads', 'connections'],
  formula: 'pool',
  palette: [{ type: 'db', holdMs: 50 }, { type: 'awaitIO', ms: 1000 }, { type: 'blockingIO', ms: 1000 }],
  compare: [{ key: 'rps' }, { key: 'p95Ms' }, { key: 'cpuPct' }],
  runs: [
    labRun('a5_sync_pool10', {
      id: 'sync10',
      label: 'def，pool 10',
      task: '先跑 `def`、連線池 10 條，直接執行。',
      watch: 'threadpool 有 40 條，但只有 10 個請求借得到連線。其他 thread 在做什麼？',
    }),
    labRun('a5_async_pool10', {
      id: 'async10',
      label: 'async def，pool 10',
      task: '把端點換成 `async def`：拖積木到左邊，或點它的標題。',
      watch: '連線池一直是紅的：10 條全借出去，後面一長串隊伍。CPU 呢？',
      learner: ['endpoint.kind'],
    }),
    labRun('a5_async_pool20', {
      id: 'async20',
      label: 'async def，pool 20',
      task: '把 `pool_size` 從 10 拉到 20。',
      watch: '連線變成兩倍。RPS 有沒有跟著變成兩倍？',
      learner: ['pool.size'],
    }),
    withGap(labRun('a5_async_pool50', {
      id: 'async50',
      label: 'async def，pool 50',
      task: '再拉到 50。',
      watch: 'CPU 開始往一顆核心靠近。',
      learner: ['pool.size'],
    }), 'pool 50 這一輪，模擬的 RPS 比實測低約 13%，所以 50 到 100 的增幅看起來比較大：模擬多約 20%，實測只多 6%。'),
    labRun('a5_async_pool100', {
      id: 'async100',
      label: 'async def，pool 100',
      task: '再加倍到 100。兩個 engine 各開 100 條，PostgreSQL 的 200 條剛好用完。',
      watch: '池子又大了一倍，RPS 多了多少？看隊伍換到哪裡去了。',
      learner: ['pool.size'],
    }),
    labRun('a5_sync_pool100', {
      id: 'sync100',
      label: 'def，pool 100',
      task: '最後換回 `def`，對照一下。',
      watch: '100 條連線用不到一半：門口的 threadpool 只有 40 條。',
      learner: ['endpoint.kind'],
    }),
  ],
  check: (r) => [
    { ok: within(r.async10.rps, r.sync10.rps, 0.15), text: '連線池 10 條時，sync 和 async 的 RPS 相差不到 15%。' },
    { ok: r.async10.p95Ms > 1000 && r.async10.cpuPct < 50, text: '池子不夠的樣子：p95 超過 1 秒，CPU 卻不到一半。' },
    { ok: r.async20.rps > r.async10.rps * 1.6, text: '池子從 10 加到 20，RPS 多了六成以上。' },
    { ok: r.async100.rps < r.async50.rps * 1.35 && r.async100.cpuPct > 80, text: '從 50 加到 100，池子加倍但 RPS 遠遠沒有加倍：CPU 已經接近一顆核心。' },
    { ok: r.async100.rps > r.sync100.rps * 1.25, text: '池子夠大之後，async 才領先。' },
  ],
  outcome: (r) => {
    const ratio = r.async10.rps / r.sync10.rps;
    return ratio > 1.25 ? 'a' : ratio < 0.8 ? 'c' : 'b';
  },
  explain: [
    '兩種寫法共用同一個瓶頸：連線池。改寫成 async 不會讓池子變大。',
    '**症狀**：RPS 卡在一個和 CPU 無關的數字、p95 很高、CPU 很低。延遲高是因為在池子前面排隊，不是因為伺服器忙。',
    '用實測反推每條連線被佔多久：10 ÷ 153.4 RPS = 65 ms。查詢只等 50 ms，多出來的約 15 ms 是撈資料、轉成物件時連線還借著的時間。所以縮短佔用時間和加大池子一樣有效。',
    '池子一大，瓶頸就換人：實測 pool 50 到 100 只多 6%（529 → 562），穩態 CPU 已經 99.5%。sync 停在 390 左右，那是 threadpool 40 條的牆。',
  ],
  hedges: ['實測沒有連線池內部的指標，「池子被借光」是用 RPS 反推的；借出數和等待數只有模擬看得到。', '每個設定只跑一次、30 秒。'],
  terms: ['連線池', '併發', 'threadpool'],
  links: { chapter: CHAPTER, labs: ['labs/a5_pool_starvation'] },
});

const a7 = defineMission({
  id: 'a7',
  chapter: 2,
  lab: 'A7',
  title: '把 row 變成物件，要付多少 CPU',
  brief: '同一句 SQL、同一個連線池、同樣的回應格式，只把 row 從 driver 直接給的 dict 換成 SQLAlchemy ORM 物件，async 的 RPS 就掉一半。',
  options: [
    { id: 'a', text: '幾乎不掉' },
    { id: 'b', text: '掉 15% 左右' },
    { id: 'c', text: '掉一半' },
  ],
  answer: 'c',
  focus: ['server.layer', 'endpoint.kind', 'load.users', 'pool.size'],
  charts: ['rps', 'latency', 'lag', 'cpu', 'pool', 'threads'],
  formula: 'cpu',
  palette: [{ type: 'db', holdMs: 100 }, { type: 'cpu', ms: 5 }, { type: 'awaitIO', ms: 1000 }],
  compare: [{ key: 'rps' }, { key: 'cpuPerRequestMs' }, { key: 'avgMs', runs: ['asyncRaw', 'asyncCore', 'asyncOrm'] }, { key: 'cpuPct' }],
  runs: [
    withGap(labRun('a7_async_raw', {
      id: 'asyncRaw',
      label: 'async def，raw driver',
      task: '從最輕的開始：psycopg 直接給 `dict`。直接執行。',
      watch: '幾乎所有請求都在等資料庫，event loop 很閒。記住每請求 CPU 和 lag。',
    }), 'raw driver 的每請求 CPU 模擬偏低：約 0.43 ms，實測 0.61 ms。所以模擬裡 ORM 對 raw 的倍數比實測的 3 倍大。'),
    labRun('a7_async_core', {
      id: 'asyncCore',
      label: 'async def，Core',
      task: '把「資料存取層」換成 SQLAlchemy Core。',
      watch: 'SQL 沒變，資料庫一樣等 100 ms。event loop 前面開始有人排隊。',
      learner: ['server.layer'],
    }),
    labRun('a7_async_orm', {
      id: 'asyncOrm',
      label: 'async def，ORM',
      task: '再換成 ORM。',
      watch: 'CPU 沒有滿，RPS 卻掉了一大截。看 event loop lag：查詢一批一批回來，轉換要一個接一個做。',
      learner: ['server.layer'],
    }),
    labRun('a7_sync_orm', {
      id: 'syncOrm',
      label: 'def，ORM',
      task: '同樣用 ORM，把端點換成 `def`。',
      watch: '隊伍移到 threadpool 門口。RPS 和上一輪差多少？',
      learner: ['endpoint.kind'],
    }),
    labRun('a7_sync_raw', {
      id: 'syncRaw',
      label: 'def，raw driver',
      task: '最後把 `def` 換回 raw driver。',
      watch: '每請求 CPU 少了一半，sync 卻沒有快多少：它本來就卡在 40 條 thread。',
      learner: ['server.layer'],
    }),
  ],
  check: (r) => {
    const drop = (from, to) => 1 - to.rps / from.rps;
    return [
      { ok: drop(r.asyncRaw, r.asyncOrm) > 0.4, text: '換成 ORM，async 的 RPS 掉了四成以上。' },
      { ok: r.asyncOrm.cpuPerRequestMs > r.asyncRaw.cpuPerRequestMs * 2, text: '每個請求的 CPU 變成 2 倍以上，SQL 一個字都沒改。' },
      { ok: r.asyncOrm.cpuPct < 85, text: 'CPU 沒有滿，RPS 就已經掉了：請求在等 event loop 有空。' },
      { ok: drop(r.syncRaw, r.syncOrm) < 0.25, text: '同樣的改變，sync 掉不到 25%，因為它的瓶頸是 threadpool。' },
      { ok: r.asyncOrm.rps / r.syncOrm.rps < r.asyncRaw.rps / r.syncRaw.rps, text: 'ORM 把 async 對 sync 的領先縮小了。' },
    ];
  },
  outcome: (r) => {
    const drop = 1 - r.asyncOrm.rps / r.asyncRaw.rps;
    return drop > 0.35 ? 'c' : drop > 0.07 ? 'b' : 'a';
  },
  explain: [
    '實測每個請求的 CPU 從 0.61 ms 變成 1.83 ms，RPS 從 806 掉到 379，少了 53%。sync 只掉 17%。async 的領先從 2.29 倍縮到 1.30 倍。',
    '一顆核心一秒有 1,000 ms，每請求 CPU 是 x ms，這個 process 就不可能超過 1,000 ÷ x RPS。而且離上限還很遠，延遲就開始變長了。',
    '實測 async 三輪的 CPU 都沒滿（穩態 51%、62%、71%）。多出來的延遲應該是在**等 event loop 有空**：ORM 轉換一個接一個在同一條 thread 上做，排在後面的等越久。這是課程的推論，lab 沒有 event loop lag 這個指標；這裡看到的 lag 是模擬的。',
    '熱路徑上大量讀取的端點，改用 Core 或 raw driver 能換回大部分吞吐量（實測 379 → 645 或 806）。',
  ],
  hedges: ['只量了一種查詢形狀：200 筆、4 個欄位。筆數更少時，三層的差距會變小。', '每請求 CPU 是整個 process 的 CPU ÷ RPS，包含 HTTP 處理與 JSON 序列化，不只是 row 轉換。', '每個設定只跑一次、45 秒。'],
  terms: ['ORM', '連線池', 'RPS'],
  links: { chapter: CHAPTER, labs: ['labs/a7_orm_cost'] },
});

const gone = (r) => r.events.find((e) => e.type === 'oom');
const firstT = (r, test) => r.buckets.find(test)?.t ?? Infinity;
const slowFrom = (r) => firstT(r, (b) => b.p95WindowMs > 1000);
const memoryFull = (r) => firstT(r, (b) => b.memoryDemandMiB > b.memoryMiB + 0.5);
const worstP95 = (r) => Math.max(...r.buckets.map((b) => b.p95WindowMs ?? 0));
const lowerPeak = (users) => SCENARIOS.a8_async.config.load.curve.map((p) => (p.users === 5000 ? { ...p, users } : p));

const a8 = defineMission({
  id: 'a8',
  chapter: 2,
  lab: 'A8',
  title: '一路加壓到 5,000 人，最後倒在哪裡',
  brief: '一個實例（1 個 worker、2 核、256 MiB）被 5,000 個 users 打。最後讓服務出錯、甚至倒下的是記憶體，不是 CPU，也不是資料庫連線。',
  options: [
    { id: 'a', text: 'CPU' },
    { id: 'b', text: '記憶體' },
    { id: 'c', text: '資料庫連線' },
  ],
  answer: 'b',
  focus: ['load.curve', 'endpoint.kind', 'memory.limitMiB'],
  charts: ['rps', 'latency', 'memory', 'cpu', 'failures', 'threads'],
  formula: 'demand',
  palette: [],
  compare: [
    { key: 'peakOkRps' },
    { key: 'p95Over1sAtSecond', runs: ['async', 'sync', 'sync512'] },
    { key: 'memoryLimitAtSecond', runs: ['async', 'sync', 'sync512'] },
    { key: 'containerGoneAtSecond', runs: ['sync'] },
    { key: 'failures' },
  ],
  runs: [
    labRun('a8_async', {
      id: 'async',
      label: 'async def，爬到 5,000',
      task: '上面那條曲線就是這一輪的流量：10、100、1,000、5,000 人，每階 60 秒。先用 `async def` 跑，速度可以開到 10×。',
      watch: '前三階都很平靜。第 180 秒開始往 5,000 爬，看隊伍、CPU、記憶體，哪一個先到頂。',
      measured: { ...MEASURED.a8_async, failures: MEASURED.a8_async.http500 },
    }),
    withGap(labRun('a8_sync', {
      id: 'sync',
      label: 'def，爬到 5,000',
      task: '流量不變，把端點換成 `def`。',
      watch: '1,000 人時 threadpool 就排起隊了。之後盯著記憶體那一塊。',
      learner: ['endpoint.kind'],
    }), '容器在模擬裡早倒約 15 秒，之後每一次重試都算失敗，所以失敗次數比實測多（約 68,700 對 50,837）。'),
    {
      id: 'sync512',
      label: 'def，記憶體 512 MiB',
      task: '模擬裡的容器是記憶體用完才倒的（實測最可能也是，但沒有證實）。那就加記憶體：把「記憶體上限」從 256 拉到 512 MiB。',
      watch: '這次撐得比較久。但看 p95 和 RPS：多出來的記憶體拿去裝什麼了？',
      learner: ['memory.limitMiB'],
      config: { ...SCENARIOS.a8_sync.config, memory: { limitMiB: 512 } },
      seconds: 240,
      measured: null, // course/02: 加記憶體「只能延後倒下的時間。這些做法這門課都沒有實測」
    },
    {
      id: 'lower',
      label: 'async def，最後一階 1,500',
      task: '換個方向：不改伺服器，改流量。端點已經換回 `async def`、256 MiB。點 Locust，把曲線最右邊那段平的線往下拖，從 5,000 拖到 1,500（虛線的位置）。',
      watch: '同一個實例，流量留在它做得完的範圍裡。p95 有沒有超過 1 秒？',
      learner: ['load.curve'],
      config: { ...SCENARIOS.a8_async.config, load: { ...SCENARIOS.a8_async.config.load, curve: lowerPeak(1500) } },
      seconds: 240,
      measured: null,
      gaps: ['最後一階 1,500 人那輪，模擬最高到約 720 RPS，比 async 實測的最高值 483 高很多。課程沒有量過這種流量，不要把 720 當成單一實例的上限。'],
    },
  ],
  check: (r) => {
    const slow = r.async.buckets.find((b) => b.t === slowFrom(r.async));
    return [
      { ok: slowFrom(r.sync) < slowFrom(r.async) - 30, text: 'sync 在 1,000 人時 p95 就破 1 秒，async 撐到往 5,000 爬升的途中。' },
      { ok: slow?.cpuPct > 90 && slow.t < memoryFull(r.async), text: 'async 最先飽和的是 event loop 的 CPU，那時記憶體還沒到上限。' },
      { ok: !!gone(r.sync) && gone(r.sync).t / 1000 > memoryFull(r.sync), text: 'sync 的記憶體先碰到上限，幾秒後容器就不見了。' },
      { ok: !gone(r.async) && r.async.failures > 0 && worstP95(r.async) > 20000, text: 'async 沒有倒，但 p95 超過 20 秒，最後開始出現 HTTP 500。' },
      { ok: !gone(r.sync512) && worstP95(r.sync512) > 20000, text: '記憶體加倍，容器沒倒，p95 卻超過 20 秒：處理能力沒有變大，只是多裝了一些排隊的人。' },
      { ok: r.lower.failures === 0 && worstP95(r.lower) < 1000, text: '把最後一階降到 1,500 人，同一個實例從頭到尾 p95 都在 1 秒內，沒有失敗。' },
    ];
  },
  outcome: (r) => {
    if (gone(r.sync)) return 'b';
    return Object.keys(r.sync.failuresByType).includes('http_500_pool_timeout') ? 'c' : 'a';
  },
  explain: [
    '要分清楚「先變慢」和「倒下」。最先飽和的都不是記憶體：async 是 event loop 的 CPU，sync 是 threadpool 的 40 條。',
    '流量超過處理能力之後，做不完的請求不會消失，它們在伺服器裡排隊，每一個都佔記憶體。記憶體一路漲到 256 MiB，這才讓服務出錯、甚至消失。',
    '兩種寫法倒的方式不同。實測 async 撐住但極慢：p95 最高 31 秒，最後 21 秒內有 631 個 HTTP 500。sync 的容器在約 205 秒不見了，之後的失敗幾乎全是 DNS 解析失敗。',
    '一個實例的處理能力是固定的，實測成功 RPS 最高 async 483、sync 404。超過之後不管怎麼調，只能選擇變慢、報錯或倒掉。單機能做的是決定「怎麼倒」：限制併發、快速回 503、設逾時。這些做法課程沒有實測。',
  ],
  hedges: [
    MEASURED.a8_sync.caveat,
    MEASURED.a8_async.caveat,
    '512 MiB 和最後一階 1,500 人這兩輪，課程沒有量，只有模擬。會不會倒也取決於模型對 swap 的假設。',
    'Locust 是 closed-loop：靶機變慢，它就自動送得少。真實流量不會這樣，崩潰會更快、更重。',
    '每種設定只跑一次；資源每 2 秒取樣一次，時間點有 ±2 秒的誤差。',
  ],
  terms: ['users', 'p95', '連線池'],
  links: { chapter: CHAPTER, labs: ['labs/a8_step_load'] },
});

/** The chapter's own ending: every wall, once moved out of the way, leads to the same one. */
const oneCore = defineMission({
  id: 'one-core',
  chapter: 2,
  lab: '收斂',
  title: '一個 process，就是一顆核心',
  brief: '靶機容器有 2 顆核心，跑 1 個 uvicorn worker。連線池開到 100、threadpool 開到 160、或是乾脆只做計算，三種都把它榨到底，CPU 最多還是只用到大約 1 顆。',
  options: [
    { id: 'a', text: '2 顆都用滿' },
    { id: 'b', text: '大約 1 顆半' },
    { id: 'c', text: '大約 1 顆' },
  ],
  answer: 'c',
  focus: ['endpoint.kind', 'server.threadpool', 'pool.size', 'load.users'],
  charts: ['cpu', 'rps', 'lag', 'latency', 'pool', 'threads'],
  formula: 'cpu',
  palette: [{ type: 'db', holdMs: 100 }, { type: 'cpu', ms: 84, note: 'fib(30)' }],
  compare: [{ key: 'cpuSteadyPct' }, { key: 'rps' }],
  runs: [
    withGap(labRun('a5_async_pool100', {
      id: 'pool',
      label: 'async def，pool 100',
      task: 'A5 的最後一步：連線池加到 100，不再是瓶頸。直接執行。',
      watch: '靶機 CPU 圖上有一條「1 核」的虛線。實線會不會越過它？',
    }), 'async pool 100 的穩態 CPU 模擬約 88%，實測 99.5%。RPS 只差 3%。'),
    labRun('a6_sync_tp160', {
      id: 'threads',
      label: 'def，threadpool 160',
      task: '換另一條路：端點改成 `def`，`threadpool` 開到 160。160 條 thread 總該用得到第二顆核心了吧？',
      watch: '160 條 thread 都有工作。但 GIL 讓它們一次只能跑一條 Python。',
      learner: ['endpoint.kind', 'server.threadpool'],
    }),
    labRun('a3_cpu', {
      id: 'compute',
      label: 'async def，fib(30)',
      task: '最後完全不等資料庫：把 CPU 計算（`fib(30)`）放進 `async def`，替換掉 DB 查詢。其他設定已經換成 A3 的條件。',
      watch: '純計算，沒有任何等待。這是最容易把 CPU 榨乾的寫法。',
      learner: ['endpoint.program'],
      measured: MEASURED.a3_cpu,
    }),
  ],
  check: (r) => [
    { ok: [r.pool, r.threads, r.compute].every((x) => x.cpuSteadyPct < 110), text: '三種榨法，沒有一輪用到第二顆核心。' },
    { ok: r.pool.cpuSteadyPct > 80 && r.threads.cpuSteadyPct > 90, text: '不管瓶頸原本是連線池還是 threadpool，移開之後撞上的都是同一顆核心。' },
    { ok: r.compute.cpuSteadyPct > 95 && r.compute.rps < 15, text: '純計算時一顆核心全滿，每秒也只做得完十幾個 `fib(30)`。' },
  ],
  outcome: (r) => {
    const most = Math.max(r.pool.cpuSteadyPct, r.threads.cpuSteadyPct, r.compute.cpuSteadyPct);
    return most > 175 ? 'a' : most > 125 ? 'b' : 'c';
  },
  explain: [
    '實測穩態 CPU：async pool 100 是 99.5%、sync threadpool 160 是 103%、`fib(30)` 是 101%。容器有 2 顆核心，沒有一輪能持續用到第二顆。略超過 100% 的部分是不持有 GIL 的工作。',
    '連線池加大之後，瓶頸換成 CPU；CPU 省到極限之後，上限還是一顆核心；流量再多，就是 A8 的排隊與崩潰。所以下一步一定是**更多 process**。',
    '那開 `uvicorn --workers 4` 不就好了？先想三件事：4 個 process 各有一個連線池，連線總數會變成多少？4 個擠在同一個記憶體上限裡，A8 會變好還是變壞？其中一個卡住時，健康檢查會怎樣？第 3、4 章用數據回答。',
  ],
  hedges: ['三輪來自三個不同的 lab，流量和查詢都不同，RPS 之間不能互相比較。', '每個設定只跑一次、30 秒。'],
  closing: {
    title: '三種撐不住，放在一起',
    source: CHAPTER,
    rows: [
      { see: 'p95 高、CPU 低，sync 和 async 一樣慢', who: '連線池', knob: '加大池子、縮短佔用時間；天花板是資料庫的 max_connections', proof: 'A5', setup: SCENARIOS.a5_async_pool10.config },
      { see: 'CPU 接近一顆核心，RPS 不再跟著併發漲', who: 'event loop 的 CPU', knob: '降低每請求 CPU：Core、raw、少撈資料；天花板是一顆核心', proof: 'A7', setup: SCENARIOS.a5_async_pool100.config },
      { see: 'p95 一直變長、記憶體爬向上限、錯誤種類變多', who: '記憶體與排隊', knob: '限制併發、快速失敗、設逾時（課程沒有實測）；天花板是實例的處理能力', proof: 'A8', setup: SCENARIOS.a8_sync.config },
    ],
  },
  terms: ['worker', 'event loop', 'GIL', 'threadpool'],
  links: { chapter: CHAPTER, labs: ['labs/a5_pool_starvation', 'labs/a6_threadpool', 'labs/a3_event_loop'] },
});

export default [a5, a7, a8, oneCore];
