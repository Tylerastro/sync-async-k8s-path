/**
 * Marble tracks between nodes. A track leaves a node at its `out` port and enters the next one at its `in` port, in
 * right angles along the ground axes. Requests go out on one lane and come back on the other. DOM-free.
 */

/** How far a track runs straight before it may turn. */
const STUB = 0.7;
/** Lanes stand this far left and right of the middle of a track. */
export const LANE = 0.17;

const clean = (points) => points.filter((p, i) => {
  const a = points[i - 1];
  if (a && Math.abs(a.x - p.x) < 1e-6 && Math.abs(a.y - p.y) < 1e-6) return false;
  const b = points[i + 1];
  if (!a || !b) return true;
  return !((Math.abs(a.x - p.x) < 1e-6 && Math.abs(b.x - p.x) < 1e-6) || (Math.abs(a.y - p.y) < 1e-6 && Math.abs(b.y - p.y) < 1e-6));
});

/** Corners of a track from port a to port b. `axis`: the direction in which ports face, 'x' or 'y'. */
export function route(a, b, axis = 'x') {
  if (axis === 'y') return route({ x: a.y, y: a.x }, { x: b.y, y: b.x }).map((p) => ({ x: p.y, y: p.x }));
  if (b.x - a.x >= 0.3) {
    const mid = (a.x + b.x) / 2;
    return clean([a, { x: mid, y: a.y }, { x: mid, y: b.y }, b]);
  }
  // The next node lies behind this one: go around.
  const mid = (a.y + b.y) / 2;
  return clean([a, { x: a.x + STUB, y: a.y }, { x: a.x + STUB, y: mid }, { x: b.x - STUB, y: mid }, { x: b.x - STUB, y: b.y }, b]);
}

/** The same corners, `by` to the right of the direction of travel. Works for right angles only. */
export function shifted(points, by) {
  const normal = (a, b) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: -((b.y - a.y) / length) * by, y: ((b.x - a.x) / length) * by };
  };
  return points.map((p, i) => {
    const before = i > 0 ? normal(points[i - 1], p) : null;
    const after = i < points.length - 1 ? normal(p, points[i + 1]) : null;
    if (!before || !after) return { x: p.x + (before ?? after ?? { x: 0 }).x, y: p.y + (before ?? after ?? { y: 0 }).y };
    return { x: p.x + before.x + after.x, y: p.y + before.y + after.y };
  });
}

/** Which nodes to pass from one node to another: [from, ..., to], or null when no track leads there. */
export function hops(links, from, to) {
  if (from === to) return [from];
  const came = new Map([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift();
    for (const link of links.values()) {
      const next = link.from === at ? link.to : link.to === at ? link.from : null;
      if (next === null || came.has(next)) continue;
      came.set(next, at);
      if (next === to) {
        const path = [to];
        for (let node = at; node !== null; node = came.get(node)) path.unshift(node);
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}
