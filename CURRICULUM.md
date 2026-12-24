# 課程地圖

> 一台 FastAPI 從能用到能擴展：**sync vs async 差在哪 → async 也撐不住是撐不住什麼 → K8s 怎麼接手、接手後新的瓶頸在哪**

課程本文在 [`course/`](course/)，這一頁是地圖：每章要回答什麼、讀完帶走什麼、lab 之間誰先誰後。數字與論證都在章節與 lab 的 README 裡，這裡不重複。

## 主線

| 章 | 主題 | 環境 | lab | 影片 |
| --- | --- | --- | --- | --- |
| [0](course/00-measure.md) | 先學會量：量到的是靶機還是 Locust？ | Docker Compose | A1、A2 | [`videos/ch00/`](videos/ch00/) |
| [1](course/01-sync-vs-async.md) | sync vs async 到底差在哪 | Docker Compose | A3、A4、A6 | [`videos/ch01/`](videos/ch01/) |
| [2](course/02-async-limits.md) | async 撐不住的時候，是撐不住什麼 | Docker Compose | A5、A7、A8 | [`videos/ch02/`](videos/ch02/) |
| [3](course/03-kubernetes.md) | 搬上 K8s：同一台靶機、新的規則 | OrbStack Kubernetes | B1–B4 | [`videos/ch03/`](videos/ch03/) |
| [4](course/04-scale-out.md) | 水平擴展：加 Pod 之後瓶頸去了哪 | OrbStack Kubernetes | C1–C3 | [`videos/ch04/`](videos/ch04/) |
| [5](course/05-next.md) | 接下來：觀測、雲端 | — | 未實作 | 無 |

