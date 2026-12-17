"""B3 的實驗規格：同一組 sync-sleep 流量，靶機有 / 沒有 livenessProbe（readinessProbe 兩輪都有）。

跑 150 秒：livenessProbe 每 10 秒一次、連 3 次失敗才重啟（從第一次失敗到重啟約 20–30 秒），
時間太短只看得到第一次重啟。
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

MAIN_USERS = 20
DURATION_S = 150
LOCUST_ENV = {"SLEEP_SECONDS": "1", "PROBE_INTERVAL_S": "0.5", "PROBE_TIMEOUT_S": "5"}

EXPERIMENT = Experiment(
    lab="b3_probes",
    question="A3 的 sync-sleep 打到有 livenessProbe 的 Pod 會怎樣？",
    runs=[
        Run(
            id=run_id,
            label=label,
            user_classes=["SyncSleepUser", "HealthzProbe"],
            users=MAIN_USERS + 1,
            spawn_rate=MAIN_USERS + 1,
            duration_s=DURATION_S,
            app=AppConfig(db_pool_size=50, threadpool_size=40),
            locust_env=LOCUST_ENV,
            params={"liveness": liveness},
            k8s=K8sConfig(liveness=liveness),
        )
        for run_id, label, liveness in (
            ("liveness", "readiness + liveness", True),
            ("no_liveness", "只有 readiness（拿掉 liveness）", False),
        )
    ],
)
