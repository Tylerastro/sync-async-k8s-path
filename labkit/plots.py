"""四種標準圖 —— 每個 lab 的 plot.py 只組合這四種，全課程的圖長得一致。

共通約定：
    - title：寫結論或問題（給人一眼看懂）；subtitle：實驗條件（users、delay、pool、時長）
    - 存成 PNG（給 README / index.html 引用），回傳輸出路徑
    - 不寫死數字：所有標註都從 RunResult 算出來
    - results 依傳入順序決定顏色與圖例順序

配色規則（全課程一致）：
    - series 值是 sync / async 時用 SERIES_COLORS 的固定色
    - 每輪各一色的圖（timeseries / resources / 不分組的 bars）：若某個 params 欄位能一對一對到
      sync / async 就用固定色，否則依順序取 style.FALLBACK —— 同一個 lab 的幾張圖，同一輪永遠同色
"""

import math
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from matplotlib.artist import Artist
from matplotlib.axes import Axes
from matplotlib.lines import Line2D
from matplotlib.patches import Patch, PathPatch
from matplotlib.path import Path as MplPath
from matplotlib.text import Text
from matplotlib.ticker import FixedLocator, FuncFormatter, MaxNLocator, NullLocator
from matplotlib.transforms import IdentityTransform

from labkit import style
from labkit.results import RunResult


@dataclass(frozen=True)
class CustomMetric:
    """Summary 欄位以外的指標，例如攻擊機平均 CPU、某個端點的 p95、靶機記憶體峰值。"""

    label: str  # 子圖標題，例如「攻擊機 CPU」
    unit: str  # 例如「%」「ms」「MiB」
    fn: Callable[[RunResult], float]


# metric 可以是 Summary 欄位名（rps / p50_ms / p95_ms / p99_ms / fail_ratio / requests / failures）或 CustomMetric
Metric = str | CustomMetric

# 全課程固定配色：同一個 series 值在每張圖都是同一個顏色（sync 永遠是 sync 的顏色）
SERIES_COLORS: dict[str, str] = {
    "sync": style.SYNC,
    "async": style.ASYNC,
}

# Summary 欄位 → (子圖標題, 單位, 換算倍率)；fail_ratio 存的是 0–1，畫成 %
_SUMMARY_METRICS: dict[str, tuple[str, str, float]] = {
    "rps": ("吞吐量", "RPS", 1.0),
    "p50_ms": ("p50 延遲", "ms", 1.0),
    "p95_ms": ("p95 延遲", "ms", 1.0),
    "p99_ms": ("p99 延遲", "ms", 1.0),
    "fail_ratio": ("失敗率", "%", 100.0),
    "requests": ("請求總數", "次", 1.0),
    "failures": ("失敗請求數", "次", 1.0),
}

# timeseries 可畫的欄位（history 的欄名）；"fail_ratio" 由 fail_rps / rps 算出
_HISTORY_METRICS: dict[str, tuple[str, str]] = {
    "rps": ("吞吐量", "RPS"),
    "fail_rps": ("失敗請求", "RPS"),
    "p50_ms": ("p50 延遲", "ms"),
    "p95_ms": ("p95 延遲", "ms"),
    "p99_ms": ("p99 延遲", "ms"),
    "fail_ratio": ("失敗率", "%"),
    "users": ("併發使用者", "users"),
}

_ROLE_NAMES = {"app": "靶機 app", "db": "資料庫 db", "locust": "攻擊機 locust", "other": "其他容器"}

# 長條規格（點數；@125dpi 約 1.74 px/pt）
_BAR_CAP_PT = 26.0  # 柱寬上限：寧可留白也不要塞滿整格
_BAR_GAP_PT = 1.2  # 相鄰柱之間的底色縫
_BAR_RADIUS_PT = 2.4  # 柱頂圓角（底部保持直角）


# ============================================================ 共用小工具


@dataclass(frozen=True)
class _MetricSpec:
    label: str
    unit: str
    fn: Callable[[RunResult], float]

    @property
    def title(self) -> str:
        return f"{self.label}（{self.unit}）" if self.unit else self.label


