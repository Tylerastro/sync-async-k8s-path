"""C2 的圖：直連 vs PgBouncer。

    short_tx.png   Q 組（delay_ms=0）：PgBouncer 讓 PG 連線數變少、讓「直連放不下」的 pool 也能跑
    held_tx.png    S 組（delay_ms=100）：連線真的被佔住時，PgBouncer 的 server 連線數就是上限
"""

import math
from pathlib import Path
from statistics import mean

from labkit.k8s_results import K8sRun, load_k8s
from labkit.plots import CustomMetric, bars
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.c2_pgbouncer.experiment import DURATION_S, EXPERIMENT, PODS, USERS_PER_POD

_k: dict[Path, K8sRun] = {}


def _pg_peak(r: RunResult) -> float:
    pg = _k[r.dir].pg
    return float(pg["total"].max()) if not pg.empty and pg["total"].notna().any() else math.nan


def _waiting(r: RunResult) -> float:
    b = _k[r.dir].bouncer
    return float(b["cl_waiting"].mean()) if not b.empty else 0.0


def _avg(results: list[RunResult], case: str) -> float:
    vals = [r.summary.rps for r in results if r.run.params["case"] == case]
    return mean(vals) if vals else math.nan


METRICS = [
    "rps",
    "p95_ms",
    CustomMetric("PG client 連線數（峰值）", "條", _pg_peak),
    CustomMetric("PgBouncer 裡排隊的 client（平均）", "個", _waiting),
    CustomMetric("靶機 CPU（4 Pod 加總）", "%", lambda r: mean_cpu(r, "app")),
    CustomMetric("PgBouncer CPU", "%", lambda r: mean_cpu(r, "pgbouncer")),
]


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    for r in results:
        _k[r.dir] = load_k8s(r)
        r.run.params["group"] = r.run.label.rsplit(" · 第", 1)[0].split(" · ", 1)[1]
        r.run.params["repeat"] = f"第 {r.run.params['rep']} 次"
    figures_dir.mkdir(parents=True, exist_ok=True)
    cond = f"{PODS} Pod × 1 worker、limit 1 核、每個 Pod {USERS_PER_POD} users（closed loop）、每輪 {DURATION_S}s ｜ PG max_connections 200"
    outs: list[Path] = []
    q = [r for r in results if r.run.params["workload"] == "Q" and r.run.params["case"] != "q_bouncer_noprep"]
    if q:
        outs.append(
            bars(
                q,
                title=(
                    f"交易很短（delay_ms=0）：直連 {_avg(q, 'q_direct_pool20'):.0f}、PgBouncer {_avg(q, 'q_bouncer_pool20'):.0f}、"
                    f"PgBouncer + pool 50 {_avg(q, 'q_bouncer_pool50'):.0f} RPS（兩次平均）"
                ),
                subtitle=cond + " ｜ PgBouncer(20) = transaction pooling、server 連線上限 20 ｜ pool 50 直連需要 400 條，放不下",
                out=figures_dir / "short_tx.png",
                metrics=METRICS,
                group="group",
                series="repeat",
            )
        )
    s = [r for r in results if r.run.params["workload"] == "S"]
    if s:
        outs.append(
            bars(
                s,
                title=(
                    f"連線被佔住（delay_ms=100）：直連 {_avg(s, 's_direct_pool20'):.0f}、PgBouncer(20) {_avg(s, 's_bouncer_pool20'):.0f}、"
                    f"PgBouncer(80) {_avg(s, 's_bouncer_srv80'):.0f} RPS —— 上限是 server 連線數 ÷ 佔用時間"
                ),
                subtitle=cond + " ｜ 每個交易 pg_sleep 100ms ｜ 括號 = PgBouncer 的 DEFAULT_POOL_SIZE（server 連線上限）",
                out=figures_dir / "held_tx.png",
                metrics=METRICS,
                group="group",
                series="repeat",
            )
        )
    return outs
