import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera, MAX_ZOOM, MIN_ZOOM } from './camera.js';
import { boundsOf, boxOutline, FLAT, inside, ISO } from './iso.js';
import { autoLayout, columnsFor, Places } from './layout.js';
import { levelOf, levelOfFigures, percent, worst } from './gauge.js';
import { glowAt, GLOW, ledsAlong, Lights } from './lights.js';
import { hops, route, shifted } from './links.js';
import { defaultConfig, mergeConfig, STAGE } from '../../sim/index.js';
import { Runner } from '../runner.js';

const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, message ?? `${a} is not ${b}`);

test('the picture keeps clear of the corner a board stands in, and is no smaller than it has to be', () => {
  const view = { left: 0, top: 0, width: 800, height: 500 };
  const corner = { left: 450, top: 0, right: 800, bottom: 120 };
  const clear = ({ scale, x, y }, items) => items.every((r) => r.right * scale + x <= corner.left + 0.01 || r.top * scale + y >= corner.bottom - 0.01);
  const slope = [{ left: 0, top: 0, right: 200, bottom: 100 }, { left: 500, top: 250, right: 700, bottom: 400 }];
  assert.deepEqual(Camera.fittingBeside(slope, view, corner), Camera.fitting(slope, view), 'nothing is up there');
  for (const items of [[{ left: 0, top: 0, right: 700, bottom: 200 }], [{ left: 0, top: 0, right: 300, bottom: 600 }], [{ left: 0, top: 0, right: 800, bottom: 500 }]]) {
    const camera = Camera.fittingBeside(items, view, corner);
    assert.ok(clear(camera, items), JSON.stringify(camera));
    assert.ok(camera.scale > 0.55 * Camera.fitting(items, view).scale, `${camera.scale}`);
  }
});

test('both projections undo themselves on the ground', () => {
  for (const projection of [ISO, FLAT]) {
    const p = projection.project(3.5, -2, 0);
    const back = projection.unproject(p.x, p.y);
    close(back.x, 3.5);
    close(back.y, -2);
  }
  assert.ok(ISO.project(0, 0, 1).y < 0, 'up is up');
});

test('a box is hit on its sides and not beside them', () => {
  const outline = boxOutline(ISO, { x: 0, y: 0, w: 2, d: 2, h: 1 });
  assert.ok(inside(outline, ISO.project(1, 1, 0)));
  assert.ok(inside(outline, ISO.project(1, 1, 1)));
  assert.ok(!inside(outline, ISO.project(4, 0, 0)));
  assert.equal(boxOutline(FLAT, { x: 0, y: 0, w: 2, d: 2, h: 1 }).length, 4);
});

test('zooming keeps the point under the pointer and stays within its limits', () => {
  const camera = new Camera();
  camera.pan(40, -10);
  const pointer = { x: 300, y: 200 };
  const before = camera.toPaper(pointer);
  camera.zoom(1.7, pointer);
  const after = camera.toPaper(pointer);
  close(before.x, after.x);
  close(before.y, after.y);
  for (let i = 0; i < 40; i++) camera.zoom(2, pointer);
  assert.equal(camera.scale, MAX_ZOOM);
  for (let i = 0; i < 40; i++) camera.zoom(0.5, pointer);
  assert.equal(camera.scale, MIN_ZOOM);
});

test('fit shows every node with the room its label needs', () => {
  const view = { left: 10, top: 20, width: 600, height: 300 };
  const items = [{ left: 0, top: 0, right: 400, bottom: 200, pad: { top: 50 } }, { left: 500, top: 100, right: 900, bottom: 420 }];
  const camera = Object.assign(new Camera(), Camera.fitting(items, view));
  for (const item of items) {
    const a = camera.toScreen({ x: item.left, y: item.top });
    const b = camera.toScreen({ x: item.right, y: item.bottom });
    assert.ok(a.x >= view.left - 0.01 && b.x <= view.left + view.width + 0.01);
    assert.ok(a.y - (item.pad?.top ?? 0) >= view.top - 0.01 && b.y <= view.top + view.height + 0.01);
  }
});

