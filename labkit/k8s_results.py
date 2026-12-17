"""讀回 K8s 輪次多出來的檔案（pods.csv、deploy.csv、pg_conns.csv、cgroup_cpu.csv…），全部對齊到 Locust 的時間軸。

對齊方式：每個檔案都有 ts（epoch 秒），減掉 locust_stats_history.csv 第一筆的 Timestamp
→ 和 RunResult.history 的 t_s 同一條軸。resources.csv 只有相對秒數，用 ClusterWatcher 的起點換算
（watcher 和資源採樣器在 Locust 啟動前的同一刻開始）。
"""

import json
import math
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from labkit.results import HISTORY_CSV, RunResult


@dataclass
class Throttling:
    """壓測期間（start → end 兩次 cpu.stat 快照之差），所有 app Pod 加總。"""

    periods: int
    throttled_periods: int
    throttled_s: float
    usage_s: float
    wall_s: float

    @property
    def ratio(self) -> float:
        """被節流的 CFS 週期比例：每 100ms 的週期裡，有多少比例用完配額、被迫停下來等下一個週期。"""
        return self.throttled_periods / self.periods if self.periods else math.nan

    @property
    def cores(self) -> float:
        """平均用了幾顆核心（cgroup 的 usage_usec ÷ 牆上時間）。"""
        return self.usage_s / self.wall_s if self.wall_s else math.nan


@dataclass
class K8sRun:
    result: RunResult
    t0: float  # Locust history t_s = 0 的 epoch 秒
    pods: pd.DataFrame  # t, pod, phase, ready, restarts, reason, deleting, revision, …
    deploy: pd.DataFrame  # t, spec_replicas, ready, pods_total, pods_ready, restarts, hpa_*
    pg: pd.DataFrame  # t, total, active, idle, idle_in_tx, ok
    bouncer: pd.DataFrame  # t, cl_active, cl_waiting, sv_active, sv_idle, maxwait_s（有 PgBouncer 的輪次才有）
    actions: pd.DataFrame  # t, label, command, rc, output
    cgroup: pd.DataFrame  # ts, phase, pod, usage_usec, nr_periods, nr_throttled, throttled_usec, cpu_max
    lifecycle: pd.DataFrame  # pod, revision, created_ts, scheduled_ts, started_ts, ready_ts, …（epoch）
    events: pd.DataFrame  # t_first, t_last, count, type, reason, object, message
    resources: pd.DataFrame | None  # resources.csv 加上 t（對齊後）
    info: dict  # k8s.json

    @property
    def run(self):
        return self.result.run

    def throttling(self) -> Throttling:
        cg = self.cgroup
        if cg.empty:
            return Throttling(0, 0, math.nan, math.nan, math.nan)
        start = cg[cg["phase"] == "start"].set_index("pod")
        end = cg[cg["phase"] == "end"].set_index("pod")
        pods = start.index.intersection(end.index)
        if pods.empty:
            return Throttling(0, 0, math.nan, math.nan, math.nan)
        d = end.loc[pods, ["usage_usec", "nr_periods", "nr_throttled", "throttled_usec"]] - start.loc[
            pods, ["usage_usec", "nr_periods", "nr_throttled", "throttled_usec"]
        ]
        wall = float((end.loc[pods, "ts"] - start.loc[pods, "ts"]).mean())
        return Throttling(
            periods=int(d["nr_periods"].sum()),
            throttled_periods=int(d["nr_throttled"].sum()),
            throttled_s=float(d["throttled_usec"].sum()) / 1e6,
            usage_s=float(d["usage_usec"].sum()) / 1e6,
            wall_s=wall,
        )

    def role_cpu(self, role: str) -> pd.DataFrame:
        """某個 role 每個採樣時間點的 CPU% 加總（多個 Pod 加起來）：columns t, cpu_pct。"""
        res = self.resources
        if res is None:
            return pd.DataFrame(columns=["t", "cpu_pct"])
        rows = res[res["role"] == role]
        return rows.groupby("t", as_index=False)["cpu_pct"].sum().sort_values("t")


