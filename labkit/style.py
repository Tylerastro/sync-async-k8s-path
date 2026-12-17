"""全課程共用的圖表外觀：色票、字型、版面骨架（標題 / 副標 / 圖例列）、數字格式。

色票取自 dataviz 方法的預設 categorical palette，並用它的 validator 驗過：
    sync / async          → 固定兩色（all-pairs CVD ΔE 24.7，色盲也分得開）
    其他 series / 每輪配色 → FALLBACK 依序取用（前三色 all-pairs：normal ΔE 22.9、CVD ΔE 9.1；
                            原順序前三色有兩個綠，normal ΔE 只有 15.6，A3 的三組對照分不清）
FALLBACK 刻意不從藍、橘開始：讀者一路看下來會記住「藍 = async、橘 = sync」，
不相干的圖不該借用這兩個顏色。
"""

import logging
import math
import unicodedata
from dataclasses import dataclass

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.axes import Axes  # noqa: E402
from matplotlib.figure import Figure  # noqa: E402

# ---- 色票 ----
SURFACE = "#fcfcfb"  # 圖面
INK = "#0b0b0b"  # 主要文字
INK_2 = "#52514e"  # 次要文字（副標）
MUTED = "#898781"  # 軸、刻度
GRID = "#e1e0d9"  # 格線（hairline、實線）
BASELINE = "#c3c2b7"  # x 軸基線

SYNC = "#eb6834"  # 橘
ASYNC = "#2a78d6"  # 藍
FALLBACK = ["#1baf7a", "#4a3aa7", "#eda100", "#e87ba4", "#008300", "#e34948", ASYNC, SYNC]  # 兩個綠不相鄰：3 組對照（A3）不會撞色

# CJK 字型：依序找，matplotlib ≥ 3.6 會逐字 fallback。PingFang TC 是 macOS 的繁中系統字。
FONT_STACK = [
    "PingFang TC",
    "Hiragino Sans GB",
    "Heiti TC",
    "Arial Unicode MS",
    "Noto Sans CJK TC",
    "Noto Sans TC",
    "Microsoft JhengHei",
    "DejaVu Sans",
]

# ---- 尺寸（英吋 @ DPI → 1600px 寬）----
DPI = 125
FIG_W = 12.8
PAD_X = 0.32  # 左右留白
TITLE_PT = 17
SUBTITLE_PT = 11.5
BASE_PT = 11
SMALL_PT = 9.5

_configured = False


def setup() -> None:
    global _configured
    if _configured:
        return
    logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)
    plt.rcParams.update(
        {
            "font.family": FONT_STACK,
            "font.size": BASE_PT,
            "axes.unicode_minus": False,  # 部分 CJK 字型沒有 U+2212
            "figure.facecolor": SURFACE,
            "axes.facecolor": SURFACE,
            "savefig.facecolor": SURFACE,
            "figure.dpi": DPI,
            "savefig.dpi": DPI,
            "axes.edgecolor": BASELINE,
            "axes.linewidth": 0.8,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.spines.left": False,
            "axes.grid": True,
            "axes.grid.axis": "y",
            "axes.axisbelow": True,
            "grid.color": GRID,
            "grid.linewidth": 0.8,
            "grid.linestyle": "-",
            "axes.labelcolor": INK_2,
            "axes.labelsize": BASE_PT,
            "axes.titlesize": BASE_PT + 1,
            "axes.titleweight": 600,
            "axes.titlecolor": INK,
            "axes.titlelocation": "left",
            "axes.titlepad": 10,
            "xtick.color": MUTED,
            "ytick.color": MUTED,
            "xtick.labelcolor": INK_2,
            "ytick.labelcolor": INK_2,
            "xtick.labelsize": SMALL_PT + 0.5,
            "ytick.labelsize": SMALL_PT + 0.5,
            "ytick.left": False,
            "xtick.major.size": 3,
            "lines.linewidth": 2.0,
            "lines.solid_capstyle": "round",
            "lines.solid_joinstyle": "round",
            "legend.frameon": False,
            "legend.fontsize": BASE_PT,
        }
    )
    _configured = True


# ---- 文字寬度估算（用於副標換行、x 標籤換行）----
def text_width(text: str) -> float:
    """以「半形字 = 1」估算顯示寬度：CJK 全形字算 2。"""
    return sum(2.0 if unicodedata.east_asian_width(ch) in ("W", "F") else 1.0 for ch in text)


def wrap(text: str, max_units: float) -> list[str]:
    """依顯示寬度換行；優先斷在空白、「；」「，」「·」之後。"""
    lines: list[str] = []
    for para in text.split("\n"):
        cur = ""
        for token in _tokens(para):
            if cur and text_width(cur + token) > max_units:
                lines.append(cur.rstrip())
                cur = token.lstrip()
            else:
                cur += token
        lines.append(cur.rstrip())
    return lines


_CLOSERS = " ·；，、。：）)」』]"
_OPENERS = "（「『"  # 半形 ( 不算：fib(30) 這種不該在括號前斷行


