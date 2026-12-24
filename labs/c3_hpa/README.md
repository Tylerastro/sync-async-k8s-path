# C3　打垮單一實例的階梯流量，HPA 跟得上嗎？

> 章節：[第 4 章　水平擴展](../../course/04-scale-out.md)　｜　上一個：[C2 PgBouncer](../c2_pgbouncer/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#c3)

## 問題

[A8](../a8_step_load/) 用 10 → 5,000 users 的階梯打垮了單一實例。這一步回答四件事：

1. 同樣的流量打 K8s 上的 1 個 Pod，會怎麼倒？A8 留下的兩個猜測（sync 的 OOM、async 的連線池 30 秒逾時）能不能拿到直接證據？
2. 開 HPA（CPU 目標 60%、1 → 4 個 Pod），它跟得上嗎？新 Pod 從決定到接流量要多久？
3. 連線池很小、請求卡在 pool 裡的時候，HPA 看 CPU 還看得到壓力嗎？
4. 多個 Pod 撐不撐得到 3,000 users？

## 怎麼跑

```bash
uv run python -m labkit run  c3_hpa            # 4 輪，每輪 7.5 分鐘的階梯，加部署約 9 分鐘
uv run python -m labkit run  c3_hpa --only fixed1 hpa fixed4   # 只跑其中幾輪
uv run python -m labkit plot c3_hpa            # 印出每一階的摘要表，畫 4 張圖
uv run python -m labkit run  c3_hpa --smoke    # 每階 3 秒，只驗證流程

# 旁支檢查（各自會部署、跑完刪掉 namespace loadtest；要先拿 CPU 鎖）
uv run python labs/c3_hpa/conn_probe.py        # 攻擊位置 × 連線數；scaleup：中途加 Pod 時連線怎麼分
uv run python labs/c3_hpa/churn_check.py high  # 2,000 users 時 Locust 端的 TIME_WAIT
```

手動（完整的 runbook 在 [`k8s/README.md`](../../k8s/README.md)）：

```bash
# 前置（一次）：OrbStack 設定裡打開 Kubernetes（本課程用 10 vCPU / 8 GB），再 build 靶機 image
docker compose build app                    # loadtest-app:stage2；manifest 用 imagePullPolicy: Never，只認本機 image
docker compose down -v                      # compose 的靶機先關掉，兩邊不能同時吃 CPU
k() { kubectl --context orbstack "$@"; }
k apply -f k8s/addons/metrics-server.yaml   # HPA 的資料來源，裝一次就好
M=labs/c3_hpa/manifests
k apply -f $M/namespace.yaml && k apply -f $M/secret.yaml -f $M/db.yaml
k -n loadtest rollout status deploy/db               # Pod Ready（PG 跑完 init.sql）
until k -n loadtest exec deploy/db -c postgres -- pg_isready -q -h db -U app -d social; do sleep 1; done   # 走 Service 也連得到，app 才不會一啟動就連不上
k apply -f $M/pgbouncer.yaml && k -n loadtest rollout status deploy/pgbouncer
k apply -f $M/app.yaml -f $M/hpa.yaml && k -n loadtest rollout status deploy/app
IP=$(k -n loadtest get svc app -o jsonpath='{.spec.clusterIP}')     # 打 ClusterIP，不要打 DNS 名稱（見下面「前兩次跑」）
docker compose run --rm --no-deps locust -f /mnt/labs/c3_hpa/locustfile.py SocialUser --host http://$IP:8000 --headless
k -n loadtest get hpa app -w         # 另開 terminal：TARGETS = 目前平均使用率 / 目標
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/c2_pgbouncer/manifests labs/c3_hpa/manifests
```

| 檔案 | 改了什麼 | 為什麼 |
| --- | --- | --- |
| `hpa.yaml`（新） | `autoscaling/v2`，CPU `averageUtilization: 60`、`minReplicas: 1`、`maxReplicas: 4`；`behavior` 全部寫出預設值 | 使用率 = 用量 ÷ **requests**；擴得多快（scaleUp 0 秒穩定窗、每 15 秒最多翻倍或 +4）、縮得多慢（scaleDown 300 秒穩定窗）都寫在檔案裡 |
| `app.yaml` | 拿掉 `replicas` | 留著的話，每次 `kubectl apply` 都會把 Pod 數改回那個值，和 HPA 互相打架 |
| `app.yaml` | `DB_POOL_SIZE` 20 → 50 | 經過 PgBouncer，client 端的 pool 只受 `MAX_CLIENT_CONN` 限制：(maxReplicas 4 + maxSurge 1) × 1 worker × 2 個 engine × (50 + 0) = 500 ≤ 1000 |
| `pgbouncer.yaml` | `DEFAULT_POOL_SIZE` 20 → 150 | PostgreSQL 真正看到的連線：150 ≤ `max_connections` 200 − 保留 50（psql、監控、migration） |

為什麼 C3 要經過 PgBouncer：C2 的 S 組（每個交易 `pg_sleep` 100 ms）直連 pool 20 時，4 個 Pod 的 CPU 加起來只有 129–133%，每個 Pod 約 1/3 核，被連線池卡住。HPA 用 CPU 判斷，這種設定下永遠不會擴。

## 實驗設計

| | 設定 |
| --- | --- |
| 流量 | 使用者行為和 A8 的 async 那輪相同（階梯不同，見下一列）：`SocialUser`（`/async/*`），feed : users : message = 10 : 3 : 1，每次動作間隔 1–3 秒，feed `pg_sleep` 100 ms |
| 階梯 | 10 → 100 → 1,000 → 2,000 → 3,000 users，每階 90 秒，spawn rate 10 / 50 / 100 / 100 / 100 |
| 每個 Pod | 1 個 uvicorn worker、requests = limits = 1 核、記憶體上限 256Mi（和 A8 一樣） |
| `fixed1` | 固定 1 個 Pod、pool 50（不 apply `hpa.yaml`）：對照 A8 |
| `hpa` | HPA 1 → 4、pool 50 |
| `fixed4` | 固定 4 個 Pod、pool 50：4 個 Pod 在使用者連進來之前就都在 |
| `hpa_pool5` | HPA 1 → 4、pool 5：請求卡在連線池 |
| 攻擊端 | compose 的 locust 容器（cpuset 4-7、單一 process），打 Service 的 **ClusterIP**（`K8sConfig(host_by_ip=True)`）；容器的本機 port 範圍 1024–65535、`tcp_tw_reuse=1`（`compose.yaml`，見下一節） |
| 記錄 | 每秒：Deployment / HPA 狀態、每個 Pod 的 Ready 與重啟；每 2 秒：docker stats、`pg_stat_activity`、PgBouncer `SHOW POOLS`；結束時：Pod 的 `lastState`、events、app log（每個 Pod 最後 5,000 行） |

每輪一次（一輪 7.5 分鐘的階梯）。`fixed1`、`hpa`、`fixed4` 是修好攻擊端之後的那一次；`hpa_pool5` 沒有重跑（用的是修 port 之前的攻擊端，整輪只有 60 RPS，沒有出現 port 錯誤）。

## 前兩次跑：攻擊端先倒

這個 lab 正式跑了三次，前兩次都是攻擊端先倒。兩次的數據都留著。

### 第一次：查 DNS 卡住

Locust 打的是 DNS 名稱 `app.loadtest.svc.cluster.local`。4 輪裡有 3 輪的 RPS 從 1,000 users 起一模一樣：

| （DNS 名稱，已作廢） | 1,000 users | 2,000 users | 3,000 users |
| --- | --- | --- | --- |
| 固定 1 Pod | 479 RPS | 488 RPS | 489 RPS |
| HPA（2 個 Pod Ready） | 479 | 489 | 488 |
| 固定 4 Pod | 481 | 492 | 491 |

4 個 Pod 和 1 個 Pod 一樣快，而且 p95 只有 110–170 ms。2,000 users 時在每個 Pod 裡數 ESTABLISHED 的連線，4 個 Pod 加起來 1,022 條，Locust 容器裡也只有 1,019 條。另外 1,000 個 user 根本沒連上。在同一個 Locust 容器裡查一次 DNS，連續 3 次都花 4.0 秒；壓測結束後再查，是 0.01–1.06 秒。新 user 卡在查 DNS，攻擊端成了瓶頸。

修法：部署完先查 Service 的 ClusterIP，Locust 直接打 IP。流量照樣經過 Service 的負載平衡，只是不查 DNS。舊數據和手動快照在 `results/_dns_bottleneck_2026-12-17/`（快照在 `manual_observations.txt`）。

**吞吐量不隨 Pod 數改變時，先去數連線**，不要先下「靶機到頂了」的結論。

### 第二次：本機 port 用完

改打 ClusterIP 之後，多 Pod 的兩輪在高 users 時，Locust 大量回報 `OSError(99, 'Cannot assign requested address')`：固定 4 Pod 從 t = 331 秒起 36,758 次、HPA 從 t = 396 秒起 17,010 次。請求根本沒送出去。數據在 `results/_attacker_limit_2026-12-17/`。

[`churn_check.py`](churn_check.py)（`results/churn_check/`）在 Locust 容器和 app Pod 裡數連線狀態：

| 情境 | Locust 端 ESTABLISHED | Locust 端 TIME_WAIT | app Pod 端 |
| --- | --- | --- | --- |
| 200 users、2 個 Pod，40 秒 | 200 | 0（整段） | 穩定，TIME_WAIT ≤ 13 |
| 2,000 users、4 個 Pod | t 20–70：1,996–2,003 | t 20：1,843 → t 70：25,487 | 每個 Pod 約 500 條，TIME_WAIT ≤ 15 |

長期連線的數量是對的（約 2,000 條），但 Locust 端每秒多出 (25,487 − 1,843) ÷ 50 秒 = 473 條 TIME_WAIT。TIME_WAIT 留在先關連線的那一方，所以是 **Locust 端**一直在開了又關短命的連線。

port 用完的推算和實測對得上：

- 一條連線關掉後，TIME_WAIT 佔住那個本機 port 60 秒（Linux 固定值）。每秒新增 473 條 × 60 秒 = 28,380 條，比 port 範圍 32768–60999 的 28,232 個還多，永遠到不了平衡。
- 同一個 check 裡，t 75 與 t 80 Locust 端都是 ESTABLISHED + TIME_WAIT = 28,231（1,016 + 27,215 與 1,023 + 27,208），等於 port 總數少 1。第一個錯誤在 t 68。
- 所有連線都打同一個 ClusterIP:port，(來源 IP, 來源 port, 目的 IP, 目的 port) 只剩來源 port 可以變，所以上限就是 port 範圍。

修法（`compose.yaml` 的 locust 服務，只影響攻擊機自己的 network namespace）：

```yaml
sysctls:
  net.ipv4.ip_local_port_range: "1024 65535"  # 預設 "32768 60999"：28,232 → 64,512 個
  net.ipv4.tcp_tw_reuse: 1                    # 預設 2（只對 loopback）：新的對外連線可以重用 TIME_WAIT 的 port
```

修好之後重跑 `fixed1`、`hpa`、`fixed4`，三輪都沒有 `OSError(99)`。Locust 為什麼在高負載時一直開關連線，仍然沒有查明；這次是讓攻擊端承受得住，不是讓它不開關。

為什麼不用 `--processes`：labkit 用單一 process 才能開 `--csv-full-history`（逐 10 秒的 p95），多 process 時 p95 的時間序列會變成累計值，和 A8、其他輪不能比（見 A8）。修好 port 之後，固定 4 Pod 在 3,000 users 那一階 Locust 平均 35%、最高 37%（100% = 1 核），單一 process 夠用。舊的那輪同一階 Locust 是平均 85%、最高 111%，這個高 CPU 和 port 錯誤一起出現，修好 port 後就沒有了。

## 數據與圖

每一階後半段（`uv run python -m labkit plot c3_hpa` 印出的表：成功 RPS 是平均，p95 是逐 10 秒 p95 的中位數；`results/*/locust_stats_history.csv`、`deploy.csv`、`resources.csv`）。下面所有「2,000 users 那一階」指 t 315–360、「3,000 users 那一階」指 t 405–450：

| 輪 | users | 成功 RPS | p95 | 失敗 | Ready Pod（平均） | 靶機 CPU（所有 Pod 加總，100% = 1 核） |
| --- | --- | --- | --- | --- | --- | --- |
| 固定 1 Pod | 1,000 | 478 | 160 ms | 0% | 1.0 | 75% |
| | 2,000 | 377 | 6.9 s | 0.1% | 0.9 | 89% |
| | 3,000 | 302 | 16 s | 0.2% | 0.9 | 91% |
| HPA（pool 50） | 1,000 | 478 | 170 ms | 0% | 1.3 | 79% |
| | 2,000 | 622 | 4.5 s | 0% | 1.8 | 127% |
| | 3,000 | 637 | 13 s | 0.0%（11 個） | 1.8 | 150% |
| 固定 4 Pod | 1,000 | 482 | 110 ms | 0% | 4.0 | 89% |
| | 2,000 | 963 | 120 ms | 0% | 4.0 | 184% |
| | 3,000 | 1,439 | 150 ms | 0% | 4.0 | 268% |
| HPA（pool 5）＊ | 1,000 | 62 | 15 s | 0% | 0.3 | 20% |
| | 2,000 | 60 | 30 s | 15.7% | 0.0 | 25% |
| | 3,000 | 61 | 25 s | 18.3% | 0.0 | 21% |

＊ 修 port 之前的攻擊端（見「實驗設計」）。

![3,000 users 那一階：固定 1 Pod 302 RPS、p95 16 秒；HPA 637 RPS、p95 13 秒；固定 4 Pod 1,439 RPS、p95 150 ms、0 失敗；pool 5 只有 61 RPS、p95 25 秒、失敗 18%](figures/step_timeline.png)

### 1 個 Pod：怎麼倒（對照 A8）

1,000 users 時 478 RPS、p95 160 ms，等於這一階的全部流量（1,000 ÷ 每次約 2.1 秒）。2,000 users 時 RPS 不升反降，377 RPS、p95 6.9 秒；3,000 users 時 302 RPS、p95 16 秒。A8 的 async 單一實例在 1,200 users 時最高 483 RPS，這裡的 1 個 Pod 在 1,000 users 時 478 RPS。

A8 的兩個猜測，這一輪拿到的直接證據：

| A8 的猜測 | 這一輪的證據 | 結論 |
| --- | --- | --- |
| async 的 HTTP 500 是連線池等滿 30 秒逾時 | app log 有 `sqlalchemy.exc.TimeoutError: QueuePool limit of size 50 overflow 0 reached, connection timed out, timeout 30.00`（21 次），Locust 同時收到 21 個 HTTP 500；`pool 5` 那輪 1,107 個 HTTP 500，log 裡同樣的訊息 48 次（log 只留最後 5,000 行） | **證實**：連線池等滿 30 秒就丟 500 |
| sync 的容器消失是 OOM | 這裡只跑 async。記憶體峰值 234 MiB（上限 256Mi），`restartCount` 0、`lastState` 空，沒有 `OOMKilled` | async 到 3,000 users 沒有 OOM；**sync 的 OOM 仍未證實**（這一輪沒跑 sync） |

這一輪還多了一個 A8 沒有的失敗方式：`/readyz` 會打一次 DB，用的是同一個連線池。pool 被請求排滿時 `/readyz` 也排隊，2 秒逾時 → readiness 逾時 25 次（events）→ Pod 被拿出 Service → 新連線 `Connection refused`（60 次）。Ready 平均從 1.0 掉到 0.9。

修 port 之前那次（`_attacker_limit_2026-12-17/fixed1`）的 1 個 Pod：2,000 users 374 RPS、p95 7.0 秒，3,000 users 332 RPS、p95 15 秒，HTTP 500 有 3 個。1 個 Pod 的那輪 Locust 沒有 port 錯誤，兩次的差異是重跑的變動。

### HPA：擴了，但新 Pod 分不到流量

HPA 這輪有兩次觀察：修 port 之前那次（第 1 次，`_attacker_limit_2026-12-17/hpa`）與正式那次（第 2 次）。兩次在 t 330 之前攻擊端都沒有出錯，可以直接比。HPA 的時間取自 `deploy.csv`（每秒一筆），Pod 的建立與 Ready 取自 Pod 的時間戳（秒級）：

| 時間（秒，0 = Locust 開始） | 第 1 次 | 第 2 次（正式） |
| --- | --- | --- |
| 階梯爬到 1,000 users | 180–190 | 180–190 |
| Pod 的 CPU（docker stats）第一次 ≥ 70% | 187.6 | 190.0 |
| HPA 看到 66%：66 ÷ 60 = 1.10，沒有超過預設 10% 的容忍度，**不動作** | 210.3、225.4 兩次 | 225.3、240.4 兩次 |
| HPA 看到 67% → 擴到 2（`SuccessfulRescale New size: 2`） | 240.5 | 255.4 |
| 新 Pod 建立 → Ready | 239 → 245 | 255 → 257 |
| 新 Pod 的 CPU 第一次 > 10% | 271.3 | 272.7 |
| 階梯爬到 2,000 users | 270 | 270 |
| 2,000 users 那一階，HPA 看到的平均 | 47–58%（t 285–361），不再擴 | 51–58%（t 300–361），沒有擴；270.5 與 285.6 曾看到 67%、68%，也沒有動作 |
| 3,000 users 那一階 | 51–65%（t 375–420）；435.5 看到 68% → 擴到 3，Ready 442.6 | 59–61%（t 376–420）；450.4 看到 70% → 擴到 3，Locust 結束（452）前沒有 Ready |

兩次的差異：

- **決定擴的時間差 15 秒。** 從 Pod CPU ≥ 70% 到決定擴，第 1 次 53 秒、第 2 次 65 秒。兩次都是 HPA 連續看到兩次 66%、不動作，到 67% 才擴。HPA 看到的數字每 15 秒更新一次，什麼時候從 66 跳到 67，決定了這 15 秒。
- **新 Pod 開始接流量的時間幾乎一樣。** 第 1 次 271.3、第 2 次 272.7，都是 2,000 users 的新連線（t 270 起）進來之後。從 Pod CPU ≥ 70% 算起，兩次都是 83–84 秒。新 Pod 比較早 Ready 也沒用：它要等新的連線。
- **第 3 個 Pod 差 15 秒，結果不同。** 第 1 次在 3,000 users 那一階中間有了第 3 個 Ready 的 Pod；第 2 次在壓測結束前 2 秒才決定擴，3,000 users 那一階只有 2 個 Pod。所以 HPA 那輪 3,000 users 的數字（637 RPS、p95 13 秒）量的是 2 個 Pod。

![HPA 加出來的第 2 個 Pod：建立到 Ready 2 秒；Ready 後等了 16 秒，到 2,000 users 的新連線進來才開始吃 CPU；第 3 個 Pod 在 t = 450 秒建立，壓測結束前沒有 Ready](figures/pod_startup.png)

![2,000 users 那一階（後半段），第 1 個 Pod 86%、第 2 個 41%；第 1 個 Pod 短暫 NotReady 時（t 314、351、427 起），第 2 個 Pod 的 CPU 跳到 77–93%](figures/per_pod_cpu.png)

2,000 users 那一階：HPA 那輪 622 RPS、p95 4.5 秒、0 失敗，第 1 個 Pod 86%、第 2 個 41%；同一階固定 4 Pod 那輪 963 RPS、p95 120 ms，每個 Pod 43–49%。

**新 Pod 本身很快，慢的是前後兩段：** Pod 從建立到 Ready 只要 2–6 秒（image 在本機、預熱 pool、readinessProbe）。前面 HPA 要等 metrics-server 的數字追上來、再超過容忍度，花了 53–65 秒。後面是 Service 的負載平衡以**連線**為單位：keep-alive 的連線建立時落在哪個 Pod，之後每個請求都送到那裡。HPA 加出來的 Pod 只分得到「之後才建立的連線」。

per_pod_cpu 圖裡還有一個佐證：第 1 個 Pod 因為 `/readyz` 逾時被短暫拿出 Service 時（readiness 逾時 23 次），這段時間新建立的連線全部落到第 2 個 Pod，第 2 個 Pod 的 CPU 才衝上去。NotReady 不會切斷既有連線（B3）；這些新連線來自攻擊端一直關掉重開的連線，見下面的限制。

**HPA 看平均：** 第 1 個 Pod 86%、第 2 個 41%，HPA 看到的平均 51–58%，低於目標。負載不平均時，平均值會讓 HPA 覺得夠了。

### 重現：中途加 Pod 時，連線怎麼分

為了確認不是 compose → K8s 這條路的特例，[`conn_probe.py`](conn_probe.py) 的 scaleup 部分用同樣的流量（每階 30 秒）、從 1 個 Pod 開始，t = 75 秒手動 scale 到 2，每 5 秒在每個 Pod 裡數 ESTABLISHED 的連線，從 compose 和叢集內各打一次（`results/conn_probe/scaleup_conns.csv`）：

| 時間 | compose 的 Locust：舊 Pod / 新 Pod | 叢集內的 Locust Pod：舊 Pod / 新 Pod |
| --- | --- | --- |
| t 80–90（1,000 users，新 Pod 已 Ready） | 1,000 / 0 | 1,000 / 0 |
| t 100（2,000 users） | 1,516 / 422 | 1,572 / 430 |
| t 120（2,000 users） | 1,670 / 331 | 1,614 / 385 |
| t 135（3,000 users） | 1,376 / 1,607 | 2,538 / 454 |
| t 150（3,000 users） | 2,553 / 442 | 1,007 / 1,991 |

![中途加第 2 個 Pod：已經連上的 1,000 個 user 一個都沒換過去；新 user 進來後，兩個 Pod 的連線數也沒有平分，而且大幅擺動](figures/scaleup_conns.png)

兩個攻擊位置都一樣：已經連上的 user 一個都沒換過去，新進來的連線也沒有平分。3,000 users 時兩邊的連線數在 5 秒內大幅擺動，代表連線一直在關掉重連，可能和上面 Locust 端的連線開關是同一件事（沒有查明）。這個檢查在修 port 之前跑，compose 的那次用的是 DNS 名稱。

### pool 5：CPU 很低，HPA 不動

| | 數字 |
| --- | --- |
| 成功 RPS | 1,000 users 起固定在 60–62 |
| p95 | 15–30 秒 |
| 靶機 CPU | 20–25% |
| HPA | 整輪都是 1 個 Pod；HPA 看到的使用率最高 28% |
| HTTP 500 | 1,107 個，`QueuePool limit of size 5 … timeout 30.00` |
| Ready | 1,000 users 那一階平均 0.3、之後 0.0：`/readyz` 也在 pool 裡排隊 |
| 其他失敗 | `Connection refused` 162（Service 沒有 Ready 的 Pod，新連線被拒）、`RetriesExceeded` 1,716（全部是 60 秒逾時，原因沒有查明）；沒有 `OSError(99)` |
| PgBouncer | server 連線一直是 5 條（= pool），沒有 client 在 PgBouncer 裡排隊 |

5 條連線 ÷ 每個 feed 交易約 0.1 秒，每秒最多約 50 個 feed 請求；1,000 users 想要的是 470 以上。請求在 app 的連線池裡排隊，CPU 很閒，HPA 用 CPU 判斷，看不到任何壓力。這一輪的 1 個 Pod 從頭到尾在「沒有 Ready」與「Ready」之間切換，HPA 的使用率在 t 201–290 之間是空的（metrics 拿不到），原因沒有追。

### 3,000 users：4 個 Pod 撐得住

固定 4 Pod 那輪，3,000 users 那一階：

| | 數字 |
| --- | --- |
| 成功 RPS | 1,439（1,000 users 時 482，3 倍是 1,446：這一階的流量全部消化） |
| p95 | 150 ms（1,000 users 時 110 ms） |
| 失敗 | 0 |
| 每個 Pod 的 CPU | 65–71%，4 個加總 268% |
| PostgreSQL CPU | 平均 27%、最高 30% |
| PgBouncer | server 連線平均 113、最多 130（上限 150；爬升途中 t 387 最多 140），沒有 client 排隊 |
| Locust | 平均 35%、最高 37%（單一 process，100% = 1 核） |

修 port 之前那次，同一階是 921 RPS、p95 1.9 秒、失敗 28.9%，PgBouncer 的 server 連線碰到 150、最多 46 個 client 排隊。那些都發生在攻擊端大量出錯的期間，重跑後沒有再出現。

同一階 HPA 那輪只有 2 個 Pod（第 3 個來不及 Ready）：637 RPS、p95 13 秒。1 個 Pod：302 RPS、p95 16 秒。

## 結論

- **1 個 Pod 撐不到 2,000 users。** 1,000 users 時 478 RPS、p95 160 ms；2,000 users 時 377 RPS、p95 6.9 秒；3,000 users 時 302 RPS、p95 16 秒。倒法是連線池排滿：請求等 30 秒後丟 500、`/readyz` 也逾時 → Pod 被拿出 Service。記憶體峰值 234 MiB，沒有 OOM。
- **4 個 Pod 撐得住 3,000 users。** 4 個 Pod 從一開始就在：2,000 users 時 963 RPS、p95 120 ms；3,000 users 時 1,439 RPS、p95 150 ms，兩階都 0 失敗。3,000 users 時每個 Pod 65–71%，PostgreSQL 27%，PgBouncer 的 server 連線最多 130（上限 150；爬升途中最多 140）。2 個、3 個 Pod 固定時撐不撐得住：**未實測**。
- **HPA 在這個設定下跟不上。** 兩次觀察都只在 2,000 users 那一階擴到 2 個，第 3 個在 3,000 users 那一階才決定（一次在 t 435.5、Ready 442.6；一次在 t 450.4、壓測結束前沒有 Ready）。原因：
  - 從 Pod CPU 超過 70% 到決定擴，花了 53–65 秒（metrics-server 落後加上預設 10% 的容忍度；兩次都是 66% 不動、67% 才擴）；
  - 新 Pod 只分得到之後才建立的連線，已經連上的 user 留在舊 Pod，兩次都是 t 271–273 才開始接流量；
  - 負載不平均，後半段的平均使用率低於目標；在那之前另有兩次超過容忍度卻沒有擴（原因沒有查明）。HPA 停在 2 個 Pod。

  2,000 users 時 HPA 那輪 622 RPS、p95 4.5 秒；3,000 users 時 637 RPS、p95 13 秒。同樣的流量，4 個 Pod 一開始就在時是 963 / 1,439 RPS、p95 120 / 150 ms。
- **新 Pod 本身不慢。** 從建立到 Ready 2–6 秒；慢在決定之前與 Ready 之後。
- **CPU 不是萬用的擴展指標。** 請求卡在連線池時，CPU 只有 20–25%，HPA 整輪沒動，使用者看到的是 p95 15–30 秒與 HTTP 500。

## 限制

- 每輪的正式數據只有一次。HPA 那輪有兩次觀察（另一次在 `_attacker_limit_2026-12-17/`，t 330 之前可比），兩次的擴展時間差 15 秒，第 3 個 Pod 一次來得及、一次來不及。換個時間點跑，3,000 users 時 HPA 有幾個 Pod 會不同。
- 正式那次的 t 270.5 與 285.6，HPA 看到 67%、68%（2 個 Pod）卻沒有擴；第 1 次在 3,000 users 那一階看到 68% 時有擴。原因沒有查明（HPA 對剛啟動的 Pod 的 CPU 有特別處理，可能相關，未驗證）。
- Locust 端高負載時一直開關連線的原因沒有查明。`tcp_tw_reuse` 加上較大的 port 範圍讓攻擊端承受得住，但開關連線本身還在不在，修好後沒有再量。
- `hpa_pool5` 用的是修 port 之前的攻擊端；它整輪只有 60 RPS、沒有 `OSError(99)`，沒有重跑。`conn_probe.py`、`churn_check.py` 也是修 port 之前跑的。
- 固定 2 個、3 個 Pod 沒有跑；「3,000 users 至少要幾個 Pod」只知道 4 個夠、1 個不夠、HPA 的 2 個不夠。
- 「Ready → 接到流量」用 docker stats 的 CPU 首次超過 10%，取樣約每 2 秒一次；Pod 的時間戳是秒級，`deploy.csv` 每秒一筆，兩者不是同一個時鐘，所以「新 Pod 建立 239」會比「HPA 擴到 2 的 240.5」早。
- HPA 看到的使用率（metrics-server）比 docker stats 低，例如 1,000 users 時（t 190–255）HPA 看到 52–67%、docker stats 是 70–83%；兩者的取樣窗不同，沒有逐一對齊。
- `conn_probe.py` 的 svc 與 scaleup 的 compose 那次用 DNS 名稱；svc 那次第一階的 500 條連線全落在同一個 Pod，可能是部署完立刻開打、第 2 個 Pod 還沒進 Service 的 endpoint（`churn_check.py` 之後改成部署後等 15 秒）。
- 單節點、Pod 沒有綁核心（CFS 配額）；固定 4 Pod 時 4 個 app Pod、PG、PgBouncer、Locust 共用 10 vCPU。
