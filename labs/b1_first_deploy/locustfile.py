"""B1 — 同一個靶機搬上 K8s：和 compose 比，效能差多少？

攻擊腳本和 A5 相同（200 users、/{async,sync}/posts?delay_ms=50、FastHttpUser、constant(0)），
差別只在 --host：compose 打 http://app:8000，K8s 打 Service 的叢集 DNS。

跑法（labkit —— compose 與 K8s 交錯各跑兩次，自動部署、驗證、採樣）
    uv run python -m labkit run  b1_first_deploy
    uv run python -m labkit plot b1_first_deploy

跑法（手動，K8s 那一半）
    docker compose down -v                                   # compose 的靶機先關掉，兩邊不能同時吃 CPU
    docker compose build app                                 # image 和 compose 同一顆：loadtest-app:stage2
    kubectl --context orbstack apply -f labs/b1_first_deploy/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/b1_first_deploy/manifests/
    kubectl --context orbstack -n loadtest rollout status deploy/db
    kubectl --context orbstack -n loadtest rollout status deploy/app
    kubectl --context orbstack -n loadtest get pods -o wide
    # Locust 仍然跑在 compose 的 locust 容器（cpuset 4-7），打 Service 的叢集 DNS：
    docker compose run --rm --no-deps locust -f /mnt/labs/b1_first_deploy/locustfile.py AsyncPostsUser \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 200 -r 100 -t 30s

    # 收拾（K8s 版的 compose down）
    kubectl --context orbstack -n loadtest delete deploy --all
"""

import os

from locust import FastHttpUser, constant, task

DELAY_MS = int(os.getenv("DELAY_MS", "50"))


class AsyncPostsUser(FastHttpUser):
    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")


class SyncPostsUser(FastHttpUser):
    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def posts_sync(self) -> None:
        self.client.get(f"/sync/posts?delay_ms={DELAY_MS}", name="/sync/posts")
