"""A8 — 階梯式壓測：10 → 100 → 1000 → 5000 users 混合流量，sync 與 async 各一輪.

目的
    階段 A 的終點：用「擬真的混合流量」做階梯式壓測，找到單一實例的崩潰點，
    並回答 sync 和 async 誰先倒。這個崩潰點就是 B、C 階段（K8s、水平擴展）的 baseline。
    擬真使用者（讀寫不對稱）：滑 feed (10) : 看用戶 (3) : 發訊息 (1)，每次動作間隔 1–3 秒。
        SocialUser      打 /async/*（A4 的 async 端點）
        SyncSocialUser  打 /sync/*  （A4 的 sync 端點），任務比例與 wait_time 完全相同
    StepLoadShape 自動控制階梯，不用 -u/-r/-t。

    一定要在指令列指定 User class：shape 只回傳 (users, spawn_rate)，
    Locust 會把人數分給「被選中的 class」—— 不指定就是兩個 class 各半混著打。

    可調的 env：
        STEP_SECONDS  每階秒數（預設 120；labkit 這一輪用 60 控制總時長）
        DELAY_MS      /posts 的 pg_sleep 毫秒數（預設 100，和端點預設值相同）
        LAB_SMOKE=1   縮成 5 → 10 users、每階 3 秒的煙霧測試

跑法（labkit —— async、sync 兩輪序列執行，每輪重置 DB）
    uv run python -m labkit run a8_step_load
    uv run python -m labkit plot a8_step_load

跑法（容器模式，手動 —— 兩側容器的 fd 上限 nofile=10240 已在 compose 設好，免調 ulimit）
    # export 而不是前綴：接下來的 compose run 也要看到同一個 pool 設定（A5 的坑）
    export DB_POOL_SIZE=100
    docker compose up -d --build --wait

    # 單一 process 就夠：5000 users × wait 1–3s ≈ 2500 RPS，
    # 單 process FastHttpUser 在 A2 打 /healthz 約 24k RPS（攻擊機 CPU 照樣要盯，鐵則 1）。
    # labkit 會加 --csv-full-history：stats_history 的 p95 才是近 10 秒滑動窗，並多出每個端點的時間序列。
    docker compose run --rm locust -f /mnt/labs/a8_step_load/locustfile.py SocialUser \\
        --host http://app:8000 --headless
    # sync 那輪：先 docker compose down 重置 DB（鐵則 3），再把 SocialUser 換成 SyncSocialUser

    # 選項：--processes 4（locust 容器 4 核）—— 攻擊機真的吃滿時才用，代價是 p95 時間序列：
    #   - --processes 不能配 --csv-full-history：worker 會繼承這個 flag 但 --csv prefix 沒跟過去，
    #     4 個 worker 啟動即死、master 以 rc=0 假裝收工
    #   - 少了 --csv-full-history，stats_history 的百分位是「開跑至今的累積值」——
    #     崩潰之後 p95 要很久才爬上去，時間軸上看起來比實際晚倒、倒得輕
    docker compose run --rm locust -f /mnt/labs/a8_step_load/locustfile.py SocialUser \\
        --host http://app:8000 --processes 4 --headless

    # 想看圖表就用 Web UI 模式（教學示範建議；Web UI 的 Charts 本來就是滑動窗）：
    # 先停掉預設的 locust 服務（讓出 8089），再帶 port 起一次性的 run
    docker compose stop locust
    docker compose run --rm --service-ports locust \\
        -f /mnt/labs/a8_step_load/locustfile.py SocialUser --host http://app:8000

跑法（本機模式）
    # macOS 預設 ulimit -n 只有 256，5000 連線直接撞「Too many open files」
    ulimit -n 10240

    DB_POOL_SIZE=100 uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a8_step_load/locustfile.py SocialUser --headless

每一階記錄（Roadmap 指定欄位）
    p50 / p95 / throughput / error rate / 靶機 CPU·MEM / 攻擊機 CPU·MEM

觀察重點
    - 哪一階開始 p95 飆升？哪一階開始出現 error？error 是什麼？
      （connection refused？timeout？pool timeout 30s？OOMKilled？）
    - sync 和 async 誰先倒？倒的時候瓶頸是誰：threadpool？pool？event loop CPU？記憶體？
    - 這裡找到的崩潰點，就是 C 階段的 baseline ——
      「單一實例撐到 N users」，之後驗證「3 個 Pod 是否撐到 3N」。

要能回答
    - 為什麼發訊息（寫入）的 p95 比讀 posts 高？
    - wait_time(1,3) 下，5000 users 的理論 RPS 是多少？（≈ 2500，不是 5000）
"""

import os
import random

from locust import FastHttpUser, LoadTestShape, between, task

DELAY_MS = int(os.getenv("DELAY_MS", "100"))
STEP_SECONDS = int(os.getenv("STEP_SECONDS", "120"))
SMOKE = os.getenv("LAB_SMOKE") == "1"


class _SocialBase(FastHttpUser):
    """擬真使用者：滑 feed 為主、偶爾發訊息（讀寫 ≈ 13:1）。prefix 決定打 sync 還是 async。"""

    abstract = True
    host = "http://127.0.0.1:8000"
    wait_time = between(1, 3)
    prefix = "/async"

    @task(10)
    def browse_feed(self) -> None:
        self.client.get(f"{self.prefix}/posts?delay_ms={DELAY_MS}", name=f"{self.prefix}/posts")

    @task(3)
    def view_users(self) -> None:
        self.client.get(f"{self.prefix}/users")

    @task(1)
    def send_message(self) -> None:
        self.client.post(
            f"{self.prefix}/message",
            json={
                "sender_id": random.randint(1, 50),
                "recipient_id": random.randint(1, 50),
                "content": "load test message",
            },
        )


class SocialUser(_SocialBase):
    prefix = "/async"


class SyncSocialUser(_SocialBase):
    prefix = "/sync"


class StepLoadShape(LoadTestShape):
    """階梯：每階 STEP_SECONDS 秒，10 → 100 → 1000 → 5000。

    跑完最後一階回傳 None，Locust 自動結束並印總結報表。
    """

    # (users, spawn_rate)：spawn_rate 讓每階在前 ~20 秒內爬完
    steps = [(5, 5), (10, 10)] if SMOKE else [(10, 10), (100, 50), (1000, 100), (5000, 200)]
    step_seconds = 3 if SMOKE else STEP_SECONDS

    def tick(self) -> tuple[int, float] | None:
        step = int(self.get_run_time() // self.step_seconds)
        if step >= len(self.steps):
            return None
        return self.steps[step]
