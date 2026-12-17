"""C1 的實驗規格。

    replicas 掃描   1 / 2 / 3 / 4 個 Pod（每個 1 worker、limit 1 核、pool 20），users = 100 × Pod 數；重複兩次
    workers 對照    1 個 Pod 開 2 / 4 個 uvicorn worker（limit 2 / 4 核、記憶體上限跟著放大），
                    users 與 pool（每個 worker 一份）和「2 / 4 個 Pod」那兩輪相同；重複兩次
    超出預算        4 個 Pod × pool 30：4 × 2 engine × 30 = 240 > max_connections 200
    卡住的對照      2 個 process 被 A3 的 sync-sleep 卡住：1 Pod × 2 workers vs 2 Pods × 1 worker（同 B3 的流量、150 秒）
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

USERS_PER_POD = 100
DELAY_MS = 20
DURATION_S = 30
POOL = 20
REPLICAS = (1, 2, 3, 4)
WORKERS = {2: ("2", "512Mi"), 4: ("4", "1Gi")}


def _replicas(n: int, rep: int) -> Run:
    return Run(
        id=f"pods{n}_r{rep}",
        label=f"{n} Pod × 1 worker · 第 {rep} 次",
        users=USERS_PER_POD * n,
        spawn_rate=USERS_PER_POD * n / 2,
        duration_s=DURATION_S,
        app=AppConfig(db_pool_size=POOL),
        locust_env={"DELAY_MS": str(DELAY_MS)},
        params={"mode": "async", "shape": "pods", "procs": n, "rep": rep},
        k8s=K8sConfig(replicas=n),
    )


def _workers(n: int, rep: int) -> Run:
    cpu, mem = WORKERS[n]
    return Run(
        id=f"workers{n}_r{rep}",
        label=f"1 Pod × {n} workers · 第 {rep} 次",
        users=USERS_PER_POD * n,
        spawn_rate=USERS_PER_POD * n / 2,
        duration_s=DURATION_S,
        app=AppConfig(db_pool_size=POOL),
        locust_env={"DELAY_MS": str(DELAY_MS)},
        params={"mode": "async", "shape": "workers", "procs": n, "rep": rep},
        k8s=K8sConfig(replicas=1, workers=n, cpu_limit=cpu, cpu_request=cpu, memory_limit=mem),
    )


OVERFLOW = Run(
    id="overflow_pool30",
    label="4 Pod × pool 30（240 條 > 200）",
    users=USERS_PER_POD * 4,
    spawn_rate=USERS_PER_POD * 2,
    duration_s=60,
    app=AppConfig(db_pool_size=30),
    locust_env={"DELAY_MS": str(DELAY_MS)},
    params={"mode": "async", "shape": "overflow", "procs": 4, "rep": 1},
    k8s=K8sConfig(replicas=4, wait_ready=False, settle_s=20),
)

STUCK_USERS = 20
STUCK_DURATION_S = 150


def _stuck(shape: str) -> Run:
    k8s = (
        K8sConfig(replicas=1, workers=2, cpu_limit="2", cpu_request="2", memory_limit="512Mi")
        if shape == "workers"
        else K8sConfig(replicas=2)
    )
    label = "1 Pod × 2 workers" if shape == "workers" else "2 Pods × 1 worker"
    return Run(
        id=f"stuck_{shape}2",
        label=f"{label}，被 sync-sleep 卡住",
        user_classes=["SyncSleepUser", "HealthzProbe"],
        users=STUCK_USERS + 1,
        spawn_rate=STUCK_USERS + 1,
        duration_s=STUCK_DURATION_S,
        app=AppConfig(db_pool_size=POOL),
        locust_env={"SLEEP_SECONDS": "1"},
        params={"mode": "async", "shape": f"stuck_{shape}", "procs": 2, "rep": 1},
        k8s=k8s,
    )


EXPERIMENT = Experiment(
    lab="c1_replicas",
    question="1 → 4 個 Pod，吞吐量線性成長嗎？1 Pod × N workers 和 N Pods × 1 worker 差在哪？",
    runs=[
        *[_replicas(n, 1) for n in REPLICAS],
        *[_workers(n, 1) for n in WORKERS],
        *[_replicas(n, 2) for n in reversed(REPLICAS)],
        *[_workers(n, 2) for n in reversed(WORKERS)],
        OVERFLOW,
        _stuck("workers"),
        _stuck("pods"),
    ],
)
