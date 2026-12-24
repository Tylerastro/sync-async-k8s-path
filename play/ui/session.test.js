import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MISSIONS } from '../missions/index.js';
import { defineMission } from '../missions/define.js';
import { Runner } from './runner.js';
import { initialState, Session } from './session.js';
import { createStore } from './store.js';

/** Engine interface on top of a synchronous Runner. */
class LocalEngine {
  frames = [];
  onFrame(fn) { this.emit = fn; }
  onError() {}
  _send() { this.emit(this.runner.frame({ since: -1 })); }
  init(run) { this.runner = new Runner(run); this._send(); }
  play() {}
  pause() {}
  tick(ms) { this.runner.advance(ms); this._send(); }
  finish() { this.runner.advance(Infinity, { auto: true }); this._send(); }
  apply(patch) { this.runner.sim.apply(patch); this._send(); }
  trigger(action) { this.runner.sim.trigger(action); this._send(); }
  perform() { this.runner.perform(); this._send(); }
}

function setup(missions = MISSIONS, stored = {}) {
  const store = createStore(initialState);
  const engine = new LocalEngine();
  const storage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  return { store, engine, stored, session: new Session({ store, engine, missions, storage }) };
}

describe('session', () => {
  it('will not run a mission before the learner predicts', () => {
    const { session, store } = setup();
    session.openMission('a6');
    session.play();
    assert.equal(store.get().phase, 'idle');
    assert.equal(store.get().notice.tone, 'ask');
    session.predict('b');
    session.play();
    assert.equal(store.get().phase, 'running');
  });

  it('repeats the round that has just ended, not the next one, and keeps what comes next', () => {
    const { session, store } = setup();
    session.openMission('a3');
    session.predict('b');
    session.finish();
    assert.deepEqual([store.get().phase, store.get().runIndex], ['done', 1]);
    session.again();
    const [first] = store.get().mission.runs;
    assert.deepEqual([store.get().phase, store.get().runIndex, store.get().tainted], ['running', 0, false]);
    assert.equal(session.remaining().length, 0);
    session.finish();
    assert.equal(store.get().lastRun.runId, first.id);
    assert.deepEqual([store.get().runIndex, Object.keys(store.get().results).length], [1, 1]);
  });

  it('lists the HPA before the replicas it holds on to', () => {
    const { session, store } = setup();
    session.openMission('c3');
    session.predict('c');
    const { runs } = store.get().mission;
    session.selectRun(1);
    const at = runs.findIndex((run) => run.id === 'fixed4');
    store.set({ runIndex: at });
    assert.deepEqual(session.remaining().map((d) => d.key), ['hpa.enabled', 'k8s.replicas']);
  });

  it('walks every mission to its reveal using only the listed learner knobs', () => {
    for (const mission of MISSIONS) {
      const { session, store, stored } = setup();
      session.openMission(mission.id);
      session.predict(mission.answer);
      mission.runs.forEach((run, i) => {
        if (run.free) { // nothing says what to change, and nothing counts until the goal is reached
          assert.deepEqual([session.remaining(), session.target()], [[], null], `${mission.id}/${run.id} gives the repair away`);
          session.finish();
          assert.ok(!store.get().results[run.id] && store.get().lastRun.attempt.changed.length === 0, `${mission.id}/${run.id}: the system as it is counts as repaired`);
          session.solve();
          session.finish();
          assert.deepEqual([!!store.get().results[run.id], store.get().attempts[run.id].hinted, store.get().attempts[run.id].tries], [true, true, 2], `${mission.id}/${run.id}`);
          return;
        }
        const wrong = session.remaining().map((d) => d.key);
        assert.ok(wrong.every((key) => run.learner.includes(key)), `${mission.id}/${run.id}: ${wrong}`);
        if (i > 0 && run.learner.length > 0) assert.ok(wrong.length > 0, `${mission.id}/${run.id} needs an action`);
        session.applyTarget();
        assert.equal(session.remaining().length, 0);
        session.finish();
        assert.ok(store.get().results[run.id], `${mission.id}/${run.id} recorded`);
      });
      session.reveal();
      assert.equal(store.get().revealed.correct, true);
      assert.ok(store.get().revealed.claims.every((c) => c.ok));
      assert.deepEqual(JSON.parse(stored['play.progress.v1'])[mission.id], { prediction: mission.answer, correct: true });
    }
  });

  it('lets the learner find the repair of a diagnosis: a dead end says why, any setup that reaches the goal counts', () => {
    const { session, store, engine } = setup();
    session.openMission('dx1');
    session.predict('cpu');
    session.finish();
    const base = store.get().config;
    assert.deepEqual([store.get().runIndex, base.pool.size, session.base()], [1, 10, base]);

    session.set('server.threadpool', 160);
    session.finish();
    let { lastRun, attempts, results } = store.get();
    assert.deepEqual([lastRun.recorded, lastRun.attempt.pass, !!results.repair, attempts.repair.tries], [false, false, false, 1]);
    assert.match(lastRun.attempt.why, /threadpool/);
    assert.deepEqual(lastRun.attempt.changed.map((d) => d.key), ['server.threadpool']);
    assert.equal(store.get().config.server.threadpool, 160, 'the learner goes on from the own setup');

    session.set('pool.size', 15); // two knobs at once: no dead end the mission knows
    session.finish();
    assert.deepEqual([store.get().lastRun.attempt.pass, store.get().lastRun.attempt.why, store.get().attempts.repair.tries], [false, null, 2]);

    session.selectRun(1); // back to the system as it was
    assert.deepEqual(store.get().config, base);
    session.set('pool.size', 60); // not the repair the mission has, but one that works
    session.play();
    engine.tick(3000);
    session.set('pool.size', 61);
    session.finish();
    assert.deepEqual([store.get().lastRun.recorded, store.get().lastRun.attempt, store.get().attempts.repair.tries], [false, null, 2], 'a run that was touched is no try');
    session.finish();
    ({ lastRun, attempts, results } = store.get());
    assert.deepEqual([lastRun.recorded, attempts.repair.pass, attempts.repair.hinted, attempts.repair.tries, store.get().runIndex], [true, true, false, 3, 2]);
    assert.ok(results.repair.rps > 200);

    session.again(); // the learner's repair once more, not the round's start
    assert.deepEqual([store.get().runIndex, store.get().config.pool.size, store.get().phase], [1, 61, 'running']);
    session.finish();
    session.reveal();
    assert.deepEqual([store.get().revealed.correct, store.get().revealed.outcome, store.get().revealed.claims.every((c) => c.ok)], [false, 'pool', true]);
  });

  it('does not record a run that was touched on the way or set up differently', () => {
    const { session, store, engine } = setup();
    session.openMission('a6');
    session.predict('b');
    session.play();
    engine.tick(5000);
    session.set('server.threadpool', 80);
    assert.equal(store.get().tainted, true);
    session.finish();
    assert.equal(store.get().phase, 'done');
    assert.equal(store.get().lastRun.recorded, false);
    assert.deepEqual(store.get().results, {});
    assert.equal(engine.runner.sim.config.server.threadpool, 80);
    session.finish(); // still at 80: comparable to nothing
    assert.equal(store.get().lastRun.recorded, false);
    session.applyTarget();
    session.finish();
    assert.equal(store.get().lastRun.recorded, true);
  });

  it('explains invalid values and changes nothing', () => {
    const { session, store } = setup();
    session.openMission('a3');
    const before = store.get().config;
    assert.equal(session.set('endpoint.kind', 'sync'), false); // await inside def
    assert.equal(session.set('load.users', 999999), false);
    assert.equal(store.get().config, before);
    assert.equal(store.get().notice.tone, 'bad');
  });

  it('stops at a learner step, accepts it from the knob itself, and still counts the run', () => {
    const base = MISSIONS.find((m) => m.id === 'a6');
    const run = {
      ...base.runs[0],
      timeline: [
        { t: 5, patch: { server: { threadpool: 160 } }, learner: true, prompt: 'x' },
        { t: 8, action: { type: 'restart' } },
      ],
    };
    const mission = defineMission({ ...base, id: 'step', runs: [run] });
    const { session, store, engine } = setup([mission]);
    session.openMission('step');
    session.predict('a');
    session.play();
    engine.tick(60000);
    assert.equal(store.get().phase, 'waiting');
    assert.equal(store.get().t, 5000);
    session.set('server.threadpool', 160);
    assert.equal(store.get().phase, 'running');
    assert.equal(store.get().config.server.threadpool, 160);
    engine.tick(60000);
    assert.equal(store.get().lastRun.recorded, true);
    session.reset();
    assert.equal(store.get().config.server.threadpool, 40);
  });

  it('survives unreadable saved progress', () => {
    assert.deepEqual(setup(MISSIONS, { 'play.progress.v1': '{oops' }).store.get().progress, {});
  });

  it('the sandbox keeps running and carries knobs over on request', () => {
    const { session, store, engine } = setup();
    session.openMission('a6');
    session.set('server.threadpool', 123);
    session.openSandbox({ keep: true });
    assert.equal(store.get().config.server.threadpool, 123);
    session.play();
    engine.tick(100000);
    assert.equal(store.get().phase, 'running');
    session.set('load.users', 400);
    assert.equal(engine.runner.sim.config.load.users, 400);
  });
});
