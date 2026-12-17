"""A7 — ORM 的成本：raw driver / Core / ORM × sync / async.

目的
    A4 量到的 async 領先，是在 ORM 之上量的。README Lesson 3 的舊觀察：
    raw psycopg 時 async 領先 ~2.5x，換成 ORM 後只剩 ~1.5x。
    這個 lab 把它變成可重現的對照：同一個查詢、同一個 pool、同一個 response schema，
    只換資料存取層（router.py 的六個端點），看「200 筆 row → Python 物件」吃掉多少 async 的優勢。

    一個 User class，目標用 env 選（每輪只打一個端點）：
        MODE      sync | async          （預設 async）
        LAYER     raw | core | orm      （預設 orm）
        DELAY_MS  pg_sleep 毫秒數        （預設 100，和 A4 / README Lesson 3 同條件）

跑法（labkit —— 6 輪序列執行，每輪重置 DB）
    uv run python -m labkit run a7_orm_cost
    uv run python -m labkit plot a7_orm_cost

跑法（容器模式，手動一輪）
    export DB_POOL_SIZE=100                       # 一定要 export，原因見 labs/README.md
    docker compose up -d --build --wait
    docker compose run --rm -e MODE=async -e LAYER=raw locust \\
        -f /mnt/labs/a7_orm_cost/locustfile.py --host http://app:8000 \\
        --headless -u 100 -r 50 -t 45s
    # 其餘五輪只換 MODE / LAYER，攻擊參數不動

跑法（本機模式）
    DB_POOL_SIZE=100 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    MODE=async LAYER=raw uv run locust -f labs/a7_orm_cost/locustfile.py --headless -u 100 -r 50 -t 45s

觀察重點
    - 同一個 MODE 內，raw → core → orm 的 RPS 掉多少？sync 和 async 掉的幅度一樣嗎？
    - async 的靶機 CPU 是不是頂在 ~100%（單一 event loop = 1 核）？sync 呢？
    - 每個請求花掉多少 CPU 毫秒（靶機 CPU ÷ RPS）？這就是各層的「row → 物件」成本。

要能回答
    - sync 的上限是 threadpool（40 條 / 0.1s ≈ 400 RPS）—— ORM 多出來的 CPU 會不會動到它？為什麼？
    - async 的上限如果變成 CPU（單一 event loop），少一層抽象能換回多少 RPS？
"""

import os

from locust import FastHttpUser, constant, task

MODE = os.getenv("MODE", "async")
LAYER = os.getenv("LAYER", "orm")
DELAY_MS = int(os.getenv("DELAY_MS", "100"))

if MODE not in {"sync", "async"} or LAYER not in {"raw", "core", "orm"}:
    raise ValueError(f"MODE={MODE!r} / LAYER={LAYER!r}：MODE 要是 sync|async，LAYER 要是 raw|core|orm")


class OrmCostUser(FastHttpUser):
    host = "http://127.0.0.1:8000"
    wait_time = constant(0)

    @task
    def posts(self) -> None:
        path = f"/orm-cost/{MODE}/{LAYER}"
        self.client.get(f"{path}?delay_ms={DELAY_MS}", name=path)
