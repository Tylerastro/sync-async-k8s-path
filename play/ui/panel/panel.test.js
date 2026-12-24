import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { METRICS } from '../../missions/define.js';
import { MISSIONS, missionById } from '../../missions/index.js';
import '../code-mirror.js';
import { mirrors } from '../registry.js';
import { initialState, Session } from '../session.js';
import { createStore } from '../store.js';
import { knobsFor } from '../topologies.js';
import '../yaml-mirror.js';
import { attemptLines, compareTables, formatMetric, gapsOf, repairOf, roundFigures, signsOf, sourcesOf } from './card-data.js';
import { hasEffect, knobPlan, mirrorsOf, restartNote, startLine } from './inspector-data.js';
import { SourceMemory } from './source-memory.js';
import { roundSummary, shareDone, timeLeft } from './round-summary.js';
import { pointersOf, stepOf } from './steps.js';

const engine = { init() {}, play() {}, pause() {}, finish() {}, apply() {}, trigger() {}, perform() {}, setSpeed() {}, onFrame() {}, onError() {} };

function open(id) {
  const store = createStore(initialState);
  const session = new Session({ store, engine, missions: MISSIONS });
  if (id.startsWith('free:')) {
    session.openSandbox();
    session.setTopology(id.slice(5));
  } else session.openMission(id);
  return { store, session, missions: MISSIONS, state: () => store.get(), step: () => stepOf(store.get(), { session, missions: MISSIONS }) };
}
const groups = new Map([['load', { label: '流量', order: 10 }], ['pool', { label: '連線池', order: 40 }], ['server', { label: '伺服器', order: 30 }]]);
const keysOf = (plan) => plan.sections.flatMap((section) => section.keys);

/** A kind nobody ships: the inspector has to work from what it says about itself. */
const FAKE = { id: 'fake', mirror: 'yaml', runsHandler: true, knobs: ['pool.size', 'endpoint.program', 'pool.size', 'load.users', 'nobody.knows'] };

