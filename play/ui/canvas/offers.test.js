import test from 'node:test';
import assert from 'node:assert/strict';
import { MISSIONS } from '../../missions/index.js';
import { connectionBudget } from '../../sim/k8s/index.js';
import { initialState, Session } from '../session.js';
import { sandboxStart } from '../share.js';
import { createStore } from '../store.js';
import { containerBudget } from '../nodes/budget.js';
import { blocksOffered, mayChange, mayTrigger, nextAction, patchAnywhere, switchEnvironment } from './offers.js';

/** A session whose engine does nothing: these tests are about settings, not about results. */
function setup(open) {
  const store = createStore(initialState);
  const engine = new Proxy({}, { get: () => () => {} });
  const session = new Session({ store, engine, missions: MISSIONS, storage: { getItem: () => null, setItem() {} } });
  open(session);
  return session;
}

test('free build offers everything', () => {
  const { state } = setup((s) => s.openSandbox());
  assert.ok(mayChange(state, 'load.users') && mayChange(state, 'hpa.enabled') && mayTrigger(state, 'restart'));
  assert.equal(blocksOffered(state).length, 4);
});

test('a mission offers what it is about, and always what one of its rounds asks for', () => {
  for (const mission of MISSIONS) {
    const { state } = setup((s) => s.openMission(mission.id));
    for (const run of mission.runs) {
      for (const key of run.learner) assert.ok(mayChange(state, key), `${mission.id}: ${key} is asked for but not offered`);
      if (run.learner.includes('endpoint.program') && mission.palette?.length !== 0) assert.ok(blocksOffered(state)?.length > 0, `${mission.id}: no blocks`);
    }
    const untouched = state.knobs.find(({ key }) => !mission.focus.includes(key) && !mission.runs.some((run) => run.learner.includes(key)));
    if (untouched) assert.ok(!mayChange(state, untouched.key), `${mission.id}: ${untouched.key}`);
  }
});

test('the step a mission waits for can be done from the canvas', () => {
  for (const mission of MISSIONS) {
    const { state } = setup((s) => s.openMission(mission.id));
    mission.runs.forEach((run, runIndex) => {
      const step = run.timeline.find((item) => item.learner && item.action);
      const waiting = { ...state, runIndex, phase: 'waiting' };
      assert.equal(nextAction(waiting), step?.action.type ?? null);
      if (step) assert.ok(mayTrigger(waiting, step.action.type), `${mission.id}: ${step.action.type}`);
    });
  }
});

test('a Kubernetes item in the single container takes the learner\'s own settings along, and only those', () => {
  const session = setup((s) => s.openSandbox());
  const before = session.state.config;
  session.set('load.users', 350);
  session.set('endpoint.program', [{ type: 'cpu', ms: 30 }]);
  assert.ok(patchAnywhere(session, { pgbouncer: { enabled: true } }));
  const { topology, config, notice } = session.state;
  assert.equal(topology, 'k8s');
  assert.equal(config.pgbouncer.enabled, true);
  assert.equal(config.load.users, 350);
  assert.deepEqual(config.endpoint.program, [{ type: 'cpu', ms: 30 }]);
  const start = sandboxStart('k8s');
  assert.notEqual(start.server.cpuLimit, before.server.cpuLimit);
  assert.equal(config.server.cpuLimit, start.server.cpuLimit, 'never touched, so the Pod keeps its own');
  assert.match(notice.text, /已換到 Kubernetes，重新開始計時。跟著改的：.*CPU 上限從 2 核改成 1 核/);
  assert.doesNotMatch(notice.text, /pool_size/, 'it did not change');
});

test('what the learner built stays when the environment changes: workers, CPU, memory, handler, and back again', () => {
  const session = setup((s) => s.openSandbox());
  session.set('server.workers', 3);
  session.set('server.cpuLimit', 2.5);
  session.set('memory.limitMiB', 512);
  session.set('endpoint.program', [{ type: 'db', holdMs: 50 }]);
  assert.ok(patchAnywhere(session, { k8s: { replicas: 2 } }));
  const { config, notice } = session.state;
  assert.deepEqual([config.server.workers, config.server.cpuLimit, config.memory.limitMiB, config.k8s.replicas], [3, 2.5, 512, 2]);
  assert.deepEqual(config.endpoint.program, [{ type: 'db', holdMs: 50 }]);
  // Three workers in every Pod: the usual pool would not leave room for a single rollout.
  assert.ok(connectionBudget(config).fits && !connectionBudget({ ...config, pool: { ...config.pool, size: config.pool.size + 1 } }).fits, `pool ${config.pool.size}`);
  assert.match(notice.text, new RegExp(`pool_size 從 20 條改成 ${config.pool.size} 條`));

  switchEnvironment(session, 'compose');
  assert.equal(session.state.topology, 'compose');
  assert.deepEqual([session.state.config.server.workers, session.state.config.memory.limitMiB], [3, 512]);
  assert.deepEqual(session.state.config.endpoint.program, [{ type: 'db', holdMs: 50 }]);
});

test('free build has room for more workers, as its card suggests', () => {
  for (const workers of [1, 2, 3, 4]) {
    const config = sandboxStart('compose');
    assert.ok(containerBudget({ ...config, server: { ...config.server, workers } }).fits, `${workers}`);
  }
});

test('a mission never switches the environment', () => {
  const session = setup((s) => s.openMission('a1'));
  assert.equal(patchAnywhere(session, { hpa: { enabled: true } }), false);
  assert.equal(session.state.topology, 'compose');
});
