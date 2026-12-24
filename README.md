# One FastAPI service, from working to scaling: sync vs async, async's limits, and Kubernetes

A load-testing course for engineers who are starting to scale a backend. It measures, instead of assuming,
three things: where `def` and `async def` actually differ in FastAPI, what an async service runs out of,
and what changes, and where the bottleneck moves, once the same service runs as several Pods on Kubernetes.
Both code paths use the same driver (psycopg 3), the same SQLAlchemy `QueuePool` and a real PostgreSQL.
Locust drives the load from CPU-pinned Docker Compose containers, then against a local Kubernetes cluster (OrbStack).

**[Course homepage with videos, an event-loop simulator and a connection-budget calculator](https://tylerastro.github.io/sync-async-k8s-path/)** · The course text is in Traditional Chinese (中文說明在[下方](#這門課給誰)).

**[Interactive playground](https://tylerastro.github.io/sync-async-k8s-path/play/)**: drag load curves, handler code and Pods in a simulator calibrated against the labs, then compare with the measured numbers ([how it works](play/README.md)).

### Results

Every number comes from the raw Locust CSVs and resource samples kept in `labs/<lab>/results/`.
Phase A ran on Docker Compose on 2026-10-02; phases B and C ran on OrbStack Kubernetes on 2026-12-17.
Numbers from different phases are not compared with each other.

| Lab | Result |
| --- | --- |
| [A2](labs/a2_attacker_bottleneck/) Is the load generator the bottleneck? | `HttpUser`: 4,829 RPS with Locust at 100% CPU and the target at 23%, so the number measures Locust. `FastHttpUser`: 20,349 RPS against the same target (4.2×) |
| [A3](labs/a3_event_loop/) One blocking call | `time.sleep(1)` inside `async def`, 20 concurrent users: 0.99 RPS. An unrelated `/healthz` probe got 4 timeouts out of 5 requests while CPU sat at 2.6% |
| [A6](labs/a6_threadpool/) Threadpool 40 → 160 (200 concurrent, pool 100) | sync 265 → 478 RPS and **matches async (479)**. Both hit the same ceiling of about one CPU core per process |
| [A7](labs/a7_orm_cost/) Cost of the ORM (100 concurrent) | Same query, rows mapped to ORM objects instead of dicts: async per-request CPU 0.61 → 1.83 ms, RPS 806 → 379. Async's lead over sync shrinks from 2.29× to 1.30× |
| [A8](labs/a8_step_load/) Single instance, 10 → 5,000 users, 256 MiB | p95 passes 1 s at 1,000 users (sync) vs 1,800 (async). sync's container disappeared at t≈205 s with memory at the limit (OOM suspected, not confirmed); async survived with p95 up to 31 s and 631 HTTP 500s |
| [B2](labs/b2_resources/) CPU limit 1 → 2 cores, one worker | async 519 → 516 RPS; the process used only 0.78–0.79 cores at a 2-core limit. A bigger Pod does not buy throughput |
| [B4](labs/b4_rollout/) Rolling out a new version under load | RollingUpdate + preStop: 0 failed requests. Recreate: 253 failures and 61 s of client-visible outage, although there was no Ready Pod for only 6 s (clients waited for their 60 s timeout). Pool 50 with maxSurge 1 exceeded `max_connections` and the rollout never finished |
| [C1](labs/c1_replicas/) 1 → 4 Pods, 1 worker and 1 core each | 517 → 1,952 RPS, 94% of linear. 1 Pod × 4 workers: 1,913 RPS, same throughput; the differences are connections per rollout unit, memory and failure isolation |
| [C2](labs/c2_pgbouncer/) PgBouncer, 4 Pods | Short transactions: 2,366 → 2,341 RPS while PostgreSQL connections drop from 160 to 20. Transactions holding a connection for 100 ms: 20 server connections give 187 RPS; 80 bring it back to 728 |
| [C3](labs/c3_hpa/) HPA under the A8-style step load, 3,000 users | One Pod: 302 RPS, p95 16 s. HPA (1 → 2 Pods): 637 RPS, p95 13 s. Four Pods from the start: 1,439 RPS, p95 150 ms, 0 failures. New Pods were Ready in 2–6 s, but existing keep-alive connections stayed on the old Pod. With pool 5, CPU stayed at 20–25% and HPA never scaled |

**Stack** · FastAPI · SQLAlchemy 2 (sync and async engines) · psycopg 3 · PostgreSQL 17 · PgBouncer · Locust · Docker Compose with `cpuset` isolation · Kubernetes (OrbStack)

---

## 這門課給誰

寫過 FastAPI、Django 這類後端，服務開始變慢或準備擴展，但還沒做過壓測、沒碰過或只碰過一點 Kubernetes 的工程師。

讀完要能做到：

- 對自己的服務量出瓶頸，並確定量到的是服務，不是壓測工具
- 判斷該改 async、調 threadpool 或連線池，還是加 Pod
- 算出連線預算，寫出能安全擴展、換版不會卡死的 YAML

## 主線

一台 FastAPI，從能用到能擴展：

1. **sync vs async 差在哪。** async 省的是等待的成本，不是執行的速度；thread 夠多時 sync 也追得上。
2. **async 撐不住的時候，是撐不住什麼。** 連線池、event loop 的那一顆 CPU、整個實例的記憶體與排隊。調到最後都是同一件事：一個 Python process 大約只能用一顆核心。
3. **Kubernetes 怎麼接手、接手後新的瓶頸在哪。** 加 process 才加得到吞吐；資料庫的 `max_connections`、換版時多出的 Pod、以連線為單位的負載平衡、只看 CPU 平均的 HPA，是加 Pod 之後新的牆。

第 0 章先校準量測工具，第 5 章是還沒做的觀測與雲端路線圖。

## 章節

課程本文在 [`course/`](course/)，從第 0 章依序讀。每章都有一支影片（無聲動畫加繁體中文字幕，旁白之後補上）與照著念的講稿。課程地圖與 lab 的前置關係在 [CURRICULUM.md](CURRICULUM.md)。

| 章 | 要回答的問題 | 影片 | lab |
| --- | --- | --- | --- |
| [0　先學會量](course/00-measure.md) | 量到的是靶機，還是 Locust？ | [影片](videos/ch00/ch00.mp4)・[講稿](videos/ch00/script.md) | [A1](labs/a1_locust_basics/)、[A2](labs/a2_attacker_bottleneck/) |
| [1　sync vs async 到底差在哪](course/01-sync-vs-async.md) | 把 `def` 改成 `async def`，服務會變快嗎？ | [影片](videos/ch01/ch01.mp4)・[講稿](videos/ch01/script.md) | [A3](labs/a3_event_loop/)、[A4](labs/a4_sync_vs_async_db/)、[A6](labs/a6_threadpool/) |
| [2　async 撐不住的時候](course/02-async-limits.md) | async 停在某個數字不動，卡住它的是什麼？ | [影片](videos/ch02/ch02.mp4)・[講稿](videos/ch02/script.md) | [A5](labs/a5_pool_starvation/)、[A7](labs/a7_orm_cost/)、[A8](labs/a8_step_load/) |
| [3　搬上 Kubernetes](course/03-kubernetes.md) | 同一顆 image 搬上 K8s，什麼變了、什麼沒變？ | [影片](videos/ch03/ch03.mp4)・[講稿](videos/ch03/script.md) | [B1](labs/b1_first_deploy/)、[B2](labs/b2_resources/)、[B3](labs/b3_probes/)、[B4](labs/b4_rollout/) |
| [4　水平擴展](course/04-scale-out.md) | 加 Pod 之後瓶頸去了哪？ | [影片](videos/ch04/ch04.mp4)・[講稿](videos/ch04/script.md) | [C1](labs/c1_replicas/)、[C2](labs/c2_pgbouncer/)、[C3](labs/c3_hpa/) |
| [5　接下來：觀測、雲端](course/05-next.md) | 前面哪些結論還只是推論？ | 無 | 未實作 |

## 快速開始

1. **準備環境。** 裝 [uv](https://docs.astral.sh/uv/) 與 OrbStack（或 Docker Desktop），把 Linux VM 調到 10 顆 vCPU（原因見下方「環境需求」）。

   ```bash
   docker info | grep CPUs      # 要看到 10
   ```

2. **起服務。** 資料庫、靶機（FastAPI，port 8000）、Locust 的 Web UI（port 8089）一次起來。

   ```bash
   docker compose up -d --build --wait
   open http://localhost:8089
   ```

3. **打第一輪。** 換到第 1 章的 lab，在 Web UI 勾選 User class 開打，另開一個 terminal 同時看兩邊的資源。

   ```bash
   LAB=a3_event_loop docker compose up -d locust
   docker stats
   ```

本機開發模式、環境變數、端點、兩個 SQLAlchemy engine 的設計、專案結構與常見坑，都在 [`course/reference.md`](course/reference.md)。

## 怎麼重現數據

每個 lab 的 `experiment.py` 定義要跑哪幾輪，[labkit](labkit/) 負責跑與出圖：每輪重置資料庫、把旋鈕帶進每一個指令、背景採樣所有容器的 CPU 與記憶體。

```bash
uv run python -m labkit run  a5_pool_starvation           # 跑完一個 lab 的所有輪次
uv run python -m labkit plot a5_pool_starvation           # results/ → figures/*.png
uv run python -m labkit run  a5_pool_starvation --smoke   # 每輪縮成幾秒，只驗證流程
uv run python -m labkit run  all                          # 依序跑完 A1–A8 並出圖
```

B、C 系列要先在 OrbStack 打開 Kubernetes，一次跑一個 lab（labkit 會自動部署、驗證旋鈕、每秒記錄 Pod 狀態）；C3 還要先裝 metrics-server，步驟在 [`k8s/README.md`](k8s/README.md)。所有 `kubectl` 指令都帶 `--context orbstack`。

```bash
uv run python -m labkit run  b1_first_deploy
uv run python -m labkit plot b1_first_deploy
```

每一輪的原始輸出在 `labs/<lab>/results/<run_id>/`（Locust 的 CSV 與 HTML 報表、資源採樣、`run.json`），檔案格式見 [reference](course/reference.md#labkit跑-lab出圖)。重跑的數字會和 repo 裡的有些差距，看的是趨勢與比例；每個 lab 的 README 都寫了重複量測的變異與限制。

影片也是從 `results/` 讀數字算出來的，產線與配音方式見 [`videos/README.md`](videos/README.md)。

## 環境需求

| 項目 | 需求 | 用在哪裡 |
| --- | --- | --- |
| Docker VM | 10 vCPU。`compose.yaml` 用 cpuset 把 db 鎖在 0–1、靶機 2–3、Locust 4–7；VM 少於 10 顆時容器起不來，要自己縮小各組 cpuset | 階段 A、以及 B、C 的 Locust 容器 |
| Kubernetes | OrbStack 內建的 Kubernetes，VM 設 10 vCPU／8 GB，kubectl context `orbstack` | 階段 B、C |
| Python | 3.13，用 `uv` 管理（`uv sync`） | labkit、影片產線 |
| 影片產線（選用） | 系統的 Google Chrome、ffmpeg（`brew install ffmpeg`），`uv run --group video ...` | 重新算圖或配音 |

macOS 上 cpuset 的編號是 Docker／OrbStack Linux VM 的 vCPU，不是 Mac 的實體核心；隔離攻擊機與靶機的理由見[第 0 章](course/00-measure.md#為什麼要把攻擊機和靶機隔開)。

## 更多

- [課程地圖與 lab 前置關係](CURRICULUM.md)
- [lab 索引](labs/README.md)
- [參考：環境變數、端點、專案結構、常見坑](course/reference.md)
- [k8s/：課程走完的最終部署與 runbook](k8s/README.md)
- [影片與配音](videos/README.md)

授權：[MIT](LICENSE)
