# C2　Pod 數 × pool 撞上 `max_connections` 之後怎麼辦？

> 章節：[第 4 章　水平擴展](../../course/04-scale-out.md)　｜　上一個：[C1 replicas](../c1_replicas/)　｜　下一個：[C3 HPA](../c3_hpa/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#c2)

## 問題

[C1](../c1_replicas/) 的連線預算讓 pool 20 時最多只能有 4 個 Pod（含換版多出的 1 個）。PgBouncer 夾在 app 與 PostgreSQL 中間做連線池，它解掉什麼？當每個交易真的佔住連線（`pg_sleep`、慢查詢）時，它還幫得上忙嗎？

## 怎麼跑

```bash
uv run python -m labkit run  c2_pgbouncer           # 13 輪：Q、S 兩組各跑兩次，加 1 輪 noprep
uv run python -m labkit plot c2_pgbouncer
uv run python -m labkit run  c2_pgbouncer --smoke
```

手動：

```bash
# 前置（一次）：OrbStack 設定裡打開 Kubernetes（本課程用 10 vCPU / 8 GB），再 build 靶機 image
docker compose build app                    # loadtest-app:stage2；manifest 用 imagePullPolicy: Never，只認本機 image
docker compose down -v                      # compose 的靶機先關掉，兩邊不能同時吃 CPU
k() { kubectl --context orbstack "$@"; }
M=labs/c2_pgbouncer/manifests
k apply -f $M/namespace.yaml && k apply -f $M/secret.yaml -f $M/db.yaml
k -n loadtest rollout status deploy/db               # Pod Ready（PG 跑完 init.sql）
until k -n loadtest exec deploy/db -c postgres -- pg_isready -q -h db -U app -d social; do sleep 1; done   # 走 Service 也連得到，app 才不會一啟動就連不上
k apply -f $M/pgbouncer.yaml && k -n loadtest rollout status deploy/pgbouncer
k apply -f $M/app.yaml && k -n loadtest rollout status deploy/app
docker compose run --rm --no-deps -e DELAY_MS=100 locust -f /mnt/labs/c2_pgbouncer/locustfile.py FeedUser \
  --host http://app.loadtest.svc.cluster.local:8000 --headless -u 400 -r 200 -t 30s
# PgBouncer 的管理介面：cl_waiting = 在 PgBouncer 裡排隊、等 server 連線的 client
k -n loadtest exec deploy/db -c postgres -- env PGPASSWORD=app psql -h pgbouncer -U app -d pgbouncer -c "SHOW POOLS"
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/c1_replicas/manifests labs/c2_pgbouncer/manifests
```

| 新增 | 為什麼 |
| --- | --- |
| `pgbouncer.yaml`：Deployment + Service | `edoburu/pgbouncer:v1.26.1-p0`（PgBouncer 1.26.1），設定全部用 env |
| `POOL_MODE: transaction` | 預設是 session（client 斷線才歸還 server 連線，等於沒有多工）。transaction：交易結束就把 server 連線收回 |
| `DEFAULT_POOL_SIZE: "20"` | 每組 (user, database) 最多幾條 server 連線，也就是 PostgreSQL 實際看到的連線數（預設 20） |
| `MAX_CLIENT_CONN: "1000"` | 預設 100：所有 Pod 的 pool 加起來不能超過它 |
| `MAX_PREPARED_STATEMENTS: "200"` | 1.24 起的預設值，寫出來；見下面「prepared statement」 |
| `AUTH_TYPE: scram-sha-256` | PostgreSQL 17 預設用 SCRAM 存密碼 |
| `enableServiceLinks: false`、`DB_PORT: "5432"` | 實際踩到的坑，見下面 |
| `app.yaml`：`DATABASE_URL` 改成 `@pgbouncer:5432` | SQL 和 driver 都不用改 |

連線預算變成兩段：

```
app → PgBouncer：(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ MAX_CLIENT_CONN
                 (4 + 1) × 1 × 2 × (20 + 0) = 200 ≤ 1000
PgBouncer → PG： DEFAULT_POOL_SIZE ≤ max_connections − 保留連線
                 20 ≤ 200
```

### 踩到的坑：Service 自動注入的 env

第一次部署時，app 全部起不來，log 是 `FATAL: no such database: social`，PgBouncer 的 log 是 `ERROR invalid port: tcp://192.168.194.240:5432`。原因：K8s 預設替 namespace 裡每個 Service 注入一組 env，Service `db` 會變成 `DB_PORT=tcp://<ClusterIP>:5432`；而這顆 image 正好用 `DB_PORT` 當 PostgreSQL 的 port。修法是 Pod 加 `enableServiceLinks: false`，並明寫 `DB_PORT: "5432"`。

## 實驗設計

| | 設定 |
| --- | --- |
| 共同 | 4 Pod × 1 worker、limit 1 核、400 users（每 Pod 100）、`FastHttpUser`、`constant(0)`、`/async/posts`、每輪 30 秒；整組跑兩次，第 2 次倒序 |
| Q 組（交易很短） | `delay_ms=0`：直連 pool 20／PgBouncer(20) pool 20／PgBouncer(20) pool 50（直連需要 4 × 2 × 50 = 400 條，放不下） |
| S 組（連線被佔住） | `delay_ms=100`（每個交易 `pg_sleep` 100 ms）：直連 pool 20／PgBouncer(20) pool 20／PgBouncer(80) pool 20 |
| noprep | 同 Q 組 PgBouncer(20) pool 20，但 `MAX_PREPARED_STATEMENTS=0`；只跑一次 |
| 記錄 | 每 2 秒 `pg_stat_activity`（PostgreSQL 看到幾條 client 連線）與 PgBouncer `SHOW POOLS`（`cl_waiting`、`sv_active`、`maxwait`） |

括號裡的數字是 PgBouncer 的 `DEFAULT_POOL_SIZE`。直連時每個 Pod 有 2 個 engine × 20 = 40 條連線，但 `/async/*` 只用 async engine 的 20 條，4 個 Pod 共 80 條在做事。

## 數據與圖

| 組 | 設定 | RPS（兩次） | p95（兩次） | PG 看到的連線（峰值） | PgBouncer 排隊的 client（平均） | 靶機 CPU（4 Pod 加總） | PgBouncer CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q | 直連 pool 20 | 2,345、2,387 | 210、200 ms | 160 | — | 376%、380% | — |
| Q | PgBouncer(20) pool 20 | 2,346、2,337 | 220、220 ms | 20 | 47、47 | 350%、350% | 18%、19% |
| Q | PgBouncer(20) pool 50 | 2,115、2,159 | 230、230 ms | 20 | 150、151 | 330%、335% | 16%、16% |
| Q | PgBouncer(20)、prepared statement 追蹤關掉 | 2,312 | 220 ms | 20 | 46 | 342% | 19% |
| S | 直連 pool 20 | 714、710 | 660、690 ms | 160 | — | 133%、129% | — |
| S | PgBouncer(20) pool 20 | 186、188 | 2,300、2,400 ms | 20 | 55、56 | 57%、59% | 3%、3% |
| S | PgBouncer(80) pool 20 | 729、728 | 640、630 ms | 80 | 0、0 | 142%、142% | 7%、7% |

（`results/*/locust_stats.csv`、`pg_conns.csv`、`pgbouncer.csv`、`resources.csv`；全部 0 失敗；2026-12-17。PgBouncer 裡等最久的 client（`maxwait`）：Q pool 20 時 0.04–0.05 秒、Q pool 50 時 0.11–0.12 秒、S PgBouncer(20) 時 0.31–0.36 秒。）

![交易很短時：直連 2,366、PgBouncer 2,341 RPS，PostgreSQL 看到的連線從 160 條降到 20 條；pool 50 經過 PgBouncer 也能跑，RPS 2,137](figures/short_tx.png)

![連線被佔住時：PgBouncer(20) 只剩 187 RPS、p95 2.3–2.4 秒；server 連線開到 80 才回到和直連一樣的 728 RPS](figures/held_tx.png)

## 結論

- **交易很短時，PgBouncer 用 20 條連線做完直連 160 條的事。** RPS 2,366 → 2,341（兩次平均），PostgreSQL 看到的連線從 160 降到 20。平均有 47 個 client 在 PgBouncer 裡排隊，但每個只等 0.05 秒以內，因為每個交易幾毫秒就結束。
- **pool 50 經過 PgBouncer 也能跑。** 直連需要 400 條，超過 `max_connections` 200；經過 PgBouncer 後 PostgreSQL 仍然只看到 20 條，0 失敗。RPS 比 pool 20 低 9%（2,137 vs 2,341），排隊的 client 從 47 增加到 150；這 9% 的組成沒有拆解。
- **連線真的被佔住時，PgBouncer 加不了吞吐量。** 每個交易佔住 server 連線 100 ms，PgBouncer(20) 同時只能跑 20 個交易：187 RPS、p95 2.3–2.4 秒。用 Little's Law 反推每個交易佔用的時間：20 ÷ 187 = 107 ms。server 連線開到 80，才回到直連的 728 RPS（直連也是 80 條 async 連線在做事）。需要的 server 連線數 = RPS × 每次佔用時間，這個數字 PgBouncer 改變不了，只能讓它不被「閒著的連線」佔掉。
- **PgBouncer 拿回的是閒置的預算。** 直連時 PostgreSQL 看到 160 條，其中 sync engine 的 80 條在 `/async/*` 流量下一直閒著，換版時多出的 Pod 也要再預熱一份。經過 PgBouncer 後，這些都只是便宜的 client 連線；`max_connections` 只要容納「真的同時在跑的交易」。
- PgBouncer 本身很輕：Q 組 2,100–2,400 RPS 時 CPU 16–19%（limit 1 核）。

### prepared statement

psycopg 3 會把「在同一條連線上執行超過 `prepare_threshold`（預設 5）次」的 SQL 改成 prepared statement。transaction pooling 下，下一個交易可能拿到另一條 server 連線，上面沒有這個 statement，會出現 `prepared statement "_pg3_0" does not exist`。官方文件的條件是：psycopg ≥ 3.2、PgBouncer ≥ 1.22、`max_prepared_statements` > 0、libpq ≥ 17（PgBouncer 1.21 起追蹤協定層的 prepared statement，1.24 起 `max_prepared_statements` 預設 200）。本專案是 psycopg 3.3.4、libpq 18、PgBouncer 1.26.1。

想用 noprep 那輪（`MAX_PREPARED_STATEMENTS=0`）看到錯誤，結果 **0 錯誤、2,312 RPS**。原因用 [`prepare_probe.py`](prepare_probe.py) 在 Pod 裡直接看 psycopg 的計數器（輸出在 `results/prepare_probe.txt`）：

| 情境 | psycopg 有沒有 prepare | PostgreSQL 上的 prepared statement |
| --- | --- | --- |
| 借連線 → 執行 1 次 → 還，重複 10 次（= 每個 HTTP 請求） | 沒有，計數 0 | 無 |
| 同一次借用、同一個交易裡執行 8 次 | 有 | 直連：`_pg3_0`；經過 PgBouncer：`PGBOUNCER_3`（PgBouncer 改名追蹤） |

SQLAlchemy 每次把連線還回 pool 都會呼叫 rollback。psycopg 只有在交易還開著時才真的送出 ROLLBACK，並清掉 prepared statement 的狀態與計數；連線已經閒置（請求裡 commit 過）時直接返回，計數保留。C2 的流量只有唯讀的 `/async/posts`，每個請求同一句 SQL 只執行一次，還連線時計數歸零，所以永遠到不了 5 次。

會用到 prepared statement 的情況有兩種：一個交易裡同一句 SQL 跑超過 5 次（迴圈裡查詢、批次處理），或有 commit 的請求（例如 `POST /async/message`）在同一條 pooled 連線上累積超過 5 次。後者是依 psycopg 3.3.4 的原始碼（`_rollback_gen`、`_commit_gen`）推得，**未實測**。這兩種情況下 `MAX_PREPARED_STATEMENTS` 都必須 > 0。

## 限制

- 每個設定跑兩次（noprep 一次）、每次 30 秒。
- 「PG 看到的連線」來自每 2 秒一次的 `pg_stat_activity`；PgBouncer 的 `SHOW POOLS` 也是每 2 秒一次。
- `MAX_PREPARED_STATEMENTS=0` 時會出錯的情境（一個交易裡同一句 SQL 超過 5 次、交易之間換到不同 server 連線）沒有實測。
- PgBouncer 是單執行緒，limit 1 核；這次最高 19%，它變成瓶頸的點沒有量。
