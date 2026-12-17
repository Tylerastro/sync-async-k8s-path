"""A8 的圖：階梯時間序列（users、RPS、p95、錯誤）＋ 靶機 / 攻擊機的 CPU、MEM 時間線，sync 與 async 疊在一起。"""

from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from labkit.plots import resources, timeseries
from labkit.results import RunResult, load_experiment, peak_mem
from labs.a8_step_load.experiment import EXPERIMENT

APP_MEM_LIMIT_MIB = 256  # compose.yaml：app 的 mem_limit
P95_BREAK_MS = 1000  # p95 破 1 秒 = 使用者明顯感覺卡
FAIL_BREAK = 0.01  # 錯誤率 ≥ 1% = 開始掉請求


@dataclass(frozen=True)
class Fixed:
    """每輪共用的固定條件 —— 從 run 設定讀回，不寫死在圖上。"""

    step_seconds: int
    pool: int
    threadpool: int
    smoke: bool

    @classmethod
    def of(cls, r: RunResult) -> "Fixed":
        return cls(
            step_seconds=int(r.run.locust_env["STEP_SECONDS"]),
            pool=r.app.db_pool_size,
            threadpool=r.app.threadpool_size,
            smoke=r.meta.smoke,
        )

    def text(self) -> str:
        step = "smoke 縮小版階梯" if self.smoke else f"每階 {self.step_seconds}s"
        return (
            f"StepLoadShape {step}、feed : users : message = 10 : 3 : 1、wait 1–3s、"
            f"pool={self.pool}、threadpool={self.threadpool}、locust 單 process"
        )


@dataclass(frozen=True)
class Breaking:
    """一輪的崩潰指標：在幾個 users 時第一次越過門檻（None = 整輪都沒越過）。"""

    label: str
    p95_users: int | None
    fail_users: int | None
    peak_ok_rps: float  # 只算成功的請求：容器倒了之後秒回的 connection refused 不算吞吐量
    app_lost: bool  # runner 偵測到壓測中 app 容器消失（OOM kill 之類）

    @classmethod
    def of(cls, r: RunResult) -> "Breaking":
        h = r.history
        fail_ratio = h["fail_rps"] / h["rps"].where(h["rps"] > 0)
        return cls(
            label=str(r.run.params["mode"]),
            p95_users=_first_users(h["users"][h["p95_ms"] >= P95_BREAK_MS]),
            fail_users=_first_users(h["users"][fail_ratio >= FAIL_BREAK]),
            peak_ok_rps=float((h["rps"] - h["fail_rps"]).max()),
            app_lost=any("app 容器" in w for w in r.meta.warnings),
        )

    def text(self) -> str:
        p95 = f"{self.p95_users} users p95 破 1s" if self.p95_users is not None else "p95 全程 <1s"
        fail = f"{self.fail_users} users 錯誤率破 1%" if self.fail_users is not None else "錯誤率全程 <1%"
        lost = "、app 倒下" if self.app_lost else ""
        return f"{self.label} {p95}、{fail}、成功請求最高 {self.peak_ok_rps:.0f} RPS{lost}"


def _first_users(users: pd.Series) -> int | None:
    return int(users.iloc[0]) if len(users) else None


def main(results_dir: Path, figures_dir: Path) -> list[Path]:
    results = load_experiment(results_dir, EXPERIMENT.runs)
    if not results:
        return []
    figures_dir.mkdir(parents=True, exist_ok=True)
    fixed = Fixed.of(results[0])
    outs: list[Path] = []

    outs.append(
        timeseries(
            results,
            title="；".join(Breaking.of(r).text() for r in results),
            subtitle=(
                f"{fixed.text()} ｜ 門檻：p95 ≥ {P95_BREAK_MS}ms、錯誤率 ≥ {FAIL_BREAK:.0%}"
                "（p95 為 Locust 近 10 秒滑動窗）"
            ),
            out=figures_dir / "step_timeseries.png",
            metrics=["rps", "p95_ms", "fail_rps"],
            show_users=True,
        )
    )

    # 靶機的 CPU / MEM 跟著階梯走到哪；攻擊機一起畫，確認倒的不是 Locust（鐵則 1）
    sampled = [r for r in results if r.resources is not None]
    if sampled:
        peaks = "、".join(f"{r.run.params['mode']} {peak_mem(r, 'app'):.0f} MiB" for r in sampled)
        outs.append(
            resources(
                sampled,
                title=f"靶機記憶體峰值：{peaks}（mem_limit {APP_MEM_LIMIT_MIB} MiB）",
                subtitle=f"靶機 1 個 uvicorn worker、cpuset 2 核（CPU 100% = 1 核）｜ {fixed.text()}",
                out=figures_dir / "resources.png",
                roles=("app", "locust"),
            )
        )
    return outs