def _read(path: Path) -> pd.DataFrame:
    if not path.exists():
        return pd.DataFrame()
    try:
        return pd.read_csv(path, keep_default_na=True)
    except pd.errors.EmptyDataError:
        return pd.DataFrame()


def history_t0(run_dir: Path) -> float:
    raw = pd.read_csv(run_dir / HISTORY_CSV, usecols=["Timestamp"])
    return float(pd.to_numeric(raw["Timestamp"], errors="coerce").min())


def load_k8s(result: RunResult) -> K8sRun:
    d = result.dir
    t0 = history_t0(d)
    pods = _read(d / "pods.csv")
    deploy = _read(d / "deploy.csv")
    pg = _read(d / "pg_conns.csv")
    bouncer = _read(d / "pgbouncer.csv")
    actions = _read(d / "actions.csv")
    for df in (pods, deploy, pg, bouncer, actions):
        if not df.empty:
            df["t"] = df["ts"] - t0
    if "reason" in pods:
        pods["reason"] = pods["reason"].fillna("")
    events = _read(d / "events.csv")
    if not events.empty:
        events["t_first"] = events["first_ts"] - t0
        events["t_last"] = events["last_ts"] - t0
    resources = result.resources
    if resources is not None and not deploy.empty:
        watcher_epoch = float((deploy["ts"] - deploy["t_s"]).median())
        resources = resources.copy()
        resources["t"] = resources["t_s"] + watcher_epoch - t0
    info_path = d / "k8s.json"
    info = json.loads(info_path.read_text(encoding="utf-8")) if info_path.exists() else {}
    return K8sRun(
        result=result,
        t0=t0,
        pods=pods,
        deploy=deploy,
        pg=pg,
        bouncer=bouncer,
        actions=actions,
        cgroup=_read(d / "cgroup_cpu.csv"),
        lifecycle=_read(d / "pod_lifecycle.csv"),
        events=events,
        resources=resources,
        info=info,
    )


def per_second(result: RunResult) -> pd.DataFrame:
    """每一秒實際完成的請求數：t_s, rps, fail_rps, ok_rps。

    Locust history 的 Requests/s 是近 10 秒的移動平均，換版時幾秒鐘的掉線會被抹平；
    這裡改用累計的 Total Request Count / Total Failure Count 逐列相減，得到每一秒真正的數字。

    逐「列」相減，不除以 Timestamp 的差：Locust 每寫完一列就 sleep 1 秒，列與列之間實際約 1.0x 秒；
    Timestamp 是取整數的秒，累積的零頭偶爾會讓標籤跳 2（例如 32 → 34），除以 2 會在圖上造出一個假的「掉一半」。
    """
    raw = pd.read_csv(result.dir / HISTORY_CSV, keep_default_na=False)
    raw = raw[raw["Name"] == "Aggregated"].copy()
    for col in ("Timestamp", "Total Request Count", "Total Failure Count"):
        raw[col] = pd.to_numeric(raw[col], errors="coerce")
    raw = raw.dropna(subset=["Timestamp"]).sort_values("Timestamp", kind="stable")
    t0 = raw["Timestamp"].min()
    rps = raw["Total Request Count"].diff()
    fail = raw["Total Failure Count"].diff()
    out = pd.DataFrame({"t_s": raw["Timestamp"] - t0, "rps": rps, "fail_rps": fail}).iloc[1:]
    out["ok_rps"] = (out["rps"] - out["fail_rps"]).clip(lower=0)
    return out.reset_index(drop=True)


def ok_rps(result: RunResult) -> pd.DataFrame:
    """成功請求的每秒吞吐（逐秒，不是 10 秒移動平均）：t_s, ok_rps。"""
    ps = per_second(result)
    return ps[["t_s", "ok_rps"]]
