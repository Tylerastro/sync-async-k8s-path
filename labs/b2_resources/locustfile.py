"""B2 — CPU limit 從 0.5 加到 2，RPS 會跟著加嗎？

攻擊腳本和 B1 相同（200 users、/{async,sync}/posts?delay_ms=50、FastHttpUser、constant(0)）。
這個 lab 動的是靶機的 resources.limits.cpu。

跑法（labkit —— limit 0.5 / 1 / 2 × sync / async，重複兩次，每輪重新部署）
    uv run python -m labkit run  b2_resources
    uv run python -m labkit plot b2_resources

跑法（手動）
    kubectl --context orbstack apply -f labs/b2_resources/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/b2_resources/manifests/
    # 換 CPU limit：直接改 Deployment（會觸發 rollout，建立新的 Pod）
    kubectl --context orbstack -n loadtest set resources deploy/app -c app --limits=cpu=500m --requests=cpu=500m
    kubectl --context orbstack -n loadtest rollout status deploy/app
    docker compose run --rm --no-deps locust -f /mnt/labs/b2_resources/locustfile.py AsyncPostsUser \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 200 -r 100 -t 30s

    # 量 throttling：讀容器自己的 cgroup（壓測前後各一次，相減）
    kubectl --context orbstack -n loadtest exec deploy/app -c app -- cat /sys/fs/cgroup/cpu.stat
    #   nr_periods     經過了幾個 100ms 的週期
    #   nr_throttled   其中幾個週期把額度用完、被迫停下來
    #   throttled_usec 總共被停了多久

    # 改 pool（ConfigMap）之後要重建 Pod 才生效：
    kubectl --context orbstack -n loadtest patch configmap app-config -p '{"data":{"DB_POOL_SIZE":"20"}}'
    kubectl --context orbstack -n loadtest rollout restart deploy/app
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
