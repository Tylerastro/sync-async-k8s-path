"""第 2 章的數字：A4 async 的天花板、A5（pool 掃描）、A7（ORM 成本）、A8（階梯加壓）。"""

import math

import pandas as pd
from pydantic import BaseModel

from labs.a8_step_load.plot import APP_MEM_LIMIT_MIB, P95_BREAK_MS, Breaking
from videokit.labdata import mean_cpu, r1, r2, runs, steady_cpu


class A4Ceiling(BaseModel):
    users: list[int]
    async_rps: list[float]
    pool: int
    delay_ms: int
    pool_limit_rps: float  # pool ÷ delay
    cpu_at_peak: float  # async 200 users 的靶機 CPU（整輪平均）
    cpu_at_peak_steady: float  # 同一輪的穩態 CPU


class A5Point(BaseModel):
    pool: int
    sync_rps: float
    async_rps: float
    theory_rps: float  # pool ÷ delay
    async_cpu: float
    sync_cpu: float
    async_cpu_steady: float
    async_hold_ms: float  # Little's Law：pool ÷ RPS = 每條連線被一個請求佔多久
    sync_hold_ms: float
    async_p95_ms: float
    sync_p95_ms: float


class A5(BaseModel):
    users: int
    delay_ms: int
    threadpool: int
    points: list[A5Point]


class A7Layer(BaseModel):
    layer: str
    async_rps: float
    sync_rps: float
    lead: float
    async_cpu_ms: float  # 每個請求的靶機 CPU 時間 = 整輪平均 CPU ÷ RPS
    sync_cpu_ms: float
    async_cpu_steady: float  # async 的穩態 CPU%（沒有到 100%）
    async_avg_ms: float  # async 平均延遲


class A7(BaseModel):
    users: int
    pool: int
    delay_ms: int
    layers: list[A7Layer]


class A8Series(BaseModel):
    mode: str
    t: list[float]
    users: list[int]
    ok_rps: list[float]  # 只算成功的請求
    p95_ms: list[float | None]  # Locust 近 10 秒滑動窗
    mem_t: list[float]
    mem_mib: list[float]
    p95_break_users: int | None
    peak_ok_rps: float
    app_lost: bool
    # 1,000 users 那一階：去掉前 10 秒爬升，逐秒取樣的 5 秒滑動平均，取最小～最大
    step1000_ok_lo: float
    step1000_ok_hi: float
    step1000_p95_lo: float
    step1000_p95_hi: float
    step5000_p95_ms: float  # 5,000 users 那一階的中位數
    fail_ratio: float  # 整輪
    failures: int
    requests: int
    p95_break_t: float | None  # p95 第一次 ≥ 1 s 的時間
    p95_max_ms: float
    mem_full_t: float | None  # 記憶體第一次 ≥ 255 MiB（貼到 256 MiB 上限）的取樣時間
    mem_full_users: int | None  # 那個時間點的 users
    mem_full_cpu: float | None  # 那個取樣的靶機 CPU%
    app_gone_t: float | None  # 靶機最後一個資源取樣（之後容器不在了）
    errors: dict[str, int]  # 失敗種類 → 次數（locust_failures.csv）


class A8(BaseModel):
    step_s: int
    steps: list[int]
    pool: int
    threadpool: int
    mem_limit_mib: int
    p95_break_ms: int
    series: list[A8Series]


class Ch02(BaseModel):
    a4: A4Ceiling
    a5: A5
    a7: A7
    a8: A8


def _cpu_ms(r) -> float:
    return mean_cpu(r, "app") / 100 * 1000 / r.summary.rps


def _step_range(h, users: int, col: str, skip_s: float = 10, win: int = 5) -> tuple[float, float]:
    rows = h[h["users"] == users]
    rows = rows[rows["t_s"] >= rows["t_s"].min() + skip_s]
    m = rows[col].rolling(win).mean().dropna()
    return float(m.min()), float(m.max())


def _step_median(h, users: int, col: str, skip_s: float = 10) -> float:
    rows = h[h["users"] == users]
    rows = rows[rows["t_s"] >= rows["t_s"].min() + skip_s]
    return float(rows[col].median())


MEM_FULL_MIB = 255  # 記憶體上限 256 MiB；取樣到 255 以上就算頂到


def _first_t(h, mask) -> float | None:
    rows = h[mask]
    return float(rows["t_s"].iloc[0]) if len(rows) else None


def _mem_full(h, res) -> dict:
    app = res[res["role"] == "app"].groupby("t_s")[["cpu_pct", "mem_mib"]].sum()
    full = app[app["mem_mib"] >= MEM_FULL_MIB]
    if full.empty:
        return {"mem_full_t": None, "mem_full_users": None, "mem_full_cpu": None}
    t = float(full.index[0])
    users = int(h.iloc[(h["t_s"] - t).abs().argmin()]["users"])  # 兩份取樣的時間軸都從開跑起算，取最接近的那一秒
    return {"mem_full_t": r1(t), "mem_full_users": users, "mem_full_cpu": r1(full["cpu_pct"].iloc[0])}


def _errors(r) -> dict[str, int]:
    """失敗依例外種類加總：gaierror、ConnectionRefusedError、HTTP 500…"""
    path = r.dir / "locust_failures.csv"
    if not path.exists():
        return {}
    f = pd.read_csv(path)
    kind = f["Error"].str.extract(r"^(\w+)")[0]
    code = f["Error"].str.extract(r"code=(\d+)")[0]
    kind = kind.where(code.isna(), "HTTP " + code.fillna(""))
    return {k: int(v) for k, v in f.groupby(kind)["Occurrences"].sum().sort_values(ascending=False).items()}