def _resolve(metric: Metric) -> _MetricSpec:
    if isinstance(metric, CustomMetric):
        return _MetricSpec(metric.label, metric.unit, metric.fn)
    if metric not in _SUMMARY_METRICS:
        raise ValueError(f"未知的 metric {metric!r}；可用：{', '.join(_SUMMARY_METRICS)}，或用 CustomMetric")
    label, unit, scale = _SUMMARY_METRICS[metric]
    return _MetricSpec(label, unit, lambda r, k=metric, s=scale: float(getattr(r.summary, k)) * s)


def _safe(fn: Callable[[RunResult], float], r: RunResult) -> float:
    try:
        v = fn(r)
        return float(v) if v is not None else math.nan
    except (KeyError, ValueError, TypeError, ZeroDivisionError) as e:
        _warn(f"{r.run.id}：指標算不出來（{e}）")
        return math.nan


def _warn(msg: str) -> None:
    print(f"[labkit.plots] 警告：{msg}", file=sys.stderr)


def _finite(v: float) -> bool:
    return v is not None and not (isinstance(v, float) and math.isnan(v)) and math.isfinite(v)


def run_colors(results: Sequence[RunResult]) -> list[str]:
    """每輪一色。某個 params 欄位（優先 mode）能把各輪一對一對到 SERIES_COLORS 時用固定色，否則依序取色。"""
    if not results:
        return []
    common = set.intersection(*(set(r.run.params) for r in results))
    for key in sorted(common, key=lambda k: (k != "mode", k)):
        vals = [str(r.run.params[key]) for r in results]
        if all(v in SERIES_COLORS for v in vals) and len(set(vals)) == len(vals):
            return [SERIES_COLORS[v] for v in vals]
    if len(results) > len(style.FALLBACK):
        _warn(f"{len(results)} 輪畫在同一張圖，超過 {len(style.FALLBACK)} 色會重複 —— 考慮拆圖")
    return [style.FALLBACK[i % len(style.FALLBACK)] for i in range(len(results))]


def series_colors(values: Sequence[str]) -> dict[str, str]:
    """series 值 → 顏色。sync / async 用固定色，其餘依出現順序取 FALLBACK（跳過已被用掉的顏色）。"""
    out: dict[str, str] = {}
    used = {SERIES_COLORS[v] for v in values if v in SERIES_COLORS}
    pool = [c for c in style.FALLBACK if c not in used]
    i = 0
    for v in values:
        if v in out:
            continue
        if v in SERIES_COLORS:
            out[v] = SERIES_COLORS[v]
        else:
            out[v] = pool[i % len(pool)] if pool else style.FALLBACK[i % len(style.FALLBACK)]
            i += 1
    return out


def _save(fig, out: Path) -> Path:
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out)
    import matplotlib.pyplot as plt

    plt.close(fig)
    return out


def _empty_figure(title: str, subtitle: str, out: Path, message: str) -> Path:
    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=2.2, has_legend=False)
    ax = fig.add_subplot(1, 1, 1)
    style.no_data(ax, message)
    _warn(f"{out.name}：{message}")
    return _save(fig, out)


def _grid(fig, n: int, ncols: int, **kw) -> list[Axes]:
    nrows = math.ceil(n / ncols)
    axes = fig.subplots(nrows, ncols, squeeze=False, **kw)
    flat = [ax for row in axes for ax in row]
    for ax in flat[n:]:
        ax.set_visible(False)
    return flat[:n]


def _line_handle(color: str, *, dashed: bool = False, marker: bool = False) -> Line2D:
    return Line2D(
        [],
        [],
        color=color,
        lw=2,
        ls=(0, (4, 2.5)) if dashed else "-",
        marker="o" if marker else None,
        ms=6.5,
        mfc=color,
        mec=color,
        mew=0,
    )


def _patch_handle(color: str) -> Patch:
    return Patch(facecolor=color, edgecolor="none")


def _log_formatter() -> FuncFormatter:
    return FuncFormatter(style.fmt_tick)


# ============================================================ 長條（自繪：柱頂圓角、固定柱寬上限、底色縫）


