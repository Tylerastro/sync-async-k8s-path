# 第 1 章　sync vs async 到底差在哪

[影片](../videos/ch01/ch01.mp4)・[講稿](../videos/ch01/script.md)

> 對應 lab：[A3 event loop 卡死](../labs/a3_event_loop/)、[A4 sync vs async 打真 DB](../labs/a4_sync_vs_async_db/)、[A6 threadpool 大小](../labs/a6_threadpool/)
> 數據：2026-10-02，Docker Compose，靶機 1 個 uvicorn worker、cpuset 2 核、記憶體上限 256 MiB
> 互動實驗場（瀏覽器裡的模擬，不用架環境）：[A3](https://tylerastro.github.io/sync-async-k8s-path/play/#a3)、[A4](https://tylerastro.github.io/sync-async-k8s-path/play/#a4)、[A6](https://tylerastro.github.io/sync-async-k8s-path/play/#a6)

## 這一章要回答的問題

FastAPI 讓你把端點寫成 `def` 或 `async def`，兩種都能跑。很多人的印象是「async 比較快」，於是新專案一律 `async def`，舊專案排進「改寫成 async」的待辦。

這一章用三個實驗回答：兩種寫法下，一個請求在伺服器裡各走哪條路？async 贏的時候，贏在哪裡？什麼條件下它不贏，甚至會把整個服務拖垮？

## 先押注

1. 一個 `async def` 端點裡寫了 `time.sleep(1)`。20 個併發一直打它，RPS 是多少？
   （a）約 20　（b）約 10　（c）約 1
2. 連線池 100 條、200 個併發、每個請求在資料庫等 100 ms。FastAPI 預設設定下，sync（`def`）和 async（`async def`）的 RPS 差多少？
   （a）差不多　（b）async 多 30% 左右　（c）async 多將近一倍
3. 承上，把 sync 用的 threadpool 從預設的 40 條調到 160 條。sync 會怎樣？
   （a）還是落後 async 一大截　（b）追平 async　（c）超過 async

## 一個請求走哪條路

靶機跑 1 個 uvicorn worker，也就是一個 Python process。這個 process 裡有一條 **event loop**：一個單執行緒的排程迴圈，輪流執行「現在可以往下跑」的工作。所有 HTTP 連線的收發都在這條 event loop 上。

### `async def`：直接跑在 event loop 上

`async def` 端點是一個 coroutine，由 event loop 直接執行。跑到 `await`（例如 `await session.execute(...)` 送出查詢）時，這個 coroutine 把自己掛起，event loop 去跑別的請求；資料庫回應到了，event loop 再回來把它接著跑完。

```mermaid
sequenceDiagram
    participant C as 用戶端
    participant L as event loop（1 條 thread）
    participant P as 連線池
    participant DB as PostgreSQL
    C->>L: GET /async/posts
    L->>P: 借一條連線
    L->>DB: await 查詢（pg_sleep 0.1s）
    Note over L: 掛起這個請求，<br/>去處理其他請求
    DB-->>L: 結果回來
    Note over L: 把 200 筆 row 轉成 ORM 物件<br/>（CPU 工作，在 event loop 上做）
    L->>P: 還連線
    L-->>C: JSON 回應
```

等待期間這個請求只佔一個掛起的 coroutine 物件，非常便宜。代價是：**event loop 一次只執行一段程式**。任何一段不 `await`、一直佔著執行權的程式，都會讓所有其他請求停住。

### `def`：交給 threadpool

`def` 端點不能在 event loop 上跑（它會一路佔著執行權直到結束）。FastAPI 會把它丟進一個 **threadpool**（由 anyio 管理，預設最多 40 條 thread 同時執行），event loop 自己只負責收發 HTTP。

```mermaid
sequenceDiagram
    participant C as 用戶端
    participant L as event loop
    participant T as threadpool（預設 40 條）
    participant P as 連線池
    participant DB as PostgreSQL
    C->>L: GET /sync/posts
    L->>T: 交給一條 thread（40 條都在忙就排隊）
    T->>P: 借一條連線
    T->>DB: 查詢（thread 在這裡乾等 0.1s）
    DB-->>T: 結果回來
    Note over T: 把 row 轉成 ORM 物件
    T->>P: 還連線
    T-->>L: 回傳結果
    L-->>C: JSON 回應
```

thread 等資料庫的時候什麼也不做，但它一直被這個請求佔著。所以同時能「在等資料庫」的請求，最多就是 threadpool 的大小。第 41 個請求要等前面某個做完、空出 thread 才能開始。

### 兩種寫法都繞不過的東西：GIL

標準版的 CPython（這門課用 3.13）有一把全域鎖（GIL）：同一個 process 裡，同一時間只有一條 thread 能執行 Python 程式碼。thread 在等 I/O（網路、資料庫）時會放開這把鎖，所以多條 thread 可以同時「等」；但輪到 Python 自己算的時候（把 row 轉成物件、驗證、轉 JSON），還是一次一條。CPython 從 3.13 起另有不帶 GIL 的 free-threaded 版本（3.13 是實驗性質，3.14 起正式支援，但仍是另外安裝的版本，不是預設）；換成它時，這一章關於 thread 的結論要重新量。

把這三件事放在一起：

| | `async def` | `def` |
| --- | --- | --- |
| 在哪裡執行 | event loop（1 條 thread） | threadpool（預設 40 條） |
| 等資料庫時 | 掛起，event loop 去做別的 | 佔著一條 thread 乾等 |
| 同時能等幾個 | 受連線池限制 | 受 threadpool **和**連線池限制 |
| Python 的 CPU 工作 | 全部在 event loop 那一條 thread 上 | 分在多條 thread 上，但受 GIL 限制，一次一條 |
| 一個不 await 的慢呼叫 | 卡住整個服務 | 只卡住那一條 thread |

接下來三個實驗分別驗證表裡的三列。

## 實驗一：一個 blocking 呼叫凍結整個服務（A3）

A3 不碰資料庫，三個 `async def` 端點各打一輪，每輪 20 個主角 user（`constant(0)`），外加 1 個「旁觀者」：每 0.5 秒打一次 `/healthz`，逾時 5 秒算失敗。

- B：`await asyncio.sleep(1)`，正確的非同步等待
- A：`time.sleep(1)`，在 `async def` 裡呼叫會 blocking 的函式
- C：`fib(30)`，純 CPU 計算

![實驗 B、A、C 的主端點 RPS、p95、/healthz 探針 p95 與失敗數、靶機 CPU](../labs/a3_event_loop/figures/abc_compare.png)

| | 主端點 RPS | 主端點 p95 | `/healthz` 探針 | 靶機 CPU |
| --- | --- | --- | --- | --- |
| B `await asyncio.sleep(1)` | 19.2 | 1,000 ms | 58 次全部成功，p95 10 ms | 4.3% |
| A `time.sleep(1)` | 0.99 | 22,000 ms | 30 秒只送出 5 次，4 次逾時 | 2.6% |
| C `fib(30)` | 11.8 | 1,700 ms | 12 次，2 次逾時，p50 1,200 ms | 94% |

（來源：`labs/a3_event_loop/results/*/locust_stats.csv`、`resources.csv`）

押注 1 的答案是（c）。`time.sleep` 不會交出執行權，event loop 在這 1 秒裡什麼都不能做，20 個請求只能一個接一個睡，理論上剛好每秒 1 個，實測 0.99。每個 user 要等前面十幾個人睡完，所以 p95 是 22 秒。

更嚴重的是旁觀者：`/healthz` 什麼都不做，卻在 30 秒裡只成功回來 1 次。上了 Kubernetes，這就是 liveness probe 失敗、Pod 被重啟（第 3 章的 B3 會重現）。

注意 A 的 CPU 只有 2.6%。服務是「閒著卡死」的：CPU 很低、所有請求都很慢、連健康檢查都逾時。這個組合是 event loop 被 blocking I/O 卡住的典型症狀，第 2 章還會用到。

C 是另一種卡法。`fib(30)` 沒有任何 `await`，每次佔住 event loop 約 85 ms（1 ÷ 11.83 RPS），CPU 頂在 94%。寫成 `async def` 對 CPU 計算沒有任何幫助。

![/healthz 探針的 p95 與吞吐量時間序列：B 全程在 30 ms 以下，A 和 C 頂在 5 秒逾時](../labs/a3_event_loop/figures/healthz_probe.png)

A3 沒有量「同樣的 `time.sleep(1)` 寫在 `def` 端點裡」：照前面的路徑圖，它會被丟進 threadpool，只佔一條 thread，不會卡住 event loop。

## 實驗二：打真的資料庫，轉折點在哪（A4）

A4 換成真的資料庫工作：`/{sync,async}/posts?delay_ms=100`，先在 PostgreSQL 裡 `pg_sleep(0.1)` 佔住連線，再用 SQLAlchemy ORM 撈 200 筆貼文。兩條路徑用同一個 driver（psycopg3）、同一種連線池，連線池開到 100 條，threadpool 維持預設 40。併發 50、100、200、400，每輪 30 秒。

![users 掃描：sync 在 50 users 就到頂，async 在 200 users 到頂；兩者都離理論上限虛線很遠](../labs/a4_sync_vs_async_db/figures/users_sweep.png)

| 併發 | async RPS | sync RPS | async p95 | sync p95 | 靶機 CPU（async / sync，整輪平均） |
| --- | --- | --- | --- | --- | --- |
| 50 | 264 | **312** | 230 ms | 210 ms | 47% / 54% |
| 100 | 388 | 283 | 300 ms | 500 ms | 68% / 54% |
| 200 | **484** | 263 | 510 ms | 1,000 ms | 79% / 57% |
| 400 | 440 | 232 | 1,100 ms | 1,900 ms | 80% / 56% |

（來源：`labs/a4_sync_vs_async_db/results/*/locust_stats.csv`、`resources.csv`）

**轉折點**是「再加併發，RPS 也不會漲」的地方。sync 在 50 就到了，async 在 200。

sync 為什麼停在 50？threadpool 只有 40 條。用 Little's Law 反推：40 條 thread ÷ 312 RPS，每條 thread 平均被一個請求佔 128 ms（100 ms 在等 `pg_sleep`，其餘是查詢、轉物件和排程）。超過 40 個的請求全部在 threadpool 前面排隊，所以併發加倍，p95 也跟著加倍：210 → 500 → 1,000 → 1,900 ms。

async 不經過 threadpool，可以同時等更多個請求，一路漲到 200 併發的 484 RPS。200 併發時 async 484、sync 263 RPS，async 是 sync 的 1.84 倍，押注 2 的答案是（c）。400 併發時是 1.9 倍（440 vs 232）。

但 async 的 484 離連線池算出來的上限（100 條 ÷ 0.1 秒 = 1,000 RPS）還很遠。那時靶機 CPU 整輪平均 79%，去掉爬升的穩態 87%，最高的取樣 96%：已經接近一顆核心。這是第 2 章的主題。

還有一個這次解釋不了的現象：50 併發時 sync 反而比 async 快（312 vs 264），而兩邊的 CPU 都沒有滿。現有的數據（只有 Locust 和 docker stats）看不出 async 多出來的時間花在哪裡，要靠 event loop 內部的指標才能回答，列在[第 5 章](05-next.md)。

## 實驗三：把 threadpool 調大，sync 追平 async（A6）

A4 看起來像「async 比較快」。A6 換一個問法：如果 sync 輸在 threadpool 太小，那把它調大呢？

條件和 A4 的 200 併發那輪相同（連線池 100、`delay_ms=100`），只把 threadpool 從 20 掃到 160。async 也跑同樣四種設定當對照組，因為 `async def` 根本不經過 threadpool，那條線應該是平的。

![threadpool 掃描：sync 從 149 爬到 478 RPS，在 160 時追平 async 的 479；async 四種設定都持平](../labs/a6_threadpool/figures/threadpool_sweep.png)

| threadpool | sync RPS | async RPS | sync p95 | sync 靶機 CPU（整輪平均） |
| --- | --- | --- | --- | --- |
| 20 | 149 | 493 | 1,800 ms | 40% |
| 40（預設） | 265 | 496 | 1,000 ms | 56% |
| 80 | 377 | 488 | 660 ms | 77% |
| 160 | **478** | **479** | 550 ms | 92% |

（來源：`labs/a6_threadpool/results/*/locust_stats.csv`、`resources.csv`。threadpool 40 那兩輪和 A4 的 200 併發同條件，RPS 分別是 265 vs 263、496 vs 484，可以當作重現性的參考。）

押注 3 的答案是（b）：threadpool 160 時 sync 478 RPS、async 479 RPS，打平。

### 為什麼會打平

回到前面的表。async 在 A4 贏的不是「執行比較快」，而是**同時能等的請求比較多**。sync 有 40 條 thread，最多 40 個請求同時在等資料庫；async 最多可以有 100 個（連線池的大小）。在這個工作負載裡，每個請求大部分時間在等，誰能同時等比較多，誰的 RPS 就高。

把 threadpool 調到 160，sync 也能同時等 100 個（剩下的 thread 在連線池前排隊），「同時能等幾個」這個差距就消失了。

消失之後，兩邊撞上同一面牆：每個請求還有一段 Python 的 CPU 工作（把 200 筆 row 轉成 ORM 物件、驗證、轉 JSON）。async 的這段工作全部在 event loop 那一條 thread 上；sync 的分在 160 條 thread 上，但 GIL 讓它們一次只能跑一條。兩邊的上限都是大約一顆核心的 Python 運算量。threadpool 160 的 sync 穩態 CPU 是 103%，async 四輪穩態在 86–88% 之間。容器明明給了 2 顆核心，兩種寫法都只用到大約 1 顆。

sync 的 103% 超過一顆核心，和「一次一條」不矛盾：超出的部分來自不持有 GIL 的工作，例如 psycopg 在等資料庫回應、kernel 收發封包、部分 C 擴充。Python 程式碼本身仍是一次一條。async 則還沒到 100% 就停在 86–88%：請求在 event loop 上排隊，在 CPU 用滿之前就開始了。為什麼會這樣，第 2 章用 A7 解釋。

打平不代表兩者等價。同樣的 RPS，sync 花的 CPU 比較多：整輪平均 CPU ÷ RPS，sync 每個請求 1.92 ms、async 1.70 ms。多出來的是 thread 切換與搶 GIL 的成本。sync 在這個點上離 CPU 的牆更近。

記憶體這次看不出代價。sync 的記憶體峰值從 126 MiB（threadpool 20）到 149 MiB（160），但對照組 async 在完全不受 threadpool 影響的情況下，四輪峰值也在 113 到 144 MiB 之間跳動，所以這個規模的差異分不出是 thread 造成的還是量測本身的變動。

### 結論：async 不是比較快，是等待時比較省

把三個實驗放在一起：

- 在 `async def` 裡，等待幾乎不花成本，但任何不 `await` 的呼叫都會卡住所有人（A3）。
- 在 `def` 裡，每個等待佔一條 thread；thread 數就是同時能等的上限（A4 的 sync 停在 40 條）。
- 只要 thread 夠多，sync 也能等一樣多，然後兩者撞上同一個 CPU 上限（A6）。

這裡的等待很短（100 ms）、同時在等的也不多（最多 100 個），160 條 thread 就夠。如果每個請求要等好幾秒（呼叫很慢的外部 API、長輪詢、WebSocket），同時在等的請求可能是幾千個，需要的 thread 數 = 每秒請求數 × 等待秒數，會大到不實際，這時 async 的優勢才會拉開。這個推論來自 Little's Law，**這門課沒有實測長等待的情境**。

## 帶回你的系統

### 你的服務值不值得改成 async

先算一個數字：**平均同時在等 I/O 的請求數 = 每秒請求數 × 每個請求等 I/O 的秒數**。

1. **這個數字在幾十到一兩百以內**：先別改寫。把 threadpool 調到比這個數字大一些（同時確認連線池也夠，見第 2 章），通常就是最便宜、風險最低的一步。A6 裡從 40 調到 160，sync 從 265 漲到 478 RPS，一行程式都沒改。
2. **這個數字上千，或單次等待以秒計**：async 值得。thread 數撐不到那麼大。
3. **靶機 CPU 已經接近一顆核心**（看單一 process 的 CPU，不是整台機器）：瓶頸是 CPU，sync 和 async 都一樣，改寫沒有用。去看第 2 章。

改成 async 的成本也要算進去：整條呼叫鏈都要換成會 `await` 的函式庫（資料庫 driver、HTTP client、雲端 SDK），只要漏一個 blocking 呼叫，就是 A3 的實驗 A。

FastAPI 的 threadpool 大小在啟動時設定，做法和這個專案的 [`app/main.py`](../app/main.py) 一樣：

```python
from contextlib import asynccontextmanager

import anyio.to_thread
from fastapi import FastAPI


@asynccontextmanager
async def lifespan(app: FastAPI):
    anyio.to_thread.current_default_thread_limiter().total_tokens = 160
    yield


app = FastAPI(lifespan=lifespan)
```

這個數字管的是 anyio 的預設 threadpool：`def` 端點、`starlette.concurrency.run_in_threadpool`、`anyio.to_thread.run_sync` 都用它。`asyncio.to_thread` **不**受它管，它用的是 event loop 自己的預設 executor（Python 3.13 是 min(32, CPU 數 + 4) 條 thread）。

### 怎麼在程式碼裡找出 blocking 呼叫

**用搜尋先掃一遍。** 在 `async def` 函式裡出現這些，就是嫌疑犯：

- `time.sleep(`
- 同步 HTTP client：`requests.`、`urllib.request`、`httpx.Client(`（非 `AsyncClient`）
- 同步資料庫 driver 或 session：`psycopg2`、`pymysql`、`sqlite3`、SQLAlchemy 的 `Session(`／`create_engine(`（非 async 版本）
- 同步的雲端 SDK（例如 `boto3`）、`subprocess.run(`、讀寫大檔案的 `open(`
- 大量 CPU 計算：大型 JSON 處理、pandas、密碼雜湊（bcrypt 之類）、圖片處理

**讓 asyncio 自己告訴你。** 開發或壓測環境開 asyncio 的 debug 模式（環境變數 `PYTHONASYNCIODEBUG=1`），event loop 會在 log 裡記下執行超過 `loop.slow_callback_duration`（預設 0.1 秒）的步驟，指出是哪一個 task。`uvicorn[standard]` 預設會用 uvloop；要確定拿到標準 asyncio 的行為，啟動時加 `--loop asyncio`。

**壓測時放一個旁觀者。** 像 A3 一樣，在打業務端點的同時，用很低的頻率打 `/healthz` 並記錄延遲。症狀對照：

| 症狀 | 可能的原因 |
| --- | --- |
| 業務端點變慢、`/healthz` 也變慢、CPU 很低 | `async def` 裡有 blocking I/O（A3 的實驗 A） |
| 業務端點變慢、`/healthz` 也變慢、單一 process CPU 接近 100% | event loop 上的 CPU 工作太多（A3 的實驗 C、第 2 章） |
| 業務端點變慢、`/healthz` 正常 | 請求在別處排隊：threadpool、連線池、資料庫本身 |

**修法**依情況選：把端點改回 `def`（讓 FastAPI 丟進 threadpool）；在 `async def` 裡只把那一段丟進 thread（要共用上面調大的 threadpool，用 `await anyio.to_thread.run_sync(慢函式)` 或 `await run_in_threadpool(慢函式)`；`asyncio.to_thread` 走的是另一個大小固定的 executor）；或換成 async 版本的函式庫。CPU 計算丟進 thread 只是不讓它一口氣佔住 event loop，受 GIL 限制不會變快，而且那條 thread 跑 Python 時仍要和 event loop 搶 GIL，量大時 event loop 一樣會變慢；真的要多用 CPU，要靠多個 process（第 3、4 章）。

## 自我檢核

1. 一個 `async def` 端點用 `requests.get` 呼叫外部 API，對方平均 300 ms 回應。50 個併發打進來會怎樣？

   <details><summary>答案</summary>

   `requests.get` 是 blocking 呼叫，event loop 在這 300 ms 裡什麼都不能做，請求只能一個接一個處理，RPS 約 1 ÷ 0.3 ≈ 3，所有端點（包含 `/healthz`）都跟著卡住，而 CPU 很低。這是 A3 的實驗 A。改用 `httpx.AsyncClient` 或把端點改成 `def`。

   </details>

2. 一個全部用 `def` 寫的服務，每秒 200 個請求，每個請求要等外部 API 400 ms。預設的 threadpool 40 條夠嗎？

   <details><summary>答案</summary>

   平均同時在等的請求 = 200 × 0.4 = 80 個，比 40 多。超出的請求會在 threadpool 前排隊，p95 會隨流量線性上升（A4 的 sync 那條線）。把 threadpool 調到 80 以上並留餘裕，或改成 async。

   </details>

3. A6 裡 async 那條線為什麼不受 threadpool 影響？這一組數據在實驗設計上的用途是什麼？

   <details><summary>答案</summary>

   `async def` 端點直接跑在 event loop 上，不經過 threadpool。它是對照組：如果 async 的數字也跟著 threadpool 變，代表有別的變因混進來（例如機器的狀態），sync 的變化就不能全歸因給 threadpool。

   </details>

4. 你把服務改成 async，上線後 RPS 完全沒變，靶機那個 process 的 CPU 一直在 100% 附近。發生了什麼事？

   <details><summary>答案</summary>

   瓶頸是 CPU，不是等待。A6 顯示，等待夠用之後 sync 和 async 撞上同一個一顆核心的上限。改寫成 async 不會減少每個請求的 CPU 工作，要嘛減少每個請求的 CPU（第 2 章的 A7），要嘛用更多 process（第 3、4 章）。

   </details>

5. 「async 比 sync 快」這句話，用這一章的數據要怎麼改寫才準確？

   <details><summary>答案</summary>

   async 在「同時在等的請求很多」時能用很少的資源撐住這些等待；sync 要靠 thread，thread 數就是上限。等待夠用之後，兩者的上限都是一個 process 大約一顆核心的 CPU。所以 async 省的是等待的成本，不是執行的速度。

   </details>

## 下一章

A4 的 async 停在 484 RPS，離連線池的上限 1,000 很遠；A6 的兩條線都撞上大約一顆核心。[第 2 章](02-async-limits.md)把「async 撐不住」拆成三種：連線池、event loop 的那一顆 CPU、整個實例的記憶體與排隊。
