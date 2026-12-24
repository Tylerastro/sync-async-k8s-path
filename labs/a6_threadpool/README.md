# A6　threadpool 調大，sync 追得上 async 嗎

> 章節：[第 1 章　sync vs async 到底差在哪](../../course/01-sync-vs-async.md)　｜　上一個：[A5](../a5_pool_starvation/)　｜　下一個：[A7 ORM 的成本](../a7_orm_cost/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a6)

## 問題

A4 裡 sync 輸在 threadpool 只有 40 條。把它調大，sync 追得上 async 嗎？代價是什麼？

## 怎麼跑

```bash
uv run python -m labkit run  a6_threadpool           # 8 輪 × 30 秒
uv run python -m labkit plot a6_threadpool
uv run python -m labkit run  a6_threadpool --smoke
```

手動跑一輪：

```bash
docker compose down -v
export DB_POOL_SIZE=100 THREADPOOL_SIZE=80          # 兩個都要 export
docker compose up -d --build --wait
docker compose run --rm locust -f /mnt/labs/a6_threadpool/locustfile.py SyncPostsUser \
  --host http://app:8000 --headless -u 200 -r 100 -t 30s
```

完整 runbook：[`locustfile.py`](locustfile.py) 的 docstring。`THREADPOOL_SIZE` 在 [`app/main.py`](../../app/main.py) 的 lifespan 設定 anyio 的預設 thread limiter。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | `THREADPOOL_SIZE` 20 / 40 / 80 / 160 × `SyncPostsUser` / `AsyncPostsUser`（8 輪） |
| 攻擊 | 200 users、`/{sync,async}/posts?delay_ms=100`、`FastHttpUser`、`constant(0)` |
| 靶機 | `DB_POOL_SIZE=100`、1 個 uvicorn worker、cpuset 2 核、記憶體上限 256 MiB |
| 每輪 | 2 秒內 spawn 完、跑 30 秒、重置 DB |
| 理論上限 | sync = min(threadpool, pool) ÷ 0.1 s；async = pool ÷ 0.1 s |

async 也掃同樣四個值，它是對照組：`async def` 不經過 threadpool，那條線應該是平的。

## 數據與圖

| threadpool | sync RPS | async RPS | sync p95 | async p95 | 靶機 CPU（sync / async，整輪平均） | 靶機 CPU（sync / async，穩態） | 記憶體峰值（sync / async） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20 | 149 | 493 | 1,800 ms | 510 ms | 40% / 81% | 43% / 88% | 126 / 126 MiB |
| 40（預設） | 265 | 496 | 1,000 ms | 490 ms | 56% / 80% | 60% / 86% | 129 / 119 MiB |
| 80 | 377 | 488 | 660 ms | 500 ms | 77% / 82% | 83% / 88% | 149 / 144 MiB |
| 160 | **478** | **479** | 550 ms | 520 ms | 92% / 81% | 103% / 88% | 149 / 113 MiB |

（`results/*/locust_stats.csv`、`resources.csv`；穩態 = 去掉前 5 秒與最後 2 秒；全部 0 失敗；2026-10-02）

![threadpool 掃描：sync 從 149 爬到 478 RPS，在 160 時追平 async；async 四種設定持平](figures/threadpool_sweep.png)

![記憶體峰值與 CPU 對 threadpool：sync 的 CPU 從 40% 漲到 92%；記憶體 sync 與 async 都在 113–149 MiB 之間](figures/threadpool_cost.png)

## 結論

- threadpool 160 時 sync 478 RPS、async 479 RPS，打平。async 四種設定都在 479–496，不受 threadpool 影響。
- sync 追上的原因：async 在 A4 贏的是「同時能等的請求比較多」。threadpool 夠大之後，sync 也能同時等 100 個（受連線池限制），這個差距就消失了。
- 打平之後兩邊撞上同一面牆：Python 的 CPU 工作（ORM 轉換、驗證、轉 JSON）大約一顆核心。sync 的多條 thread 受 GIL 限制一次只能跑一條；async 只有一條 event loop。sync 穩態 103%，async 86–88%，容器的第二顆核心兩邊都沒用上。
- 同樣的 RPS，sync 花的 CPU 比較多：整輪平均 CPU ÷ RPS，threadpool 160 時 sync 每請求 1.92 ms、async 1.70 ms。
- 理論線 min(threadpool, pool) ÷ 0.1 s 在 threadpool 80 之後和實測脫鉤（理論 800、實測 377）：每條 thread 被佔的時間隨負載變長（threadpool 20 時 20 ÷ 149 = 135 ms，80 時 80 ÷ 377 = 212 ms），多出來的是在等 CPU。
- 這個工作負載裡，「async 比較快」有一部分其實是「預設 threadpool 40 太小」。調大 threadpool 是最便宜的第一步，但上限仍是一顆核心。

## 限制

- 記憶體看不出 thread 的代價：sync 從 126 MiB 到 149 MiB，但對照組 async 在不受 threadpool 影響的情況下也在 113–144 MiB 之間跳動，差異在量測變動的範圍內。
- 只有 100 ms 的等待、最多 100 個同時等待。等待以秒計、同時等待上千個的情境（thread 數會大到不實際），這裡沒有量。
- 每個設定只跑一次、30 秒。
