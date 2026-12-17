"""A2 — 攻擊機瓶頸：HttpUser vs FastHttpUser vs --processes 4.

目的
    Roadmap 的進階考點：「打超大流量時，攻擊機自己會先卡住」。
    A1 學會讀報表之後、做任何靶機實驗之前，必須先確認攻擊機不是瓶頸 ——
    否則所有數據都是在測量 Locust，不是在測量靶機。

    - HttpUser：基於 requests（純 Python），每個請求都是 Python 開銷，單 process 只吃得到 1 核（GIL）
    - FastHttpUser：基於 geventhttpclient（C 實作 + gevent），同樣 1 核能送出數倍的請求
    - --processes 4：一核一個 worker process，繞過 GIL（前菜：階段 C 的分散式 Locust）

跑法（labkit —— 三輪自動跑完、同時採樣攻防兩側 CPU、出圖）
    uv run python -m labkit run  a2_attacker_bottleneck
    uv run python -m labkit plot a2_attacker_bottleneck

跑法（容器模式手動；同樣參數打 /healthz，只換武器）
    docker compose up -d --build --wait
    docker stats                     # 另開 terminal：盯 locust 容器的 CPU%（4 核上限 400%）

    # 第一輪：舊武器
    docker compose run --rm locust -f /mnt/labs/a2_attacker_bottleneck/locustfile.py SlowAttacker \
        --host http://app:8000 --headless -u 300 -r 100 -t 30s

    # 第二輪：新武器（同參數）
    docker compose run --rm locust -f /mnt/labs/a2_attacker_bottleneck/locustfile.py FastAttacker \
        --host http://app:8000 --headless -u 300 -r 100 -t 30s

    # 第三輪：多 process —— locust 容器拿到 4 顆核心（cpuset 4-7），--processes 4 剛好吃滿
    docker compose run --rm locust -f /mnt/labs/a2_attacker_bottleneck/locustfile.py FastAttacker \
        --host http://app:8000 --processes 4 --headless -u 300 -r 100 -t 30s

跑法（本機模式 —— 攻防同擠一台機器，數據只能當參考）
    uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
    uv run locust -f labs/a2_attacker_bottleneck/locustfile.py SlowAttacker --headless -u 300 -r 100 -t 30s
    uv run locust -f labs/a2_attacker_bottleneck/locustfile.py FastAttacker --headless -u 300 -r 100 -t 30s
    uv run locust -f labs/a2_attacker_bottleneck/locustfile.py FastAttacker --processes 4 --headless -u 300 -r 100 -t 30s
    # 監控攻擊方：top -stats pid,command,cpu -pid $(pgrep -f 'locust' | head -1)

觀察（重點：同時監控攻擊方！）
    - SlowAttacker：locust CPU 鎖死 ~100%（單核），RPS 上不去
      → 此時靶機可能還很閒 —— 數據是假的，瓶頸在攻擊機
    - FastAttacker：同樣 300 users，RPS 翻數倍（2026-06 實測 5,921 → 24,762，4.2 倍）
    - --processes 4：攻擊機有餘裕了，接著瓶頸換人 —— 靶機的單一 event loop 頂到 ~100%

要能回答
    - 為什麼壓測報告一定要附「攻擊機資源使用率」？
    - Python GIL 在這裡扮演什麼角色？
    - 攻擊機 CPU 吃滿時，Locust 報的 p95 還可信嗎？（延遲裡混了 Locust 自己排隊的時間）
    - 單機 --processes 與 K8s Master-Worker 分散式的差別是什麼？
"""

from locust import FastHttpUser, HttpUser, constant, task

HOST = "http://127.0.0.1:8000"


class SlowAttacker(HttpUser):
    """requests-based：每秒幾千 RPS 就會吃滿一顆 CPU。"""

    host = HOST
    wait_time = constant(0)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz")


class FastAttacker(FastHttpUser):
    """geventhttpclient-based：同樣 users 數，RPS 翻數倍。"""

    host = HOST
    wait_time = constant(0)

    @task
    def healthz(self) -> None:
        self.client.get("/healthz")
