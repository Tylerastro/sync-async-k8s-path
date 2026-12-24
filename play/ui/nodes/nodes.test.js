/** The models of the single container against real snapshots of the simulator: what they say has to be what it computed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, mergeConfig } from '../../sim/index.js';
import { LEVELS } from '../canvas/gauge.js';
import { createView } from '../canvas/view.js';
import { nodeKinds } from '../registry.js';
import { Runner } from '../runner.js';
import './app.js';
import './database.js';
import { trendOf } from './locust.js';
import { lately } from './lately.js';
import { idlePoolOf, loopState, poolOf } from './process-model.js';
import { memoryState } from './resources.js';

/** Free build with `patch`, and the same steps as the canvas takes for every frame. */
function play(patch, { maxRequests = 1500 } = {}) {
  const { config } = mergeConfig(defaultConfig(), patch);
  const runner = new Runner({ config });
  const view = createView({ session: { state: null } });
  const state = { mode: 'sandbox', topology: 'compose', mission: null, seconds: null, config, phase: 'running' };
  view.session.state = state;
  const see = () => {
    view.set(state);
    const { snapshot, buckets } = runner.frame({ since: 0, maxRequests });
    view.see(snapshot, buckets.at(-1) ?? null, buckets.at(-2) ?? null);
    view.time = runner.sim.now;
    view.dt = 0.016;
    view.moving = true;
    return view;
  };
  see();
  return {
    view,
    sim: runner.sim,
    run(seconds, step = 250) {
      for (let ms = 0; ms < seconds * 1000; ms += step) {
        runner.advance(step);
        see();
      }
      return view;
    },
    trigger(action) {
      runner.sim.trigger(action);
      return see();
    },
  };
}

const kinds = () => ['locust', 'app', 'database'].map((id) => nodeKinds.get(id));

/** Everything a kind is asked for in one frame. */
function look(view) {
  const seen = {};
  for (const kind of kinds()) {
    const [node] = kind.instances(view);
    if (!node) continue;
    const full = { ...node, kind, x: 0, y: 0 };
    const figures = kind.figures(view, full);
    const texts = [kind.chip(view, full), ...figures, ...figures.flatMap((figure) => (figure.gauge ? [figure.gauge] : [])), ...(kind.actions?.(view, full) ?? [])];
    for (const text of texts) for (const value of Object.values(text)) if (typeof value === 'string') assert.doesNotMatch(value, /NaN|undefined|Infinity|null/, `${kind.id}: ${value}`);
    for (const { share } of texts) if (share !== undefined) assert.ok(share >= 0 && Number.isFinite(share), `${kind.id}: share ${share}`);
    const blocks = figures.filter((figure) => figure.gauge);
    for (const { label, gauge } of blocks) assert.ok(LEVELS.includes(gauge.level) && typeof gauge.value === 'string' && gauge.value !== '', `${kind.id}: the block of ${label}`);
    assert.ok(blocks.length > 0, `${kind.id} has no block`);
    assert.equal(new Set(blocks.map((figure) => figure.label)).size, blocks.length, `${kind.id}: a block twice`);
    seen[kind.id] = { chip: kind.chip(view, full), figures, blocks: new Map(blocks.map((figure) => [figure.label, figure.gauge])), actions: kind.actions?.(view, full) ?? [], about: typeof kind.about === 'function' ? kind.about(view, full) : kind.about };
  }
  return seen;
}

/** wait_time = constant(0): everybody always has a request on its way. */
const eager = (users) => ({ users, waitMin: 0, waitMax: 0 });
const processOf = (view) => view.topo.containers[0].processes[0];

test('memory runs over into swap', () => {
  assert.equal(memoryState({ memoryDemandMiB: 90, memoryLimitMiB: 256 }, 256).status, 'ok');
  assert.equal(memoryState({ memoryDemandMiB: 230, memoryLimitMiB: 256 }, 256).status, 'high');
  const over = memoryState({ memoryDemandMiB: 384, memoryLimitMiB: 256 }, 256);
  assert.deepEqual([over.status, over.share, over.swapShare, over.tone], ['over', 1, 0.5, 'red']);
  assert.equal(memoryState({ memoryDemandMiB: 300, memoryLimitMiB: 256 }, 0).swapShare, 0);
});

test('a counter that rose is news only for a moment', () => {
  const view = createView({ session: {} });
  const at = (t, count) => {
    view.snapshot = { t };
    view.time = t;
    return lately(view, 'refused', count);
  };
  assert.deepEqual([at(0, 0), at(100, 3), at(2000, 3), at(9000, 3), at(9100, 4), at(20, 0)], [false, true, true, false, true, false]);
});

test('a3: the loop stops, everything queues behind it, and the CPU has nothing to do', () => {
  const { run } = play({ endpoint: { kind: 'async', program: [{ type: 'blockingIO', ms: 1000 }] }, load: eager(20), probe: { enabled: true } });
  const view = run(6);
  assert.equal(loopState(view, processOf(view)), 'blocked');
  const { app } = look(view);
  const loop = app.blocks.get('event loop');
  assert.equal(loop.level, 'full');
  assert.match(`${loop.value} ${loop.more}`, /卡住/);
  assert.match(loop.more, /秒$/, 'for how long');
  assert.equal(app.chip.status, 'bad');
  assert.notEqual(app.blocks.get('CPU').level, 'full');
});

test('a5: requests wait for a connection of the pool, and its block says how many', () => {
  const { run } = play({ endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 50 }] }, load: eager(200), pool: { size: 10 } });
  const view = run(6);
  const pool = poolOf(view, processOf(view));
  const block = look(view).app.blocks.get('連線池');
  assert.ok(pool.waiting > 100);
  assert.deepEqual([block.value, block.more, block.level], ['100%', `${pool.inUse} / 10，排隊 ${pool.waiting}`, 'full']);
});