describe('a diagnosis', () => {
  const finish = (page, result) => page.session._finished(result);
  const resultOf = (rps, extra = {}) => ({ rps, p95Ms: 100, cpuPct: 50, cpuSteadyPct: 50, failures: 0, probe: { requests: 0, failures: 0 }, buckets: [], events: [], ...extra });

  /** A page whose rounds end with a result the test hands in. */
  function at(id) {
    const page = open(id);
    page.session.predict(page.state().mission.answer);
    page.run = (result) => {
      page.session.play();
      finish(page, result);
    };
    return page;
  }

  it('shows what the lab wrote down, with what a number is out of', () => {
    assert.deepEqual(signsOf(missionById('dx1')), [{ label: 'RPS', text: '153' }, { label: 'p95', text: '1,400 ms' }, { label: '靶機 CPU', text: '37 %' }]);
    assert.deepEqual(signsOf(missionById('dx7')).slice(1), [{ label: 'Ready 的 Pod', text: '3 / 4 個' }, { label: 'PostgreSQL 連線', text: '180 / 200 條' }]);
    assert.deepEqual(signsOf(missionById('a5')), []);
  });

  it('asks for the bottleneck first, then for a repair, and does not say which knob', () => {
    const page = open('dx1');
    assert.deepEqual([page.step().kind, page.step().text], ['bet', '先押：瓶頸是誰']);
    page.session.predict('cpu');
    assert.deepEqual([page.step().kind, page.step().label], ['run', '跑第 1 輪']);
    page.session.play();
    finish(page, resultOf(141));
    assert.deepEqual([page.step().kind, page.step().text, page.step().label, page.step().wanted], ['repair', '選一個旋鈕，動手修', undefined, undefined]);
    page.session.set('server.threadpool', 160);
    assert.deepEqual([page.step().kind, page.step().text, page.step().label], ['run', '改好了，跑跑看', '跑第 2 輪']);
    page.session.play();
    finish(page, resultOf(141));
    assert.deepEqual([page.step().kind, page.step().text], ['repair', '還沒修好，換個做法']);
    page.session.set('server.threadpool', 40);
    assert.deepEqual([page.step().kind, page.step().text], ['repair', '回到原樣了，換個做法']);
    page.session.set('pool.size', 20);
    assert.equal(page.step().kind, 'run');
    page.session.play();
    page.session.set('pool.size', 30);
    assert.deepEqual([page.step().kind, page.step().text], ['astray', '中途改了設定，這輪不算']);
    finish(page, resultOf(300));
    assert.deepEqual([page.step().kind, page.step().text], ['run', '這次不要中途改，再跑']);
    page.session.play();
    finish(page, resultOf(300));
    assert.deepEqual([page.step().kind, page.step().label], ['reveal', '揭曉：對照實測']);
    for (const text of ['先押：瓶頸是誰', '選一個旋鈕，動手修', '改好了，跑跑看', '還沒修好，換個做法', '回到原樣了，換個做法', '中途改了設定，這輪不算', '這次不要中途改，再跑']) assert.ok(text.length <= 20, text);
  });

  it('says how a try went: the goal, what was turned, and why a dead end is one', () => {
    const page = at('dx7');
    page.run(resultOf(1750, { buckets: [{ podsReady: 3 }] }));
    page.run(resultOf(1750, { buckets: [{ podsReady: 3 }] }));
    assert.deepEqual(attemptLines(page.state().lastRun.attempt), {
      marks: [{ ok: false, text: 'Ready 的 Pod 3 個，目標至少 4 個' }, { ok: false, text: 'RPS 1,750，目標至少 1,900' }],
      changed: '',
      note: '什麼都沒改，結果和現況一樣。',
    });
    page.session.set('pgbouncer.enabled', true);
    page.run(resultOf(730, { buckets: [{ podsReady: 4 }] }));
    const lines = attemptLines(page.state().lastRun.attempt);
    assert.deepEqual(lines.marks.map((mark) => mark.ok), [true, false]);
    assert.equal(lines.changed, '你改了：PgBouncer 關 → 開');
    assert.match(lines.note, /預設只有 20 條/);
    assert.equal(repairOf(page.state().mission, page.state().results, page.state().attempts), null);

    const blocked = at('dx2');
    blocked.run(resultOf(1, { probe: { requests: 6, failures: 5 } }));
    blocked.session.set('server.cpuLimit', 4);
    blocked.run(resultOf(1, { probe: { requests: 6, failures: 5 } }));
    assert.equal(attemptLines(blocked.state().lastRun.attempt).marks[1].text, '/healthz 逾時 5 次，目標最多 0 次');
  });

  it('keeps the repair that worked for the reveal, and says when it was the one on offer', () => {
    const page = at('dx1');
    page.run(resultOf(141));
    page.session.set('pool.size', 50);
    page.run(resultOf(458));
    assert.deepEqual(repairOf(page.state().mission, page.state().results, page.state().attempts), { changed: 'pool_size 10 條 → 50 條', figure: 'RPS 141 → 458', hinted: false, tries: 1 });

    const helped = at('dx1');
    helped.run(resultOf(141));
    helped.session.solve();
    assert.match(helped.state().notice.text, /pool_size 10 條 → 20 條/);
    helped.run(resultOf(238));
    assert.equal(repairOf(helped.state().mission, helped.state().results, helped.state().attempts).hinted, true);
    assert.equal(repairOf(missionById('a5'), {}, {}), null);
  });
});

