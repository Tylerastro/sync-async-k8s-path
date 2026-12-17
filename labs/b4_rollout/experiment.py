"""B4 的實驗規格：同一組流量跑 120 秒，第 30 秒「部署新版本」（改 Pod template 的一個 env）。

    rolling             manifests 原樣：RollingUpdate maxSurge 1 / maxUnavailable 0，preStop sleep 5
    rolling_no_prestop  同上但拿掉 preStop —— 看 preStop 到底擋掉了什麼
    recreate            Recreate：先全部停掉再重建
    deadlock            RollingUpdate，但 pool 開到 50：2 Pod × 2 engine × 50 = 200 = max_connections，
                        換版多出來的 Pod 拿不到連線
"""

from labkit.spec import AppConfig, Experiment, K8sAction, K8sConfig, Run

USERS = 100
DELAY_MS = 50
WAIT_S = 0.1
DURATION_S = 120
ROLLOUT_AT_S = 30
REPLICAS = 2
ROLLOUT = K8sAction(at_s=ROLLOUT_AT_S, kubectl=["set", "env", "deploy/app", "-c", "app", "APP_VERSION=v2"], label="換版")


def _run(run_id: str, label: str, *, pool: int = 30, **k8s) -> Run:
    return Run(
        id=run_id,
        label=label,
        user_classes=["FeedUser"],
        users=USERS,
        spawn_rate=USERS,
        duration_s=DURATION_S,
        app=AppConfig(db_pool_size=pool, threadpool_size=40),
        locust_env={"DELAY_MS": str(DELAY_MS), "WAIT_S": str(WAIT_S)},
        params={"case": run_id, "pool": pool},
        k8s=K8sConfig(replicas=REPLICAS, actions=[ROLLOUT], **k8s),
    )


EXPERIMENT = Experiment(
    lab="b4_rollout",
    question="部署新版本時會掉多少請求？",
    runs=[
        _run("rolling", "RollingUpdate + preStop 5s"),
        _run("rolling_no_prestop", "RollingUpdate，沒有 preStop", pre_stop_sleep_s=0),
        _run("recreate", "Recreate", strategy="Recreate"),
        _run("deadlock", "RollingUpdate，pool 50（連線預算翻倍）", pool=50),
    ],
)
