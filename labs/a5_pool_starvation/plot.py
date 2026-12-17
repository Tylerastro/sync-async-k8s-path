"""A5 的圖：pool 掃描（RPS / p95 對理論上限）＋ 靶機 CPU 對 pool（瓶頸從 pool 換到 CPU 的證據）。"""

from dataclasses import dataclass
from pathlib import Path

from labkit.plots import CustomMetric, sweep
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.a5_pool_starvation.experiment import EXPERIMENT

APP_CORES = 2  # compose.yaml：app 的 cpuset "2,3"
LEAD = 1.2  # async RPS ≥ sync 的 1.2 倍才算「有優勢」

APP_CPU = CustomMetric(label="靶機 CPU（整輪平均）", unit="%", fn=lambda r: mean_cpu(r, "app"))


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    users: int
    threadpool: int
    delay_ms: int
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        return cls(
            users=r.run.users or 0,
            threadpool=r.app.threadpool_size,
            delay_ms=int(r.run.locust_env["DELAY_MS"]),
            duration_s=r.run.duration_s or 0,
        )

    @property
    def delay_s(self) -> float:
        return self.delay_ms / 1000

    def text(self) -> str:
        return (
            f"{self.users} users、threadpool={self.threadpool}、delay_ms={self.delay_ms}、每輪 {self.duration_s}s"
        )


@dataclass(frozen=True)
class PoolPoint:
    """同一個 pool 大小下的一對 sync / async。"""

    pool: int
    async_run: RunResult
    sync_run: RunResult

    @property
    def ratio(self) -> float:
        sync_rps = self.sync_run.summary.rps
        return self.async_run.summary.rps / sync_rps if sync_rps else float("inf")


def _pairs(results: list[RunResult]) -> list[PoolPoint]:
    """兩邊都有數據的 pool，由小到大。"""
    by_key = {(r.run.params["mode"], r.run.params["pool"]): r for r in results}
    pools = sorted({p for m, p in by_key if m == "async"} & {p for m, p in by_key if m == "sync"})
    return [PoolPoint(int(p), by_key["async", p], by_key["sync", p]) for p in pools]


def _sweep_title(pairs: list[PoolPoint]) -> str:
    if not pairs:
        return EXPERIMENT.question
    first, last = pairs[0], pairs[-1]
    head = f"pool={first.pool} 時 async/sync = {first.ratio:.2f}×"
    lead = next((p for p in pairs if p.ratio >= LEAD), None)
    if lead is None:
        return f"{head}；到 pool={last.pool} 都沒有領先 ≥{LEAD}×（{last.ratio:.2f}×）"
    return (
        f"{head}；pool 到 {lead.pool} 才領先 ≥{LEAD}×"
        f"（pool={last.pool}：{last.async_run.summary.rps:.0f} vs {last.sync_run.summary.rps:.0f} RPS）"
    )


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    pairs = _pairs(results)
    outs: list[Path] = []

    outs.append(
        sweep(
            results,
            x="pool",
            series="mode",
            y=["rps", "p95_ms"],
            title=_sweep_title(pairs),
            subtitle=f"{fixed.text()} ｜ 虛線：理論上限 async = pool ÷ delay、sync = min(pool, threadpool) ÷ delay",
            out=figures_dir / "pool_sweep.png",
            xlabel="DB_POOL_SIZE（每個 engine 的連線數）",
            theory={
                "async": lambda p: min(p, fixed.users) / fixed.delay_s,
                "sync": lambda p: min(p, fixed.threadpool, fixed.users) / fixed.delay_s,
            },
            log_x=True,
        )
    )

    # 靶機 CPU 對 pool：RPS 不再跟著 pool 漲的時候，CPU 是不是已經頂到天花板
    sampled = [r for r in results if r.resources is not None]
    top = next((p for p in reversed(pairs) if p.async_run.resources is not None and p.sync_run.resources is not None), None)
    if sampled and top is not None:
        outs.append(
            sweep(
                sampled,
                x="pool",
                series="mode",
                y=[APP_CPU],
                title=(
                    f"pool={top.pool} 時靶機 CPU：async {mean_cpu(top.async_run, 'app'):.0f}%、"
                    f"sync {mean_cpu(top.sync_run, 'app'):.0f}%（100% = 1 核）"
                ),
                subtitle=(
                    f"虛線：async 一條 event loop ≈ 1 核、sync 的 threads 最多用滿 {APP_CORES} 核"
                    f" ｜ {fixed.text()}"
                ),
                out=figures_dir / "app_cpu.png",
                xlabel="DB_POOL_SIZE（每個 engine 的連線數）",
                theory={"async": lambda _: 100.0, "sync": lambda _: 100.0 * APP_CORES},
                log_x=True,
            )
        )
    return outs
