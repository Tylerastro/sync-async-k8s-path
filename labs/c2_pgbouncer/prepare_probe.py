"""psycopg 的自動 prepared statement，在這個 app 裡到底會不會發生？

psycopg3 會把「同一條連線上執行超過 prepare_threshold（預設 5）次」的 SQL 改成 prepared statement。
transaction pooling 下這可能出錯（下一個交易拿到另一條 server 連線，上面沒有這個 statement），
所以 C2 有一輪把 PgBouncer 的 max_prepared_statements 設成 0 想看錯誤 —— 結果 0 個錯誤。

這支腳本在 app 的 Pod 裡跑，直接看 psycopg 的計數器，說明為什麼：

    A. 每次「借連線 → 執行 1 次 → 還回 pool」，重複 10 次（= 每個 HTTP 請求的樣子）
    B. 借一次連線，在同一個交易裡執行 8 次

跑法（C2 的 manifests 已部署時）：
    P=$(kubectl --context orbstack -n loadtest get pods -l app=app -o name | head -1)
    kubectl --context orbstack -n loadtest cp labs/c2_pgbouncer/prepare_probe.py ${P#pod/}:/tmp/prepare_probe.py -c app
    kubectl --context orbstack -n loadtest exec $P -c app -- sh -c 'cd /app && PYTHONPATH=/app .venv/bin/python /tmp/prepare_probe.py'
"""

import asyncio
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from labs.a4_sync_vs_async_db.router import POSTS_STMT

TARGETS = {
    "直連 PostgreSQL": "postgresql+psycopg://app:app@db:5432/social",
    "經過 PgBouncer": "postgresql+psycopg://app:app@pgbouncer:5432/social",
}


@dataclass
class ProbeResult:
    case: str
    executions: int
    psycopg_counter: int  # psycopg 對這句 SQL 記到的執行次數（還沒 prepare 時）
    psycopg_prepared: bool  # psycopg 是否已把它改成 prepared statement
    server_prepared: list[str]  # 這條 server 連線上 pg_prepared_statements 的名字


async def _state(engine: AsyncEngine) -> tuple[int, bool, list[str]]:
    async with engine.connect() as c:
        raw = (await c.get_raw_connection()).driver_connection
        prep = raw._prepared  # psycopg 內部的 PrepareManager（只讀，觀察用）
        counter = sum(v for k, v in prep._counts.items() if b"FROM posts" in k[0])
        prepared = any(b"FROM posts" in k[0] for k in prep._names)
        rows = (await c.execute(text("SELECT name FROM pg_prepared_statements"))).scalars().all()
        return counter, prepared, list(rows)


async def probe(url: str) -> list[ProbeResult]:
    out: list[ProbeResult] = []
    engine = create_async_engine(url, pool_size=1, max_overflow=0)  # 只有 1 條連線：每次借到的都是同一條
    for _ in range(10):  # A：每次借、執行 1 次、還（還回 pool 時 SQLAlchemy 會 ROLLBACK）
        async with engine.connect() as c:
            await c.execute(POSTS_STMT)
    out.append(ProbeResult("A：借 → 執行 1 次 → 還，重複 10 次", 10, *await _state(engine)))
    async with engine.connect() as c:  # B：同一次借用、同一個交易裡執行 8 次
        for _ in range(8):
            await c.execute(POSTS_STMT)
        raw = (await c.get_raw_connection()).driver_connection
        prepared = any(b"FROM posts" in k[0] for k in raw._prepared._names)
        rows = (await c.execute(text("SELECT name FROM pg_prepared_statements"))).scalars().all()
        out.append(ProbeResult("B：同一個交易裡執行 8 次", 8, -1, prepared, list(rows)))
    await engine.dispose()
    return out


async def main() -> None:
    for name, url in TARGETS.items():
        print(f"== {name}")
        for r in await probe(url):
            print(f"  {r.case}：psycopg 計數 {r.psycopg_counter}、已 prepare={r.psycopg_prepared}、server 上的 prepared statement={r.server_prepared}")


if __name__ == "__main__":
    asyncio.run(main())
