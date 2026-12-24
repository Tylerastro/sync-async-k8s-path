# B3　A3 的 sync-sleep 打到有 livenessProbe 的 Pod 會怎樣？

> 章節：[第 3 章　搬上 Kubernetes](../../course/03-kubernetes.md)　｜　上一個：[B2 resources](../b2_resources/)　｜　下一個：[B4 rollout](../b4_rollout/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#b3)

## 問題

[A3](../a3_event_loop/) 的 `time.sleep` 卡住 event loop 時，連 `/healthz` 都回不來。到了 K8s，kubelet 會看到 probe 失敗：readinessProbe 把 Pod 從 Service 拿掉、livenessProbe 把容器重啟。這救得了服務嗎？

## 怎麼跑

```bash
uv run python -m labkit run  b3_probes              # 2 輪 × 150 秒
uv run python -m labkit plot b3_probes
uv run python -m labkit run  b3_probes --smoke
```

手動跑一輪：

```bash
k() { kubectl --context orbstack "$@"; }
k apply -f labs/b3_probes/manifests/namespace.yaml
k apply -f labs/b3_probes/manifests/secret.yaml
k apply -f labs/b3_probes/manifests/db.yaml  && k -n loadtest rollout status deploy/db    # 先等 DB Ready
k apply -f labs/b3_probes/manifests/app.yaml && k -n loadtest rollout status deploy/app
docker compose run --rm --no-deps locust -f /mnt/labs/b3_probes/locustfile.py SyncSleepUser HealthzProbe \
  --host http://app.loadtest.svc.cluster.local:8000 --headless -u 21 -r 21 -t 150s
k -n loadtest get pods -w                                                     # 另開 terminal：READY 與 RESTARTS
k -n loadtest get events -w --field-selector involvedObject.kind=Pod          # probe 失敗、Killing
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/b2_resources/manifests labs/b3_probes/manifests
```

| 新增 | 為什麼 |
| --- | --- |
| `readinessProbe`：`GET /readyz` 每 5 秒、逾時 2 秒、連 3 次失敗 | 失敗時 Pod 從 Service 的後端名單拿掉，不再分到新連線；容器照跑 |
| `livenessProbe`：`GET /healthz` 每 10 秒、逾時 2 秒、連 3 次失敗 | 失敗時 kubelet 重啟容器 |

兩個 probe 刻意打不同端點：`/readyz` 會查一次 DB（能不能服務），`/healthz` 不碰 DB（process 還活著嗎）。如果 liveness 也查 DB，DB 一慢，所有 Pod 會一起被重啟。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 有 livenessProbe（`liveness`）／拿掉 livenessProbe（`no_liveness`）；兩輪都有 readinessProbe |
| 攻擊 | 和 A3 實驗 A 相同：20 個 `SyncSleepUser`（`HttpUser`、`constant(0)`）打 `/experiments/sync-sleep?seconds=1`（`async def` 裡呼叫 `time.sleep(1)`），加 1 個 `HealthzProbe` 每 0.5 秒打 `/healthz`、逾時 5 秒 |
| 靶機 | 1 Pod、1 個 uvicorn worker、limit 1 核 |
| 每輪 | 21 users 1 秒內到齊、跑 150 秒（liveness 連 3 次失敗才重啟，30 秒看不到第二次）、重新部署 |
| 記錄 | 每秒一次 Pod 的 Ready、restartCount、lastState；K8s events；app log（含重啟前那個容器的 `--previous`） |

## 數據與圖

| | sync-sleep 成功 / 送出 | `/healthz` 探針成功 / 送出 | 全部失敗率 | 容器重啟 | 沒有 Ready Pod 的時間 |
| --- | --- | --- | --- | --- | --- |
| readiness + liveness | 131 / 224 | 7 / 67 | 52.6% | 4 次（第 34、60、98、132 秒） | 44%（152 個每秒取樣中 67 個） |
| 只有 readiness | 147 / 247 | 0 / 66 | 53.0% | 0 次 | 91%（153 個中 139 個），第 14 秒起再也沒有回來 |

（`results/*/locust_stats.csv`、`deploy.csv`、`pods.csv`、`events.csv`；2026-12-17。）

![probe 時間軸：有 liveness 時 Pod 反覆重啟、Ready 斷斷續續；沒有 liveness 時第 14 秒起一直 NotReady，但仍有零星成功請求](figures/probe_timeline.png)

失敗的種類（`locust_failures.csv`）：

| | 主端點 | `/healthz` 探針 |
| --- | --- | --- |
| readiness + liveness | `Connection reset by peer` 58、`Connection refused` 35 | `Connection refused` 44、讀取逾時 12、連線逾時 4 |
| 只有 readiness | `Connection refused` 90、`Connection reset by peer` 10 | `Connection refused` 48、連線逾時 15、讀取逾時 3 |

## 結論

- 兩種設定的失敗率一樣（52.6% vs 53.0%），probe 救不了這個服務。程式碼把 event loop 卡住，每秒最多完成 1 個請求；150 秒的理論上限是 150 個，沒有 liveness 那輪完成 147 個，有 liveness 那輪因為重啟只完成 131 個。
- liveness 做的事：Pod 被卡住後 kubelet 連 3 次 `/healthz` 逾時，就重啟容器（事件 `Container app failed liveness probe, will be restarted`），四次重啟的間隔是 26、38、34 秒。重啟後 1–5 秒恢復 Ready、接新連線，然後又被同一種流量卡住。每秒失敗數的 5 個尖峰（7–16 個）中，4 個落在重啟那一秒（第 33、59、98、131 秒）：容器被關掉，排隊中的請求被切斷。第 80 秒那一個（13 個）沒有對應的重啟，原因沒有查明。
- 沒有 liveness：readiness 在第 14 秒把 Pod 標成 NotReady 之後，Service 沒有任何後端，新連線大多 `Connection refused`（探針另有 15 次連線逾時）。但第 15 秒之後仍陸續完成了 131 個請求（`locust_stats_history.csv` 逐秒相減）：NotReady 只擋新連線，Locust 早就建立好的 keep-alive 連線還連在 Pod 上，照樣排隊被處理。
- 被 liveness 重啟的容器，`lastState` 是 `exitCode 0`、`reason: Completed`（`pods_final.json`）：uvicorn 收到 SIGTERM 正常結束。只看 `kubectl get pods` 的 RESTARTS 或 lastState，看不出它是被 liveness 殺的，要看 events。
- 帶回去：liveness 是給「真的死掉、自己不會好」的 process 用的保險。過載或被 blocking 呼叫卡住時，它只會把請求在半路切斷、再讓新容器從頭承受同樣的流量。這類問題要改程式碼（A3：blocking 呼叫移出 event loop）。

## 限制

- 每種設定只跑一次。
- 「沒有 Ready Pod 的時間」是每秒取樣 `kubectl get deploy,pods` 的結果，解析度 1 秒。
- 「keep-alive 連線仍被送到 NotReady 的 Pod」是從失敗種類與成功請求同時存在推論的，沒有抓 conntrack 或封包直接證明。
- 被 liveness 殺掉到新容器起來：events 記到第一次與最後一次 `Killing` 是第 27 秒與第 127 秒，對應的重啟在第 34 秒與第 132 秒；中間兩次只有聚合後的事件計數，沒有逐次時間。
