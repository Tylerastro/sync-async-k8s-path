"""B2 的實驗規格：CPU limit 0.5 / 1 / 2 × sync / async，其餘條件與 B1 相同；整組重複兩次。

requests 固定 500m（≤ 最小的 limit）：單節點、沒有其他工作負載時 requests 不影響速度，
只影響排程與 HPA 的分母；這裡只讓 limit 變動。
第 2 次把 limit 的順序倒過來跑，讓時間漂移不會全部落在同一個 limit 上。
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

USERS = 200
DELAY_MS = 50
DURATION_S = 30
APP = AppConfig(db_pool_size=50, threadpool_size=40)
LIMITS = {"500m": 0.5, "1": 1.0, "2": 2.0}
USER_CLASS = {"async": "AsyncPostsUser", "sync": "SyncPostsUser"}


def _run(limit: str, mode: str, rep: int) -> Run:
    cores = LIMITS[limit]
    return Run(
        id=f"{mode}_cpu{cores:g}_r{rep}",
        label=f"{mode} · limit {cores:g} 核 · 第 {rep} 次",
        user_classes=[USER_CLASS[mode]],
        users=USERS,
        spawn_rate=USERS / 2,
        duration_s=DURATION_S,
        app=APP,
        locust_env={"DELAY_MS": str(DELAY_MS)},
        params={"mode": mode, "cpu_limit": cores, "rep": rep},
        k8s=K8sConfig(cpu_limit=limit, cpu_request="500m"),
    )


EXPERIMENT = Experiment(
    lab="b2_resources",
    question="CPU limit 從 0.5 加到 2，RPS 會跟著加嗎？",
    runs=[
        _run(limit, mode, rep)
        for rep in (1, 2)
        for limit in (list(LIMITS) if rep == 1 else list(reversed(LIMITS)))
        for mode in ("async", "sync")
    ],
)
