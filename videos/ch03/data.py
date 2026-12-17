"""第 3 章的數字：B1（compose vs K8s）、B2（CPU limit）、B3（probes）、B4（換版）。

K8s 的時間軸（pods.csv、deploy.csv、events）用 labkit.k8s_results 讀，全部對齊到 Locust 的 t=0。
成功／失敗 RPS 用累計請求數逐秒相減（labkit.k8s_results.per_second），不是 Locust 的 10 秒移動平均。
"""

import re

import numpy as np
import pandas as pd
from pydantic import BaseModel

from labkit.k8s_results import K8sRun, load_k8s, per_second
from labs.b4_rollout.experiment import ROLLOUT_AT_S
from labs.b4_rollout.plot import RolloutStats
from videokit.labdata import endpoint_row, r1, r2, runs, steady_cpu


# ---------- B1 ----------
class B1Run(BaseModel):
    id: str
    platform: str  # compose | k8s
    mode: str  # async | sync
    rep: int
    rps: float
    cpu_steady: float


class B1(BaseModel):
    users: int
    delay_ms: int
    pool: int
    threadpool: int
    order: list[str]  # ABBA 的實際執行順序（run id）
    runs: list[B1Run]
    avg: dict[str, float]  # "compose_async" → 兩次平均
    cpu_min: float
    cpu_max: float


# ---------- B2 ----------
class B2Limit(BaseModel):
    limit: float
    async_rps: float  # 兩次平均
    sync_rps: float
    async_rps_runs: list[float]
    sync_rps_runs: list[float]
    async_throttled: list[float]  # 每次的被節流週期比例（%）
    sync_throttled: list[float]
    async_cores: list[float]  # 每次實際用掉的核心數
    sync_cores: list[float]
    async_p95_ms: list[float]


class B2(BaseModel):
    users: int
    delay_ms: int
    pool: int
    period_ms: int  # CFS 週期
    limits: list[B2Limit]


# ---------- B3 ----------
class B3Run(BaseModel):
    id: str
    label: str
    liveness: bool
    t: list[float]  # 逐秒
    ok: list[float]  # 每秒成功（全部端點）
    fail: list[float]
    ready_t: list[float]  # deploy.csv 的取樣時間
    ready: list[int]  # Ready 的 Pod 數
    restart_t: list[float]  # restartCount 增加的時間點
    main_ok: int  # 主端點成功數
    main_requests: int
    fail_ratio: float  # %
    no_ready_pct: float  # 沒有 Ready Pod 的取樣比例
    not_ready_from: float | None  # 之後一直沒有 Ready Pod 的起點
    ok_after_not_ready: int  # 那之後仍完成的請求數


class B3(BaseModel):
    users: int
    duration_s: int
    sleep_s: float
    ceiling: int  # event loop 每秒最多做完 1 個 → 整輪上限
    runs: list[B3Run]


# ---------- B4 ----------
class B4Run(BaseModel):
    id: str
    label: str
    t: list[float]
    ok: list[float]
    fail: list[float]
    pods_t: list[float]
    old_ready: list[int]  # 舊版本、Ready、沒有在刪除中
    new_ready: list[int]
    new_total: list[int]  # 新版本 Pod（含還沒 Ready 的）
    terminating: list[int]  # 刪除中的 Pod（已經不在 Service 名單，但 process 可能還在跑）
    any_ready: list[int]  # Ready 的 Pod（含刪除中的）
    failures: int  # 換版後
    errors: dict[str, int]  # refused / timeout / other
    base_rps: float  # 換版前（第 5–30 秒）平均，與 labs/b4_rollout/README.md 同定義
    mid_rps: float  # 第 50–95 秒平均
    rollout_s: float | None
    degraded_s: int  # 成功 RPS < 換版前中位數 × 0.5 的秒數（labs/b4_rollout/plot.py 的定義）
    no_ready_from: float | None  # 沒有任何 Ready Pod 的區間（Recreate）
    no_ready_to: float | None
    new_ready_t: float | None  # 第一個新 Pod Ready
    timeout_t: float | None  # 逾時尖峰那一秒


class B4Deadlock(BaseModel):
    rps: float
    failures: int
    restarts: int
    pde_t: float | None  # ProgressDeadlineExceeded
    pool: int
    replicas: int
    max_surge: int
    engines: int
    workers: int
    max_overflow: int
    max_connections: int
    pool_ok: int  # B4 其他輪用的 pool


class B4(BaseModel):
    users: int
    delay_ms: int
    wait_s: float
    replicas: int
    rollout_at: float
    client_timeout_s: int
    runs: list[B4Run]
    deadlock: B4Deadlock


class Ch03(BaseModel):
    b1: B1
    b2: B2
    b3: B3
    b4: B4


