"""A3 — 實驗 A/B/C：親眼看 event loop 被卡死.

目的
    階段 A 的三組對照實驗（A2 確認攻擊機不是瓶頸之後），用同樣的 20 users 打三個端點，
    體感 blocking / async / CPU bound 的天壤之別。
    每輪再加 1 個 HealthzProbe：每 0.5s 打一次不相干的 /healthz（逾時 5s），
    量「其他請求」被拖累多少 —— 這才是 production 會出事的地方。

    | 實驗 | User class     | 端點                                | 預期                                         |
    | ---- | -------------- | ----------------------------------- | -------------------------------------------- |
    | B    | AsyncSleepUser | /experiments/async-sleep?seconds=1  | RPS ≈ 20，p95 ≈ 1s；/healthz 幾 ms（正常）   |
    | A    | SyncSleepUser  | /experiments/sync-sleep?seconds=1   | RPS ≈ 1！p95 ≈ 20s（20 人排一列）；/healthz 逾時 |
    | C    | CpuUser        | /experiments/cpu?n=30               | RPS ≈ 1 ÷ 單次計算時間；/healthz 跟著排隊    |

可調參數（環境變數；容器模式用 `docker compose run -e KEY=VAL` 傳入）
    SLEEP_SECONDS      A / B 的 sleep 秒數（預設 1）
    FIB_N              C 的費波那契 n（預設 30，約 0.1s，依機器而定）
    PROBE_INTERVAL_S   探針間隔（預設 0.5）
    PROBE_TIMEOUT_S    探針逾時（預設 5；逾時記為失敗）

跑法（labkit —— B / A / C 三輪自動跑完、每輪重置、出圖）
    uv run python -m labkit run  a3_event_loop
    uv run python -m labkit plot a3_event_loop

跑法（容器模式手動；主角 class + HealthzProbe 接在 -f 之後，users = 20 + 1 個探針）
    docker compose up -d --build --wait
    docker compose run --rm locust \
        -f /mnt/labs/a3_event_loop/locustfile.py AsyncSleepUser HealthzProbe \
        --host http://app:8000 --headless -u 21 -r 21 -t 30s
    # SyncSleepUser / CpuUser：同上換 class 名再跑。
    # 每輪之間重啟靶機：A 跑完後靶機還在消化排隊中的 sleep（client 斷線不會取消 handler）
    docker compose up -d --force-recreate --no-deps --wait app
    # 或開 Web UI（http://localhost:8089）用 class-picker 勾選：
    #   LAB=a3_event_loop docker compose up -d locust

跑法（本機模式）
    uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log

    uv run locust -f labs/a3_event_loop/locustfile.py AsyncSleepUser HealthzProbe --headless -u 21 -r 21 -t 30s
    uv run locust -f labs/a3_event_loop/locustfile.py SyncSleepUser  HealthzProbe --headless -u 21 -r 21 -t 30s
    uv run locust -f labs/a3_event_loop/locustfile.py CpuUser        HealthzProbe --headless -u 21 -r 21 -t 30s

殺手級示範（mentor 震撼教育）
    跑 SyncSleepUser 期間，開另一個 terminal：
        curl -m 5 http://localhost:8000/healthz
    （容器模式 8000 已映射到 host，兩種模式同一招）
    → 連 health check 都 timeout！一個 time.sleep 就讓「整個服務」凍結。
    想像這是 production，K8s liveness probe 失敗 → Pod 被重啟 → 雪崩。
    HealthzProbe 就是把這招自動化，整輪記錄下來。

要能回答
    - 為什麼實驗 A 的 RPS 是 1，而不是 20？
    - 實驗 A 卡住時靶機 CPU 幾乎是 0，實驗 C 卻是 100% —— 兩者為什麼都會凍結？
    - 實驗 C 宣告成 async def 了，為什麼還是卡？
    - 哪些常見函式庫會像實驗 A 一樣偷偷 block？（requests、psycopg2、time.sleep...）
"""

import os

from locust import HttpUser, constant, task

HOST = "http://127.0.0.1:8000"
SLEEP_SECONDS = float(os.getenv("SLEEP_SECONDS", "1"))
FIB_N = int(os.getenv("FIB_N", "30"))
PROBE_INTERVAL_S = float(os.getenv("PROBE_INTERVAL_S", "0.5"))
PROBE_TIMEOUT_S = float(os.getenv("PROBE_TIMEOUT_S", "5"))


class AsyncSleepUser(HttpUser):
    """實驗 B：await asyncio.sleep —— event loop 正常切換。"""

    host = HOST
    wait_time = constant(0)

    @task
    def async_sleep(self) -> None:
        self.client.get(f"/experiments/async-sleep?seconds={SLEEP_SECONDS:g}", name="/experiments/async-sleep")


class SyncSleepUser(HttpUser):
    """實驗 A：time.sleep 卡死整個 event loop，全服務凍結。"""

    host = HOST
    wait_time = constant(0)

    @task
    def sync_sleep(self) -> None:
        self.client.get(f"/experiments/sync-sleep?seconds={SLEEP_SECONDS:g}", name="/experiments/sync-sleep")


class CpuUser(HttpUser):
    """實驗 C：CPU bound —— async 宣告也救不了，照樣串行。"""

    host = HOST
    wait_time = constant(0)

    @task
    def cpu(self) -> None:
        self.client.get(f"/experiments/cpu?n={FIB_N}", name="/experiments/cpu")


class HealthzProbe(HttpUser):
    """探針：固定 1 個，定期打 /healthz，量「旁人」被拖累多久。逾時 = 失敗（延遲記為 ~逾時秒數）。"""

    host = HOST
    fixed_count = 1
    wait_time = constant(PROBE_INTERVAL_S)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz", name="/healthz (probe)", timeout=PROBE_TIMEOUT_S)