const NODES = (pods) => [
  { id: 'locust', group: 'locust', order: 0, w: 5, d: 5 },
  { id: 'service', group: 'service', order: 10, w: 2, d: 2 },
  ...pods.map((id) => ({ id, group: 'app', order: 20, w: 5, d: 3 })),
  { id: 'hpa', group: 'hpa', order: 30, lane: 'below', beside: 'app', w: 2, d: 2 },
  { id: 'postgres', group: 'postgres', order: 50, w: 5, d: 4 },
];
const overlaps = (a, b, at) => {
  const p = at.get(a.id);
  const q = at.get(b.id);
  return p.x < q.x + b.w && q.x < p.x + a.w && p.y < q.y + b.d && q.y < p.y + a.d;
};

test('no two nodes stand on the same ground, in any direction and with any number of Pods', () => {
  for (const flow of ['x', 'diagonal', 'y']) {
    for (const count of [1, 2, 5, 8, 10]) {
      const nodes = NODES(Array.from({ length: count }, (_, i) => `pod-${i}`));
      const at = autoLayout(nodes, { flow, flat: flow === 'y' });
      for (const a of nodes) for (const b of nodes) if (a.id < b.id) assert.ok(!overlaps(a, b, at), `${flow}, ${count} Pods: ${a.id} on ${b.id}`);
    }
  }
  assert.deepEqual([1, 3, 4, 8, 9].map(columnsFor), [1, 1, 2, 2, 3]);
});

test('the request path runs one way, and a Pod keeps its place when another one goes', () => {
  const places = new Places();
  const first = autoLayout(NODES(['a', 'b', 'c']), { places });
  const order = ['locust', 'service', 'a', 'postgres'].map((id) => first.get(id).x);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  const second = autoLayout(NODES(['b', 'c', 'd']), { places });
  assert.deepEqual(second.get('b'), first.get('b'));
  assert.deepEqual(second.get('d'), first.get('a'), 'the new one takes the free place');
});

test('tracks run at right angles, also to a node behind', () => {
  for (const to of [{ x: 9, y: 4 }, { x: -6, y: 5 }, { x: 5, y: 0 }]) {
    const points = route({ x: 0, y: 0 }, to);
    assert.deepEqual(points[0], { x: 0, y: 0 });
    assert.deepEqual(points.at(-1), to);
    for (let i = 1; i < points.length; i++) assert.ok(Math.abs(points[i].x - points[i - 1].x) < 1e-6 || Math.abs(points[i].y - points[i - 1].y) < 1e-6);
  }
  const line = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }];
  assert.deepEqual(shifted(line, 0.5)[1], { x: 3.5, y: 0.5 }, 'lanes keep their distance around a corner');
});

test('a request finds its way through every node on the path', () => {
  const links = new Map([['locust', 'service'], ['service', 'pod'], ['pod', 'postgres']].map(([from, to]) => [`${from}>${to}`, { from, to }]));
  assert.deepEqual(hops(links, 'locust', 'postgres'), ['locust', 'service', 'pod', 'postgres']);
  assert.deepEqual(hops(links, 'postgres', 'locust'), ['postgres', 'pod', 'service', 'locust']);
  assert.equal(hops(links, 'locust', 'hpa'), null);
});

// --- blocks and lines

test('a part is full only when somebody waits for it or it does not work at all', () => {
  assert.equal(levelOf(0.5), 'ok');
  assert.equal(levelOf(0.85), 'warn');
  assert.equal(levelOf(1), 'full', 'a CPU has no queue to count');
  assert.equal(levelOf(1, { queues: true }), 'warn', 'all in use, but nobody waits');
  assert.equal(levelOf(1, { queues: true, waiting: 3 }), 'full');
  assert.equal(levelOf(0.2, { waiting: 1 }), 'warn');
  assert.equal(levelOf(0, { stuck: true }), 'full');
  assert.equal(percent(0.416), '42%');
  assert.equal(worst(['ok', 'full', 'warn']), 'full');
  assert.equal(levelOfFigures([{ gauge: { level: 'ok' } }, { label: 'no block' }, { gauge: { level: 'warn' } }]), 'warn');
  assert.equal(levelOfFigures([]), 'off');
});

