"""B4 的圖：換版期間的時間軸。

    rollout_timeline.png   RollingUpdate（有 / 沒有 preStop）vs Recreate：成功與失敗的 RPS、Ready Pod 數
    deadlock_timeline.png  pool 50 時的 RollingUpdate：新 Pod 一直重啟、rollout 停在半路
"""

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from labkit.k8s_plots import (
    fail_rps_panel,
    ok_rps_panel,
    p95_panel,
    revision_panel,
    restarts_panel,
    timeline,
)
from labkit.k8s_results import K8sRun, load_k8s, ok_rps, per_second
from labkit.results import load_experiment
from labs.b4_rollout.experiment import DELAY_MS, DURATION_S, EXPERIMENT, REPLICAS, ROLLOUT_AT_S, USERS, WAIT_S

LOW = 0.5  # 成功 RPS 掉到換版前的一半以下，算「服務降級的一秒」


@dataclass(frozen=True)
class RolloutStats:
    failures_after: int  # 換版之後的失敗請求數
    degraded_s: int  # 成功 RPS < 換版前中位數 × LOW 的秒數
    baseline_rps: float
    rollout_s: float | None  # 從換版到所有 Pod 都是新版本、且 Ready 數回到 replicas

    @classmethod
    def of(cls, k: K8sRun) -> "RolloutStats":
        o = ok_rps(k.result)
        t_act = float(k.actions["t"].iloc[0]) if not k.actions.empty else float(ROLLOUT_AT_S)
        before = o[(o["t_s"] > 5) & (o["t_s"] < t_act)]["ok_rps"]
        base = float(before.median()) if not before.empty else float("nan")
        after = o[o["t_s"] >= t_act]
        degraded = int((after["ok_rps"] < base * LOW).sum())
        ps = per_second(k.result)
        fails_after = int(round(float(np.nansum(ps[ps["t_s"] >= t_act]["fail_rps"]))))
        rollout_s = None
        if not k.pods.empty:
            p = k.pods
            new_rev = p[p["t"] > t_act + 1]["revision"].iloc[-1] if (p["t"] > t_act + 1).any() else None
            if new_rev:
                for t, g in p[p["t"] > t_act].groupby("t"):
                    live = g[g["deleting"] == 0]
                    if (live["revision"] == new_rev).all() and live["ready"].sum() == REPLICAS and len(live) == REPLICAS:
                        if (g["deleting"] == 0).all():
                            rollout_s = float(t) - t_act
                            break
        return cls(failures_after=fails_after, degraded_s=degraded, baseline_rps=base, rollout_s=rollout_s)


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    runs = {r.run.id: load_k8s(r) for r in results}
    cond = (
        f"{USERS} users、/async/posts?delay_ms={DELAY_MS}、每次請求後等 {WAIT_S}s ｜ replicas {REPLICAS}、"
        f"limit 1 核、readiness /readyz 每 5s ｜ 第 {ROLLOUT_AT_S} 秒 kubectl set env（新的 Pod template）｜ 每輪 {DURATION_S}s"
    )
    outs: list[Path] = []
    main_ids = [i for i in ("rolling", "rolling_no_prestop", "recreate") if i in runs]
    if main_ids:
        parts = []
        for i in main_ids:
            s = RolloutStats.of(runs[i])
            done = f"、換完 {s.rollout_s:.0f}s" if s.rollout_s is not None else ""
            parts.append(f"{runs[i].run.label}：失敗 {s.failures_after} 次、降級 {s.degraded_s}s{done}")
        outs.append(
            timeline(
                [runs[i] for i in main_ids],
                title="；".join(parts),
                subtitle=cond + f" ｜ pool 30（(2+1) × 2 engine × 30 = 180 ≤ 200）｜ 降級 = 成功 RPS < 換版前中位數的 {LOW:.0%}",
                out=figures_dir / "rollout_timeline.png",
                panels=[ok_rps_panel(), fail_rps_panel(), revision_panel(ymax=REPLICAS + 1.5)],
            )
        )
    if "deadlock" in runs:
        k = runs["deadlock"]
        d = k.deploy
        stuck = d[d["progressing"] == "ProgressDeadlineExceeded"]
        when = f"第 {float(stuck['t'].iloc[0]):.0f} 秒 Deployment 標成 ProgressDeadlineExceeded" if not stuck.empty else "沒有出現 ProgressDeadlineExceeded"
        restarts = int(d["restarts"].max()) if not d.empty else 0
        outs.append(
            timeline(
                [k],
                title=f"pool 50 的 RollingUpdate：新 Pod 重啟 {restarts} 次、始終沒有 Ready；{when}；舊的兩個 Pod 繼續服務",
                subtitle=cond + " ｜ pool 50：2 Pod × 2 engine × 50 = 200 = max_connections，換版多出的第 3 個 Pod 拿不到連線",
                out=figures_dir / "deadlock_timeline.png",
                panels=[ok_rps_panel(), p95_panel(), revision_panel(ymax=REPLICAS + 1.5), restarts_panel()],
            )
        )
    return outs