describe('the step to do now', () => {
  it('starts with the bet, then the run, and names the button that does it', () => {
    const page = open('a5');
    assert.deepEqual([page.step().kind, page.step().text, page.step().label], ['bet', '先押一個答案', '看選項']);
    page.session.predict(page.state().mission.options[0].id);
    assert.deepEqual([page.step().kind, page.step().label, page.step().round, page.step().rounds], ['run', '跑第 1 輪', 1, page.state().mission.runs.length]);
  });

  it('lists the knobs that are still off, and stops when they are right', () => {
    const page = open('a5');
    page.session.predict(page.state().mission.options[0].id);
    page.session.set('pool.size', 77);
    assert.equal(page.step().kind, 'fix');
    assert.deepEqual(page.step().wanted, ['pool.size']);
    page.session.applyTarget();
    assert.equal(page.step().kind, 'run');
  });

  it('asks for a block to go when all the right ones are there but not alone', () => {
    const page = open('a3');
    page.session.predict('b');
    page.store.set({ runIndex: 1 });
    const [goal] = page.session.target().endpoint.program;
    page.session.patch({ endpoint: { program: [...page.state().config.endpoint.program, goal] } });
    assert.equal(page.step().text, '多了積木，拿掉 `await I/O`');
    page.session.patch({ endpoint: { program: [goal] } });
    assert.equal(page.step().kind, 'run');
  });

  it('says so when a run does not count or waits for the learner', () => {
    const page = open('b4');
    page.session.predict(page.state().mission.options[0].id);
    page.store.set({ phase: 'running', tainted: true });
    assert.match(page.step().text, /不會和實測比較/);
    assert.deepEqual([page.step().kind, page.step().label], ['astray', '重設']);
    const { prompt } = page.state().mission.runs[0].timeline.find((item) => item.prompt);
    page.store.set({ phase: 'waiting', prompt, tainted: false });
    assert.deepEqual([page.step().kind, page.step().text, page.step().label], ['prompt', '按「換版」', '現在做']);

    page.store.set({ phase: 'done', prompt: null, lastRun: { runId: page.state().mission.runs[0].id, recorded: false } });
    assert.match(page.step().text, /不列入比較，再跑一次/);
    page.session.set('pool.size', 77);
    assert.equal(page.step().kind, 'fix');
    assert.match(page.step().text, /不列入比較，先調回設定/);
  });

  it('ends with the reveal and the next question, and after the last one with free build', () => {
    for (const [i, mission] of MISSIONS.entries()) {
      const page = open(mission.id);
      page.store.set({ prediction: mission.answer, runIndex: mission.runs.length });
      assert.equal(page.step().kind, 'reveal');
      page.store.set({ revealed: { claims: [], outcome: mission.answer, correct: true } });
      assert.equal(page.step().next, MISSIONS[i + 1]?.id ?? 'sandbox');
    }
  });

  it('leads through free build one step at a time, skips what is done, and then is quiet', () => {
    const page = open('free:k8s');
    const at = (phase, tour) => {
      page.store.set({ phase });
      const { kind, text, label, round } = stepOf(page.state(), { session: page.session, missions: MISSIONS, tour });
      assert.equal(round, undefined);
      return [kind, text, label];
    };
    assert.deepEqual(at('idle', {}), ['free-idle', '按「執行」，讓請求跑起來', '執行']);
    assert.match(at('running', { ran: true })[1], /拖一個東西進來/);
    assert.match(at('running', { ran: true, built: true })[1], /點一個元件/);
    assert.match(at('running', { ran: true, looked: true })[1], /拖一個東西進來/);
    for (const phase of ['running', 'paused', 'idle']) assert.deepEqual(at(phase, { ran: true, built: true, looked: true }), ['free-done', '', undefined]);
  });

  it('is one short action, whatever the round asks for, and never the question', () => {
    /** Latin letters are half as wide. */
    const width = (text) => [...text.replaceAll('`', '')].reduce((sum, char) => sum + (char > '\u2e80' ? 1 : 0.5), 0);
    for (const mission of MISSIONS) {
      const page = open(mission.id);
      const seen = [page.step().text];
      page.session.predict(mission.options[0].id);
      mission.runs.forEach((run, runIndex) => {
        page.store.set({ runIndex, phase: 'idle' });
        seen.push(page.step().text);
        page.session.applyTarget();
        for (const phase of ['idle', 'running', 'paused']) {
          page.store.set({ phase });
          seen.push(page.step().text);
        }
        page.store.set({ phase: 'idle' });
      });
      for (const text of seen) assert.ok(text && width(text) <= 20 && text !== mission.question, `${mission.id}: ${text}`);
    }
  });
});

describe('what the canvas points at', () => {
  const items = [{ id: 'sleep', payload: { item: { type: 'blockingIO' } } }, { id: 'db-50', payload: { item: { type: 'db', holdMs: 50 } } }, { id: 'users', payload: { kind: 'users' } }];
  const config = { endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 50 }] } };

  it('is the block that is missing, or every block when only the lane is wrong', () => {
    const other = { endpoint: { kind: 'async', program: [{ type: 'blockingIO', ms: 1000 }] } };
    assert.deepEqual(pointersOf({ wanted: ['endpoint.program'] }, { config, items, target: other }), ['endpoint.program', 'item:sleep']);
    const lane = { endpoint: { kind: 'sync', program: [{ type: 'db', holdMs: 50 }] } };
    assert.deepEqual(pointersOf({ wanted: ['endpoint.kind'] }, { config, items, target: lane }), ['endpoint.kind', 'item:db-50']);
  });

  it('is only the knob for anything else, and nothing without a wish', () => {
    assert.deepEqual(pointersOf({ wanted: ['pool.size'] }, { config, items, target: config }), ['pool.size']);
    assert.deepEqual(pointersOf({}, { config, items, target: null }), []);
  });
});

