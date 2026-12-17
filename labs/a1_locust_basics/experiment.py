"""A1 的實驗規格：只動 users 數（10 / 50 / 100），看 RPS 怎麼跟著變。

DB_POOL_SIZE=20 是刻意的：這個 lab 要看 wait_time 決定 RPS，pool 不能先變成瓶頸。
100 users 時 posts ≈ 36 RPS，每次佔住連線 ~0.1s（pg_sleep 100ms）
→ 平均同時佔 36 × 0.1 ≈ 4 條（Little's Law）。預設 5 條會接近滿載、開始排隊灌水 p95；
20 條留 4–5 倍餘裕，sync + async 兩個 pool 共 40 條，離 max_connections=200 很遠。
"""

from labkit.spec import AppConfig, Experiment, Run

USER_CLASS = "SocialBrowser"
USERS = (10, 50, 100)
WAIT_MIN_S, WAIT_MAX_S = 1, 3  # 與 locustfile 的預設一致；以 env 傳入，run.json 留紀錄
DELAY_MS = 100  # /async/posts 的 pg_sleep
SPAWN_RATE = 50  # 100 users 2 秒內到齊
DURATION_S = 40
APP = AppConfig(db_pool_size=20)

EXPERIMENT = Experiment(
    lab="a1_locust_basics",
    question="Locust 報表怎麼讀？為什麼 RPS ≠ users 數？",
    runs=[
        Run(
            id=f"users{u}",
            label=f"{u} users",
            user_classes=[USER_CLASS],
            users=u,
            spawn_rate=SPAWN_RATE,
            duration_s=DURATION_S,
            app=APP,
            locust_env={
                "WAIT_MIN_S": str(WAIT_MIN_S),
                "WAIT_MAX_S": str(WAIT_MAX_S),
                "DELAY_MS": str(DELAY_MS),
            },
            # 讓 stats_history 的 p95 變成「近 10 秒滑動窗」（同 Web UI 的 Charts）；
            # 不加的話是「開跑至今的累積值」，時間序列會被前段拖平
            extra_args=["--csv-full-history"],
            params={"users": u, "user_class": USER_CLASS},
        )
        for u in USERS
    ],
)
