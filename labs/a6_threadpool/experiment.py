"""A6 的實驗規格：THREADPOOL_SIZE 20 → 160 × sync / async，其他條件全部固定。

async 也掃同樣四個值：threadpool 只管 `def` 端點，async 那條線該是平的 —— 那就是證據。
pool 固定 100：threadpool 超過 100 之後，多出來的 thread 只能排隊等 connection（瓶頸換人）。
"""

from labkit.spec import AppConfig, Experiment, Run

THREADPOOLS = (20, 40, 80, 160)
POOL = 100
USERS = 200
DELAY_MS = 100
DURATION_S = 30
USER_CLASS = {"sync": "SyncPostsUser", "async": "AsyncPostsUser"}

EXPERIMENT = Experiment(
    lab="a6_threadpool",
    question="threadpool 從 40 調大，sync 追得上 async 嗎？代價是什麼？",
    runs=[
        Run(
            id=f"{mode}_tp{threadpool}",
            label=f"{mode} · threadpool={threadpool}",
            user_classes=[USER_CLASS[mode]],
            users=USERS,
            spawn_rate=USERS / 2,  # 2 秒內全部就位
            duration_s=DURATION_S,
            app=AppConfig(db_pool_size=POOL, threadpool_size=threadpool),
            locust_env={"DELAY_MS": str(DELAY_MS)},
            params={"mode": mode, "threadpool": threadpool},
        )
        for threadpool in THREADPOOLS
        for mode in ("sync", "async")
    ],
)
