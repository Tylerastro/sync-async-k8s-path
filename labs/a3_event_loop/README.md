# A3　一個 blocking 呼叫凍結整個服務：實驗 A / B / C

> 章節：[第 1 章　sync vs async 到底差在哪](../../course/01-sync-vs-async.md)　｜　上一個：[A2](../a2_attacker_bottleneck/)　｜　下一個：[A4 打真 DB](../a4_sync_vs_async_db/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a3)

## 問題

一個 blocking 呼叫為什麼能凍結整個服務，連不相干的 `/healthz` 都回不來？

## 怎麼跑

```bash
uv run python -m labkit run  a3_event_loop           # 3 輪 × 30 秒，每輪重置
uv run python -m labkit plot a3_event_loop
uv run python -m labkit run  a3_event_loop --smoke
```

手動跑一輪：

```bash
docker compose up -d --build --wait
docker compose run --rm locust -f /mnt/labs/a3_event_loop/locustfile.py SyncSleepUser HealthzProbe \
  --host http://app:8000 --headless -u 21 -r 21 -t 30s
curl -m 5 http://localhost:8000/healthz             # 另開 terminal：逾時
```

其他兩輪把 `SyncSleepUser` 換成 `AsyncSleepUser` 或 `CpuUser`。每輪之間要重啟靶機（實驗 A 跑完後靶機還在消化排隊中的 sleep）；細節在 [`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 主端點（都是 `async def`）：B `await asyncio.sleep(1)` → A `time.sleep(1)` → C `fib(30)`（`b_async_sleep`、`a_sync_sleep`、`c_cpu`） |
| 攻擊 | 20 個主角 user（`HttpUser`、`constant(0)`）＋ 1 個 `HealthzProbe`（`fixed_count=1`，每 0.5 秒打 `/healthz`，逾時 5 秒算失敗） |
| 靶機 | 1 個 uvicorn worker（一條 event loop）、cpuset 2 核；端點不碰資料庫（[`router.py`](router.py)） |
| 每輪 | 21 users 在 1 秒內到齊、跑 30 秒、`--csv-full-history`、重置 |

探針是這個 lab 的重點：主角卡住自己不稀奇，連旁人都被拖下水，才是線上會出事的地方。

## 數據與圖

| | 主端點 RPS | 主端點 p50 / p95 | `/healthz` 探針 | 靶機 CPU（整輪平均） |
| --- | --- | --- | --- | --- |
| B `await asyncio.sleep(1)` | 19.2 | 1,000 / 1,000 ms | 58 次，0 失敗，p50 4 ms、p95 10 ms | 4.3% |
| A `time.sleep(1)` | 0.99 | 8,100 / 22,000 ms | 5 次，4 次逾時 | 2.6% |
| C `fib(30)` | 11.8 | 1,700 / 1,700 ms | 12 次，2 次逾時，p50 1,200 ms | 94%（穩態 101%） |

（`results/*/locust_stats.csv`、`resources.csv`；2026-10-02）

![實驗 B、A、C 的主端點 RPS、p95、探針 p95 與失敗數、靶機 CPU](figures/abc_compare.png)

![/healthz 探針的 p95 與吞吐量時間序列：B 全程在 30 ms 以下，A 和 C 頂在 5 秒逾時](figures/healthz_probe.png)

## 結論

- A：`time.sleep` 不交出執行權，20 個請求只能一個接一個睡，理論上每秒 1 個，實測 0.99。探針 30 秒只送出 5 次、4 次逾時。
- A 的 CPU 只有 2.6%：服務是「閒著卡死」。CPU 低、全部變慢、健康檢查逾時，這個組合就是 event loop 被 blocking I/O 卡住。
- C：CPU 計算一樣卡住 event loop，差別是 CPU 滿了。每個 `fib(30)` 佔 event loop 約 85 ms（1 ÷ 11.83），20 個 users 排隊 → p50 1.7 秒（20 ÷ 11.83 = 1.69 秒，Little's Law）。
- 在 `async def` 裡只能放會 `await` 的 I/O。blocking 呼叫改成 `def` 端點或 `asyncio.to_thread`；CPU 工作要移出 event loop。

## 限制

- 沒有量「`time.sleep(1)` 寫在 `def` 端點裡」：照 FastAPI 的設計它會進 threadpool，只佔一條 thread。
- 探針是 closed-loop（等到回應才等 0.5 秒再送），所以凍結時它送出的次數會變少。A 的「5 次」反映的就是這個。
- 每種設定只跑一次、30 秒。
