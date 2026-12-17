"""A5 — Pool Starvation：connection pool 才是 p95 的主宰.

目的
    Roadmap 筆記範例的重現：「pool starvation dominates latency」。
    固定攻擊參數，只改靶機的 DB_POOL_SIZE，sync / async 各掃一次。
    這個 lab 回答「pool 多大，async 才開始有優勢」——
    pool 小時兩邊都卡在 pool，async 不是魔法；pool 超過 threadpool（40）後 sync 才多一層瓶頸。

    兩個 class 一次只跑一個（同時跑會互搶 pool 與 CPU）：
        AsyncPoolProbeUser → /async/posts（event loop + async pool）
        SyncPoolProbeUser  → /sync/posts （threadpool + sync pool）

跑法（labkit —— 推薦：自動重置 DB、換 pool、採樣 CPU/MEM、出圖）
    uv run python -m labkit run  a5_pool_starvation           # experiment.py：pool 10/20/50/100 × sync/async
    uv run python -m labkit plot a5_pool_starvation           # → figures/*.png
    uv run python -m labkit run  a5_pool_starvation --smoke   # 每輪幾秒，先確認管線通

跑法（容器模式，手動；攻擊參數固定，每輪重置 + 換 pool 大小）
    # 每輪：重置 DB（鐵則 3）→ 換 pool 重啟 → 同一個攻擊 → 驗證 → 記錄。
    # DB_POOL_SIZE 必須 export：後面的 compose run 也會重新解析設定，
    # 沒 export 的話它會以預設 pool=5 把 app 重建回去（真實踩過的坑 ——
    # 症狀是「pool 怎麼掃數據都一樣」，證物在 results/_archive_2026-06-05/）。
    docker compose down
    export DB_POOL_SIZE=10
    docker compose up -d --build --wait
    docker compose exec app env | grep DB_POOL_SIZE   # 驗證旋鈕
    docker compose run --rm locust -f /mnt/labs/a5_pool_starvation/locustfile.py AsyncPoolProbeUser \
        --host http://app:8000 --headless -u 200 -r 100 -t 30s
    # 鐵則 3：down → up 重置後，同一個 pool 再跑 SyncPoolProbeUser
    docker compose run --rm locust -f /mnt/labs/a5_pool_starvation/locustfile.py SyncPoolProbeUser \
        --host http://app:8000 --headless -u 200 -r 100 -t 30s

    # 下一輪換 export DB_POOL_SIZE=20 / 50 / 100，攻擊參數不動
    # 改 delay：docker compose run --rm -e DELAY_MS=100 locust ...

跑法（本機模式）
    DB_POOL_SIZE=10 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a5_pool_starvation/locustfile.py AsyncPoolProbeUser --headless -u 200 -r 100 -t 30s
    uv run locust -f labs/a5_pool_starvation/locustfile.py SyncPoolProbeUser  --headless -u 200 -r 100 -t 30s
    # DB_POOL_SIZE=20 / 50 / 100 同上各跑一輪

預期（delay_ms=50，200 併發）
    理論 RPS 上限：async = pool ÷ 0.05s；sync = min(pool, threadpool 40) ÷ 0.05s
    | DB_POOL_SIZE | async 上限 | sync 上限 | 預期 p95（≈ users ÷ RPS） |
    | ------------ | ---------- | --------- | ------------------------- |
    | 10           | 200        | 200       | ~1000ms（排隊嚴重，兩邊一樣） |
    | 20           | 400        | 400       | ~500ms                    |
    | 50           | 1000       | 800       | ~200ms / ~250ms           |
    | 100          | 2000       | 800       | ~100ms / ~250ms           |

    注意：這是押注值，實測會系統性更差（2026-06-05 的 async 版：pool=100 實測 642 RPS、p95=420ms）——
    connection 實佔 ~60ms 而非 50ms（fetch + ORM 序列化），且 pool≥50 後
    瓶頸轉移到靶機 CPU（event loop 只吃得到 1 核）。

進一步思考（senior thinking）
    - pool 開越大越好嗎？PG 每條 connection 都是一個 process，
      max_connections 撞到會怎樣？（我們 compose 已調到 200 ——
      pool=100 時 sync + async 兩組剛好用滿；PG 預設只有 100）
    - 如果 DB 在 delay 期間其實在做真查詢（吃 CPU），開 100 條同時打，
      DB 端會發生什麼事？（劇透：throughput 反而下降 —— 之後階段 D 用 metrics 驗證）

Problem-Driven 筆記模板（跑完照填）
    Problem:    p95 在 200 併發時 ___ms，太慢
    Hypothesis: DB connection pool 耗盡，請求在 pool 前排隊
    Experiment: DB_POOL_SIZE 10 → 100 × sync / async，同攻擊參數各跑 30s
    Result:     async p95 ___ms → ___ms；sync p95 ___ms → ___ms
    Lesson:     ___
"""

import os

from locust import FastHttpUser, constant, task

HOST = "http://127.0.0.1:8000"
DELAY_MS = int(os.getenv("DELAY_MS", "50"))


class AsyncPoolProbeUser(FastHttpUser):
    """打 async 版：瓶頸只有 async pool（和 event loop 的 CPU）。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")


class SyncPoolProbeUser(FastHttpUser):
    """打 sync 版：瓶頸是 min(sync pool, threadpool 40)。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_sync(self) -> None:
        self.client.get(f"/sync/posts?delay_ms={DELAY_MS}", name="/sync/posts")
