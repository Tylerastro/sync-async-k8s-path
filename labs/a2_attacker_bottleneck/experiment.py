"""A2 的實驗規格：同一個靶機、同一組攻擊參數，只換攻擊武器。

打 /healthz（不碰 DB）：靶機每個請求的成本趨近於零，任何上限都先暴露在攻擊機身上。
三輪之間只差一個變因：HttpUser → FastHttpUser（換 HTTP client）→ --processes 4（換成多核）。
"""

from labkit.spec import Experiment, Run

USERS = 300
SPAWN_RATE = 100  # 3 秒內到齊
DURATION_S = 30

EXPERIMENT = Experiment(
    lab="a2_attacker_bottleneck",
    question="量到的是靶機，還是 Locust 自己的極限？",
    runs=[
        Run(
            id="httpuser",
            label="HttpUser",
            user_classes=["SlowAttacker"],
            users=USERS,
            spawn_rate=SPAWN_RATE,
            duration_s=DURATION_S,
            params={"client": "HttpUser", "processes": 1},
        ),
        Run(
            id="fasthttpuser",
            label="FastHttpUser",
            user_classes=["FastAttacker"],
            users=USERS,
            spawn_rate=SPAWN_RATE,
            duration_s=DURATION_S,
            params={"client": "FastHttpUser", "processes": 1},
        ),
        Run(
            id="fasthttpuser_p4",
            label="FastHttpUser × 4 processes",
            user_classes=["FastAttacker"],
            users=USERS,
            spawn_rate=SPAWN_RATE,
            duration_s=DURATION_S,
            processes=4,  # locust 容器 cpuset 4-7，剛好 4 核
            params={"client": "FastHttpUser", "processes": 4},
        ),
    ],
)
