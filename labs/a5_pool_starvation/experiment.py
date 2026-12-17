"""A5 的實驗規格：DB_POOL_SIZE 10 → 100 × sync / async，攻擊參數全部固定。

pool 小時兩邊都卡在 pool（理論上限相同），pool 超過 threadpool（40）後 sync 才多一層瓶頸 ——
兩條線從哪裡分開，就是這個 lab 的答案。
"""

from labkit.spec import AppConfig, Experiment, Run

POOLS = (10, 20, 50, 100)  # ≤ 100：兩個 engine 各開一份，PG max_connections=200
USERS = 200
DELAY_MS = 50
DURATION_S = 30
THREADPOOL = 40
USER_CLASS = {"async": "AsyncPoolProbeUser", "sync": "SyncPoolProbeUser"}

EXPERIMENT = Experiment(
    lab="a5_pool_starvation",
    question="pool 多大，async 才開始有優勢？",
    runs=[
        Run(
            id=f"{mode}_pool{pool}",
            label=f"{mode} · pool={pool}",
            user_classes=[USER_CLASS[mode]],
            users=USERS,
            spawn_rate=USERS / 2,  # 2 秒內全部就位
            duration_s=DURATION_S,
            app=AppConfig(db_pool_size=pool, threadpool_size=THREADPOOL),
            locust_env={"DELAY_MS": str(DELAY_MS)},
            params={"mode": mode, "pool": pool},
        )
        for pool in POOLS
        for mode in ("async", "sync")
    ],
)
