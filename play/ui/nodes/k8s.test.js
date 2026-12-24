import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KNOBS, normalizeConfig } from '../../sim/index.js';
import { createK8sSim, K8S_BASE, K8S_KNOBS, K8S_SCENARIOS, mergePartials } from '../../sim/k8s/index.js';
import { LEVELS } from '../canvas/gauge.js';
import { createView } from '../canvas/view.js';
import { linkSources, nodeKinds, paletteSources } from '../registry.js';
import './locust.js';
import './database.js';
import './service.js';
import './pod.js';
import './pgbouncer.js';
import './hpa.js';
import './machine.js';
import './k8s-links.js';
import '../palette/k8s.js';
import { missionById } from '../../missions/index.js';
import { budgetParts, openNow, showsBudget } from './budget.js';
import { ROW } from '../canvas/cards.js';
import { FLAT_TILE } from '../canvas/iso.js';
import { clusterCards, podCardTracks } from './k8s-cards.js';
import { cardColumns, seatsOf } from './k8s-layout.js';
import { connectionShortage } from '../narrate-k8s.js';
import { lastScaling, podState } from './k8s-state.js';

/** A canvas without a canvas: the same steps as rebuild() in canvas/scene.js. */
function stage(partial) {
  const sim = createK8sSim(partial, { seed: 1 });
  const config = normalizeConfig(mergePartials(K8S_BASE, partial), [...KNOBS, ...K8S_KNOBS]);
  const view = createView({ session: { engine: { onFrame() {} } } });
  const state = { mode: 'sandbox', topology: 'k8s', mission: null, phase: 'running', knobs: [...KNOBS, ...K8S_KNOBS], config, seconds: 60 };
  let nodes = new Map();
  view.set(state);
  view.moving = true;
  const show = () => {
    view.see(sim.snapshot(), sim.metrics().at(-1) ?? null, sim.metrics().at(-2) ?? null);
    const next = new Map();
    for (const kind of nodeKinds.values()) {
      for (const data of kind.instances(view)) {
        const node = Object.assign(nodes.get(data.id) ?? {}, data, { kind });
        next.set(node.id, node);
      }
    }
    nodes = next;
    return nodes;
  };
  return {
    sim,
    view,
    get nodes() { return nodes; },
    show,
    run(seconds) {
      sim.step(seconds * 1000);
      view.time += seconds * 1000;
      return show();
    },
    set(patch) {
      sim.apply(patch);
      state.config = normalizeConfig(mergePartials(state.config, patch), state.knobs);
      view.set(state);
    },
    links: () => linkSources.flatMap((source) => source.links(view, nodes)),
  };
}

test('a lone Pod is shown in full until another one joins, and stays compact after that', () => {
  const s = stage({ k8s: { replicas: 1 } });
  assert.equal(s.run(2).get('app-r1-1').detail, 'full');
  s.set({ k8s: { replicas: 2 } });
  assert.equal(s.run(2).get('app-r1-1').detail, 'compact');
  s.set({ k8s: { replicas: 1 } });
  assert.equal(s.run(20).get('app-r1-1').detail, 'compact');
});

test('a Pod without room waits until there is some, and the machine says so', () => {
  const s = stage({ k8s: { replicas: 2, nodeCores: 2 }, load: { users: 20 } });
  s.run(2);
  s.set({ k8s: { replicas: 3 } });
  s.run(1);
  const pod = s.nodes.get('app-r1-3');
  assert.ok(pod.pending);
  assert.equal(podState(pod.pod, pod.container).id, 'pending');
  assert.equal(s.nodes.get('machine').kind.chip(s.view).status, 'bad');
  s.set({ k8s: { nodeCores: 4 } });
  s.run(1);
  assert.ok(!s.nodes.get('app-r1-3').pending);
  assert.notEqual(s.nodes.get('machine').kind.chip(s.view).status, 'bad');
});

