/** FastAPI handler for the current knobs, in the style of labs/a3, a4 and a7 router.py. */
import { registerMirror } from './registry.js';

/** What labs/a3_event_loop calls to burn CPU. */
const FIB_30_MS = 84;

const seconds = (ms) => String(Number((ms / 1000).toFixed(3)));

/** Lines that run one DB block, following the raw / core / orm endpoints of labs/a7_orm_cost/router.py. */
function dbLines(block, layer, isAsync) {
  const a = isAsync ? 'async ' : '';
  const w = isAsync ? 'await ' : '';
  const sleep = block.holdMs > 0;
  const hold = `select(func.pg_sleep(${seconds(block.holdMs)}))`;
  if (layer === 'raw') {
    const open = isAsync
      ? ['async with async_engine.connect() as conn:', '    raw = await conn.get_raw_connection()', '    async with raw.driver_connection.cursor(row_factory=dict_row) as cur:']
      : ['with sync_engine.raw_connection() as raw:', '    with raw.driver_connection.cursor(row_factory=dict_row) as cur:'];
    return [...open, ...(sleep ? [`        ${w}cur.execute("SELECT pg_sleep(${seconds(block.holdMs)})")`] : []), `        ${w}cur.execute(RAW_POSTS_SQL)`, `        rows = ${w}cur.fetchall()  # dict`];
  }
  const core = layer === 'core';
  const open = core ? `${a}with ${isAsync ? 'async' : 'sync'}_engine.connect() as conn:` : `${a}with ${isAsync ? 'Async' : 'Sync'}Session() as session:`;
  const target = core ? 'conn' : 'session';
  return [
    open,
    ...(sleep ? [`    ${w}${target}.execute(${hold})`] : []),
    `    result = ${w}${target}.execute(${core ? 'CORE_POSTS_STMT' : 'ORM_POSTS_STMT'})`,
    `    rows = result.${core ? 'mappings()' : 'scalars()'}.all()${core ? '' : '  # 200 個 ORM 物件'}`,
  ];
}

export function handlerLines(config) {
  if (config.load.profile === 'healthz') {
    return ['# app/main.py', '@app.get("/healthz")', 'async def healthz():', '    return {"status": "ok"}  # 不碰資料庫', '', `# uvicorn --workers ${config.server.workers}`];
  }
  const { kind, program } = config.endpoint;
  const isAsync = kind === 'async';
  const types = new Set(program.map((b) => b.type));
  const body = program.flatMap((block) => {
    switch (block.type) {
      case 'awaitIO':
        return [`await asyncio.sleep(${seconds(block.ms)})`];
      case 'blockingIO':
        return [`time.sleep(${seconds(block.ms)})${isAsync ? '  # 卡住 event loop' : '  # 佔住一條 thread'}`];
      case 'cpu':
        return [block.ms === FIB_30_MS ? `fib(30)  # 約 ${block.ms} ms 的純 CPU，沒有 await` : `burn_cpu(ms=${block.ms})  # 純 CPU，沒有 await`];
      default:
        return dbLines(block, config.server.layer, isAsync);
    }
  });
  const imports = [types.has('awaitIO') && 'import asyncio', types.has('blockingIO') && 'import time'].filter(Boolean);
  return [
    `# 跑在 ${isAsync ? 'event loop（1 條 thread）' : 'threadpool'}`,
    ...imports,
    ...(imports.length > 0 ? [''] : []),
    '@router.get("/posts")',
    `${isAsync ? 'async def' : 'def'} posts():`,
    ...body.map((line) => `    ${line}`),
    `    return ${types.has('db') ? 'rows' : '{"status": "ok"}'}`,
    '',
    '# 環境變數',
    `# DB_POOL_SIZE=${config.pool.size}`,
    `# THREADPOOL_SIZE=${config.server.threadpool}`,
    `# uvicorn --workers ${config.server.workers}`,
  ];
}

registerMirror({ id: 'handler', label: '端點程式碼', order: 10, lang: 'python', when: () => true, lines: handlerLines });
