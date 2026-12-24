# A7　ORM 的成本：raw driver / Core / ORM × sync / async

> 章節：[第 2 章　async 撐不住的時候，是撐不住什麼](../../course/02-async-limits.md)　｜　上一個：[A6](../a6_threadpool/)　｜　下一個：[A8 階梯加壓](../a8_step_load/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#a7)

## 問題

把資料庫的 row 轉成 ORM 物件，這一步的 CPU 成本吃掉 async 多少優勢？

## 怎麼跑

```bash
uv run python -m labkit run  a7_orm_cost           # 6 輪 × 45 秒
uv run python -m labkit plot a7_orm_cost
uv run python -m labkit run  a7_orm_cost --smoke
```

手動跑一輪（其餘五輪只換 `MODE`、`LAYER`）：

```bash
export DB_POOL_SIZE=100
docker compose up -d --build --wait
for m in sync async; do for l in raw core orm; do  # 先確認六個端點回同一份 JSON：六行 hash 要相同
  curl -s "localhost:8000/orm-cost/$m/$l?delay_ms=0" | shasum | cut -c1-12; done; done
docker compose run --rm -e MODE=async -e LAYER=raw locust \
  -f /mnt/labs/a7_orm_cost/locustfile.py --host http://app:8000 --headless -u 100 -r 50 -t 45s
```

本機模式：[`locustfile.py`](locustfile.py) 的 docstring。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | 存取層 raw / core / orm × async / sync（6 輪：`async_raw`、`sync_raw`、`async_core`、`sync_core`、`async_orm`、`sync_orm`） |
| 查詢 | `pg_sleep(0.1)` 佔住連線，再撈全部 200 筆 posts（`ORDER BY id`）；三層送出同一句 SQL |
| 回應 | 六個端點都是 `response_model=list[schemas.Post]`，回傳的 JSON 逐 byte 相同 |
| 攻擊 | `OrmCostUser`（`FastHttpUser`、`constant(0)`）100 users；env `MODE`、`LAYER` 選端點 |
| 靶機 | `DB_POOL_SIZE=100`（沿用 `app/db.py` 的兩個 engine）、`THREADPOOL_SIZE=40`、1 個 uvicorn worker、cpuset 2 核 |
| 每輪 | spawn 50/s、跑 45 秒、重置 DB |

三層只差在「row 變成什麼」（[`router.py`](router.py)）：

| layer | 怎麼取資料 | row 變成 |
| --- | --- | --- |
| `raw` | 從 pool 借 DBAPI 連線，psycopg cursor `fetchall()` | `dict`（psycopg `dict_row`），不經 SQLAlchemy 的結果處理 |
| `core` | `select(posts 表)` ＋ `Connection.execute()` | `RowMapping`：沒有 ORM 物件、沒有 identity map |
| `orm` | `select(Post)` ＋ `Session.execute().scalars()`（和 A4 同一條路） | `Post` ORM 物件：identity map、instance state、屬性 instrumentation |

## 數據與圖

| 存取層 | async RPS | sync RPS | async ÷ sync | async 平均延遲 | 靶機 CPU（async / sync，整輪平均） | async 穩態 CPU | 每請求 CPU（async / sync） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| raw | 806 | 352 | 2.29× | 122 ms | 49% / 39% | 51% | 0.61 / 1.10 ms |
| core | 645 | 342 | 1.88× | 153 ms | 60% / 44% | 62% | 0.93 / 1.27 ms |
| orm | 379 | 292 | 1.30× | 260 ms | 69% / 58% | 71% | 1.83 / 1.99 ms |

（每請求 CPU = 整輪平均 CPU ÷ RPS；穩態 = 去掉前 5 秒與最後 2 秒。`results/*/locust_stats.csv`、`resources.csv`；全部 0 失敗；2026-10-02）

![RPS 與 p95：async 806 → 645 → 379，sync 352 → 342 → 292](figures/layers_rps_p95.png)

![async RPS ÷ sync RPS：raw 2.29×、core 1.88×、orm 1.30×](figures/async_lead.png)

![靶機 CPU 與每請求 CPU 時間：async 的 CPU 49% → 69%，每請求 0.61 → 1.83 ms](figures/app_cpu.png)

## 結論

- 同一句 SQL、同一個 pool、同一個回應格式，只換存取層：ORM 讓 async 每請求的 CPU 變成 3 倍（0.61 → 1.83 ms），RPS 掉 53%。sync 只掉 17%，因為 sync 的瓶頸本來就是 threadpool 的 40 條。
- async 從 sync 的 2.29 倍縮到 1.30 倍。
- async 三輪的 CPU 都沒有用滿一顆核心（穩態 51%、62%、71%），RPS 卻掉了一半。100 個 `constant(0)` users 的 RPS = 100 ÷ 平均延遲，延遲從 122 ms 變成 260 ms（`pg_sleep` 都是 100 ms）。推論：多出來的時間是在等 event loop 有空，ORM 轉換一個接一個在同一條 thread 上做，每個越貴、後面的等越久。這個推論需要 event loop lag 指標證實（[第 5 章](../../course/05-next.md) D2）。
- 熱路徑上大量讀取的端點，改用 Core 或 raw driver 能換回大部分 async 的吞吐量（379 → 645 或 806 RPS）。

## 限制

- 只量了一種查詢形狀：200 筆、4 個欄位。回傳筆數更少時，三層的差距會變小。
- 每請求 CPU 是整個 process 的 CPU 平均除以 RPS，包含 HTTP 處理與 JSON 序列化（六個端點相同），不是只有 row 轉換。
- 舊版 README 引用過「raw psycopg 時 async 約為 sync 的 2.5 倍、ORM 約 1.5 倍」，那一組數字沒有原始數據，這裡不採用。
- 每個設定只跑一次、45 秒。
