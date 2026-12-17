# 第 1 章　sync vs async 到底差在哪　講稿

> 由 `script.toml` 產生，不要手改；改講稿請改 `script.toml` 後重跑 `uv run --group video python -m videokit render ch01`。

- 全長 **03:35.0**，13 段；時間軸來源：依字數估算（每秒約 4 字，含標點停頓）。
- 逐段錄音：每段存成 `audio/<段id>.(wav|m4a|mp3)`，例如 `audio/hook.wav`，再跑 `uv run --group video python -m videokit dub ch01`：每段長度會依錄音調整、重新算圖。
- 一次錄完整支：照下表的時間點念，存成 `audio/full.(wav|m4a|mp3)`，跑同一條 `dub` 指令，直接合成、不重算。
- 起訖是這段畫面在影片裡的時間；「開口」是旁白開始的時間點。

## 01　`hook`　00:00.0 – 00:09.0

開口 00:00.4・本段 9.0 秒・預估朗讀 7.7 秒

> 把 def 改成 async def，服務會變快嗎？先看一個請求在兩種寫法裡怎麼走。

畫面：左右兩張程式卡：def get_posts() 與 async def get_posts()，中間一個問號。

## 02　`sync_path`　00:09.0 – 00:23.0

開口 00:09.4・本段 14.0 秒・預估朗讀 12.8 秒

> def 端點會被丟進 threadpool，預設最多 40 條 thread。查資料庫的時候，thread 就停在那裡等，不做事，也不能去服務別人。

畫面：sync 示意動畫：users → threadpool（示意 4 條）→ 連線池（示意 6 條）→ PostgreSQL。請求佔住一條 thread，thread 上標「等 DB」，虛線連到它借的連線。

## 03　`sync_queue`　00:23.0 – 00:35.0

開口 00:23.4・本段 12.0 秒・預估朗讀 9.6 秒

> 所以同時能等資料庫的請求，最多就是 thread 的數量；其他的只能排隊，即使還有空的連線。

畫面：users 變多：thread 全部佔滿，請求在 threadpool 前面排隊；連線池還有兩條標著「空著」。

## 04　`async_path`　00:35.0 – 00:50.5

開口 00:35.4・本段 15.5 秒・預估朗讀 14.2 秒

> async def 直接跑在 event loop 上，一個 process 只有一條。查詢時 await 把自己掛起，event loop 去處理下一個請求；資料回來，再接著做完。

畫面：async 示意動畫：users → event loop（1 條）→ 連線池 → PostgreSQL。請求在 event loop 上停一下就去借連線等 DB，event loop 馬上處理下一個；資料回來後回到 event loop 轉物件。

## 05　`async_limit`　00:50.5 – 01:01.5

開口 00:50.9・本段 11.0 秒・預估朗讀 8.8 秒

> 等待很便宜，同時能等幾個，看連線池有幾條；代價是 event loop 一次只跑一段程式。

畫面：users 變多：六條連線全部在用，多的請求在連線池前面「等連線」。

## 06　`a3_block`　01:01.5 – 01:15.5

開口 01:01.9・本段 14.0 秒・預估朗讀 11.8 秒

> A3 在 async def 裡呼叫 time.sleep(1)。它不交出執行權，這一秒所有請求都在排隊，連不相干的 /healthz 也一樣。

畫面：A3 示意動畫：一般請求 await asyncio.sleep 時停在旁邊；粉紅色的 /healthz 探針定期進出。紅色請求呼叫 time.sleep，event loop 變紅、停止轉動，所有請求與 /healthz 都排在前面。

## 07　`a3_data`　01:15.5 – 01:43.0

開口 01:15.9・本段 27.5 秒・預估朗讀 26.4 秒

> 20 個 users，await asyncio.sleep 有 19.2 RPS；換成 time.sleep 只剩 0.99。/healthz 在 30 秒裡只送出 5 次、4 次逾時，CPU 卻只有 2.6%，服務是閒著卡死的。CPU 計算的 fib(30) 也一樣卡，差別是 CPU 到了 94%。

畫面：A3 三列結果：B await asyncio.sleep、A time.sleep、C fib(30)。欄位：主端點 RPS、/healthz 探針、靶機 CPU。條件：20 users ＋ 1 個 /healthz 探針（每 0.5 s、逾時 5 s）。

## 08　`a4_setup`　01:43.0 – 01:52.5

開口 01:43.4・本段 9.5 秒・預估朗讀 8.3 秒

> A4 換成真的資料庫：每個查詢佔住連線 100 毫秒，pool 100、threadpool 40。

畫面：A4 圖表座標軸出現：x = 併發 50／100／200／400，y = RPS。條件：pool=100、threadpool=40、delay_ms=100。

## 09　`a4_result`　01:52.5 – 02:15.4

開口 01:52.9・本段 22.8 秒・預估朗讀 21.6 秒

> sync 在 50 併發就到頂，312 RPS，還比 async 快；之後多的請求在 thread 前面排隊，p95 跟著翻倍。async 漲到 200 併發的 484 RPS，是 sync 的 1.84 倍；400 併發時是 1.9 倍。

畫面：sync（橘）、async（藍）兩條線依序畫出並標數字；sync 在 50 就到頂後往下，async 漲到 200 的 484；200 併發處標 1.84×、400 併發處標 1.9×。

## 10　`a4_ceiling`　02:15.4 – 02:27.7

開口 02:15.8・本段 12.3 秒・預估朗讀 11.1 秒

> 但 484 離連線池的上限 1,000 還很遠。這時靶機的穩態 CPU 已經 87%，留到下一章。

畫面：藍色虛線：連線池算出的上限 1,000 RPS；async 的 484 與它之間的落差被標出；旁邊一個 CPU 量表：穩態 87%。

## 11　`a6_result`　02:27.7 – 02:44.2

開口 02:28.1・本段 16.5 秒・預估朗讀 15.3 秒

> A6 把 threadpool 從 20 調到 160：sync 從 149 漲到 478 RPS，追平 async 的 479。async 不經過 threadpool，一直持平。

畫面：A6 圖表：x = threadpool 20／40／80／160。sync 線從 149 爬到 478，async 線在 479 到 496 之間持平，最後一點兩線相交。條件：200 users、pool=100、delay_ms=100。

## 12　`a6_why`　02:44.2 – 03:13.2

開口 02:44.6・本段 29.1 秒・預估朗讀 27.9 秒

> async 贏在同時能等的請求比較多，不是跑得比較快。thread 夠多之後，兩邊撞上同一面牆：一個 process 大約一顆核心。sync 的穩態 CPU 是 103%，async 在 86% 到 88% 之間。async 還沒到 100% 就開始排隊，原因第 2 章再講。

畫面：兩欄對照：「同時能等的請求」sync 40 → 160 條 thread、async 受連線池 100 條限制；下方一道牆「一個 process ≈ 一顆核心」，兩個穩態 CPU 量表：sync 103%、async 86–88%。

## 13　`takeaway`　03:13.2 – 03:35.0

開口 03:13.6・本段 21.7 秒・預估朗讀 20.6 秒

> 回到你的系統：先算每秒請求數乘上每個請求的等待秒數。一兩百以內，先調大 threadpool；上千，或等待以秒計，才值得改 async。如果 CPU 已經接近一顆核心，改寫也沒用，下一章來看。

畫面：決策卡：同時在等 I/O 的請求數 = 每秒請求數 × 等待秒數。三個分支：一兩百以內 → 調大 threadpool；上千或等待以秒計 → async；單一 process CPU 接近一顆核心 → 第 2 章。