const LINKS = new Map([['locust>app', { id: 'locust>app', from: 'locust', to: 'app' }], ['app>db', { id: 'app>db', from: 'app', to: 'db' }], ['hpa>app', { id: 'hpa>app', from: 'hpa', to: 'app', dashed: true }]]);
const shine = (lights, { levels = {}, flows = () => true, moving = true, dt = 0.1 } = {}) => lights.update({ dt, moving, links: LINKS, home: 'locust', hostOf: (id) => (id === 'p1' ? 'app' : null), levels: new Map(Object.entries(levels)), flows });

test('a line is dark without traffic, green when it goes through, yellow in front of a full part', () => {
  const lights = new Lights();
  assert.deepEqual(shine(lights, { flows: () => false }).get('locust>app'), { out: 'idle', back: 'idle' });
  const rows = shine(lights, { levels: { db: 'full', app: 'warn' } });
  assert.deepEqual(rows.get('locust>app'), { out: 'ok', back: 'ok' });
  assert.deepEqual(rows.get('app>db'), { out: 'wait', back: 'ok' });
  assert.deepEqual(rows.get('hpa>app'), { out: 'idle', back: 'ok' }, 'a dashed line carries no requests');
  // What went through stays lit for a moment, then goes dark; a paused run keeps its picture.
  assert.equal(shine(lights, { flows: () => false, dt: 1 }).get('locust>app').out, 'ok');
  assert.equal(shine(lights, { flows: () => false, dt: 5, moving: false }).get('locust>app').out, 'ok');
  assert.equal(shine(lights, { flows: () => false, dt: 1 }).get('locust>app').out, 'idle');
});

test('a failure comes back red over the way to where it happened, once, and only for a while', () => {
  const lights = new Lights();
  lights.see({ failures: [{ id: 1, processId: 'p1' }] });
  let rows = shine(lights);
  assert.deepEqual([rows.get('locust>app').back, rows.get('app>db').back], ['fail', 'ok'], 'not beyond the node it failed in');
  lights.see({ failures: [{ id: 1, processId: 'p1' }] });
  rows = shine(lights, { dt: 2 });
  assert.equal(rows.get('locust>app').back, 'ok', 'the same failure is not news again');
  lights.see({ failures: [{ id: 2, processId: null }] });
  assert.equal(shine(lights).get('locust>app').back, 'fail', 'one that reached no process failed on the first stretch');
  lights.clear();
  assert.equal(shine(lights, { flows: () => false }).get('locust>app').back, 'idle');
});

test('lights follow a line around its corners, and the glow moves on at a pace the eye can follow', () => {
  const line = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }];
  const leds = ledsAlong(line, { on: 8, pitch: 12 });
  assert.deepEqual(leds[0], { a: { x: 0, y: 0 }, b: { x: 8, y: 0 }, s: 0 });
  assert.ok(leds.every(({ a, b }) => a.x === b.x || a.y === b.y), 'no light cuts a corner');
  assert.ok(leds.every((led, i) => i === 0 || Math.abs(led.s - leds[i - 1].s - 12) < 1e-9));
  const fromEnd = ledsAlong(line, { on: 8, pitch: 12, from: 'end' });
  assert.deepEqual(fromEnd.at(-1).b, { x: 30, y: 20 }, 'fixed at its end');
  for (const s of [0, 40, 131]) {
    assert.ok(glowAt(s, 0) >= GLOW.dim && glowAt(s, 0) <= 1);
    close(glowAt(s, 1), glowAt(s - GLOW.pace, 0));
  }
  assert.ok(GLOW.pace <= 60, 'px a second');
});