/** Which states a run goes through; every head, block and figure has to cope with each of them. */
function statesOf(partial, seconds, at, step = 0.5) {
  const s = stage(partial);
  const states = new Set();
  for (let t = 0; t < seconds; t += step) {
    for (const [when, act] of at) if (when >= t && when < t + step) act(s);
    s.run(step);
    s.links();
    for (const node of s.nodes.values()) {
      const { kind } = node;
      const chip = kind.chip(s.view, node);
      const figures = kind.figures(s.view, node);
      const blocks = figures.filter((figure) => figure.gauge);
      for (const { label, gauge } of blocks) assert.ok(LEVELS.includes(gauge.level) && typeof gauge.value === 'string' && gauge.value !== '', `${node.id} at ${t}: the block of ${label}`);
      assert.ok(blocks.length > 0, `${node.id} at ${t}: a card without a block`);
      const words = [chip.title, chip.figure, chip.note, ...figures.map(({ label, value }) => `${label} ${value}`), ...blocks.map(({ gauge }) => `${gauge.value} ${gauge.more ?? ''}`)];
      if (kind.id !== 'locust' && kind.id !== 'database') assert.doesNotMatch(words.join(' '), /undefined|NaN|null|–/, `${node.id} at ${t}`);
      kind.busy?.(s.view, node);
      kind.actions?.(s.view, node);
      kind.remove?.(s.view, node);
      if (kind.id === 'pod') states.add(podState(node.pod, node.container).id);
    }
  }
  return { states, s };
}
const ofScenario = (id) => mergePartials(K8S_SCENARIOS[id].config, {});
const roll = [30, (s) => s.sim.trigger({ type: 'rollout' })];

test('every state a Pod can be in is told apart, and every card survives it', () => {
  const seen = new Set();
  const collect = ({ states }) => states.forEach((state) => seen.add(state));
  collect(statesOf(ofScenario('b4_rolling'), 50, [roll]));
  collect(statesOf(ofScenario('b4_recreate'), 50, [roll]));
  collect(statesOf(ofScenario('b4_deadlock'), 60, [roll]));
  collect(statesOf(ofScenario('b3_liveness'), 40, []));
  collect(statesOf({ k8s: { replicas: 3, nodeCores: 3 } }, 20, [[5, (s) => s.set({ k8s: { replicas: 4 } })], [9, (s) => s.sim.trigger({ type: 'crash', podId: 'app-r1-1' })], [11, (s) => s.sim.trigger({ type: 'kill', podId: 'app-r1-2' })]]));
  assert.deepEqual([...seen].sort(), ['booting', 'crashloop', 'creating', 'notready', 'pending', 'ready', 'restarting', 'terminating']);
});

test('while PgBouncer comes or goes, every Pod keeps the line to where its connections are', () => {
  const s = stage({ endpoint: { program: [{ type: 'db', holdMs: 100 }] }, load: { users: 200 } });
  const { pool, k8s } = s.view.config;
  const mine = k8s.replicas * pool.engines * pool.size;
  s.run(8);
  const targets = () => {
    const to = Object.fromEntries(s.links().filter(({ from }) => from.startsWith('app-')).map((link) => [link.from, link.to]));
    for (const { pod } of [...s.nodes.values()].filter((n) => n.pod && to[n.id])) assert.equal(to[pod.name], pod.viaPgbouncer ? 'pgbouncer' : 'db', pod.name);
    return new Set(Object.values(to));
  };
  s.set({ pgbouncer: { enabled: true } });
  s.run(0.4);
  assert.deepEqual([...targets()], ['db'], 'nobody uses it yet');
  assert.deepEqual(openNow(s.view), [{ open: 0, text: '現在 0' }, { open: mine, text: `現在 0，直連 ${mine}` }]);
  for (let i = 0; i < 40; i++) { s.run(1); targets(); }
  assert.deepEqual([...targets()], ['pgbouncer']);
  s.set({ pgbouncer: { enabled: false } });
  s.run(0.4);
  const node = s.nodes.get('pgbouncer');
  assert.ok(node, 'still there: the Pods are connected to it');
  assert.match(node.kind.chip(s.view).figure, new RegExp(`退場中，剩 ${mine} 條`));
  assert.equal(node.kind.remove(s.view, node), null);
  assert.match(openNow(s.view)[0].text, /PgBouncer 佔 \d+/);
  for (let i = 0; i < 60; i++) { s.run(1); targets(); }
  assert.ok(!s.nodes.has('pgbouncer') && !targets().has('pgbouncer'));
});

test('a Pod shutting down still counts against max_connections, and one that failed for lack of them says when they are back', () => {
  const s = stage(ofScenario('b4_rolling'));
  s.run(30);
  s.sim.trigger({ type: 'rollout' });
  const seen = { full: false, back: false, held: false };
  for (let i = 0; i < 60; i++) {
    s.run(0.5);
    const { topo, config } = s.view;
    const { closing, left, needs } = connectionShortage(topo, config);
    const { verdict, bars } = budgetParts(config, { closing });
    if (closing > 0) {
      seen.held = true;
      assert.equal(bars[0].pieces.at(-1).kind, 'closing');
      assert.match(verdict.text, /關閉中的還佔/);
      assert.equal(verdict.tone, bars[0].fits ? 'warn' : 'bad');
    }
    const failed = [...s.nodes.values()].find((n) => n.pod?.lastReason === 'startup_failed' && !n.pod.ready && !n.pod.terminating);
    if (!failed) continue;
    const chip = failed.kind.chip(s.view, failed);
    if (left < needs) {
      seen.full = true;
      assert.match(chip.note, new RegExp(`要 ${needs} 條連線，只剩 ${left}$`));
      assert.equal(chip.status, 'bad');
    } else {
      seen.back = true;
      assert.match(chip.note, /剛才連線不夠，現在有了/);
      assert.equal(chip.status, 'warn');
    }
  }
  assert.deepEqual(seen, { full: true, back: true, held: true });
});

