"""A4 的圖：users 掃描（RPS / p95 對理論上限）＋ 最高併發那一對的資源時間線。"""

from dataclasses import dataclass
from pathlib import Path

from labkit.plots import resources, sweep
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.a4_sync_vs_async_db.experiment import EXPERIMENT

APP_CORES = 2  # compose.yaml：app 的 cpuset "2,3"
SATURATION_GAIN = 1.1  # users 加倍、RPS 增幅不到 10% 就算撞頂


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    pool: int
    threadpool: int
    delay_ms: int
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        return cls(
            pool=r.app.db_pool_size,
            threadpool=r.app.threadpool_size,
            delay_ms=int(r.run.locust_env["DELAY_MS"]),
            duration_s=r.run.duration_s or 0,
        )

    @property
    def delay_s(self) -> float:
        return self.delay_ms / 1000

    def text(self) -> str:
        return (
            f"pool={self.pool}、threadpool={self.threadpool}、delay_ms={self.delay_ms}、每輪 {self.duration_s}s"
        )


def _series(results: list[RunResult], mode: str) -> list[RunResult]:
    return sorted((r for r in results if r.run.params["mode"] == mode), key=lambda r: r.run.params["users"])


def _pick(results: list[RunResult], mode: str, users: int) -> RunResult | None:
    return next((r for r in results if r.run.params["mode"] == mode and r.run.params["users"] == users), None)


def _saturation(points: list[RunResult]) -> str:
    """撞頂點：第一個「users 再加倍、RPS 增幅 < 10%」的 users 數。"""
    for a, b in zip(points, points[1:]):
        if b.summary.rps < a.summary.rps * SATURATION_GAIN:
            users = a.run.params["users"]
            return f"≤{users}" if a is points[0] else str(users)
    return f">{points[-1].run.params['users']}" if points else "?"


def _common_top_users(results: list[RunResult]) -> int | None:
    both = {r.run.params["users"] for r in _series(results, "async")} & {
        r.run.params["users"] for r in _series(results, "sync")
    }
    return max(both) if both else None


def _sweep_title(results: list[RunResult], top: int | None) -> str:
    if top is None:
        return EXPERIMENT.question
    a, s = _pick(results, "async", top), _pick(results, "sync", top)
    ratio = f"（{a.summary.rps / s.summary.rps:.1f}×）" if s.summary.rps else ""
    return (
        f"{top} users：async {a.summary.rps:.0f} vs sync {s.summary.rps:.0f} RPS{ratio}；"
        f"撞頂點 sync {_saturation(_series(results, 'sync'))}、async {_saturation(_series(results, 'async'))} users"
    )


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    top = _common_top_users(results)
    outs: list[Path] = []

    outs.append(
        sweep(
            results,
            x="users",
            series="mode",
            y=["rps", "p95_ms"],
            title=_sweep_title(results, top),
            subtitle=f"{fixed.text()} ｜ 虛線：理論上限 min(users, 容量) ÷ delay ｜ 撞頂：users 加倍、RPS 漲不到 10%",
            out=figures_dir / "users_sweep.png",
            xlabel="users（併發數）",
            theory={
                "async": lambda u: min(u, fixed.pool) / fixed.delay_s,
                "sync": lambda u: min(u, fixed.threadpool, fixed.pool) / fixed.delay_s,
            },
            log_x=True,
        )
    )

    # 最高併發那一對：async 的單一 event loop vs sync 跨核的 threads
    pair = [_pick(results, mode, top) for mode in ("async", "sync")] if top else []
    if pair and all(r is not None and r.resources is not None for r in pair):
        cpu_async, cpu_sync = (mean_cpu(r, "app") for r in pair)
        outs.append(
            resources(
                pair,
                title=f"{top} users 時的靶機 CPU：async 平均 {cpu_async:.0f}%、sync 平均 {cpu_sync:.0f}%（100% = 1 核）",
                subtitle=(
                    f"靶機 {APP_CORES} 核、1 個 worker：async 只有一條 event loop thread，sync 的 threads 可跨核"
                    f" ｜ {fixed.text()}"
                ),
                out=figures_dir / "cpu_timeline.png",
            )
        )
    return outs
