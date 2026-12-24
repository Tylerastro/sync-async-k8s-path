# 第 0 章　先學會量：量到的是靶機還是 Locust？

[影片](../videos/ch00/ch00.mp4)・[講稿](../videos/ch00/script.md)

> 對應 lab：[A1 Locust 入門](../labs/a1_locust_basics/)、[A2 攻擊機瓶頸](../labs/a2_attacker_bottleneck/)
> 數據：2026-10-02 `uv run python -m labkit run all`，Docker Compose，cpuset 隔離（db 0–1、靶機 2–3、攻擊機 4–7）
> 互動實驗場（瀏覽器裡的模擬，不用架環境）：[A1](https://tylerastro.github.io/sync-async-k8s-path/play/#a1)、[A2](https://tylerastro.github.io/sync-async-k8s-path/play/#a2)

## 這一章要回答的問題

接下來四章都在比數字：sync 幾 RPS、async 幾 RPS、加一個 Pod 多幾 RPS。在比之前，要先確定兩件事。

第一，報表上的每個數字到底代表什麼。「100 users」聽起來像「每秒 100 個請求」，其實差得很遠。

第二，那個數字量到的是誰的極限。壓測有兩邊：發請求的攻擊機（這門課用 [Locust](https://locust.io/)）和被打的靶機（FastAPI 服務）。哪一邊先用完資源，報表上的 RPS 就是哪一邊的上限。如果先撐不住的是 Locust，你以為在量服務，其實在量壓測工具。

## 先押注

讀下去之前，先把答案寫下來：

1. Locust 開 100 個 users，每個 user 發完一個請求、收到回應後，隨機等 1–3 秒再發下一個。伺服器大約 0.1 秒回應。整體每秒會有幾個請求？
   （a）約 100　（b）約 50　（c）約 10
2. 同一台靶機、同一個幾乎不做事的端點 `/healthz`、同樣 300 users，只把 Locust 的 HTTP client 從 `HttpUser` 換成 `FastHttpUser`。RPS 會差多少？
   （a）差不多　（b）多 20% 左右　（c）多好幾倍

## 先把詞講清楚

**RPS**（requests per second，吞吐量）：每秒完成的請求數。Locust 的 `locust_stats.csv` 裡的 `Requests/s` 是「整輪總請求數 ÷ 整輪秒數」，包含開頭 users 還在爬升的那幾秒。

**延遲**（latency、response time）：從 Locust 送出請求到收到完整回應的時間。它包含網路、伺服器處理，以及請求在伺服器裡**排隊**的時間。後面幾章你會看到，延遲變高多半不是「處理變慢」，而是「排隊變長」。

**p50、p95**：把一輪所有請求的延遲由小排到大，第 50 百分位和第 95 百分位。p50 是一般人的體驗，p95 是「每 20 個請求就有 1 個比這更慢」。平均值會被少數極端值拉動，也會把一群很慢的請求藏起來，所以這門課看 p95。Locust 的百分位數是分桶後的近似值：100 ms 以下取整數、1 秒以下取到 10 ms、10 秒以下取到 100 ms、10 秒以上取到 1 秒，所以報表上常出現 1,000、1,100、22,000 這種整齊的數字。

**併發**（concurrency）：同一個瞬間「正在處理中」的請求數。它和 users 不是同一件事：一個在 wait 的 user 不佔伺服器任何資源。

**users**：Locust 的虛擬使用者。每個 user 是一個迴圈：送出請求 → 等回應 → 等 `wait_time` → 送下一個。

**`wait_time`**：兩個請求之間的思考時間。`between(1, 3)` 是 1 到 3 秒均勻分布，平均 2 秒；`constant(0)` 是收到回應立刻送下一個，這時每個 user 永遠恰好有 1 個請求在飛，**users 數就是併發數**。A2 到 A7 都用 `constant(0)`，就是為了讓 users 直接等於併發；A1 和 A8 要模擬真人，才用 `between(1, 3)`。

**closed-loop（封閉迴圈）壓測**：下一個請求要等上一個回應回來才送。Locust 預設就是這樣。後果是：**伺服器變慢，Locust 就自動送得少**。所以 closed-loop 壓測的 RPS 不是你設定的輸入，而是伺服器速度決定的輸出。真實網路流量比較接近 open-loop：使用者不會因為你的伺服器慢就少來幾個。讀 A8 的崩潰數據時要記得這個差別。

## 實驗一：100 users 為什麼只有 48 RPS（A1）

A1 用 `SocialBrowser` 打 `/async/posts?delay_ms=100`（資料庫 `pg_sleep` 0.1 秒再撈 200 筆貼文）和 `/async/users`，比例 3 : 1，`wait_time = between(1, 3)`。只動 users：10、50、100，各跑 40 秒。連線池開到 20 條，確保瓶頸不在資料庫連線（理由在下面的 Little's Law 一節算給你看）。

![RPS 對 users 數：三個實測點貼著 users ÷ (平均 wait + 回應時間) 的虛線，100 users 時 48.2 RPS](../labs/a1_locust_basics/figures/rps_vs_users.png)

| users | RPS | p95 | 平均回應時間 |
| --- | --- | --- | --- |
| 10 | 4.9 | 140 ms | 95.8 ms |
| 50 | 24.6 | 160 ms | 97.5 ms |
| 100 | 48.2 | 160 ms | 96.9 ms |

（來源：`labs/a1_locust_basics/results/users{10,50,100}/locust_stats.csv` 的 Aggregated 列）

答案是（b）。users 加 10 倍，RPS 也加 9.9 倍，但絕對值只有 users 的一半左右。p95 從頭到尾停在 140–160 ms，代表靶機很閒，沒有排隊。限制 RPS 的是 `wait_time`：每個 user 大部分時間在「想」，不在等伺服器。

![三輪的時間序列：users 在 2 秒內到齊，RPS 幾秒內走平，p95 停在 130–160 ms](../labs/a1_locust_basics/figures/timeseries.png)

### Little's Law：把 users、RPS、延遲串起來

Little's Law 是排隊理論裡最好用的一條式子：

> **系統裡平均的件數 = 每秒進來的件數 × 每件平均停留的時間**（L = λ × W）

它不在乎系統內部怎麼運作，只要系統是穩定的（進來的速度等於出去的速度）就成立。用 A1 的 100 users 那輪算兩次。

**第一次，把整個壓測迴圈當成系統。** 100 個 user 都在迴圈裡，每個 user 跑一圈的時間是「回應時間 R ＋ 思考時間 Z」。所以：

```
users = RPS × (R + Z)
100  ≈ 48.15 × (0.0969 + 2.0) = 101.0
```

反過來預測 RPS：100 ÷ 2.097 秒 = 47.7，實測 48.2，差 1%。這條式子就是 `rps_vs_users.png` 那條虛線（圖上用 p50 代入回應時間，結果幾乎一樣）。

**第二次，只把靶機當成系統。** 同時在靶機裡處理中的請求數 = RPS × 平均回應時間 = 48.15 × 0.0969 ≈ 4.7 個。只看 `/async/posts`：36.0 RPS × 0.125 秒 ≈ 4.5 條資料庫連線同時被佔用。預設的連線池只有 5 條，尖峰一來就會排隊；開到 20 條才有餘裕。這就是 A1 把 `DB_POOL_SIZE` 設成 20 的原因。

這個「需要的資源數量 = 每秒請求數 × 每個請求佔用它的時間」會在第 1、2、4 章一直出現：threadpool 要幾條、連線池要幾條、總共有幾條資料庫連線可以分，都是這條式子。

## 實驗二：量到的是 Locust 的極限（A2）

A2 讓靶機做最少的事：打 `/healthz`，不碰資料庫，300 users、`constant(0)`。三輪只換攻擊方式：

1. `HttpUser`：Locust 預設的 client，底層是 Python 的 `requests`。
2. `FastHttpUser`：底層換成較輕量的 `geventhttpclient`。
3. `FastHttpUser` 加 `--processes 4`：Locust 開 4 個 process，用滿攻擊機容器的 4 顆核心。

![三種攻擊方式的 RPS、p95、攻擊機 CPU、靶機 CPU：HttpUser 時攻擊機 100%、靶機只有 23%](../labs/a2_attacker_bottleneck/figures/attacker_vs_target.png)

| 攻擊方式 | RPS | p95 | 攻擊機 CPU | 靶機 CPU |
| --- | --- | --- | --- | --- |
| `HttpUser` | 4,829 | 19 ms | 100% | 23% |
| `FastHttpUser` | 20,349 | 16 ms | 99% | 76% |
| `FastHttpUser` × 4 processes | 25,690 | 14 ms | 123%（可用 400%） | 85%（整輪平均）、96%（去掉爬升的穩態） |

（CPU 100% = 一顆核心。來源：`labs/a2_attacker_bottleneck/results/*/locust_stats.csv`、`resources.csv`）

答案是（c）：RPS 變成原本的 4.2 倍。

第一輪，攻擊機那一顆核心整段貼在 100%，靶機只用了 23%。4,829 RPS 是 Locust 單一 process 用 `requests` 發請求的上限，和靶機無關。第二輪換了 client，RPS 變成 20,349，但攻擊機還是 99%：瓶頸仍然在 Locust，只是上限變高了。第三輪攻擊機有 4 顆核心可用、只用了 1.2 顆，有餘裕了；這時靶機的 CPU 時間線貼著 100%，才終於量到靶機。靶機是 1 個 uvicorn worker，也就是一個 process、一條 event loop，用滿就是一顆核心（第 1、2 章會一直回到這件事）。

![CPU 與記憶體時間線：單 process 兩輪的攻擊機線貼在 100%，四 process 那輪換成靶機貼著 100%](../labs/a2_attacker_bottleneck/figures/cpu_timeline.png)

注意 p95 的欄位：19、16、14 ms，幾乎看不出差別。**光看 Locust 報表，你分辨不出瓶頸在哪一邊**，一定要同時看兩邊的 CPU。

後面的 lab 都用單一 process 的 `FastHttpUser`。A3 到 A8 的流量都在 2,000 RPS 以下，離 20,349 很遠；labkit 每輪也會採樣攻擊機 CPU，A3–A7 攻擊機的整輪平均都在 10% 以下，A8 最高的單一取樣是 61%。

## 為什麼要把攻擊機和靶機隔開

A2 第一輪告訴你攻擊機會先撐不住。如果攻擊機和靶機跑在同一組 CPU 上，還會多一個問題：攻擊機越用力，靶機分到的 CPU 越少。你加壓想看靶機的極限，結果是攻擊機把靶機的 CPU 搶走了，量到的上限會隨攻擊強度改變。

所以 [`compose.yaml`](../compose.yaml) 把三個容器各自鎖在不同核心並限制記憶體：

| 容器 | cpuset（VM 的 vCPU 編號） | 記憶體上限 | 角色 |
| --- | --- | --- | --- |
| `db` | 0, 1 | 1 GiB | PostgreSQL，`max_connections=200` |
| `app` | 2, 3 | 256 MiB | 靶機：1 個 uvicorn worker |
| `locust` | 4–7 | 2 GiB | 攻擊機 |

隔離還帶來三個好處。第一，記憶體上限讓失敗方式可以重現：A8 的崩潰就是撞到這個 256 MiB。第二，數字可以比較：每一輪都在同樣的資源條件下跑。第三，干擾可以被看見：labkit 開跑前會記下 VM 上不屬於這個專案的容器（寫在 `run.json` 的 `foreign_containers`），採樣時也記它的 CPU。2026-10-02 的 41 輪裡，VM 上一直有 1 個不相干的容器，每輪平均 CPU 在 0.5% 到 1.3% 之間。

每一輪開始前 labkit 也會重建資料庫（`docker compose down -v` 再 `up`），讓每一輪都從同一份種子資料（50 users、200 posts）開始。

在 macOS 上，cpuset 的編號是 Docker／OrbStack Linux VM 的 vCPU，不是 Mac 的實體核心。VM 少於 10 顆 vCPU 時要自己縮小各組 cpuset（見 [reference](reference.md#常見坑)）。上了 Kubernetes 之後，同樣的事情改用 `requests`／`limits` 來表達，第 3 章會遇到。

## 帶回你的系統

**一份壓測報告至少要有這些，否則數字不能用：**

1. 攻擊端每個 process 的 CPU。任何一個接近一顆核心的 100%，RPS 就只是靶機能力的下限。
2. 靶機的 CPU 與記憶體，以及它們的上限（幾顆核心、多少 MiB）。
3. 壓測模型：users 數、`wait_time`、是 closed-loop 還是固定到達率、爬升多久、跑多久。
4. p50、p95、錯誤數。百分位要用「最近一段時間」的視窗看時間序列（Locust 加 `--csv-full-history`），不要只看開跑至今的累積值，累積值會把後段的崩潰抹平。

**先量天花板再量業務。** 在打業務端點之前，先用最輕的端點（例如 `/healthz`）確認攻擊機加網路加框架能打到多少。業務端點的數字如果接近這個天花板，你量到的可能是工具，不是業務邏輯。

**用 Little's Law 把線上流量翻譯成壓測參數，也用它估資源。**

- 想模擬線上每秒 X 個請求、使用者平均思考 Z 秒：users ≈ X × (R + Z)。
- 需要幾條 thread、幾條資料庫連線：平均同時佔用數 = 每秒請求數 × 每個請求佔用它的時間。實際要留餘裕給尖峰。

**一次只改一個變因，每輪重置狀態。** 改了兩個東西之後數字變了，你不會知道是哪一個造成的。

## 自我檢核

1. 200 users、`wait_time = between(2, 4)`，伺服器平均 0.2 秒回應，沒有排隊。RPS 大約多少？

   <details><summary>答案</summary>

   平均思考時間 3 秒，每個 user 一圈 3.2 秒。RPS ≈ 200 ÷ 3.2 ≈ 62。users 不是 RPS。

   </details>

2. 一份報告寫「3,000 RPS、p95 20 ms」，附註攻擊機 CPU 98%。你能下什麼結論？

   <details><summary>答案</summary>

   只能說靶機「至少」撐得住 3,000 RPS。攻擊機已經頂滿，靶機真正的上限還沒量到，要加攻擊機的 process 或機器再量一次。A2 的第一輪就是這種情況。

   </details>

3. 一個服務平均每秒 800 個請求，每個請求平均佔用一條資料庫連線 25 ms。連線池平均要幾條？

   <details><summary>答案</summary>

   800 × 0.025 = 20 條是平均值。流量有尖峰、延遲有變動，實際要留餘裕；如果池子剛好 20 條，尖峰時請求就會在池子前排隊，p95 變高。第 2 章會看到連線池不夠時的樣子。

   </details>

4. A2 到 A7 為什麼用 `constant(0)`，而不是 `between(1, 3)`？

   <details><summary>答案</summary>

   `constant(0)` 時每個 user 永遠只有一個請求在飛，users 數就等於併發數，可以直接控制「同時有幾個請求在靶機裡」。這樣 RPS ＝ users ÷ 平均延遲，量到的是靶機在這個併發下的處理能力，不會被思考時間稀釋。

   </details>

5. closed-loop 壓測時，靶機變慢會發生什麼事？為什麼這會讓崩潰「看起來比較輕」？

   <details><summary>答案</summary>

   每個 user 要等到回應才送下一個，所以靶機變慢時 Locust 自動送得比較少，壓力跟著下降。真實流量不會因為你慢就少來，請求會在前面越積越多。所以 closed-loop 量到的崩潰通常比真實情況溫和。

   </details>

## 下一章

工具校準好了。[第 1 章](01-sync-vs-async.md)開始比較同一個端點寫成 `def` 和 `async def` 時，請求在伺服器裡各走哪條路、各卡在哪裡。