def _tokens(text: str) -> list[str]:
    # 西文單字不拆開；CJK 每字都可斷；收尾標點黏在前一個 token 後面、開頭括號黏在下一個 token 前面
    out: list[str] = []
    buf = ""
    for ch in text:
        wide = unicodedata.east_asian_width(ch) in ("W", "F")
        if ch in _CLOSERS:
            buf += ch
            out.append(buf)
            buf = ""
        elif ch in _OPENERS:
            if buf and buf[-1] not in _OPENERS:
                out.append(buf)
                buf = ""
            buf += ch
        elif wide:
            if buf and buf[-1] not in _OPENERS:
                out.append(buf)
                buf = ""
            out.append(buf + ch)
            buf = ""
        else:
            buf += ch
    if buf:
        out.append(buf)
    return out


# ---- 數字格式 ----
def fmt_num(v: float, unit: str = "") -> str:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "—"
    a = abs(v)
    if unit == "%":
        s = "0" if a == 0 else (f"{v:.1f}" if a < 10 else f"{v:.0f}")
        return f"{s}%"
    if a >= 100:
        s = f"{v:,.0f}"
    elif a >= 10:
        s = f"{v:.1f}" if v != round(v) else f"{v:.0f}"
    elif a == 0:
        s = "0"
    else:
        s = f"{v:.2f}".rstrip("0").rstrip(".")
    return s


def fmt_tick(v: float, _pos=None) -> str:
    if v == 0:
        return "0"
    a = abs(v)
    if a >= 1000:
        return f"{v:,.0f}"
    if a >= 1:
        return f"{v:g}"
    return f"{v:g}"


# ---- 版面骨架 ----
@dataclass
class Header:
    title_lines: list[str]
    subtitle_lines: list[str]
    has_legend: bool

    @property
    def height_in(self) -> float:
        h = 0.30 + len(self.title_lines) * TITLE_PT / 72 * 1.35  # 上留白 + 標題
        h += len(self.subtitle_lines) * SUBTITLE_PT / 72 * 1.55
        if self.has_legend:
            h += 0.42
        return h + 0.12


def new_figure(
    *,
    title: str,
    subtitle: str,
    body_h: float,
    has_legend: bool,
) -> tuple[Figure, Header]:
    """建一張 1600px 寬的圖：上方保留標題帶，constrained layout 只排下方的 body。"""
    setup()
    # 標題、副標都可能是 lab 動態組出來的長句 → 依寬度換行，絕不裁切。
    # 1 個寬度單位 ≈ 半形字寬（一般字重約 0.55 em、粗體約 0.6 em）；CJK 全形字算 2 個單位
    width_pt = (FIG_W - 2 * PAD_X) * 72 * 0.97
    header = Header(
        title_lines=wrap(title, width_pt / (TITLE_PT * 0.6)) if title else [""],
        subtitle_lines=wrap(subtitle, width_pt / (SUBTITLE_PT * 0.55)) if subtitle else [],
        has_legend=has_legend,
    )
    fig_h = header.height_in + body_h
    fig = plt.figure(figsize=(FIG_W, fig_h), layout="constrained")
    top = 1 - header.height_in / fig_h
    fig.get_layout_engine().set(rect=(0.0, 0.0, 1.0, top), w_pad=0.12, h_pad=0.10, wspace=0.06, hspace=0.06)

    x = PAD_X / FIG_W
    y = 1 - 0.30 / fig_h
    for line in header.title_lines:
        fig.text(x, y, line, ha="left", va="top", fontsize=TITLE_PT, fontweight=600, color=INK)
        y -= TITLE_PT / 72 * 1.35 / fig_h
    for line in header.subtitle_lines:
        y -= 0.04 / fig_h
        fig.text(x, y, line, ha="left", va="top", fontsize=SUBTITLE_PT, color=INK_2)
        y -= (SUBTITLE_PT / 72 * 1.55 - 0.04) / fig_h
    fig._labkit_legend_y = y - 0.10 / fig_h  # type: ignore[attr-defined]
    return fig, header


def add_legend(fig: Figure, handles: list, labels: list[str]) -> None:
    if not handles:
        return
    x = PAD_X / FIG_W - 0.004
    fig.legend(
        handles,
        labels,
        loc="upper left",
        bbox_to_anchor=(x, fig._labkit_legend_y),  # type: ignore[attr-defined]
        ncol=min(len(handles), 6),
        frameon=False,
        handlelength=1.8,
        handletextpad=0.5,
        columnspacing=1.6,
        borderaxespad=0.0,
        borderpad=0.0,
        fontsize=BASE_PT,
        labelcolor=INK,
    )


def style_axes(ax: Axes, *, ylabel: str | None = None) -> None:
    ax.tick_params(axis="x", colors=MUTED, labelcolor=INK_2)
    ax.tick_params(axis="y", length=0, pad=4)
    ax.spines["bottom"].set_color(BASELINE)
    if ylabel:
        ax.set_ylabel(ylabel)


def no_data(ax: Axes, message: str) -> None:
    ax.set_xticks([])
    ax.set_yticks([])
    ax.grid(False)
    ax.spines["bottom"].set_visible(False)
    ax.text(0.5, 0.5, message, ha="center", va="center", transform=ax.transAxes, color=MUTED, fontsize=BASE_PT)
