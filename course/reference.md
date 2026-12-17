# 參考資料

環境變數、端點、兩個 SQLAlchemy engine、labkit、專案結構、常見坑。章節裡提到「見 reference」的細節都在這裡。

- [快速開始](#快速開始)
- [環境變數](#環境變數)
- [端點](#端點)
- [兩個 SQLAlchemy engine](#兩個-sqlalchemy-engine)
- [labkit：跑 lab、出圖](#labkit跑-lab出圖)
- [專案結構](#專案結構)
- [常見坑](#常見坑)

## 快速開始

### 容器模式（壓測用）

```bash
docker compose up -d --build --wait   # db + 靶機（:8000）+ Locust Web UI（:8089）
open http://localhost:8089            # Web UI，--class-picker 可勾選 User class
docker stats                          # 另開一個 terminal，同時看攻擊機與靶機的資源
```

三個容器用 `cpuset` 鎖在不同核心（db 0–1、靶機 2–3、攻擊機 4–7）並各有記憶體上限，理由見[第 0 章](00-measure.md#為什麼要把攻擊機和靶機隔開)。

換 lab 的 Locust 腳本、或一次性跑 headless：

```bash
LAB=a4_sync_vs_async_db docker compose up -d locust

docker compose run --rm locust \
  -f /mnt/labs/a1_locust_basics/locustfile.py --host http://app:8000 \
  --headless -u 50 -r 10 -t 60s
```

### 本機模式（開發用）

```bash
docker compose up -d --wait db   # 只起 PostgreSQL（host port 5433）
uv sync
uv run main.py                   # http://127.0.0.1:8000，hot-reload
```

本機壓測時關掉 reload、固定 1 個 worker、關掉 access log：

```bash
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1 --no-access-log
```

本機模式下攻擊機和靶機搶同一組 CPU，只適合開發與試跑，正式數字一律用容器模式（[A2](../labs/a2_attacker_bottleneck/) 的教訓）。互動式 API 文件在 `http://127.0.0.1:8000/docs`。

## 環境變數

### 靶機

| 變數 | 預設 | 用途 |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://app:app@localhost:5433/social` | PostgreSQL 連線字串，程式會自動補上 `+psycopg` driver。容器模式由 `compose.yaml` 指到 `db:5432` |
| `DB_POOL_SIZE` | `5` | 兩個 engine 各自的 `pool_size`（搭配 `max_overflow=0`，池子大小固定）。A5 的旋鈕 |
| `THREADPOOL_SIZE` | `40` | `def` 端點的 threadpool 大小（anyio 預設 40），在 `app/main.py` 的 lifespan 設定。A6 的旋鈕。`run_in_threadpool`、`anyio.to_thread.run_sync` 也用這個池子；`asyncio.to_thread` 不用，它走 event loop 的預設 executor |

### compose

| 變數 | 預設 | 用途 |
| --- | --- | --- |
| `LAB` | `a1_locust_basics` | Locust 容器載入哪個 lab 的 `locustfile.py`，值是 `labs/` 底下的資料夾名 |
| `DB_POOL_SIZE`、`THREADPOOL_SIZE` | `5`、`40` | 傳給靶機容器。**要用 `export`**，見[常見坑](#常見坑) |

### Locust 腳本（以 `-e` 傳給 `docker compose run`）

| 變數 | 預設 | 用在 | 用途 |
| --- | --- | --- | --- |
| `WAIT_MIN_S`、`WAIT_MAX_S` | `1`、`3` | A1 | `wait_time = between(min, max)` |
| `DELAY_MS` | A1／A4／A6／A7／A8：`100`；A5：`50` | A1、A4–A8 | `/posts` 的 `pg_sleep` 毫秒數 |
| `SLEEP_SECONDS` | `1` | A3 | 實驗 A／B 的 sleep 秒數 |
| `FIB_N` | `30` | A3 | 實驗 C 的 `fib(n)` |
| `PROBE_INTERVAL_S`、`PROBE_TIMEOUT_S` | `0.5`、`5` | A3 | `/healthz` 探針的間隔與逾時 |
| `MODE`、`LAYER` | `async`、`orm` | A7 | 打 `/orm-cost/{MODE}/{LAYER}` |
| `STEP_SECONDS` | `120`（labkit 用 `60`） | A8 | 階梯每一階的秒數 |
| `LAB_SMOKE` | 未設定 | A8 | 設成 `1` 時階梯縮成 5 → 10 users、每階 3 秒 |

## 端點

### 業務端點（A4 的 router，A1、A5、A6、A8 共用）

sync 和 async 各一份，用 prefix 分開。`/docs` 會依 tag 分成 sync、async 兩組。

| sync（`def` ＋ threadpool ＋ sync engine） | async（`async def` ＋ event loop ＋ async engine） | 說明 |
| --- | --- | --- |
| `GET /sync/users` | `GET /async/users` | 50 筆使用者 |
| `GET /sync/posts?delay_ms=` | `GET /async/posts?delay_ms=` | 先 `pg_sleep(delay_ms)`（0–5000，預設 100）佔住連線，再撈 200 筆貼文 |
| `POST /sync/message` | `POST /async/message` | 寫入一筆 message |

### event loop 實驗（A3 的 router，不碰資料庫）

| 實驗 | 端點 | 內容 |
| --- | --- | --- |
| A | `GET /experiments/sync-sleep?seconds=1` | `async def` 裡呼叫 `time.sleep`，卡住 event loop |
| B | `GET /experiments/async-sleep?seconds=1` | `await asyncio.sleep`，event loop 照常服務其他請求 |
| C | `GET /experiments/cpu?n=30` | 遞迴 `fib(n)`，CPU bound |

### 資料存取層對照（A7 的 router）

`GET /orm-cost/{sync,async}/{raw,core,orm}?delay_ms=`：六個端點送出同一句 SQL、用同一個連線池、回傳逐 byte 相同的 JSON，只差在 row 轉成 `dict`（raw）、`RowMapping`（core）或 ORM 物件（orm）。

### 維運

| 端點 | 說明 |
| --- | --- |
| `GET /healthz` | liveness 用。不碰資料庫。它是 `async def`，和業務請求共用同一條 event loop，所以 event loop 被卡住時它也會逾時（A3） |
| `GET /readyz` | readiness 用。真的對資料庫查一次 `SELECT 1` |

## 兩個 SQLAlchemy engine

[`app/db.py`](../app/db.py) 建了兩個 engine，都用 psycopg3 driver（`postgresql+psycopg://`）和 SQLAlchemy 的 QueuePool。driver 和連線池實作相同，唯一的差別是 `create_engine` 和 `create_async_engine`，所以兩條路徑的差異可以歸因給併發模型，而不是 driver。

| | sync engine | async engine |
| --- | --- | --- |
| 端點寫法 | `def`，FastAPI 丟進 threadpool | `async def`，跑在 event loop |
| 等資料庫時 | 佔住一條 thread | 掛起，event loop 去做別的 |
| 同時能等的請求 | min(threadpool, pool) | pool |
| ORM 轉換等 CPU 工作 | 分在多條 thread，受 GIL 限制一次一條 | 全部在 event loop 那一條 thread |
| 連線池等待逾時 | `pool_timeout` 預設 30 秒 | 同左 |

啟動時 lifespan 會先把兩個池子各借滿一次再還回去（預熱），壓測一開始池子就是滿的。兩個池子各開 `DB_POOL_SIZE` 條，所以資料庫要能接受 2 × `DB_POOL_SIZE` 條連線。

## labkit：跑 lab、出圖

```bash
uv run python -m labkit run  a5_pool_starvation           # 依 experiment.py 序列跑完所有輪次
uv run python -m labkit plot a5_pool_starvation           # results/ → figures/*.png
uv run python -m labkit run  a5_pool_starvation --smoke   # 每輪縮成幾秒，輸出到 .labruns/smoke/
uv run python -m labkit run  a5_pool_starvation --only sync_pool10   # 只跑指定輪次
uv run python -m labkit run  all                          # 依序跑完 A1–A8 並出圖
```

**`labkit run` 會先刪掉再重寫 `results/<run_id>/`**（`labkit/runner.py` 用 `shutil.rmtree`）。章節與 lab README 引用的就是這些原始數據，想保留舊結果，先把 `results/` 複製一份。

labkit 每一輪會：重建資料庫（`docker compose down -v` 再 `up`）、把 `DB_POOL_SIZE` 等旋鈕帶進每一個 compose 指令、用 `--no-deps` 啟動 Locust（不讓 compose 動到靶機）、開跑前後驗證靶機容器沒有被重建、背景每 2 秒左右採樣一次所有容器的 CPU 與記憶體。

每一輪的輸出在 `labs/<lab>/results/<run_id>/`：

| 檔案 | 內容 |
| --- | --- |
| `locust_stats.csv` | 整輪統計，每個端點一列加 Aggregated 列。`Requests/s` 是整輪平均，含爬升 |
| `locust_stats_history.csv` | 每秒一列的時間序列。有 `--csv-full-history` 時百分位數是最近約 10 秒的滑動值 |
| `locust_failures.csv`、`locust_exceptions.csv` | 失敗與例外，依種類分列 |
| `report.html` | Locust 內建的互動報表（不進版控，自己跑過才會有） |
| `resources.csv` | `t_s, container, role, cpu_pct, mem_mib, mem_limit_mib`；CPU 100% = 一顆核心；role 是 app／db／locust／other |
| `run.json` | 這輪的完整設定、開始與結束時間、git SHA、VM 的 CPU 數、cpuset、不屬於本專案的容器、警告 |
| `locust.log` | Locust 的 console 輸出 |

圖上的「靶機 CPU」預設是 `resources.csv` 的整輪平均（含開頭爬升的幾秒）。章節裡判斷「是否用滿一顆核心」時，另外引用去掉前 5 秒與最後 2 秒的穩態平均，並註明。

## 專案結構

```
README.md                 # 專案入口（英文摘要與結果表）
CURRICULUM.md             # 課程地圖
index.html                # 互動式介紹頁（event loop 模擬器）
course/                   # 課程本文：一章一個檔案，給人從頭讀到尾
├── 00-measure.md         #   第 0 章 先學會量（A1、A2）
├── 01-sync-vs-async.md   #   第 1 章 sync vs async（A3、A4、A6）
├── 02-async-limits.md    #   第 2 章 async 撐不住什麼（A5、A7、A8）
├── 03-kubernetes.md      #   第 3 章 搬上 Kubernetes（B1–B4）
├── 04-scale-out.md       #   第 4 章 水平擴展（C1–C3）
├── 05-next.md            #   第 5 章 路線圖：觀測、雲端（尚未實作）
└── reference.md          #   本頁
videos/                   # 每章一個資料夾（ch00–ch04）：無聲動畫 MP4、逐段講稿 script.md、字幕檔、合成腳本
labs/                     # 一個 lab 一個資料夾，索引見 labs/README.md
├── a1_locust_basics/ … a8_step_load/      # 階段 A：Docker Compose
├── b1_first_deploy/ … b4_rollout/         # 階段 B：上 Kubernetes（另有 manifests/）
├── c1_replicas/ … c3_hpa/                 # 階段 C：水平擴展（另有 manifests/）
└── phase_a_report.html                    # 階段 A 的結果報表
labkit/                   # 跑 lab 與出圖的工具（runner、資源採樣、標準圖）；只在 host 用，不進靶機 image
app/                      # 靶機本體，所有 lab 共用
├── main.py               #   組裝各 lab 的 router；lifespan 設 threadpool、預熱連線池；/healthz、/readyz
├── db.py                 #   sync 與 async 兩個 SQLAlchemy engine
├── models.py             #   ORM models
└── schemas.py            #   Pydantic models（API 契約）
db/init.sql               # schema 與種子資料（50 users、200 posts）
compose.yaml              # db、靶機、Locust 三個容器；cpuset 與記憶體上限
Dockerfile                # 靶機 image（multi-stage，uv 安裝依賴）
k8s/                      # 本機 OrbStack Kubernetes 的部署 YAML 與 runbook
main.py                   # 本機開發用入口
```

每個 lab 資料夾的結構：

```
labs/<lab>/
├── README.md        # 問題、怎麼跑、實驗設計、數據與圖、結論、限制
├── locustfile.py    # 攻擊腳本；docstring 是手動跑的 runbook
├── experiment.py    # 要跑哪幾輪（labkit.spec.Experiment）
├── plot.py          # 出哪幾張圖
├── router.py        # （選配）這個 lab 專屬的端點，由 app/main.py 掛上
├── manifests/       # （B、C）到這一步為止的 Kubernetes YAML
├── results/         # 原始數據：每輪一個資料夾
└── figures/         # 產出的 PNG
```

## 常見坑

**`DB_POOL_SIZE` 只當指令前綴，下一個指令就看不到。** 每個 `docker compose` 指令都會重新讀 `compose.yaml` 的 `${DB_POOL_SIZE:-5}`。只寫在某一行前面的變數，下一行看不到，退回預設 5；compose 發現靶機設定「不一致」，就默默把它重建回 pool 5。這件事真的發生過：A5 第一版的四輪掃描全部打在 pool 5 上，證物留在 `labs/a5_pool_starvation/results/_archive_2026-06-05/a5_pool5_ACCIDENTAL_locust.txt`。手動跑一律 `export DB_POOL_SIZE=100`，跑完用 `docker compose exec app env | grep POOL` 確認。labkit 已經處理這件事。

**連線總數撞到 `max_connections`。** 兩個 engine 各開 `DB_POOL_SIZE` 條，所以 pool 100 時要 200 條；PostgreSQL 預設 `max_connections=100`，compose 調成 200。上了 Kubernetes 用這條公式，Pod 數要用換版當下的 replicas + maxSurge（第 3、4 章）：

```
(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線
```

本專案 `max_overflow=0`、engine 數 2。SQLAlchemy 的預設是 `pool_size=5, max_overflow=10`，一個池子最多 15 條。

**`--processes` 和 `--csv-full-history` 不相容。** Locust 開 `--processes N` 時加 `--csv-full-history`，worker 一啟動就結束。沒有 full history，`locust_stats_history.csv` 的百分位數是「開跑至今的累積值」，崩潰之後 p95 要很久才爬上去，時間軸上會看起來晚倒、倒得輕。需要百分位時間序列的 lab（A1、A3、A8）都用單一 process。

**`Requests/s` 含爬升時間。** `locust_stats.csv` 的 RPS 是整輪平均，30 秒的輪次約有 2 秒在爬升。看穩態要用 `locust_stats_history.csv`。

**Locust 的百分位數是近似值。** 回應時間分桶：100 ms 以下取整數、1 秒以下取到 10 ms、10 秒以下取到 100 ms、10 秒以上取到 1 秒。

**Locust 有任何失敗就回傳 exit code 1。** 不代表這一輪壞掉，要看 `run.json` 的 `warnings` 和失敗的種類。

**`HttpUser` 先撐不住。** 單一 process 的 `HttpUser` 在 A2 只打到 4,829 RPS（攻擊機 100%），`FastHttpUser` 打到 20,349。數字大的壓測一律用 `FastHttpUser`，並看攻擊機 CPU。

**`LoadTestShape` 會把人數分給所有被選中的 User class。** A8 的 locustfile 有 `SocialUser` 和 `SyncSocialUser`，不在指令列指定其中一個，就會 sync、async 各半混著打。

**cpuset 的編號是 VM 的 vCPU。** macOS 上 Docker／OrbStack 跑在 Linux VM 裡。先用 `docker info | grep CPUs` 確認 VM 有幾顆 vCPU；少於 10 顆時，`compose.yaml` 的 cpuset 要自己縮小，否則容器起不來。

**重置資料庫用 `down -v`。** PostgreSQL image 會建立匿名 volume。`docker compose down` 不加 `-v`，新容器還是會從 `init.sql` 重建資料，但每次都留下一個孤兒 volume。

**大量 users 時檔案描述子不夠。** 每個連線佔一個 fd。compose 已把兩個容器的 `nofile` 設成 10240；本機模式跑 A8 之前要先 `ulimit -n 10240`。

**`/healthz` 不碰資料庫，但不代表它不會慢。** 它和所有 `async def` 端點共用 event loop，event loop 被卡住時它一樣逾時（A3）。拿它當 liveness probe，第 3 章的 B3 會看到後果。

**compose 與 Kubernetes 共用同一個 image。** `compose.yaml` 把靶機 image 命名為 `loadtest-app:stage2`，`k8s/app.yaml` 用 `imagePullPolicy: Never` 直接取本機的同一個 image。改了程式要先 `docker compose build`，Kubernetes 才會拿到新版。

### Kubernetes

**OrbStack 的 Kubernetes 要先啟用。** Settings → Kubernetes 勾選，或 `orb config set k8s.enable true`。`kubectl config get-contexts` 要看到 `orbstack`；所有指令帶 `--context orbstack`，避免打到別的叢集。

**`ErrImageNeverPull`。** manifest 用 `imagePullPolicy: Never`，Pod 只會用本機已有的 image。先 `docker compose build app`。

**app 比 DB 先起來會重啟。** compose 的 `depends_on: service_healthy` 在 K8s 沒有對應；DB 的 readinessProbe 只擋 Service 的流量，不會讓 app 等。照順序 apply：先 DB、`kubectl rollout status deploy/db`，再 app；或加 initContainer。

**Pod Ready 不等於 Service 已經轉得過去。** EndpointSlice 與 kube-proxy 的規則晚一點才更新（B1 的 7 個 `Connection refused`）。壓測前要實際從叢集內打通 Service。

**改了 ConfigMap，Pod 不會自己拿到新值。** 用 env 注入的 ConfigMap 只在容器啟動時讀一次。改完要 `kubectl rollout restart deploy/app`。

**連線預算用換版當下的 Pod 數算。** 平常夠用，換版時多出 maxSurge 個 Pod 就可能超過（B4 pool 50 的 rollout 卡死）。

**exit code 0 的重啟要查 events。** 被 livenessProbe 重啟的容器，`lastState` 是 `exitCode 0`、`reason: Completed`，看起來像正常結束。`kubectl get events` 找 `failed liveness probe`（B3）。`OOMKilled`、exit code 137 則是超過記憶體 limit。

**`terminationGracePeriodSeconds` 包含 preStop。** 倒數從 Pod 開始刪除就開始，preStop 睡幾秒，SIGTERM 之後能收尾的時間就少幾秒。