class _Bar(Artist):
    """一根柱 + 柱頂數值。在 draw 時才換算像素，所以柱寬上限、縫寬、圓角在任何版面下都精確。"""

    def __init__(
        self,
        *,
        center: float,
        group_w: float,
        index: int,
        count: int,
        value: float,
        color: str,
        label: str,
        label_pt: float,
    ) -> None:
        super().__init__()
        self.center, self.group_w, self.index, self.count = center, group_w, index, count
        self.value, self.color, self.label, self.label_pt = value, color, label, label_pt
        self.set_zorder(3)
        self.set_in_layout(False)  # 否則預設的 (0,0) window extent 會把 constrained layout 拉歪

    def draw(self, renderer) -> None:
        if not self.get_visible():
            return
        ax = self.axes
        tx = ax.transData
        px = renderer.points_to_pixels
        cx, base = tx.transform((self.center, 0.0))
        xl = tx.transform((self.center - self.group_w / 2, 0.0))[0]
        xr = tx.transform((self.center + self.group_w / 2, 0.0))[0]
        gap = px(_BAR_GAP_PT) if self.count > 1 else 0.0
        bw = min((abs(xr - xl) - gap * (self.count - 1)) / self.count, px(_BAR_CAP_PT))
        bw = max(bw, 2.0)
        total = self.count * bw + (self.count - 1) * gap
        left = cx - total / 2 + self.index * (bw + gap)
        right = left + bw

        label_y = base + px(3)
        label_va = "bottom"
        if _finite(self.value) and self.value != 0:
            top = tx.transform((self.center, self.value))[1]
            h = top - base
            r = max(0.0, min(px(_BAR_RADIUS_PT), bw / 2, abs(h)))
            s = 1 if h >= 0 else -1
            verts = [
                (left, base),
                (left, top - s * r),
                (left, top),
                (left + r, top),
                (right - r, top),
                (right, top),
                (right, top - s * r),
                (right, base),
                (left, base),
            ]
            codes = [
                MplPath.MOVETO,
                MplPath.LINETO,
                MplPath.CURVE3,
                MplPath.CURVE3,
                MplPath.LINETO,
                MplPath.CURVE3,
                MplPath.CURVE3,
                MplPath.LINETO,
                MplPath.CLOSEPOLY,
            ]
            patch = PathPatch(
                MplPath(verts, codes), facecolor=self.color, edgecolor="none", transform=IdentityTransform()
            )
            patch.set_figure(self.figure)
            patch.set_clip_box(ax.bbox)
            patch.draw(renderer)
            label_y, label_va = (top + px(3), "bottom") if h >= 0 else (top - px(3), "top")

        text = Text(
            (left + right) / 2,
            label_y,
            self.label,
            ha="center",
            va=label_va,
            fontsize=self.label_pt,
            color=style.INK if _finite(self.value) else style.MUTED,
            transform=IdentityTransform(),
        )
        text.set_figure(self.figure)
        text.draw(renderer)


def _wrap_tick(label: str, slot_in: float, pt: float) -> str:
    units = max(6.0, slot_in * 72 * 0.92 / (pt * 0.55))
    return "\n".join(style.wrap(label, units))


# ============================================================ 1) 時間序列


def _history_series(r: RunResult, key: str) -> tuple[np.ndarray, np.ndarray] | None:
    """key 可以是 history 欄位，或 'p95_ms@/healthz' 指定某個端點（需要 --csv-full-history）。"""
    col, _, name = key.partition("@")
    if name:
        h = r.history_by_name
        if h is None:
            return None
        h = h[h["name"] == name]
        if h.empty:
            return None
    else:
        h = r.history
    if h is None or h.empty:
        return None
    t = h["t_s"].to_numpy(dtype=float)
    if col == "fail_ratio":
        rps = h["rps"].to_numpy(dtype=float)
        fail = h["fail_rps"].to_numpy(dtype=float)
        with np.errstate(divide="ignore", invalid="ignore"):
            y = np.where(rps > 0, fail / rps * 100.0, np.nan)
    else:
        y = h[col].to_numpy(dtype=float)
    return t, y


