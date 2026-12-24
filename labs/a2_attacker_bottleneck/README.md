# A2　攻擊機先撐不住：HttpUser vs FastHttpUser vs `--processes 4`

> 章節：[第 0 章　先學會量](../../course/00-measure.md)　｜　上一個：[A1](../a1_locust_basics/)　｜　下一個：[A3 event loop 卡死](../a3_event_loop/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a2)

## 問題

報表上的 RPS 量到的是靶機，還是 Locust 自己的極限？

## 怎麼跑

```bash
uv run python -m labkit run  a2_attacker_bottleneck           # 3 輪 × 30 秒
uv run python -m labkit plot a2_attacker_bottleneck
uv run python -m labkit run  a2_attacker_bottleneck --smoke
```

手動跑一輪（另開 terminal 用 `docker stats` 盯 locust 容器的 CPU）：

```bash
docker compose up -d --build --wait
docker compose run --rm locust -f /mnt/labs/a2_attacker_bottleneck/locustfile.py SlowAttacker \
  --host http://app:8000 --headless -u 300 -r 100 -t 30s
```

另外兩輪（`FastAttacker`、`--processes 4`）與本機模式：[`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 攻擊方式：`SlowAttacker`（`HttpUser`）→ `FastAttacker`（`FastHttpUser`）→ `FastAttacker` ＋ `--processes 4` |
| 攻擊 | 300 users、`constant(0)`、打 `/healthz`（不碰資料庫）；locust 容器 cpuset 4 核 |
| 靶機 | 1 個 uvicorn worker、cpuset 2 核 |
| 每輪 | spawn 100/s、跑 30 秒、重置 |
| 量測 | 攻擊機與靶機的 CPU（100% = 一顆核心） |

## 數據與圖

| 攻擊方式 | RPS | p95 | 攻擊機 CPU | 靶機 CPU（整輪平均 / 穩態） |
| --- | --- | --- | --- | --- |
| `HttpUser` | 4,829 | 19 ms | 100% | 23% / 24% |
| `FastHttpUser` | 20,349 | 16 ms | 99% | 76% / 81% |
| `FastHttpUser` × 4 processes | 25,690 | 14 ms | 123%（上限 400%） | 85% / 96% |

（`results/*/locust_stats.csv`、`resources.csv`；穩態 = 去掉前 5 秒與最後 2 秒；全部 0 失敗；2026-10-02）

![三種攻擊方式的 RPS、p95、攻擊機 CPU、靶機 CPU](figures/attacker_vs_target.png)

![CPU 與記憶體時間線：單 process 兩輪攻擊機貼在 100%，四 process 那輪換成靶機貼著 100%](figures/cpu_timeline.png)

## 結論

- `HttpUser` 時攻擊機一顆核心頂滿、靶機只用 23%：4,829 RPS 是 Locust 的上限。
- 只換成 `FastHttpUser`，RPS 變成 4.2 倍（20,349），攻擊機仍是 99%：瓶頸還在 Locust。
- `--processes 4` 時攻擊機只用 1.2 顆核心，靶機穩態 96%，時間線貼著 100%：1 個 uvicorn worker 就是一條 event loop、一顆核心，這時才量到靶機。
- 三輪的 p95 只差幾 ms，光看 Locust 報表分辨不出瓶頸在哪一邊，一定要看兩邊的 CPU。
- 後面的 lab 用單一 process 的 `FastHttpUser`：A3–A8 的流量都在 2,000 RPS 以下。

## 限制

- `/healthz` 幾乎不做事，量到的是攻擊機加網路加框架的天花板，不代表任何業務端點的能力。
- 第三輪 25,690 RPS 時靶機已經是瓶頸，所以它不是 `FastHttpUser` × 4 的上限；攻擊機的真正上限這裡沒有量到。
- 每種設定只跑一次。
