"""第 1 章的數字：A3（blocking 呼叫）、A4（users 掃描）、A6（threadpool 掃描）。"""

from pydantic import BaseModel

from videokit.labdata import endpoint_row, mean_cpu, r1, r2, runs, steady_cpu


class A3Run(BaseModel):
    id: str
    label: str
    endpoint: str
    rps: float
    p95_ms: float
    probe_p95_ms: float
    probe_requests: int
    probe_failures: int
    app_cpu: float


class A3(BaseModel):
    users: int  # 主角 users（不含探針）
    sleep_s: float
    fib_n: int
    probe_interval_s: float
    probe_timeout_s: float
    runs: list[A3Run]


class SweepPoint(BaseModel):
    x: int  # users 或 threadpool
    sync_rps: float
    async_rps: float
    sync_p95_ms: float
    async_p95_ms: float
    sync_cpu: float
    async_cpu: float
    sync_cpu_steady: float
    async_cpu_steady: float
    sync_cpu_ms: float  # 每請求 CPU = 整輪平均 CPU ÷ RPS
    async_cpu_ms: float


class Sweep(BaseModel):
    users: int | None  # 固定的 users（A6）；A4 的 users 是變因
    pool: int
    threadpool: int | None  # 固定的 threadpool（A4）
    delay_ms: int
    points: list[SweepPoint]


class Ch01(BaseModel):
    a3: A3
    a4: Sweep
    a6: Sweep


def _point(x: int, s, a) -> SweepPoint:
    return SweepPoint(
        x=x, sync_rps=r2(s.summary.rps), async_rps=r2(a.summary.rps),
        sync_p95_ms=s.summary.p95_ms, async_p95_ms=a.summary.p95_ms,
        sync_cpu=r1(mean_cpu(s, "app")), async_cpu=r1(mean_cpu(a, "app")),
        sync_cpu_steady=r1(steady_cpu(s, "app")), async_cpu_steady=r1(steady_cpu(a, "app")),
        sync_cpu_ms=r2(mean_cpu(s, "app") / 100 * 1000 / s.summary.rps), async_cpu_ms=r2(mean_cpu(a, "app") / 100 * 1000 / a.summary.rps),
    )  # fmt: skip


def build() -> Ch01:
    a3 = runs("a3_event_loop")
    a3_runs = []
    for rid in ("b_async_sleep", "a_sync_sleep", "c_cpu"):
        r = a3[rid]
        main = r.endpoints[~r.endpoints.name.str.contains("healthz")].iloc[0]
        probe = endpoint_row(r, "/healthz (probe)")
        a3_runs.append(
            A3Run(
                id=rid, label=r.run.label, endpoint=str(main["name"]), rps=r2(main.rps), p95_ms=float(main.p95_ms),
                probe_p95_ms=float(probe.p95_ms), probe_requests=int(probe.requests), probe_failures=int(probe.failures), app_cpu=r1(mean_cpu(r, "app")),
            )  # fmt: skip
        )
    env = a3["a_sync_sleep"].run.locust_env
    probes = 1
    a3m = A3(
        users=a3["a_sync_sleep"].run.users - probes, sleep_s=float(env["SLEEP_SECONDS"]), fib_n=int(env["FIB_N"]),
        probe_interval_s=float(env["PROBE_INTERVAL_S"]), probe_timeout_s=float(env["PROBE_TIMEOUT_S"]), runs=a3_runs,
    )  # fmt: skip

    a4 = runs("a4_sync_vs_async_db")
    ref = a4["async_u50"]
    a4m = Sweep(
        users=None, pool=ref.app.db_pool_size, threadpool=ref.app.threadpool_size, delay_ms=int(ref.run.locust_env["DELAY_MS"]),
        points=[_point(u, a4[f"sync_u{u}"], a4[f"async_u{u}"]) for u in (50, 100, 200, 400)],
    )  # fmt: skip

    a6 = runs("a6_threadpool")
    ref = a6["sync_tp20"]
    a6m = Sweep(
        users=ref.run.users, pool=ref.app.db_pool_size, threadpool=None, delay_ms=int(ref.run.locust_env["DELAY_MS"]),
        points=[_point(tp, a6[f"sync_tp{tp}"], a6[f"async_tp{tp}"]) for tp in (20, 40, 80, 160)],
    )  # fmt: skip
    return Ch01(a3=a3m, a4=a4m, a6=a6m)
