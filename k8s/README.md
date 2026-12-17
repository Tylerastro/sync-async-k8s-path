# k8s/ — 課程走完的最終部署（runbook）

這個資料夾是 B1 → C3 一路加上來的最終狀態，內容和 [`labs/c3_hpa/manifests/`](../labs/c3_hpa/manifests/) 相同。
每一步加了什麼、為什麼、數據是多少，看各 lab 的 README 與 [第 3 章](../course/03-kubernetes.md)、[第 4 章](../course/04-scale-out.md)。

| 檔案 | 內容 | 從哪個 lab 開始 |
| --- | --- | --- |
| `namespace.yaml` | Namespace `loadtest` | B1 |
| `secret.yaml` | `db-credentials`：PG 帳密（練習用；正式環境不要把 Secret 放進 git） | B2 |
| `db.yaml` | init.sql 的 ConfigMap、PostgreSQL 的 Deployment（`max_connections=200`、emptyDir）與 Service | B1 |
| `pgbouncer.yaml` | PgBouncer 1.26.1（transaction pooling、server 連線 150）的 Deployment 與 Service | C2 |
| `app.yaml` | `app-config` ConfigMap（pool 50）、靶機 Deployment（經過 PgBouncer；requests = limits = 1 核、probes、RollingUpdate + preStop；replicas 交給 HPA）與 Service | B1–C3 |
| `hpa.yaml` | HPA：CPU 目標 60%（of requests）、1 → 4 個 Pod | C3 |
| `addons/metrics-server.yaml` | metrics-server v0.9.1（`kubectl top` 與 HPA 的資料來源），只多了 `--kubelet-insecure-tls` | C3 |

app 經過 PgBouncer 連 PostgreSQL：Pod 數由 HPA 決定、會在 1–4 之間變動，直連時每個 engine 的 pool 只能用「200 ÷ ((maxReplicas + maxSurge) × 2 個 engine)」去切（上限 4 個 Pod 時是 20 條），
pool 一小，Pod 就卡在連線池、CPU 上不去，HPA 看 CPU 也不會擴（C2、C3）。

## 前置

1. OrbStack 設定裡打開 Kubernetes。這門課的數據在 VM 10 vCPU / 8 GB 下量的（compose.yaml 的 cpuset 用到第 7 號核心）。
2. build 靶機 image。manifest 用 `imagePullPolicy: Never`，OrbStack 的 K8s 直接用本機 Docker 的 image，沒有 build 會是 `ErrImageNeverPull`。

```bash
kubectl config get-contexts                         # 這門課只用 orbstack；以下指令都明確帶 --context
kubectl --context orbstack get nodes                # 一個 Ready 的 node
docker compose build app                            # 靶機 image：loadtest-app:stage2（OrbStack 的 K8s 直接用本機 image）
docker compose down -v                              # compose 的靶機先關掉：兩邊不能同時吃 CPU
```

## 部署

```bash
k() { kubectl --context orbstack "$@"; }      # 用函式而不是 K="kubectl ..." 變數：zsh 不會把變數拆成多個字
k apply -f k8s/addons/metrics-server.yaml          # 裝一次就好（kube-system）
k apply -f k8s/namespace.yaml                      # namespace 要先存在，其他檔案才 apply 得進去
k apply -f k8s/secret.yaml -f k8s/db.yaml
k -n loadtest rollout status deploy/db             # 等 PG 跑完 init.sql、readinessProbe 通過
until k -n loadtest exec deploy/db -c postgres -- pg_isready -q -h db -U app -d social; do sleep 1; done
                                                   # Pod Ready ≠ Service 連得到：endpoint 更新要一點時間（B1）
k apply -f k8s/pgbouncer.yaml
k -n loadtest rollout status deploy/pgbouncer
k apply -f k8s/app.yaml -f k8s/hpa.yaml
k -n loadtest rollout status deploy/app
k -n loadtest get pods,svc,hpa
```

先 DB、再 PgBouncer、最後 app：app 啟動時會把連線池開滿，後面的東西還沒好就會連不上、重啟。

## 確認

