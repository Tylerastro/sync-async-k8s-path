"""A6 — threadpool 大小：調大 threadpool，sync 追得上 async 嗎？代價是什麼？

目的
    A4 看到 sync 卡在 threadpool 40 條。直覺解法：把 threadpool 調大。
    這個 lab 只動靶機的 THREADPOOL_SIZE（20 / 40 / 80 / 160），sync / async 各打一次：
        - sync 的 RPS 會跟著 threadpool 漲嗎？漲到哪裡停？
        - async 那條線應該是平的 —— threadpool 只管 `def` 端點，這就是證據
        - 代價：thread 越多，靶機記憶體與 CPU（GIL 爭搶）付多少？

    Problem:    sync 卡在 threadpool 40 條，RPS 只有 async 的一部分
    Hypothesis: threadpool 調大，sync 會漲到 min(threadpool, pool) ÷ delay；
                超過 pool（100）之後，多出來的 thread 只能排隊等 connection —— 瓶頸換人

跑法（labkit —— 推薦：自動重置 DB、換 threadpool、採樣 CPU/MEM、出圖）
    uv run python -m labkit run  a6_threadpool           # experiment.py：threadpool 20/40/80/160 × sync/async
    uv run python -m labkit plot a6_threadpool           # → figures/*.png
    uv run python -m labkit run  a6_threadpool --smoke   # 每輪幾秒，先確認管線通

跑法（容器模式，手動；攻擊參數固定，每輪重置 + 換 threadpool）
    # 兩個旋鈕都要 export（理由同 A5：沒 export 的變數，下一個 compose 指令會把 app 重建回預設值）
    docker compose down
    export DB_POOL_SIZE=100 THREADPOOL_SIZE=20     # 下一輪換 40 / 80 / 160
    docker compose up -d --build --wait
    docker compose exec app env | grep -E 'DB_POOL_SIZE|THREADPOOL_SIZE'   # 驗證旋鈕
    docker compose run --rm locust -f /mnt/labs/a6_threadpool/locustfile.py SyncPostsUser \
        --host http://app:8000 --headless -u 200 -r 100 -t 30s
    # 鐵則 3：down → up 重置後，同一個 threadpool 再跑 AsyncPostsUser
    docker compose run --rm locust -f /mnt/labs/a6_threadpool/locustfile.py AsyncPostsUser \
        --host http://app:8000 --headless -u 200 -r 100 -t 30s
    docker stats --no-stream   # 鐵則 1：攻擊進行中看靶機 MEM / CPU —— 代價就在這裡

    # 改 delay：docker compose run --rm -e DELAY_MS=50 locust ...

跑法（本機模式）
    DB_POOL_SIZE=100 THREADPOOL_SIZE=80 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a6_threadpool/locustfile.py SyncPostsUser  --headless -u 200 -r 100 -t 30s
    uv run locust -f labs/a6_threadpool/locustfile.py AsyncPostsUser --headless -u 200 -r 100 -t 30s

預期（delay_ms=100，200 併發，pool=100）
    | THREADPOOL_SIZE | sync 上限 min(threadpool, pool) ÷ 0.1s | async 上限 pool ÷ 0.1s |
    | --------------- | -------------------------------------- | ---------------------- |
    | 20              | 200                                    | 1000                   |
    | 40（預設）      | 400                                    | 1000                   |
    | 80              | 800                                    | 1000                   |
    | 160             | 1000（pool 成為瓶頸）                  | 1000                   |

    實測兩邊都會低於理論：A5 已看到 async 在 pool 夠大時被 event loop 的 CPU 卡住；
    sync 的 thread 越多，GIL 爭搶越兇 —— 理論沒算 CPU。

進一步思考（senior thinking）
    - threadpool 調到 160 就得把 pool 也調大才吃得到，pool 又撞 PG 的 max_connections ——
      這筆連線預算在多個 Pod 時怎麼分？（→ 階段 C 的 PgBouncer）
    - 為什麼 anyio 預設是 40，而不是「越大越好」？
"""

import os

from locust import FastHttpUser, constant, task

HOST = "http://127.0.0.1:8000"
DELAY_MS = int(os.getenv("DELAY_MS", "100"))


class SyncPostsUser(FastHttpUser):
    """打 sync 版：threadpool（THREADPOOL_SIZE）+ sync pool。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_sync(self) -> None:
        self.client.get(f"/sync/posts?delay_ms={DELAY_MS}", name="/sync/posts")


class AsyncPostsUser(FastHttpUser):
    """對照組：event loop + async pool，不經過 threadpool。"""

    host = HOST
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")
