"""給 videos/chNN/data.py 用的小工具：讀一個 lab 的所有輪次（labkit 的 loader），依 run id 取用。"""

import importlib
import math
from pathlib import Path

from labkit.results import RunResult, load_experiment, mean_cpu, peak_mem

from videokit.paths import REPO_ROOT

__all__ = ["runs", "mean_cpu", "peak_mem", "median_cpu", "cpuset_cores", "endpoint_row", "steady_cpu", "r1", "r2"]


def runs(lab: str) -> dict[str, RunResult]:
    """labs/<lab>/results/ 底下、experiment.py 列出的每一輪；缺資料直接失敗（影片不能少數字）。"""
    exp = importlib.import_module(f"labs.{lab}.experiment").EXPERIMENT
    loaded = load_experiment(Path(REPO_ROOT / "labs" / lab / "results"), exp.runs)
    by_id = {r.run.id: r for r in loaded}
    missing = [r.id for r in exp.runs if r.id not in by_id]
    if missing:
        raise SystemExit(f"{lab} 缺少這些輪次的數據：{', '.join(missing)}")
    return by_id


def median_cpu(r: RunResult, role: str) -> float:
    res = r.resources
    if res is None:
        return math.nan
    s = res[res["role"] == role].groupby("t_s")["cpu_pct"].sum()
    return float(s.median()) if len(s) else math.nan


def r1(v: float) -> float:
    return round(float(v), 1)


def r2(v: float) -> float:
    return round(float(v), 2)


def cpuset_cores(cpuset: str) -> int:
    """compose 的 cpuset 字串（"4-7"、"2,3"）有幾顆核心。"""
    n = 0
    for part in cpuset.split(","):
        a, _, b = part.partition("-")
        n += int(b or a) - int(a) + 1
    return n


def endpoint_row(r: RunResult, name: str):
    """locust_stats.csv 裡某個端點那一列（labkit.results.endpoint）。"""
    from labkit.results import endpoint

    return endpoint(r, name)


STEADY_SKIP_HEAD_S = 5  # 與 labs/*/README.md 的「穩態」同一個定義：去掉前 5 秒與最後 2 秒
STEADY_SKIP_TAIL_S = 2


def steady_cpu(r: RunResult, role: str = "app") -> float:
    """穩態 CPU%（100% = 1 核）：去掉開頭 5 秒與最後一個取樣之前 2 秒的取樣平均。"""
    res = r.resources
    if res is None:
        return math.nan
    s = res[res["role"] == role].groupby("t_s")["cpu_pct"].sum()
    s = s[(s.index >= STEADY_SKIP_HEAD_S) & (s.index <= s.index.max() - STEADY_SKIP_TAIL_S)]
    return float(s.mean()) if len(s) else math.nan
