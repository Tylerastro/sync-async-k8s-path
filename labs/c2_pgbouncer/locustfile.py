"""C2 — Pod 數 × pool 撞上 max_connections 之後怎麼辦？PgBouncer 解掉什麼、解不掉什麼？

流量：每個 Pod 配 100 users（closed loop，constant(0)），打 /async/posts?delay_ms=<DELAY_MS>。
    Q 組 DELAY_MS=0    交易很短（一句 SELECT），連線大部分時間閒著 —— PgBouncer 的主場
    S 組 DELAY_MS=100  每個交易用 pg_sleep 佔住連線 100ms —— 連線「真的」被查詢佔住

跑法（labkit）
    uv run python -m labkit run  c2_pgbouncer
    uv run python -m labkit plot c2_pgbouncer

跑法（手動）
    kubectl --context orbstack apply -f labs/c2_pgbouncer/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/c2_pgbouncer/manifests/
    docker compose run --rm --no-deps -e DELAY_MS=0 locust -f /mnt/labs/c2_pgbouncer/locustfile.py \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 400 -r 200 -t 30s
    # PgBouncer 的狀態：pgbouncer 這個虛擬資料庫（cl_active = 正在用的 client、sv_active = 正在用的 server 連線）
    kubectl --context orbstack -n loadtest exec deploy/db -- \\
        env PGPASSWORD=app psql -h pgbouncer -U app -d pgbouncer -c 'SHOW POOLS'
    # PG 實際看到幾條連線
    kubectl --context orbstack -n loadtest exec deploy/db -- psql -U app -d social -c \\
        "select count(*) from pg_stat_activity where backend_type='client backend'"
"""

import os

from locust import FastHttpUser, constant, task

DELAY_MS = int(os.getenv("DELAY_MS", "0"))


class FeedUser(FastHttpUser):
    host = "http://app:8000"
    wait_time = constant(0)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")
