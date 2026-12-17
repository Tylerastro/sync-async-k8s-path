# B1　第一次部署：同一個靶機搬上 K8s，效能差多少？

> 章節：[第 3 章　搬上 Kubernetes](../../course/03-kubernetes.md)　｜　上一個：[A8 階梯流量](../a8_step_load/)　｜　下一個：[B2 resources](../b2_resources/)

## 問題

同一顆 image、同一組旋鈕，從 docker compose 搬到 K8s（多了 Service 轉發、CPU 改成配額限制），RPS 和延遲會差多少？

## 怎麼跑

```bash
uv run python -m labkit run  b1_first_deploy        # 8 輪 × 30 秒：compose 與 K8s 交錯
uv run python -m labkit plot b1_first_deploy
uv run python -m labkit run  b1_first_deploy --smoke
```

第一次用 OrbStack 的 Kubernetes，先做這幾步：

```bash
# OrbStack → Settings → Kubernetes → 勾選啟用；或用命令列：
orb config set k8s.enable true
kubectl config get-contexts                 # 要看到 orbstack
kubectl --context orbstack get nodes        # STATUS 是 Ready
docker compose build app                    # 建出 loadtest-app:stage2；manifest 用 imagePullPolicy: Never，沒 build 會 ErrImageNeverPull
```

手動部署一次（compose 的靶機要先關掉，兩邊不能同時吃 CPU）：

```bash
docker compose down -v
k() { kubectl --context orbstack "$@"; }
k apply -f labs/b1_first_deploy/manifests/namespace.yaml
k apply -f labs/b1_first_deploy/manifests/db.yaml  && k -n loadtest rollout status deploy/db    # 先等 DB Ready
k apply -f labs/b1_first_deploy/manifests/app.yaml && k -n loadtest rollout status deploy/app
k -n loadtest get pods,svc
docker compose run --rm --no-deps locust -f /mnt/labs/b1_first_deploy/locustfile.py AsyncPostsUser \
  --host http://app.loadtest.svc.cluster.local:8000 --headless -u 200 -r 100 -t 30s
```

Locust 留在 compose 的 locust 容器裡（cpuset 4-7）。OrbStack 讓容器直接解析叢集 DNS，`app.loadtest.svc.cluster.local` 會經過 Service 轉到 Pod。

## 這一步的 YAML

這是第一份 manifest，三個檔案對應 compose.yaml 的兩個服務：

| 檔案 | 資源 | 對應 compose |
| --- | --- | --- |
| `namespace.yaml` | Namespace `loadtest` | compose 的 project（`docker compose down` ≈ 刪掉 namespace） |
| `db.yaml` | ConfigMap（`db/init.sql`）、Deployment `db`、Service `db` | `db` 服務；init.sql 從 bind mount 變成 ConfigMap |
| `app.yaml` | Deployment `app`、Service `app` | `app` 服務；`ports:` 變成 ClusterIP Service |

compose 和 K8s 的對應裡最容易踩到的兩點：

- compose 的 `depends_on: condition: service_healthy` 在 K8s 沒有對應。app 比 DB 早起來就會連不上、重啟。DB 的 readinessProbe 只讓 Service 在 PG 初始化完成前不轉發流量，不會讓 app 等它；app 若先起來，會連線被拒、重啟幾次直到 DB Ready。所以上面的指令照順序 apply：先 DB、`rollout status` 等它 Ready，再 app。要完全不依賴順序，得加 initContainer 等 DB。
- Pod 變成 Ready，不代表 Service 已經能把流量轉過去：EndpointSlice 和 kube-proxy 的規則要再晚一點才更新。第一版 labkit 只等 Pod Ready，K8s 第 1 次的兩輪各在第 1 秒有 7 個 `Connection refused`；之後 labkit 改成等 EndpointSlice 出現並實際從叢集內打通 Service 才開始壓測。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 平台 compose / K8s × `AsyncPostsUser` / `SyncPostsUser`；ABBA 順序（compose → K8s → K8s → compose），讓 VM 的狀態漂移平均分到兩邊（8 輪） |
| 攻擊 | 200 users、`/{async,sync}/posts?delay_ms=50`、`FastHttpUser`、`constant(0)` |
| 靶機（compose） | cpuset 2 核（`2,3`）、記憶體上限 256 MiB |
| 靶機（K8s） | 1 Pod、`limits.cpu: 2`（CFS 配額，可跑在任何核心）、記憶體上限 256Mi、ClusterIP Service |
| 共同 | 同一顆 image `loadtest-app:stage2`、1 個 uvicorn worker、`DB_POOL_SIZE=50`、`THREADPOOL_SIZE=40`、PostgreSQL 17 `max_connections=200` |
| 每輪 | 重新部署 DB 與 app、2 秒內 spawn 完、跑 30 秒 |