test('no block is red while nothing is wrong, and only the part that is in trouble is', () => {
  const red = (view) => Object.entries(look(view)).flatMap(([id, { blocks }]) => [...blocks].filter(([, gauge]) => gauge.level === 'full').map(([label]) => `${id} ${label}`));
  const calm = play({ endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 20 }] }, load: { users: 20, waitMin: 1, waitMax: 2 }, pool: { size: 20 } });
  assert.deepEqual(red(calm.view), []);
  calm.run(2);
  for (let i = 0; i < 20; i++) assert.deepEqual(red(calm.run(0.2)), []);
  assert.deepEqual(red(play({ endpoint: { kind: 'async', program: [{ type: 'blockingIO', ms: 1000 }] }, load: eager(20) }).run(6)), ['app event loop']);
  assert.deepEqual(red(play({ endpoint: { kind: 'sync', program: [{ type: 'blockingIO', ms: 1000 }] }, load: eager(100) }).run(6)), ['app threadpool']);
  assert.deepEqual(red(play({ endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 50 }] }, load: eager(200), pool: { size: 10 } }).run(6)), ['app 連線池']);
});

test('Locust says how many users wait for an answer, before the start too', () => {
  const lab = play({ endpoint: { kind: 'async', program: [{ type: 'awaitIO', ms: 200 }] }, load: { users: 50, waitMin: 1, waitMax: 2, spawnRate: 50 } });
  assert.deepEqual(look(lab.view).locust.blocks.get('等回應'), { value: '0', more: '', level: 'off' });
  const { waiting, thinking } = lab.run(6).topo.attacker;
  assert.ok(waiting > 0 && thinking > 0);
  assert.deepEqual(look(lab.view).locust.blocks.get('等回應'), { value: `${waiting}`, more: `間隔中 ${thinking}`, level: 'ok' });
  assert.deepEqual([...look(lab.view).locust.blocks.keys()], ['等回應', '自己的 CPU']);
  assert.deepEqual([...look(play({}).view).locust.blocks.keys()], ['等回應', '自己的 CPU'], 'in the same order before the start');
});

test('every engine has a pool of its own, and the idle one is not the one in use', () => {
  for (const kind of ['sync', 'async']) {
    const view = play({ endpoint: { kind } }).run(2);
    const process = processOf(view);
    assert.equal(poolOf(view, process).kind, kind);
    if (process.pools.length > 1) assert.notEqual(idlePoolOf(view, process), poolOf(view, process));
  }
});

test('a8: Locust grows along the curve, then the container is killed for its memory', () => {
  const { run } = play({ endpoint: { kind: 'sync' }, load: { mode: 'curve', curve: [{ t: 0, users: 0 }, { t: 20, users: 4000 }, { t: 60, users: 5000 }], waitMin: 1, waitMax: 3 } });
  const view = run(6, 500);
  assert.ok(trendOf(view) > 0);
  assert.match(look(view).locust.chip.figure, /↗/);
  run(50, 500);
  assert.equal(view.topo.containers[0].exitReason, 'oom');
  const { app, locust } = look(view);
  assert.equal(app.chip.status, 'bad');
  assert.match(app.chip.figure, /記憶體用完/);
  assert.equal(locust.chip.status, 'bad');
  assert.match(locust.chip.note, /失敗/);
});

test('users come second by second, and a run that was computed to its end shows no trend', () => {
  const { run, view } = play({ load: { ...eager(100), spawnRate: 20 } });
  run(3);
  assert.ok(Math.abs(trendOf(view) - 20) < 5, `${trendOf(view)}`);
  run(20, 20000); // 跑完: everything in one frame
  assert.equal(trendOf(view), 0);
  run(1);
  view.session.state.phase = 'done';
  assert.equal(trendOf(view), 0);
});

test('kill, start again, and a pool larger than PostgreSQL allows', () => {
  const lab = play({ load: { users: 50 } });
  lab.run(3);
  assert.deepEqual(look(lab.view).app.actions.map((action) => action.id), ['inject-block', 'restart', 'kill']);
  lab.trigger({ type: 'kill' });
  lab.run(1);
  assert.equal(look(lab.view).app.chip.status, 'bad');
  assert.ok(!look(lab.view).app.actions.some((action) => action.id === 'kill'), 'it cannot be killed twice');
  lab.trigger({ type: 'restart' });
  lab.run(6);
  assert.equal(lab.view.topo.containers[0].state, 'running');
  look(lab.view);
  const full = play({ pool: { size: 100 }, server: { workers: 3 }, db: { maxConnections: 100 } });
  const { app, database } = look(full.run(2));
  assert.equal(full.view.topo.containers[0].exitReason, 'startup_failed');
  assert.equal(app.chip.status, 'bad');
  assert.equal(database.chip.status, 'bad');
});

test('all shapes of the container have their texts, before, during and after a run', () => {
  for (const patch of [
    {}, { server: { workers: 4 }, pool: { size: 10 } }, { server: { cpuLimit: 0.5 } }, { endpoint: { program: [] } }, { server: { threadpool: 200 }, endpoint: { kind: 'sync' } },
    { load: eager(1000), pool: { size: 5, maxOverflow: 10 } }, { endpoint: { program: [{ type: 'awaitIO', ms: 1000 }] }, load: eager(300) },
  ]) {
    const lab = play(patch);
    look(lab.view);
    lab.run(2);
    lab.trigger({ type: 'inject', block: { type: 'blockingIO', ms: 1000 } });
    look(lab.run(0.5));
  }
});
