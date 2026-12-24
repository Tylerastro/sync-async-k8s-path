# Labs

一個 lab 一個資料夾，每個 lab 回答一個問題、產出至少一張圖，數字都能追溯到該 lab 的 `results/`。

課程本文在 [`course/`](../course/)：章節負責講故事與判斷，lab README 負責「這個實驗怎麼做、量到什麼」。建議先讀章節，再回來看對應的 lab。

還沒架環境的話，除了 B1 以外每個 lab 在[互動實驗場](https://tylerastro.github.io/sync-async-k8s-path/play/)都有一題模擬版（各 lab README 開頭有連結），先押注、跑模擬，再對照這裡的實測。

## 索引

### 階段 A：sync vs async（Docker Compose）

數據：2026-10-02 `uv run python -m labkit run all`，cpuset 隔離（db 0–1、靶機 2–3、攻擊機 4–7），靶機 1 個 uvicorn worker、256 MiB。

| lab | 問題 | 章 | 結果 |
| --- | --- | --- | --- |
| [A1 Locust 入門](a1_locust_basics/) | 100 users 為什麼打不出 100 RPS？ | [0](../course/00-measure.md) | users 10 / 50 / 100 → 4.9 / 24.6 / 48.2 RPS；Little's Law 預測 47.7 |
| [A2 攻擊機瓶頸](a2_attacker_bottleneck/) | 量到的是靶機，還是 Locust？ | [0](../course/00-measure.md) | `HttpUser` 4,829 RPS 時攻擊機 100%、靶機 23%；`FastHttpUser` 20,349 RPS（4.2×） |
| [A3 event loop 卡死](a3_event_loop/) | 一個 blocking 呼叫為什麼能凍結整個服務？ | [1](../course/01-sync-vs-async.md) | `async def` 裡 `time.sleep(1)`：0.99 RPS，`/healthz` 探針 5 次中 4 次逾時，CPU 2.6% |
| [A4 sync vs async 打真 DB](a4_sync_vs_async_db/) | 差多少？轉折點在哪？ | [1](../course/01-sync-vs-async.md) | sync 在 50 併發到頂（312 RPS），async 在 200（484）；400 併發時 async 是 sync 的 1.9 倍 |
| [A5 pool starvation](a5_pool_starvation/) | 連線池多大，async 才有優勢？ | [2](../course/02-async-limits.md) | pool ≤ 20 兩者相同（1.04×、0.98×）；pool 100 時 562 vs 389 RPS |
| [A6 threadpool 大小](a6_threadpool/) | threadpool 調大，sync 追得上 async 嗎？ | [1](../course/01-sync-vs-async.md) | threadpool 160 時 sync 478、async 479 RPS，兩者都撞上約一顆核心 |
| [A7 ORM 的成本](a7_orm_cost/) | ORM 吃掉 async 多少優勢？ | [2](../course/02-async-limits.md) | async 是 sync 的 2.29 倍（raw）→ 1.88 倍（Core）→ 1.30 倍（ORM）；ORM 讓每請求 CPU 變 3 倍 |
| [A8 階梯加壓](a8_step_load/) | 單一實例的崩潰點在哪？ | [2](../course/02-async-limits.md) | p95 破 1 秒：sync 1,000 users、async 1,800 users；sync 的容器在 5,000 users 時消失 |

### 階段 B：上 Kubernetes（OrbStack）

| lab | 問題 | 章 | 結果 |
| --- | --- | --- | --- |
| [B1 第一次部署](b1_first_deploy/) | 同一個靶機搬上 K8s，效能差多少？（compose 與 K8s 同一天、同條件交錯各跑兩次） | [3](../course/03-kubernetes.md) | 兩次平均 K8s 低 6%（async 534 → 502、sync 389 → 365 RPS），落在同平台重跑的變異之內 |
| [B2 resources](b2_resources/) | CPU limit 從 0.5 加到 2，RPS 會跟著加嗎？ | [3](../course/03-kubernetes.md) | 0.5 → 1 核：async 307 → 519 RPS；1 → 2 核：async 516、sync 395 → 381，加大單一 Pod 的 limit 買不到吞吐 |
| [B3 probes](b3_probes/) | A3 的 sync-sleep 打到有 livenessProbe 的 Pod 會怎樣？ | [3](../course/03-kubernetes.md) | 失敗率有 liveness 52.6%、沒有 53.0%；liveness 重啟 4 次，救不了被卡住的 event loop |
| [B4 rollout](b4_rollout/) | 部署新版本時會掉多少請求？ | [3](../course/03-kubernetes.md) | RollingUpdate + preStop 0 失敗；拿掉 preStop 89 個失敗、成功 RPS −21% 持續一分鐘；Recreate 停機 61 秒；pool 50 時 rollout 卡死 |

### 階段 C：水平擴展（OrbStack）

| lab | 問題 | 章 | 結果 |
| --- | --- | --- | --- |
| [C1 replicas](c1_replicas/) | 1 → 4 個 Pod，吞吐量線性成長嗎？「1 Pod × N workers」和「N Pods × 1 worker」差在哪？ | [4](../course/04-scale-out.md) | 1 → 4 個 Pod：517 → 1,952 RPS（理想線性的 94%）；1 Pod × 4 workers 1,913 RPS，吞吐量一樣，但卡住時整個 Pod 一起停 |
| [C2 PgBouncer](c2_pgbouncer/) | Pod 數 × pool 撞上 `max_connections` 之後怎麼辦？ | [4](../course/04-scale-out.md) | 交易很短時 PostgreSQL 連線 160 → 20 條、RPS 不變；每個交易佔住 100 ms 時，20 條只剩 187 RPS，開到 80 條回到 728 |
| [C3 HPA](c3_hpa/) | 打垮單一實例的階梯流量再打一次，HPA 跟得上嗎？CPU 是對的指標嗎？ | [4](../course/04-scale-out.md) | 3,000 users：固定 1 Pod 302 RPS、HPA 637 RPS、固定 4 Pod 1,439 RPS（p95 150 ms、0 失敗）；pool 太小時 CPU 低，HPA 不擴 |

觀測（D）與上雲端（E）尚未實作，路線圖在[第 5 章](../course/05-next.md)。

## 資料夾結構

```
<lab>/
├── README.md        # 問題、怎麼跑、實驗設計、數據與圖、結論、限制
├── locustfile.py    # 攻擊腳本；docstring 是手動跑的 runbook
├── experiment.py    # 要跑哪幾輪（labkit.spec.Experiment）
├── plot.py          # 出哪幾張圖
├── router.py        # （選配）這個 lab 專屬的端點，由 app/main.py 掛上
├── manifests/       # （B、C）到這一步為止的 Kubernetes YAML
├── results/         # 原始數據：每輪一個資料夾（Locust CSV、HTML 報表、資源採樣、run.json）
└── figures/         # 產出的 PNG
```

新增 lab 時照這個結構開資料夾；有新端點就寫 `router.py`，再到 `app/main.py` 加一行 `include_router`。

## 跑 A 系列的 lab

```bash
uv run python -m labkit run  a5_pool_starvation           # 依 experiment.py 序列跑完所有輪次
uv run python -m labkit plot a5_pool_starvation           # results/ → figures/*.png
uv run python -m labkit run  a5_pool_starvation --smoke   # 每輪縮成幾秒，輸出到 .labruns/smoke/
uv run python -m labkit run  all                          # 依序跑完 A1–A8 並出圖
```

**注意：`labkit run` 會先刪掉再重寫 `results/<run_id>/`。** 章節引用的就是這些原始數據，想保留舊結果，先把整個 `results/` 複製一份再跑。

labkit 每一輪會重置資料庫、把 `DB_POOL_SIZE` 等旋鈕帶進每一個 compose 指令、採樣所有容器的 CPU 與記憶體。手動跑時一定要 `export DB_POOL_SIZE=...`，原因見 [reference 的常見坑](../course/reference.md#常見坑)。輸出檔案的格式、環境變數、端點也都在 [reference](../course/reference.md)。

B、C 系列的跑法（含 `kubectl --context orbstack` 的步驟）寫在各 lab 的 README。

## 規則

1. **同時看攻擊方與防守方的資源。** 分不清瓶頸在哪一邊的數據沒有意義（[A2](a2_attacker_bottleneck/)）。
2. **一次只改一個變因。** users 數、pool、threadpool、sync／async，不要同時動。
3. **每輪重置狀態。** 從同一份種子資料開始，數字才能比較。
4. **數字只來自 `results/`。** 沒跑過就寫「未實測」；結果和預期不同時，照實寫結果。
5. **記錄格式**：

```text
Problem:    觀察到什麼異常／想驗證什麼
Hypothesis: 你認為的原因
Experiment: 改了什麼、攻擊參數
Result:     p50 / p95 / RPS / 錯誤率 / 兩側 CPU·MEM
Lesson:     一句話，能教給別人的那種
```
