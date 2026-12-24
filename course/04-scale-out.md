# 第 4 章　水平擴展：加 Pod 之後瓶頸去了哪

[影片](../videos/ch04/ch04.mp4)・[講稿](../videos/ch04/script.md)

> 對應 lab：[C1 replicas](../labs/c1_replicas/)、[C2 PgBouncer](../labs/c2_pgbouncer/)、[C3 HPA](../labs/c3_hpa/)
> 數據：2026-12-17，OrbStack 內建的 Kubernetes v1.36.5（單節點，VM 10 vCPU / 8 GB），每個 Pod 1 個 uvicorn worker、requests = limits = 1 核，PostgreSQL 17 `max_connections=200`；Locust 在 compose 的 locust 容器（cpuset 4-7）
> 互動實驗場（瀏覽器裡的模擬，不用架環境）：[C1](https://tylerastro.github.io/sync-async-k8s-path/play/#c1)、[C1 的 `--workers`](https://tylerastro.github.io/sync-async-k8s-path/play/#c1w)、[C2](https://tylerastro.github.io/sync-async-k8s-path/play/#c2)、[C3](https://tylerastro.github.io/sync-async-k8s-path/play/#c3)

## 這一章要回答的問題

第 2 章收在「一個 process 的上限是一顆核心」，第 3 章確認了把單一 Pod 的 CPU limit 加大沒有用。要更多吞吐，就要更多 process。這一章回答四件事：

1. 加 Pod，吞吐量會線性成長嗎？不會的話，卡在哪？
2. 第 2 章留下的問題：**那開 `uvicorn --workers 4` 不就好了？**
3. 每個 process 都有自己的連線池，Pod 一多就撞上資料庫的 `max_connections`。PgBouncer 解掉什麼、解不掉什麼？
4. 用打垮單一實例的階梯流量再打一次，HPA 跟得上嗎？多個 Pod 撐不撐得到 3,000 users？

## 先押注

1. 每個 Pod 1 核、users 跟著 Pod 數等比例增加，1 → 4 個 Pod，RPS 會變成幾倍？
   （a）2 倍左右　（b）3 倍左右　（c）接近 4 倍
2. 同樣是 4 個 process，「1 Pod × 4 workers」和「4 Pods × 1 worker」，吞吐量誰高？
   （a）workers 高（少了 Service 轉發）　（b）差不多　（c）Pods 高
3. 4 個 Pod、每個 pool 30，需要 4 × 2 個 engine × 30 = 240 條連線，PostgreSQL 只給 200。會發生什麼？
   （a）大量 5xx　（b）沒有錯誤，但少一個 Pod　（c）整個 Deployment 起不來
4. 每個交易在資料庫裡佔住連線 100 ms。在 app 和 PostgreSQL 之間加 PgBouncer（server 連線 20 條），吞吐量會？
   （a）變高　（b）差不多　（c）變低很多
5. 1,000 個使用者連在 1 個 Pod 上，HPA 加出第 2 個 Pod，它 Ready 了。接下來 30 秒，第 2 個 Pod 會分到多少流量？
   （a）一半　（b）一小部分　（c）幾乎沒有

## 加 Pod：線性嗎（C1）

每個 Pod 1 worker、1 核、pool 20，每個 Pod 配 100 users 打 `/async/posts?delay_ms=20`（delay 只有 20 ms，讓每個 Pod 卡在 CPU，加 Pod 才是在加 CPU）。每個設定跑兩次。

![1 → 4 個 Pod：517 → 1,952 RPS，貼著理想線性；PostgreSQL 與攻擊機的 CPU 都還很低](../labs/c1_replicas/figures/replicas_sweep.png)

| Pod 數 | RPS（兩次平均） | p95 | PostgreSQL CPU | Locust CPU |
| --- | --- | --- | --- | --- |
| 1 | 517 | 230 ms | 8–9% | 6% |
| 2 | 1,010 | 250 ms | 16–17% | 11–12% |
| 3 | 1,485 | 250–260 ms | 24% | 16% |
| 4 | 1,952 | 250 ms | 32–33% | 22–23% |

**1 → 4 個 Pod 是理想線性的 94%（3.77 倍）。**（押注 1 的答案：（c）。）在 4 個 Pod 內沒有找到線性斷掉的地方：PostgreSQL 只用了三分之一顆核心，攻擊機用了不到四分之一顆，靶機、DB、Locust 加起來 3.9 核（節點有 10 vCPU），每個 Pod 的 CFS 節流 ≤ 0.4%。

沒有量 5 個以上，原因本身就是答案的一部分：pool 20 時，連線預算只允許 4 個 Pod（加上換版多出的 1 個）。**在這個設定裡，加 Pod 先撞到的是連線預算，不是 CPU。**

## `uvicorn --workers 4` 不就好了？（C1）

把第 2 章結尾的四個子問題逐一用數據回答。比較的兩邊都是同樣數量的 process、同樣的 CPU 總量（1 Pod × N workers 時 limit = N 核）。

![同樣的 process 數，兩種形狀的 RPS 一樣；1 Pod × N workers 的記憶體峰值多 59–61 MiB](../labs/c1_replicas/figures/workers_vs_pods.png)

**吞吐量：一樣。**（押注 2 的答案：（b）。）2 個 process：2 Pods 1,010 vs 1 Pod × 2 workers 1,012 RPS；4 個 process：1,952 vs 1,913 RPS。差距比同一個設定重跑一次的差距還小（1 Pod × 4 workers 兩次是 1,974 和 1,853）。少了一層 Service 轉發，沒有換到看得見的吞吐量。

**連線總數：一樣多，但換版時的單位變大。** 每個 worker 各有一份 pool，1 Pod × 4 workers × 2 個 engine × 20 = 160 條，和 4 個 Pod 一樣。差別在 rollout：maxSurge 1 多出來的是一整個 4-worker 的 Pod，(1 + 1) × 4 × 2 × (20 + 0) = 320 > 200，這個 Pod 換版會像 [B4](../labs/b4_rollout/) 的 deadlock 那輪一樣卡死（依公式計算，沒有實際跑這個 rollout）。

**記憶體：同一個上限，多用一些。** 1 Pod × N workers 的記憶體峰值平均多 59–61 MiB（2 workers：208、220 vs 147、159 MiB；4 workers：354、352 vs 294、294 MiB）。`uvicorn --workers` 會多一個管理 worker 的主 process，但這次沒有逐一量每個 process，差異的組成沒有拆開。更重要的是所有 worker 共用一個記憶體上限：一個 worker 吃太多，整個容器一起被 OOM 終止的風險，這次沒有實測。

**一個 worker 卡住時：K8s 只看得到 Pod。** 用 B3 的 sync-sleep 流量打兩種形狀：

![被 sync-sleep 卡住時，1 Pod × 2 workers 58% 的時間沒有 Ready Pod、/healthz 85 次只成功 4 次；2 Pods × 1 worker 只有 16% 的時間沒有 Ready Pod](../labs/c1_replicas/figures/stuck.png)

| | `/healthz` 探針成功 | 沒有 Ready Pod 的時間 | 重啟 |
| --- | --- | --- | --- |
| 1 Pod × 2 workers | 4 / 85 | 58% | 3 次，每次整個 Pod（兩個 worker 一起） |
| 2 Pods × 1 worker | 133 / 156 | 16% | 5 次，兩個 Pod 各自 |

兩個 worker 在同一個 Pod 裡時，Service 只有「這個 Pod Ready 或不 Ready」兩種選擇，liveness 也只能重啟整個 Pod。分成兩個 Pod 時，一個卡住、被拿出 Service，另一個還能接新連線。readiness、liveness、Service 分流、重啟，K8s 所有的機制都以 Pod 為單位。這次的流量讓兩個 worker 都卡住；「只有一個 worker 卡住」的情況沒有測。

結論：在 K8s 上，**一個 Pod 一個 worker、用 replicas 擴展**。吞吐量一樣，但記憶體、連線預算的換版單位、失敗的隔離都比較好算、比較好控制。`--workers` 適合沒有 orchestrator、只能在一台機器上跑一個容器的情況。

## 連線預算（C1、B4）

每個 process 的每個 SQLAlchemy engine 各有一個連線池，最多開到 `pool_size + max_overflow` 條。換版當下 Pod 最多，所以預算要用那個時刻算（和[第 3 章](03-kubernetes.md)同一條公式）：

```
(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線
```

本專案每個 process 有 2 個 engine（sync 與 async）、`max_overflow=0`，而且啟動時就把兩個 pool 都預熱到滿。所以預算不夠時，Pod 在**啟動時**就拿不到連線、起不來。一般服務用到才建立連線（SQLAlchemy 預設 `pool_size=5`、`max_overflow=10`），Pod 會照樣 Ready，要到流量上來、pool 開滿時才出現 `too many clients`。後者更難發現。

C1 刻意讓 4 個 Pod × pool 30 = 240 > 200：

![4 Pod × pool 30：整輪只有 3 個 Pod Ready、PostgreSQL 連線卡在 180 條、0 失敗](../labs/c1_replicas/figures/overflow.png)

4 個 Pod 同時啟動、搶連線，3 個各拿到 60 條，第 4 個一直 `FATAL: sorry, too many clients already`、`CrashLoopBackOff`。Service 只送流量給 Ready 的 Pod，所以 **0 失敗**，RPS 是 4 個 Pod 時的 79%（1,539 vs 1,952）。（押注 3 的答案：（b）。）B4 的 deadlock 那輪則是 rollout 永遠不會完成。兩種都不會出現在錯誤率上，要看 Ready 數和 rollout 狀態才看得到。

## PgBouncer 解掉什麼、解不掉什麼（C2）

PgBouncer 是夾在 app 和 PostgreSQL 中間的連線池。transaction pooling 模式下，app 對它開的 client 連線很便宜；只有交易進行中，PgBouncer 才借一條真正的 PostgreSQL 連線（server 連線），交易結束立刻收回。4 個 Pod、400 users，兩組流量：

![交易很短時：直連 2,366、PgBouncer 2,341 RPS，PostgreSQL 看到的連線從 160 條降到 20 條](../labs/c2_pgbouncer/figures/short_tx.png)

![連線被佔住時：PgBouncer(20) 只剩 187 RPS、p95 2.3–2.4 秒；server 連線開到 80 才回到 728 RPS](../labs/c2_pgbouncer/figures/held_tx.png)

| 流量 | 直連 pool 20 | PgBouncer server 20 | PgBouncer server 80 |
| --- | --- | --- | --- |
| 交易很短（`delay_ms=0`） | 2,366 RPS，PG 160 條 | 2,341 RPS，PG 20 條 | — |
| 每個交易佔住 100 ms（`delay_ms=100`） | 712 RPS，PG 160 條 | 187 RPS，p95 2.3–2.4 秒 | 728 RPS，PG 80 條 |

（兩次平均；括號外的 PgBouncer 數字是它的 `DEFAULT_POOL_SIZE`）

- **解掉的：閒置連線佔掉的預算。** 交易很短時，20 條 server 連線就做完直連 160 條的事。直連的 160 條裡，sync engine 的 80 條在 `/async/*` 流量下一直閒著。經過 PgBouncer 後，每個 Pod pool 開到 50（直連需要 400 條，放不下）也能跑，PostgreSQL 仍然只看到 20 條。
- **解不掉的：真的被佔住的連線。**（押注 4 的答案：（c），直連 712 RPS → 187 RPS。）每個交易佔住 100 ms，20 條 server 連線一秒最多完成 200 個交易，實測 187 RPS。需要的 server 連線 = RPS × 每次佔用時間，PgBouncer 改變不了這個數字。server 連線開到 80，才回到直連的水準。
- **一個意外：prepared statement 沒有出錯。** psycopg 3 在同一條連線上執行同一句 SQL 超過 5 次會改用 prepared statement，transaction pooling 下有出錯的風險。關掉 PgBouncer 的追蹤（`MAX_PREPARED_STATEMENTS=0`）卻是 0 錯誤：C2 只打唯讀的 `/async/posts`，還連線時交易還開著，SQLAlchemy 的 ROLLBACK 讓 psycopg 把計數歸零，永遠到不了 5 次。有 commit 的請求不一樣：還連線時已經沒有交易，psycopg 不送 ROLLBACK、計數也不歸零，同一條連線上同一句 SQL 累積超過 5 次就會 prepare（依 psycopg 3.3.4 原始碼，本課程未實測），所以追蹤不要關。細節在 [C2 的 README](../labs/c2_pgbouncer/#prepared-statement)。

## HPA 跟得上嗎（C3）

最後用 [A8](../labs/a8_step_load/) 的流量收尾：擬真的使用者（滑 feed 為主，每次動作間隔 1–3 秒，feed 的交易 `pg_sleep` 100 ms），10 → 100 → 1,000 → 2,000 → 3,000 users，每階 90 秒。每個 Pod 1 worker、1 核、256Mi，經過 PgBouncer（app 端 pool 50、PostgreSQL 端 150 條）。四種設定各一輪；下面的數字都取每一階的後半段（2,000 users：t 315–360；3,000 users：t 405–450），成功 RPS 是平均、p95 是逐 10 秒 p95 的中位數。

![3,000 users 那一階：固定 1 Pod 302 RPS、p95 16 秒；HPA 637 RPS、p95 13 秒；固定 4 Pod 1,439 RPS、p95 150 ms、0 失敗；pool 5 只有 61 RPS、p95 25 秒、失敗 18%](../labs/c3_hpa/figures/step_timeline.png)

| | 2,000 users：成功 RPS | p95 | Pod 的 CPU | 3,000 users：成功 RPS | p95 | Pod 的 CPU |
| --- | --- | --- | --- | --- | --- | --- |
| 固定 1 Pod | 377 | 6.9 s | 1 個，89% | 302 | 16 s | 1 個，91% |
| HPA（pool 50） | 622 | 4.5 s | 2 個：86% 與 41% | 637 | 13 s | 2 個：91% 與 59% |
| 固定 4 Pod | 963 | 120 ms | 4 個，各 43–49% | 1,439 | 150 ms | 4 個，各 65–71% |
| HPA（pool 5） | 60 | 30 s | 1 個，25% | 61 | 25 s | 1 個，21% |

pool 5 那輪是修好攻擊端之前跑的（整輪 60 RPS，沒有 port 錯誤），沒有重跑；其他三輪是修好之後的那一次。

**1 個 Pod：** 1,000 users 時 478 RPS、p95 160 ms，剛好是全部流量；2,000 users 時不升反降到 377 RPS、p95 6.9 秒。A8 猜測的機制這次有了直接證據（A8 那一輪本身仍然沒有 log）：app log 有 `QueuePool limit of size 50 … timeout 30.00`（21 次），同時 Locust 收到 21 個 HTTP 500。連線池等滿 30 秒就丟 500。記憶體峰值 234 MiB、沒有重啟，async 到 3,000 users 都沒有 OOM（sync 的 OOM 這裡沒測）。`/readyz` 也用同一個 pool，pool 排滿時它也逾時，Pod 被拿出 Service，新連線變成 `Connection refused`。

**HPA：擴了，但新 Pod 分不到流量。** HPA 這輪有兩次觀察（另一次是修好攻擊端之前跑的，在攻擊端出錯之前可以比，見 [C3 README](../labs/c3_hpa/#hpa擴了但新-pod-分不到流量)）：

![HPA 加出來的第 2 個 Pod：建立到 Ready 2 秒；Ready 後等了 16 秒，到 2,000 users 的新連線進來才開始吃 CPU；第 3 個 Pod 在 t = 450 秒建立，壓測結束前沒有 Ready](../labs/c3_hpa/figures/pod_startup.png)

| 秒（0 = Locust 開始） | 第 1 次 | 第 2 次（正式） |
| --- | --- | --- |
| Pod 的 CPU 第一次 ≥ 70% | 187.6 | 190.0 |
| HPA 擴到 2 | 240.5 | 255.4 |
| 新 Pod Ready | 245 | 257 |
| 新 Pod 的 CPU 第一次 > 10% | 271.3 | 272.7 |
| HPA 擴到 3 | 435.5（Ready 442.6） | 450.4（壓測結束前沒有 Ready） |

- **決定得晚。** 從 Pod 的 CPU 超過 70% 到 HPA 擴到 2，兩次分別 53 秒與 65 秒。HPA 的數字來自 metrics-server，比 docker stats 慢也比較低；兩次都是連續看到兩次 66% 沒動作，到 67% 才擴：66 ÷ 60 = 1.10，沒有超過預設 10% 的容忍度。HPA 的數字每 15 秒更新一次，什麼時候從 66 跳到 67，決定了兩次差的那 15 秒。
- **Pod 本身很快。** 建立到 Ready 2–6 秒。
- **Ready 之後分不到流量。**（押注 5 的答案：（c）。）新 Pod Ready 之後 CPU 幾乎是 0%，兩次都到 t 271–273 才開始吃 CPU，也就是 t 270 階梯爬到 2,000 users、有新連線進來之後。第 2 次比第 1 次晚 15 秒決定，開始接流量的時間卻只差 1.4 秒。Service 的負載平衡以**連線**為單位，keep-alive 的連線建立時落在哪個 Pod，之後每個請求都送到那裡。HPA 加出來的 Pod 只分得到之後才建立的連線。

![2,000 users 那一階（後半段），第 1 個 Pod 86%、第 2 個 41%；第 1 個 Pod 短暫 NotReady 時（t 314、351、427 起），第 2 個 Pod 的 CPU 跳到 77–93%](../labs/c3_hpa/figures/per_pod_cpu.png)

- **平均值蓋住了忙的那個 Pod。** 2,000 users 那一階的後半段，第 1 個 Pod 86%、第 2 個 41%，HPA 看到的平均是 51–58%，低於 60%，沒有理由再擴。不過這不是全部的原因：在這之前的 t 270 與 285，HPA 看到 67% 和 68%，已經超過容忍度，也沒有擴。原因沒有查明（HPA 對剛 Ready 的 Pod 的 CPU 有特別處理，可能相關，未驗證）。
- **新連線落在哪裡，負載就跟到哪裡。** 第 1 個 Pod 因為 `/readyz` 逾時被短暫拿出 Service 時，第 2 個 Pod 的 CPU 跳到 77–93%。NotReady 不會切斷已經建立的連線（第 3 章 B3），但這段時間新建立的連線全部落到第 2 個 Pod；攻擊端在高負載時一直有連線關掉重開（原因沒有查明，見 C3 README 的限制）。
- **3,000 users 時，第 3 個 Pod 一次來得及、一次來不及。** 第 1 次在 3,000 users 那一階中間有了第 3 個 Ready 的 Pod；正式那次在壓測結束前 2 秒才決定擴，整階只有 2 個 Pod。

為了確認這不是測試環境的特例，[C3 的 `conn_probe.py`](../labs/c3_hpa/#重現中途加-pod-時連線怎麼分) 從 compose 和叢集內各打一次，在 1,000 users 時手動加第 2 個 Pod：兩邊都是 1,000 條連線留在舊 Pod、新 Pod 0 條，直到新的 users 進來。加到 2,000 users 時，compose 那次數到舊 Pod 1,516 條、新 Pod 422 條：原來的 1,000 條沒有搬，新進來的大致平分。到 3,000 users 時兩邊的連線數在 5 秒內大幅擺動，「黏在舊 Pod」就不足以描述了。

**pool 5：CPU 很低，HPA 不動。** 每個 Pod 只有 5 條連線，請求在 app 的連線池裡排隊：60–62 RPS、p95 15–30 秒、1,107 個 HTTP 500，Pod 大部分時間不是 Ready。CPU 只有 20–25%，HPA 整輪都是 1 個 Pod。CPU 看不到「在等」。

**多個 Pod 撐不撐得到 3,000 users？** 4 個 Pod 撐得住：1,439 RPS（1,000 users 時 482 的 3 倍是 1,446，流量全部消化）、p95 150 ms、0 失敗，每個 Pod 65–71%，PostgreSQL 27%，PgBouncer 的 server 連線在這一段最多 130 條，爬升途中最多 140 條（上限 150）。前提是 4 個 Pod 在使用者連進來之前就在；HPA 從 1 個 Pod 開始，3,000 users 時只有 2 個 Pod 在接流量，637 RPS、p95 13 秒。固定 2 個或 3 個 Pod 夠不夠：**未實測**。

### 攻擊端不是瓶頸嗎？

C3 正式跑了三次，前兩次都是攻擊端先倒（[C3 README 的「前兩次跑」](../labs/c3_hpa/#前兩次跑攻擊端先倒)）：

1. **DNS。** 固定 1 Pod、HPA、固定 4 Pod 三輪，從 1,000 users 起 RPS 都是 479–492，4 個 Pod 和 1 個 Pod 一樣快。去每個 Pod 裡數連線，4 個 Pod 加起來只有 1,022 條：另外 1,000 個 user 卡在查 DNS（壓測中每次 4 秒），根本沒連上。改成直接打 Service 的 ClusterIP。
2. **本機 port。** 改打 ClusterIP 之後，多 Pod 的兩輪在高 users 時出現 `OSError(99, 'Cannot assign requested address')`（固定 4 Pod 36,758 次、HPA 17,010 次）。Locust 端每秒多出 473 條 TIME_WAIT，每條佔住本機 port 60 秒，473 × 60 = 28,380，超過 port 範圍 32768–60999 的 28,232 個；實測 Locust 端 ESTABLISHED + TIME_WAIT 停在 28,231。修法是在 `compose.yaml` 的 locust 服務把 port 範圍放寬到 1024–65535、打開 `tcp_tw_reuse`。修好之後，固定 4 Pod 在 3,000 users 時 0 失敗，Locust 只用了 35%（100% = 1 核）。修之前同一階是 921 RPS、失敗 28.9%。

這是第 0 章那句話的實例：**吞吐量不隨你加的資源改變時，先檢查攻擊端。**

## 為什麼會這樣

- **吞吐量的單位是 process，不是核心數，也不是 Pod 數。** 每個 Python process 最多吃一顆核心（第 2、3 章），所以「加 process」才加得到吞吐量；這些 process 放在幾個 Pod 裡，吞吐量一樣（C1）。
- **資料庫連線是跨 Pod 的共用資源。** CPU、記憶體可以隨 Pod 一起加，`max_connections` 不會。每加一個 Pod，就多一份 pool 從同一個預算裡扣；換版時還要多扣一份。
- **連線數有兩種意思。** 「開著的連線」可以靠 PgBouncer 壓縮；「同時在跑的交易」= RPS × 每次佔用時間，是工作量本身，只能靠縮短佔用時間或加大資料庫端的容量。
- **Service 分的是連線，不是請求。** kube-proxy 在連線建立時挑一個 Pod，之後這條 keep-alive 連線上的每個請求都去同一個 Pod。Pod 數固定、使用者陸續連進來時，這和逐請求分流差不多（C3 固定 4 Pod、2,000 users 時每個 Pod 43–49%）；中途加 Pod 時就差很多。
- **HPA 是一個慢的、看平均的回饋迴路。** 它看 metrics-server 的 CPU（每 15 秒）、只對超過容忍度的差距反應、拿所有 Pod 的平均和目標比。流量是階梯式暴增、負載又不平均時，它會晚、會停在不夠的 Pod 數。而它只看 CPU：卡在連線池的服務 CPU 很低，它看不到。

## 帶回你的系統

### 看到什麼 → 瓶頸是誰 → 調哪個旋鈕

| 看到的指標 | 瓶頸 | 旋鈕 | 這門課的證據 |
| --- | --- | --- | --- |
| 每個 Pod 的 CPU 接近 limit（1 核）、RPS 不再漲、p95 隨 users 上升 | 每個 process 的 CPU | 加 replicas（或 HPA）；降每請求 CPU | C1：1 → 4 Pod 是理想線性的 94% |
| 單一 Pod 的 CPU 用不到 limit、節流 ≈ 0，加大 limit 沒有用 | 單一 Python process 的上限 | 不要加 limit，加 process | B2：limit 1 → 2 核，RPS 519 → 516 |
| CPU 低、p95 高、RPS 卡在 pool ÷ 佔用時間 | 連線池（每個 Pod 的 pool） | 加大 pool（先算預算）、縮短交易 | A5；C2 S 組直連 712 RPS ≈ 80 條 ÷ 0.1 s |
| Ready 的 Pod 少於 replicas、log 有 `too many clients` | 連線預算 | 降 pool、加 PgBouncer、提高 `max_connections` | C1 overflow：3 / 4 Ready、0 失敗 |
| rollout 卡住、`ProgressDeadlineExceeded` | 換版時的連線預算（replicas + maxSurge） | 降 pool、maxSurge 0 + maxUnavailable 1 | B4 deadlock |
| PgBouncer 裡 `cl_waiting` 很多、`maxwait` 上升、PG 連線 = DEFAULT_POOL_SIZE | server 連線數 | 加大 `DEFAULT_POOL_SIZE`（≤ max_connections）、縮短交易 | C2：server 20 → 80，187 → 728 RPS |
| HPA 擴出新 Pod，新 Pod CPU 很低、舊 Pod 很忙；HPA 看到的平均低於目標 | 連線層級的負載平衡：keep-alive 連線留在舊 Pod | 提高 `minReplicas`、讓 HPA 早點擴（降低目標）；限制連線壽命或用逐請求分流的 L7 負載平衡（後兩者本課程未實測） | C3：2,000 users 時 86% 與 41%，HPA 看到的平均 51–58%，停在 2 個 Pod |
| CPU 低、p95 高、HTTP 500（`QueuePool … timeout`），HPA 不動 | 連線池，不是 CPU | 先修 pool 與交易長度；擴展指標改用延遲或排隊長度（本課程未實測） | C3 pool 5：CPU 20–25%、p95 15–30 s、HPA 整輪 1 個 Pod |
| 加 Pod、加 limit，RPS 都不變；或 Locust 回報 `OSError(99)` | 攻擊端（Locust 的 CPU、連線數、DNS、本機 port） | 在 Pod 裡數連線、看 Locust CPU 與 TIME_WAIT；打 ClusterIP、放寬攻擊機的本機 port 範圍 | C3 第一次跑：1 與 4 個 Pod 都是 479–492 RPS；第二次：本機 port 用完 |
| PostgreSQL 的 CPU 接近它的上限 | 資料庫本身 | 查詢優化、加 read replica、加大 DB | 本課程沒有到達（C1 4 Pod 時 33%） |

### 連線預算

直連：

```
(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留給 psql / 監控 / migration 的連線
```

本專案 workers 1、engine 2 個、max_overflow 0、`max_connections` 200：

| 情境 | 計算 | 結果 |
| --- | --- | --- |
| B4：2 Pod、maxSurge 1、pool 30 | (2 + 1) × 1 × 2 × (30 + 0) = 180 | ≤ 200，換版正常 |
| B4：2 Pod、maxSurge 1、pool 50 | (2 + 1) × 1 × 2 × (50 + 0) = 300 | > 200，rollout 卡死 |
| C1：4 Pod、maxSurge 1、pool 20 | (4 + 1) × 1 × 2 × (20 + 0) = 200 | = 200，剛好，沒有留保留連線 |
| C1：4 Pod、pool 30（沒有在換版） | 4 × 1 × 2 × (30 + 0) = 240 | > 200，只起得來 3 個 Pod |

經過 PgBouncer，預算拆成兩段：

```
app → PgBouncer：(maxReplicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ MAX_CLIENT_CONN
PgBouncer → PG： DEFAULT_POOL_SIZE ≤ max_connections − 保留
                 而且 DEFAULT_POOL_SIZE ≥ 尖峰 RPS × 每個交易佔住連線的時間
```

| 情境 | 計算 | 結果 |
| --- | --- | --- |
| C3：maxReplicas 4、maxSurge 1、pool 50 | app → PgBouncer：(4 + 1) × 1 × 2 × (50 + 0) = 500 | ≤ `MAX_CLIENT_CONN` 1000 |
| C3：PgBouncer server 150 | PgBouncer → PG：150 | ≤ 200，留 50 |
| C3 固定 4 Pod、2,000 users | 963 RPS，server 連線平均 71、最多 94 條 | 150 夠用，沒有 client 排隊 |
| C3 固定 4 Pod、3,000 users | 1,439 RPS，server 連線平均 113、最多 130 條；爬升途中最多 140 條 | 150 夠用，沒有 client 排隊；最緊時離上限只剩 10 條 |

## 自我檢核

1. 你的 API 有 6 個 Pod、每個 2 個 engine、pool 15，PostgreSQL `max_connections` 是 200。平常沒事，某次部署（maxSurge 25%）後有一個 Pod 一直 `CrashLoopBackOff`，但錯誤率是 0。發生了什麼？

   <details><summary>答案</summary>

   maxSurge 25% × 6 = 1.5，無條件進位成 2。換版當下最多 6 + 2 = 8 個 Pod，8 × 2 × 15 = 240 > 200。最後一個新 Pod 預熱連線池時拿不到連線，`too many clients already`。錯誤率是 0 是因為 Service 只送流量給 Ready 的 Pod（C1 overflow、B4 deadlock 都是 0 失敗）。要看 Ready 數、rollout 狀態和 Pod 的 log 才會發現。

   </details>

2. 同事說：「我們把 `--workers 1` 改成 `--workers 4`，limit 從 1 核改成 4 核，比開 4 個 Pod 省事。」吞吐量會差嗎？你會提醒他什麼？

   <details><summary>答案</summary>

   吞吐量不會差（C1：4 個 process 時 1,952 vs 1,913 RPS，差距在重跑的變異內）。要提醒的是：（1）連線池變成 4 份，而且換版時一次多出一整個 4-worker Pod 的連線；（2）記憶體共用一個上限，C1 量到多 59–61 MiB；（3）K8s 的 probe、Service 分流、重啟都以 Pod 為單位，被卡住時 1 Pod × 2 workers 58% 的時間沒有 Ready Pod，2 個 Pod 只有 16%。

   </details>

3. 你的服務每個請求會在交易裡呼叫一個平均 200 ms 的外部查詢，尖峰 500 RPS。加了 PgBouncer（`DEFAULT_POOL_SIZE` 50）之後 p95 反而暴增。為什麼？要設多少？

   <details><summary>答案</summary>

   需要的 server 連線 = 500 × 0.2 = 100 條，只有 50 條，一半的交易在 PgBouncer 裡排隊（C2 S 組 PgBouncer(20) 就是這個樣子：187 RPS、p95 2.3–2.4 秒）。`DEFAULT_POOL_SIZE` 至少要 100，而且 PostgreSQL 的 `max_connections` 要容納得下；更好的做法是把外部呼叫移到交易外，縮短佔用時間。

   </details>

4. 1 → 4 個 Pod 時 RPS 是 3.77 倍。如果要預測 8 個 Pod，你需要先確認哪些事？

   <details><summary>答案</summary>

   C1 只量到 4 個 Pod，5 個以上是未實測。要先確認：連線預算（pool 20 時 8 個 Pod 需要 (8 + 1) × 1 × 2 × (20 + 0) = 360 > 200，必須先降 pool 或加 PgBouncer）；PostgreSQL CPU（4 個 Pod 時 33%，翻倍後是否仍有餘裕要實測）；攻擊機（4 個 Pod 時 Locust 用了 22–23%）；節點的 CPU（4 個 Pod 加上 DB、Locust 已用掉近 4 核，10 vCPU 的節點放 8 核的 app 會開始互搶）。

   </details>

5. 你的服務在早上 9 點流量暴增，HPA（CPU 目標 60%、requests 1 核）擴出了兩個新 Pod，`kubectl get hpa` 的 TARGETS 是 `38%/60%`，但使用者還是抱怨慢。`kubectl top pods` 看到舊 Pod `950m`、新的兩個各 `100m`。怎麼解釋？你會先試什麼？

   <details><summary>答案</summary>

   Service 的負載平衡以連線為單位：使用者的 keep-alive 連線在擴展前就建好了，全都留在舊 Pod；新 Pod 只分得到之後才建立的連線（C3：兩次觀察，第 2 個 Pod Ready 後分別過了 26 秒與 16 秒 CPU 才超過 10%，都是等到新的 users 連進來；2,000 users 時 86% 對 41%）。HPA 看的是平均，(95 + 10 + 10) ÷ 3 = 38.3%，它覺得夠了。可以先試：提高 `minReplicas`，讓尖峰前就有足夠的 Pod；降低目標使用率，讓它早點擴。限制連線壽命、改用逐請求分流的 L7 負載平衡也是方向，但這門課沒有實測。

   </details>

想反過來練：互動實驗場的[診斷 6–9](https://tylerastro.github.io/sync-async-k8s-path/play/#dx6)只給儀表板上的實測數字，不說是哪個實驗。你要從叢集裡的四種瓶頸裡找出是誰，再自己動旋鈕把它修到達標。

## 下一章

[第 5 章](05-next.md)是路線圖：這門課的觀測都靠 docker stats、`kubectl get` 與 Locust 的 CSV，連線池內部的借出數、event loop lag、PgBouncer 的排隊都需要正式的 metrics；搬到雲端後，節點、網路、資料庫都換成別人的，哪些結論要重新驗證。
