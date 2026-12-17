"""C3 的圖。

    step_timeline.png    三輪疊在同一條時間軸：users、成功 RPS、p95、失敗率、Ready Pod / 目標 replicas、靶機 CPU
    pod_startup.png      HPA 那一輪每個新 Pod 的時間拆解：流量階梯 → HPA 決定 → 建立 → 排程 → 容器啟動 → Ready → 開始吃 CPU
    per_pod_cpu.png      HPA 那一輪每個 Pod 各自的 CPU：新 Pod 分到多少流量
    scaleup_conns.png    conn_probe.py 的重現：中途加第 2 個 Pod，每個 Pod 上的 TCP 連線數（compose / 叢集內兩種攻擊位置）

執行時也會印出每一階的摘要表（README 的數字從這裡來）。
"""

import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
from matplotlib.ticker import FuncFormatter, MaxNLocator

from labkit import style
from labkit.k8s_plots import (
    Panel,
    fail_ratio_panel,
    ok_rps_panel,
    p95_panel,
    ready_panel,
    role_cpu_panel,
    timeline,
    users_panel,
)
from labkit.k8s_results import K8sRun, load_k8s, per_second
from labkit.plots import _save
from labkit.results import load_experiment
from labs.c3_hpa.experiment import EXPERIMENT, STEP_SECONDS, STEPS

ACTIVE_CPU_PCT = 10.0  # 新 Pod 的 CPU 超過這個值，算「開始接到流量」


@dataclass(frozen=True)
class StepRow:
    run: str
    users: int
    ok_rps: float
    p95_ms: float
    fail_pct: float
    pods_ready: float
    app_cpu_pct: float


def step_rows(k: K8sRun) -> list[StepRow]:
    """每一階的後半段（穩態）平均。"""
    ps = per_second(k.result)
    h = k.result.history
    rows = []
    for i, users in enumerate(STEPS):
        lo, hi = i * STEP_SECONDS + STEP_SECONDS / 2, (i + 1) * STEP_SECONDS
        w = ps[(ps["t_s"] >= lo) & (ps["t_s"] < hi)]
        hw = h[(h["t_s"] >= lo) & (h["t_s"] < hi)]
        d = k.deploy[(k.deploy["t"] >= lo) & (k.deploy["t"] < hi)] if not k.deploy.empty else k.deploy
        cpu = k.role_cpu("app")
        cw = cpu[(cpu["t"] >= lo) & (cpu["t"] < hi)]
        tot = float(w["rps"].sum())
        rows.append(
            StepRow(
                run=k.run.id,
                users=users,
                ok_rps=float(w["ok_rps"].mean()) if not w.empty else math.nan,
                p95_ms=float(hw["p95_ms"].median()) if not hw.empty else math.nan,
                fail_pct=float(w["fail_rps"].sum()) / tot * 100 if tot else math.nan,
                pods_ready=float(d["pods_ready"].mean()) if not d.empty else math.nan,
                app_cpu_pct=float(cw["cpu_pct"].mean()) if not cw.empty else math.nan,
            )
        )
    return rows


def hpa_cpu_panel() -> Panel:
    def fn(k: K8sRun):
        d = k.deploy
        if d.empty or d["hpa_cpu_pct"].isna().all():
            return []
        return [(d["t"].to_numpy(float), d["hpa_cpu_pct"].to_numpy(float), "step")]

    return Panel("HPA 看到的平均 CPU 使用率（目標 60%）", "% of requests", fn, height=0.8)


# ---- 新 Pod 的時間拆解 ----
@dataclass(frozen=True)
class Startup:
    pod: str
    decided: float | None  # HPA 把 replicas 調高的時間（deploy.csv 的 spec_replicas 上升）
    created: float
    scheduled: float | None
    started: float | None
    ready: float | None
    active: float | None  # 這個 Pod 的 CPU 第一次超過 ACTIVE_CPU_PCT


