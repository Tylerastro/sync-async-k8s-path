"""第 4 章的數字：C1（加 Pod、workers vs Pods、卡住、連線預算）、C2（PgBouncer）、C3（階梯流量 + HPA）。

K8s 的時間軸用 labkit.k8s_results 讀，對齊 Locust 的 t=0。C3 每一階的數字直接用 labs/c3_hpa/plot.py 的
step_rows（每一階後半段的平均、p95 取逐 10 秒 p95 的中位數），和 README、課程同一個定義。
labs/c3_hpa/results/ 底下 `_` 開頭的資料夾是作廢的舊輪次，runs() 只讀 experiment.py 列出的 run，不會讀到。
"""

import csv
import re
from pathlib import Path
from statistics import mean

from pydantic import BaseModel

from labkit.k8s_results import load_k8s, per_second
from labs.c3_hpa.conn_probe import SCALE_AT_S, SCALE_STEP_SECONDS
from labs.c3_hpa.experiment import STEP_SECONDS, STEPS
from labs.c3_hpa.plot import _step_cpu, startups, step_rows
from videokit.labdata import mean_cpu, r1, r2, runs

ENGINES = 2  # app/db.py：每個 process 有 sync、async 兩個 engine
MAX_OVERFLOW = 0  # app/db.py：兩個 engine 都是 max_overflow=0


def _manifest_int(r, pattern: str) -> int:
    m = re.search(pattern, (r.dir / "manifests.yaml").read_text(encoding="utf-8"))
    if not m:
        raise SystemExit(f"{r.dir}/manifests.yaml 裡找不到 {pattern}")
    return int(m.group(1))


def _rng(vals: list[float]) -> list[float]:
    return [r1(min(vals)), r1(max(vals))]


# ---------- C1 ----------
class C1Pods(BaseModel):
    n: int
    rps: float  # 兩次平均
    runs: list[float]
    db_cpu: list[float]  # 兩次的範圍 [min, max]
    locust_cpu: list[float]


class C1Shape(BaseModel):
    procs: int
    pods_rps: float
    workers_rps: float
    workers_runs: list[float]


class C1Stuck(BaseModel):
    shape: str  # workers | pods
    no_ready_pct: float
    healthz_ok: int
    healthz_sent: int
    restarts: int


class C1Overflow(BaseModel):
    pods: int
    pool: int
    need: int
    max_connections: int
    ready: int
    pg_max: int
    restarts: int
    rps: float
    failures: int


class C1(BaseModel):
    users_per_pod: int
    delay_ms: int
    pool: int
    pods: list[C1Pods]
    linear_pct: float  # 4 Pod RPS ÷ (1 Pod RPS × 4)
    ratio: float
    shapes: list[C1Shape]
    stuck_users: int  # 打 sync-sleep 的 users（run.users 另含 1 個 /healthz 探針）
    stuck_s: int
    stuck: list[C1Stuck]
    overflow: C1Overflow


# ---------- C2 ----------
class C2(BaseModel):
    pods: int
    users: int
    server_conns: int  # PgBouncer DEFAULT_POOL_SIZE
    server_big: int
    held_ms: int
    short_direct: float
    short_bouncer: float
    short_pg_direct: int
    short_pg_bouncer: int
    held_direct: float
    held_bouncer: float
    held_bouncer_p95: list[float]
    held_big: float
    held_waiting: float  # PgBouncer 裡排隊的 client（平均，S 組 server 20）


# ---------- C3 ----------
class C3Step(BaseModel):
    users: int
    ok_rps: float
    p95_ms: float
    fail_pct: float


class C3Run(BaseModel):
    id: str
    t: list[float]
    users: list[int]
    ok: list[float]  # 逐秒成功 RPS
    p95_t: list[float]
    p95: list[float | None]
    ready_t: list[float]
    ready: list[int]
    steps: list[C3Step]
    failures_last: int  # 最後一階的失敗數


class HpaReading(BaseModel):
    t: float
    pct: float
    current: int
    desired: int


class C3Hpa(BaseModel):
    target: int
    max_replicas: int
    created: float
    ready: float
    active: float  # 新 Pod 的 CPU 第一次 > 10%
    old_cpu: float  # 2,000 users 那一階後半段
    new_cpu: float
    seen: list[float]  # HPA 看到的平均（t 300–361）
    seen_from: float
    cpu_t: list[float]
    cpu_old: list[float | None]
    cpu_new: list[float | None]
    hpa_t: list[float]
    hpa_pct: list[float | None]
    tolerance: float  # HPA 預設容忍度 10%（manifest 沒有另外設定）
    over_tol: list[HpaReading]  # 已有 2 個 Pod、HPA 看到的值超過目標 × (1 + 容忍度)，卻沒有再擴


class ScaleupProbe(BaseModel):
    """conn_probe.py scaleup：1,000 users 時手動加第 2 個 Pod，數每個 Pod 的 ESTABLISHED 連線。"""

    target: str
    users: int
    t_from: float
    t_to: float
    old: list[int]
    new: list[int]


