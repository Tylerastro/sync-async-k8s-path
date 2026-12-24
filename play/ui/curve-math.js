/** Editing a load curve [{ t: seconds, users }]: scales, hit testing, edits, presets. DOM-free. */
import { A8_CURVE, usersAt } from '../sim/index.js';

const MAX_USERS = 5000;
const MAX_POINTS = 40;
/** Seconds of room the sandbox keeps to the right of the last point, so that it can be dragged later. */
const HEADROOM = 1.12;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const tidy = (t) => Number(t.toFixed(2));

/** Seconds shown: a whole run in a mission; in the sandbox the curve itself plus some room. */
export function curveSpan(curve, seconds) {
  if (seconds !== null) return { from: 0, to: seconds };
  const from = curve[0].t;
  return { from, to: from + Math.max(60, (curve[curve.length - 1].t - from) * HEADROOM) };
}

/** Pixels <-> seconds and users. The user axis is a square root, so that 10, 100 and 1,000 users stay apart. */
export function curveScale({ from, to }, { width, height, top = 0 }) {
  return {
    x: (t) => ((t - from) / (to - from)) * width,
    y: (users) => top + height * (1 - Math.sqrt(users / MAX_USERS)),
    t: (x) => from + (x / width) * (to - from),
    users: (y) => clamp(1 - (y - top) / height, 0, 1) ** 2 * MAX_USERS,
  };
}

/** Round to a number a person would type. */
export function snapUsers(users) {
  const step = users < 100 ? 5 : users < 1000 ? 10 : 50;
  return clamp(Math.round(users / step) * step, 0, MAX_USERS);
}

/** Step of one arrow key press at this height. */
export const usersStep = (users) => (users < 100 ? 5 : users < 1000 ? 50 : 100);

/** SVG path of the curve between two seconds. Straight in users, so bent on the square-root axis: sampled. */
export function curvePath(curve, scale, { from, to }) {
  const times = new Set([from, to]);
  for (const p of curve) if (p.t > from && p.t < to) times.add(p.t);
  for (let i = 1; i < curve.length; i++) {
    const [a, b] = [curve[i - 1], curve[i]];
    if (a.users === b.users) continue;
    for (let k = 1; k < 12; k++) {
      const t = a.t + ((b.t - a.t) * k) / 12;
      if (t > from && t < to) times.add(t);
    }
  }
  const points = [...times].map((t) => [t, usersAt(curve, t * 1000)]);
  // A vertical jump has two values at one moment; usersAt() returns only the later one.
  for (let i = 1; i < curve.length; i++) if (curve[i].t === curve[i - 1].t && curve[i].t > from && curve[i].t <= to) points.push([curve[i].t, curve[i - 1].users, -1]);
  return points
    .sort((a, b) => a[0] - b[0] || (a[2] ?? 0) - (b[2] ?? 0))
    .map(([t, users], i) => `${i ? 'L' : 'M'}${scale.x(t).toFixed(1)},${scale.y(users).toFixed(1)}`)
    .join('');
}

/**
 * What is under a pixel: a point first, then a stretch between two points.
 * @returns {{ kind: 'point'|'segment', index: number } | null} a segment has the index of its right end
 */
export function hitTest(curve, scale, x, y, reach = 16) {
  let best = null;
  curve.forEach((p, index) => {
    const distance = Math.hypot(scale.x(p.t) - x, scale.y(p.users) - y);
    if (distance <= reach && (!best || distance < best.distance)) best = { kind: 'point', index, distance };
  });
  if (best) return { kind: 'point', index: best.index };
  for (let i = 1; i < curve.length; i++) {
    const t = clamp(scale.t(x), curve[i - 1].t, curve[i].t);
    if (Math.abs(scale.x(t) - x) > reach) continue;
    if (Math.abs(scale.y(usersAt([curve[i - 1], curve[i]], t * 1000)) - y) <= reach) return { kind: 'segment', index: i };
  }
  return null;
}

/** Move one point between its neighbours. The first one keeps its time: the run starts there. */
export function movePoint(curve, index, { t = curve[index].t, users = curve[index].users }, latest = Infinity) {
  const min = index === 0 ? curve[0].t : curve[index - 1].t;
  const max = index === 0 ? curve[0].t : (curve[index + 1]?.t ?? latest);
  return curve.map((p, i) => (i === index ? { t: tidy(clamp(t, min, Math.max(min, max))), users: clamp(Math.round(users), 0, MAX_USERS) } : p));
}

/** A level stretch: both ends have the same number of users. Dragging it moves the whole step. */
export const isLevel = (curve, index) => curve[index - 1].users === curve[index].users;

export const moveSegment = (curve, index, users) => movePoint(movePoint(curve, index - 1, { users }), index, { users });

/** Add a point on the curve at a moment. Returns the curve and the index of the new point. */
export function insertPoint(curve, t, users = usersAt(curve, t * 1000)) {
  if (curve.length >= MAX_POINTS) return { curve, index: -1 };
  const at = curve.findIndex((p) => p.t > t);
  const index = at === -1 ? curve.length : Math.max(1, at);
  const point = { t: tidy(Math.max(t, curve[0].t)), users: clamp(Math.round(users), 0, MAX_USERS) };
  return { curve: [...curve.slice(0, index), point, ...curve.slice(index)], index };
}

/** Where the "add" button puts a point: the middle of the stretch after `index`, or of the one before the last point. */
export function middleAfter(curve, index) {
  const i = clamp(index, 0, curve.length - 2);
  return Math.round((curve[i].t + curve[i + 1].t) / 2);
}

/** The first point stays, and a curve keeps at least two. */
export const canRemove = (curve, index) => index > 0 && curve.length > 2;
export const removePoint = (curve, index) => (canRemove(curve, index) ? curve.filter((_, i) => i !== index) : curve);

/** The same curve, starting at another moment. */
export const startAt = (curve, t) => curve.map((p) => ({ t: tidy(p.t - curve[0].t + t), users: p.users }));

/** Pull a dragged value onto the goal when it is close: { t, users } of the same point of the goal curve. */
export function pullToGoal(curve, goal, index, scale, reach = 9) {
  const target = goal?.length === curve.length ? goal[index] : null;
  if (!target) return curve;
  const p = curve[index];
  return movePoint(curve, index, {
    t: Math.abs(scale.x(target.t) - scale.x(p.t)) <= reach ? target.t : p.t,
    users: Math.abs(scale.y(target.users) - scale.y(p.users)) <= reach ? target.users : p.users,
  });
}

const FIXED_SECONDS = 120;
const SPIKE = [[0, 200], [40, 200], [50, 3000], [70, 3000], [80, 200], [120, 200]].map(([t, users]) => ({ t, users }));

/** Presets by id. `steps` replaces the A8 steps where another lab uses its own (C3). */
export function presetCurve(id, { users, seconds = null, steps = A8_CURVE }) {
  const curve = {
    fixed: [{ t: 0, users }, { t: seconds ?? FIXED_SECONDS, users }],
    steps,
    spike: SPIKE,
  }[id];
  const end = curve[curve.length - 1].t;
  const stretch = seconds === null ? 1 : seconds / end;
  return curve.map((p) => ({ t: tidy(p.t * stretch), users: p.users }));
}