def _ps(r):
    ps = per_second(r)
    return [r1(x) for x in ps["t_s"]], [float(x) for x in ps["ok_rps"]], [float(x) for x in ps["fail_rps"]]


def _restart_times(k: K8sRun) -> list[float]:
    d = k.deploy.sort_values("t")
    inc = d["restarts"].diff().fillna(0) > 0
    return [r1(t) for t in d.loc[inc, "t"]]


def _not_ready_from(k: K8sRun) -> float | None:
    d = k.deploy.sort_values("t")
    ready = d["pods_ready"].to_numpy()
    if ready[-1] != 0:
        return None
    last_ready = np.where(ready > 0)[0]
    if len(last_ready) == 0:
        return r1(float(d["t"].iloc[0]))
    return r1(float(d["t"].iloc[last_ready[-1] + 1]))


def _errors(r) -> dict[str, int]:
    """locust_failures.csv 依失敗種類加總（整輪）。"""
    out = {"refused": 0, "timeout": 0, "other": 0}
    path = r.dir / "locust_failures.csv"
    if not path.exists():
        return out
    for row in pd.read_csv(path).itertuples():
        err, n = str(row.Error), int(row.Occurrences)
        key = "refused" if "Connection refused" in err else "timeout" if "timed out" in err else "other"
        out[key] += n
    return out


def _pod_counts(k: K8sRun, t_act: float):
    p = k.pods
    old_rev = p[p["t"] < t_act]["revision"].iloc[-1]
    ts, old, new, new_all, term, anyr = [], [], [], [], [], []
    for t, g in p.groupby("t"):
        live = g[g["deleting"] == 0]
        ts.append(r1(float(t)))
        old.append(int(((live["revision"] == old_rev) & (live["ready"] == 1)).sum()))
        new.append(int(((live["revision"] != old_rev) & (live["ready"] == 1)).sum()))
        new_all.append(int((live["revision"] != old_rev).sum()))
        term.append(int((g["deleting"] == 1).sum()))
        anyr.append(int((g["ready"] == 1).sum()))
    return ts, old, new, new_all, term, anyr


def _manifest_int(r, pattern: str) -> int:
    """從這一輪實際套用的 manifests.yaml 讀一個整數（max_connections、maxSurge）。"""
    m = re.search(pattern, (r.dir / "manifests.yaml").read_text(encoding="utf-8"))
    if not m:
        raise SystemExit(f"{r.dir}/manifests.yaml 裡找不到 {pattern}")
    return int(m.group(1))


