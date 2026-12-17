"""A4 — 核心對照：sync vs async 打真 PostgreSQL.

目的
    本訓練計畫的核心實驗。前置（A1~A3）都是為了此刻：
    工具會用了、event loop 懂了、攻擊機不是瓶頸了 —— 現在打真 DB。

    Problem:    sync / async 到底差在哪？轉折點在哪？
    Hypothesis: 併發 > threadpool(40) 且 pool 夠大時，sync 因 threadpool 排隊而撞頂，
                async 撐到 pool 用滿才撞頂
    （已用 curl 在 100 併發初驗過：async p95=119ms vs sync p95=342ms）

跑法（labkit —— 推薦：自動重置 DB、帶旋鈕、採樣 CPU/MEM、出圖）
    uv run python -m labkit run  a4_sync_vs_async_db           # experiment.py：users 50/100/200/400 × sync/async
    uv run python -m labkit plot a4_sync_vs_async_db           # → figures/*.png
    uv run python -m labkit run  a4_sync_vs_async_db --smoke   # 每輪幾秒，先確認管線通

跑法（容器模式，手動一輪）
    # 靶機要開大 pool（讓 threadpool 成為 sync 的瓶頸，而不是 pool）。
    # 注意要用 export：後面每一個 compose 指令（含 compose run）都會重新解析設定，
    # 只在 up 前綴變數的話，下一個 compose run 會以預設 pool=5 把 app「修」回去 ——
    # 我們真的踩過：四輪數據一模一樣，inspect 才發現 app 被默默重建。
    export DB_POOL_SIZE=100
    docker compose up -d --build --wait
    docker compose exec app env | grep -E 'DB_POOL_SIZE|THREADPOOL_SIZE'   # 驗證旋鈕（養成習慣）

    # 同參數只換 class；-u 依序換 50 / 100 / 200 / 400
    docker compose run --rm locust -f /mnt/labs/a4_sync_vs_async_db/locustfile.py AsyncPostsUser \
        --host http://app:8000 --headless -u 100 -r 50 -t 30s
    docker compose run --rm locust -f /mnt/labs/a4_sync_vs_async_db/locustfile.py SyncPostsUser \
        --host http://app:8000 --headless -u 100 -r 50 -t 30s

    # 改 delay：docker compose run --rm -e DELAY_MS=50 locust ...

跑法（本機模式）
    DB_POOL_SIZE=100 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a4_sync_vs_async_db/locustfile.py AsyncPostsUser --headless -u 100 -r 50 -t 30s
    uv run locust -f labs/a4_sync_vs_async_db/locustfile.py SyncPostsUser  --headless -u 100 -r 50 -t 30s

預期（delay_ms=100，每個請求佔住 connection 100ms）
    constant(0) 是封閉迴圈：每個 user 同時只有 1 個請求在飛，所以 users 也是上限的一項。
    理論 RPS 上限 = min(users, 併發容量) ÷ 0.1s

    | users | async（容量 = pool 100） | sync（容量 = threadpool 40） |
    | ----- | ------------------------ | ---------------------------- |
    | 50    | 500                      | 400                          |
    | 100   | 1000                     | 400                          |
    | 200   | 1000                     | 400                          |
    | 400   | 1000                     | 400                          |

    撞頂後 RPS 不再漲，p95 隨 users 線性上升（Little's Law：延遲 ≈ users ÷ RPS）。
    實測會低於理論（100 users：async 512 RPS / p50 200ms，sync 335 RPS / p50 290ms）——
    ORM 序列化的 CPU 成本沒算進理論值，見 A7。

要能回答
    - sync 版的 40 是哪來的？（AnyIO threadpool 預設容量 —— 可以調，但調大是對的嗎？→ A6）
    - 如果 DB_POOL_SIZE=10，這個實驗會看到什麼？（劇透：兩者一樣慢 —— A5 驗證）
"""

import os

from locust import FastHttpUser, constant, task

HOST = "http://127.0.0.1:8000"
DELAY_MS = int(os.getenv("DELAY_MS", "100"))


class AsyncPostsUser(FastHttpUser):
    """打 async 版：event loop + async pool。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")


class SyncPostsUser(FastHttpUser):
    """打 sync 版：threadpool + sync pool。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_sync(self) -> None:
        self.client.get(f"/sync/posts?delay_ms={DELAY_MS}", name="/sync/posts")