def _steps(h) -> list[int]:
    """階梯的每一階：維持 20 秒以上的 users 數（排除爬升途中的值）。"""
    counts = h[h["users"] > 0].groupby("users").size()
    return sorted(int(u) for u, n in counts.items() if n >= 20)


def build() -> Ch02:
    a4 = runs("a4_sync_vs_async_db")
    us = [50, 100, 200, 400]
    ref = a4["async_u200"]
    pool, delay = ref.app.db_pool_size, int(ref.run.locust_env["DELAY_MS"])
    a4m = A4Ceiling(
        users=us, async_rps=[r2(a4[f"async_u{u}"].summary.rps) for u in us], pool=pool, delay_ms=delay,
        pool_limit_rps=pool / (delay / 1000), cpu_at_peak=r1(mean_cpu(ref, "app")),
        cpu_at_peak_steady=r1(steady_cpu(ref, "app")),
    )  # fmt: skip

    a5 = runs("a5_pool_starvation")
    ref = a5["async_pool10"]
    d5 = int(ref.run.locust_env["DELAY_MS"])
    a5m = A5(
        users=ref.run.users, delay_ms=d5, threadpool=ref.app.threadpool_size,
        points=[
            A5Point(
                pool=p, sync_rps=r2(a5[f"sync_pool{p}"].summary.rps), async_rps=r2(a5[f"async_pool{p}"].summary.rps),
                theory_rps=p / (d5 / 1000), async_cpu=r1(mean_cpu(a5[f"async_pool{p}"], "app")),
                sync_cpu=r1(mean_cpu(a5[f"sync_pool{p}"], "app")),
                async_cpu_steady=r1(steady_cpu(a5[f"async_pool{p}"], "app")),
                async_hold_ms=r1(p / a5[f"async_pool{p}"].summary.rps * 1000),
                sync_hold_ms=r1(p / a5[f"sync_pool{p}"].summary.rps * 1000),
                async_p95_ms=a5[f"async_pool{p}"].summary.p95_ms, sync_p95_ms=a5[f"sync_pool{p}"].summary.p95_ms,
            )
            for p in (10, 20, 50, 100)
        ],
    )  # fmt: skip

    a7 = runs("a7_orm_cost")
    ref = a7["async_raw"]
    layers = []
    for layer in ("raw", "core", "orm"):
        a, s = a7[f"async_{layer}"], a7[f"sync_{layer}"]
        layers.append(
            A7Layer(
                layer=layer, async_rps=r2(a.summary.rps), sync_rps=r2(s.summary.rps), lead=r2(a.summary.rps / s.summary.rps),
                async_cpu_ms=r2(_cpu_ms(a)), sync_cpu_ms=r2(_cpu_ms(s)),
                async_cpu_steady=r1(steady_cpu(a, "app")), async_avg_ms=r1(a.endpoints.iloc[0].avg_ms),
            )  # fmt: skip
        )
    a7m = A7(users=ref.run.users, pool=ref.app.db_pool_size, delay_ms=int(ref.run.locust_env["DELAY_MS"]), layers=layers)

    a8 = runs("a8_step_load")
    series = []
    for mode in ("async", "sync"):
        r = a8[mode]
        h = r.history
        b = Breaking.of(r)
        res = r.resources
        app = res[res["role"] == "app"].groupby("t_s")["mem_mib"].sum().reset_index()
        ok_rng = _step_range(h.assign(ok=h["rps"] - h["fail_rps"]), 1000, "ok")
        p95_rng = _step_range(h, 1000, "p95_ms")
        series.append(
            A8Series(
                mode=mode,
                t=[r1(v) for v in h["t_s"]],
                users=[int(v) for v in h["users"]],
                ok_rps=[r1(max(0.0, a - f)) for a, f in zip(h["rps"], h["fail_rps"])],
                p95_ms=[None if math.isnan(v) else float(v) for v in h["p95_ms"]],
                mem_t=[r1(v) for v in app["t_s"]],
                mem_mib=[r1(v) for v in app["mem_mib"]],
                p95_break_users=b.p95_users,
                peak_ok_rps=r1(b.peak_ok_rps),
                app_lost=b.app_lost,
                step1000_ok_lo=r1(ok_rng[0]), step1000_ok_hi=r1(ok_rng[1]),
                step1000_p95_lo=r1(p95_rng[0]), step1000_p95_hi=r1(p95_rng[1]),
                step5000_p95_ms=_step_median(h, 5000, "p95_ms"),
                fail_ratio=round(r.summary.fail_ratio, 4),
                failures=r.summary.failures,
                requests=r.summary.requests,
                p95_break_t=_first_t(h, h["p95_ms"] >= P95_BREAK_MS),
                p95_max_ms=float(h["p95_ms"].max()),
                **_mem_full(h, res),
                app_gone_t=r1(app["t_s"].max()) if b.app_lost else None,
                errors=_errors(r),
            )
        )
    ref = a8["async"]
    a8m = A8(
        step_s=int(ref.run.locust_env["STEP_SECONDS"]), steps=_steps(ref.history), pool=ref.app.db_pool_size,
        threadpool=ref.app.threadpool_size, mem_limit_mib=APP_MEM_LIMIT_MIB, p95_break_ms=P95_BREAK_MS, series=series,
    )  # fmt: skip
    return Ch02(a4=a4m, a5=a5m, a7=a7m, a8=a8m)