def build() -> Ch03:
    # ---------- B1 ----------
    b1 = runs("b1_first_deploy")
    ref = b1["k8s_async_r1"]
    order = [rid for rid in b1]  # experiment.py 的執行順序（ABBA）
    b1runs = []
    for rid, r in b1.items():
        plat, mode, rep = rid.split("_")
        b1runs.append(B1Run(id=rid, platform=plat, mode=mode, rep=int(rep[1:]), rps=r1(r.summary.rps), cpu_steady=r1(steady_cpu(r, "app"))))
    avg = {
        f"{p}_{m}": r1(float(np.mean([x.rps for x in b1runs if x.platform == p and x.mode == m])))
        for p in ("compose", "k8s") for m in ("async", "sync")
    }  # fmt: skip
    cpus = [x.cpu_steady for x in b1runs]
    b1m = B1(
        users=ref.run.users, delay_ms=int(ref.run.locust_env["DELAY_MS"]), pool=ref.app.db_pool_size,
        threadpool=ref.app.threadpool_size, order=order, runs=b1runs, avg=avg, cpu_min=min(cpus), cpu_max=max(cpus),
    )  # fmt: skip

    # ---------- B2 ----------
    b2 = runs("b2_resources")
    ks = {rid: load_k8s(r) for rid, r in b2.items()}
    limits = []
    for lim in ("0.5", "1", "2"):
        a = [b2[f"async_cpu{lim}_r{i}"] for i in (1, 2)]
        s = [b2[f"sync_cpu{lim}_r{i}"] for i in (1, 2)]
        ta = [ks[f"async_cpu{lim}_r{i}"].throttling() for i in (1, 2)]
        tsy = [ks[f"sync_cpu{lim}_r{i}"].throttling() for i in (1, 2)]
        limits.append(
            B2Limit(
                limit=float(lim),
                async_rps=r1(float(np.mean([x.summary.rps for x in a]))), sync_rps=r1(float(np.mean([x.summary.rps for x in s]))),
                async_rps_runs=[r1(x.summary.rps) for x in a], sync_rps_runs=[r1(x.summary.rps) for x in s],
                async_throttled=[r1(t.ratio * 100) for t in ta], sync_throttled=[r1(t.ratio * 100) for t in tsy],
                async_cores=[r2(t.cores) for t in ta], sync_cores=[r2(t.cores) for t in tsy],
                async_p95_ms=[x.summary.p95_ms for x in a],
            )  # fmt: skip
        )
    ref = b2["async_cpu1_r1"]
    b2m = B2(users=ref.run.users, delay_ms=int(ref.run.locust_env["DELAY_MS"]), pool=ref.app.db_pool_size, period_ms=100, limits=limits)

    # ---------- B3 ----------
    b3 = runs("b3_probes")
    b3runs = []
    for rid, r in b3.items():
        k = load_k8s(r)
        t, ok, fail = _ps(r)
        main = endpoint_row(r, "/experiments/sync-sleep")
        d = k.deploy.sort_values("t")
        nrf = _not_ready_from(k)
        after = sum(o for tt, o in zip(t, ok) if nrf is not None and tt > nrf)
        b3runs.append(
            B3Run(
                id=rid, label=r.run.label, liveness=bool(r.run.params["liveness"]), t=t, ok=ok, fail=fail,
                ready_t=[r1(x) for x in d["t"]], ready=[int(x) for x in d["pods_ready"]], restart_t=_restart_times(k),
                main_ok=int(main.requests - main.failures), main_requests=int(main.requests),
                fail_ratio=r1(r.summary.fail_ratio * 100), no_ready_pct=r1(float((d["pods_ready"] == 0).mean() * 100)),
                not_ready_from=nrf, ok_after_not_ready=int(round(after)),
            )  # fmt: skip
        )
    ref = b3["liveness"]
    dur = ref.run.duration_s
    sleep_s = float(ref.run.locust_env["SLEEP_SECONDS"])
    b3m = B3(users=ref.run.users - 1, duration_s=dur, sleep_s=sleep_s, ceiling=int(dur / sleep_s), runs=b3runs)

    # ---------- B4 ----------
    b4 = runs("b4_rollout")
    b4runs = []
    for rid in ("rolling", "rolling_no_prestop", "recreate"):
        r = b4[rid]
        k = load_k8s(r)
        t_act = float(k.actions["t"].iloc[0])
        t, ok, fail = _ps(r)
        st = RolloutStats.of(k)
        base = [o for tt, o in zip(t, ok) if 5 <= tt < ROLLOUT_AT_S]
        mid = [o for tt, o in zip(t, ok) if 50 <= tt <= 95]
        pt, old, new, new_all, term, anyr = _pod_counts(k, t_act)
        none = [tt for tt, a in zip(pt, anyr) if tt > t_act and a == 0]
        first_new = next((tt for tt, n in zip(pt, new) if tt > t_act and n > 0), None)
        late = [(f, tt) for tt, f in zip(t, fail) if tt > t_act + 20]
        timeout_t = max(late)[1] if late and max(late)[0] >= 10 else None
        b4runs.append(
            B4Run(
                id=rid, label=r.run.label, t=t, ok=ok, fail=fail, pods_t=pt, old_ready=old, new_ready=new, new_total=new_all,
                terminating=term, any_ready=anyr,
                failures=st.failures_after, errors=_errors(r), base_rps=r1(float(np.mean(base))), mid_rps=r1(float(np.mean(mid))),
                rollout_s=r1(st.rollout_s) if st.rollout_s is not None else None, degraded_s=st.degraded_s,
                no_ready_from=min(none) if none else None, no_ready_to=max(none) if none else None,
                new_ready_t=first_new, timeout_t=timeout_t,
            )  # fmt: skip
        )
    dl = b4["deadlock"]
    kd = load_k8s(dl)
    dd = kd.deploy
    stuck = dd[dd["progressing"] == "ProgressDeadlineExceeded"]
    ref = b4["rolling"]
    deadlock = B4Deadlock(
        rps=r1(dl.summary.rps), failures=int(dl.summary.failures), restarts=int(dd["restarts"].max()),
        pde_t=r1(float(stuck["t"].iloc[0])) if not stuck.empty else None, pool=dl.app.db_pool_size,
        replicas=dl.run.k8s.replicas, max_surge=_manifest_int(dl, r"maxSurge:\s*(\d+)"),
        engines=2, max_overflow=0,  # app/db.py：sync、async 兩個 engine，都是 max_overflow=0
        workers=dl.run.k8s.workers,
        max_connections=_manifest_int(dl, r"max_connections=(\d+)"), pool_ok=ref.app.db_pool_size,
    )  # fmt: skip
    k0 = load_k8s(ref)
    b4m = B4(
        users=ref.run.users, delay_ms=int(ref.run.locust_env["DELAY_MS"]), wait_s=float(ref.run.locust_env["WAIT_S"]),
        replicas=ref.run.k8s.replicas, rollout_at=r1(float(k0.actions["t"].iloc[0])), client_timeout_s=60,
        runs=b4runs, deadlock=deadlock,
    )  # fmt: skip
    return Ch03(b1=b1m, b2=b2m, b3=b3m, b4=b4m)
