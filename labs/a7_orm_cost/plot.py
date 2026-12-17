"""A7 的圖：layer × mode 分組長條 —— RPS / p95、async 的領先倍數、靶機 CPU（每個請求花多少 CPU）。"""

from dataclasses import dataclass
from pathlib import Path

from labkit.plots import CustomMetric, bars
from labkit.results import RunResult, load_experiment, mean_cpu
from labs.a7_orm_cost.experiment import EXPERIMENT, LAYERS

APP_CPU = CustomMetric(label="靶機 CPU（整輪平均，100% = 1 核）", unit="%", fn=lambda r: mean_cpu(r, "app"))


def _cpu_ms_per_req(r: RunResult) -> float:
    """靶機每處理一個請求花掉的 CPU 毫秒 = 平均 CPU（核）× 1000ms ÷ RPS。"""
    return mean_cpu(r, "app") * 10 / r.summary.rps if r.summary.rps else float("nan")


CPU_PER_REQ = CustomMetric(label="每個請求的靶機 CPU 時間", unit="ms", fn=_cpu_ms_per_req)


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    users: int
    pool: int
    threadpool: int
    delay_ms: int
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        return cls(
            users=r.run.users or 0,
            pool=r.app.db_pool_size,
            threadpool=r.app.threadpool_size,
            delay_ms=int(r.run.locust_env["DELAY_MS"]),
            duration_s=r.run.duration_s or 0,
        )

    def text(self) -> str:
        return (
            f"{self.users} users、pool={self.pool}、threadpool={self.threadpool}、delay_ms={self.delay_ms}、"
            f"每輪 {self.duration_s}s、FastHttpUser constant(0)、200 筆 posts／請求"
        )


@dataclass(frozen=True)
class LayerPair:
    """同一個資料存取層的一對 async / sync。"""

    layer: str
    async_run: RunResult
    sync_run: RunResult

    @property
    def lead(self) -> float:
        sync_rps = self.sync_run.summary.rps
        return self.async_run.summary.rps / sync_rps if sync_rps else float("nan")


def _pairs(results: list[RunResult]) -> list[LayerPair]:
    """兩種 mode 都有數據的 layer，依 raw → core → orm 排。"""
    by_key = {(r.run.params["mode"], r.run.params["layer"]): r for r in results}
    return [
        LayerPair(layer, by_key["async", layer], by_key["sync", layer])
        for layer in LAYERS
        if ("async", layer) in by_key and ("sync", layer) in by_key
    ]


def _change(a: float, b: float) -> str:
    return f"{(b - a) / a:+.0%}" if a else "?"


def _rps_title(pairs: list[LayerPair]) -> str:
    if len(pairs) < 2:
        return EXPERIMENT.question
    thin, thick = pairs[0], pairs[-1]
    a0, a1 = thin.async_run.summary.rps, thick.async_run.summary.rps
    s0, s1 = thin.sync_run.summary.rps, thick.sync_run.summary.rps
    return (
        f"{thin.layer} → {thick.layer}：async {a0:.0f}→{a1:.0f} RPS（{_change(a0, a1)}）、"
        f"sync {s0:.0f}→{s1:.0f} RPS（{_change(s0, s1)}）"
    )


def _lead_title(pairs: list[LayerPair]) -> str:
    if not pairs:
        return EXPERIMENT.question
    return "async 的領先倍數：" + " → ".join(f"{p.layer} {p.lead:.2f}×" for p in pairs)


def _cpu_title(pairs: list[LayerPair]) -> str:
    if len(pairs) < 2:
        return "row → 物件的 CPU 成本落在誰身上？"
    thin, thick = pairs[0], pairs[-1]
    return (
        f"每個請求的靶機 CPU 時間（{thin.layer} → {thick.layer}）："
        f"async {_cpu_ms_per_req(thin.async_run):.2f}→{_cpu_ms_per_req(thick.async_run):.2f} ms、"
        f"sync {_cpu_ms_per_req(thin.sync_run):.2f}→{_cpu_ms_per_req(thick.sync_run):.2f} ms；"
        f"async 靶機 CPU {mean_cpu(thin.async_run, 'app'):.0f}%→{mean_cpu(thick.async_run, 'app'):.0f}%"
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
        bars(
            results,
            title=_rps_title(pairs),
            subtitle=f"{fixed.text()} ｜ 同一句 SQL、同一個 pool、同一個 response schema，只換資料存取層",
            out=figures_dir / "layers_rps_p95.png",
            metrics=["rps", "p95_ms"],
            group="layer",
            series="mode",
        )
    )

    # 領先倍數：每根柱 = 同一層的 async RPS ÷ sync RPS（只畫兩邊都有數據的層）
    if pairs:
        leads = {p.layer: p.lead for p in pairs}
        lead = CustomMetric(label="async RPS ÷ sync RPS", unit="×", fn=lambda r: leads[r.run.params["layer"]])
        outs.append(
            bars(
                [p.async_run for p in pairs],
                title=_lead_title(pairs),
                subtitle=f"同一層、同條件下 async 比 sync 快幾倍 ｜ {fixed.text()}",
                out=figures_dir / "async_lead.png",
                metrics=[lead],
                group="layer",
                series="mode",
            )
        )

    # CPU 落在誰身上：async 只有一條 event loop thread（≈ 1 核），sync 的 threads 可以跨核
    sampled = [r for r in results if r.resources is not None]
    if sampled:
        sampled_pairs = [p for p in pairs if p.async_run.resources is not None and p.sync_run.resources is not None]
        outs.append(
            bars(
                sampled,
                title=_cpu_title(sampled_pairs),
                subtitle=f"每個請求的 CPU 時間 = 平均 CPU（核）÷ RPS ｜ {fixed.text()}",
                out=figures_dir / "app_cpu.png",
                metrics=[APP_CPU, CPU_PER_REQ],
                group="layer",
                series="mode",
            )
        )
    return outs
