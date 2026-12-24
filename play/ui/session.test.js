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
  skip() { this.runner.advance(Infinity); this._send(); }
  apply(patch) { this.runner.sim.apply(patch); this._send(); }
  trigger(action) { this.runner.sim.trigger(action); this._send(); }
  perform() { this.runner.perform(); this._send(); }
}

function setup(missions = MISSIONS, stored = {}, options = {}) {
  const store = createStore(initialState);
  const engine = new LocalEngine();
  const storage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  return { store, engine, stored, session: new Session({ store, engine, missions, storage, ...options }) };
}

/** As the page has it: after 6 s of watching, the rest of a round is computed. The speed is 2x. */
const watching = () => setup(MISSIONS, {}, { watchMs: 6000 });

describe('session', () => {
  it('runs a mission as soon as it is open: nothing is asked first', () => {
    const { session, store } = setup();
    session.openMission('a6');
    session.play();
    assert.deepEqual([store.get().phase, store.get().notice, store.get().tainted], ['running', null, false]);
  });

  it('repeats the round that has just ended, not the next one, and keeps what comes next', () => {
    const { session, store } = setup();
    session.openMission('a3');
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
      assert.equal(store.get().revealed.outcome, mission.answer);
      assert.ok(store.get().revealed.claims.every((c) => c.ok));
      assert.deepEqual(JSON.parse(stored['play.progress.v1'])[mission.id], { done: true });
    }
  });

  it('lets the learner find the repair of a diagnosis: a dead end says why, any setup that reaches the goal counts', () => {
    const { session, store, engine } = setup();
    session.openMission('dx1');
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
    assert.deepEqual([store.get().revealed.outcome, store.get().revealed.claims.every((c) => c.ok)], ['pool', true]);
  });

  it('does not record a run that was touched on the way or set up differently', () => {
    const { session, store, engine } = setup();
    session.openMission('a6');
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

  it('shows the first seconds of a round and computes the rest', () => {
    const { session, store, engine } = watching();
    session.openMission('a3');
    session.play();
    assert.equal(store.get().skipAt, 12000);
    engine.tick(5000);
    engine.tick(5000);
    assert.deepEqual([store.get().phase, store.get().finishing, store.get().skipAt], ['running', false, 12000]);
    engine.tick(2000);
    assert.deepEqual([store.get().phase, store.get().t, store.get().finishing, store.get().skipAt], ['done', 30000, false, null]);
    assert.equal(store.get().lastRun.recorded, true);

    const whole = setup();
    whole.session.openMission('a3');
    whole.session.finish();
    assert.deepEqual(store.get().results, whole.store.get().results, 'the same figures as a round that was watched to its end');
  });

  it('counts the seconds of the learner, not of the simulation', () => {
    const { session, store, engine } = watching();
    session.openMission('a3');
    session.setSpeed(1);
    session.play();
    engine.tick(3000);
    assert.equal(store.get().skipAt, 6000);
    session.pause();
    session.setSpeed(5);
    session.play();
    engine.tick(1000);
    assert.deepEqual([store.get().phase, store.get().skipAt], ['running', 4000 + 2800 * 5]);
    engine.tick(14000);
    assert.equal(store.get().phase, 'done');
  });

  it('leaves a round alone that the learner changes on the way', () => {
    const { session, store, engine } = watching();
    session.openMission('a6');
    session.play();
    engine.tick(2000);
    session.set('server.threadpool', 123);
    assert.deepEqual([store.get().tainted, store.get().skipAt], [true, null]);
    engine.tick(20000);
    assert.equal(store.get().phase, 'running');
  });

  it('plays a round to its end for whoever asks, and only that round', () => {
    const { session, store, engine } = watching();
    session.openMission('a6');
    session.play();
    engine.tick(2000);
    session.watchAll();
    assert.equal(store.get().skipAt, null);
    engine.tick(20000);
    assert.deepEqual([store.get().phase, store.get().tainted], ['running', false]);
    engine.tick(20000);
    assert.deepEqual([store.get().phase, store.get().lastRun.recorded], ['done', true]);
    session.applyTarget();
    session.play();
    assert.deepEqual([store.get().phase, store.get().tainted, store.get().skipAt], ['running', false, 12000]);
  });

  it('stops where the learner has a step of their own, and goes on from there', () => {
    const { session, store, engine } = watching();
    session.openMission('b4');
    session.play();
    engine.tick(12000);
    assert.deepEqual([store.get().phase, store.get().t, store.get().finishing, store.get().skipAt], ['waiting', 30000, false, null]);
    assert.match(store.get().prompt, /換版/);
    session.doPrompt();
    assert.deepEqual([store.get().phase, store.get().skipAt], ['running', 42000]);
    engine.tick(12000);
    assert.deepEqual([store.get().phase, store.get().t, store.get().lastRun.recorded], ['done', 120000, true]);
  });

  it('never ends the free build', () => {
    const { session, store, engine } = watching();
    session.openSandbox();
    session.play();
    engine.tick(60000);
    assert.deepEqual([store.get().phase, store.get().skipAt], ['running', null]);
  });
});
