"""C3 — 用打垮單一實例的階梯流量再打一次，HPA 跟得上嗎？新 Pod 多久能用？CPU 是對的指標嗎？

流量和 A8 的 async 那輪相同：SocialUser（/async/*）滑 feed : 看用戶 : 發訊息 = 10 : 3 : 1，
每次動作間隔 1–3 秒；feed 的 pg_sleep 100ms。階梯：10 → 100 → 1000 → 2000 → 3000 users，每階 STEP_SECONDS 秒。

可調的 env：
    STEP_SECONDS  每階秒數（預設 90；HPA 從流量上來到新 Pod 接流量要幾十秒，60 秒一階看不清楚）
    DELAY_MS      /posts 的 pg_sleep 毫秒數（預設 100）
    LAB_SMOKE=1   縮成 5 → 10 users、每階 3 秒

跑法（labkit —— 固定 1 Pod / HPA / pool 很小的 HPA 三輪）
    uv run python -m labkit run  c3_hpa
    uv run python -m labkit plot c3_hpa

跑法（手動）
    kubectl --context orbstack apply -f k8s/addons/metrics-server.yaml          # HPA 的資料來源，裝一次就好
    kubectl --context orbstack apply -f labs/c3_hpa/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/c3_hpa/manifests/
    docker compose run --rm --no-deps locust -f /mnt/labs/c3_hpa/locustfile.py SocialUser \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless
    # 另開 terminal：
    kubectl --context orbstack -n loadtest get hpa app -w        # TARGETS 欄 = 目前使用率 / 目標
    kubectl --context orbstack -n loadtest get pods -w
    kubectl --context orbstack -n loadtest top pods
"""

import os
import random

from locust import FastHttpUser, LoadTestShape, between, task

DELAY_MS = int(os.getenv("DELAY_MS", "100"))
STEP_SECONDS = int(os.getenv("STEP_SECONDS", "90"))
SMOKE = os.getenv("LAB_SMOKE") == "1"


class SocialUser(FastHttpUser):
    """擬真使用者（同 A8）：滑 feed 為主、偶爾發訊息。"""

    host = "http://app:8000"
    wait_time = between(1, 3)

    @task(10)
    def browse_feed(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")

    @task(3)
    def view_users(self) -> None:
        self.client.get("/async/users")

    @task(1)
    def send_message(self) -> None:
        self.client.post(
            "/async/message",
            json={"sender_id": random.randint(1, 50), "recipient_id": random.randint(1, 50), "content": "load test message"},
        )


class StepLoadShape(LoadTestShape):
    """(users, spawn_rate)：每階前 10–20 秒爬完。跑完最後一階回傳 None，Locust 自動結束。"""

    steps = [(5, 5), (10, 10)] if SMOKE else [(10, 10), (100, 50), (1000, 100), (2000, 100), (3000, 100)]
    step_seconds = 3 if SMOKE else STEP_SECONDS

    def tick(self) -> tuple[int, float] | None:
        step = int(self.get_run_time() // self.step_seconds)
        if step >= len(self.steps):
            return None
        return self.steps[step]
