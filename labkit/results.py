"""讀回一輪壓測的產出（Locust CSV + 資源採樣 + run.json），統一成畫圖好用的形狀。

results/<run_id>/ 的檔案（runner 產生）：
    locust_stats.csv            Locust 終局統計（每個端點一列 + Aggregated）
    locust_stats_history.csv    每秒一列的時間序列（預設只有 Aggregated；--csv-full-history 才有各端點）
    locust_failures.csv / locust_exceptions.csv
    report.html                 Locust 內建 HTML 報表（互動圖）
    resources.csv               資源採樣：t_s, container, role, cpu_pct, mem_mib, mem_limit_mib
    run.json                    RunMeta
    locust.log                  Locust console 輸出
"""

import math
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import pandas as pd
from pydantic import BaseModel, Field

from labkit.spec import AppConfig, Run

STATS_CSV = "locust_stats.csv"
HISTORY_CSV = "locust_stats_history.csv"
RESOURCES_CSV = "resources.csv"
RUN_JSON = "run.json"

AGGREGATED = "Aggregated"


class RunMeta(BaseModel):
    lab: str
    question: str
    run: Run
    started_at: datetime
    ended_at: datetime
    git_sha: str
    docker_cpus: int
    foreign_containers: list[str]  # 開跑時 VM 上不屬於本專案的容器（數據衛生）
    command: list[str]
    smoke: bool
    # 以下為 runner 追加的欄位（有預設值，舊的 run.json 也讀得回來）
    project: str = ""  # compose project 名稱
    cpusets: dict[str, str] = Field(default_factory=dict)  # service → cpuset，例如 {"app": "2,3"}
    locust_exit_code: int | None = None  # Locust 有任何失敗請求就回 1 —— 不代表這輪壞掉
    warnings: list[str] = Field(default_factory=list)  # 這輪的數據可信度疑慮（app 被重建、逾時…）


@dataclass
class Summary:
    requests: int
    failures: int
    rps: float
    p50_ms: float
    p95_ms: float
    p99_ms: float
    fail_ratio: float


@dataclass
class RunResult:
    run: Run
    dir: Path
    meta: RunMeta
    summary: Summary  # 來自 locust_stats.csv 的 Aggregated 列（整輪，含 ramp-up；30s 的輪次約有 2s 在爬升）
    endpoints: pd.DataFrame  # locust_stats.csv 每個端點一列：name, method, requests, failures, rps, p50_ms, p95_ms, p99_ms（另有 fail_rps, avg_ms, min_ms, max_ms, fail_ratio）
    # Aggregated 時間序列：t_s, users, rps, fail_rps, p50_ms, p95_ms, p99_ms（t_s = 距第一個 Timestamp 的秒數）
    # 百分位數：有 --csv-full-history（runner 在非 --processes 時自動加）是最近約 10 秒的滾動值；
    #           --processes 的輪次沒有這個 flag，Locust 寫的是從開跑累積的百分位數
    history: pd.DataFrame
    history_by_name: pd.DataFrame | None  # 有 --csv-full-history 才有：t_s, name, users, rps, fail_rps, p50_ms, p95_ms, p99_ms
    resources: pd.DataFrame | None  # t_s, container, role(app/db/locust/other), cpu_pct, mem_mib, mem_limit_mib

    @property
    def app(self) -> AppConfig:
        return self.run.app


class MissingRunData(FileNotFoundError):
    """這一輪的資料夾或 locust_stats.csv 不存在（沒跑、或 Locust 沒產出）。"""


