"""壓測靶機（Target）— Mini Social Platform.

大流量壓測訓練的靶機服務：
階段一在本地用 Locust 打它，階段二容器化，階段三上 K8s + HPA。
"""

import os
from contextlib import asynccontextmanager

import anyio.to_thread
from fastapi import FastAPI
from sqlalchemy import select

from app.db import POOL_SIZE, AsyncSession, async_engine, sync_engine
from labs.a3_event_loop.router import router as event_loop_router
from labs.a4_sync_vs_async_db.router import async_router, sync_router
from labs.a7_orm_cost.router import router as orm_cost_router

# `def` 端點跑在 anyio 的 threadpool，預設 40 條 —— sync 路徑的併發上限。
# A6 的旋鈕：調大它，看 sync 能不能追上 async（以及瓶頸換給誰）。
THREADPOOL_SIZE = int(os.getenv("THREADPOOL_SIZE", "40"))


@asynccontextmanager
async def lifespan(_: FastAPI):
    anyio.to_thread.current_default_thread_limiter().total_tokens = THREADPOOL_SIZE
    # 預熱兩個 pool：一次握住 POOL_SIZE 條連線強制建立，再放回 pool。
    # 維持舊設計 open(wait=True) 的語義 —— 壓測一開始 pool 就是滿的，
    # 第一波請求不必付建立連線的成本，數據才乾淨。DB 沒起來則直接 fail fast。
    sync_conns = [sync_engine.connect() for _ in range(POOL_SIZE)]
    for c in sync_conns:
        c.close()
    async_conns = [await async_engine.connect() for _ in range(POOL_SIZE)]
    for c in async_conns:
        await c.close()
    yield
    await async_engine.dispose()
    sync_engine.dispose()


app = FastAPI(
    title="Mini Social Platform — 壓測靶機",
    description="Locust x Async x K8s 訓練用靶機。/docs 看完整端點清單。",
    version="0.3.0",
    lifespan=lifespan,
)

# 組裝：每個 lab 自己的端點放在 labs/<lab>/router.py，這裡只負責掛上去。
# A1 / A5 / A6 / A8 沒有自己的 router，打的是 A4 的 /sync/*、/async/*；A2 打 /healthz。
app.include_router(sync_router)  # A4：/sync/*
app.include_router(async_router)  # A4：/async/*
app.include_router(event_loop_router)  # A3：/experiments/*
app.include_router(orm_cost_router)  # A7：/orm-cost/*


@app.get("/", tags=["ops"])
async def root() -> dict:
    return {"status": "ok"}


@app.get("/healthz", tags=["ops"])
async def healthz() -> dict:
    """K8s liveness probe 用。不碰 DB，永遠要快。"""
    return {"status": "ok"}


@app.get("/readyz", tags=["ops"])
async def readyz() -> dict:
    """K8s readiness probe 用：真的打一次 DB，確認服務「可以收流量」。

    liveness vs readiness 的差異是 K8s 章節的重要考點。
    """
    async with AsyncSession() as session:
        await session.execute(select(1))
    return {"status": "ready"}
