"""Experiment 規格 —— 每個 lab 的 experiment.py 用這些 model 宣告「要跑哪幾輪」。

一輪（Run）= 一組固定條件 + 一次 Locust headless。
鐵則 2「一次只改一個變因」落實在這裡：同一個 Experiment 的 runs 之間只該有一個欄位不同。
"""

from typing import Literal

from pydantic import BaseModel, Field


class AppConfig(BaseModel):
    """靶機（app 容器）的旋鈕。和上一輪不同時，runner 會帶新 env 重建 app 容器。"""

    db_pool_size: int = 5
    threadpool_size: int = 40

    def env(self) -> dict[str, str]:
        return {
            "DB_POOL_SIZE": str(self.db_pool_size),
            "THREADPOOL_SIZE": str(self.threadpool_size),
        }


class K8sAction(BaseModel):
    """壓測進行到 at_s 秒時執行一個 kubectl 動作（runner 自動加上 --context / -n）。例如 B4 的換版。"""

    at_s: float
    kubectl: list[str] = Field(description='例如 ["set", "env", "deploy/app", "APP_VERSION=v2"]')
    label: str


class K8sConfig(BaseModel):
    """K8s 模式的旋鈕。Run.k8s 有值 → 這一輪部署到 OrbStack K8s，而不是 compose。

    runner 讀 labs/<lab>/<manifests>/*.yaml，依這些欄位（與 Run.app 的 pool / threadpool）改寫
    Deployment/app 後 apply；None = 沿用 manifests 原本的值。改寫後的完整 YAML 存進 results/<run>/manifests.yaml。
    """

    manifests: str = "manifests"
    exclude: list[str] = Field(default_factory=list, description="不要 apply 的檔名，例如 hpa.yaml")
    replicas: int | None = None
    workers: int = Field(default=1, description="uvicorn --workers；每個 worker 各有一份 pool")
    cpu_limit: str | None = None
    cpu_request: str | None = None
    memory_limit: str | None = None
    liveness: bool = Field(default=True, description="False = 拿掉 livenessProbe（B3 的對照組）")
    strategy: Literal["RollingUpdate", "Recreate"] | None = None
    db_max_connections: int | None = None
    pre_stop_sleep_s: int | None = Field(default=None, description="None = 沿用 manifest；0 = 拿掉 preStop；N = preStop sleep N 秒")
    env: dict[str, str] = Field(default_factory=dict, description="app 容器額外的 env，例如 DATABASE_URL 改指 PgBouncer")
    deploy_env: dict[str, dict[str, str]] = Field(
        default_factory=dict, description="其他 Deployment 第一個容器的 env，例如 {'pgbouncer': {'DEFAULT_POOL_SIZE': '80'}}"
    )
    wait_ready: bool = Field(default=True, description="False = 刻意部署起不全的設定，不等全部 Ready")
    settle_s: float = Field(default=20, description="wait_ready=False 時，第一個 Pod Ready 後再等幾秒才開打")
    actions: list[K8sAction] = Field(default_factory=list)
    host_by_ip: bool = Field(
        default=False,
        description=(
            "True = Locust 直接打 Service 的 ClusterIP（仍經過 Service 的負載平衡），不查 DNS。"
            "上千條新連線時，compose 容器查叢集 DNS 會慢到每次 4 秒、卡住攻擊端（C3 實測）"
        ),
    )


class Run(BaseModel):
    id: str = Field(description="results/<id>/ 的資料夾名，例如 async_pool10")
    label: str = Field(description="圖例文字，例如 async · pool=10")
    user_classes: list[str] = Field(default_factory=list, description="空 = locustfile 內全部 User class")
    users: int | None = Field(default=None, description="None = 交給 locustfile 的 LoadTestShape")
    spawn_rate: float | None = None
    duration_s: int | None = None
    processes: int | None = Field(default=None, description="Locust --processes；5000 users 等級才需要")
    app: AppConfig = Field(default_factory=AppConfig)
    locust_env: dict[str, str] = Field(default_factory=dict, description="以 -e 傳進 locust 容器，例如 DELAY_MS")
    extra_args: list[str] = Field(default_factory=list, description="額外的 locust 參數，例如 --csv-full-history")
    params: dict[str, float | int | str] = Field(
        default_factory=dict, description="畫圖用的座標，例如 {'mode': 'async', 'pool': 10}"
    )
    reset_db: bool = Field(default=True, description="鐵則 3：每輪重置 DB（compose down → up），seed 一致才可比")
    k8s: K8sConfig | None = Field(default=None, description="有值 = 這一輪跑在 K8s（B、C 系列）；None = compose")


class Experiment(BaseModel):
    lab: str = Field(description="labs/ 底下的資料夾名，例如 a5_pool_starvation")
    question: str = Field(description="這個 lab 要回答的問題；寫進 run.json，也當圖的副標素材")
    runs: list[Run]
