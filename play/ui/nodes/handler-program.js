/** Editing the endpoint: a kind ('async' | 'sync') and a list of blocks. Everything goes through the session. DOM-free. */
import { BLOCK_TYPES } from '../../sim/index.js';
import { formatNumber } from '../format.js';

export const MAX_BLOCKS = 12;
export const KINDS = Object.freeze({
  async: { title: 'async def', where: '跑在 event loop' },
  sync: { title: 'def', where: '跑在 threadpool' },
});

/** What the palette and the banner call a block: one name for one thing. */
export const BLOCK_NAMES = Object.freeze({ awaitIO: 'await I/O', blockingIO: 'time.sleep', cpu: 'CPU 計算', db: 'DB 查詢' });

/** A palette item as a block of the program. */
export function newBlock(item) {
  const spec = BLOCK_TYPES[item.type];
  return { type: item.type, [spec.field]: item[spec.field] ?? spec.default };
}

export const blockTime = (item) => `${formatNumber(newBlock(item)[BLOCK_TYPES[item.type].field])} ms`;

export function writeProgram(session, kind, program) {
  if (program.length > MAX_BLOCKS) {
    session.notify(`一個端點最多放 ${MAX_BLOCKS} 個積木。`, 'bad');
    return false;
  }
  return session.patch({ endpoint: { kind, program } });
}

const endpoint = (session) => session.state.config.endpoint;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where a block goes that is only clicked or dropped on the app: at the end. Except in a round whose handler already has as
 * many blocks as it needs: there it takes the place of the first one that is not wanted, or adding would lead nowhere.
 */
function placeFor(session) {
  const { program } = endpoint(session);
  const goal = session.target?.()?.endpoint.program;
  if (!goal || program.length === 0 || program.length < goal.length) return { index: program.length, replace: false };
  const at = program.findIndex((block) => !goal.some((wanted) => same(wanted, block)));
  return { index: at === -1 ? program.length - 1 : at, replace: true };
}

/** The same in words. */
export function describeAdd(session, item) {
  const { program } = endpoint(session);
  const { index, replace } = placeFor(session);
  if (program.length === 0) return '放進端點';
  return replace ? `${BLOCK_TYPES[item.type].label} 換掉 ${BLOCK_TYPES[program[index].type].label}` : '加在端點的最後面';
}

export function addBlock(session, item) {
  const { kind, program } = endpoint(session);
  const { index, replace } = placeFor(session);
  const text = describeAdd(session, item);
  const done = writeProgram(session, kind, program.toSpliced(index, replace ? 1 : 0, newBlock(item)));
  if (done && replace) session.notify(`${text}。`);
  return done;
}

/** Blocks a round does not want while it has all it does want: their places in the handler. */
export function surplusBlocks(session) {
  const { program } = endpoint(session);
  const goal = session.target?.()?.endpoint.program;
  if (!goal || program.length <= goal.length) return [];
  const left = [...goal];
  const over = program.flatMap((block, i) => {
    const at = left.findIndex((wanted) => same(wanted, block));
    if (at === -1) return [i];
    left.splice(at, 1);
    return [];
  });
  return left.length === 0 ? over : [];
}

export const removeBlock = (session, index) => writeProgram(session, endpoint(session).kind, endpoint(session).program.filter((_, i) => i !== index));

export function moveBlock(session, from, to) {
  const { kind, program } = endpoint(session);
  const next = [...program];
  next.splice(to, 0, ...next.splice(from, 1));
  return writeProgram(session, kind, next);
}

/**
 * What a drop does. `spot` is where in the current handler: { index, on } with `on` = on top of block `index`, otherwise
 * before it. Lane `kind` may be the other one.
 * Returns { action, index }:
 *   'rewrite'  the other lane: a new block becomes the whole handler, a block of the handler takes all of it along
 *   'replace'  a new block on top of another takes its place
 *   'insert'   goes in before block `index`
 *   'none'     a block of the handler dropped where it already is
 *   'refuse'   `await` in a `def`: the session says so when it is tried anyway
 */
export function planDrop({ kind: current, program }, kind, payload, spot) {
  const types = payload.kind === 'new-block' ? [payload.item.type] : program.map((block) => block.type);
  if (kind === 'sync' && types.includes('awaitIO')) return { action: 'refuse' };
  if (kind !== current) return { action: 'rewrite' };
  if (program.length === 0) return { action: 'insert', index: 0 };
  const fresh = payload.kind === 'new-block';
  if (fresh && spot.on) return { action: 'replace', index: spot.index };
  if (!fresh && (spot.index === payload.index || spot.index === payload.index + 1)) return { action: 'none' };
  return { action: 'insert', index: spot.index };
}

/** The plan in words, shown at the pointer before the learner lets go. */
export function describeDrop({ program }, kind, payload, { action, index }) {
  if (action === 'none') return '';
  if (action === 'refuse') return 'def 裡不能寫 await';
  if (action === 'rewrite') return payload.kind === 'new-block' ? `改寫成 ${KINDS[kind].title}，只留這個積木` : `整個端點改成 ${KINDS[kind].title}`;
  if (action === 'replace') return `替換 ${BLOCK_TYPES[program[index].type].label}`;
  if (program.length === 0) return '放進端點';
  if (index === 0) return '插在最前面';
  return index === program.length ? '加在最後面' : `插在第 ${index} 個後面`;
}

export function applyDrop(session, kind, payload, { action, index }) {
  const { program } = endpoint(session);
  if (action === 'none') return true;
  if (payload.kind === 'endpoint-block') {
    if (action === 'rewrite' || action === 'refuse') return writeProgram(session, kind, program);
    return moveBlock(session, payload.index, index > payload.index ? index - 1 : index);
  }
  const block = newBlock(payload.item);
  if (action === 'rewrite' || action === 'refuse') return writeProgram(session, kind, [block]);
  return writeProgram(session, kind, program.toSpliced(index, action === 'replace' ? 1 : 0, block));
}
