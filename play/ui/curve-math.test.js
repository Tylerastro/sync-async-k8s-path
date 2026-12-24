import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { A8_CURVE, normalizeConfig, usersAt } from '../sim/index.js';
import { canRemove, curvePath, curveScale, curveSpan, hitTest, insertPoint, isLevel, movePoint, moveSegment, presetCurve, pullToGoal, removePoint, snapUsers, startAt } from './curve-math.js';

const valid = (curve) => normalizeConfig({ load: { mode: 'curve', curve } });
const scale = curveScale({ from: 0, to: 240 }, { width: 960, height: 90, top: 6 });

describe('load curve editing', () => {
  it('scales both ways', () => {
    for (const users of [0, 10, 100, 1000, 5000]) assert.ok(Math.abs(scale.users(scale.y(users)) - users) < 1e-6);
    assert.equal(scale.t(scale.x(61.8)).toFixed(1), '61.8');
    assert.equal(snapUsers(1487), 1500);
    assert.equal(snapUsers(6000), 5000);
  });

  it('keeps a dragged point between its neighbours and inside the limits', () => {
    const late = movePoint(A8_CURVE, 5, { t: 500, users: 99999 });
    assert.deepEqual(late[5], { t: A8_CURVE[6].t, users: 5000 });
    const early = movePoint(A8_CURVE, 5, { t: -4, users: -3 });
    assert.deepEqual(early[5], { t: A8_CURVE[4].t, users: 0 });
    assert.equal(movePoint(A8_CURVE, 0, { t: 30, users: 50 })[0].t, 0);
    assert.equal(movePoint(A8_CURVE, 8, { t: 300 }, 240)[8].t, 240);
    valid(late);
    valid(early);
  });

  it('moves a whole step by its level stretch', () => {
    assert.ok(isLevel(A8_CURVE, 8));
    assert.ok(!isLevel(A8_CURVE, 7));
    const lower = moveSegment(A8_CURVE, 8, 1500);
    assert.deepEqual(lower.map((p) => p.users), [0, 10, 10, 100, 100, 1000, 1000, 1500, 1500]);
    assert.deepEqual(lower.map((p) => p.t), A8_CURVE.map((p) => p.t));
  });

  it('adds a point without changing the load, and removes it again', () => {
    const { curve, index } = insertPoint(A8_CURVE, 190);
    assert.equal(index, 7);
    for (const t of [0, 30, 125, 185, 195, 230]) assert.ok(Math.abs(usersAt(curve, t * 1000) - usersAt(A8_CURVE, t * 1000)) < 1);
    assert.deepEqual(removePoint(curve, index), A8_CURVE);
    assert.ok(!canRemove(curve, 0));
    assert.ok(!canRemove([{ t: 0, users: 1 }, { t: 9, users: 1 }], 1));
  });

  it('finds points before stretches, and nothing in empty space', () => {
    assert.deepEqual(hitTest(A8_CURVE, scale, scale.x(200), scale.y(5000)), { kind: 'point', index: 7 });
    assert.deepEqual(hitTest(A8_CURVE, scale, scale.x(220), scale.y(5000)), { kind: 'segment', index: 8 });
    assert.equal(hitTest(A8_CURVE, scale, scale.x(30), scale.y(3000)), null);
  });

  it('pulls a drag onto the goal', () => {
    const goal = moveSegment(A8_CURVE, 8, 1500);
    const near = movePoint(A8_CURVE, 7, { t: 201, users: 1450 });
    assert.deepEqual(pullToGoal(near, goal, 7, scale)[7], goal[7]);
    assert.equal(pullToGoal(movePoint(A8_CURVE, 7, { users: 3000 }), goal, 7, scale)[7].users, 3000);
  });

  it('presets are valid curves, fitted to a mission of any length', () => {
    for (const id of ['fixed', 'steps', 'spike']) {
      for (const seconds of [null, 60, 450]) {
        const curve = presetCurve(id, { users: 200, seconds });
        valid(curve);
        if (seconds) assert.equal(curve[curve.length - 1].t, seconds);
      }
    }
    assert.deepEqual(presetCurve('steps', { users: 1 }), A8_CURVE);
    const later = startAt(A8_CURVE, 300);
    valid(later);
    assert.equal(later[0].t, 300);
    assert.deepEqual(curveSpan(later, null).from, 300);
  });

  it('draws a path with one move and no NaN, vertical jumps included', () => {
    const jump = [{ t: 0, users: 10 }, { t: 20, users: 10 }, { t: 20, users: 900 }, { t: 40, users: 900 }];
    assert.ok(!curvePath(jump, scale, { from: 0, to: 10 }).includes(`${scale.x(20).toFixed(1)},`), 'nothing past the end');
    const path = curvePath(jump, scale, { from: 0, to: 240 });
    assert.equal(path.match(/M/g).length, 1);
    assert.ok(!path.includes('NaN'));
    assert.ok(path.includes(`${scale.x(20).toFixed(1)},${scale.y(10).toFixed(1)}L${scale.x(20).toFixed(1)},${scale.y(900).toFixed(1)}`));
  });
});