# Locust CSV 欄名 → 我們的欄名。百分位數欄在 Locust 是 "50%" / "95%" / "99%"。
_STATS_COLUMNS = {
    "Type": "method",
    "Name": "name",
    "Request Count": "requests",
    "Failure Count": "failures",
    "Average Response Time": "avg_ms",
    "Min Response Time": "min_ms",
    "Max Response Time": "max_ms",
    "Requests/s": "rps",
    "Failures/s": "fail_rps",
    "50%": "p50_ms",
    "95%": "p95_ms",
    "99%": "p99_ms",
}
_HISTORY_COLUMNS = {
    "Timestamp": "timestamp",
    "User Count": "users",
    "Name": "name",
    "Requests/s": "rps",
    "Failures/s": "fail_rps",
    "50%": "p50_ms",
    "95%": "p95_ms",
    "99%": "p99_ms",
    "Total Request Count": "total_requests",
    "Total Failure Count": "total_failures",
}
_NUMERIC = ["requests", "failures", "avg_ms", "min_ms", "max_ms", "rps", "fail_rps", "p50_ms", "p95_ms", "p99_ms"]


def _warn(msg: str) -> None:
    print(f"[labkit] 警告：{msg}", file=sys.stderr)


def _read_stats(path: Path) -> pd.DataFrame:
    # keep_default_na=False：Aggregated 列的 Type 是空字串，不要變成 NaN；"N/A" 交給 to_numeric 處理
    renamed = pd.read_csv(path, keep_default_na=False).rename(columns=_STATS_COLUMNS)
    df = renamed[[c for c in _STATS_COLUMNS.values() if c in renamed]].copy()
    for col in _NUMERIC:
        if col in df:
            df[col] = pd.to_numeric(df[col], errors="coerce")
    df["requests"] = df["requests"].fillna(0).astype(int)
    df["failures"] = df["failures"].fillna(0).astype(int)
    df["fail_ratio"] = [f / r if r else 0.0 for f, r in zip(df["failures"], df["requests"])]
    return df


def _read_history(path: Path) -> tuple[pd.DataFrame, pd.DataFrame | None]:
    empty = pd.DataFrame(columns=["t_s", "users", "rps", "fail_rps", "p50_ms", "p95_ms", "p99_ms"])
    if not path.exists():
        return empty, None
    raw = pd.read_csv(path, keep_default_na=False)
    if raw.empty:
        return empty, None
    df = raw.rename(columns=_HISTORY_COLUMNS)
    for col in ["timestamp", "users", "rps", "fail_rps", "p50_ms", "p95_ms", "p99_ms", "total_requests", "total_failures"]:
        if col in df:
            df[col] = pd.to_numeric(df[col], errors="coerce")  # "N/A"（還沒有資料）→ NaN
    df = df.dropna(subset=["timestamp"])
    df["t_s"] = df["timestamp"] - df["timestamp"].min()

    agg = df[df["name"] == AGGREGATED]
    history = agg[["t_s", "users", "rps", "fail_rps", "p50_ms", "p95_ms", "p99_ms"]].reset_index(drop=True)

    named = df[df["name"] != AGGREGATED]
    by_name = None
    if not named.empty:
        by_name = named[["t_s", "name", "users", "rps", "fail_rps", "p50_ms", "p95_ms", "p99_ms"]].reset_index(drop=True)
    return history, by_name


def _read_resources(path: Path) -> pd.DataFrame | None:
    if not path.exists():
        return None
    try:
        df = pd.read_csv(path)
    except pd.errors.EmptyDataError:
        return None
    if df.empty:
        return None
    for col in ["t_s", "cpu_pct", "mem_mib", "mem_limit_mib"]:
        if col in df:
            df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def _fallback_meta(run_dir: Path, run: Run) -> RunMeta:
    """run.json 不見時（手動搬進來的舊數據）湊一份最小 meta，讓圖照畫。"""
    mtime = datetime.fromtimestamp((run_dir / STATS_CSV).stat().st_mtime).astimezone()
    return RunMeta(
        lab=run_dir.parent.parent.name,
        question="",
        run=run,
        started_at=mtime,
        ended_at=mtime,
        git_sha="unknown",
        docker_cpus=0,
        foreign_containers=[],
        command=[],
        smoke=False,
        warnings=["run.json 不存在：meta 為推測值"],
    )


