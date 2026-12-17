"""B4 — 部署新版本時會掉多少請求？

流量：100 users 打 /async/posts?delay_ms=50，每個 user 兩次請求之間等 0.1 秒。
這裡刻意不用 constant(0)：服務停機時請求會「秒失敗」，constant(0) 會讓 Locust 每秒打出上萬個失敗，
失敗數變成在量 Locust 的速度。等 0.1 秒讓失敗數有上限（100 users × 每秒最多 10 次）。

跑法（labkit —— RollingUpdate / Recreate / 拿掉 preStop / pool 太大的 rollout 死鎖，第 30 秒觸發換版）
    uv run python -m labkit run  b4_rollout
    uv run python -m labkit plot b4_rollout

跑法（手動）
    kubectl --context orbstack apply -f labs/b4_rollout/manifests/namespace.yaml
    kubectl --context orbstack apply -f labs/b4_rollout/manifests/
    docker compose run --rm --no-deps locust -f /mnt/labs/b4_rollout/locustfile.py \\
        --host http://app.loadtest.svc.cluster.local:8000 --headless -u 100 -r 100 -t 120s &
    sleep 30
    # 「部署新版本」：改任何 Pod template 的欄位都會觸發 rollout，這裡加一個 env
    kubectl --context orbstack -n loadtest set env deploy/app -c app APP_VERSION=v2
    kubectl --context orbstack -n loadtest rollout status deploy/app
    kubectl --context orbstack -n loadtest get pods -w

    # 換成 Recreate 再跑一次：
    kubectl --context orbstack -n loadtest patch deploy app -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'

    # rollout 死鎖：把 pool 開到 50（2 Pod × 2 engine × 50 = 200 = max_connections），再換一次版
    kubectl --context orbstack -n loadtest patch configmap app-config -p '{"data":{"DB_POOL_SIZE":"50"}}'
    kubectl --context orbstack -n loadtest rollout restart deploy/app      # 先讓兩個 Pod 都用 pool 50
    kubectl --context orbstack -n loadtest set env deploy/app -c app APP_VERSION=v3
    kubectl --context orbstack -n loadtest rollout status deploy/app        # 60 秒後：progress deadline exceeded
    kubectl --context orbstack -n loadtest logs deploy/app --all-containers --prefix | grep -i "too many clients"
    kubectl --context orbstack -n loadtest rollout undo deploy/app           # 收拾：回到上一版
"""

import os

from locust import FastHttpUser, constant, task

DELAY_MS = int(os.getenv("DELAY_MS", "50"))
WAIT_S = float(os.getenv("WAIT_S", "0.1"))


class FeedUser(FastHttpUser):
    host = "http://app:8000"
    wait_time = constant(WAIT_S)

    @task
    def posts_async(self) -> None:
        self.client.get(f"/async/posts?delay_ms={DELAY_MS}", name="/async/posts")