```bash
k -n loadtest exec deploy/app -c app -- printenv DB_POOL_SIZE        # 旋鈕真的生效了嗎（50）
k -n loadtest exec deploy/db -- wget -qO- http://app:8000/readyz      # 從叢集內走 Service 打靶機
k top pods -n loadtest                                                # metrics-server 裝好後要等它收到第一批數據
k -n loadtest exec deploy/db -c postgres -- env PGPASSWORD=app psql -h pgbouncer -U app -d pgbouncer -c "SHOW POOLS"
```

`PGPASSWORD=app` 是這個練習環境 `secret.yaml` 裡的值；正式環境從 Secret 讀，不要寫在指令裡。

## 壓測

Locust 跑在 compose 的 locust 容器（cpuset 4-7），打 Service 的 ClusterIP：

```bash
IP=$(k -n loadtest get svc app -o jsonpath='{.spec.clusterIP}')
docker compose run --rm --no-deps locust -f /mnt/labs/c3_hpa/locustfile.py SocialUser \
  --host http://$IP:8000 --headless
```

幾百個 users 時，打 DNS 名稱 `http://app.loadtest.svc.cluster.local:8000` 也可以。上千條新連線時，compose 容器查叢集 DNS 實測每次要 4 秒，攻擊端會先卡住（[C3](../labs/c3_hpa/#第一次查-dns-卡住)）。再往上，Locust 容器的本機 port 會用完（`OSError(99)`），`compose.yaml` 的 locust 服務已經放寬 port 範圍、打開 `tcp_tw_reuse`（[C3](../labs/c3_hpa/#第二次本機-port-用完)）。

或用 labkit 一次跑完一個 lab（自動部署、驗證旋鈕、每秒記錄 Pod 狀態、收 log）：

```bash
uv run python -m labkit run  c3_hpa
uv run python -m labkit plot c3_hpa
```

壓測期間另開 terminal：

```bash
k -n loadtest get hpa app -w                       # TARGETS = 目前使用率 / 目標
k -n loadtest get pods -w
k -n loadtest get events -w
```

## 改設定

```bash
# 改 pool：改 ConfigMap 不會自動生效（env 只在容器啟動時讀一次），要重建 Pod
k -n loadtest patch configmap app-config -p '{"data":{"DB_POOL_SIZE":"10"}}'
k -n loadtest rollout restart deploy/app
```

`patch` 是臨時的：下次 `kubectl apply -f k8s/app.yaml` 會蓋回檔案裡的值。要長期改，改檔案再 apply。

改 pool、maxReplicas 或 PgBouncer 之前先算連線預算（[第 4 章](../course/04-scale-out.md#連線預算)）：

```
app → PgBouncer：(maxReplicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ MAX_CLIENT_CONN
                 (4 + 1) × 1 × 2 × (50 + 0) = 500 ≤ 1000
PgBouncer → PG： DEFAULT_POOL_SIZE ≤ max_connections − 保留連線
                 150 ≤ 200 − 50
                 DEFAULT_POOL_SIZE ≥ 尖峰 RPS × 每個交易佔住連線的時間
```

## 出問題時

| 症狀 | 先看 |
| --- | --- |
| Pod `CrashLoopBackOff` | `k -n loadtest logs <pod> --previous`：`too many clients already` = 連線預算爆了（B4、C1）；`no such database` = PgBouncer 設定錯（C2 的 `DB_PORT` 坑） |
| p95 高、CPU 低、HPA 不擴 | PgBouncer `SHOW POOLS` 的 `cl_waiting`：在等 server 連線（C2、C3） |
| Pod `Running` 但 `0/1 Ready` | `k -n loadtest describe pod <pod>` 的 Events：readinessProbe 為什麼失敗 |
| RESTARTS 一直加 | `describe` 裡的 `Last State`：`OOMKilled`（記憶體上限）還是 liveness 失敗（B3） |
| rollout 一直不結束 | `k -n loadtest rollout status deploy/app`、新 Pod 的 log；`rollout undo` 回上一版 |
| HPA 的 TARGETS 是 `<unknown>` | metrics-server 沒裝或還沒收到數據：`k top pods -n loadtest` |
| `ErrImageNeverPull` | image 不在本機：`docker compose build app` |

## 收拾

```bash
k delete namespace loadtest                         # 全部刪掉（DB 是 emptyDir，資料跟著消失）
k delete -f k8s/addons/metrics-server.yaml          # 要的話
```