def startups(k: K8sRun) -> list[Startup]:
    lc = k.lifecycle
    if lc.empty:
        return []
    first_created = lc["created_ts"].min()
    d = k.deploy
    ups = d[d["spec_replicas"].diff() > 0][["t", "spec_replicas"]] if not d.empty else pd.DataFrame()
    res = k.resources
    out = []
    for _, row in lc.sort_values("created_ts").iterrows():
        if row["created_ts"] <= first_created + 1:  # 部署時就有的 Pod 不算
            continue
        created = row["created_ts"] - k.t0
        # 這個 Pod 對應的 HPA 決定：建立時間之前、最近的一次 replicas 上升
        prior = ups[ups["t"] <= created + 1] if not ups.empty else ups
        decided = float(prior["t"].iloc[-1]) if not prior.empty else None
        active = None
        if res is not None:
            mine = res[(res["role"] == "app") & res["container"].str.contains(row["pod"], regex=False)]
            ready_t = float(row["ready_ts"]) - k.t0 if not pd.isna(row.get("ready_ts")) else None
            # 只看 Ready 之後：啟動時預熱 pool 也會吃 CPU，那不是在接流量
            hot = mine[(mine["cpu_pct"] > ACTIVE_CPU_PCT) & (mine["t"] >= (ready_t if ready_t is not None else 0))]
            active = float(hot["t"].min()) if not hot.empty else None

        def rel(col: str) -> float | None:
            v = row.get(col)
            return float(v) - k.t0 if v is not None and not pd.isna(v) else None

        out.append(Startup(row["pod"], decided, created, rel("scheduled_ts"), rel("started_ts"), rel("ready_ts"), active))
    return out


SEGMENTS = [
    ("建立 → 排程", "created", "scheduled", style.FALLBACK[3]),
    ("排程 → 容器啟動", "scheduled", "started", style.FALLBACK[2]),
    ("啟動 → Ready（預熱 pool + readiness）", "started", "ready", style.FALLBACK[0]),
    ("Ready → CPU > 10%（接到流量）", "ready", "active", style.FALLBACK[1]),
]


def startup_figure(k: K8sRun, out: Path) -> Path | None:
    all_rows = startups(k)
    rows = [r for r in all_rows if r.ready is not None]
    if not rows:
        return None
    # 壓測結束前還沒 Ready 的 Pod 不畫（沒有完整的一段），只在副標註明
    pending = [r for r in all_rows if r.ready is None]
    pending_note = "".join(
        f" ｜ {r.pod.split('-')[-1]} 在 t={r.created:.0f}s 建立，Locust 結束前沒有 Ready（不畫）" for r in pending
    )
    durs = {name: [] for name, *_ in SEGMENTS}
    for r in rows:
        for name, a, b, _ in SEGMENTS:
            va, vb = getattr(r, a), getattr(r, b)
            if va is not None and vb is not None:
                durs[name].append(vb - va)
    agg = "中位數 " if len(rows) > 1 else ""
    summary = "、".join(f"{n.split('（')[0]} {agg}{np.median(v):.0f}s" for n, v in durs.items() if v)
    fig, _ = style.new_figure(
        title=f"HPA 加出來的 {len(rows)} 個 Pod，從決定到接流量：" + summary,
        subtitle=(
            "時間 = 距 Locust 開始的秒數；建立 / 排程 / 啟動 / Ready 取自 Pod 的 creationTimestamp 與 conditions（秒級；"
            "HPA 改 replicas 與 Pod 建立在同一秒內，量不出差距），"
            f"接流量 = Ready 之後 docker stats 的 CPU 首次 > {ACTIVE_CPU_PCT:.0f}%（約每 2 秒一次）"
            + pending_note
        ),
        body_h=0.55 * len(rows) + 1.0,
        has_legend=True,
    )
    ax = fig.subplots(1, 1)
    style.style_axes(ax)
    for i, r in enumerate(rows):
        for _, a, b, color in SEGMENTS:
            va, vb = getattr(r, a), getattr(r, b)
            if va is None or vb is None:
                continue
            ax.barh(i, max(vb - va, 0.3), left=va, color=color, height=0.55)
        if r.active is not None or r.ready is not None:
            end = r.active if r.active is not None else r.ready
            start = r.decided if r.decided is not None else r.created
            ax.annotate(f"{end - start:.0f}s", (end, i), xytext=(6, 0), textcoords="offset points", va="center",
                        fontsize=style.SMALL_PT, color=style.INK)
    ax.set_yticks(range(len(rows)))
    ax.set_yticklabels([r.pod.split("-")[-1] for r in rows])
    ax.invert_yaxis()
    for i, users in enumerate(STEPS):
        ax.axvline(i * STEP_SECONDS, color=style.MUTED, lw=0.8, ls=(0, (2, 2)))
        ax.annotate(f"{users} users", (i * STEP_SECONDS, 0), xycoords=("data", "axes fraction"), xytext=(3, 3),
                    textcoords="offset points", fontsize=style.SMALL_PT, color=style.INK_2)
    ax.set_xlim(0, len(STEPS) * STEP_SECONDS)
    ax.xaxis.set_major_locator(MaxNLocator(nbins=12, integer=True))
    ax.set_xlabel("經過時間（秒，0 = Locust 開始）")
    ax.grid(axis="x", color=style.GRID)
    style.add_legend(fig, [Patch(color=c) for *_, c in SEGMENTS], [n for n, *_ in SEGMENTS])
    return _save(fig, out)


