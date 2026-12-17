"""B1 的實驗規格：同一顆 image、同一組旋鈕，compose 與 K8s 各跑 async / sync，交錯重複兩次。

順序是 ABBA（compose → K8s → K8s → compose）：同一台 VM 的狀態會隨時間漂移，
交錯排列讓漂移平均分到兩邊，不會全部算到某一個平台頭上。
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

USERS = 200
DELAY_MS = 50
DURATION_S = 30
APP = AppConfig(db_pool_size=50, threadpool_size=40)
USER_CLASS = {"async": "AsyncPostsUser", "sync": "SyncPostsUser"}
ORDER = {1: ("compose", "k8s"), 2: ("k8s", "compose")}


def _run(platform: str, mode: str, rep: int) -> Run:
    return Run(
        id=f"{platform}_{mode}_r{rep}",
        label=f"{platform} · {mode} · 第 {rep} 次",
        user_classes=[USER_CLASS[mode]],
        users=USERS,
        spawn_rate=USERS / 2,
        duration_s=DURATION_S,
        app=APP,
        locust_env={"DELAY_MS": str(DELAY_MS)},
        params={"platform": platform, "mode": mode, "rep": rep, "case": f"{mode} · 第 {rep} 次"},
        k8s=K8sConfig() if platform == "k8s" else None,
    )


EXPERIMENT = Experiment(
    lab="b1_first_deploy",
    question="同一個靶機搬上 K8s，效能差多少？",
    runs=[_run(platform, mode, rep) for rep in (1, 2) for platform in ORDER[rep] for mode in ("async", "sync")],
)
