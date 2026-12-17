"""C1 — 1 → 4 個 Pod，吞吐量線性成長嗎？「1 Pod × N workers」和「N Pods × 1 worker」差在哪？

流量：每個 Pod 配 100 users（closed loop，constant(0)），打 /async/posts?delay_ms=20。
delay 只有 20ms：讓每個 Pod 的瓶頸落在 event loop 的 CPU（A4、A5 的「一個 process ≈ 一顆核心」），
加 Pod 才是在加 CPU；如果瓶頸是 pool，加 Pod 只是在加 pool。

跑法（labkit）
    uv run python -m labkit run  c1_replicas
    uv run python -m labkit plot c1_replicas

跑法（手動）
    kubectl --context orbstack apply -f labs/c1_replicas/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/c1_replicas/manifests/
    kubectl --context orbstack -n loadtest scale deploy/app --replicas=2
    kubectl --context orbstack -n loadtest rollout status deploy/app
    docker compose run --rm --no-deps locust -f /mnt/labs/c1_replicas/locustfile.py \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 200 -r 100 -t 30s
    # 每個 Pod 分到多少：看各 Pod 的 CPU
    kubectl --context orbstack -n loadtest top pods
    # PG 那邊有幾條連線
    kubectl --context orbstack -n loadtest exec deploy/db -- psql -U app -d social -c \\
        "select count(*) from pg_stat_activity where backend_type='client backend'"

卡住的對照（stuck_*）：同 B3 的流量 —— SyncSleepUser 打 A3 的 /experiments/sync-sleep（time.sleep 卡住
event loop），加 1 個 HealthzProbe 每 0.5 秒打 /healthz。比較「1 Pod × 2 workers」和「2 Pods × 1 worker」
被卡住時，健康檢查和 K8s 看到的是什麼。
"""

import os

from locust import FastHttpUser, HttpUser, constant, task

DELAY_MS = int(os.getenv("DELAY_MS", "20"))
SLEEP_SECONDS = float(os.getenv("SLEEP_SECONDS", "1"))


class FeedUser(FastHttpUser):
    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")


class SyncSleepUser(HttpUser):
    """同 A3 實驗 A／B3：async def 裡的 time.sleep，卡住所在的那條 event loop。"""

    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def sync_sleep(self) -> None:
        self.client.get(f"/experiments/sync-sleep?seconds={SLEEP_SECONDS:g}", name="/experiments/sync-sleep")


class HealthzProbe(HttpUser):
    """固定 1 個：每 0.5 秒打 /healthz、逾時 5 秒 —— 和 kubelet 的 livenessProbe 打同一個端點。"""

    host = "http://app:8000"
    fixed_count = 1
    wait_time = constant(0.5)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz", name="/healthz (probe)", timeout=5)
