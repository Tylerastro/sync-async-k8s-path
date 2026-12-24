# 第 3 章　搬上 Kubernetes：同一台靶機、新的規則

[影片](../videos/ch03/ch03.mp4)・[講稿](../videos/ch03/script.md)

> 對應 lab：[B1 第一次部署](../labs/b1_first_deploy/)、[B2 resources](../labs/b2_resources/)、[B3 probes](../labs/b3_probes/)、[B4 rollout](../labs/b4_rollout/)
> 數據：2026-12-17，OrbStack 內建的 Kubernetes v1.36.5（單節點，VM 10 vCPU / 8 GB），Locust 留在 compose 的 locust 容器（cpuset 4-7），打 Service 的叢集 DNS `app.loadtest.svc.cluster.local`
> 互動實驗場（瀏覽器裡的模擬，不用架環境）：[B2](https://tylerastro.github.io/sync-async-k8s-path/play/#b2)、[B3](https://tylerastro.github.io/sync-async-k8s-path/play/#b3)、[B4](https://tylerastro.github.io/sync-async-k8s-path/play/#b4)

## 這一章要回答的問題

第 2 章收在「一個 process 的上限是一顆核心，要更多 process」。在加 process 之前，先把同一台靶機原封不動搬上 Kubernetes（K8s），弄清楚它帶來的四條新規則：

1. **搬家本身**：多了一層 Service 轉發、CPU 從「綁核心」變成「配額」，效能差多少？
2. **資源**：`resources.limits.cpu` 給多少才對？給多了有沒有用？
3. **健康檢查**：A3 那種把 event loop 卡死的程式碼，K8s 的 probe 救得了嗎？
4. **換版**：流量持續進來時部署新版本，會掉多少請求？

## 先押注

1. 同一顆 image、同一組旋鈕，從 compose 搬上 K8s。RPS 會？
   （a）掉一半以上　（b）差不多（10% 以內）　（c）明顯變快
2. 單一 uvicorn worker 的 Pod，CPU limit 從 1 核加到 2 核。sync（40 條 thread）的 RPS 會？
   （a）接近翻倍　（b）多 20–50%　（c）幾乎不變
3. A3 的 `time.sleep` 卡住 event loop 時，加上 livenessProbe 讓 K8s 自動重啟，失敗率會？
   （a）大幅下降　（b）差不多　（c）變高
4. 換版時用 Recreate（先全部停掉再重建），舊 Pod 全部停掉之後 6 秒，新 Pod 就 Ready。使用者感受到的停機有多久？
   （a）6 秒左右　（b）十幾秒　（c）一分鐘以上

## 開始之前

B 系列都跑在 OrbStack 內建的 Kubernetes 上。第一次用要先打開它，並把靶機 image 建在本機：

```bash
# OrbStack → Settings → Kubernetes → 勾選啟用；或用命令列：
orb config set k8s.enable true
kubectl config get-contexts                 # 要看到 orbstack
kubectl --context orbstack get nodes        # STATUS 是 Ready
docker compose build app                    # 建出 loadtest-app:stage2；manifest 用 imagePullPolicy: Never 直接取本機 image
```

沒有先 build，Pod 會停在 `ErrImageNeverPull`。這一章所有 `kubectl` 指令都帶 `--context orbstack`，避免打到別的叢集。

## 先把名詞對上

| K8s | 一句話 | 對應 compose |
| --- | --- | --- |
| Namespace | 叢集裡的一個隔離空間，這門課的東西都放在 `loadtest` | compose 的 project |
| Pod | 一起排程的一組容器，K8s 調度的最小單位；這門課一個 Pod 就是一個靶機容器 | 一個容器 |
| Deployment | 宣告「要幾個一樣的 Pod、用哪個 template」，負責補齊與換版 | `services.app` 加上 `deploy.replicas` |
| Service | 固定的名稱與虛擬 IP，把流量分給 label 相符、而且 Ready 的 Pod | 服務名稱的 DNS |
| ConfigMap / Secret | Pod 外部的設定與機密，以 env 或檔案的形式給容器 | `environment:`、`.env` |
| readinessProbe / livenessProbe | kubelet 定期打的健康檢查；前者決定收不收流量，後者決定要不要重啟 | `healthcheck:`（compose 只標記狀態，不會自動拿掉流量或重啟） |
| ReplicaSet | Deployment 底下真正維持「N 個某一版 Pod」的物件；換版時新舊版各有一個 ReplicaSet | 無 |
| rollout | Pod template 改變時，Deployment 把舊 Pod 換成新 Pod 的過程 | `docker compose up` 重建容器 |
| kubelet | 每個節點上負責啟動容器、執行 probe、重啟容器的程式 | Docker daemon |
| EndpointSlice | Service 目前的後端 Pod 名單（只列 Ready 的 Pod） | 無 |
| kube-proxy | 每個節點上照 EndpointSlice 改寫網路規則、把 Service 的虛擬 IP 換成某個 Pod IP 的元件 | Docker 的內建 DNS 與網路 |
| CrashLoopBackOff | 容器反覆啟動失敗時的狀態，kubelet 每次重試前等得越來越久 | `restart:` 一直重啟 |

完整 YAML 在每個 lab 的 `manifests/`，一個 lab 比前一個多一點；`diff -r` 前後兩個 lab 就看得到這一步加了什麼。最終狀態在 [`k8s/`](../k8s/)。

## 搬家的成本（B1）

compose 和 K8s 各跑 async、sync 兩次，順序 ABBA（compose → K8s → K8s → compose），讓 VM 狀態的漂移平均分到兩邊。條件：200 users、`/{async,sync}/posts?delay_ms=50`、pool 50、threadpool 40、1 個 worker、每輪 30 秒。

![compose 與 K8s 的 RPS 與延遲：兩次平均 K8s 低 6%，但同一個平台跑兩次的差距一樣大](../labs/b1_first_deploy/figures/compose_vs_k8s.png)

兩次平均，async 534 → 502 RPS、sync 389 → 365 RPS，K8s 都低 6%。但同一個平台重複一次的差距一樣大：compose async 兩次是 552 和 515，K8s async 兩次是 479 和 524，第 2 次那組 K8s async 反而比 compose 高（524 vs 515）。這組數據分不出「搬上 K8s 的成本」和「重跑一次的雜訊」，結論只能是：**差異不超過量測的變異**。兩邊的靶機 CPU 都在 81–103% 之間，瓶頸仍是同一個 process 的那一顆核心。

押注 1 的答案是（b）：兩次平均差 6%，在重跑一次的變異之內。

搬家時真正踩到的是兩個時間差，它們不影響穩態的 RPS，但會造成錯誤：

- compose 的 `depends_on: service_healthy` 在 K8s 沒有對應。app 比 DB 先起來，連線池預熱失敗，容器重啟。
- Pod 變成 Ready，不代表 Service 已經能把流量送過去。EndpointSlice 與 kube-proxy 的規則晚一點才更新。B1 第一版只等 Pod Ready，K8s 第 1 次的兩輪各在第 1 秒出現 7 個 `Connection refused`。

## 資源：limit 給多少（B2）

K8s 的 `resources` 有兩個數字。`requests` 是排程時替 Pod 保留的量；`limits` 是硬上限。CPU limit 用 CFS 配額實作：每 100 ms 一個週期，最多用 `limit × 100 ms` 的 CPU 時間，用完就被暫停到下一個週期，這叫節流（throttling）。被節流的週期比例可以從容器的 `/sys/fs/cgroup/cpu.stat` 算出來。

limit 0.5 / 1 / 2 核 × async / sync，每個設定跑兩次（200 users、delay 50 ms、pool 50）：

![CPU limit 掃描：0.5 → 1 核 RPS 幾乎翻倍，1 → 2 核不再增加；limit 0.5 時九成以上的週期被節流](../labs/b2_resources/figures/cpu_limit_sweep.png)

| limit | async RPS（兩次平均） | sync RPS（兩次平均） | 被節流的週期 async / sync | 實際用掉的 CPU async / sync |
| --- | --- | --- | --- | --- |
| 0.5 核 | 307 | 198 | 95–96% / 91–97% | 0.46–0.47 / 0.47 核 |
| 1 核 | 519 | 395 | 0% / 24–28% | 0.77 / 0.83–0.84 核 |
| 2 核 | 516 | 381 | 0% / 0% | 0.78–0.79 / 0.84–0.85 核 |

- 0.5 → 1 核有用：limit 0.5 時 process 九成以上的週期把配額用光、被迫停下，CPU 就是瓶頸。
- 1 → 2 核沒用：async 在 1 核時已經不被節流，實際只用 0.77 核。sync 雖然有 40 條 thread，但 GIL 讓同一時間只有一條在跑 Python 程式碼，limit 2 時也只用到 0.84–0.85 核。
- sync 在 limit 1 時有 24–28% 的週期被節流，但整輪累計只被停了 0.3–0.4 秒：多條 thread 偶爾同時在跑不持有 GIL 的 C 程式碼，瞬間超過 1 核。RPS 看不出影響。
- 這是第 2 章「一個 process 的上限是一顆核心」在 K8s 上的直接證據：**把單一 Pod 的 limit 加大，買不到吞吐量。** 從 B2 起，靶機的 limit 定為 1 核。

押注 2 的答案是（c）：sync 兩次平均 395 → 381 RPS，沒有變多。

## 健康檢查：probe 能救什麼（B3）

兩種 probe 的分工：readinessProbe 失敗，Pod 被拿出 Service 的後端名單，不再分到新連線，容器照跑；livenessProbe 失敗，kubelet 重啟容器。這門課讓 readiness 打 `/readyz`（會查一次 DB），liveness 打 `/healthz`（不碰 DB）。如果 liveness 也查 DB，DB 一慢，所有 Pod 會一起被重啟。

B3 用 A3 實驗 A 的流量：20 個 users 打 `async def` 裡呼叫 `time.sleep(1)` 的端點，加一個每 0.5 秒打 `/healthz` 的探針，跑 150 秒。

![probe 時間軸：有 liveness 時 Pod 每隔 26–38 秒被重啟一次；沒有 liveness 時第 14 秒起一直 NotReady](../labs/b3_probes/figures/probe_timeline.png)

| | 失敗率 | 主端點成功 | 容器重啟 | 沒有 Ready Pod 的時間 |
| --- | --- | --- | --- | --- |
| readiness + liveness | 52.6% | 131 個 | 4 次 | 44% |
| 只有 readiness | 53.0% | 147 個 | 0 次 | 91% |

**probe 救不了這個服務。** event loop 被卡住時每秒最多完成 1 個請求，150 秒的上限是 150 個。沒有 liveness 的那輪完成 147 個，已經貼著上限；有 liveness 的那輪因為重啟反而少了，只有 131 個。liveness 把卡住的 process 殺掉，新的 process 1–5 秒後 Ready，接著又被同樣的流量卡住；每次重啟，排隊中的請求被切斷。

兩個值得記住的細節：

- 沒有 liveness 那輪，Pod 第 14 秒起再也沒有 Ready，Service 沒有任何後端，新連線大多 `Connection refused`（探針另有 15 次連線逾時）。但第 15 秒之後還是完成了 131 個請求：NotReady 只擋新連線，早就建立好的 keep-alive 連線仍連在 Pod 上。
- 被 liveness 重啟的容器，`lastState` 是 `exitCode 0`、`reason: Completed`。只看 RESTARTS 或 lastState，看不出它是被 liveness 殺的；要看 events 裡的 `Container app failed liveness probe, will be restarted`。

押注 3 的答案是（b）：失敗率 52.6% vs 53.0%。

liveness 是給「真的死掉、自己不會好」的 process 用的保險。過載或被 blocking 呼叫卡住，要改程式碼。

## 換版：掉多少請求（B4）

2 個 Pod、100 users、`/async/posts?delay_ms=50`、每次請求後等 0.1 秒，跑 120 秒，第 30 秒 `kubectl set env` 改 Pod template 觸發 rollout。Locust `FastHttpUser` 的連線與讀取逾時是預設 60 秒。

![換版時間軸：RollingUpdate + preStop 持平；沒有 preStop 掉到 430 RPS 上下，直到第 96–102 秒卡住的請求逾時；Recreate 掉到 0 長達 61 秒](../labs/b4_rollout/figures/rollout_timeline.png)

| | 失敗請求 | 成功 RPS：換版前 → 第 50–95 秒 | 換版到全部新 Pod Ready |
| --- | --- | --- | --- |
| RollingUpdate（maxSurge 1、maxUnavailable 0）+ preStop sleep 5 | 0 | 549 → 545 | 24 秒 |
| RollingUpdate，沒有 preStop | 89 | 541 → 430 | 13 秒 |
| Recreate | 253 | 551 → 0 | 12 秒 |

- **RollingUpdate + preStop：0 失敗。** 先多起一個新 Pod，它 Ready 了才停一個舊的；舊 Pod 收到 SIGTERM 之前先睡 5 秒，等 kube-proxy 把它從 Service 拿掉。
- **沒有 preStop：失敗只有 89 個，損失卻持續一分鐘。** 「從 Service 拿掉」和「送 SIGTERM」是同時開始的。舊 Pod 被關掉的那幾秒有 69 個 `Connection refused`，另有 20 個請求在同一秒送出後卡住，60 秒後才以逾時失敗。100 個 users 裡 20 個卡了一分鐘，成功 RPS 掉了 21%。
- **Recreate：沒有 Pod 的時間 6 秒，使用者感受到的停機 61 秒。** 新 Pod 第 42 秒就 Ready，但 100 個請求在舊 Pod 消失時送出、沒有收到任何回應，到第 95 秒才一起逾時（推論是連到已經消失的 Pod IP；沒有抓封包證實）。停機多久，由 client 的逾時決定，不只是 Pod 換多快。

押注 4 的答案是（c）：61 秒。

### 連線預算：這個靶機的 rollout 會卡死

換版當下，Pod 數是 replicas + maxSurge。每個 Pod 裡的每個 worker、每個 engine 都有一個連線池，池子最多開到 `pool_size + max_overflow` 條：

```
(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線
(2 + 1)               × 1       × 2         × (30 + 0)                    = 180 ≤ 200      ← B4 的設定（這個實驗沒有留保留連線）
(2 + 1)               × 1       × 2         × (50 + 0)                    = 300 > 200      ← deadlock 那輪
```

這個靶機有兩個 engine（sync 與 async）、`max_overflow=0`。你的服務多半只有一個 engine，但 SQLAlchemy 預設是 `pool_size=5, max_overflow=10`，一個池子最多 15 條，只乘 `pool_size` 會低估。保留連線是留給監控、migration、手動連線的；PostgreSQL 另外還替 superuser 保留 `superuser_reserved_connections` 條（預設 3）。

注意：這個靶機啟動時會把兩個池子預熱到滿（`app/main.py` 的 lifespan），所以預算不夠時，新 Pod 在啟動那一刻就失敗。一般服務的池子是用到才建立連線，新 Pod 的 `/readyz` 只要 1 條連線，通常照樣 Ready、換版也會「成功」，等流量進來、池子長大時才在執行期出現 `too many clients` 的 5xx。兩種失敗的樣子不同，後者更難發現，但預算的算法一樣。

pool 50 時，平常 2 × 2 × 50 = 200 條剛好用滿。換版多出來的第 3 個 Pod 一條連線都拿不到，PostgreSQL 回 `FATAL: sorry, too many clients already`，容器重啟 3 次、`CrashLoopBackOff`。因為 `maxUnavailable: 0`，舊的兩個 Pod 沒有被停掉：0 失敗、508 RPS。第 92 秒（換版後 62 秒）Deployment 變成 `ProgressDeadlineExceeded`。

![pool 50 的 RollingUpdate：新 Pod 一直起不來、重啟 3 次；舊 Pod 持續服務，Deployment 第 92 秒標成 ProgressDeadlineExceeded](../labs/b4_rollout/figures/deadlock_timeline.png)

這是「部署失敗」，不是「服務中斷」。沒有人看 `kubectl rollout status` 或 Deployment 的狀態，就不會知道新版本根本沒上線。

## 為什麼會這樣

四個 lab 背後是三個機制：

- **CPU limit 是配額，不是核心數。** limit 2 核的意思是「每 100 ms 最多用 200 ms 的 CPU 時間」。一個 Python process 同一時間只有一條 thread 在跑 Python 程式碼，配額再多也用不到。配額太少時，process 會在每個週期的後段被暫停，延遲跟著變長（B2 limit 0.5 時 p95 740–1,200 ms）。
- **Service 是由一連串非同步更新組成的。** Pod 狀態改變 → EndpointSlice 更新 → 每個節點的 kube-proxy 改寫規則，每一步都有延遲。Pod 剛 Ready 時流量還進不來（B1 的 7 個 refused），Pod 被刪掉時流量還在送進去（B4 沒有 preStop）。已經建立的連線則不受 Service 名單影響（B3 NotReady 後仍有請求成功）。
- **K8s 的機制只看得到它被告知的訊號。** readiness / liveness 只知道 probe 有沒有在時限內回應；Deployment 只知道新 Pod 有沒有 Ready。它們看不到「程式卡住是因為流量」、也看不到「新 Pod 起不來是因為連線預算」。

## 帶回你的系統

| 要決定的事 | 看什麼 | 做什麼 |
| --- | --- | --- |
| CPU limit 給多少 | 容器的 `cpu.stat`：`nr_throttled ÷ nr_periods`；正式叢集用 Prometheus 的 `container_cpu_cfs_throttled_periods_total ÷ container_cpu_cfs_periods_total`；實際用量 vs limit | 單一 Python process 給到 1 核；節流比例高、用量貼著 limit 才加。要更多吞吐就加 process（第 4 章） |
| probe 怎麼寫 | readiness 查依賴（能不能服務）；liveness 只查 process 本身 | liveness 不要查 DB；`timeoutSeconds`、`failureThreshold` 放寬到不會在過載時誤殺。readiness 查 DB 也有代價：DB 一抖，所有 Pod 會同時 NotReady，Service 一個後端都沒有，要決定這是不是你要的行為 |
| 容器為什麼重啟 | `kubectl describe pod` 的 `Last State`（`lastState.terminated.reason`、`exitCode`）；events | `OOMKilled`、exit code 137：超過記憶體 limit 被殺，這正好補上第 2 章 A8 在 compose 沒記到的那一塊。exit code 0、events 有 `failed liveness probe`：被 liveness 重啟（B3） |
| 換版設定 | 換版期間的失敗數、成功 RPS 有沒有掉、client 有沒有逾時 | RollingUpdate + `maxUnavailable: 0` + preStop sleep。`terminationGracePeriodSeconds` 從 Pod 開始刪除就倒數、包含 preStop 的時間，要大於 preStop 秒數加上最長請求的時間。client 逾時拆開設：連線逾時幾秒就夠，讀取逾時依端點設，都比 60 秒短 |
| pool 給多少 | 連線預算公式 | `(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線`，用換版當下的 Pod 數算 |
| 部署有沒有成功 | `kubectl rollout status`、Deployment 的 `Progressing` 條件 | 設 `progressDeadlineSeconds`，在 CI 或監控裡檢查它 |

image 裡沒有 `sleep` 指令時（例如 distroless），preStop 可以改用 K8s 原生的 `lifecycle.preStop.sleep.seconds`：1.30 起預設可用，1.34 正式 GA。

## 自我檢核

1. 你把 API 的 CPU limit 從 1 核調到 4 核，RPS 沒變。`cpu.stat` 顯示 `nr_throttled` 幾乎是 0。代表什麼？下一步呢？

   <details><summary>答案</summary>

   `nr_throttled` 幾乎是 0，只說明 limit 不是瓶頸。單執行緒的 process 就算用滿一顆核心，也幾乎不會超過每 100 ms 給的 100 ms 配額，所以推不出「沒用到」。接著看實際用量：如果貼著 1 核，是單一 process 的上限（event loop／GIL；B2 limit 1 時 async 0 節流、`docker stats` 84–85%）；如果遠低於 1 核，瓶頸在別處（threadpool、連線池、DB）。兩種情況加 limit 都沒用：前者要更多 process（第 4 章），後者回第 2 章找。

   </details>

2. 某個服務的 Pod 每隔半分鐘就重啟一次，`kubectl describe pod` 的 `Last State` 是 `Terminated`、`Exit Code: 0`、`Reason: Completed`。程式沒有崩潰，為什麼會重啟？怎麼確認？

   <details><summary>答案</summary>

   exit code 0 代表 process 是收到 SIGTERM 後正常結束的，最可能是 livenessProbe 失敗被 kubelet 重啟（B3 就是這個樣子）。看 events：`kubectl get events --field-selector involvedObject.name=<pod>`，找 `Liveness probe failed` 和 `Container ... failed liveness probe, will be restarted`。接著要查 `/healthz` 為什麼在時限內回不來，通常是 event loop 被卡住或過載。

   </details>

3. 換版時 Locust 只記到 89 個失敗（不到 0.2%），但老闆說換版後那一分鐘「很卡」。可能嗎？

   <details><summary>答案</summary>

   可能。B4 沒有 preStop 的那輪，失敗只有 89 個，但其中 20 個請求在舊 Pod 被關掉時卡住，等了 60 秒才逾時。這一分鐘裡 100 個 users 有 20 個完全沒有回應，成功 RPS 掉了 21%。只看失敗率會漏掉這種「卡住」，要同時看成功 RPS 的時間序列和延遲。

   </details>

4. 你有 3 個 replicas、`maxSurge: 1`，每個 Pod 1 個 worker、2 個 engine、pool 30、`max_overflow=0`，啟動時和這個靶機一樣把池子預熱到滿；PostgreSQL `max_connections` 是 200。平常運作正常，為什麼換版時新 Pod 會起不來？

   <details><summary>答案</summary>

   這裡 `max_overflow=0`、每個 Pod 1 個 worker。平常 3 × 2 × 30 = 180 ≤ 200；換版當下有 3 + 1 = 4 個 Pod，4 × 2 × 30 = 240 > 200。第 4 個 Pod 預熱連線池時拿不到連線，`too many clients already`。要把 pool 降到 25 以下（4 × 2 × 25 = 200），或把 maxSurge 設成 0、改用 `maxUnavailable: 1`（換版時少一個 Pod 的容量）。還要扣掉監控、migration 等其他連線。

   </details>

5. Pod 標成 NotReady 之後，為什麼還有請求能成功送到它？

   <details><summary>答案</summary>

   NotReady 只把 Pod 從 Service 的後端名單拿掉，影響的是之後新建立的連線。用戶端早就建立好的 keep-alive TCP 連線還連在那個 Pod 上，請求照樣送得過去（B3 沒有 liveness 那輪，Pod 第 14 秒起 NotReady，之後仍完成了 131 個請求）。想讓舊連線也離開，需要伺服器主動關閉連線，或者 Pod 被刪除。

   </details>

## 下一章

這一章確認了：搬上 K8s 不改變瓶頸，單一 Pod 加大 limit 也沒用。[第 4 章](04-scale-out.md)開始加 Pod：吞吐量能線性成長嗎？`uvicorn --workers 4` 和 4 個 Pod 差在哪？連線預算爆了怎麼辦？HPA 跟得上流量嗎？