## 數據與圖

| run | RPS | p50 / p95 | 失敗 | 靶機 CPU（整輪平均） |
| --- | --- | --- | --- | --- |
| compose async 第 1 次 | 552.3 | 350 / 420 ms | 0 | 88% |
| compose sync 第 1 次 | 404.8 | 480 / 590 ms | 0 | 85% |
| K8s async 第 1 次 | 479.0 | 380 / 490 ms | 7 / 13,911 | 81% |
| K8s sync 第 1 次 | 372.1 | 490 / 600 ms | 7 / 10,810 | 90% |
| K8s async 第 2 次 | 524.3 | 370 / 480 ms | 0 | 88% |
| K8s sync 第 2 次 | 358.0 | 550 / 710 ms | 0 | 103% |
| compose async 第 2 次 | 514.9 | 380 / 450 ms | 0 | 93% |
| compose sync 第 2 次 | 372.3 | 520 / 680 ms | 0 | 91% |

（`results/*/locust_stats.csv`、`resources.csv`；DB CPU 9–11%、Locust CPU 5–6%；2026-12-17。）

![compose 與 K8s 的 RPS、p50、p95：兩次平均 K8s 低 6%，但同平台兩次之間的差距一樣大](figures/compose_vs_k8s.png)

![靶機與 DB 的 CPU：兩個平台的靶機都在 81–103%、DB 9–11%](figures/cpu.png)

## 結論

- 兩次平均：async 534 → 502 RPS（−6%），sync 389 → 365 RPS（−6%）。
- 但同一個平台重複一次的差距一樣大：compose async 552 vs 515、K8s async 479 vs 524。第 2 次那組 K8s async 反而比 compose 高。這次的數據分不出「搬上 K8s 的成本」和「跑兩次的雜訊」。
- 兩個平台的靶機 CPU 都在 81–103% 之間：瓶頸還是同一條 event loop（async）或同一個 GIL（sync），Service 轉發與 CFS 配額沒有換掉瓶頸。
- 所以後面所有 B、C lab 都以這個 K8s 單 Pod 為基準。sync 的 103%（K8s 第 2 次）來自 limit 2 讓多條 thread 偶爾同時跑；為什麼 limit 2 也只用到 1 核出頭，見 [B2](../b2_resources/)。

## 限制

- 每個組合只跑兩次、每次 30 秒，「−6%」落在重複變異之內。
- K8s 第 1 次的兩輪各有 7 個 `Connection refused`，都在開始後 1 秒內，原因是 Service 的 endpoint 還沒就緒（見上面「這一步的 YAML」）。labkit 修正之後沒有重跑 B1，這兩輪的 RPS 被這 1 秒影響的程度沒有另外量。
- compose 用 cpuset 綁核心，K8s 用 CFS 配額不綁核心；K8s 的 Pod 可能跑到 Locust 的核心上。Locust CPU 5–6%，這次沒有互搶的跡象。
- K8s 版的 Service 多一跳（kube-proxy 的 iptables 轉發），本 lab 沒有把它的成本單獨拆出來。