def timeseries(
    results: Sequence[RunResult],
    *,
    title: str,
    subtitle: str,
    out: Path,
    metrics: Sequence[str] = ("rps", "p95_ms"),
    show_users: bool = True,
    log_y: bool | None = None,
    endpoint: str | None = None,
) -> Path:
    """時間序列：每個 metric 一個子圖（共用 x = 秒），每輪一條線；show_users 時最上方加一個 users 階梯子圖
    （不疊在同一個 y 軸上 —— 雙 y 軸會捏造相關性）。

    metrics：rps / fail_rps / p50_ms / p95_ms / p99_ms / fail_ratio（%）/ users；
             加上 "@端點名" 只看某個端點，例如 "p95_ms@/healthz"（需要 history_by_name）。
    endpoint：整張圖都改看這個端點（等同每個 metric 都加上 "@endpoint"；users 階梯仍用整體）。
    log_y：延遲子圖用對數刻度；None = 自動（最大 / 最小 > 100 倍時）。

    注意百分位數的語意：runner 在沒有 --processes 時會自動加 --csv-full-history，
    這時 history 的 p50/p95/p99 是「最近約 10 秒」的滾動視窗；
    --processes 的輪次不能加這個 flag，history 的百分位數是「從開跑到當下」的累積值，曲線會被平滑掉。
    RPS 兩種情況都是滾動值。
    """
    results = list(results)
    if endpoint:
        metrics = [m if ("@" in m or m == "users") else f"{m}@{endpoint}" for m in metrics]
    for m in metrics:
        if not isinstance(m, str):
            raise TypeError("timeseries 的 metrics 只接受欄位名字串（CustomMetric 是整輪一個值，請用 bars / sweep）")
        if m.partition("@")[0] not in _HISTORY_METRICS:
            raise ValueError(f"未知的時間序列欄位 {m!r}；可用：{', '.join(_HISTORY_METRICS)}（可加 @端點名）")
    with_data = [r for r in results if not r.history.empty]
    if not with_data:
        return _empty_figure(title, subtitle, out, "沒有 locust_stats_history.csv 資料")

    panels: list[str] = (["users"] if show_users and "users" not in metrics else []) + list(metrics)
    heights = [0.62 if p == "users" else 1.0 for p in panels]
    colors = dict(zip([r.run.id for r in results], run_colors(results)))
    multi = len(with_data) > 1

    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=sum(heights) * 2.35 + 0.35, has_legend=multi)
    axes = fig.subplots(len(panels), 1, sharex=True, squeeze=False, gridspec_kw={"height_ratios": heights})[:, 0]

    t_max = 0.0
    for ax, key in zip(axes, panels):
        col, _, name = key.partition("@")
        label, unit = _HISTORY_METRICS[col]
        style.style_axes(ax)
        drawn = []
        for r in with_data:
            series = _history_series(r, key)
            if series is None:
                continue
            t, y = series
            t_max = max(t_max, float(np.nanmax(t)) if t.size else 0.0)
            if col == "users":
                ax.step(t, y, where="post", color=colors[r.run.id], lw=1.8)
            else:
                ax.plot(t, y, color=colors[r.run.id], lw=1.6)
            drawn.append(y)
        is_latency = col.endswith("_ms")
        use_log = False
        if drawn and is_latency:
            allv = np.concatenate([d[np.isfinite(d) & (d > 0)] for d in drawn]) if drawn else np.array([])
            if allv.size:
                ratio = allv.max() / max(allv.min(), 1e-9)
                use_log = log_y if log_y is not None else ratio > 100
        title_txt = f"{name} {label}" if name else label
        if use_log:
            ax.set_yscale("log")
            ax.yaxis.set_major_formatter(_log_formatter())
            ax.yaxis.set_minor_locator(NullLocator())
            ax.set_title(f"{title_txt}（{unit}，對數刻度）")
        else:
            ax.set_ylim(bottom=0)
            ax.yaxis.set_major_locator(MaxNLocator(nbins=4, steps=[1, 2, 2.5, 5, 10], integer=col == "users"))
            ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
            ax.set_title(f"{title_txt}（{unit}）")
        if not drawn:
            style.no_data(ax, f"沒有 {key} 的時間序列" + ("（需要 --csv-full-history）" if name else ""))

    axes[-1].set_xlim(0, max(t_max, 1.0))
    axes[-1].xaxis.set_major_locator(MaxNLocator(nbins=10, integer=True))
    axes[-1].set_xlabel("經過時間（秒）")

    if multi:
        style.add_legend(fig, [_line_handle(colors[r.run.id]) for r in with_data], [r.run.label for r in with_data])
    return _save(fig, out)


# ============================================================ 2) 對照長條


