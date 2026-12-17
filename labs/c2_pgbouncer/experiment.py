"""C2 的實驗規格：4 個 Pod，比較直連 PostgreSQL 與經過 PgBouncer（transaction pooling）。

Q 組（delay_ms=0，交易很短）
    q_direct_pool20      直連，每個 Pod pool 20 → PG 看到 4 × 2 × 20 = 160 條
    q_bouncer_pool20     同樣的 Pod 數與 pool，改連 PgBouncer（server 連線上限 20）
    q_bouncer_pool50     每個 Pod pool 50 → 400 條 client 連線；直連會超過 max_connections 200
    q_bouncer_noprep     同 q_bouncer_pool20，但 MAX_PREPARED_STATEMENTS=0（關掉 prepared statement 追蹤）
S 組（delay_ms=100，pg_sleep 佔住連線）
    s_direct_pool20      直連：80 條連線可以同時被佔住
    s_bouncer_pool20     PgBouncer server 連線 20：同時只有 20 個交易能跑
    s_bouncer_srv80      PgBouncer server 連線開到 80：和直連一樣多

整組重複兩次（第 2 次倒序），noprep 只跑一次。noprep 原本想看 prepared statement 在 transaction pooling 下出錯，
實測 0 錯誤：這個 app 的 psycopg 從來沒有自動 prepare（每次還連線都 ROLLBACK，計數歸零），見 prepare_probe.py。
"""

from labkit.spec import AppConfig, Experiment, K8sConfig, Run

PODS = 4
USERS_PER_POD = 100
DURATION_S = 30
DIRECT_URL = "postgresql://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@db:5432/social"


def _run(run_id: str, label: str, *, delay: int, pool: int, bouncer: bool, rep: int, srv: int = 20, prep: int = 200) -> Run:
    k8s = (
        K8sConfig(replicas=PODS, deploy_env={"pgbouncer": {"DEFAULT_POOL_SIZE": str(srv), "MAX_PREPARED_STATEMENTS": str(prep)}})
        if bouncer
        else K8sConfig(replicas=PODS, exclude=["pgbouncer.yaml"], env={"DATABASE_URL": DIRECT_URL})
    )
    return Run(
        id=f"{run_id}_r{rep}",
        label=f"{label} · 第 {rep} 次",
        users=PODS * USERS_PER_POD,
        spawn_rate=PODS * USERS_PER_POD / 2,
        duration_s=DURATION_S,
        app=AppConfig(db_pool_size=pool),
        locust_env={"DELAY_MS": str(delay)},
        params={"case": run_id, "workload": "Q" if delay == 0 else "S", "bouncer": int(bouncer), "pool": pool,
                "srv": srv if bouncer else 0, "rep": rep},
        k8s=k8s,
    )


CASES = [
    dict(run_id="q_direct_pool20", label="Q · 直連 · pool 20", delay=0, pool=20, bouncer=False),
    dict(run_id="q_bouncer_pool20", label="Q · PgBouncer(20) · pool 20", delay=0, pool=20, bouncer=True),
    dict(run_id="q_bouncer_pool50", label="Q · PgBouncer(20) · pool 50", delay=0, pool=50, bouncer=True),
    dict(run_id="s_direct_pool20", label="S · 直連 · pool 20", delay=100, pool=20, bouncer=False),
    dict(run_id="s_bouncer_pool20", label="S · PgBouncer(20) · pool 20", delay=100, pool=20, bouncer=True),
    dict(run_id="s_bouncer_srv80", label="S · PgBouncer(80) · pool 20", delay=100, pool=20, bouncer=True, srv=80),
]

EXPERIMENT = Experiment(
    lab="c2_pgbouncer",
    question="Pod 數 × pool 撞上 max_connections 之後怎麼辦？PgBouncer 解掉什麼、解不掉什麼？",
    runs=[
        *[_run(**c, rep=1) for c in CASES],
        _run("q_bouncer_noprep", "Q · PgBouncer(20) · 關掉 prepared statement 追蹤", delay=0, pool=20, bouncer=True, rep=1, prep=0),
        *[_run(**c, rep=2) for c in reversed(CASES)],
    ],
)
