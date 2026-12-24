import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MISSIONS } from '../../missions/index.js';
import { createSim } from '../../sim/index.js';
import { createK8sSim } from '../../sim/k8s/index.js';
import '../chart-defs.js';
import '../k8s-extras.js';
import { charts } from '../registry.js';
import { sandboxStart } from '../share.js';
import { knobsFor } from '../topologies.js';
import { History, historyOf } from './history.js';
import { averageOf, chartsFor, gridValues, MAIN, TILES, tilesFor } from './tile-defs.js';

const free = (topology, patch = {}) => {
  const config = sandboxStart(topology);
  for (const [section, values] of Object.entries(patch)) Object.assign(config[section], values);
  return { mode: 'sandbox', mission: null, topology, config, knobs: knobsFor(topology) };
};
const inMission = (mission) => ({ ...free(mission.topology), mode: 'mission', mission });
const bucket = (t, extra = {}) => ({ t, events: [], rps: t, ...extra });
const ids = (state) => tilesFor(state).map((tile) => tile.id);

describe('the figure of a tile', () => {
  it('is an average where one second jumps about, over the seconds that have a value', () => {
    const buckets = [900, 100, 200, null, 300, 400].map((rps) => ({ rps }));
    assert.equal(averageOf(buckets, TILES.rps), 250);
    assert.equal(averageOf([], TILES.rps), null);
    assert.equal(TILES.rps.whole({ rps: 123 }), 123);
  });
});

describe('metric tiles', () => {
  it('always show throughput, failures and p95 first, have p50 and a CPU, and are never more than fit', () => {
    for (const state of [free('compose'), free('k8s'), ...MISSIONS.map(inMission)]) {
      const shown = ids(state);
      assert.deepEqual(shown.slice(0, 3), ['rps', 'failures', 'p95']);
      assert.ok(shown.includes('p50') && shown.some((id) => ['cpu', 'podcpu'].includes(id)), shown.join());
      assert.ok(shown.length <= 8 && new Set(shown).size === shown.length, shown.join());
    }
  });

  it('show at once what the question is about, in the order of its author', () => {
    assert.equal(MAIN, 5);
    for (const mission of MISSIONS) {
      const about = mission.charts.filter((id) => TILES[id] && !['rps', 'latency', 'failures', 'failtypes'].includes(id));
      assert.deepEqual(ids(inMission(mission)).slice(3, MAIN), about.slice(0, 2), mission.id);
    }
  });

  it('lead to a chart that the drawer has, next to every chart the question lists', () => {
    for (const state of [free('compose'), free('k8s'), ...MISSIONS.map(inMission)]) {
      const open = chartsFor(state);
      for (const tile of tilesFor(state)) assert.ok(open.includes(tile.chart), `${tile.id} -> ${tile.chart}`);
      for (const id of open) assert.ok(charts.has(id), id);
      assert.deepEqual(open.slice(0, state.mission?.charts.length ?? 0), [...(state.mission?.charts ?? [])]);
    }
  });

  it('follow the setup in free build', () => {
    const main = (state) => ids(state).slice(3, MAIN);
    assert.deepEqual(main(free('compose')), ['cpu', 'pool']);
    assert.deepEqual(main(free('compose', { endpoint: { kind: 'sync' } })), ['cpu', 'threads']);
    assert.ok(!ids(free('k8s')).includes('pgbouncer'));
    const all = free('k8s', { pgbouncer: { enabled: true }, hpa: { enabled: true } });
    assert.deepEqual(main(all), ['podcpu', 'pgbouncer']);
    assert.ok(ids(all).join().endsWith('pods,hpa'));
  });

  it('read numbers from real buckets of both environments', () => {
    const compose = createSim(sandboxStart('compose'));
    const k8s = createK8sSim(sandboxStart('k8s'));
    for (const [sim, state] of [[compose, free('compose')], [k8s, free('k8s', { pgbouncer: { enabled: true } })]]) {
      sim.step(5000);
      const last = sim.metrics().at(-1);
      for (const tile of tilesFor(state)) {
        const value = tile.get(last);
        assert.ok(value === null || Number.isFinite(value), `${tile.id}: ${value}`);
        assert.equal(typeof (tile.unit?.(last, state.config) ?? ''), 'string');
        assert.ok([null, undefined, 'bad', 'warn'].includes(tile.tone?.(last, state.config)));
      }
    }
  });

  it('put the share of the failures next to their number', () => {
    assert.equal(TILES.failures.aside({ rps: 30, failRps: 10 }), '占 25%');
    assert.equal(TILES.failures.aside({ rps: 99, failRps: 1 }), '占 1.0%');
    assert.equal(TILES.failures.aside({ rps: 30, failRps: 0 }), '');
  });
});

describe('gridValues', () => {
  it('are round and stay below the top', () => {
    for (const top of [0.4, 7, 10, 99, 530, 2100, 61000]) {
      const values = gridValues(top);
      assert.ok(values.length >= 1 && values.length <= 4, `${top}: ${values}`);
      assert.ok(values.every((v) => v < top));
    }
    assert.deepEqual(gridValues(100), [50]);
    assert.deepEqual(gridValues(0), []);
  });
});

describe('history', () => {
  it('keeps the run before this one, but not a false start', () => {
    const history = new History();
    history.see({ token: 1, buckets: [bucket(1), bucket(2), bucket(3)] }, { label: '第一輪' });
    history.see({ token: 2, buckets: [] });
    assert.equal(history.previous.length, 3);
    assert.equal(history.previousLabel, '第一輪');
    history.see({ token: 2, buckets: [bucket(1)] }, { label: '第二輪' });
    history.see({ token: 3, buckets: [] });
    assert.equal(history.previousLabel, '第一輪');
    history.forget();
    assert.deepEqual([history.previous, history.buckets, history.last], [[], [], null]);
  });

  it('marks changes in the words of the knobs, and a dragged slider once', () => {
    const history = new History();
    const knobs = knobsFor('compose');
    const change = (t, ...keys) => bucket(t / 1000, { events: [{ type: 'knob', t, keys }] });
    history.see({ token: 1, buckets: [change(0, 'load.users'), change(4000, 'pool.size'), change(5000, 'pool.size'), change(9000, 'load.users')] }, { knobs });
    assert.deepEqual(history.marks, [{ t: 5000, label: 'pool_size' }, { t: 9000, label: 'users' }]);
    history.see({ token: 1, buckets: [bucket(10, { events: [{ type: 'oom', t: 9500 }, { type: 'pod_ready', t: 9600 }] })] }, { knobs });
    assert.deepEqual(history.marks.at(-1), { t: 9500, label: '記憶體不足' });
  });

  it('is shared by everybody who watches the same engine', () => {
    let listeners = 0;
    const engine = { onFrame: () => { listeners++; } };
    const store = { get: () => ({}), subscribe() {} };
    assert.equal(historyOf({ engine, store }), historyOf({ engine, store }));
    assert.equal(listeners, 1);
  });
});