def bars(
    results: Sequence[RunResult],
    *,
    title: str,
    subtitle: str,
    out: Path,
    metrics: Sequence[Metric] = ("rps", "p50_ms", "p95_ms"),
    group: str | None = None,
    series: str | None = None,
) -> Path:
    """對照長條：每個 metric 一個子圖，柱頂標數值。
    預設每輪一根柱；給 group + series（取自 run.params）時畫分組長條，
    例如 A7：group="layer"（raw / core / orm）、series="mode"（sync / async）。"""
    results = list(results)
    if (group is None) != (series is None):
        raise ValueError("group 與 series 要一起給（或都不給）")
    if not results:
        return _empty_figure(title, subtitle, out, "沒有任何一輪的資料")
    specs = [_resolve(m) for m in metrics]

    # 每根柱的位置：(x 中心, 組內 index, 組內柱數, 顏色, 對應的 result)
    placed: list[tuple[float, int, int, str, RunResult]] = []
    legend: tuple[list, list[str]] = ([], [])
    if group is None:
        colors = run_colors(results)
        ticks = [r.run.label for r in results]
        for i, (r, c) in enumerate(zip(results, colors)):
            placed.append((float(i), 0, 1, c, r))
    else:
        usable = [r for r in results if group in r.run.params and series in r.run.params]
        for r in results:
            if r not in usable:
                _warn(f"{r.run.id} 的 params 缺 {group!r} 或 {series!r}，不畫進分組長條")
        groups = list(dict.fromkeys(str(r.run.params[group]) for r in usable))
        svals = list(dict.fromkeys(str(r.run.params[series]) for r in usable))
        cmap = series_colors(svals)
        ticks = groups
        for r in usable:
            gi = groups.index(str(r.run.params[group]))
            si = svals.index(str(r.run.params[series]))
            placed.append((float(gi), si, len(svals), cmap[str(r.run.params[series])], r))
        if len(svals) > 1:
            legend = ([_patch_handle(cmap[s]) for s in svals], svals)

    n_slots = len(ticks)
    bars_per_slot = max((p[2] for p in placed), default=1)
    max_cols = max(1, min(3, int(16 // max(n_slots * bars_per_slot, 1)) or 1))
    nrows = math.ceil(len(specs) / max_cols)
    ncols = math.ceil(len(specs) / nrows)
    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=nrows * 3.5, has_legend=bool(legend[0]))
    axes = _grid(fig, len(specs), ncols)

    panel_w_in = (style.FIG_W - 2 * style.PAD_X) / ncols
    slot_in = panel_w_in / max(n_slots, 1)
    label_pt = style.SMALL_PT + (0.5 if bars_per_slot * n_slots <= 8 else -0.5)

    for ax, spec in zip(axes, specs):
        style.style_axes(ax)
        ax.set_title(spec.title)
        values = []
        for x, idx, cnt, color, r in placed:
            v = _safe(spec.fn, r)
            values.append(v)
            # NaN（例如 CustomMetric 算不出來）→ 留空位、底部標一個「—」；短，相鄰兩根都缺也不會疊字
            text = style.fmt_num(v, "%" if spec.unit == "%" else "") if _finite(v) else "—"
            ax.add_artist(
                _Bar(center=x, group_w=0.72, index=idx, count=cnt, value=v, color=color, label=text, label_pt=label_pt)
            )
        finite = [v for v in values if _finite(v)]
        vmax = max(finite) if finite else 0.0
        vmin = min(finite) if finite else 0.0
        top = vmax * 1.2 if vmax > 0 else (0.0 if vmin < 0 else 1.0)
        ax.set_ylim(vmin * 1.2 if vmin < 0 else 0, top)  # 負值（例如差值類 CustomMetric）往下長
        if vmin < 0:
            ax.axhline(0, color=style.BASELINE, lw=0.8, zorder=2)
        ax.set_xlim(-0.6, n_slots - 0.4)
        ax.yaxis.set_major_locator(MaxNLocator(nbins=4))
        ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
        ax.xaxis.set_major_locator(FixedLocator(list(range(n_slots))))
        ax.set_xticklabels([_wrap_tick(t, slot_in, style.SMALL_PT + 0.5) for t in ticks])
        ax.tick_params(axis="x", length=0, pad=6)

    if legend[0]:
        style.add_legend(fig, *legend)
    return _save(fig, out)


# ============================================================ 3) 參數掃描


def sweep(
    results: Sequence[RunResult],
    *,
    x: str,
    series: str,
    y: Sequence[Metric],
    title: str,
    subtitle: str,
    out: Path,
    xlabel: str | None = None,
    theory: dict[str, Callable[[float], float]] | None = None,
    log_x: bool = False,
    theory_metric: Metric | None = None,
) -> Path:
    """參數掃描：x 與 series 取自 run.params（x 須為數值），y 每個 metric 一個子圖。
    theory：{series 值: f(x)}，畫成同色虛線的理論上限（例如 async: pool / delay）。
        只畫在 y[0] 那個子圖（慣例 y=["rps", "p95_ms"] → 上限只屬於 RPS）；單一 metric 時就畫在那一張。
        f 在 min(x)–max(x) 之間取 200 個點連續求值（log_x 時等比取點），
        所以 min(...) 這類分段式的轉折點即使落在兩個實測點之間也畫得出來。
    theory_metric：（選用）改畫在 y 裡的另一個 metric 上。"""
    results = list(results)
    usable = []
    for r in results:
        if x not in r.run.params or series not in r.run.params:
            _warn(f"{r.run.id} 的 params 缺 {x!r} 或 {series!r}，不畫進掃描圖")
            continue
        try:
            float(r.run.params[x])
        except (TypeError, ValueError):
            _warn(f"{r.run.id} 的 {x}={r.run.params[x]!r} 不是數值，略過")
            continue
        usable.append(r)
    if not usable:
        return _empty_figure(title, subtitle, out, f"沒有帶 params[{x!r}] 與 params[{series!r}] 的資料")

    specs = [_resolve(m) for m in y]
    svals = list(dict.fromkeys(str(r.run.params[series]) for r in usable))
    cmap = series_colors(svals)
    theory = {str(k): f for k, f in (theory or {}).items()}
    for k in theory:
        if k not in cmap:
            cmap.update(series_colors(svals + [k]))
    theory_idx = 0 if theory_metric is None else next((i for i, m in enumerate(y) if m == theory_metric), 0)

    xs_all = sorted({float(r.run.params[x]) for r in usable})
    if log_x and min(xs_all) <= 0:
        _warn("log_x 需要 x > 0，改用線性刻度")
        log_x = False

    nrows = math.ceil(len(specs) / 3)
    ncols = math.ceil(len(specs) / nrows)
    has_theory = bool(theory)
    fig, _ = style.new_figure(
        title=title, subtitle=subtitle, body_h=nrows * 3.7, has_legend=len(svals) > 1 or has_theory
    )
    axes = _grid(fig, len(specs), ncols)

    # x 範圍：右側多留一點給端點標籤
    lo, hi = xs_all[0], xs_all[-1]
    if log_x:
        llo, lhi = math.log10(lo), math.log10(hi)
        span = max(lhi - llo, 0.3)
        xlim = (10 ** (llo - 0.06 * span), 10 ** (lhi + 0.20 * span))
        grid_x = np.geomspace(lo, hi, 200) if hi > lo else np.array([lo])
    else:
        span = (hi - lo) if hi > lo else max(abs(hi) * 0.5, 1.0)
        xlim = (lo - 0.06 * span, hi + 0.20 * span)
        grid_x = np.linspace(lo, hi, 200) if hi > lo else np.array([lo])

    for pi, (ax, spec) in enumerate(zip(axes, specs)):
        style.style_axes(ax)
        ax.set_title(spec.title)
        ymax = 0.0
        ends: list[tuple[str, float, float]] = []  # (series, x_end, y_end)
        for s in svals:
            pts = sorted(
                (float(r.run.params[x]), _safe(spec.fn, r)) for r in usable if str(r.run.params[series]) == s
            )
            pts = [(px_, py_) for px_, py_ in pts if _finite(py_)]
            if not pts:
                continue
            xs, ys = zip(*pts)
            ymax = max(ymax, max(ys))
            ax.plot(
                xs, ys, color=cmap[s], lw=2, marker="o", ms=7.5, mfc=cmap[s], mec=style.SURFACE, mew=1.8, zorder=4
            )
            ends.append((s, xs[-1], ys[-1]))
        if pi == theory_idx:
            for s, f in theory.items():
                with np.errstate(all="ignore"):
                    ty = np.array([_eval_theory(f, v) for v in grid_x])
                if np.isfinite(ty).any():
                    ymax = max(ymax, float(np.nanmax(ty)))
                    if grid_x.size == 1:
                        ax.plot(grid_x, ty, color=cmap[s], marker="_", ms=18, mew=1.6, zorder=3)
                    else:
                        ax.plot(grid_x, ty, color=cmap[s], lw=1.6, ls=(0, (4, 2.5)), alpha=0.9, zorder=3)
        top = ymax * 1.12 if ymax > 0 else 1.0
        ax.set_ylim(0, top)
        ax.set_xlim(*xlim)
        if log_x:
            ax.set_xscale("log")
        ax.xaxis.set_major_locator(FixedLocator(xs_all))
        ax.xaxis.set_minor_locator(NullLocator())
        ax.xaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
        ax.yaxis.set_major_locator(MaxNLocator(nbins=5))
        ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
        ax.set_xlabel(xlabel or x)
        _end_labels(ax, ends, top, spec.unit, show_name=len(svals) > 1)

    handles = [_line_handle(cmap[s], marker=True) for s in svals]
    labels = list(svals)
    if has_theory:
        handles.append(_line_handle(style.MUTED, dashed=True))
        labels.append("理論上限（同色虛線）")
    if len(handles) > 1:
        style.add_legend(fig, handles, labels)
    return _save(fig, out)


def _eval_theory(f: Callable[[float], float], v: float) -> float:
    try:
        out = float(f(float(v)))
        return out if math.isfinite(out) else math.nan
    except (ArithmeticError, ValueError, TypeError):
        return math.nan


def _end_labels(ax: Axes, ends: list[tuple[str, float, float]], top: float, unit: str, *, show_name: bool) -> None:
    """線尾標數值（選擇性直接標註）。終點太近會互相壓到時整組不標，交給圖例與 y 刻度。"""
    if not ends or len(ends) > 4:
        return
    for i, (_, xa, ya) in enumerate(ends):
        for _, xb, yb in ends[i + 1 :]:
            if xa == xb and abs(ya - yb) / top < 0.07:
                return
    for s, xe, ye in ends:
        txt = style.fmt_num(ye, "%" if unit == "%" else "")
        ax.annotate(
            f"{s}  {txt}" if show_name else txt,
            (xe, ye),
            xytext=(9, 0),
            textcoords="offset points",
            va="center",
            ha="left",
            fontsize=style.SMALL_PT + 0.5,
            color=style.INK,
            zorder=5,
        )


# ============================================================ 4) 資源時間線


def _role_frame(r: RunResult, role: str):
    res = r.resources
    if res is None or res.empty:
        return None
    rows = res[res["role"] == role]
    if rows.empty:
        return None
    agg = rows.groupby("t_s", as_index=False).agg(
        cpu_pct=("cpu_pct", lambda s: s.sum(min_count=1)),
        mem_mib=("mem_mib", lambda s: s.sum(min_count=1)),
        mem_limit_mib=("mem_limit_mib", "max"),
    )
    return agg.sort_values("t_s")


def _cores(cpuset: str) -> int | None:
    """"2,3" → 2、"4-7" → 4。"""
    if not cpuset:
        return None
    n = 0
    for part in cpuset.split(","):
        a, _, b = part.strip().partition("-")
        try:
            n += (int(b) - int(a) + 1) if b else 1
        except ValueError:
            return None
    return n or None


def resources(
    results: Sequence[RunResult],
    *,
    title: str,
    subtitle: str,
    out: Path,
    roles: Sequence[str] = ("app", "db", "locust"),
    mem_limit_mib: float | None = None,
) -> Path:
    """資源時間線（鐵則 1 的視覺化）：上排 CPU%、下排 MEM；每個 role 一欄（small multiples），每輪一種顏色。

    同一排共用 y 軸，攻擊機與靶機誰先吃滿一眼可比。沒有 resources.csv 的輪次略過。
    記憶體上限線：取自採樣的 mem_limit_mib，只在用量 ≥ 上限 40% 時畫（遠低於上限時畫出來只會把曲線壓扁）；
    mem_limit_mib 有給時，靶機 app 的 MEM 子圖一律畫這條線（例如 256）。
    """
    results = list(results)
    colors = dict(zip([r.run.id for r in results], run_colors(results)))
    with_data = [r for r in results if r.resources is not None and not r.resources.empty]
    for r in results:
        if r not in with_data:
            _warn(f"{r.run.id} 沒有 resources.csv，資源圖略過這輪")
    present = [role for role in roles if any(_role_frame(r, role) is not None for r in with_data)]
    if not present:
        return _empty_figure(title, subtitle, out, "這幾輪都沒有資源採樣資料（resources.csv）")

    multi = len(with_data) > 1
    fig, _ = style.new_figure(title=title, subtitle=subtitle, body_h=2 * 2.6 + 0.4, has_legend=multi)
    axes = fig.subplots(2, len(present), sharex=True, squeeze=False)

    t_max = 1.0
    cpu_max, mem_max = 0.0, 0.0
    mem_lines: dict[int, float] = {}  # 欄 index → 要畫的上限線
    for ci, role in enumerate(present):
        ax_cpu, ax_mem = axes[0][ci], axes[1][ci]
        for ax in (ax_cpu, ax_mem):
            style.style_axes(ax)
        limit, peak, cpuset = 0.0, 0.0, ""
        for r in with_data:
            cpuset = cpuset or r.meta.cpusets.get(role, "")
            df = _role_frame(r, role)
            if df is None:
                continue
            t = df["t_s"].to_numpy(dtype=float)
            t_max = max(t_max, float(t.max()))
            ax_cpu.plot(t, df["cpu_pct"], color=colors[r.run.id], lw=1.6)
            ax_mem.plot(t, df["mem_mib"], color=colors[r.run.id], lw=1.6)
            if df["cpu_pct"].notna().any():
                cpu_max = max(cpu_max, float(df["cpu_pct"].max()))
            if df["mem_mib"].notna().any():
                peak = max(peak, float(df["mem_mib"].max()))
            if df["mem_limit_mib"].notna().any():
                limit = max(limit, float(df["mem_limit_mib"].max()))
        mem_max = max(mem_max, peak)
        if role == "app" and mem_limit_mib:
            limit = float(mem_limit_mib)
            mem_lines[ci] = limit
        elif limit and peak >= 0.4 * limit:
            mem_lines[ci] = limit
        cores = _cores(cpuset)
        head = _ROLE_NAMES.get(role, role)
        ax_cpu.set_title(f"{head}{f' · {cores} 核（cpuset {cpuset}）' if cores else ''}")
        ax_mem.set_title(f"{head}{f' · 上限 {style.fmt_num(limit)} MiB' if limit else ''}")

    # 同一排共用 y 範圍：先算完整排的上界，再一次套用
    cpu_top = cpu_max * 1.15 if cpu_max > 0 else 1.0
    mem_top = max([mem_max * 1.15 if mem_max > 0 else 1.0] + [v * 1.08 for v in mem_lines.values()])
    for ci, (ax_cpu, ax_mem) in enumerate(zip(axes[0], axes[1])):
        ax_cpu.set_ylim(0, cpu_top)
        ax_mem.set_ylim(0, mem_top)
        if ci in mem_lines:
            lim = mem_lines[ci]
            ax_mem.axhline(lim, color=style.MUTED, lw=1, ls=(0, (4, 3)), zorder=2)
            ax_mem.annotate(
                "記憶體上限",
                (0, lim),
                xycoords=("axes fraction", "data"),
                xytext=(4, -3),
                textcoords="offset points",
                va="top",
                fontsize=style.SMALL_PT,
                color=style.INK_2,
            )
        for ax in (ax_cpu, ax_mem):
            ax.yaxis.set_major_locator(MaxNLocator(nbins=4, steps=[1, 2, 2.5, 5, 10]))
            ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
    axes[0][0].set_ylabel("CPU（%，100% = 1 核）")
    axes[1][0].set_ylabel("記憶體（MiB）")
    for ax in axes[1]:
        ax.set_xlim(0, t_max)
        ax.xaxis.set_major_locator(MaxNLocator(nbins=6, integer=True))
        ax.set_xlabel("經過時間（秒）")

    if multi:
        style.add_legend(fig, [_line_handle(colors[r.run.id]) for r in with_data], [r.run.label for r in with_data])
    return _save(fig, out)
