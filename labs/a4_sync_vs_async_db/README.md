# A4　sync vs async 打真 PostgreSQL：轉折點在哪

> 章節：[第 1 章　sync vs async 到底差在哪](../../course/01-sync-vs-async.md)　｜　上一個：[A3](../a3_event_loop/)　｜　下一個：[A5 pool starvation](../a5_pool_starvation/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a4)

## 問題

真的資料庫 I/O 下，sync 和 async 差多少？轉折點（再加併發，RPS 也不會漲）在哪？

## 怎麼跑

```bash
uv run python -m labkit run  a4_sync_vs_async_db           # 8 輪 × 30 秒
uv run python -m labkit plot a4_sync_vs_async_db
uv run python -m labkit run  a4_sync_vs_async_db --smoke
```

手動跑一輪：

```bash
export DB_POOL_SIZE=100
docker compose up -d --build --wait
docker compose run --rm locust -f /mnt/labs/a4_sync_vs_async_db/locustfile.py AsyncPostsUser \
  --host http://app:8000 --headless -u 100 -r 50 -t 30s
```

完整 runbook：[`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 併發 50 / 100 / 200 / 400 × `AsyncPostsUser` / `SyncPostsUser`（8 輪） |
| 攻擊 | `/{sync,async}/posts?delay_ms=100`：`pg_sleep(0.1)` 佔住連線，再用 ORM 撈 200 筆貼文；`FastHttpUser`、`constant(0)`（users = 併發） |
| 靶機 | `DB_POOL_SIZE=100`、`THREADPOOL_SIZE=40`、1 個 uvicorn worker、cpuset 2 核 |
| 每輪 | 2 秒內 spawn 完、跑 30 秒、重置 DB |
| 理論上限 | async = min(users, pool) ÷ 0.1 s；sync = min(users, threadpool, pool) ÷ 0.1 s |

這個 lab 的 [`router.py`](router.py) 定義了 `/sync/*` 與 `/async/*`，A1、A5、A6、A8 也打這組端點。

## 數據與圖

| 併發 | async RPS | sync RPS | async p95 | sync p95 | 靶機 CPU（async / sync，整輪平均） |
| --- | --- | --- | --- | --- | --- |
| 50 | 264 | **312** | 230 ms | 210 ms | 47% / 54% |
| 100 | 388 | 283 | 300 ms | 500 ms | 68% / 54% |
| 200 | **484** | 263 | 510 ms | 1,000 ms | 79% / 57% |
| 400 | 440 | 232 | 1,100 ms | 1,900 ms | 80% / 56% |

（`results/*/locust_stats.csv`、`resources.csv`；全部 0 失敗；攻擊機 CPU 整輪平均 2.6–4.2%；2026-10-02）

![併發掃描：sync 在 50 到頂、async 在 200 到頂，兩者都離理論上限虛線很遠；右圖 p95 隨併發上升](figures/users_sweep.png)

![400 併發時的資源時間線：async 靶機 CPU 在 75–93% 之間，sync 在 56–70% 之間](figures/cpu_timeline.png)

## 結論

- sync 在 50 併發就到頂（312 RPS），之後越加越低。瓶頸是 threadpool 的 40 條：40 ÷ 312 = 每條 thread 被佔 128 ms；超過 40 個的請求排隊，p95 隨併發加倍。
- async 在 200 併發到頂（484 RPS），200 併發時 async 是 sync 的 1.84 倍（484 vs 263），400 併發時 1.9 倍（440 vs 232）。
- async 的 484 離 pool 的理論上限 1,000 很遠。200 併發時 CPU 整輪平均 79%、穩態 87%、最高取樣 96%：接近一顆核心（第 2 章、A7）。
- 50 併發時 sync 比 async 快（312 vs 264），兩邊 CPU 都沒滿。現有數據解釋不了 async 多出來的時間，需要 event loop 內部的指標（[第 5 章](../../course/05-next.md) D2）。

## 限制

- 每個設定只跑一次、30 秒；RPS 含開頭約 2 秒的爬升。A6 裡同條件（200 併發、threadpool 40）的兩輪是 sync 265、async 496，和這裡的 263、484 接近，可以當作重現性的參考。
- 舊版 README 引用過「100 users：async 512、sync 335」，那一組數字沒有原始數據，這裡不採用。
- 只量了一種查詢形狀（100 ms 等待 ＋ 200 筆 ORM 物件）。等待更長或回傳更少時，sync 和 async 的差距會不同。
