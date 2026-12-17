"""A2 的圖：三種武器的 RPS / p95 ＋ 攻防兩側的平均 CPU；攻防兩側的 CPU / MEM 時間線。"""

from math import nan
from pathlib import Path

from labkit.plots import CustomMetric, bars, resources
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.a2_attacker_bottleneck.experiment import EXPERIMENT

LOCUST_CORES = 4  # compose.yaml：locust 的 cpuset "4-7"
APP_CORES = 2  # compose.yaml：app 的 cpuset "2,3"；1 個 uvicorn worker = 1 條 event loop


def _cpu(r: RunResult, role: str) -> float:
    return mean_cpu(r, role) if r.resources is not None else nan


ATTACKER_CPU = CustomMetric(f"攻擊機 CPU（locust，上限 {LOCUST_CORES * 100}%）", "%", lambda r: _cpu(r, "locust"))
TARGET_CPU = CustomMetric("靶機 CPU（app）", "%", lambda r: _cpu(r, "app"))


def _conditions(r: RunResult) -> str:
    return (
        f"{r.run.users} users、spawn {r.run.spawn_rate:g}/s、每輪 {r.run.duration_s}s、constant(0) 打 /healthz（不碰 DB）"
        f" ｜ CPU 100% = 1 核；locust 容器 {LOCUST_CORES} 核、app 容器 {APP_CORES} 核（1 個 uvicorn worker）"
    )


def _bars_title(by_id: dict[str, RunResult]) -> str:
    slow, fast = by_id.get("httpuser"), by_id.get("fasthttpuser")
    if slow is None or fast is None or slow.summary.rps <= 0:
        return EXPERIMENT.question
    title = f"只換 HTTP client，RPS ×{fast.summary.rps / slow.summary.rps:.1f}"
    if slow.resources is not None:
        title += f"：HttpUser 時攻擊機 CPU {_cpu(slow, 'locust'):.0f}%、靶機只有 {_cpu(slow, 'app'):.0f}% —— 量到的是 Locust"
    return title


def _resources_title(by_id: dict[str, RunResult]) -> str:
    slow, multi = by_id.get("httpuser"), by_id.get("fasthttpuser_p4")
    if slow is None or multi is None or slow.resources is None or multi.resources is None:
        return "誰先撞牆？攻擊機與靶機的 CPU 時間線"
    return (
        f"誰先撞牆？單 process 的 Locust 平均 {_cpu(slow, 'locust'):.0f}%（1 核頂到底），"
        f"--processes 4 之後換靶機 {_cpu(multi, 'app'):.0f}%"
    )


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    by_id = {r.run.id: r for r in results}
    conditions = _conditions(results[0])
    outs: list[Path] = []

    outs.append(
        bars(
            results,
            title=_bars_title(by_id),
            subtitle=conditions,
            out=figures_dir / "attacker_vs_target.png",
            metrics=["rps", "p95_ms", ATTACKER_CPU, TARGET_CPU],
        )
    )

    with_resources = [r for r in results if r.resources is not None]
    if with_resources:
        outs.append(
            resources(
                with_resources,
                title=_resources_title(by_id),
                subtitle=conditions,
                out=figures_dir / "cpu_timeline.png",
                roles=["locust", "app"],
            )
        )
    return outs
