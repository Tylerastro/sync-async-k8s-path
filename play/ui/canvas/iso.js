/**
 * World to paper. The world is a ground plane in tiles: +x runs to the lower right of the screen, +y to the lower left,
 * +z up. A camera (camera.js) then moves and scales the paper. DOM-free.
 *
 * Both views share this interface, so layout, links, particles and hit tests do not know which one is on.
 */
export const HW = 32; // half a tile's width in px at zoom 1
export const HH = 16; // half its height: the usual 2:1 isometric tile
export const ZH = 34; // px per unit of height

export const ISO = Object.freeze({
  id: 'iso',
  project: (x, y, z = 0) => ({ x: (x - y) * HW, y: (x + y) * HH - z * ZH }),
  /** The ground point under a paper point. */
  unproject: (px, py) => ({ x: (px / HW + py / HH) / 2, y: (py / HH - px / HW) / 2 }),
});

/** Seen from above: what the flat view uses. Height does not show. */
export const FLAT_TILE = 32;
export const FLAT = Object.freeze({
  id: 'flat',
  project: (x, y) => ({ x: x * FLAT_TILE, y: y * FLAT_TILE }),
  unproject: (px, py) => ({ x: px / FLAT_TILE, y: py / FLAT_TILE }),
});

/** Outline on paper of a box standing on the ground: 6 corners in iso, 4 in flat. */
export function boxOutline(projection, { x, y, w, d, h = 0 }) {
  const p = (dx, dy, z) => projection.project(x + dx, y + dy, z);
  if (projection.id === 'flat') return [p(0, 0), p(w, 0), p(w, d), p(0, d)];
  return [p(0, 0, h), p(w, 0, h), p(w, 0, 0), p(w, d, 0), p(0, d, 0), p(0, d, h)];
}

export function boundsOf(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, right: Math.max(...xs), bottom: Math.max(...ys), width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** Is a point inside a convex or concave polygon (even-odd)? */
export function inside(polygon, { x, y }) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