想先動手的話，[互動實驗場](https://tylerastro.github.io/sync-async-k8s-path/play/)（[`play/`](play/)）把第 0–4 章的重點實驗做成可以拖拉、調流量的模擬，每一題都對照實測。第 2、4 章最後各有一組診斷題（[診斷 1–5](https://tylerastro.github.io/sync-async-k8s-path/play/#dx1)、[診斷 6–9](https://tylerastro.github.io/sync-async-k8s-path/play/#dx6)）：只給儀表板的數字，要你找出瓶頸並自己修好。

參考資料（環境變數、端點、兩個 engine、專案結構、常見坑）在 [`course/reference.md`](course/reference.md)。

三個銜接點是整條主線的骨架：

- **第 1 → 2 章**：async 的優勢有條件（等待夠多、連線池夠大）。條件消失之後，剩下「一條 event loop 只能用一顆核心」。
- **第 2 → 3 章**：單一 process 的上限是一顆核心，所以要更多 process。第 2 章結尾提出「那開 `uvicorn --workers 4` 不就好了？」，第 4 章的 C1 用數據回答。
- **第 3 → 4 章**：搬上 K8s 不改變瓶頸，加大單一 Pod 的 CPU limit 也沒用（B2），要擴展只能加 Pod；加 Pod 之後，新的牆是資料庫連線、換版時多出的 Pod、以連線為單位的負載平衡與 HPA 的判斷方式。

## 每章的問題與產出

「產出」是讀完能帶回自己系統的東西，對應每章的「帶回你的系統」一節。

### 第 0 章　先學會量

- **問題**：報表上的 users、RPS、p95 各代表什麼？量到的是靶機的極限，還是 Locust 的？
- **產出**：一份壓測報告的最低要求（攻擊端每個 process 的 CPU、靶機的資源與上限、壓測模型、p50／p95／錯誤的時間序列）；用 Little's Law 把線上流量換成壓測參數、估算 thread 與連線數。

### 第 1 章　sync vs async 到底差在哪

- **問題**：`def` 和 `async def` 的請求各走哪條路？async 贏在哪、什麼時候不贏、什麼時候把整個服務拖垮？
- **產出**：「值不值得改成 async」的判斷方法（平均同時在等 I/O 的請求數 = RPS × 等待秒數）；調 threadpool 的做法；在程式碼裡找出 blocking 呼叫的三種方法，以及 `/healthz` 旁觀者的症狀對照表。

### 第 2 章　async 撐不住的時候，是撐不住什麼

- **問題**：連線池、event loop 的 CPU、記憶體與排隊，各自的症狀是什麼、看哪個指標、單機能做什麼、做到哪裡就沒得做？
- **產出**：三種撐不住的對照表與三條公式（需要的連線數、單一 process 的吞吐上限、closed-loop 壓測的需求）；「服務變慢」時的分辨順序。

### 第 3 章　搬上 Kubernetes

- **問題**：同一顆 image 搬上 K8s 效能差多少？CPU limit 給多少？probe 救得了被卡住的 event loop 嗎？換版會掉多少請求？
- **產出**：CPU limit、probe、換版策略、pool 大小與部署成功與否的決策表；含 maxSurge 的連線預算公式；一份到 B4 為止的 YAML（`labs/b4_rollout/manifests/`）。

### 第 4 章　水平擴展

- **問題**：加 Pod 會線性成長嗎？`--workers 4` 和 4 個 Pod 差在哪？連線預算爆了怎麼辦？HPA 跟得上流量嗎？
- **產出**：「看到什麼指標 → 瓶頸是誰 → 調哪個旋鈕」的對照表；直連與經過 PgBouncer 兩種連線預算；課程走完的最終部署 [`k8s/`](k8s/)。

### 第 5 章　接下來

- **問題**：前面哪些結論還只是推論？要什麼量測才能證實？本機的結論搬到雲端還成立嗎？
- **產出**：一份觀測檢查表（連線池借出與等待數、event loop lag 或 threadpool 使用量、容器的 exit code 與 `OOMKilled`、錯誤 log 的保留）。

## 學習順序

照章節順序讀：先讀章節，再到對應的 lab README 看實驗設計、原始數據與限制。lab 的編號是建立的順序，和章節順序不完全一樣：**A6 在第 1 章、A5 在第 2 章**，所以 A 系列的建議順序是 A1 → A2 → A3 → A4 → A6 → A5 → A7 → A8。

```mermaid
flowchart LR
  subgraph ch0["第 0 章"]
    A1 --> A2
  end
  subgraph ch1["第 1 章"]
    A3 --> A4 --> A6
  end
  subgraph ch2["第 2 章"]
    A5 --> A7 --> A8
  end
  subgraph ch3["第 3 章"]
    B1 --> B2 --> B3 --> B4
  end
  subgraph ch4["第 4 章"]
    C1 --> C2 --> C3
  end
  A2 --> A3
  A6 --> A5
  A8 --> B1
  A3 -. 同樣的流量 .-> B3
  B4 --> C1
  A8 -. 同樣的流量 .-> C3
```

## lab 的前置關係

| lab | 先完成 | 為什麼 |
| --- | --- | --- |
| [A1](labs/a1_locust_basics/) Locust 入門 | — | 學會讀 Locust 報表、users 與 RPS 的關係、Little's Law |
| [A2](labs/a2_attacker_bottleneck/) 攻擊機瓶頸 | A1 | 任何 RPS 都要先確認攻擊端沒有用滿；之後的 lab 大多用單一 process 的 `FastHttpUser` |
| [A3](labs/a3_event_loop/) event loop 卡死 | A2 | 用 `constant(0)` 讓 users 等於併發（第 0 章）；認識 event loop 與 `/healthz` 旁觀者 |
| [A4](labs/a4_sync_vs_async_db/) sync vs async 打真 DB | A1、A3 | 用 Little's Law 從 RPS 反推 thread 被佔用的時間；知道 `def` 與 `async def` 各走哪條路 |
| [A6](labs/a6_threadpool/) threadpool 大小 | A4 | 條件和 A4 的 200 併發那輪相同，threadpool 40 那兩輪也是 A4 的重現 |
| [A5](labs/a5_pool_starvation/) pool starvation | A4、A6 | 把連線池當成唯一變因；pool 50 以上時 sync 停在 threadpool 的那面牆（A6）、async 停在 CPU |
| [A7](labs/a7_orm_cost/) ORM 的成本 | A5 | A5 的 pool 100 那輪 event loop 已經滿了；A7 量每個請求的 CPU 花在哪 |
| [A8](labs/a8_step_load/) 階梯加壓 | A1、A4–A7 | 用 `between(1, 3)` 的擬真流量（A1），一次碰到 threadpool、連線池、CPU、記憶體上限 |
| [B1](labs/b1_first_deploy/) 第一次部署 | 第 2 章 | 帶著「一個 process 一顆核心」的結論，確認搬上 K8s 沒有換掉瓶頸；第一份 manifest |
| [B2](labs/b2_resources/) resources | B1 | 在 B1 的 manifest 上加 ConfigMap、Secret、requests／limits |
| [B3](labs/b3_probes/) probes | B2、A3 | 用 A3 實驗 A 的流量打有 probe 的 Pod |
| [B4](labs/b4_rollout/) rollout | B3、A5 | 換版要靠 readinessProbe；連線預算來自 A5 的「兩個 engine 各開 pool 條」與 `max_connections` |
| [C1](labs/c1_replicas/) replicas | B2、B3、B4 | 每個 Pod 1 核（B2）；卡住的對照用 B3 的流量；連線預算要算 maxSurge（B4） |
| [C2](labs/c2_pgbouncer/) PgBouncer | C1 | C1 的連線預算讓 pool 20 時最多只能有 4 個 Pod |
| [C3](labs/c3_hpa/) HPA | C2、A8、B3 | 經過 PgBouncer（C2）；使用者行為和 A8 的 async 那輪相同（階梯改成到 3,000 users、每階 90 秒）；`/readyz` 逾時的影響（B3） |

### manifests 是一路累積的

B、C 系列每個 lab 的 `manifests/` 是「到這一步為止的完整 YAML」，順序是 B1 → B2 → B3 → B4 → C1 → C2 → C3，最終狀態就是 [`k8s/`](k8s/)。`diff -r` 前後兩個 lab，就看得到這一步加了什麼：

```bash
diff -r labs/b3_probes/manifests labs/b4_rollout/manifests
```

## 階段 D、E：尚未實作

觀測（D1 Prometheus ＋ Grafana、D2 連線池／threadpool／event loop lag 指標、D3 自訂指標 HPA、D4 OpenTelemetry）與上雲端（E1 GKE、E2 Cloud SQL、E3 Cluster Autoscaler、E4 成本）都**還沒有實作、沒有數據**。每一項要回答前面哪一章留下的問題，寫在[第 5 章](course/05-next.md)。

## 怎麼跑一個 lab

lab 的資料夾結構、規則與跑法在 [`labs/README.md`](labs/README.md)；環境需求與快速開始在 [README](README.md#快速開始)。
