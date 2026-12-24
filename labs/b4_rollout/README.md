# B4　部署新版本時會掉多少請求？

> 章節：[第 3 章　搬上 Kubernetes](../../course/03-kubernetes.md)　｜　上一個：[B3 probes](../b3_probes/)　｜　下一個：[C1 replicas](../c1_replicas/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#b4)

## 問題

流量持續進來時換版（改 Pod template），RollingUpdate 和 Recreate 各會掉多少請求？preStop 擋掉了什麼？pool 開太大時，為什麼 rollout 會卡死？

## 怎麼跑

```bash
uv run python -m labkit run  b4_rollout             # 4 輪 × 120 秒，第 30 秒換版
uv run python -m labkit plot b4_rollout
uv run python -m labkit run  b4_rollout --smoke
```

手動換一次版：

```bash
k() { kubectl --context orbstack "$@"; }
k apply -f labs/b4_rollout/manifests/namespace.yaml
k apply -f labs/b4_rollout/manifests/secret.yaml
k apply -f labs/b4_rollout/manifests/db.yaml  && k -n loadtest rollout status deploy/db    # 先等 DB Ready
k apply -f labs/b4_rollout/manifests/app.yaml && k -n loadtest rollout status deploy/app
docker compose run --rm --no-deps locust -f /mnt/labs/b4_rollout/locustfile.py FeedUser \
  --host http://app.loadtest.svc.cluster.local:8000 --headless -u 100 -r 100 -t 120s
k -n loadtest set env deploy/app -c app APP_VERSION=v2       # 另開 terminal，壓測中途執行：任何 template 變更都會觸發 rollout
k -n loadtest get pods -w
k -n loadtest rollout status deploy/app
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/b3_probes/manifests labs/b4_rollout/manifests
```

| 新增 | 為什麼 |
| --- | --- |
| `replicas: 2` | 換版時至少要有一個 Pod 一直在服務 |
| `strategy: RollingUpdate`、`maxSurge: 1`、`maxUnavailable: 0` | 先多起一個新 Pod，它 Ready 了才停一個舊的。預設是 25% / 25%：maxSurge 無條件進位（2 × 25% → 1）、maxUnavailable 無條件捨去（→ 0），這裡寫出來而已 |
| `progressDeadlineSeconds: 60` | 預設 600。新 Pod 這麼久沒有進展，Deployment 被標成 `ProgressDeadlineExceeded`（不會自動回滾） |
| `terminationGracePeriodSeconds: 30` | 預設值。從 Pod 開始刪除就倒數，preStop 的時間也算在裡面；時間到就 SIGKILL。preStop 睡 5 秒，uvicorn 收到 SIGTERM 後還剩約 25 秒收尾。要大於 preStop 秒數加上最長請求的時間 |
| `preStop: sleep 5` | Pod 被刪除時，「從 Service 拿掉」和「送 SIGTERM」同時開始；kube-proxy 改規則有延遲。先睡 5 秒，等新流量不再流入，uvicorn 才開始關 |
| `DB_POOL_SIZE: "30"` | 連線預算：換版當下有 replicas + maxSurge 個 Pod，(2 + 1) × 2 個 engine × 30 = 180 ≤ 200 |

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | `rolling`（manifest 原樣）、`rolling_no_prestop`（拿掉 preStop）、`recreate`（`strategy: Recreate`）、`deadlock`（RollingUpdate，pool 50） |
| 攻擊 | 100 users、`/async/posts?delay_ms=50`、`FastHttpUser`、每次請求後等 0.1 秒；Locust 的 `FastHttpUser` 連線與讀取逾時都是預設 60 秒 |
| 靶機 | 2 Pod、每個 1 個 uvicorn worker、limit 1 核、readinessProbe `/readyz` 每 5 秒 |
| 換版 | 第 30 秒 `kubectl set env deploy/app APP_VERSION=v2`（app 不讀這個 env，只是讓 Pod template 變了） |
| 每輪 | 重新部署、1 秒內 spawn 完、跑 120 秒 |
| 記錄 | 每秒一次各 Pod 的版本（ReplicaSet hash）與 Ready、restartCount；Deployment 的 `Progressing` 狀態；K8s events；app log |

成功 RPS 用 `locust_stats_history.csv` 的累計請求數逐秒相減（Locust 自己的 `Requests/s` 欄是 10 秒移動平均，會把換版的缺口抹平）。

## 數據與圖

| | 失敗請求（換版後） | 失敗種類 | 成功 RPS：換版前 → 第 50–95 秒 | 成功 RPS 掉到一半以下的秒數 | 換版到全部新 Pod Ready |
| --- | --- | --- | --- | --- | --- |
| RollingUpdate + preStop 5s | 0 | — | 549 → 545 | 0 | 24 秒 |
| RollingUpdate，沒有 preStop | 89 | `Connection refused` 69、逾時 20 | 541 → 430 | 0 | 13 秒 |
| Recreate | 253 | `Connection refused` 150、逾時 100、`No route to host` 3 | 551 → 0 | 61 | 12 秒 |

（`results/*/locust_stats_history.csv`、`locust_failures.csv`、`pods.csv`、`deploy.csv`；2026-12-17。Recreate 那輪整輪 254 個失敗，另 1 個 `No route to host` 在換版前。）

![換版時間軸：RollingUpdate + preStop 成功 RPS 一路持平；沒有 preStop 的那輪在舊 Pod 被關掉時掉進 430 RPS 上下，直到第 96–102 秒卡住的請求逾時；Recreate 掉到 0 長達 61 秒，雖然新 Pod 第 42 秒就 Ready](figures/rollout_timeline.png)

![pool 50 的 RollingUpdate：新 Pod 重啟 3 次、始終沒有 Ready，第 92 秒 Deployment 標成 ProgressDeadlineExceeded；舊的兩個 Pod 繼續服務，0 失敗](figures/deadlock_timeline.png)

## 結論

- **RollingUpdate + preStop：換版完全無感。** 0 失敗、成功 RPS 549 → 545。代價是換得比較慢（24 秒 vs 13 秒）：每個舊 Pod 都要多等 5 秒。
- **拿掉 preStop：失敗只有 89 個，但傷害延續 60 秒。** 舊 Pod 收到 SIGTERM 的那幾秒（第 36–42 秒）有 69 個 `Connection refused`，另外有 20 個請求在同一時間送出、卡住，60 秒後才以逾時失敗（第 96–102 秒）。100 個 users 裡有 20 個卡了一分鐘，成功 RPS 從 541 掉到 430（−21%）。失敗數看起來很小，吞吐量的損失卻持續了一分鐘。
- **Recreate：真正沒有 Pod 的時間 6 秒，client 感受到的停機 61 秒。** 第 36–41 秒沒有任何 Ready Pod，新 Pod 第 42 秒就 Ready。但 100 個請求在舊 Pod 消失時送出、沒有收到任何回應，一直等到第 95 秒才一起逾時（100 個逾時落在同一秒；推論是連到已經消失的 Pod IP，沒有抓封包證實），之後才連到新 Pod。停機多久，取決於 client 的逾時設定，不只是 Pod 換多快。
- **pool 50 的 rollout 卡死，但沒有停機。** 平常 2 × 2 × 50 = 200 條連線剛好用滿 `max_connections`；換版多出的第 3 個 Pod 啟動時預熱連線池，PostgreSQL 回 `FATAL: sorry, too many clients already`（`app_logs.txt`），容器退出、`CrashLoopBackOff`，重啟 3 次都沒有 Ready。因為 `maxUnavailable: 0`，舊的兩個 Pod 一直沒被停掉：0 失敗、508 RPS。第 92 秒（換版後 62 秒）Deployment 變成 `ProgressDeadlineExceeded`。這是「部署失敗」，不是「服務中斷」；要靠監控 rollout 狀態才會發現。
- 連線全被佔滿的另一個證據：labkit 每 2 秒用 psql 查 `pg_stat_activity`，這輪 62 次裡 61 次連不上（`pg_conns.csv` 的 `ok=0`），從第 0 秒就開始。
- 帶回去：RollingUpdate 加 preStop 是不停機換版的基本配置；連線預算要用「換版當下的 Pod 數」算；client 端的逾時要設得比 60 秒短，否則一次換版就能讓一部分使用者卡一分鐘。

## 限制

- 每種設定只跑一次。
- 逾時的請求為什麼卡住：它們在舊 Pod 被關掉的同一秒送出，60 秒後（`FastHttpUser` 的預設逾時）同時失敗，推論是連到已經消失的 Pod IP、沒有收到任何回應（沒有 RST）。這次沒有抓封包或 conntrack 直接證明。
- 「換版到全部新 Pod Ready」取自每秒一次的 `kubectl get pods`，解析度 1 秒。
- pool 50 的 rollout 卡死時，labkit 的 psql 監控也連不上，所以這一輪沒有 PostgreSQL 連線數的時間序列。