describe('knobs in the inspector', () => {
  it('come from the kind, each once, without those the environment lacks or the canvas edits', () => {
    const plan = knobPlan(FAKE, open('free:compose').state(), groups);
    assert.deepEqual(plan, { sections: [{ title: '旋鈕', keys: ['pool.size', 'load.users'] }], fixed: [] });
  });

  it('keep the sections a kind names', () => {
    const kind = { ...FAKE, knobs: [{ title: '池', keys: ['pool.size'] }, { title: '空的', keys: ['nobody.knows'] }] };
    assert.deepEqual(knobPlan(kind, open('free:compose').state(), groups).sections, [{ title: '池', keys: ['pool.size'] }]);
  });

  it('separate what the question is about from what it keeps', () => {
    const { mission, knobs } = open('a5').state();
    const plan = knobPlan(FAKE, { mission, knobs, mode: 'mission' }, groups);
    assert.ok(keysOf(plan).includes('pool.size'));
    const quiet = knobPlan({ ...FAKE, knobs: ['load.profile'] }, { mission, knobs, mode: 'mission' }, groups);
    assert.deepEqual(quiet, { sections: [], fixed: ['load.profile'] });
  });

  it('offer the knobs of the question when nothing is selected, for every question', () => {
    for (const mission of MISSIONS) {
      const plan = knobPlan(null, open(mission.id).state(), groups);
      const wanted = mission.focus.filter((key) => key !== 'endpoint.program');
      for (const key of wanted) assert.ok(keysOf(plan).includes(key), `${mission.id}: ${key}`);
    }
  });

  it('offer all of them by group in free build', () => {
    for (const id of ['compose', 'k8s']) {
      const plan = knobPlan(null, open(`free:${id}`).state(), groups);
      assert.equal(keysOf(plan).length, knobsFor(id).length - 1); // the handler is on the canvas
      assert.equal(plan.sections[0].title, '流量');
    }
  });

  it('leave out the way of setting the traffic that is not in use', () => {
    assert.ok(hasEffect('load.users', { load: { mode: 'fixed' } }) && !hasEffect('load.curve', { load: { mode: 'fixed' } }));
    assert.ok(!hasEffect('load.users', { load: { mode: 'curve' } }) && hasEffect('load.curve', { load: { mode: 'curve' } }));
  });

  it('say what a change costs', () => {
    assert.match(restartNote({ restarts: true }, 'compose'), /重啟容器/);
    assert.match(restartNote({ restarts: true }, 'k8s'), /換版/);
    assert.equal(restartNote({}, 'compose'), null);
  });
});

describe('source behind the knobs', () => {
  it('shows the file of the node first and the handler where it runs', () => {
    assert.deepEqual(mirrorsOf(FAKE, open('free:k8s').state(), mirrors), ['yaml', 'handler']);
    assert.deepEqual(mirrorsOf(FAKE, open('free:compose').state(), mirrors), ['handler']);
    assert.deepEqual(mirrorsOf({ id: 'x' }, open('free:k8s').state(), mirrors), []);
    assert.equal(startLine(['a: 1', '# k8s/hpa.yaml', 'kind: x'], '# k8s/hpa.yaml'), 1);
    assert.equal(startLine(['a: 1'], '# k8s/hpa.yaml'), 0);
    assert.equal(startLine(['a: 1'], undefined), 0);
  });

  it('remembers the last change while nobody looks, and forgets it elsewhere', () => {
    const { session, state } = open('free:compose');
    const memory = new SourceMemory(mirrors);
    memory.see(state());
    assert.equal(memory.get('handler').changed.size, 0);
    session.set('endpoint.kind', state().config.endpoint.kind === 'async' ? 'sync' : 'async');
    memory.see(state());
    const { changed } = memory.get('handler');
    assert.ok(changed.size > 0);
    session.set('load.users', 300);
    memory.see(state());
    assert.equal(memory.get('handler').changed, changed);
    memory.see(state(), { fresh: true });
    assert.equal(memory.get('handler').changed.size, 0);
  });
});

describe('numbers of the card', () => {
  const mission = missionById('a5');
  const key = mission.compare[0].key;
  const result = { summary: {} };

  it('never calls a figure measured that no lab wrote down', () => {
    for (const each of MISSIONS) {
      const results = Object.fromEntries(each.runs.map((run) => [run.id, null]));
      const get = Object.entries(METRICS).map(([id, metric]) => [id, metric.get]);
      try {
        for (const metric of Object.values(METRICS)) metric.get = () => 10;
        for (const [i, table] of compareTables(each, results).entries()) {
          const { key: metric, runs } = each.compare[i];
          const shown = each.runs.filter((run) => !runs || runs.includes(run.id));
          table.rows.forEach((row, n) => assert.equal(row.measured, (shown[n].measured?.[metric] ?? null) !== null, `${each.id} ${row.label}`));
        }
      } finally {
        for (const [id, fn] of get) METRICS[id].get = fn;
      }
      assert.ok(sourcesOf(each).length > 0 && new Set(gapsOf(each)).size === gapsOf(each).length);
    }
  });

  it('compares the rounds that ran with the largest of them', () => {
    const { get } = METRICS[key];
    try {
      METRICS[key].get = (r) => r.value;
      const [a, b] = mission.runs;
      const { of } = roundFigures(mission, { [a.id]: { ...result, value: 50 }, [b.id]: { ...result, value: 200 } });
      assert.deepEqual([...of.values()].map((figure) => figure.share), [0.25, 1]);
      assert.equal(of.size, 2);
    } finally {
      METRICS[key].get = get;
    }
  });

  it('writes a dash for what is not known', () => assert.equal(formatMetric(METRICS[key], null), '–'));
});

