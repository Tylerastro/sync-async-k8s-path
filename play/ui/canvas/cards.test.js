import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardHeight, gaugesOf, inside, pathCards, READABLE, ROW, snug, ZOOMS } from './cards.js';

const PATH = [{ id: 'db', order: 60 }, { id: 'locust', order: 10 }, { id: 'app', order: 30, main: true }];
const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

test('12 px text stays above 11 px at every zoom a plan may choose', () => {
  for (const zoom of ZOOMS) assert.ok(12 * zoom >= 11, `${zoom}`);
  assert.equal(Math.min(...ZOOMS), READABLE);
});

test('a path of cards fits a small canvas in both directions, and the app says the most', () => {
  for (const [flow, room] of [['x', { width: 648, height: 300 }], ['y', { width: 362, height: 310 }], ['y', { width: 488, height: 380 }]]) {
    const { at, scale, fits } = pathCards(PATH, { flow, room });
    const cards = [...at.values()];
    assert.ok(fits, flow);
    for (const { x, y, w, h, rows, row } of cards) {
      assert.ok(x >= -0.01 && y >= -0.01 && (x + w) * scale <= room.width + 0.01 && (y + h) * scale <= room.height + 0.01);
      assert.ok(rows >= 3 && row >= ROW.least && cardHeight(rows, row) <= h + 0.01);
    }
    assert.ok(cards.every((a, i) => cards.slice(i + 1).every((b) => apart(a, b))));
    assert.ok(at.get('locust').x + at.get('locust').y < at.get('app').x + at.get('app').y);
    assert.ok(at.get('app').rows >= at.get('db').rows);
  }
});

test('a plan that does not fit is as readable as the others', () => {
  const { at, scale, fits } = pathCards(PATH, { flow: 'y', room: { width: 300, height: 120 } });
  assert.equal(fits, false);
  assert.equal(scale, READABLE);
  assert.ok([...at.values()].every(({ rows }) => rows >= 3));
});

test('a card shows the blocks that fit: those in trouble first, short names where the long ones have no room', () => {
  const block = (level, value = '10%') => ({ value, more: '', level });
  const figures = [
    { label: '狀態', value: 'Ready' }, // no block: the inspector only
    { label: 'event loop', value: '運轉中', brief: { label: 'loop' }, gauge: block('ok') },
    { label: 'threadpool', value: '沒人用', minor: true, gauge: block('off', '0%') },
    { label: '連線池', value: '10 / 10', gauge: block('full', '100%') },
    { label: '記憶體', value: '41%', gauge: block('warn', '85%') },
  ];
  assert.deepEqual(gaugesOf(figures, { w: 260, rows: 4, terse: false }).map(({ name, level }) => `${name} ${level}`), ['event loop ok', 'threadpool off', '連線池 full', '記憶體 warn']);
  assert.deepEqual(gaugesOf(figures, { w: 260, rows: 2, terse: false }).map(({ name }) => name), ['連線池', '記憶體'], 'the worst stay, in the order of the kind');
  assert.deepEqual(gaugesOf(figures, { w: 120, rows: 4, terse: true }).map(({ name }) => name), ['loop', '連線池', '記憶體'], 'narrow: short names, nothing minor');
  const long = [{ label: 'Pod 接進來的連線', value: '', brief: { label: '連線' }, gauge: block('ok', '1,200') }];
  assert.equal(gaugesOf(long, { w: 150, rows: 1, terse: false })[0].name, '連線', 'a name that would not fit beside its value');
  assert.equal(gaugesOf(long, { w: 260, rows: 1, terse: false })[0].name, 'Pod 接進來的連線');
});

test('a planned card is no higher than its blocks, and never higher than its place', () => {
  const place = inside(200, 220);
  assert.deepEqual(snug(200, 220), place, 'nobody said how many');
  assert.deepEqual(snug(200, 220, 99), place, 'more than fit');
  const two = snug(200, 220, 2);
  assert.equal(two.rows, 2);
  assert.ok(two.h < place.h && two.h === cardHeight(2, two.row) && two.row <= ROW.most);
  assert.equal(snug(200, 220, 0).rows, 1, 'a card has a line at least');
});
