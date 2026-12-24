# A8　階梯加壓：10 → 100 → 1,000 → 5,000 users，sync 和 async 怎麼倒

> 章節：[第 2 章　async 撐不住的時候，是撐不住什麼](../../course/02-async-limits.md)　｜　上一個：[A7](../a7_orm_cost/)　｜　下一個：[B1 第一次部署](../b1_first_deploy/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a8)

## 問題

單一實例的崩潰點在哪？sync 和 async 誰先倒、怎麼倒？

## 怎麼跑

```bash
uv run python -m labkit run  a8_step_load           # 2 輪 × 約 4 分鐘
uv run python -m labkit plot a8_step_load
uv run python -m labkit run  a8_step_load --smoke   # LAB_SMOKE=1：階梯縮成 5 → 10 users、每階 3 秒
```

手動跑（sync 那輪先 `docker compose down -v` 重置，再把 `SocialUser` 換成 `SyncSocialUser`）：

```bash
export DB_POOL_SIZE=100
docker compose up -d --build --wait
docker compose run --rm -e STEP_SECONDS=60 locust -f /mnt/labs/a8_step_load/locustfile.py SocialUser \
  --host http://app:8000 --headless
```

一定要在指令列指定 User class：`StepLoadShape` 會把人數分給所有被選中的 class，不指定就是 sync、async 各半混著打。`--processes 4` 的取捨、Web UI 模式、本機模式的 `ulimit -n`：[`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | `SocialUser`（`/async/*`）vs `SyncSocialUser`（`/sync/*`）（2 輪：`async`、`sync`） |
| 階梯 | `StepLoadShape`：10 → 100 → 1,000 → 5,000 users，每階 60 秒，spawn rate 10 / 50 / 100 / 200 |
| 流量 | 滑 feed `/posts?delay_ms=100` : 看使用者 `/users` : 發訊息 `POST /message` = 10 : 3 : 1；`wait_time = between(1, 3)` |
| 靶機 | `DB_POOL_SIZE=100`、`THREADPOOL_SIZE=40`、1 個 uvicorn worker、cpuset 2 核、記憶體上限 256 MiB |
| 攻擊 | `FastHttpUser`、單一 Locust process ＋ `--csv-full-history`（p95 是最近 10 秒的滑動值） |
| 每輪 | 人數交給 shape、重置 DB |

不開 `--processes 4`：它和 `--csv-full-history` 不相容，少了 full history，p95 時間序列變成開跑至今的累積值，崩潰會看起來晚而輕。單一 process 的容量夠用（A2 打 `/healthz` 到 20,349 RPS），攻擊機 CPU 也有採樣。

## 數據與圖

| | p95 第一次超過 1 秒 | 成功 RPS 最高（每秒取樣） | 記憶體到 256 MiB | 5,000 users 時 | 整輪失敗 |
| --- | --- | --- | --- | --- | --- |
| async | t=185 s，1,800 users | 483（1,200 users 時） | t≈193 s，約 3,400 users | 沒倒；p95 最高 31 s；HTTP 500 共 631 次 | 631 ／ 47,005（1.3%） |
| sync | t=132 s，1,000 users | 404（1,000 users 時） | t≈185 s，約 1,800 users | app 容器在 t≈205 s 消失，之後全部失敗 | 50,837 ／ 78,415（64.8%） |

每一階的穩態（5 秒平均）：

| 階段 | async RPS | async p95 | async CPU | sync RPS | sync p95 | sync CPU |
| --- | --- | --- | --- | --- | --- | --- |
| 100 users | 47–48 | 120–130 ms | 25–34% | 48–49 | 120–130 ms | 29–34% |
| 1,000 users | 473–480 | 150–200 ms | 66–84% | 373–395 | 944–1,300 ms | 68–74% |

sync 那輪的失敗種類：50,685 個 `gaierror`（DNS 解析失敗，容器已不在網路上）、125 個 `ConnectionRefusedError`、27 個 `ConnectionResetError`。async 的 631 個失敗全是 HTTP 500。攻擊機 CPU 最高的取樣是 61%。

（`results/{async,sync}/locust_stats.csv`、`locust_stats_history.csv`、`locust_failures.csv`、`resources.csv`；資源每 2 秒取樣；2026-10-02。sync 那輪的 `run.json` 帶有警告「壓測期間 app 容器被重建或消失」。）

![階梯時間序列：users、RPS、p95（對數刻度）、失敗 RPS；sync 在 205 秒後失敗 RPS 衝到每秒 1,400 以上](figures/step_timeseries.png)

![靶機與攻擊機的 CPU、記憶體時間線：兩邊靶機記憶體都頂到 256 MiB，攻擊機 CPU 最高 61%](figures/resources.png)

## 結論

- 1,000 users 時，async 每秒 473–480 個請求、p95 150–200 ms；sync 只有 373–395、p95 約 1 秒，而 CPU 只有 68–74%：卡住 sync 的是 threadpool 的 40 條。
- 往 5,000 爬升時，async 在 1,200 users 達到最高的 483 RPS，之後 CPU 頂到一顆核心，RPS 不升反降，請求在靶機裡排隊，記憶體爬到上限。
- 兩種失敗方式不同：async 撐住但極慢（p95 31 秒、最後 21 秒內出現 HTTP 500）；sync 在約 1,800 users、CPU 才 64% 時記憶體就頂到上限，之後容器消失。
- 1,000 users 時 sync 的記憶體 142–148 MiB，async 111–118 MiB。
- 給第 3、4 章的基準：單一實例（1 worker、2 核、256 MiB）p95 守在 1 秒內，async 到 1,800 users、sync 到 1,000 users 之前；成功 RPS 的上限 async 483、sync 404。

## 限制

- sync 的容器為什麼消失沒有證實：記憶體貼著 256 MiB，最可能是 OOM，但這一輪沒有記下 exit code 和 `OOMKilled` 狀態。舊版 README 寫「之後請求全部秒回 connection refused」與數據不符：99.7% 是 DNS 解析失敗，崩潰後每秒取樣的 p50 也還有 1.5–1.7 秒，不是秒回。
- async 那 631 個 HTTP 500 的原因沒有證實：這一輪沒有保留靶機 log。p95 停在 31 秒，和 SQLAlchemy 連線池預設 30 秒的等待逾時吻合。`results/_archive_2026-06-05/` 是條件不同的舊手動版（只跑 async、`--processes 4`、每階 120 秒），它的 app log 片段裡有 `QueuePool limit of size 100 overflow 0 reached, connection timed out, timeout 30.00`，可以當參考，不能當這一輪的證據。
- Locust 是 closed-loop：靶機變慢時 Locust 自動送得少，真實流量不會這樣，崩潰會更快、更重。
- 「p95 第一次超過 1 秒」是在爬升途中量到的，users 數是那一秒的值；資源每 2 秒取樣一次，時間點有 ±2 秒的誤差。
- 每種設定只跑一次。
