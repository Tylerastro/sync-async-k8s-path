"""B2 的圖：CPU limit 掃描（RPS、p95、throttling 比例、實際用了幾顆核心），每個點跑兩次。"""

from pathlib import Path
from statistics import mean

from labkit.k8s_plots import rep_sweep
from labkit.k8s_results import K8sRun, load_k8s
from labkit.plots import CustomMetric
from labkit.results import RunResult, load_experiment
from labs.b2_resources.experiment import DELAY_MS, DURATION_S, EXPERIMENT, USERS


_by_dir: dict[Path, K8sRun] = {}


def _k(run_dir: Path) -> K8sRun:
    return _by_dir[run_dir]


def _throttle_pct(r: RunResult) -> float:
    return _k(r.dir).throttling().ratio * 100


def _cores(r: RunResult) -> float:
    return _k(r.dir).throttling().cores


def _avg(results: list[RunResult], mode: str, limit: float, fn) -> float:
    vals = [fn(r) for r in results if r.run.params["mode"] == mode and r.run.params["cpu_limit"] == limit]
    return mean(vals) if vals else float("nan")


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    for r in results:
        _by_dir[r.dir] = load_k8s(r)
    figures_dir.mkdir(parents=True, exist_ok=True)
    pool = results[0].app.db_pool_size
    rps = lambda r: r.summary.rps  # noqa: E731
    parts = []
    for mode in ("async", "sync"):
        a, b, c = (_avg(results, mode, x, rps) for x in (0.5, 1.0, 2.0))
        parts.append(f"{mode} {a:.0f} → {b:.0f} → {c:.0f}")
    t05 = _avg(results, "async", 0.5, _throttle_pct)
    t2 = _avg(results, "async", 2.0, _throttle_pct)
    return [
        rep_sweep(
            results,
            x="cpu_limit",
            series="mode",
            metrics=[
                "rps",
                "p95_ms",
                CustomMetric("被節流的 CFS 週期", "%", _throttle_pct),
                CustomMetric("實際用掉的 CPU（cgroup）", "核", _cores),
            ],
            title=f"CPU limit 0.5 → 1 → 2 核，RPS（兩次平均）：{'；'.join(parts)}；async 節流比例 {t05:.0f}% → {t2:.0f}%",
            subtitle=(
                f"{USERS} users、/{{async,sync}}/posts?delay_ms={DELAY_MS}、pool={pool}、threadpool=40、"
                f"1 個 uvicorn worker、requests cpu 500m、每輪 {DURATION_S}s ｜ 節流比例 = cgroup cpu.stat 的 "
                "nr_throttled ÷ nr_periods（壓測前後相減）"
            ),
            out=figures_dir / "cpu_limit_sweep.png",
            xlabel="resources.limits.cpu（核）",
            ideal={"limit": lambda x: x},
            ideal_label="CPU limit 本身（第四張圖的灰色虛線）",
            ideal_panel=3,
        )
    ]