test('a Pod that cannot open its pools says how many connections it wants and how many are left', () => {
  const { s } = statesOf(ofScenario('b4_deadlock'), 45, [roll], 1);
  const broken = [...s.nodes.values()].find((n) => n.pod?.lastReason === 'startup_failed');
  const chip = broken.kind.chip(s.view, broken);
  assert.match(chip.note, /要 100 條連線，只剩 0/);
  assert.equal(chip.status, 'bad');
  assert.equal(broken.kind.figures(s.view, broken).find((figure) => figure.label === '狀態').gauge.level, 'full', 'its card is red');
});

test('requests to Pods that are gone wait at the Service, all of them', () => {
  const s = stage(ofScenario('b4_recreate'));
  s.run(30);
  s.sim.trigger({ type: 'rollout' });
  s.run(15);
  const service = s.nodes.get('service');
  assert.match(service.kind.chip(s.view).figure, /等不到回應 (9\d|100)/);
  assert.equal(service.kind.chip(s.view).spare, false, 'the head says what no block says');
});

test('PgBouncer and the HPA survive a busy run, and a scaling is remembered', () => {
  const steps = mergePartials(ofScenario('c3_hpa'), { pgbouncer: { maxClientConn: 150 } });
  const { s } = statesOf(steps, 245, [], 1);
  const last = lastScaling(s.view);
  assert.deepEqual([last.from, last.to], [1, 2]);
  assert.ok(s.view.topo.pgbouncer.refused > 0, 'two Pods want 200 of 150 places');
});

test('the budget names its factors and marks what does not fit', () => {
  const config = (patch) => normalizeConfig(mergePartials(K8S_BASE, patch), [...KNOBS, ...K8S_KNOBS]);
  const fits = budgetParts(config({ k8s: { replicas: 2, maxSurge: 1 }, pool: { size: 10, maxOverflow: 5, engines: 1 }, db: { maxConnections: 100 } }));
  assert.equal(fits.terms.map((t) => t.op ?? t.value).join(' '), '(2 ＋ 1) × (10 ＋ 5) ＝ 45 ≤ 100');
  assert.deepEqual(fits.bars[0].pieces.map((p) => p.kind), ['pod', 'pod', 'surge']);
  const tooMany = budgetParts(config({ k8s: { replicas: 2, maxSurge: 1 }, pool: { size: 50, engines: 2 }, server: { workers: 2 }, db: { maxConnections: 100 } }));
  assert.ok(tooMany.terms.some((t) => t.label === 'workers') && tooMany.terms.some((t) => t.label === 'engine'));
  assert.equal(tooMany.verdict.tone, 'bad');
  const behind = budgetParts(config({ pgbouncer: { enabled: true, defaultPoolSize: 20 }, db: { maxConnections: 100 } }));
  assert.deepEqual(behind.bars.map((bar) => [bar.id, bar.limit]), [['pods', 1000], ['servers', 100]]);
});

test('the palette stops where the knob does', () => {
  const s = stage({ k8s: { replicas: 8 } });
  const item = (state, id) => paletteSources.flatMap((source) => source.items(state)).find((i) => i.id === id);
  s.show();
  assert.match(item(s.view.state, 'pod').reason, /最多 8 個/);
  s.set({ k8s: { replicas: 7 } });
  assert.equal(item(s.view.state, 'pod').enabled, true);
  s.set({ hpa: { enabled: true } });
  assert.match(item(s.view.state, 'pod').reason, /HPA/);
});

test('cards of eight Pods stand in two rows, whatever the window', () => {
  assert.deepEqual([1, 2, 4, 8].map((n) => cardColumns(n, 'x')), [1, 1, 2, 4]);
  assert.deepEqual([1, 2, 4, 8].map((n) => cardColumns(n, 'y')), [1, 2, 2, 4]);
  const s = stage({ k8s: { replicas: 8 }, pool: { size: 5 } });
  s.show();
  assert.equal(seatsOf(s.view), 8);
});

