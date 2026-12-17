"""A4 的實驗規格：users 50 → 400 × sync / async，其他條件全部固定。

pool 開到 100，讓 sync 的瓶頸落在 threadpool（40 條）而不是 pool ——
這樣兩條線的差距才是「併發模型」的差距。
"""

from labkit.spec import AppConfig, Experiment, Run

USERS = (50, 100, 200, 400)
DELAY_MS = 100
DURATION_S = 30
APP = AppConfig(db_pool_size=100, threadpool_size=40)
USER_CLASS = {"async": "AsyncPostsUser", "sync": "SyncPostsUser"}

EXPERIMENT = Experiment(
    lab="a4_sync_vs_async_db",
    question="真 DB I/O 下，sync 和 async 差多少？轉折點在哪？",
    runs=[
        Run(
            id=f"{mode}_u{users}",
            label=f"{mode} · {users} users",
            user_classes=[USER_CLASS[mode]],
            users=users,
            spawn_rate=users / 2,  # 2 秒內全部就位，整輪幾乎都是穩態
            duration_s=DURATION_S,
            app=APP,
            locust_env={"DELAY_MS": str(DELAY_MS)},
            params={"mode": mode, "users": users},
        )
        for users in USERS
        for mode in ("async", "sync")
    ],
)
