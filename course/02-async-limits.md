# 第 2 章　async 撐不住的時候，是撐不住什麼

[影片](../videos/ch02/ch02.mp4)・[講稿](../videos/ch02/script.md)

> 對應 lab：[A5 pool starvation](../labs/a5_pool_starvation/)、[A7 ORM 的成本](../labs/a7_orm_cost/)、[A8 階梯加壓](../labs/a8_step_load/)
> 數據：2026-10-02，Docker Compose，靶機 1 個 uvicorn worker、cpuset 2 核、記憶體上限 256 MiB
> 互動實驗場（瀏覽器裡的模擬，不用架環境）：[A5](https://tylerastro.github.io/sync-async-k8s-path/play/#a5)、[A7](https://tylerastro.github.io/sync-async-k8s-path/play/#a7)、[A8](https://tylerastro.github.io/sync-async-k8s-path/play/#a8)、[收斂：一顆核心](https://tylerastro.github.io/sync-async-k8s-path/play/#one-core)

## 這一章要回答的問題

第 1 章的結論是：async 省的是等待的成本。只要等待的請求夠多，它就能用很少的資源撐住。那它總有撐不住的時候。這一章把「撐不住」拆成三種：

1. **連線池**：請求在等一條資料庫連線。
2. **event loop 的那一顆 CPU**：請求在等 event loop 有空。
3. **整個實例的記憶體與排隊**：請求多到伺服器裝不下。

每一種都回答四件事：症狀長什麼樣、看哪個指標、單機能做什麼、做到哪裡就沒得做了。

## 先押注

1. 連線池只有 10 條、200 個併發、每次查詢在資料庫裡等 50 ms。async 和 sync 誰快？
   （a）async 快很多　（b）差不多　（c）sync 快很多
2. 同一句 SQL、同一個連線池、同樣的回應格式，只把「把資料庫的 row 轉成 Python 物件」這一步從 driver 直接給的 dict 換成 SQLAlchemy ORM 物件。async 的 RPS 會掉多少？
   （a）幾乎不掉　（b）掉 15% 左右　（c）掉一半
3. 一個實例（1 個 worker、2 核、256 MiB）被 5,000 個 users 打。最後讓服務出錯、甚至倒下的是？
   （a）CPU　（b）記憶體　（c）資料庫連線

## 第一種：連線池（A5）

連線池（connection pool）是應用程式預先開好、重複使用的一組資料庫連線。請求要查資料庫時從池子借一條，用完還回去。池子全被借光時，下一個請求只能等。

A5 固定 200 個併發、`delay_ms=50`、threadpool 40，只動連線池大小：10、20、50、100，sync 和 async 各跑一輪。

![pool 掃描：pool 10、20 時兩條線重疊；pool 50 起 async 才領先，pool 100 時 562 vs 389 RPS](../labs/a5_pool_starvation/figures/pool_sweep.png)

| pool | async RPS | sync RPS | async ÷ sync | async p95 | sync p95 | 靶機 CPU（async / sync，整輪平均） |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | 153 | 147 | 1.04× | 1,400 ms | 2,100 ms | 37% / 42% |
| 20 | 294 | 299 | 0.98× | 770 ms | 830 ms | 46% / 61% |
| 50 | 529 | 391 | 1.35× | 440 ms | 600 ms | 79% / 77% |
| 100 | 562 | 389 | 1.45× | 430 ms | 600 ms | 92% / 76% |

（來源：`labs/a5_pool_starvation/results/*/locust_stats.csv`、`resources.csv`）

押注 1 的答案是（b）。pool 10 和 20 時，sync 和 async 幾乎一樣。兩者共用同一個瓶頸：連線池。改寫成 async 不會讓池子變大。

**症狀**很好認：RPS 卡在一個和 CPU 無關的數字，p95 很高，CPU 卻很低（pool 10 時只有 37–42%）。延遲高是因為請求在池子前面排隊，不是因為伺服器忙。

**看什麼指標。** 用 Little's Law 算每條連線被一個請求佔多久：pool ÷ RPS。pool 10 時 async 是 10 ÷ 153.4 = 65 ms，pool 20 時 68 ms；sync 是 68 ms 和 67 ms。查詢本身只 `pg_sleep` 50 ms，多出來的 15–18 ms 是撈 200 筆資料、轉成 ORM 物件這些「連線還借著」的時間。這個算法的前提是池子一直被借光；200 併發遠大於 10 條，前提成立。在自己的服務上要反過來用：先在負載低時量出一個請求借用連線的時間 W，再乘上尖峰 RPS，得到平均同時需要的連線數。它接近池子大小時，請求就會開始在池子前排隊。生產環境要直接看連線池的指標：借出中的連線數、等待中的請求數、等待逾時的次數（SQLAlchemy 預設等 30 秒後丟出 `QueuePool limit ... reached` 的 TimeoutError）。這個專案還沒有這些指標，列在[第 5 章](05-next.md)。

**單機能做什麼。**

- 加大池子：pool 10 → 20，RPS 153 → 294、p95 1,400 → 770 ms，幾乎是線性的。
- 縮短每次借用的時間：連線只在真的要查詢時借，查完就還；不要在借著連線時做其他事（呼叫外部 API、做大量計算）；讓查詢本身變快。佔用時間減半，同一個池子能撐的 RPS 就加倍。

**做到哪裡就沒得做。** 兩個地方。第一，池子一大，瓶頸就換人了：pool 50 → 100，async 只多 6%（529 → 562），sync 停在 390 左右沒動。sync 停在那裡是因為 threadpool 只有 40 條（40 ÷ 389 RPS = 每條 thread 被佔 103 ms，第 1 章的那面牆）；async 停在那裡是因為 CPU，下一節講。第二，資料庫能接受的連線總數有上限：這個專案的 PostgreSQL 設 `max_connections=200`，sync 和 async 兩個 engine 各開 100 條就用完了。上了 Kubernetes 之後，「每個 Pod 的池子 × Pod 數」也要塞進這個上限，第 3 章的 rollout 和第 4 章的 PgBouncer 都會碰到。

## 第二種：event loop 的那一顆 CPU（A7）

A5 的 pool 100 那輪，async 的靶機 CPU 整輪平均 92%，去掉爬升的穩態是 99.5%：event loop 那條 thread 已經滿了。第 1 章說過，async 端點裡所有不是「等待」的工作都在這條 thread 上，一個接一個做。那每個請求的 CPU 工作有多重？

A7 用同一個查詢（`pg_sleep(0.1)` 再撈全部 200 筆 posts）、同一個連線池（100）、同一個回應格式，只換「row 變成什麼」：

- **raw**：psycopg cursor 直接給 `dict`，不經 SQLAlchemy 的結果處理
- **core**：SQLAlchemy Core，`RowMapping`，沒有 ORM 物件
- **orm**：SQLAlchemy ORM，`Post` 物件（和 A4、A5 同一條路）

100 個併發，sync、async 各跑一輪，共 6 輪。

![raw → core → orm 的 RPS 與 p95：async 806 → 645 → 379，sync 352 → 342 → 292](../labs/a7_orm_cost/figures/layers_rps_p95.png)

| 存取層 | async RPS | sync RPS | async ÷ sync | 每請求 CPU（async / sync） | async 平均延遲 |
| --- | --- | --- | --- | --- | --- |
| raw | 806 | 352 | 2.29× | 0.61 / 1.10 ms | 122 ms |
| core | 645 | 342 | 1.88× | 0.93 / 1.27 ms | 153 ms |
| orm | 379 | 292 | 1.30× | 1.83 / 1.99 ms | 260 ms |

（每請求 CPU = 靶機整輪平均 CPU ÷ RPS。來源：`labs/a7_orm_cost/results/*/locust_stats.csv`、`resources.csv`）

押注 2 的答案是（c）。換成 ORM，async 每個請求的 CPU 變成 3 倍（0.61 → 1.83 ms），RPS 掉 53%。sync 只掉 17%，因為 sync 的瓶頸本來就是 threadpool 的 40 條，CPU 還沒用滿。async 從 sync 的 2.29 倍縮到 1.30 倍。

![每個請求的靶機 CPU 時間：async 從 0.61 ms 漲到 1.83 ms](../labs/a7_orm_cost/figures/app_cpu.png)

這裡有一個要誠實面對的地方：A7 的 async 三輪，CPU 都**沒有**到 100%（整輪平均 49%、60%、69%，穩態 51%、62%、71%）。CPU 沒滿，RPS 卻掉了一半，怎麼回事？

看延遲那一欄。三層的 `pg_sleep` 都是 100 ms，raw 的平均延遲 122 ms，orm 變成 260 ms。100 個 users 是 `constant(0)`，RPS = 100 ÷ 平均延遲，延遲變成兩倍多，RPS 就剩一半不到。多出來的時間不是查詢，而是**等 event loop 有空**：event loop 一次只做一件事，一批查詢差不多同時回來時，每個請求的 ORM 轉換要排隊，一個做完才輪到下一個。每個請求的轉換越貴，排在後面的等越久。這是推論：要直接證實，需要量「一個準備好的工作等多久才被 event loop 執行」（event loop lag），這個專案還沒有這個指標（[第 5 章](05-next.md)）。

**症狀**：單一 process 的 CPU 往一顆核心靠近，RPS 不再跟著併發漲，p95 隨併發上升；和業務無關的 `/healthz` 也變慢（它和業務請求共用同一條 event loop，A3 的實驗 C 是極端版本）。容器給了 2 顆核心時，第二顆幾乎是閒的。

**看什麼指標。** 每個 process 各自的 CPU（不是整台機器或整個容器的平均），以及**每請求 CPU 時間 = CPU ÷ RPS**。一顆核心一秒有 1,000 ms，每請求 CPU 是 x ms，這個 process 的吞吐量就不可能超過 1,000 ÷ x；而且如 A7 所示，離這個上限還很遠時延遲就開始變長了。

**單機能做什麼。**

- 降低每請求的 CPU：熱路徑上大量讀取的端點，改用 Core 或 raw driver（A7：async 從 379 回到 645 或 806 RPS）；少撈不需要的欄位與筆數、分頁。
- 把大塊 CPU 工作移出 event loop（丟進 thread，或交給另一個 process）。移到 thread 只是不讓它一口氣佔住 event loop，受 GIL 限制不會多用到 CPU，而且那條 thread 跑 Python 時仍在和 event loop 搶 GIL。丟 thread 的方式見第 1 章（`asyncio.to_thread` 和 FastAPI 的 threadpool 是兩個不同的池子）。
- 調大 threadpool、改回 sync 都沒用：第 1 章的 A6 已經看到 sync 撞上同一個上限。

**做到哪裡就沒得做。** 一個 Python process 能用的 CPU 大約就是一顆核心。這個專案的每一輪都有同樣的模式：A3 的 CPU 計算穩態 101%、A5 的 async pool 100 穩態 99.5%、A6 的 sync threadpool 160 穩態 103%，容器都有 2 顆核心，沒有一輪能持續用到第二顆（略超過 100% 的部分是不持有 GIL 的工作，見第 1 章）。降低每請求 CPU 能把上限往上推，但上限本身是「一顆核心」。

## 第三種：整個實例的記憶體與排隊（A8）

前兩種都是在固定併發下量。A8 模擬流量一路上漲：users 每 60 秒跳一階，10 → 100 → 1,000 → 5,000，`wait_time = between(1, 3)`，流量比例是滑 feed（`/posts?delay_ms=100`）: 看使用者 : 發訊息 = 10 : 3 : 1。連線池 100、threadpool 40、記憶體上限 256 MiB。sync 和 async 各跑一輪。

![階梯時間序列：users、RPS、p95、失敗 RPS；sync 在 1,000 users 時 p95 破 1 秒，205 秒後全部失敗](../labs/a8_step_load/figures/step_timeseries.png)

| | p95 第一次超過 1 秒 | 成功 RPS 最高（每秒取樣） | 記憶體到 256 MiB | 5,000 users 時 |
| --- | --- | --- | --- | --- |
| async | t=185 s，1,800 users（往 5,000 爬升途中） | 483 | t≈193 s，約 3,400 users | 沒倒；p95 最高 31 s；HTTP 500 共 631 次 |
| sync | t=132 s，1,000 users | 404 | t≈185 s，約 1,800 users | app 容器在 t≈205 s 消失，之後全部失敗；整輪失敗率 64.8% |

（來源：`labs/a8_step_load/results/{async,sync}/locust_stats_history.csv`、`locust_failures.csv`、`resources.csv`；資源每 2 秒取樣一次）

照時間軸看一遍。

**100 users**：兩邊都是每秒 48 個請求左右、p95 120–130 ms。和第 0 章 A1 的 100 users 一樣，這時 RPS 由 `wait_time` 決定。

**1,000 users**：async 每秒 473–480 個請求（5 秒平均）、p95 150–200 ms，CPU 66–84%。sync 只有 373–395、p95 944–1,300 ms，CPU 68–74%：CPU 還有餘裕，卡住 sync 的是 threadpool 的 40 條。這時 sync 的記憶體 142–148 MiB，async 111–118 MiB。

**往 5,000 爬升**：async 在 1,200 users 左右達到最高的 483 RPS，之後 CPU 頂到一顆核心，RPS 不升反降。超出處理能力的請求不會消失，它們在伺服器裡排隊：已接受但還沒處理的連線、還沒輪到的 coroutine（async）或在 threadpool 前排隊的工作（sync），每一個都佔記憶體。記憶體一路漲到 256 MiB 的上限。

押注 3 的答案是（b），但要分清楚「先變慢」和「倒下」。兩邊最先飽和的都不是記憶體：async 是 event loop 的 CPU（t=186.9 s 時 CPU 99.7%，那時記憶體才 186 MiB；記憶體到 256 MiB 上限是 t=193.0 s），sync 是 threadpool（1,000 users 時 p95 就破 1 秒）。讓服務出錯、甚至消失的，是後面排隊排到記憶體上限。sync 和 async 倒下的方式也不一樣：

- **sync** 在約 1,800 users 時記憶體就頂到 256 MiB，那時 CPU 只有 64%。之後 RPS 一路掉到每秒 62–72 個，t≈205 s 之後靶機容器不見了。之後的 50,837 個失敗裡，50,685 個是 DNS 解析失敗（`gaierror`：容器已經不在網路上，名稱 `app` 查不到），125 個 connection refused、27 個 connection reset。容器為什麼消失：記憶體貼著上限，最可能是被 OOM killer 終止，但這一輪沒有記下容器的 exit code 和 `OOMKilled` 狀態，所以**沒有證實**。
- **async** 在約 3,400 users 時記憶體頂到上限，但 process 撐住了。代價是極慢：p95 一路爬到 31 秒，最後 21 秒內出現 631 個 HTTP 500。p95 停在 31 秒，和 SQLAlchemy 連線池預設的 30 秒等待逾時吻合，但這一輪沒有保留靶機的 log，500 的原因**沒有證實**。

![靶機與攻擊機的 CPU 和記憶體時間線：兩邊靶機記憶體都頂到 256 MiB 上限，攻擊機 CPU 最高 61%](../labs/a8_step_load/figures/resources.png)

攻擊機的 CPU 全程最高的取樣是 61%（async 那輪的最後一個取樣），倒的是靶機，不是 Locust。

**症狀**：流量超過處理能力後，p95 隨時間一直變長（不是停在某個高值），記憶體一路往上限爬，最後出現各種錯誤：逾時、500、連線被拒、容器重啟。

**看什麼指標。** 記憶體對上限的比例；正在處理中的請求數（in-flight）；p95 的時間序列，而不只是整輪的數字；錯誤的**種類**。A8 裡逾時、HTTP 500、connection refused、DNS 失敗分別代表不同的事情，混在一起算「失敗率」就看不出來。

**單機能做什麼。** 能做的主要是決定「怎麼倒」：限制同時處理的請求數，超過的直接回 503（uvicorn 有 `--limit-concurrency`），讓使用者快速失敗，而不是排隊排到記憶體用光；設比用戶端短的逾時；加記憶體只能延後倒下的時間。**這些做法這門課都沒有實測。**

**做到哪裡就沒得做。** 一個實例的處理能力是固定的（這裡成功 RPS 最高 async 483、sync 404）。流量超過它之後，不管怎麼調，只能選擇變慢、報錯或倒掉。

## 三種撐不住，放在一起

| | 連線池 | event loop 的 CPU | 記憶體與排隊 |
| --- | --- | --- | --- |
| lab | A5 | A7（A5 pool 100） | A8 |
| 症狀 | RPS 卡在 pool ÷ 佔用時間；p95 高、CPU 低；sync = async | 單一 process CPU 接近一顆核心；RPS 不再漲；`/healthz` 也變慢 | p95 隨時間持續變長；記憶體爬向上限；錯誤種類變多 |
| 看什麼 | 借出中的連線、等待中的請求、等待逾時 | 每 process 的 CPU、每請求 CPU 時間、event loop lag | 記憶體 ÷ 上限、in-flight 數、錯誤種類 |
| 公式 | 需要的連線 = RPS × 每次佔用時間 | 上限 ≤ 1,000 ms ÷ 每請求 CPU ms | closed-loop 需求 ≈ users ÷ (思考時間 + 回應時間) |
| 單機能做的 | 加大池子、縮短佔用時間 | 降低每請求 CPU（Core／raw、少撈） | 限制併發、快速失敗、設逾時 |
| 天花板 | 資料庫的 `max_connections` | 一個 process 大約一顆核心 | 實例的處理能力 |

## 收斂：一個 process 的上限是一顆核心

三種撐不住，前兩種在單機上還有調整空間，但調到最後都指向同一件事：**一個 Python process 能用的 CPU 大約是一顆核心**。連線池加大之後，瓶頸換成 CPU；CPU 省到極限之後，上限還是一顆核心；流量再多，就是 A8 的排隊與崩潰。這台靶機明明有 2 顆核心，沒有一輪實驗用到第二顆。

所以下一步一定是「更多 process」。讀到這裡，你應該已經想問：

> **那開 `uvicorn --workers 4` 不就好了？**

先別急著回答，把這個問題拆開來想：

- 4 個 worker 是 4 個 process，各自有一個連線池。連線總數會變成多少？會不會撞到資料庫的 `max_connections`？
- 4 個 process 擠在同一個容器、同一個記憶體上限裡，A8 的記憶體問題是變好還是變壞？
- 其中一個 worker 卡住（A3）或被 OOM 終止時，其他 worker 和健康檢查會怎樣？
- 「1 個 Pod 開 4 個 worker」和「4 個 Pod 各 1 個 worker」，吞吐量一樣嗎？各自的代價是什麼？

這些問題要用數據回答。[第 3 章](03-kubernetes.md)先把同一台靶機搬上 Kubernetes，學會它的資源與健康檢查規則；[第 4 章](04-scale-out.md)的 C1 直接比較「1 Pod × N workers」和「N Pods × 1 worker」。

## 帶回你的系統

遇到「服務變慢」時，先分辨是哪一種：

1. **p95 高、CPU 低**：請求在等某個東西。依序檢查連線池（借出數是否等於池子大小、有沒有等待逾時）、threadpool（同時在等的請求是否超過 thread 數，第 1 章）、`async def` 裡有沒有 blocking 呼叫（第 1 章，`/healthz` 也慢就是它）。
2. **單一 process 的 CPU 接近一顆核心**：算每請求 CPU 時間。能降就降（熱路徑換 Core／raw、少撈資料）；降不了就要更多 process（第 3、4 章）。
3. **記憶體隨流量一路爬升、錯誤種類變多**：已經超過處理能力。先加上併發上限和逾時，決定倒的方式；再用更多實例增加處理能力。

### 在自己的服務上怎麼量

- **連線池**：SQLAlchemy 的 `engine.pool.checkedout()` 是借出中的連線數，`engine.pool.status()` 回傳一行包含池子大小、借出數、overflow 的文字；async engine 用 `async_engine.pool`。定期記到 log 或指標裡，壓測時和 p95 放在一起看。
- **每請求 CPU**：process 的 CPU ÷ RPS。要知道 CPU 花在哪個函式，用取樣式 profiler，例如 `py-spy top --pid <pid>`，不用改程式碼（在容器裡要有 ptrace 權限）。
- **不是 SQLAlchemy 的框架**：Django 預設沒有連線池，每條 thread 各自持有一條連線，`CONN_MAX_AGE` 決定用完後保留多久，所以連線數 = process 數 × 每個 process 的 thread 數。Django 5.1 起，PostgreSQL（psycopg 3）可以在資料庫設定的 `OPTIONS` 開 `pool`。

### 把公式串起來：一個例子

下面的輸入值全部是**假設**，用來示範計算順序，不是這門課的實測。

假設你的服務尖峰每秒 600 個請求；壓測量到每請求 CPU 1.8 ms（CPU ÷ RPS）；每個請求要等資料庫 100 ms，借用連線的時間 W = 110 ms。

1. **要幾個 process。** 尖峰需要的 CPU = 600 × 1.8 ms = 每秒 1,080 ms，也就是 1.08 顆核心。一個 process 最多一顆核心，而且 A7 顯示 CPU 還沒到 100% 時延遲就開始變長，所以每個 process 只規劃用到 60%（這是判斷，不是定律）：1.08 ÷ 0.6 = 1.8，取 2 個 process。再多 1 個，讓其中一個掛掉或換版時還撐得住：3 個 Pod，每個 1 個 worker。
2. **每個 process 的 pool 與 threadpool。** 3 個 Pod 時每個 200 RPS；少一個時每個要扛 300 RPS，用 300 算。需要的連線 = 300 × 0.11 s = 33 條，留餘裕給尖峰，`pool_size` 取 40。如果端點是 `def`，同時在等的請求也是 33 個左右，threadpool 取 50。
3. **用連線預算檢查。** 換版當下 Pod 數是 replicas + maxSurge（[第 3 章](03-kubernetes.md)）：

   ```
   (replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線
   (3 + 1)               × 1       × 1         × (40 + 0)                    = 160 ≤ 200 − 20 = 180
   ```

   保留連線是留給監控、migration、手動連線的。這裡假設一個 engine、`max_overflow=0`；如果沿用 SQLAlchemy 預設的 `max_overflow=10`，就是 4 × 50 = 200 > 180，換版時會撞到上限。
4. **用壓測驗證。** 上面每一步都是估算。照第 0 章的方式，對一個 process 打 300 RPS，確認 CPU、p95、借出中的連線數都在預期內，再上線。

公式整理：

- 需要的連線數 = RPS × 每次佔用連線的時間
- 單一 process 的吞吐上限 ≤ 1,000 ms ÷ 每請求 CPU ms
- closed-loop 壓測的需求 ≈ users ÷ (思考時間 + 回應時間)
- 連線預算：(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線

## 自我檢核

1. 你的服務 p95 從 100 ms 漲到 2 秒，CPU 只有 30%，`/healthz` 很正常。最可能是哪一種撐不住？下一步看什麼？

   <details><summary>答案</summary>

   CPU 低、延遲高代表請求在等；`/healthz` 正常代表 event loop 沒被卡住。最可能是連線池（或資料庫本身、threadpool）。去看連線池借出中的數量是否等於池子大小、有沒有等待逾時，再用 RPS × 每次佔用時間對一下池子夠不夠。這是 A5 pool 10 的樣子。

   </details>

2. A7 的 async ORM 那輪 CPU 只有 69%，為什麼 RPS 還是比 raw 少一半？

   <details><summary>答案</summary>

   延遲從 122 ms 變成 260 ms，而 100 個 `constant(0)` users 的 RPS = 100 ÷ 平均延遲。多出來的延遲是在等 event loop：ORM 轉換一個接一個在同一條 thread 上做，每個越貴、後面的等越久。CPU 沒滿不代表沒有排隊。這個推論要靠 event loop lag 指標證實。

   </details>

3. 一個端點每請求 CPU 是 2.5 ms，它跑在 1 個 uvicorn worker 上。單靠這個 process，RPS 有可能到 600 嗎？

   <details><summary>答案</summary>

   不可能。一顆核心一秒 1,000 ms，上限是 1,000 ÷ 2.5 = 400 RPS，而且在到達上限之前延遲就會開始變長。要嘛把每請求 CPU 降下來，要嘛用更多 process。

   </details>

4. A8 的 sync 那輪，容器消失之後的錯誤幾乎全是 `gaierror`（DNS 解析失敗），而不是 connection refused。這告訴你什麼？

   <details><summary>答案</summary>

   用戶端連服務名稱都解析不到，代表容器已經不在網路上（停止或被移除），而不是 process 還在、只是拒絕連線。分辨錯誤種類，才知道是「服務忙」、「服務掛了」還是「服務不存在」。至於容器為什麼停止，這一輪缺少 exit code 和 `OOMKilled` 紀錄，只能說記憶體貼著上限、最可能是 OOM。

   </details>

5. 連線池從 10 加到 100，RPS 從 153 漲到 562（async），但從 50 到 100 只多 6%。為什麼加大池子的效果在後段消失？

   <details><summary>答案</summary>

   池子夠大之後，瓶頸換成 event loop 的 CPU（pool 100 時穩態 99.5%）。瓶頸換人之後，再加原本的資源就沒有用了。每次調整完都要重新確認現在的瓶頸在哪。

   </details>

想反過來練：互動實驗場的[診斷 1–5](https://tylerastro.github.io/sync-async-k8s-path/play/#dx1)只給儀表板上的實測數字，不說是哪個實驗。你要從第 0–2 章的五種瓶頸裡找出是誰，再自己動旋鈕把它修到達標。

## 下一章

單一 process 的上限是一顆核心，要更多 process。[第 3 章](03-kubernetes.md)把同一台靶機搬上 Kubernetes：同樣的程式，資源、健康檢查、部署更新都有新的規則。
