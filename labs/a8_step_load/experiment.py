"""A8 要跑的兩輪：同一個階梯（StepLoadShape）、同一組混合流量，只換打 async 還是 sync。

users=None → 人數交給 locustfile 的 StepLoadShape；user_classes 一定要指定，
否則 shape 會把人數分給兩個 class（sync / async 混打）。

單一 Locust process（processes=None）：runner 才會加 --csv-full-history，
stats_history 的 p95 才是近 10 秒滑動窗。--processes 和 --csv-full-history 不相容，
少了它 p95 時間序列變成「開跑至今的累積值」，嚴重落後於崩潰的時間點（見 locustfile docstring）。
容量夠：單 process FastHttpUser 在 A2 打 /healthz 約 24k RPS，
5000 users × wait 1–3s ≈ 2500 RPS；攻擊機 CPU 有採樣，真的吃滿會在 resources 圖上現形。
"""

from labkit.spec import AppConfig, Experiment, Run

POOL = 100
# 原版（results/_archive_2026-06-05/）每階 120s；這一輪用 60s，兩輪合計約 8 分鐘的壓測
STEP_SECONDS = 60

EXPERIMENT = Experiment(
    lab="a8_step_load",
    question="單一實例的崩潰點在哪？sync 和 async 誰先倒？",
    runs=[
        Run(
            id=mode,
            label=f"{mode} · /{mode}/*",
            user_classes=[user_class],
            users=None,
            app=AppConfig(db_pool_size=POOL),
            locust_env={"STEP_SECONDS": str(STEP_SECONDS)},
            params={"mode": mode},
        )
        for mode, user_class in (("async", "SocialUser"), ("sync", "SyncSocialUser"))
    ],
)
