"""A7 的端點：同一個查詢，只換資料存取層（raw driver / SQLAlchemy Core / ORM），sync 與 async 各一份。

腳本：同資料夾的 locustfile.py（用 MODE / LAYER 選端點）。

    /orm-cost/{sync,async}/raw   psycopg cursor 直接 fetch 成 dict —— 不經 SQLAlchemy 的 result 處理
    /orm-cost/{sync,async}/core  SQLAlchemy Core：select(posts 表) → Row mapping，沒有 ORM 物件、沒有 identity map
    /orm-cost/{sync,async}/orm   SQLAlchemy ORM：select(Post) → scalars()，和 A4 的 /posts 同一條路

控制變因 —— 除了資料存取層，其他全部一樣：
    - 同一組 SQL：pg_sleep(delay) 佔住 connection，再撈全部 200 筆 posts（ORDER BY id）
    - 同一個 pool：全部借 app.db 的 sync_engine / async_engine（同 driver、同 DB_POOL_SIZE）
    - 同一個 response_model：list[schemas.Post] —— 回應的驗證與 JSON 序列化走同一個 schema
"""

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, Query
from psycopg.rows import dict_row
from sqlalchemy import RowMapping, Select, func, select

from app.db import AsyncSession, SyncSession, async_engine, sync_engine
from app.models import Post
from app.schemas import Post as PostSchema

router = APIRouter(prefix="/orm-cost", tags=["orm-cost"])

DelayMs = Query(
    default=100, ge=0, le=5000, description="用 pg_sleep 模擬慢查詢（毫秒）"
)

POSTS = Post.__table__
CORE_POSTS_STMT = select(POSTS).order_by(POSTS.c.id)
ORM_POSTS_STMT = select(Post).order_by(Post.id)
# raw 送的字串 = Core / ORM 編譯出來的同一句 SQL（只是不經 SQLAlchemy）
RAW_POSTS_SQL = (
    "SELECT posts.id, posts.author_id, posts.content, posts.likes "
    "FROM posts ORDER BY posts.id"
)
RAW_SLEEP_SQL = "SELECT pg_sleep(%s)"


def _sleep_stmt(delay_ms: int) -> Select:
    return select(func.pg_sleep(delay_ms / 1000))


# ───────────────── sync：def → threadpool + sync engine ─────────────────


@router.get("/sync/raw", response_model=list[PostSchema])
def sync_raw(delay_ms: int = DelayMs) -> list[dict[str, Any]]:
    # raw_connection() 從 pool 借出 DBAPI 連線；離開 with = 還回 pool（pool 會 rollback 重置）
    with (
        sync_engine.raw_connection() as raw,
        raw.driver_connection.cursor(row_factory=dict_row) as cur,
    ):
        if delay_ms:
            cur.execute(RAW_SLEEP_SQL, (delay_ms / 1000,))
        cur.execute(RAW_POSTS_SQL)
        return cur.fetchall()


@router.get("/sync/core", response_model=list[PostSchema])
def sync_core(delay_ms: int = DelayMs) -> Sequence[RowMapping]:
    with sync_engine.connect() as conn:
        if delay_ms:
            conn.execute(_sleep_stmt(delay_ms))
        return conn.execute(CORE_POSTS_STMT).mappings().all()


@router.get("/sync/orm", response_model=list[PostSchema])
def sync_orm(delay_ms: int = DelayMs) -> Sequence[Post]:
    with SyncSession() as session:
        if delay_ms:
            session.execute(_sleep_stmt(delay_ms))
        return session.execute(ORM_POSTS_STMT).scalars().all()


# ──────────────── async：async def → event loop + async engine ────────────────
# 三層的 row 處理全是 CPU 工作，在這裡全擠在同一個 event loop 上。


@router.get("/async/raw", response_model=list[PostSchema])
async def async_raw(delay_ms: int = DelayMs) -> list[dict[str, Any]]:
    # async engine 的 raw 連線要在 greenlet 裡才能還回 pool，
    # 所以借還交給 AsyncConnection 的 context manager；查詢本身只用 psycopg 的 AsyncConnection
    async with async_engine.connect() as conn:
        raw = await conn.get_raw_connection()
        async with raw.driver_connection.cursor(row_factory=dict_row) as cur:
            if delay_ms:
                await cur.execute(RAW_SLEEP_SQL, (delay_ms / 1000,))
            await cur.execute(RAW_POSTS_SQL)
            return await cur.fetchall()


@router.get("/async/core", response_model=list[PostSchema])
async def async_core(delay_ms: int = DelayMs) -> Sequence[RowMapping]:
    async with async_engine.connect() as conn:
        if delay_ms:
            await conn.execute(_sleep_stmt(delay_ms))
        result = await conn.execute(CORE_POSTS_STMT)
        return result.mappings().all()


@router.get("/async/orm", response_model=list[PostSchema])
async def async_orm(delay_ms: int = DelayMs) -> Sequence[Post]:
    async with AsyncSession() as session:
        if delay_ms:
            await session.execute(_sleep_stmt(delay_ms))
        result = await session.execute(ORM_POSTS_STMT)
        return result.scalars().all()
