"""C1 的圖。

    replicas_sweep.png   1 → 4 個 Pod：RPS（實際 vs 理想線性）、p95、PG / 攻擊機 / 靶機 CPU
    workers_vs_pods.png  同樣的 process 數：1 Pod × N workers vs N Pods × 1 worker
    overflow.png         pool × Pod 數超過 max_connections：Pod 起不全、連線數撞頂
    stuck.png            被 A3 的 sync-sleep 卡住：1 Pod × 2 workers vs 2 Pods × 1 worker
"""

from pathlib import Path
from statistics import mean

from labkit.k8s_plots import (
    fail_ratio_panel,
    ok_rps_panel,
    p95_panel,
    pg_conns_panel,
    ready_panel,
    rep_sweep,
    restarts_panel,
    timeline,
)
from labkit.k8s_results import load_k8s
from labkit.plots import CustomMetric, bars
from labkit.results import RunResult, load_experiment, mean_cpu, peak_mem
from labs.c1_replicas.experiment import DELAY_MS, DURATION_S, EXPERIMENT, POOL, STUCK_USERS, USERS_PER_POD


def _mean_rps(results: list[RunResult], shape: str, procs: int) -> float:
    vals = [r.summary.rps for r in results if r.run.params["shape"] == shape and r.run.params["procs"] == procs]
    return mean(vals) if vals else float("nan")


CPU_APP = CustomMetric("靶機 CPU（所有 Pod 加總）", "%", lambda r: mean_cpu(r, "app"))
CPU_DB = CustomMetric("PostgreSQL CPU", "%", lambda r: mean_cpu(r, "db"))
CPU_LOCUST = CustomMetric("攻擊機 CPU（4 核 = 400%）", "%", lambda r: mean_cpu(r, "locust"))


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    outs: list[Path] = []
    cond = (
        f"每個 Pod {USERS_PER_POD} users（closed loop）、/async/posts?delay_ms={DELAY_MS}、"
        f"每個 process pool={POOL}、limit 1 核 / Pod、每輪 {DURATION_S}s"
    )

    pods = [r for r in results if r.run.params["shape"] == "pods"]
    if pods:
        base = _mean_rps(pods, "pods", 1)
        top = max(r.run.params["procs"] for r in pods)
        got = _mean_rps(pods, "pods", top)
        outs.append(
            rep_sweep(
                pods,
                x="procs",
                series="mode",
                metrics=["rps", "p95_ms", CPU_APP, CPU_DB, CPU_LOCUST],
                title=f"1 → {top} 個 Pod：{base:.0f} → {got:.0f} RPS（{got / base:.2f}×，理想 {top}×）",
                subtitle=cond + " ｜ 虛線：1 個 Pod 的平均 RPS × Pod 數",
                out=figures_dir / "replicas_sweep.png",
                xlabel="replicas（每個 1 worker）",
                ideal={"async": lambda n: base * n},
                ideal_label="理想線性（1 Pod 的 RPS × Pod 數）",
            )
        )

    pairs = [r for r in results if r.run.params["shape"] in ("pods", "workers") and r.run.params["procs"] in (2, 4)]
    if any(r.run.params["shape"] == "workers" for r in pairs):
        for r in pairs:
            r.run.params["group"] = f"{r.run.params['procs']} 個 process · 第 {r.run.params['rep']} 次"
            r.run.params["layout"] = "N Pods × 1 worker" if r.run.params["shape"] == "pods" else "1 Pod × N workers"
        pairs.sort(key=lambda r: (r.run.params["procs"], r.run.params["rep"], r.run.params["shape"]))
        parts = []
        for n in (2, 4):
            p, w = _mean_rps(pairs, "pods", n), _mean_rps(pairs, "workers", n)
            parts.append(f"{n} 個 process：{n} Pods {p:.0f} vs 1 Pod×{n} workers {w:.0f} RPS")
        outs.append(
            bars(
                pairs,
                title="；".join(parts),
                subtitle=cond.replace("limit 1 核 / Pod", "CPU limit = process 數")
                + " ｜ workers 那一輪的記憶體上限 = 256Mi × workers（512Mi、1Gi）",
                out=figures_dir / "workers_vs_pods.png",
                metrics=["rps", "p95_ms", CPU_APP, CustomMetric("靶機記憶體峰值（加總）", "MiB", lambda r: peak_mem(r, "app"))],
                group="group",
                series="layout",
            )
        )

    over = next((r for r in results if r.run.params["shape"] == "overflow"), None)
    if over is not None:
        k = load_k8s(over)
        d = k.deploy
        ready = int(d["pods_ready"].median()) if not d.empty else 0
        restarts = int(d["restarts"].max()) if not d.empty else 0
        pg = k.pg
        pg_max = int(pg["total"].max()) if not pg.empty and pg["total"].notna().any() else -1
        failed = int((pg["ok"] == 0).sum()) if not pg.empty else 0
        outs.append(
            timeline(
                [k],
                title=(
                    f"4 Pod × pool 30（需要 240 條，PG 只給 200）：Ready 的 Pod 中位數 {ready}/4、重啟 {restarts} 次；"
                    f"PG 連線最高 {pg_max} 條，監控用的 psql 有 {failed} 次連不上"
                ),
                subtitle=cond.replace(f"pool={POOL}", "pool=30").replace(f"每輪 {DURATION_S}s", f"這輪 {over.run.duration_s}s")
                + " ｜ 每個 Pod 2 個 engine × 30 = 60 條 ｜ 只有 Ready 的 Pod 會分到流量",
                out=figures_dir / "overflow.png",
                panels=[ok_rps_panel(), ready_panel(with_desired=True, ymax=5), restarts_panel(), pg_conns_panel()],
            )
        )
    stuck = [r for r in results if r.run.params["shape"].startswith("stuck_")]
    if stuck:
        runs = [load_k8s(r) for r in stuck]
        parts = []
        for k in runs:
            d = k.deploy
            restarts = int(d["restarts"].max()) if not d.empty else 0
            no_ready = float((d["pods_ready"] == 0).mean() * 100) if not d.empty else float("nan")
            hz = k.result.endpoints[k.result.endpoints["name"] == "/healthz (probe)"]
            ok = int(hz["requests"].iloc[0] - hz["failures"].iloc[0]) if not hz.empty else 0
            sent = int(hz["requests"].iloc[0]) if not hz.empty else 0
            parts.append(f"{k.run.label.split('，')[0]}：重啟 {restarts} 次、{no_ready:.0f}% 的時間沒有 Ready Pod、/healthz 成功 {ok}/{sent}")
        outs.append(
            timeline(
                runs,
                title="；".join(parts),
                subtitle=(
                    f"{STUCK_USERS} users 打 /experiments/sync-sleep?seconds=1（async def 裡的 time.sleep）＋ 1 個 /healthz 探針（每 0.5s、逾時 5s）"
                    f" ｜ 兩種都是 2 個 process、每個 1 核 ｜ liveness：/healthz 每 10s、逾時 2s、3 次失敗 ｜ 每輪 {stuck[0].run.duration_s}s"
                ),
                out=figures_dir / "stuck.png",
                panels=[
                    ok_rps_panel(),
                    fail_ratio_panel(),
                    p95_panel(endpoint="/healthz (probe)"),
                    ready_panel(ymax=2.5),
                    restarts_panel(),
                ],
            )
        )
    return outs
