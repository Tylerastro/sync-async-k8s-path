"""B1 的圖：compose vs K8s 的 RPS / p50 / p95（每個 mode 各兩次），以及兩邊的靶機與攻擊機 CPU。"""

from pathlib import Path
from statistics import mean

from labkit.plots import CustomMetric, bars
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.b1_first_deploy.experiment import DELAY_MS, DURATION_S, EXPERIMENT, USERS


def _avg(results: list[RunResult], platform: str, mode: str) -> float:
    vals = [r.summary.rps for r in results if r.run.params["platform"] == platform and r.run.params["mode"] == mode]
    return mean(vals) if vals else float("nan")


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    pool = results[0].app.db_pool_size
    parts = []
    for mode in ("async", "sync"):
        c, k = _avg(results, "compose", mode), _avg(results, "k8s", mode)
        parts.append(f"{mode} {c:.0f} → {k:.0f} RPS（{(k / c - 1) * 100:+.0f}%）")
    cond = (
        f"{USERS} users、/{{async,sync}}/posts?delay_ms={DELAY_MS}、pool={pool}、threadpool=40、1 worker、"
        f"每輪 {DURATION_S}s ｜ compose：cpuset 2 核、256 MiB ｜ K8s：limits cpu 2、256Mi、ClusterIP Service"
    )
    outs = [
        bars(
            results,
            title="compose → K8s（兩次平均）：" + "；".join(parts),
            subtitle=cond + " ｜ 每組兩根柱 = compose / K8s，順序 ABBA 交錯",
            out=figures_dir / "compose_vs_k8s.png",
            metrics=["rps", "p50_ms", "p95_ms"],
            group="case",
            series="platform",
        ),
        bars(
            results,
            title="兩邊的 CPU：靶機（K8s 為 app Pod）與攻擊機",
            subtitle=cond + " ｜ CPU 100% = 1 核；攻擊機遠低於 400%（4 核）才算量到靶機",
            out=figures_dir / "cpu.png",
            metrics=[
                CustomMetric("靶機 CPU", "%", lambda r: mean_cpu(r, "app")),
                CustomMetric("資料庫 CPU", "%", lambda r: mean_cpu(r, "db")),
                CustomMetric("攻擊機 CPU", "%", lambda r: mean_cpu(r, "locust")),
            ],
            group="case",
            series="platform",
        ),
    ]
    return outs