# 標題用 2,000 users 那一階：3,000 users 那一階，多 Pod 的兩輪攻擊端先撐不住（README「限制」）
KEY_STEP = STEPS.index(2000)    # per_pod_cpu：HPA 擴到 2 個之後的那一階
TITLE_STEP = STEPS.index(3000)  # step_timeline 標題：課程最後一問


def _step_cpu(app: pd.DataFrame, pod: str) -> float:
    lo = (KEY_STEP + 0.5) * STEP_SECONDS
    g = app[(app["pod"] == pod) & (app["t"] >= lo) & (app["t"] < (KEY_STEP + 1) * STEP_SECONDS)]
    return float(g["cpu_pct"].mean()) if not g.empty else float("nan")


def _fmt_ms(ms: float) -> str:
    """1 秒以下用 ms，以上用 s（避免 150 ms 被四捨五入成 0.1s）。"""
    return f"{ms:.0f} ms" if ms < 1000 else f"{ms / 1000:.1f} s"


def per_pod_figure(k: K8sRun, out: Path) -> Path | None:
    res = k.resources
    if res is None:
        return None
    app = res[res["role"] == "app"].copy()
    if app.empty:
        return None
    app["pod"] = app["container"].str.split("_").str[2]
    pods = list(dict.fromkeys(app.sort_values("t")["pod"]))
    colors = [style.FALLBACK[i % len(style.FALLBACK)] for i in range(len(pods))]
    fig, _ = style.new_figure(
        title=f"{k.run.label}：每個 Pod 各自的 CPU，{STEPS[KEY_STEP]:,} users 那一階（後半段）" + "、".join(
            f"{p.split('-')[-1]} {_step_cpu(app, p):.0f}%" for p in pods if not math.isnan(_step_cpu(app, p))
        ),
        subtitle="docker stats 約每 2 秒一次；100% = 1 核 = 這個 Pod 的 limit ｜ 虛線：每一階開始",
        body_h=3.2,
        has_legend=True,
    )
    ax = fig.subplots(1, 1)
    style.style_axes(ax)
    for p, c in zip(pods, colors):
        g = app[app["pod"] == p].sort_values("t")
        ax.plot(g["t"], g["cpu_pct"], color=c, lw=1.5)
    for i, users in enumerate(STEPS):
        ax.axvline(i * STEP_SECONDS, color=style.MUTED, lw=0.8, ls=(0, (2, 2)))
    ax.set_ylim(0, max(110.0, float(app["cpu_pct"].max()) * 1.1))
    ax.set_xlim(0, len(STEPS) * STEP_SECONDS)
    ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
    ax.set_title("CPU（%）")
    ax.set_xlabel("經過時間（秒，0 = Locust 開始）")
    style.add_legend(fig, [Line2D([], [], color=c, lw=2) for c in colors], [p.split("-")[-1] for p in pods])
    return _save(fig, out)


SCALE_AT_S = 75  # 同 conn_probe.py
SCALE_STEP_SECONDS = 30


