"""B3 的圖：有 / 沒有 livenessProbe 時，同一組 sync-sleep 流量下的時間軸（RPS、錯誤、/healthz 延遲、Ready、重啟）。"""

from pathlib import Path

from labkit.k8s_plots import fail_rps_panel, ok_rps_panel, p95_panel, ready_panel, restarts_panel, timeline
from labkit.k8s_results import load_k8s
from labkit.results import load_experiment
from labs.b3_probes.experiment import DURATION_S, EXPERIMENT, MAIN_USERS


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    runs = [load_k8s(r) for r in results]
    parts = []
    for k in runs:
        s = k.result.summary
        restarts = int(k.deploy["restarts"].max()) if not k.deploy.empty else 0
        not_ready = float((k.deploy["pods_ready"] == 0).mean() * 100) if not k.deploy.empty else float("nan")
        parts.append(f"{k.run.label}：重啟 {restarts} 次、{not_ready:.0f}% 的時間沒有 Ready Pod、失敗 {s.fail_ratio:.0%}")
    return [
        timeline(
            runs,
            title="；".join(parts),
            subtitle=(
                f"{MAIN_USERS} users 打 /experiments/sync-sleep?seconds=1（async def 裡的 time.sleep）＋ 1 個 /healthz 探針"
                f"（每 0.5s、逾時 5s）｜ 1 Pod、limit 1 核 ｜ readiness：/readyz 每 5s、逾時 2s、3 次失敗；"
                f"liveness：/healthz 每 10s、逾時 2s、3 次失敗 ｜ 每輪 {DURATION_S}s"
            ),
            out=figures_dir / "probe_timeline.png",
            panels=[
                ok_rps_panel(),
                fail_rps_panel(),
                p95_panel("/healthz (probe)"),
                ready_panel(ymax=1.2),
                restarts_panel(),
            ],
        )
    ]