def load_run(results_dir: Path, run: Run) -> RunResult:
    run_dir = Path(results_dir) / run.id
    stats_path = run_dir / STATS_CSV
    if not stats_path.exists():
        raise MissingRunData(f"{stats_path} 不存在")

    stats = _read_stats(stats_path)
    is_agg = stats["name"] == AGGREGATED
    if not is_agg.any():
        raise ValueError(f"{stats_path} 沒有 Aggregated 列")
    agg = stats[is_agg].iloc[0]
    summary = Summary(
        requests=int(agg["requests"]),
        failures=int(agg["failures"]),
        rps=float(agg["rps"]),
        p50_ms=float(agg["p50_ms"]),
        p95_ms=float(agg["p95_ms"]),
        p99_ms=float(agg["p99_ms"]),
        fail_ratio=float(agg["fail_ratio"]),
    )
    endpoints = stats[~is_agg].reset_index(drop=True)

    history, by_name = _read_history(run_dir / HISTORY_CSV)
    resources = _read_resources(run_dir / RESOURCES_CSV)

    meta_path = run_dir / RUN_JSON
    if meta_path.exists():
        meta = RunMeta.model_validate_json(meta_path.read_text(encoding="utf-8"))
    else:
        _warn(f"{meta_path} 不存在，以推測的 meta 代替")
        meta = _fallback_meta(run_dir, run)

    # 畫圖一律用 experiment.py 現在的 Run（label / params 可能在跑完後才修飾）；實際跑的版本留在 meta.run
    return RunResult(
        run=run,
        dir=run_dir,
        meta=meta,
        summary=summary,
        endpoints=endpoints,
        history=history,
        history_by_name=by_name,
        resources=resources,
    )


def load_experiment(results_dir: Path, runs: list[Run]) -> list[RunResult]:
    """依 runs 的順序讀回；缺資料的 run 跳過（印警告），不讓單輪失敗卡住整張圖。"""
    out: list[RunResult] = []
    for run in runs:
        try:
            out.append(load_run(results_dir, run))
        except MissingRunData as e:
            _warn(f"跳過 {run.id}：{e}")
        except (ValueError, pd.errors.ParserError) as e:
            _warn(f"跳過 {run.id}：資料讀不回來（{e}）")
    if not out:
        _warn(f"{results_dir} 底下一輪資料都沒有")
    return out


def _role_series(result: RunResult, role: str, col: str) -> pd.Series:
    """同一個 role 在同一時間點可能有多個容器（例如殘留的舊 locust run）→ 每個時間點加總。"""
    res = result.resources
    if res is None or col not in res:
        return pd.Series(dtype=float)
    rows = res[res["role"] == role]
    if rows.empty:
        return pd.Series(dtype=float)
    return rows.groupby("t_s")[col].sum(min_count=1).dropna()


def mean_cpu(result: RunResult, role: str) -> float:
    """某個 role（app / db / locust）在整輪的平均 CPU%（100% = 一顆核心）。沒有採樣資料時回傳 NaN。"""
    s = _role_series(result, role, "cpu_pct")
    return float(s.mean()) if not s.empty else math.nan


def peak_mem(result: RunResult, role: str) -> float:
    """某個 role 在整輪的記憶體峰值（MiB）。沒有採樣資料時回傳 NaN。"""
    s = _role_series(result, role, "mem_mib")
    return float(s.max()) if not s.empty else math.nan


def endpoint(result: RunResult, name: str) -> pd.Series:
    """locust_stats.csv 中某個端點（Name 欄）的那一列；找不到就 KeyError。

    欄位：name, method, requests, failures, rps, fail_rps, p50_ms, p95_ms, p99_ms, avg_ms, min_ms, max_ms, fail_ratio。
    同名不同 method 時取請求數最多的那列；name="Aggregated" 取整體列。
    """
    if name == AGGREGATED:
        s = result.summary
        return pd.Series({"name": AGGREGATED, "method": "", **s.__dict__})
    rows = result.endpoints[result.endpoints["name"] == name]
    if rows.empty:
        known = ", ".join(result.endpoints["name"].astype(str))
        raise KeyError(f"{result.run.id} 沒有端點 {name!r}（有：{known}）")
    return rows.sort_values("requests", ascending=False).iloc[0]
