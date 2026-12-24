# C1　1 → 4 個 Pod，吞吐量線性成長嗎？

> 章節：[第 4 章　水平擴展](../../course/04-scale-out.md)　｜　上一個：[B4 rollout](../b4_rollout/)　｜　下一個：[C2 PgBouncer](../c2_pgbouncer/)　｜　互動實驗場：[加 Pod](https://tylerastro.github.io/sync-async-k8s-path/play/#c1)、[`--workers 4`](https://tylerastro.github.io/sync-async-k8s-path/play/#c1w)

## 問題

1. 每個 Pod 一個 uvicorn worker、1 核，從 1 個 Pod 加到 4 個，RPS 會不會跟著翻 4 倍？不是的話，卡在哪裡（PostgreSQL 的 CPU？攻擊機？節點？）
2. 同樣是 N 個 process，「1 個 Pod 開 `uvicorn --workers N`」和「N 個 Pod 各 1 個 worker」差在哪？
3. 每個 Pod 的 pool 開太大、Pod 數 × pool 超過 `max_connections` 時會怎樣？

## 怎麼跑

```bash
uv run python -m labkit run  c1_replicas            # 15 輪：replicas 與 workers 各兩次、超出預算、卡住的對照
uv run python -m labkit plot c1_replicas
uv run python -m labkit run  c1_replicas --smoke
```

手動：

```bash
# 前置（一次）：OrbStack 設定裡打開 Kubernetes（本課程用 10 vCPU / 8 GB），再 build 靶機 image
docker compose build app                    # loadtest-app:stage2；manifest 用 imagePullPolicy: Never，只認本機 image
docker compose down -v                      # compose 的靶機先關掉，兩邊不能同時吃 CPU
k() { kubectl --context orbstack "$@"; }
M=labs/c1_replicas/manifests
k apply -f $M/namespace.yaml && k apply -f $M/secret.yaml -f $M/db.yaml
k -n loadtest rollout status deploy/db               # Pod Ready（PG 跑完 init.sql）
until k -n loadtest exec deploy/db -c postgres -- pg_isready -q -h db -U app -d social; do sleep 1; done   # 走 Service 也連得到，app 才不會一啟動就連不上
k apply -f $M/app.yaml && k -n loadtest rollout status deploy/app
k -n loadtest scale deploy/app --replicas=2 && k -n loadtest rollout status deploy/app
docker compose run --rm --no-deps locust -f /mnt/labs/c1_replicas/locustfile.py FeedUser \
  --host http://app.loadtest.svc.cluster.local:8000 --headless -u 200 -r 100 -t 30s
k top pods -n loadtest                                   # 每個 Pod 分到多少 CPU
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/b4_rollout/manifests labs/c1_replicas/manifests
```

| 改了什麼 | 為什麼 |
| --- | --- |
| `replicas: 4` | 水平擴展的旋鈕。每個 Pod 的形狀固定（1 worker、1 核），要更多吞吐就加 Pod |
| `DB_POOL_SIZE: "20"` | 連線預算 (replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線：(4 + 1) × 1 × 2 × (20 + 0) = 200 ≤ 200（沒有留保留連線）。本專案啟動時就把 pool 預熱到滿，預算不夠會在 Pod 啟動時失敗 |
| `requests.cpu: "1"`（= limits） | 每個 Pod 保證拿到一整顆核心，排程器不會在節點上塞進超過核心數的 Pod；C3 的 HPA 也以 requests 為分母 |

## 實驗設計

| | 設定 |
| --- | --- |
| replicas 掃描 | 1 / 2 / 3 / 4 個 Pod × 每個 1 worker、limit 1 核、pool 20；users = 100 × Pod 數；整組跑兩次，第 2 次倒序 |
| workers 對照 | 1 個 Pod 開 `--workers 2` / `--workers 4`：CPU limit = requests = worker 數、記憶體上限 512Mi / 1Gi、pool 20（每個 worker 一份）；users 與「2 / 4 個 Pod」那兩輪相同；跑兩次 |
| 超出預算 | 4 個 Pod × pool 30：4 × 2 × 30 = 240 > 200；不等全部 Ready，至少 1 個 Ready 後再等 20 秒就開始，跑 60 秒 |
| 卡住的對照 | 1 Pod × 2 workers（limit 2 核、512Mi）vs 2 Pods × 1 worker；20 個 `SyncSleepUser` + 1 個 `HealthzProbe`（同 B3）；150 秒；各一次 |
| 攻擊 | `/async/posts?delay_ms=20`、`FastHttpUser`、`constant(0)`；delay 只有 20 ms，讓每個 Pod 的瓶頸落在 event loop 的 CPU，加 Pod 才是在加 CPU |
| 每輪 | 重新部署、2 秒內 spawn 完、跑 30 秒 |

## 數據與圖

### replicas 掃描

| Pod 數 | users | RPS（兩次） | p95（兩次） | 靶機 CPU（所有 Pod 加總） | PostgreSQL CPU | Locust CPU（100% = 1 核） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 100 | 505、530 | 230、230 ms | 74%、80% | 8%、9% | 6%、6% |
| 2 | 200 | 1,009、1,011 | 250、250 ms | 162%、168% | 16%、17% | 11%、12% |
| 3 | 300 | 1,497、1,473 | 250、260 ms | 248%、251% | 24%、24% | 16%、16% |
| 4 | 400 | 1,969、1,935 | 250、250 ms | 337%、338% | 33%、32% | 23%、22% |

（`results/pods*/locust_stats.csv`、`resources.csv`；全部 0 失敗；CPU 是整輪平均，100% = 1 核；2026-12-17。）

![replicas 掃描：1 → 4 個 Pod，RPS 517 → 1,952（3.77 倍），貼著理想線性；PostgreSQL 與攻擊機的 CPU 都還很低](figures/replicas_sweep.png)

### 1 Pod × N workers vs N Pods × 1 worker

| process 數 | 形狀 | RPS（兩次） | p95（兩次） | 靶機 CPU | 靶機記憶體峰值（加總） |
| --- | --- | --- | --- | --- | --- |
| 2 | 2 Pods × 1 worker | 1,009、1,011 | 250、250 ms | 162%、168% | 147、159 MiB |
| 2 | 1 Pod × 2 workers | 1,003、1,021 | 240、240 ms | 167%、164% | 208、220 MiB |
| 4 | 4 Pods × 1 worker | 1,969、1,935 | 250、250 ms | 337%、338% | 294、294 MiB |
| 4 | 1 Pod × 4 workers | 1,974、1,853 | 320、250 ms | 339%、315% | 354、352 MiB |

![同樣的 process 數，兩種形狀的 RPS 一樣；1 Pod × N workers 的記憶體峰值平均多 59–61 MiB](figures/workers_vs_pods.png)

### 超出連線預算

| | 結果 |
| --- | --- |
| Ready 的 Pod | 整輪 3 / 4（每秒取樣，最少 3、最多 3） |
| 第 4 個 Pod | `CrashLoopBackOff`；log 裡 10 次 `FATAL: sorry, too many clients already`；結束狀態 exit code 3（uvicorn 啟動失敗） |
| 另外 3 個 Pod | 也各重啟過 1–2 次（4 個 Pod 同時啟動、搶連線） |
| PostgreSQL client 連線 | 整輪 180 條（3 個 Pod × 2 × 30） |
| RPS | 1,539（400 users 全部打在 3 個 Pod 上），0 失敗 |

![4 Pod × pool 30：整輪只有 3 個 Pod Ready、PG 連線卡在 180 條、0 失敗](figures/overflow.png)

### 被 blocking 呼叫卡住：1 Pod × 2 workers vs 2 Pods × 1 worker

同 [B3](../b3_probes/) 的流量（20 users 打 `async def` 裡 `time.sleep(1)` 的端點，加 1 個每 0.5 秒打 `/healthz` 的探針），兩種形狀都是 2 個 process、每個 1 核、有 readiness 與 liveness，跑 150 秒。

| | 主端點成功 / 送出 | `/healthz` 探針成功 / 送出 | 全部失敗率 | 容器重啟 | 沒有 Ready Pod 的時間 |
| --- | --- | --- | --- | --- | --- |
| 1 Pod × 2 workers | 259 / 322 | 4 / 85 | 35.4% | 3 次（整個 Pod 一起） | 58%（152 個每秒取樣中） |
| 2 Pods × 1 worker | 185 / 235 | 133 / 156 | 18.7% | 5 次（兩個 Pod 各自） | 16%（153 個每秒取樣中） |

![被 sync-sleep 卡住時，1 Pod × 2 workers 的 /healthz 幾乎全失敗、Pod 一起重啟；2 Pods × 1 worker 輪流重啟，大部分時間至少有一個 Pod Ready](figures/stuck.png)

## 結論

- **1 → 4 個 Pod 幾乎線性。** RPS 517 → 1,952（兩次平均），是理想線性的 3.77 / 4 = 94%。每多一個 Pod 多 468–493 RPS，p95 維持在 230–260 ms（users 跟著 Pod 數等比例增加）。
- **在 4 個 Pod 內沒有找到線性斷掉的地方。** 4 個 Pod 時 PostgreSQL CPU 32–33%、Locust CPU 22–23%（100% = 1 核；Locust 是單一 process）、整個節點用掉的 CPU 加起來不到 4 核（10 vCPU 中），每個 Pod 的節流比例 ≤ 0.4%。沒有任何一個元件接近飽和。5 個 Pod 以上沒有量：連線預算在 pool 20 時只允許 4 個（含 maxSurge），比 CPU 更早到頂。
- **`--workers N` 和 N 個 Pod 的吞吐量一樣。** 2 個 process：1,010 vs 1,012 RPS；4 個 process：1,952 vs 1,913 RPS（兩次平均），差距小於重複兩次的差距（workers 4：1,974 vs 1,853）。
- **代價在別的地方：**
  - 連線：每個 process 各有一份 pool，`1 Pod × 4 workers × 2 個 engine × 20 = 160`，和 4 個 Pod 一樣多。但換版時的單位變大：maxSurge 1 多出的是「一整個 4-worker Pod」，(1 + 1) × 4 × 2 × (20 + 0) = 320 > 200，這個 Pod 用 RollingUpdate 換版會卡死（公式計算，未實測）。
  - 記憶體：同樣的 process 數，1 Pod × N workers 的記憶體峰值平均多 59–61 MiB（2 workers：208、220 vs 147、159 MiB；4 workers：354、352 vs 294、294 MiB）。`uvicorn --workers` 會多一個管理 worker 的主 process；這次沒有逐一量各 process 的記憶體，差異的組成沒有拆解。
  - 失敗的範圍：1 Pod × 2 workers 被 sync-sleep 卡住時，兩個 worker 都卡住，K8s 只看到一個 Pod：58% 的時間沒有任何 Ready Pod，`/healthz` 探針 85 次只成功 4 次，liveness 每次重啟的是整個 Pod（兩個 worker 一起）。2 Pods × 1 worker 時，兩個 Pod 各自 NotReady、各自重啟，沒有 Ready Pod 的時間只有 16%，`/healthz` 156 次成功 133 次：Service 把新連線送給還 Ready 的那一個。K8s 的健康檢查、Service 的分流、重啟，單位都是 Pod，看不到 Pod 裡面的 worker。
  - 主端點本身沒有因此變好：這種流量下每個 process 每秒最多完成 1 個請求，1 Pod × 2 workers 完成 259 個、2 Pods 完成 185 個。被改善的是「其他請求」（這裡是 `/healthz`）還能不能被服務。
- **Pod 數 × pool 超過 `max_connections`：沒有錯誤，只是少了一個 Pod。** 4 個 Pod 同時啟動、搶連線，最後 3 個拿到 60 條、第 4 個永遠拿不到。Service 只把流量送給 Ready 的 Pod，所以 0 失敗，RPS 只有 4 個 Pod 時的 79%（1,539 vs 1,952）。不看 Ready 數就不會發現。

## 限制

- 每個設定跑兩次、每次 30 秒；卡住的對照每種只跑一次（150 秒）。
- 卡住的對照沒有測到「只有一個 worker 卡住、另一個健康」的情況：20 個 users 同時打 sync-sleep，兩個 worker 都會被卡住。單一 worker 被 OOM 終止時其他 worker 會怎樣，也沒有測。
- CPU 是整輪平均（包含 spawn 的 2 秒與收尾），所以 1 個 Pod 時只顯示 74–80%；cgroup 量到的節流比例 ≤ 0.4%。
- K8s 的 Pod 沒有綁核心（CFS 配額），4 個 Pod 可能被排到 Locust 的核心 4-7 上；Locust CPU 22–23%，沒有被擠壓的跡象。