/** What pageOf() in canvas/scene.js leaves for the cards at these windows, with the handler board folded. */
const ROOMS = [
  { name: '1440x900', flow: 'x', room: { width: 808, height: 488 } },
  { name: '1100x800', flow: 'y', room: { width: 488, height: 434 } },
  { name: '390x844', flow: 'y', room: { width: 362, height: 362 } },
];
const LARGEST = { k8s: { replicas: 8 }, pool: { size: 5 }, pgbouncer: { enabled: true }, hpa: { enabled: true, min: 8, max: 8 } };
/** Do two areas { x, y, w, h } share more than an edge? */
const meet = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.02 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.02;

test('cards of the largest cluster fit, keep apart and are readable in every window', () => {
  for (const { name, flow, room } of ROOMS) {
    for (const partial of [{}, { k8s: { replicas: 1 } }, { k8s: { replicas: 3 }, pgbouncer: { enabled: true } }, { k8s: { replicas: 4 }, pgbouncer: { enabled: true }, hpa: { enabled: true } }, LARGEST]) {
      const s = stage(partial);
      const { at, scale, fits } = clusterCards(s.view, s.run(20), { flow, room });
      assert.equal(at.size, s.nodes.size, `${name}: a card for every node`);
      assert.ok(fits && scale * 12 >= 11, `${name}: ${s.nodes.size} cards at ${scale}`);
      const page = { x: 0, y: 0, w: room.width / scale + 0.01, h: room.height / scale + 0.01 };
      const cards = [...at];
      for (const [i, [id, card]] of cards.entries()) {
        assert.ok(card.x >= -0.01 && card.y >= -0.01 && card.x + card.w <= page.w && card.y + card.h <= page.h, `${name}: ${id} sticks out`);
        assert.ok(card.rows >= 3 && card.row >= ROW.least, `${name}: ${id} has ${card.rows} lines`);
        for (const [other, b] of cards.slice(i + 1)) assert.ok(!meet(card, b), `${name}: ${id} on ${other}`);
      }
    }
  }
});

test('cards stay where they are while a rollout makes the number of Pods go up and down', () => {
  for (const { name, flow, room } of ROOMS) {
    const s = stage({ k8s: { replicas: 4 } });
    s.run(20);
    s.sim.trigger({ type: 'rollout' });
    let before = null;
    for (let i = 0; i < 14; i++) {
      s.run(5);
      const { at } = clusterCards(s.view, s.nodes, { flow, room });
      const seats = seatsOf(s.view);
      if (seats === before?.seats) for (const [id, { x, y }] of at) if (before.at.has(id)) assert.deepEqual([x, y], [before.at.get(id).x, before.at.get(id).y], `${name}: ${id} moved`);
      before = { at, seats };
    }
  }
});

test('tracks between cards go through the streets, never through a card', () => {
  for (const { name, flow, room } of ROOMS) {
    const s = stage(LARGEST);
    const { at } = clusterCards(s.view, s.run(20), { flow, room });
    const nodes = new Map([...at].map(([id, { x, y, w, h }]) => [id, { id, x: x / FLAT_TILE, y: y / FLAT_TILE, w: w / FLAT_TILE, d: h / FLAT_TILE }]));
    const pods = [...nodes.values()].filter(({ id }) => id.startsWith('app-'));
    assert.equal(pods.length, 8);
    for (const pod of pods) {
      const tracks = podCardTracks({ service: nodes.get('service'), pod, store: nodes.get('pgbouncer'), pods });
      for (const points of [tracks.into, tracks.out]) {
        for (let i = 1; i < points.length; i++) {
          const [a, b] = [points[i - 1], points[i]];
          assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, `${name}: a slanted track`);
          const piece = { x: Math.min(a.x, b.x) - 0.03, y: Math.min(a.y, b.y) - 0.03, w: Math.abs(a.x - b.x) + 0.06, h: Math.abs(a.y - b.y) + 0.06 };
          // Its ends lie on the edges of the cards it connects.
          for (const { id, x, y, w, d } of nodes.values()) assert.ok(!meet(piece, { x: x + 0.05, y: y + 0.05, w: w - 0.1, h: d - 0.1 }), `${name}: the track of ${pod.id} runs through ${id}`);
        }
      }
    }
  }
});

test('a diagnosis shows the connection budget only after the bet', () => {
  const mission = missionById('dx7');
  const state = { topology: 'k8s', mode: 'mission', mission, config: mission.runs[0].config, runIndex: 0 };
  assert.equal(showsBudget({ ...state, prediction: null }), false);
  assert.equal(showsBudget({ ...state, prediction: 'podcpu' }), true);
});