class C3(BaseModel):
    steps: list[int]
    step_s: int
    pool: int
    server_conns: int
    runs: list[C3Run]
    hpa: C3Hpa
    probes: list[ScaleupProbe]


class Ch04(BaseModel):
    c1: C1
    c2: C2
    c3: C3


PROBE_CSV = Path(__file__).resolve().parents[2] / "labs/c3_hpa/results/conn_probe/scaleup_conns.csv"


def _scaleup_probe(target: str, t_from: float = SCALE_AT_S + 5, t_to: float = 3 * SCALE_STEP_SECONDS + 1) -> ScaleupProbe:
    """scale 到 2 之後、2,000 users 之前（conn_probe.py：每階 30 秒，t 60–90 是 1,000 users，t 75 scale）。"""
    with PROBE_CSV.open() as f:
        rows = [r for r in csv.DictReader(f) if r["target"] == target]
    first: dict[str, float] = {}
    for r in rows:
        first.setdefault(r["pod"], float(r["t_s"]))
    old_pod, new_pod = sorted(first, key=first.get)[:2]
    win = [r for r in rows if t_from <= float(r["t_s"]) < t_to]
    return ScaleupProbe(
        target=target, users=STEPS[int(t_from // SCALE_STEP_SECONDS)], t_from=t_from, t_to=t_to - 1,
        old=[int(r["established"]) for r in win if r["pod"] == old_pod],
        new=[int(r["established"]) for r in win if r["pod"] == new_pod],
    )  # fmt: skip


def build() -> Ch04:
    # ---------- C1 ----------
    c1 = runs("c1_replicas")
    ref = c1["pods1_r1"]
    pods = []
    for n in (1, 2, 3, 4):
        rs = [c1[f"pods{n}_r{i}"] for i in (1, 2)]
        pods.append(
            C1Pods(
                n=n, rps=r1(mean(r.summary.rps for r in rs)), runs=[r1(r.summary.rps) for r in rs],
                db_cpu=_rng([mean_cpu(r, "db") for r in rs]), locust_cpu=_rng([mean_cpu(r, "locust") for r in rs]),
            )  # fmt: skip
        )
    base, top = pods[0].rps, pods[-1].rps
    shapes = []
    for n in (2, 4):
        w = [c1[f"workers{n}_r{i}"].summary.rps for i in (1, 2)]
        shapes.append(C1Shape(procs=n, pods_rps=pods[n - 1].rps, workers_rps=r1(mean(w)), workers_runs=[r1(v) for v in w]))
    stuck = []
    for rid, shape in (("stuck_workers2", "workers"), ("stuck_pods2", "pods")):
        k = load_k8s(c1[rid])
        d = k.deploy
        hz = k.result.endpoints[k.result.endpoints["name"] == "/healthz (probe)"]
        stuck.append(
            C1Stuck(
                shape=shape, no_ready_pct=r1(float((d["pods_ready"] == 0).mean() * 100)),
                healthz_ok=int(hz["requests"].iloc[0] - hz["failures"].iloc[0]), healthz_sent=int(hz["requests"].iloc[0]),
                restarts=int(d["restarts"].max()),
            )  # fmt: skip
        )
    ov = c1["overflow_pool30"]
    ko = load_k8s(ov)
    n_ov = ov.run.params["procs"]
    overflow = C1Overflow(
        pods=n_ov, pool=ov.app.db_pool_size, need=n_ov * ENGINES * (ov.app.db_pool_size + MAX_OVERFLOW),
        max_connections=_manifest_int(ov, r"max_connections=(\d+)"), ready=int(ko.deploy["pods_ready"].median()),
        pg_max=int(ko.pg["total"].max()), restarts=int(ko.deploy["restarts"].max()), rps=r1(ov.summary.rps),
        failures=int(ov.summary.failures),
    )  # fmt: skip
    st = c1["stuck_pods2"]
    c1m = C1(
        users_per_pod=ref.run.users, delay_ms=int(ref.run.locust_env["DELAY_MS"]), pool=ref.app.db_pool_size,
        pods=pods, linear_pct=r1(top / (base * 4) * 100), ratio=r2(top / base), shapes=shapes,
        stuck_users=st.run.users - 1, stuck_s=int(st.run.duration_s), stuck=stuck, overflow=overflow,
    )  # fmt: skip

    # ---------- C2 ----------
    c2 = runs("c2_pgbouncer")

    def avg(case: str) -> float:
        return r1(mean(c2[f"{case}_r{i}"].summary.rps for i in (1, 2)))

    def pg_max(case: str) -> int:
        return int(max(load_k8s(c2[f"{case}_r{i}"]).pg["total"].max() for i in (1, 2)))

    sb = [c2[f"s_bouncer_pool20_r{i}"] for i in (1, 2)]
    c2ref = c2["s_bouncer_pool20_r1"]
    c2m = C2(
        pods=4, users=c2ref.run.users, server_conns=c2ref.run.params["srv"], server_big=c2["s_bouncer_srv80_r1"].run.params["srv"],
        held_ms=int(c2ref.run.locust_env["DELAY_MS"]) if "DELAY_MS" in c2ref.run.locust_env else 100,
        short_direct=avg("q_direct_pool20"), short_bouncer=avg("q_bouncer_pool20"),
        short_pg_direct=pg_max("q_direct_pool20"), short_pg_bouncer=pg_max("q_bouncer_pool20"),
        held_direct=avg("s_direct_pool20"), held_bouncer=avg("s_bouncer_pool20"),
        held_bouncer_p95=sorted(float(r.summary.p95_ms) for r in sb), held_big=avg("s_bouncer_srv80"),
        held_waiting=r1(mean(float(load_k8s(r).bouncer["cl_waiting"].mean()) for r in sb)),
    )  # fmt: skip

    # ---------- C3 ----------
    c3 = runs("c3_hpa")
    c3runs = []
    for rid in ("fixed1", "hpa", "fixed4"):
        r = c3[rid]
        k = load_k8s(r)
        ps = per_second(r)
        h = r.history
        d = k.deploy
        last = ps[ps["t_s"] >= (len(STEPS) - 1) * STEP_SECONDS]
        c3runs.append(
            C3Run(
                id=rid, t=[r1(v) for v in ps["t_s"]], users=[int(v) for v in h.set_index("t_s")["users"].reindex(ps["t_s"], method="nearest")],
                ok=[r1(v) for v in ps["ok_rps"]],
                p95_t=[r1(v) for v in h["t_s"]], p95=[None if v != v else float(v) for v in h["p95_ms"]],
                ready_t=[r1(v) for v in d["t"]], ready=[int(v) for v in d["pods_ready"]],
                steps=[C3Step(users=s.users, ok_rps=r1(s.ok_rps), p95_ms=s.p95_ms, fail_pct=r2(s.fail_pct)) for s in step_rows(k)],
                failures_last=int(last["fail_rps"].sum()),
            )  # fmt: skip
        )
    hr = c3["hpa"]
    kh = load_k8s(hr)
    new = startups(kh)[0]
    res = kh.resources
    app = res[res["role"] == "app"].copy()
    app["pod"] = app["container"].str.split("_").str[2]
    order = list(dict.fromkeys(app.sort_values("t")["pod"]))
    old_pod, new_pod = order[0], new.pod
    piv = app[app["pod"].isin([old_pod, new_pod])].pivot_table(index="t", columns="pod", values="cpu_pct").sort_index()
    d = kh.deploy
    seen_from = 300.0  # 2,000 users 那一階的後半段開始（t 300–361，與 C3 README 同一段）
    sw = d[(d["t"] >= seen_from) & (d["t"] < (STEPS.index(2000) + 1) * STEP_SECONDS + 1)]["hpa_cpu_pct"].dropna()
    tol = 0.1
    target = _manifest_int(hr, r"averageUtilization:\s*(\d+)")
    two = d[(d["hpa_current"] == 2) & (d["t"] < seen_from)].dropna(subset=["hpa_cpu_pct"])
    first = two[two["hpa_cpu_pct"].ne(two["hpa_cpu_pct"].shift())]
    over = [
        HpaReading(t=r1(row.t), pct=float(row.hpa_cpu_pct), current=int(row.hpa_current), desired=int(row.hpa_desired))
        for row in first.itertuples()
        if row.hpa_cpu_pct > target * (1 + tol)
    ]
    hpa = C3Hpa(
        target=target, max_replicas=_manifest_int(hr, r"maxReplicas:\s*(\d+)"),
        created=r1(new.created), ready=r1(new.ready), active=r1(new.active),
        old_cpu=r1(_step_cpu(app, old_pod)), new_cpu=r1(_step_cpu(app, new_pod)),
        seen=[float(sw.min()), float(sw.max())], seen_from=seen_from,
        cpu_t=[r1(v) for v in piv.index],
        cpu_old=[None if v != v else r1(v) for v in piv[old_pod]], cpu_new=[None if v != v else r1(v) for v in piv[new_pod]],
        hpa_t=[r1(v) for v in d["t"]], hpa_pct=[None if v != v else float(v) for v in d["hpa_cpu_pct"]],
        tolerance=tol, over_tol=over,
    )  # fmt: skip
    probes = [_scaleup_probe(t) for t in ("scaleup_svc", "scaleup_incluster")]
    c3m = C3(
        steps=list(STEPS), step_s=STEP_SECONDS, pool=hr.app.db_pool_size,
        server_conns=_manifest_int(hr, r"DEFAULT_POOL_SIZE\D+(\d+)"), runs=c3runs, hpa=hpa, probes=probes,
    )  # fmt: skip
    return Ch04(c1=c1m, c2=c2m, c3=c3m)
