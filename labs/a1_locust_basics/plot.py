"""A1 的圖：RPS 對 users 的掃描（附理論線）＋ 三輪的時間序列。"""

from dataclasses import dataclass
from pathlib import Path
from statistics import fmean

from labkit.plots import sweep, timeseries
from labkit.results import RunResult, load_experiment
from labs.a1_locust_basics.experiment import EXPERIMENT


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    user_class: str
    wait_min_s: float
    wait_max_s: float
    delay_ms: int
    pool: int
    spawn_rate: float
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        env = r.run.locust_env
        return cls(
            user_class=r.run.user_classes[0],
            wait_min_s=float(env["WAIT_MIN_S"]),
            wait_max_s=float(env["WAIT_MAX_S"]),
            delay_ms=int(env["DELAY_MS"]),
            pool=r.app.db_pool_size,
            spawn_rate=r.run.spawn_rate or 0,
            duration_s=r.run.duration_s or 0,
        )

    @property
    def wait_mean_s(self) -> float:
        return (self.wait_min_s + self.wait_max_s) / 2

    def text(self) -> str:
        return (
            f"{self.user_class}（posts : users = 3 : 1）、wait_time between({self.wait_min_s:g}, {self.wait_max_s:g})s、"
            f"delay_ms={self.delay_ms}、pool={self.pool}、spawn {self.spawn_rate:g}/s、每輪 {self.duration_s}s"
        )


def _timeseries_title(results: list[RunResult]) -> str:
    if len(results) < 2 or results[0].summary.rps <= 0:
        return EXPERIMENT.question
    lo, hi = results[0], results[-1]
    p95 = [r.summary.p95_ms for r in results]
    return (
        f"users {lo.run.users}→{hi.run.users}（×{hi.run.users / lo.run.users:.0f}），"
        f"RPS {lo.summary.rps:.1f}→{hi.summary.rps:.1f}（×{hi.summary.rps / lo.summary.rps:.1f}）；"
        f"p95 停在 {min(p95):.0f}–{max(p95):.0f} ms"
    )


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = sorted(load_experiment(results_dir, EXPERIMENT.runs), key=lambda r: r.run.users or 0)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    outs: list[Path] = []

    # 理論（封閉迴圈）：每個 user 一圈 = 平均 wait + 回應時間 → RPS = users ÷ 一圈的秒數。
    # 回應時間用各輪 p50 的平均近似：它遠小於 wait，近似誤差約 1%。
    rt_ms = fmean(r.summary.p50_ms for r in results)
    cycle_s = fixed.wait_mean_s + rt_ms / 1000
    per_user = fmean(r.summary.rps / r.run.users for r in results if r.run.users)
    outs.append(
        sweep(
            results,
            x="users",
            series="user_class",
            y=["rps"],
            title=f"RPS ≠ users：每個 user 每秒只發 {per_user:.2f} 個請求 ≈ 1 ÷ {cycle_s:.2f}s（平均 wait + 回應時間）",
            subtitle=(
                f"{fixed.text()} ｜ 虛線＝users ÷ ({fixed.wait_mean_s:g}s 平均 wait + {rt_ms:.0f}ms 實測 p50)"
            ),
            out=figures_dir / "rps_vs_users.png",
            xlabel="users（同時在線的虛擬使用者）",
            theory={fixed.user_class: lambda u: u / cycle_s},
        )
    )

    outs.append(
        timeseries(
            results,
            title=_timeseries_title(results),
            subtitle=f"{fixed.text()} ｜ p95＝近 10 秒滑動窗（--csv-full-history，同 Web UI 的 Charts）",
            out=figures_dir / "timeseries.png",
            metrics=["rps", "p95_ms"],
            show_users=True,
        )
    )
    return outs
