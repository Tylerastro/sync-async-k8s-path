"""K8s lab 的時間軸圖：Locust（RPS、p95、錯誤）和叢集狀態（Ready Pod、重啟、replicas、CPU）疊在同一條時間軸上。

外觀沿用 labkit.style（同一套標題列、色票、字型）；每輪一色（run_colors：mode 是 sync / async 時用固定色）。
中途動作（B4 的換版）畫成該輪顏色的垂直虛線，所有子圖都看得到。
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib.lines import Line2D
from matplotlib.ticker import FuncFormatter, MaxNLocator

from labkit import style
from labkit.k8s_results import K8sRun, ok_rps, per_second
from labkit.plots import _log_formatter, _save, run_colors

# 一個子圖要畫的一條線：(t, y, 線型)；線型 "solid" / "dashed" / "step"
Series = tuple[np.ndarray, np.ndarray, str]


@dataclass(frozen=True)
class Panel:
    title: str
    unit: str
    fn: Callable[[K8sRun], list[Series]]
    log: bool = False
    integer: bool = False
    height: float = 1.0
    ymax: float | None = None  # 固定上限（例如 Ready Pod 數）


def _arr(s) -> np.ndarray:
    return np.asarray(s, dtype=float)


# ---- 常用子圖 ----
def users_panel() -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        h = k.result.history
        return [(_arr(h["t_s"]), _arr(h["users"]), "step")]

    return Panel("併發使用者", "users", fn, integer=True, height=0.6)


def ok_rps_panel(title: str = "成功請求（逐秒）") -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        o = ok_rps(k.result)
        return [(_arr(o["t_s"]), _arr(o["ok_rps"]), "solid")]

    return Panel(title, "RPS", fn)


def fail_rps_panel() -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        h = per_second(k.result)
        return [(_arr(h["t_s"]), _arr(h["fail_rps"]), "solid")]

    return Panel("失敗請求（逐秒）", "RPS", fn)


def fail_ratio_panel() -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        h = per_second(k.result).rolling(5, min_periods=1, center=True).sum()
        rps = _arr(h["rps"])
        with np.errstate(divide="ignore", invalid="ignore"):
            y = np.where(rps > 0, _arr(h["fail_rps"]) / rps * 100, np.nan)
        return [(_arr(per_second(k.result)["t_s"]), y, "solid")]

    return Panel("失敗率（5 秒窗）", "%", fn)


def p95_panel(endpoint: str | None = None, log: bool = True) -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        h = k.result.history if endpoint is None else k.result.history_by_name
        if h is None:
            return []
        if endpoint is not None:
            h = h[h["name"] == endpoint]
        return [(_arr(h["t_s"]), _arr(h["p95_ms"]), "solid")]

    name = f"{endpoint} p95 延遲" if endpoint else "p95 延遲"
    return Panel(name + "（近 10 秒滑動窗）", "ms", fn, log=log)


def ready_panel(*, with_desired: bool = False, ymax: float | None = None) -> Panel:
    """實線：Ready 的 app Pod 數；虛線：Deployment 想要的 replicas（HPA 時就是 HPA 的決定）。"""

    def fn(k: K8sRun) -> list[Series]:
        d = k.deploy
        if d.empty:
            return []
        out: list[Series] = [(_arr(d["t"]), _arr(d["pods_ready"]), "step")]
        if with_desired:
            out.append((_arr(d["t"]), _arr(d["spec_replicas"]), "dashed-step"))
        return out

    title = "Ready 的 Pod（實線）與目標 replicas（虛線）" if with_desired else "Ready 的 app Pod"
    return Panel(title, "個", fn, integer=True, height=0.7, ymax=ymax)


def restarts_panel() -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        d = k.deploy
        if d.empty:
            return []
        return [(_arr(d["t"]), _arr(d["restarts"]), "step")]

    return Panel("容器重啟次數（累計）", "次", fn, integer=True, height=0.7)


def role_cpu_panel(role: str = "app", title: str = "靶機 CPU（所有 app Pod 加總）") -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        c = k.role_cpu(role)
        if c.empty:
            return []
        return [(_arr(c["t"]), _arr(c["cpu_pct"]), "solid")]

    return Panel(title, "%，100% = 1 核", fn)


def pg_conns_panel() -> Panel:
    def fn(k: K8sRun) -> list[Series]:
        g = k.pg
        if g.empty:
            return []
        return [(_arr(g["t"]), _arr(g["total"]), "solid")]

    return Panel("PostgreSQL client 連線數", "條", fn, integer=True, height=0.8)


# ---- 主函式 ----
def timeline(
    runs: Sequence[K8sRun],
    *,
    title: str,
    subtitle: str,
    out: Path,
    panels: Sequence[Panel],
    t_max: float | None = None,
    labels: Sequence[str] | None = None,
) -> Path:
    runs = list(runs)
    colors = dict(zip([k.run.id for k in runs], run_colors([k.result for k in runs])))
    heights = [p.height for p in panels]
    multi = len(runs) > 1
    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=sum(heights) * 2.1 + 0.35, has_legend=True)
    axes = fig.subplots(len(panels), 1, sharex=True, squeeze=False, gridspec_kw={"height_ratios": heights})[:, 0]

    end = 0.0
    for ax, panel in zip(axes, panels):
        style.style_axes(ax)
        ymax = 0.0
        for k in runs:
            c = colors[k.run.id]
            for t, y, kind in panel.fn(k):
                if t.size == 0:
                    continue
                end = max(end, float(np.nanmax(t)))
                if kind == "step":
                    ax.step(t, y, where="post", color=c, lw=1.8)
                elif kind == "dashed-step":
                    ax.step(t, y, where="post", color=c, lw=1.3, ls=(0, (4, 2.5)), alpha=0.9)
                elif kind == "dashed":
                    ax.plot(t, y, color=c, lw=1.3, ls=(0, (4, 2.5)), alpha=0.9)
                else:
                    ax.plot(t, y, color=c, lw=1.6)
                finite = y[np.isfinite(y)]
                if finite.size:
                    ymax = max(ymax, float(finite.max()))
            # 中途動作：同色垂直虛線
            if not k.actions.empty:
                for t_act in k.actions["t"]:
                    ax.axvline(float(t_act), color=c, lw=1.0, ls=(0, (2, 2)), alpha=0.8, zorder=1)
        if panel.log and ymax > 0:
            ax.set_yscale("log")
            ax.yaxis.set_major_formatter(_log_formatter())
            ax.set_title(f"{panel.title}（{panel.unit}，對數刻度）")
        else:
            top = panel.ymax if panel.ymax is not None else (ymax * 1.15 if ymax > 0 else 1.0)
            ax.set_ylim(0, top)
            ax.yaxis.set_major_locator(MaxNLocator(nbins=4, integer=panel.integer, steps=[1, 2, 2.5, 5, 10]))
            ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
            ax.set_title(f"{panel.title}（{panel.unit}）")

    axes[-1].set_xlim(0, t_max if t_max else max(end, 1.0))
    axes[-1].xaxis.set_major_locator(MaxNLocator(nbins=12, integer=True))
    axes[-1].set_xlabel("經過時間（秒，0 = Locust 開始）")

    handles = [Line2D([], [], color=colors[k.run.id], lw=2.2) for k in runs]
    names = list(labels) if labels else [k.run.label for k in runs]
    if any(not k.actions.empty for k in runs):
        handles.append(Line2D([], [], color=style.MUTED, lw=1.0, ls=(0, (2, 2))))
        acts = sorted({str(a) for k in runs if not k.actions.empty for a in k.actions["label"]})
        names.append("、".join(acts) + "（垂直虛線）")
    if multi or len(handles) > 1:
        style.add_legend(fig, handles, names)
    return _save(fig, out)


def first_time(df: pd.DataFrame, mask: pd.Series) -> float | None:
    rows = df[mask]
    return float(rows["t"].iloc[0]) if not rows.empty else None


# ============================================================ 有重複的參數掃描


def rep_sweep(
    results: Sequence,
    *,
    x: str,
    series: str,
    metrics: Sequence,
    title: str,
    subtitle: str,
    out: Path,
    xlabel: str,
    ideal: dict[str, Callable[[float], float]] | None = None,
    ideal_label: str = "理想值（同色虛線）",
    ideal_panel: int = 0,
) -> Path:
    """同一組條件跑了好幾次時用：實線連「平均」，每一次的結果畫成小空心點 —— 變異一眼看得到。

    x、series 取自 run.params；metrics 同 labkit.plots（Summary 欄位名或 CustomMetric）。
    ideal：{series 值: f(x)}，畫在第 ideal_panel 個子圖（預設第一個，通常是 RPS）。
    """
    from labkit.plots import _end_labels, _grid, _line_handle, _resolve, _safe, series_colors

    results = list(results)
    specs = [_resolve(m) for m in metrics]
    svals = list(dict.fromkeys(str(r.run.params[series]) for r in results))
    cmap = series_colors(svals)
    xs_all = sorted({float(r.run.params[x]) for r in results})
    ncols = min(3, len(specs))
    nrows = -(-len(specs) // ncols)
    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=nrows * 3.7, has_legend=True)
    axes = _grid(fig, len(specs), ncols)
    lo, hi = xs_all[0], xs_all[-1]
    span = (hi - lo) or 1.0
    for pi, (ax, spec) in enumerate(zip(axes, specs)):
        style.style_axes(ax)
        ax.set_title(spec.title)
        ymax = 0.0
        ends = []
        for s in svals:
            rows = [r for r in results if str(r.run.params[series]) == s]
            pts: dict[float, list[float]] = {}
            for r in rows:
                v = _safe(spec.fn, r)
                if np.isfinite(v):
                    pts.setdefault(float(r.run.params[x]), []).append(v)
            if not pts:
                continue
            xs = sorted(pts)
            means = [float(np.mean(pts[v])) for v in xs]
            ax.plot(xs, means, color=cmap[s], lw=2, marker="o", ms=7.5, mfc=cmap[s], mec=style.SURFACE, mew=1.8, zorder=4)
            for v in xs:
                ax.scatter([v] * len(pts[v]), pts[v], s=26, facecolors="none", edgecolors=cmap[s], lw=1.1, zorder=5)
                ymax = max(ymax, max(pts[v]))
            ends.append((s, xs[-1], means[-1]))
        if ideal and pi == ideal_panel:
            grid = np.linspace(lo, hi, 100)
            for s, f in ideal.items():
                ty = np.array([f(v) for v in grid])
                ax.plot(grid, ty, color=cmap.get(s, style.MUTED), lw=1.5, ls=(0, (4, 2.5)), alpha=0.9, zorder=3)
                ymax = max(ymax, float(np.nanmax(ty)))
        top = ymax * 1.15 if ymax > 0 else 1.0
        ax.set_ylim(0, top)
        ax.set_xlim(lo - 0.08 * span, hi + 0.22 * span)
        ax.xaxis.set_major_locator(MaxNLocator(nbins=len(xs_all) + 1))
        ax.set_xticks(xs_all)
        ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _p: f"{v:g}"))
        ax.yaxis.set_major_locator(MaxNLocator(nbins=5))
        ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
        ax.set_xlabel(xlabel)
        _end_labels(ax, ends, top, spec.unit, show_name=len(svals) > 1)
    handles = [_line_handle(cmap[s], marker=True) for s in svals]
    labels = [f"{s}（實線 = 平均）" for s in svals]
    handles.append(Line2D([], [], ls="none", marker="o", mfc="none", mec=style.INK_2, ms=6))
    labels.append("每一次的結果")
    if ideal:
        handles.append(_line_handle(style.MUTED, dashed=True))
        labels.append(ideal_label)
    style.add_legend(fig, handles, labels)
    return _save(fig, out)


def revision_panel(ymax: float | None = None) -> Panel:
    """換版用：實線 = 舊版本（第一個看到的 pod-template-hash）Ready 的 Pod 數；虛線 = 新版本 Ready 的 Pod 數。"""

    def fn(k: K8sRun) -> list[Series]:
        p = k.pods
        if p.empty:
            return []
        first = str(p["revision"].iloc[0])
        p = p.assign(old=(p["revision"].astype(str) == first))
        ts = np.sort(p["t"].unique())
        g = p[p["ready"] == 1].groupby(["t", "old"]).size().unstack(fill_value=0).reindex(ts, fill_value=0)
        old = _arr(g[True]) if True in g else np.zeros(len(ts))
        new = _arr(g[False]) if False in g else np.zeros(len(ts))
        return [(_arr(ts), old, "step"), (_arr(ts), new, "dashed-step")]

    return Panel("Ready 的 Pod：舊版本（實線）、新版本（虛線）", "個", fn, integer=True, height=0.8, ymax=ymax)
