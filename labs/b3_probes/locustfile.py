"""B3 — A3 的 sync-sleep 打到有 livenessProbe 的 Pod 會怎樣？

和 A3 實驗 A 同一組流量：20 個 SyncSleepUser 打 /experiments/sync-sleep?seconds=1
（async def 裡呼叫 time.sleep，整條 event loop 被卡住），外加 1 個 HealthzProbe 每 0.5 秒打 /healthz。
差別只在靶機跑在 K8s 上、帶著 readinessProbe 與 livenessProbe。

跑法（labkit —— 有 liveness / 沒有 liveness 各一輪，每秒記錄 Pod 狀態）
    uv run python -m labkit run  b3_probes
    uv run python -m labkit plot b3_probes

跑法（手動）
    kubectl --context orbstack apply -f labs/b3_probes/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/b3_probes/manifests/
    docker compose run --rm --no-deps locust -f /mnt/labs/b3_probes/locustfile.py SyncSleepUser HealthzProbe \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 21 -r 21 -t 150s
    # 另開一個 terminal 看 Pod 狀態與 probe 失敗的事件：
    kubectl --context orbstack -n loadtest get pods -w
    kubectl --context orbstack -n loadtest get events -w --field-selector involvedObject.kind=Pod
"""

import os

from locust import HttpUser, constant, task

SLEEP_SECONDS = float(os.getenv("SLEEP_SECONDS", "1"))
PROBE_INTERVAL_S = float(os.getenv("PROBE_INTERVAL_S", "0.5"))
PROBE_TIMEOUT_S = float(os.getenv("PROBE_TIMEOUT_S", "5"))


class SyncSleepUser(HttpUser):
    """A3 實驗 A：time.sleep 卡死整條 event loop。"""

    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def sync_sleep(self) -> None:
        self.client.get(f"/experiments/sync-sleep?seconds={SLEEP_SECONDS:g}", name="/experiments/sync-sleep")


class HealthzProbe(HttpUser):
    """固定 1 個：每 0.5 秒打 /healthz（逾時 5 秒），和 kubelet 的 livenessProbe 看到的是同一個端點。"""

    host = "http://app:8000"
    fixed_count = 1
    wait_time = constant(PROBE_INTERVAL_S)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz", name="/healthz (probe)", timeout=PROBE_TIMEOUT_S)
