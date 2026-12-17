"""第 0 章的數字：A1（封閉迴圈）、A4 一輪（Little's Law 核對）、A2（攻擊機瓶頸）。"""

from pydantic import BaseModel

from videokit.labdata import cpuset_cores, mean_cpu, r1, r2, runs, steady_cpu


class A1Run(BaseModel):
    users: int
    rps: float
    avg_ms: float  # 整輪平均回應時間（Aggregated）
    theory_rps: float  # users ÷ (平均 wait + 平均回應時間)


class A1(BaseModel):
    wait_min_s: float
    wait_max_s: float
    delay_ms: int
    pool: int
    runs: list[A1Run]


class Little(BaseModel):
    lab: str
    mode: str
    users: int
    rps: float
    predicted_ms: float  # users ÷ RPS
    measured_avg_ms: float
    delay_ms: int
    pool: int
    more_users: int  # 同一個 lab 加倍 users 的那一輪：RPS 不升，延遲變長
    more_rps: float
    more_avg_ms: float


class A2Run(BaseModel):
    id: str
    label: str  # experiment.py 的 run label，例如 HttpUser
    processes: int
    rps: float
    locust_cpu: float  # 整輪平均，100% = 1 核
    app_cpu: float
    app_cpu_steady: float  # 穩態：去掉前 5 秒與最後 2 秒（與 lab README 同定義）


class A2(BaseModel):
    users: int
    locust_cores: int
    runs: list[A2Run]


class Ch00(BaseModel):
    a1: A1
    little: Little
    a2: A2


def build() -> Ch00:
    a1 = runs("a1_locust_basics")
    first = a1["users10"]
    wmin = float(first.run.locust_env["WAIT_MIN_S"])
    wmax = float(first.run.locust_env["WAIT_MAX_S"])
    wait = (wmin + wmax) / 2
    a1_runs = []
    for rid in ("users10", "users50", "users100"):
        r = a1[rid]
        avg = float(r.endpoints.assign(w=r.endpoints.avg_ms * r.endpoints.requests).w.sum() / r.summary.requests)
        a1_runs.append(A1Run(users=r.run.users, rps=r2(r.summary.rps), avg_ms=r1(avg), theory_rps=r2(r.run.users / (wait + avg / 1000))))

    a4 = runs("a4_sync_vs_async_db")["async_u200"]
    ep = a4.endpoints.iloc[0]
    a4m = runs("a4_sync_vs_async_db")["async_u400"]
    little = Little(
        lab="A4", mode="async", users=a4.run.users, rps=r2(a4.summary.rps),
        predicted_ms=r1(a4.run.users / a4.summary.rps * 1000), measured_avg_ms=r1(ep.avg_ms),
        delay_ms=int(a4.run.locust_env["DELAY_MS"]), pool=a4.app.db_pool_size,
        more_users=a4m.run.users, more_rps=r2(a4m.summary.rps), more_avg_ms=r1(a4m.endpoints.iloc[0].avg_ms),
    )  # fmt: skip

    a2 = runs("a2_attacker_bottleneck")
    a2_runs = []
    for rid in ("httpuser", "fasthttpuser", "fasthttpuser_p4"):
        r = a2[rid]
        a2_runs.append(
            A2Run(
                id=rid, label=r.run.label, processes=r.run.processes or 1, rps=r1(r.summary.rps),
                locust_cpu=r1(mean_cpu(r, "locust")), app_cpu=r1(mean_cpu(r, "app")), app_cpu_steady=r1(steady_cpu(r, "app")),
            )  # fmt: skip
        )
    cores = cpuset_cores(a2["httpuser"].meta.cpusets["locust"])
    return Ch00(
        a1=A1(wait_min_s=wmin, wait_max_s=wmax, delay_ms=int(first.run.locust_env["DELAY_MS"]), pool=first.app.db_pool_size, runs=a1_runs),
        little=little,
        a2=A2(users=a2["httpuser"].run.users, locust_cores=cores, runs=a2_runs),
    )