describe('the end of a round', () => {
  const resultOf = (rps, extra = {}) => ({ rps, p95Ms: 100, cpuPct: 50, cpuSteadyPct: 50, failures: 0, probe: { requests: 0, failures: 0 }, buckets: [], events: [], ...extra });
  const round = (page, result) => {
    page.session.play();
    page.session._finished(result);
    return roundSummary(page.state());
  };

  it('says nothing before a round ended, and nothing in the sandbox', () => {
    const page = open('a5');
    assert.equal(roundSummary(page.state()), null);
    const free = open('free:compose');
    free.session.play();
    free.session._finished(resultOf(100));
    assert.equal(roundSummary(free.state()), null);
  });

  it('gives what the question compares, at most three figures, next to the round before', () => {
    const page = open('a5');
    page.session.predict(page.state().mission.answer);
    const first = round(page, resultOf(156, { p95Ms: 1968, cpuPct: 42 }));
    assert.deepEqual([first.tone, first.title, first.round, first.rounds], ['ok', '第 1 輪跑完', 1, page.state().mission.runs.length]);
    assert.deepEqual(first.figures, [{ label: 'RPS', text: '156', before: null }, { label: 'p95', text: '1,968 ms', before: null }, { label: '靶機 CPU', text: '42 %', before: null }]);
    page.session.applyTarget(); // 幫我調好
    const second = round(page, resultOf(141, { p95Ms: 1422, cpuPct: 27 }));
    assert.equal(second.title, '第 2 輪跑完');
    assert.deepEqual(second.figures.map((figure) => figure.before), ['156', '1,968 ms', '42 %']);
  });

  it('says so when a round does not count', () => {
    const page = open('a5');
    page.session.predict(page.state().mission.answer);
    page.session.set('pool.size', 33);
    const summary = round(page, resultOf(300));
    assert.deepEqual([summary.tone, summary.title], ['aside', '第 1 輪跑完，不列入比較']);
    assert.ok(summary.note.length > 0);
  });

  it('marks the goal of a repair, and says why a try is a dead end', () => {
    const page = open('dx7');
    page.session.predict(page.state().mission.answer);
    round(page, resultOf(1750, { buckets: [{ podsReady: 3 }] }));
    const same = round(page, resultOf(1750, { buckets: [{ podsReady: 3 }] }));
    assert.deepEqual([same.tone, same.title, same.note], ['miss', '還沒修好', '什麼都沒改，結果和現況一樣。']);
    assert.deepEqual(same.marks.map((mark) => mark.ok), [false, false]);
    page.session.set('pgbouncer.enabled', true);
    page.session.play();
    page.session.set('pool.size', 3);
    page.session._finished(resultOf(1750, { buckets: [{ podsReady: 4 }] }));
    const astray = roundSummary(page.state());
    assert.deepEqual([astray.tone, astray.title, astray.marks], ['aside', '這一輪不算', null]);
  });

  it('counts down on the clock of the learner', () => {
    const at = (more) => timeLeft({ phase: 'running', t: 6000, seconds: 30, speed: 1, finishing: false, ...more });
    assert.equal(at(), '還要 24 秒');
    assert.equal(at({ speed: 4 }), '還要 6 秒');
    assert.equal(at({ t: 29999 }), '還要 1 秒');
    assert.equal(at({ t: 31000 }), '還要 0 秒');
    assert.equal(at({ seconds: 200, t: 0 }), '還要 3 分 20 秒');
    assert.equal(at({ finishing: true }), '直接算到結束');
    for (const phase of ['idle', 'paused', 'waiting', 'done']) assert.equal(at({ phase }), '', phase);
    assert.equal(at({ seconds: null }), '');
    assert.deepEqual([shareDone({ t: 0, seconds: 30 }), shareDone({ t: 15000, seconds: 30 }), shareDone({ t: 99000, seconds: 30 }), shareDone({ t: 5, seconds: null })], [0, 0.5, 1, null]);
  });
});
