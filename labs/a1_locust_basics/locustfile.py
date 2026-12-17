"""A1 — Locust 入門：User / @task / wait_time，以及「RPS ≠ users 數」.

目的
    學會 Locust 三個核心概念，拿到第一份 p50/p95 報表。
    - User：一個虛擬使用者 = 一個 greenlet，獨立執行自己的任務迴圈
    - @task(weight)：任務與權重，read_posts(3) : read_users(1) = 75% : 25%
    - wait_time：每個任務之間的思考時間（真人不會連發請求）

可調參數（環境變數；容器模式用 `docker compose run -e KEY=VAL` 傳入）
    WAIT_MIN_S / WAIT_MAX_S   wait_time = between(1, 3) 秒
    DELAY_MS                  /async/posts 的 pg_sleep 毫秒數（預設 100，同端點預設值）

跑法（labkit —— 10 / 50 / 100 users 三輪，自動重置 DB、採樣資源、出圖）
    uv run python -m labkit run  a1_locust_basics
    uv run python -m labkit plot a1_locust_basics

跑法（容器模式手動 —— 攻防各自鎖核心）
    # pool 開到 20：100 users 時 posts 平均同時佔 ~4 條連線，預設 5 條會排隊（見 README）
    export DB_POOL_SIZE=20
    docker compose up -d --build --wait

    # Web UI 模式（教學首選）：開 http://localhost:8089
    # Headless 模式（users 換 10 / 50 / 100 各跑一輪）：
    docker compose run --rm locust \
        -f /mnt/labs/a1_locust_basics/locustfile.py --host http://app:8000 \
        --headless -u 50 -r 50 -t 40s

跑法（本機模式 —— 攻防同擠一台機器，會互搶 CPU）
    docker compose up -d --wait db
    DB_POOL_SIZE=20 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a1_locust_basics/locustfile.py                                    # Web UI
    uv run locust -f labs/a1_locust_basics/locustfile.py --headless -u 50 -r 50 -t 40s    # headless

觀察
    - Web UI 的 Charts 分頁：RPS 與 p50/p95 曲線
    - 10 → 50 → 100 users 各跑一輪，記錄 p50 / p95 / RPS / error rate
    - 思考：有 wait_time between(1, 3) 時，100 users 的 RPS 是多少？
      每個 user 一圈 = 平均 wait 2s + 回應時間 ~0.1s
      → RPS ≈ 100 ÷ 2.1s ≈ 48 —— RPS 不是 users 數！
"""

import os

from locust import HttpUser, between, task

WAIT_MIN_S = float(os.getenv("WAIT_MIN_S", "1"))
WAIT_MAX_S = float(os.getenv("WAIT_MAX_S", "3"))
DELAY_MS = int(os.getenv("DELAY_MS", "100"))


class SocialBrowser(HttpUser):
    host = "http://127.0.0.1:8000"
    wait_time = between(WAIT_MIN_S, WAIT_MAX_S)

    @task(3)
    def read_posts(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")

    @task(1)
    def read_users(self) -> None:
        self.client.get("/async/users")
