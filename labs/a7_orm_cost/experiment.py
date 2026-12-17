"""A7 要跑的六輪：3 層（raw / core / orm）× 2 模式（sync / async）。

攻擊參數、pool、delay 全部固定（和 A4、README Lesson 3 同條件），每輪只換打哪個端點。
"""

from labkit.spec import AppConfig, Experiment, Run

USERS = 100
DELAY_MS = 100
POOL = 100
DURATION_S = 45

LAYERS = ("raw", "core", "orm")  # 抽象層由薄到厚
MODES = ("async", "sync")

EXPERIMENT = Experiment(
    lab="a7_orm_cost",
    question="ORM 把 row 轉成物件的成本，吃掉 async 多少優勢？",
    runs=[
        Run(
            id=f"{mode}_{layer}",
            label=f"{mode} · {layer}",
            user_classes=["OrmCostUser"],
            users=USERS,
            spawn_rate=50,
            duration_s=DURATION_S,
            app=AppConfig(db_pool_size=POOL),
            locust_env={"MODE": mode, "LAYER": layer, "DELAY_MS": str(DELAY_MS)},
            params={"mode": mode, "layer": layer},
        )
        for layer in LAYERS
        for mode in MODES
    ],
)
