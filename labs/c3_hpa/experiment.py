"""C3 的實驗規格：同一個階梯、同一組混合流量（A8 的 async 那輪），三種擴展設定。

    fixed1     固定 1 個 Pod（不 apply hpa.yaml）—— 對照 A8：同樣的流量打單一實例
    hpa        HPA：CPU 目標 60%、1 → 4 個 Pod，每個 Pod pool 50
    hpa_pool5  同上，但每個 Pod pool 5：請求卡在連線池、CPU 很低，HPA 看不到壓力
    fixed4     固定 4 個 Pod（不 apply hpa.yaml）—— 4 個 Pod 在使用者連進來之前就都在：撐不撐得到 3,000 users？

每個 Pod：1 個 uvicorn worker、requests = limits = 1 核、記憶體上限 256Mi。
app 經過 PgBouncer（transaction pooling、server 連線 150）連 PG：pool 是 client 端的，Pod 數變動不會撞 max_connections。

Locust 直接打 Service 的 ClusterIP（host_by_ip）：第一次正式跑用 DNS 名稱，上千條新連線時 compose 容器查叢集 DNS
每次要 4 秒，新使用者一直連不上，攻擊端變成瓶頸（那次的數據在 results/_dns_bottleneck_2026-12-17/，README 有說明）。
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

STEP_SECONDS = 90
STEPS = (10, 100, 1000, 2000, 3000)

EXPERIMENT = Experiment(
    lab="c3_hpa",
    question="打垮單一實例的階梯流量，HPA 跟得上嗎？新 Pod 多久能用？CPU 是對的指標嗎？",
    runs=[
        Run(
            id="fixed1",
            label="固定 1 Pod（pool 50）",
            user_classes=["SocialUser"],
            app=AppConfig(db_pool_size=50),
            locust_env={"STEP_SECONDS": str(STEP_SECONDS)},
            params={"case": "fixed1", "pool": 50},
            k8s=K8sConfig(replicas=1, exclude=["hpa.yaml"], host_by_ip=True),
        ),
        Run(
            id="hpa",
            label="HPA 1→4（pool 50）",
            user_classes=["SocialUser"],
            app=AppConfig(db_pool_size=50),
            locust_env={"STEP_SECONDS": str(STEP_SECONDS)},
            params={"case": "hpa", "pool": 50},
            k8s=K8sConfig(host_by_ip=True),
        ),
        Run(
            id="fixed4",
            label="固定 4 Pod（pool 50）",
            user_classes=["SocialUser"],
            app=AppConfig(db_pool_size=50),
            locust_env={"STEP_SECONDS": str(STEP_SECONDS)},
            params={"case": "fixed4", "pool": 50},
            k8s=K8sConfig(replicas=4, exclude=["hpa.yaml"], host_by_ip=True),
        ),
        Run(
            id="hpa_pool5",
            label="HPA 1→4（pool 5）",
            user_classes=["SocialUser"],
            app=AppConfig(db_pool_size=5),
            locust_env={"STEP_SECONDS": str(STEP_SECONDS)},
            params={"case": "hpa_pool5", "pool": 5},
            k8s=K8sConfig(host_by_ip=True),
        ),
    ],
)