def scaleup_figure(results_dir: Path, out: Path) -> Path | None:
    f = results_dir / "conn_probe" / "scaleup_conns.csv"
    if not f.exists():
        return None
    c = pd.read_csv(f)
    c = c[c["established"] >= 0]
    targets = [("scaleup_svc", "compose 的 locust → Service"), ("scaleup_incluster", "叢集內的 locust Pod → Service")]

    def first_pod(g: pd.DataFrame) -> str:
        return g.sort_values("t_s")["pod"].iloc[0]

    notes = []
    for t, name in targets:
        g = c[c["target"] == t]
        if g.empty:
            continue
        old = first_pod(g)
        before = g[(g["t_s"] > SCALE_AT_S) & (g["t_s"] < 3 * SCALE_STEP_SECONDS)]
        new_before = int(before[before["pod"] != old]["established"].max()) if not before.empty else 0
        notes.append(f"{'compose' if t.endswith('svc') else '叢集內'} {new_before} 條")
    fig, _ = style.new_figure(
        title="中途加第 2 個 Pod：已經連上的使用者一個都沒換過去（" + "，".join(notes) + "）；新 users 進來後連線也沒有平分，而且大幅擺動",
        subtitle=(
            f"C3 的混合流量、每階 {SCALE_STEP_SECONDS}s（10 → 100 → 1000 → 2000 → 3000 users），"
            f"1 個 Pod 開始，t = {SCALE_AT_S}s 手動 scale 到 2 ｜ 每 5 秒在 Pod 裡數 :8000 上 ESTABLISHED 的連線（/proc/net/tcp）"
        ),
        body_h=5.2,
        has_legend=True,
    )
    axes = fig.subplots(2, 1, sharex=True)
    colors = {"old": style.FALLBACK[0], "new": style.FALLBACK[1]}
    for ax, (t, name) in zip(axes, targets):
        style.style_axes(ax)
        g = c[c["target"] == t]
        if g.empty:
            style.no_data(ax, "沒有數據")
            continue
        old = first_pod(g)
        for pod, gg in g.groupby("pod"):
            gg = gg.sort_values("t_s")
            ax.plot(gg["t_s"], gg["established"], color=colors["old" if pod == old else "new"], lw=1.8, marker="o", ms=3)
        for i in range(1, 5):
            ax.axvline(i * SCALE_STEP_SECONDS, color=style.MUTED, lw=0.8, ls=(0, (2, 2)))
        ax.axvline(SCALE_AT_S, color=style.SYNC, lw=1.0)
        ax.set_title(f"{name}（連線數）")
        ax.yaxis.set_major_formatter(FuncFormatter(style.fmt_tick))
    axes[-1].set_xlabel("經過時間（秒）｜ 虛線：每一階開始 ｜ 橘線：scale 到 2")
    style.add_legend(fig, [Line2D([], [], color=colors[k], lw=2) for k in ("old", "new")], ["原本的 Pod", "中途加的 Pod"])
    return _save(fig, out)


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    runs = [load_k8s(r) for r in results]
    print(f"\n{'run':<11}{'users':>7}{'ok RPS':>9}{'p95 ms':>9}{'fail %':>8}{'Ready':>7}{'app CPU%':>10}")
    for k in runs:
        for s in step_rows(k):
            print(f"{s.run:<11}{s.users:>7}{s.ok_rps:>9.0f}{s.p95_ms:>9.0f}{s.fail_pct:>8.1f}{s.pods_ready:>7.1f}{s.app_cpu_pct:>10.0f}")
    top = {k.run.id: step_rows(k)[TITLE_STEP] for k in runs}
    parts = [
        f"{k.run.label} {top[k.run.id].ok_rps:,.0f} RPS / p95 {_fmt_ms(top[k.run.id].p95_ms)}"
        + (f" / 失敗 {top[k.run.id].fail_pct:.0f}%" if top[k.run.id].fail_pct >= 1 else "")
        for k in runs
    ]
    outs = [
        timeline(
            runs,
            title=f"{STEPS[TITLE_STEP]:,} users 那一階（後半段）：" + "；".join(parts),
            subtitle=(
                f"A8 的混合流量（feed : users : message = 10 : 3 : 1、wait 1–3s、feed pg_sleep 100ms）｜ 階梯 "
                f"{' → '.join(map(str, STEPS))} users、每階 {STEP_SECONDS}s ｜ 每個 Pod 1 worker、1 核、256Mi ｜ "
                "HPA：CPU 目標 60% of requests、1 → 4 ｜ 攻擊端：單一 Locust process、打 ClusterIP、本機 port 1024–65535 + tcp_tw_reuse"
            ),
            out=figures_dir / "step_timeline.png",
            panels=[
                users_panel(),
                ok_rps_panel(),
                p95_panel(),
                fail_ratio_panel(),
                ready_panel(with_desired=True, ymax=4.8),
                role_cpu_panel(),
            ],
        )
    ]
    hpa = next((k for k in runs if k.run.id == "hpa"), None)
    if hpa is not None:
        for fn, name in ((startup_figure, "pod_startup.png"), (per_pod_figure, "per_pod_cpu.png")):
            p = fn(hpa, figures_dir / name)
            if p:
                outs.append(p)
    p = scaleup_figure(results_dir, figures_dir / "scaleup_conns.png")
    if p:
        outs.append(p)
    return outs
