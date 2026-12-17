"""A6 的圖：threadpool 掃描（RPS / p95 對理論上限）＋ 靶機資源（記憶體峰值、CPU）。

記憶體不標成「代價」：不經過 threadpool 的 async 對照組，四輪峰值自己就在 113–144 MiB 之間擺動，
sync 的 126–149 MiB 落在這個變動範圍內（見 README）。標題只陳述兩組的數字。
"""

from dataclasses import dataclass
from pathlib import Path

from labkit.plots import CustomMetric, sweep
from labkit.results import RunResult, load_experiment, mean_cpu, peak_mem
from labs.a6_threadpool.experiment import EXPERIMENT

APP_CORES = 2  # compose.yaml：app 的 cpuset "2,3"
APP_MEM_LIMIT_MIB = 256  # compose.yaml：app 的 mem_limit

APP_MEM = CustomMetric(label="靶機記憶體峰值", unit="MiB", fn=lambda r: peak_mem(r, "app"))
APP_CPU = CustomMetric(label="靶機 CPU（整輪平均）", unit="%", fn=lambda r: mean_cpu(r, "app"))


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    users: int
    pool: int
    delay_ms: int
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        return cls(
            users=r.run.users or 0,
            pool=r.app.db_pool_size,
            delay_ms=int(r.run.locust_env["DELAY_MS"]),
            duration_s=r.run.duration_s or 0,
        )

    @property
    def delay_s(self) -> float:
        return self.delay_ms / 1000

    def text(self) -> str:
        return (
            f"{self.users} users、pool={self.pool}、delay_ms={self.delay_ms}、每輪 {self.duration_s}s"
        )


def _series(results: list[RunResult], mode: str) -> list[RunResult]:
    return sorted(
        (r for r in results if r.run.params["mode"] == mode), key=lambda r: r.run.params["threadpool"]
    )


def _tp(r: RunResult) -> int:
    return int(r.run.params["threadpool"])


def _sweep_title(results: list[RunResult]) -> str:
    sync, async_ = _series(results, "sync"), _series(results, "async")
    if not sync:
        return EXPERIMENT.question
    best = max(sync, key=lambda r: r.summary.rps)
    head = f"threadpool {_tp(sync[0])}→{_tp(sync[-1])}：sync 最高 {best.summary.rps:.0f} RPS（@{_tp(best)}"
    peer = next((r for r in async_ if _tp(r) == _tp(best)), None)
    if peer is None or not peer.summary.rps:
        return f"{head}）"
    rps = [r.summary.rps for r in async_]
    return f"{head}，同條件 async 的 {best.summary.rps / peer.summary.rps:.0%}）；async {min(rps):.0f}–{max(rps):.0f} RPS"


def _resources_title(sampled: list[RunResult]) -> str:
    sync, async_ = _series(sampled, "sync"), _series(sampled, "async")
    if len(sync) < 2:
        return "靶機記憶體峰值與 CPU 對 threadpool"
    lo, hi = sync[0], sync[-1]
    head = (
        f"sync threadpool {_tp(lo)}→{_tp(hi)}：CPU {mean_cpu(lo, 'app'):.0f}%→{mean_cpu(hi, 'app'):.0f}%、"
        f"記憶體峰值 {peak_mem(lo, 'app'):.0f}→{peak_mem(hi, 'app'):.0f} MiB"
    )
    if not async_:
        return head
    mem = [peak_mem(r, "app") for r in async_]
    return f"{head}；async 對照組記憶體峰值 {min(mem):.0f}–{max(mem):.0f} MiB"


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    outs: list[Path] = []

    outs.append(
        sweep(
            results,
            x="threadpool",
            series="mode",
            y=["rps", "p95_ms"],
            title=_sweep_title(results),
            subtitle=(
                f"{fixed.text()} ｜ 虛線：理論上限 sync = min(threadpool, pool) ÷ delay、async = pool ÷ delay"
            ),
            out=figures_dir / "threadpool_sweep.png",
            xlabel="THREADPOOL_SIZE（anyio thread 數）",
            theory={
                "sync": lambda t: min(t, fixed.pool, fixed.users) / fixed.delay_s,
                "async": lambda _: min(fixed.pool, fixed.users) / fixed.delay_s,
            },
            log_x=True,
        )
    )

    # 靶機資源：不畫理論線（上限的單位是 RPS，不能疊在 MiB / % 上）
    sampled = [r for r in results if r.resources is not None]
    if sampled:
        outs.append(
            sweep(
                sampled,
                x="threadpool",
                series="mode",
                y=[APP_MEM, APP_CPU],
                title=_resources_title(sampled),
                subtitle=(
                    f"{fixed.text()} ｜ 靶機上限 {APP_MEM_LIMIT_MIB} MiB、{APP_CORES} 核（100% = 1 核）｜ async 為對照組"
                ),
                out=figures_dir / "threadpool_cost.png",
                xlabel="THREADPOOL_SIZE（anyio thread 數）",
                log_x=True,
            )
        )
    return outs
