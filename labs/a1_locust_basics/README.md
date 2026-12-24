# A1　Locust 入門：為什麼 RPS ≠ users

> 章節：[第 0 章　先學會量](../../course/00-measure.md)　｜　下一個 lab：[A2 攻擊機瓶頸](../a2_attacker_bottleneck/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a1)

## 問題

Locust 報表怎麼讀？100 個 users 為什麼打不出 100 RPS？

## 怎麼跑

```bash
uv run python -m labkit run  a1_locust_basics           # 3 輪 × 40 秒，每輪重置 DB
uv run python -m labkit plot a1_locust_basics           # results/ → figures/*.png
uv run python -m labkit run  a1_locust_basics --smoke   # 每輪幾秒，先確認管線通
```

手動跑（Web UI 適合教學）：

```bash
export DB_POOL_SIZE=20
docker compose up -d --build --wait        # A1 是 compose 預設的 LAB
open http://localhost:8089                 # users 填 10 / 50 / 100 各跑一輪，看 Charts 分頁
```

headless 與本機模式的指令在 [`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | users 10 / 50 / 100（`users10`、`users50`、`users100`） |
| 攻擊 | `SocialBrowser`（`HttpUser`）：`/async/posts?delay_ms=100` 與 `/async/users` 比例 3 : 1；`wait_time = between(1, 3)` |
| 靶機 | `DB_POOL_SIZE=20`、`THREADPOOL_SIZE=40`、1 個 uvicorn worker、cpuset 2 核 |
| 每輪 | spawn 50/s、跑 40 秒、重置 DB、`--csv-full-history`（p95 時間序列是最近 10 秒的滑動值） |

pool 開到 20 是為了讓 `wait_time` 決定 RPS，而不是連線池：100 users 時 `/async/posts` 36.0 RPS × 平均 0.125 秒 ≈ 同時佔用 4.5 條連線，預設的 5 條會在尖峰排隊。

## 數據與圖

| users | RPS | p50 | p95 | 平均回應時間 | 失敗 |
| --- | --- | --- | --- | --- | --- |
| 10 | 4.9 | 120 ms | 140 ms | 95.8 ms | 0 |
| 50 | 24.6 | 120 ms | 160 ms | 97.5 ms | 0 |
| 100 | 48.2 | 110 ms | 160 ms | 96.9 ms | 0 |

（`results/users*/locust_stats.csv` 的 Aggregated 列；2026-10-02）

![RPS 對 users：實測點貼著 users ÷ (平均 wait + 回應時間) 的虛線](figures/rps_vs_users.png)

![三輪的 users、RPS、p95 時間序列：RPS 幾秒內走平，p95 停在 130–160 ms](figures/timeseries.png)

## 結論

- users 加 10 倍，RPS 加 9.9 倍（4.9 → 48.2），但絕對值只有 users 的一半左右。
- Little's Law：users = RPS × (回應時間 + 思考時間)。100 users 時 48.15 × (0.0969 + 2.0) = 101.0；反推 RPS = 100 ÷ 2.097 = 47.7，實測 48.2。
- 靶機內同時處理中的請求 = 48.15 × 0.0969 ≈ 4.7 個。p95 全程 140–160 ms，沒有排隊。
- 有思考時間的壓測，RPS 由 users 和 `wait_time` 決定，不是靶機的能力。

## 限制

- `HttpUser` 單一 process。這裡最多 48 RPS，離 A2 量到的上限很遠，不影響結果。
- 每輪只有 40 秒、一次。三輪的 p95 差 20 ms，在 Locust 百分位數的分桶精度（1 秒以下取到 10 ms）附近，不要解讀成趨勢。
- 圖上的理論線用三輪 p50 的平均（117 ms）代入回應時間；用平均回應時間（約 97 ms）代入，結果差不到 1 RPS。
