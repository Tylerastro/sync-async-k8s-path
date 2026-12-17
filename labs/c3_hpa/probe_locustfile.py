"""C3 的旁支檢查：攻擊端到 K8s 的網路路徑，同時撐得住幾條連線？

C3 的 hpa 那輪，2 個 Pod 都 Ready，3,000 users 的 RPS 卻和 1 個 Pod 一樣（約 488），第 2 個 Pod 幾乎沒有 CPU。
懷疑卡在 Pod 前面（攻擊機 → Service 這條路）。這裡用最便宜的 /healthz 排除靶機本身：
每個 user 一條 keep-alive 連線、每 2 秒打一次，理論 RPS = users ÷ 2。

階梯：500 → 1000 → 1500 → 2000 → 2500 users，每階 STEP_SECONDS 秒（預設 20）。

跑法：見 conn_probe.py（compose 的 locust → Service、compose 的 locust → Pod IP、叢集內的 locust Pod → Service）。
"""

import os

from locust import FastHttpUser, LoadTestShape, constant, task

STEP_SECONDS = int(os.getenv("STEP_SECONDS", "20"))


class ConnUser(FastHttpUser):
    wait_time = constant(2)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz")


class StepShape(LoadTestShape):
    steps = [(500, 250), (1000, 250), (1500, 250), (2000, 250), (2500, 250)]

    def tick(self) -> tuple[int, float] | None:
        step = int(self.get_run_time() // STEP_SECONDS)
        if step >= len(self.steps):
            return None
        return self.steps[step]
