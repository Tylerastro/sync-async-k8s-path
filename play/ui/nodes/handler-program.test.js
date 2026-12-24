import test from 'node:test';
import assert from 'node:assert/strict';
import { addBlock, applyDrop, describeAdd, describeDrop, MAX_BLOCKS, newBlock, planDrop, surplusBlocks, writeProgram } from './handler-program.js';

const DB = { type: 'db', holdMs: 20 };
const CPU = { type: 'cpu', ms: 5 };
const AWAIT = { type: 'awaitIO', ms: 100 };
const fresh = (item) => ({ kind: 'new-block', item });
const own = (index) => ({ kind: 'endpoint-block', index });

/** Drops on a handler and returns the handler afterwards plus what the learner was told before letting go. */
function drop(endpoint, kind, payload, spot = {}) {
  const session = {
    state: { config: { endpoint } },
    said: [],
    patch(patch) { this.state.config.endpoint = { ...this.state.config.endpoint, ...patch.endpoint }; return true; },
    notify(text) { this.said.push(text); },
  };
  const plan = planDrop(endpoint, kind, payload, spot);
  const preview = describeDrop(endpoint, kind, payload, plan);
  const ok = applyDrop(session, kind, payload, plan);
  const { kind: now, program } = session.state.config.endpoint;
  return { action: plan.action, preview, ok, now, types: program.map((b) => b.type), program, said: session.said };
}

/** A session in a round that wants the program `goal`, or in free build without one. */
function round(program, goal = null) {
  return {
    state: { config: { endpoint: { kind: 'async', program } } },
    target: () => (goal ? { endpoint: { kind: 'async', program: goal } } : null),
    patch(patch) { Object.assign(this.state.config.endpoint, patch.endpoint); return true; },
    notify(text) { this.said = text; },
    get types() { return this.state.config.endpoint.program.map((b) => b.type); },
  };
}

test('a click adds a block, but in a round with enough of them it takes the place of the wrong one', () => {
  const free = round([DB]);
  assert.equal(describeAdd(free, { type: 'cpu' }), '加在端點的最後面');
  addBlock(free, { type: 'cpu' });
  assert.deepEqual(free.types, ['db', 'cpu']);

  const single = round([AWAIT], [{ type: 'blockingIO', ms: 1000 }]);
  assert.match(describeAdd(single, { type: 'blockingIO' }), /^time\.sleep 換掉 await/);
  addBlock(single, { type: 'blockingIO', ms: 1000 });
  assert.deepEqual(single.types, ['blockingIO']);
  assert.match(single.said, /換掉/);
  addBlock(single, { type: 'blockingIO', ms: 1000 }); // twice does no harm
  assert.deepEqual(single.types, ['blockingIO']);

  const both = round([DB, AWAIT], [DB, CPU]);
  addBlock(both, CPU);
  assert.deepEqual(both.types, ['db', 'cpu'], 'the one that was right stays');
  const more = round([DB], [DB, CPU]);
  addBlock(more, CPU);
  assert.deepEqual(more.types, ['db', 'cpu'], 'one is missing: nothing to replace');
});

test('blocks a round has too many of are known by their place', () => {
  assert.deepEqual(surplusBlocks(round([AWAIT, DB], [DB])), [0]);
  assert.deepEqual(surplusBlocks(round([DB, DB], [DB])), [1]);
  assert.deepEqual(surplusBlocks(round([AWAIT, CPU], [DB])), [], 'the wanted one is not there yet');
  assert.deepEqual(surplusBlocks(round([DB], [DB])), []);
  assert.deepEqual(surplusBlocks(round([DB, CPU])), []);
});

test('a new block goes between, or takes the place of the one it lands on', () => {
  const handler = { kind: 'async', program: [DB, CPU] };
  assert.deepEqual(drop(handler, 'async', fresh({ type: 'awaitIO' }), { index: 1, on: false }).types, ['db', 'awaitIO', 'cpu']);
  const replaced = drop(handler, 'async', fresh({ type: 'awaitIO' }), { index: 1, on: true });
  assert.deepEqual([replaced.action, replaced.types], ['replace', ['db', 'awaitIO']]);
  assert.match(replaced.preview, /替換/);
});

test('a block of the handler changes places, both ways', () => {
  const handler = { kind: 'async', program: [DB, CPU, AWAIT] };
  assert.deepEqual(drop(handler, 'async', own(0), { index: 3 }).types, ['cpu', 'awaitIO', 'db']);
  assert.deepEqual(drop(handler, 'async', own(2), { index: 0 }).types, ['awaitIO', 'db', 'cpu']);
  const nowhere = drop(handler, 'async', own(1), { index: 2 });
  assert.deepEqual([nowhere.action, nowhere.preview, nowhere.types], ['none', '', ['db', 'cpu', 'awaitIO']]);
});

test('the other lane rewrites the handler: alone with a new block, as a whole with one of its own', () => {
  const handler = { kind: 'async', program: [DB, CPU] };
  const alone = drop(handler, 'sync', fresh({ type: 'blockingIO', ms: 1000 }));
  assert.deepEqual([alone.now, alone.program], ['sync', [{ type: 'blockingIO', ms: 1000 }]]);
  const whole = drop(handler, 'sync', own(0));
  assert.deepEqual([whole.now, whole.types], ['sync', ['db', 'cpu']]);
  assert.notEqual(alone.preview, whole.preview);
});

test('await is announced as impossible in a def, whichever way it gets there', () => {
  assert.equal(drop({ kind: 'async', program: [DB] }, 'sync', fresh({ type: 'awaitIO' })).action, 'refuse');
  assert.equal(drop({ kind: 'async', program: [DB, AWAIT] }, 'sync', own(0)).action, 'refuse');
  assert.equal(drop({ kind: 'sync', program: [AWAIT] }, 'async', own(0)).action, 'rewrite');
});

test('a handler has room for a limited number of blocks and says so', () => {
  const full = { kind: 'async', program: Array.from({ length: MAX_BLOCKS }, () => CPU) };
  const { ok, types, said } = drop(full, 'async', fresh({ type: 'db' }), { index: 0 });
  assert.deepEqual([ok, types.length, said.length], [false, MAX_BLOCKS, 1]);
  assert.equal(writeProgram({ state: { config: { endpoint: full } }, patch: () => true }, 'async', full.program), true);
});

test('a palette item carries its own time, or the default', () => {
  assert.deepEqual(newBlock({ type: 'awaitIO', ms: 1000 }), { type: 'awaitIO', ms: 1000 });
  assert.equal(typeof newBlock({ type: 'db' }).holdMs, 'number');
});
