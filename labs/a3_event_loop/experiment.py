"""A3 的實驗規格：實驗 B / A / C 各一輪，每輪都帶一個 /healthz 探針。

每輪 = 20 個主角 user + 1 個 HealthzProbe（fixed_count=1）→ users=21。
探針量的是「其他人」：主角把 event loop 卡住時，連不相干的 /healthz 也回不來。

順序 B → A → C：先看正常的 baseline，再看兩種卡法。
每輪都重置（compose down → up）：A 跑完後靶機還在消化排隊中的 time.sleep，
不重啟會拖累下一輪。
"""

from dataclasses import dataclass

from labkit.spec import Experiment, Run

MAIN_USERS = 20
PROBE_CLASS = "HealthzProbe"
PROBE_NAME = "/healthz (probe)"  # locustfile 裡探針的 request name
DURATION_S = 30
LOCUST_ENV = {
    "SLEEP_SECONDS": "1",
    "FIB_N": "30",
    "PROBE_INTERVAL_S": "0.5",
    "PROBE_TIMEOUT_S": "5",
}


@dataclass(frozen=True)
class Variant:
    run_id: str
    code: str  # 實驗代號 A / B / C
    user_class: str
    endpoint: str  # 主端點的 request name（locustfile 的 name=）
    label: str


VARIANTS = (
    Variant("b_async_sleep", "B", "AsyncSleepUser", "/experiments/async-sleep", "B · await asyncio.sleep(1)"),
    Variant("a_sync_sleep", "A", "SyncSleepUser", "/experiments/sync-sleep", "A · time.sleep(1)"),
    Variant("c_cpu", "C", "CpuUser", "/experiments/cpu", "C · fib(30)（CPU bound）"),
)

EXPERIMENT = Experiment(
    lab="a3_event_loop",
    question="一個 blocking 呼叫為什麼能凍結整個服務？",
    runs=[
        Run(
            id=v.run_id,
            label=v.label,
            user_classes=[v.user_class, PROBE_CLASS],
            users=MAIN_USERS + 1,
            spawn_rate=MAIN_USERS + 1,  # 1 秒內全部就位
            duration_s=DURATION_S,
            locust_env=LOCUST_ENV,
            # 要各端點的時間序列（探針延遲）；p95 也改成近 10 秒滑動窗
            extra_args=["--csv-full-history"],
            params={"variant": v.code, "endpoint": v.endpoint},
        )
        for v in VARIANTS
    ],
)
