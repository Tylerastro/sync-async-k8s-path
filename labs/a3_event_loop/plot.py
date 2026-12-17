"""A3 的圖：B / A / C 的主端點與 /healthz 探針對照；探針延遲的時間序列。"""

from dataclasses import dataclass, replace
from math import nan
from pathlib import Path

from labkit.plots import CustomMetric, bars, timeseries
from labkit.results import RunResult, endpoint, load_experiment, mean_cpu
from labs.a3_event_loop.experiment import EXPERIMENT, PROBE_NAME


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    main_users: int
    sleep_s: float
    fib_n: int
    probe_interval_s: float
    probe_timeout_s: float
    duration_s: int

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        env = r.run.locust_env
        return cls(
            main_users=(r.run.users or 1) - 1,  # 扣掉 1 個探針
            sleep_s=float(env["SLEEP_SECONDS"]),
            fib_n=int(env["FIB_N"]),
            probe_interval_s=float(env["PROBE_INTERVAL_S"]),
            probe_timeout_s=float(env["PROBE_TIMEOUT_S"]),
            duration_s=r.run.duration_s or 0,
        )

    def text(self) -> str:
        return (
            f"每輪 {self.main_users} users（constant(0)）＋ 1 個探針（每 {self.probe_interval_s:g}s GET /healthz，"
            f"逾時 {self.probe_timeout_s:g}s）、跑 {self.duration_s}s ｜ sleep {self.sleep_s:g}s、fib({self.fib_n})、"
            f"1 個 uvicorn worker"
        )


def _stat(r: RunResult, name: str, col: str) -> float:
    try:
        return float(endpoint(r, name)[col])
    except KeyError:  # 這輪沒有這個端點的紀錄（例如 smoke 太短，一個請求都沒回來）
        return nan


def _main(r: RunResult, col: str) -> float:
    return _stat(r, str(r.run.params["endpoint"]), col)


def _probe(r: RunResult, col: str) -> float:
    return _stat(r, PROBE_NAME, col)


def _cpu(r: RunResult, role: str) -> float:
    return mean_cpu(r, role) if r.resources is not None else nan


def _endpoint_view(r: RunResult, name: str) -> RunResult | None:
    """timeseries() 只畫 Aggregated：把 history 換成單一端點那幾列，其餘欄位補 NaN 維持同樣的 schema。"""
    by_name = r.history_by_name
    if by_name is None:
        return None
    one = by_name.loc[by_name["name"] == name].drop(columns="name")
    if one.empty:
        return None
    for col in r.history.columns.difference(one.columns):
        one[col] = nan
    return replace(r, history=one[list(r.history.columns)].reset_index(drop=True))


def _bars_title(by_variant: dict[str, RunResult]) -> str:
    b, a, c = (by_variant.get(v) for v in ("B", "A", "C"))
    if b is None or a is None:
        return EXPERIMENT.question
    title = f"一個 time.sleep 凍結全服務：不相干的 /healthz p95 從 {_probe(b, 'p95_ms'):.0f} ms 變成 {_probe(a, 'p95_ms'):.0f} ms"
    if c is not None:
        title += f"；CPU bound 也一樣（{_probe(c, 'p95_ms'):.0f} ms）"
    return title


def _probe_title(views: list[RunResult]) -> str:
    peaks = "、".join(f"{v.run.params['variant']} {v.history['p95_ms'].max():.0f} ms" for v in views)
    return f"旁人也被拖下水：/healthz 探針的近 10 秒 p95 峰值 —— {peaks}"


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    by_variant = {str(r.run.params["variant"]): r for r in results}
    outs: list[Path] = []

    outs.append(
        bars(
            results,
            title=_bars_title(by_variant),
            subtitle=fixed.text(),
            out=figures_dir / "abc_compare.png",
            metrics=[
                CustomMetric("主端點 RPS", "req/s", lambda r: _main(r, "rps")),
                CustomMetric("主端點 p95", "ms", lambda r: _main(r, "p95_ms")),
                CustomMetric("/healthz 探針 p95", "ms", lambda r: _probe(r, "p95_ms")),
                CustomMetric(f"/healthz 探針失敗數（含 {fixed.probe_timeout_s:g}s 逾時）", "次", lambda r: _probe(r, "failures")),
                CustomMetric("靶機 CPU（100% = 1 核）", "%", lambda r: _cpu(r, "app")),
            ],
        )
    )

    views = [v for r in results if (v := _endpoint_view(r, PROBE_NAME)) is not None]
    if views:
        outs.append(
            timeseries(
                views,
                title=_probe_title(views),
                subtitle=f"{fixed.text()} ｜ 逾時記為失敗、延遲 ≈ {fixed.probe_timeout_s:g}s（線的天花板）",
                out=figures_dir / "healthz_probe.png",
                metrics=["p95_ms", "rps"],
                show_users=False,
            )
        )
    return outs
