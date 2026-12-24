# A5　Pool starvation：連線池多大，async 才有優勢

> 章節：[第 2 章　async 撐不住的時候，是撐不住什麼](../../course/02-async-limits.md)　｜　上一個：[A4](../a4_sync_vs_async_db/)　｜　下一個：[A6 threadpool 大小](../a6_threadpool/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a5)

## 問題

連線池多大，async 才開始比 sync 快？池子不夠時，服務長什麼樣子？

## 怎麼跑

```bash
uv run python -m labkit run  a5_pool_starvation           # 8 輪 × 30 秒
uv run python -m labkit plot a5_pool_starvation
uv run python -m labkit run  a5_pool_starvation --smoke
```

手動跑一輪（每換一次 pool 都要重建靶機，而且**一定要 `export`**，見 [reference 的常見坑](../../course/reference.md#常見坑)）：

```bash
docker compose down -v
export DB_POOL_SIZE=10                               # 下一輪換 20 / 50 / 100
docker compose up -d --build --wait
docker compose run --rm locust -f /mnt/labs/a5_pool_starvation/locustfile.py AsyncPoolProbeUser \
  --host http://app:8000 --headless -u 200 -r 100 -t 30s
```

完整 runbook：[`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | `DB_POOL_SIZE` 10 / 20 / 50 / 100 × `AsyncPoolProbeUser` / `SyncPoolProbeUser`（8 輪） |
| 攻擊 | 200 users、`/{sync,async}/posts?delay_ms=50`、`FastHttpUser`、`constant(0)` |
| 靶機 | `THREADPOOL_SIZE=40`、1 個 uvicorn worker、cpuset 2 核 |
| 每輪 | 2 秒內 spawn 完、跑 30 秒、重置 DB |
| 理論上限 | async = pool ÷ 0.05 s；sync = min(pool, threadpool) ÷ 0.05 s |

pool 最大到 100：兩個 engine 各開一份，PostgreSQL `max_connections=200` 剛好用滿。

## 數據與圖

| pool | async RPS | sync RPS | async ÷ sync | async p95 | sync p95 | 靶機 CPU（async / sync，整輪平均） |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | 153 | 147 | 1.04× | 1,400 ms | 2,100 ms | 37% / 42% |
| 20 | 294 | 299 | 0.98× | 770 ms | 830 ms | 46% / 61% |
| 50 | 529 | 391 | 1.35× | 440 ms | 600 ms | 79% / 77% |
| 100 | 562 | 389 | 1.45× | 430 ms | 600 ms | 92% / 76% |

（`results/*/locust_stats.csv`、`resources.csv`；全部 0 失敗；2026-10-02。async pool 100 的穩態 CPU（去掉前 5 秒與最後 2 秒）是 99.5%。）

![pool 掃描：pool 10、20 時兩條線重疊，pool 50 起 async 才領先](figures/pool_sweep.png)

![靶機 CPU 對 pool：async 在 pool 100 時接近 1 核的虛線](figures/app_cpu.png)

## 結論

- pool ≤ 20 時 sync 和 async 一樣（1.04×、0.98×）。兩者共用的瓶頸是連線池，改寫成 async 沒有幫助。
- 池子不夠的樣子：RPS 卡在一個和 CPU 無關的數字、p95 很高、CPU 很低（pool 10 時 37–42%）。
- 用 Little's Law 反推每條連線被佔多久：pool ÷ RPS。pool 10、20 時是 65–68 ms，比 `pg_sleep` 的 50 ms 多 15–18 ms，那是撈資料與轉 ORM 物件時連線還借著的時間。所以實測 RPS 低於理論線 pool ÷ 0.05 s。
- pool ≥ 50 兩條線才分開。sync 停在 389–391 RPS：threadpool 40 ÷ 389 RPS = 每條 thread 被佔 103 ms。async 從 529 到 562 只多 6%，靶機 CPU 已到一顆核心：瓶頸從連線池換成 event loop 的 CPU（[A7](../a7_orm_cost/)）。

## 限制

- 每個設定只跑一次、30 秒。
- 沒有連線池內部的指標（借出數、等待數），「池子被借光」是用 RPS 反推的（[第 5 章](../../course/05-next.md) D2）。
- `results/_archive_2026-06-05/` 是第一版手動跑的紀錄，條件不同（60 秒、只跑 async），而且其中一份是 `DB_POOL_SIZE` 沒接上的事故證物（`a5_pool5_ACCIDENTAL_locust.txt`）。它保留作為「假數據長什麼樣」的教材，數字不和這次的結果混用。
