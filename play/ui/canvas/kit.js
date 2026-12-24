/**
 * Drawing kit of the canvas. Every model is made with a Pen, so that all of them look like one box of wooden toys.
 *
 * Style guide
 *  1. A model stands on a ground tile: pen.tile() first, with a corner radius of 0.35. Its shadow falls to the lower right.
 *  2. Light comes from the upper left. A solid has three flat tones: top lightest, left side middle, right side darkest.
 *     They come from one ramp in RAMPS. No gradients, no transparency on solids, no textures.
 *  3. Every solid has a thin outline in the ramp's own `line` colour, never black. Things on a surface (holes, painted
 *     areas) have no outline or a lighter one.
 *  4. Corners are round: boxes that stand for a thing you could pick up use `r` 0.1 to 0.35. Sharp ones are for walls.
 *  5. Colour has a meaning, see RAMPS. Wood, paper and slate mean nothing and carry the rest. Do not use a coloured ramp as
 *     decoration. A part that is off or not used is `mist`, and lower: it lies flat, it does not only change colour.
 *  6. Heights: painted area 0, tile 0.16, tray wall 0.3 to 0.5, furniture 0.4 to 0.8, a landmark (one per node) 1.4 to 2.
 *     Tall parts stand at the back (small x and y) or at the right corner, so that marbles in front stay visible.
 *  7. At most one face per node, on the part that does the work, and it shows an engine state: `calm` nothing to do, `busy`
 *     working, `strain` at its limit, `sleep` stuck in a blocking call, `no` refusing, `gone` not running.
 *  8. Marbles are requests and nothing else. Never draw a round coloured ball that is not a sampled request.
 *  9. Words are DOM elements (labels and tags), never drawn: they stay sharp, selectable and readable for a screen reader.
 * 10. Compact models leave parts out. They do not shrink them below what can be told apart at 60% zoom: 8 holes read better
 *     than 40 dots.
 *
 * Coordinates are in tiles relative to the pen's origin (a node's corner), z up from the ground. See iso.js.
 */
import { HH, HW, ISO, ZH } from './iso.js';
import { LANE, shifted } from './links.js';

const ramp = (top, left, right, line, soft) => Object.freeze({ top, left, right, line, soft });

/** `soft` paints an area on the floor in the same hue. */
export const RAMPS = Object.freeze({
  wood: ramp('#efcf9b', '#dcb274', '#c39455', '#7a5526', '#f6e2bf'), // tracks, trays
  paper: ramp('#fffdf6', '#efe6d3', '#dccfb8', '#93836a', '#f7f1e3'), // tiles, floors
  slate: ramp('#93a1ae', '#74838f', '#5a6975', '#303b45', '#dfe4e7'), // machinery, things that wait
  mist: ramp('#e9ece6', '#d6dad1', '#c3c9bf', '#98a194', '#eff1ec'), // off, not used
  orange: ramp('#ffb788', '#f29150', '#d87136', '#873a10', '#fbe5d6'), // sync, def, threads
  blue: ramp('#a9cff6', '#72ace9', '#4d89cd', '#1c4c82', '#dbe9f8'), // async, event loop
  amber: ramp('#ffdb80', '#f7bd43', '#dd9d22', '#7a5000', '#fcedc8'), // CPU at work
  violet: ramp('#d0bdf6', '#a98ee6', '#886dcd', '#43307f', '#e9e2fa'), // database, connections
  green: ramp('#aae0b8', '#6cc287', '#499f65', '#1a5631', '#ddf1e2'), // ready, ok
  red: ramp('#ffada7', '#ed6f6a', '#cf4f4e', '#7a1a20', '#fbe0de'), // failed, stuck
  teal: ramp('#a1e0d9', '#5abcb2', '#389c92', '#0f5049', '#d9efec'), // probes
  leaf: ramp('#cbd96f', '#abbc4d', '#8c9c38', '#4c5716', '#eef2d0'), // Locust
});

const LINE = 1.25;
const ROOT2 = Math.SQRT2;

/** Corners of a rounded rectangle on the ground, clockwise on screen: back, right, front, left. */
function roundedCorners(x, y, w, d, r, steps = 5) {
  const radius = Math.min(r, w / 2, d / 2);
  if (radius <= 0.001) return [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  const points = [];
  const arc = (cx, cy, from) => {
    for (let i = 0; i <= steps; i++) {
      const a = from + (i / steps) * (Math.PI / 2);
      points.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
    }
  };
  arc(x + radius, y + radius, Math.PI);
  arc(x + w - radius, y + radius, -Math.PI / 2);
  arc(x + w - radius, y + d - radius, 0);
  arc(x + radius, y + d - radius, Math.PI / 2);
  return points;
}

/** Columns, rows and size of a peg board that shows `total` things in a rect; one hole may stand for several. */
export function boardGrid(rect, total, { maxPitch = 0.46, minPitch = 0.2, maxHoles = 240 } = {}) {
  let per = 1;
  const room = Math.max(1, Math.floor(rect.w / minPitch) * Math.floor(rect.d / minPitch));
  while (Math.ceil(total / per) > Math.min(room, maxHoles)) per *= 2;
  const count = Math.max(1, Math.ceil(total / per));
  let pitch = Math.min(maxPitch, Math.sqrt((rect.w * rect.d) / count));
  while (pitch > 0.06 && Math.floor(rect.w / pitch + 1e-6) * Math.floor(rect.d / pitch + 1e-6) < count) pitch *= 0.97;
  // Fill along the shorter side first: a half-empty board then shows a clean edge.
  const rows = Math.max(1, Math.floor(rect.d / pitch + 1e-6));
  const cols = Math.ceil(count / rows);
  const stepX = Math.min(maxPitch, rect.w / Math.max(cols, 1));
  const stepY = Math.min(maxPitch, rect.d / rows);
  const left = rect.x + (rect.w - stepX * cols) / 2;
  const top = rect.y + (rect.d - stepY * rows) / 2;
  const at = (i) => {
    const k = ((i % count) + count) % count;
    return { x: left + (Math.floor(k / rows) + 0.5) * stepX, y: top + ((k % rows) + 0.5) * stepY };
  };
  return { at, count, per, pitch: Math.min(stepX, stepY), rows, cols };
}

export class Pen {
  /** @param {CanvasRenderingContext2D} g  already moved and scaled by the camera */
  constructor(g) {
    this.g = g;
    this.ox = 0;
    this.oy = 0;
    this.oz = 0;
  }

  /** The same pen with its origin at (x, y, z), relative to the current one. */
  at(x, y, z = 0) {
    const pen = Object.create(this);
    pen.ox = this.ox + x;
    pen.oy = this.oy + y;
    pen.oz = this.oz + z;
    return pen;
  }

  /** Paper position of a local point. */
  p(x, y, z = 0) {
    return ISO.project(this.ox + x, this.oy + y, this.oz + z);
  }

  _trace(points, close = true) {
    const { g } = this;
    points.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
    if (close) g.closePath();
  }

  _paint(points, fill) {
    const { g } = this;
    g.beginPath();
    this._trace(points);
    g.fillStyle = fill;
    g.fill();
  }

  _ink(tone, width = LINE) {
    const { g } = this;
    g.strokeStyle = tone;
    g.lineWidth = width;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.setLineDash([]);
  }

  /** Any convex shape pulled up from z to z + h. `corners` clockwise on screen, [x, y] in tiles. */
  solid(corners, z, h, tone, { sharp = false, line = true } = {}) {
    const { g } = this;
    const { top: light, left: mid, right: dark, line: ink } = RAMPS[tone];
    const top = corners.map(([x, y]) => this.p(x, y, z + h));
    const drop = h * ZH;
    const n = top.length;
    let right = 0;
    let left = 0;
    let front = 0;
    for (let i = 1; i < n; i++) {
      if (top[i].x > top[right].x + 1e-6) right = i;
      if (top[i].x < top[left].x - 1e-6) left = i;
      if (top[i].y > top[front].y + 1e-6) front = i;
    }
    const chain = (from, to) => {
      const out = [];
      for (let i = from; ; i = (i + 1) % n) {
        out.push(top[i]);
        if (i === to) return out;
      }
    };
    const down = (p) => ({ x: p.x, y: p.y + drop });
    if (h > 0) {
      const a = chain(right, front);
      const b = chain(front, left);
      this._paint([...a, ...a.map(down).reverse()], dark);
      this._paint([...b, ...b.map(down).reverse()], mid);
    }
    this._paint(top, light);
    if (!line) return;
    this._ink(ink);
    g.beginPath();
    this._trace(top);
    if (h > 0) {
      const skirt = chain(right, left).map(down);
      this._trace([top[right], ...skirt, top[left]], false);
      if (sharp) this._trace([top[front], down(top[front])], false);
    }
    g.stroke();
  }

  /** A box with sharp edges: walls, bars. */
  prism({ x = 0, y = 0, z = 0, w, d, h, tone = 'wood', line }) {
    this.solid([[x, y], [x + w, y], [x + w, y + d], [x, y + d]], z, h, tone, { sharp: true, line });
  }

  /** A box with round corners seen from above: furniture, bricks, bodies. */
  block({ x = 0, y = 0, z = 0, w, d, h, r = 0.18, tone = 'wood', line }) {
    this.solid(roundedCorners(x, y, w, d, r), z, h, tone, { line });
  }

  /** The ground tile of a node, with its shadow. */
  tile({ x = 0, y = 0, w, d, h = 0.16, r = 0.35, tone = 'paper' }) {
    this.shadow({ x, y, w, d, r });
    this.block({ x, y, z: 0, w, d, h, r, tone });
  }

  /** Soft shadow on the ground, to the lower right. */
  shadow({ x = 0, y = 0, w, d, r = 0.35, reach = 0.3 }) {
    for (const [grow, alpha] of [[0.16, 0.05], [0.04, 0.09]]) {
      this._paint(roundedCorners(x + reach - grow, y + reach * 0.35 - grow, w + 2 * grow, d + 2 * grow, r + grow).map(([a, b]) => this.p(a, b)), `rgba(58, 48, 28, ${alpha})`);
    }
  }

  /** An area painted on a surface. `tone` is a ramp (its soft colour) or a CSS colour. */
  paint({ x, y, z = 0, w, d, r = 0.2, tone, edge = false, dash = false, line }) {
    const { g } = this;
    const points = roundedCorners(x, y, w, d, r).map(([a, b]) => this.p(a, b, z));
    this._paint(points, RAMPS[tone]?.soft ?? tone);
    if (!edge && !dash) return;
    this._ink(line ?? RAMPS[tone]?.left ?? RAMPS.wood.left, 1.4);
    if (dash) g.setLineDash([5, 5]);
    g.beginPath();
    this._trace(points);
    g.stroke();
    g.setLineDash([]);
  }

  /** A line painted on a surface, through [x, y] corners. */
  stroke(points, { z = 0, tone = 'paper', width = 3, dash = null, color } = {}) {
    const { g } = this;
    this._ink(color ?? RAMPS[tone].right, width);
    if (dash) g.setLineDash(dash);
    g.beginPath();
    this._trace(points.map(([x, y]) => this.p(x, y, z)), false);
    g.stroke();
    g.setLineDash([]);
  }

  _ellipse(x, y, z, r, from = 0, to = Math.PI * 2, back = false) {
    const c = this.p(x, y, z);
    this.g.ellipse(c.x, c.y, r * ROOT2 * HW, r * ROOT2 * HH, 0, from, to, back);
  }

  /** A flat round on a surface. */
  disc({ x, y, z = 0, r, tone, fill, line = false, width = LINE }) {
    const { g } = this;
    g.beginPath();
    this._ellipse(x, y, z, r);
    g.fillStyle = fill ?? RAMPS[tone].top;
    g.fill();
    if (!line) return;
    this._ink(line === true ? RAMPS[tone].line : line, width);
    g.stroke();
  }

  /** A ring, or part of one: `from` and `to` in turns, clockwise from the right corner. */
  ring({ x, y, z = 0, r, tone, color, width = 5, from = 0, to = 1 }) {
    const { g } = this;
    this._ink(color ?? RAMPS[tone].left, width);
    g.beginPath();
    this._ellipse(x, y, z, r, from * Math.PI * 2, to * Math.PI * 2);
    g.stroke();
  }

  /** Point on a ring at `turn` (0..1), where ring() would have it. */
  onRing({ x, y, r }, turn) {
    const a = turn * Math.PI * 2 - Math.PI / 4;
    return { x: x + Math.cos(a) * r, y: y + Math.sin(a) * r };
  }

  cylinder({ x, y, z = 0, r, h, tone = 'violet', top }) {
    const { g } = this;
    const { left: mid, right: dark, line } = RAMPS[tone];
    const upper = this.p(x, y, z + h);
    const lower = this.p(x, y, z);
    const rx = r * ROOT2 * HW;
    const ry = r * ROOT2 * HH;
    const side = (from, to, fill) => {
      g.beginPath();
      g.ellipse(upper.x, upper.y, rx, ry, 0, from, to);
      g.lineTo(lower.x + Math.cos(to) * rx, lower.y + Math.sin(to) * ry);
      g.ellipse(lower.x, lower.y, rx, ry, 0, to, from, true);
      g.closePath();
      g.fillStyle = fill;
      g.fill();
    };
    side(0, Math.PI, mid);
    side(0, Math.PI * 0.34, dark);
    g.beginPath();
    g.ellipse(upper.x, upper.y, rx, ry, 0, 0, Math.PI * 2);
    g.fillStyle = top ?? RAMPS[tone].top;
    g.fill();
    this._ink(line);
    g.beginPath();
    g.ellipse(upper.x, upper.y, rx, ry, 0, 0, Math.PI * 2);
    g.moveTo(upper.x + rx, upper.y);
    g.lineTo(lower.x + rx, lower.y);
    g.ellipse(lower.x, lower.y, rx, ry, 0, 0, Math.PI);
    g.lineTo(upper.x - rx, upper.y);
    g.stroke();
  }

  /**
   * A peg board: `total` places of which `used` are taken. `open` are there but free; the rest does not exist yet.
   * `paint: { used, usedLine, free, freeLine }` replaces colours, for places that are not holes.
   * Returns boardGrid(), whose at(i) says where the marble of place i sits.
   */
  board({ x, y, z = 0, w, d }, total, { used = 0, open = total, tone = 'violet', off = false, paint = {}, ...grid } = {}) {
    const { g } = this;
    const board = boardGrid({ x, y, w, d }, total, grid);
    const { left, soft, line, right } = RAMPS[off ? 'mist' : tone];
    const r = board.pitch * 0.36;
    const holes = (from, to) => {
      g.beginPath();
      for (let i = from; i < to; i++) {
        const at = board.at(i);
        const c = this.p(at.x, at.y, z);
        g.moveTo(c.x + r * ROOT2 * HW, c.y);
        g.ellipse(c.x, c.y, r * ROOT2 * HW, r * ROOT2 * HH, 0, 0, Math.PI * 2);
      }
    };
    const taken = Math.min(board.count, Math.ceil(used / board.per));
    const free = Math.max(taken, Math.min(board.count, Math.ceil(open / board.per)));
    holes(taken, free);
    g.fillStyle = paint.free ?? (off ? '#fbfbf8' : '#fffdf6');
    g.fill();
    this._ink(paint.freeLine ?? (off ? right : left), 1.1);
    g.stroke();
    if (free < board.count) {
      holes(free, board.count);
      this._ink(RAMPS.mist.right, 1);
      g.setLineDash([2, 2.5]);
      g.stroke();
      g.setLineDash([]);
    }
    if (taken > 0) {
      holes(0, taken);
      g.fillStyle = paint.used ?? (off ? soft : left);
      g.fill();
      this._ink(paint.usedLine ?? line, 1.1);
      g.stroke();
    }
    return board;
  }

  /** A level that stands up: memory, a queue against its limit. `share` 0..1. */
  tank({ x, y, z = 0, r = 0.34, h = 1.5, share, tone = 'green' }) {
    const { g } = this;
    const level = Math.max(0.02, Math.min(1, share)) * h;
    this.cylinder({ x, y, z, r: r + 0.06, h: 0.1, tone: 'slate' });
    this.cylinder({ x, y, z: z + 0.1, r, h: level, tone });
    // The glass above the level.
    const upper = this.p(x, y, z + 0.1 + h);
    const lower = this.p(x, y, z + 0.1 + level);
    const rx = r * ROOT2 * HW;
    const ry = r * ROOT2 * HH;
    g.beginPath();
    g.ellipse(upper.x, upper.y, rx, ry, 0, Math.PI, 0);
    g.lineTo(lower.x + rx, lower.y);
    g.ellipse(lower.x, lower.y, rx, ry, 0, 0, Math.PI);
    g.closePath();
    g.fillStyle = 'rgba(255, 255, 255, .42)';
    g.fill();
    this._ink(RAMPS.slate.left, 1.1);
    g.stroke();
    g.beginPath();
    g.ellipse(upper.x, upper.y, rx, ry, 0, 0, Math.PI * 2);
    g.stroke();
  }

  /**
   * Eyes, and a mouth where the mood has one, looking at the viewer. `size` 1 fits a landmark. `look` -1..1.
   * mood: calm | busy | strain | sleep | no | gone
   */
  face({ x, y, z, dx = 0, dy = 0 }, { mood = 'calm', size = 1, look = 0, ink = '#33291f', blink = false } = {}) {
    const { g } = this;
    const at = this.p(x, y, z);
    const cx = at.x + dx;
    const cy = at.y + dy;
    const gap = 6.2 * size;
    const eye = 2.5 * size;
    this._ink(ink, 1.7 * size);
    g.fillStyle = ink;
    for (const side of [-1, 1]) {
      const ex = cx + side * gap;
      g.beginPath();
      if (mood === 'gone') {
        g.moveTo(ex - eye, cy - eye);
        g.lineTo(ex + eye, cy + eye);
        g.moveTo(ex + eye, cy - eye);
        g.lineTo(ex - eye, cy + eye);
        g.stroke();
      } else if (mood === 'sleep' || blink) {
        g.arc(ex, cy - eye * 0.3, eye, 0.15 * Math.PI, 0.85 * Math.PI);
        g.stroke();
      } else if (mood === 'strain') {
        g.moveTo(ex - side * eye, cy);
        g.lineTo(ex + side * eye, cy - eye * 1.05);
        g.moveTo(ex - side * eye, cy);
        g.lineTo(ex + side * eye, cy + eye * 1.05);
        g.stroke();
      } else {
        g.ellipse(ex + look * eye * 0.7, cy, eye * 0.92, mood === 'busy' ? eye * 1.35 : eye * 1.12, 0, 0, Math.PI * 2);
        g.fill();
        g.beginPath();
        g.fillStyle = '#fffdf6';
        g.arc(ex + look * eye * 0.7 + eye * 0.3, cy - eye * 0.45, eye * 0.34, 0, 7);
        g.fill();
        g.fillStyle = ink;
        if (mood === 'no') {
          g.beginPath();
          g.moveTo(ex - side * eye * 1.3, cy - eye * 1.1);
          g.lineTo(ex + side * eye * 1.3, cy - eye * 2);
          g.stroke();
        }
      }
    }
    const my = cy + 5.4 * size;
    g.beginPath();
    if (mood === 'calm') g.arc(cx, my - 1.6 * size, 2.7 * size, 0.18 * Math.PI, 0.82 * Math.PI);
    else if (mood === 'busy') g.ellipse(cx, my + 0.4 * size, 1.5 * size, 1.9 * size, 0, 0, 7);
    else if (mood === 'sleep') g.ellipse(cx, my + 0.6 * size, 1.4 * size, 1.1 * size, 0, 0, 7);
    else if (mood === 'strain') {
      g.moveTo(cx - 3 * size, my + size);
      g.lineTo(cx - size, my - 0.6 * size);
      g.lineTo(cx + size, my + size);
      g.lineTo(cx + 3 * size, my - 0.6 * size);
    } else {
      g.moveTo(cx - 2.6 * size, my + 0.6 * size);
      g.lineTo(cx + 2.6 * size, my + 0.6 * size);
    }
    g.stroke();
  }

  /**
   * A small bean with legs: whoever does the work in a node. Used by the event loop; an autoscaler could use one too.
   * `step` runs through 0..1 for one pair of steps, `lean` tilts it, `fallen` lays it on its side.
   */
  buddy({ x, y, z = 0 }, { tone = 'blue', mood = 'calm', size = 1, step = 0, moving = false, look = 0, fallen = false, blink = false } = {}) {
    const { g } = this;
    const { left, right, line, top } = RAMPS[tone];
    const at = this.p(x, y, z);
    const s = size;
    g.save();
    g.translate(at.x, at.y);
    g.beginPath();
    g.ellipse(0, 0, 9.5 * s, 4.4 * s, 0, 0, 7);
    g.fillStyle = 'rgba(58, 48, 28, .2)';
    g.fill();
    if (fallen) {
      g.translate(0, -7 * s);
      g.rotate(Math.PI / 2);
      g.translate(0, 8 * s);
    }
    const swing = moving ? Math.sin(step * Math.PI * 2) : 0;
    this._ink(line, 2.6 * s);
    g.beginPath();
    g.moveTo(-3 * s, -6 * s);
    g.lineTo((-3 + swing * 3.6) * s, (-0.4 - Math.max(0, swing) * 2.4) * s);
    g.moveTo(3 * s, -6 * s);
    g.lineTo((3 - swing * 3.6) * s, (-0.4 - Math.max(0, -swing) * 2.4) * s);
    g.stroke();
    const bob = moving ? Math.abs(swing) * 1.6 * s : 0;
    g.translate(0, -5 * s - bob);
    const body = () => {
      g.beginPath();
      g.roundRect(-8 * s, -19 * s, 16 * s, 19 * s, [8 * s, 8 * s, 6 * s, 6 * s]);
    };
    body();
    g.fillStyle = left;
    g.fill();
    g.save();
    g.clip();
    g.fillStyle = right;
    g.fillRect(3.6 * s, -20 * s, 6 * s, 22 * s);
    g.fillStyle = top;
    g.beginPath();
    g.ellipse(-2.4 * s, -16 * s, 5.4 * s, 2.8 * s, -0.5, 0, 7);
    g.fill();
    g.restore();
    this._ink(line, 1.3 * s);
    body();
    g.stroke();
    const flat = Object.create(this);
    flat.p = () => ({ x: 0, y: 0 });
    flat.face({ x: 0, y: 0, z: 0, dx: look * 1.6 * s, dy: -11.5 * s }, { mood, size: 0.56 * s, look, ink: line, blink });
    g.restore();
  }

  /** Sleep: something waits and does nothing. `phase` 0..1 lets the letters rise. */
  zzz({ x, y, z }, { size = 1, phase = 0.4, color = '#7a1a20' } = {}) {
    const { g } = this;
    const at = this.p(x, y, z);
    this._ink(color, 1.7 * size);
    for (let i = 0; i < 3; i++) {
      const k = (phase + i / 3) % 1;
      const s = (2.4 + k * 3.4) * size;
      const cx = at.x + (5 + k * 13) * size;
      const cy = at.y - (4 + k * 21) * size;
      g.globalAlpha = k > 0.75 ? (1 - k) * 4 : Math.min(1, k * 5);
      g.beginPath();
      g.moveTo(cx - s, cy - s);
      g.lineTo(cx + s, cy - s);
      g.lineTo(cx - s, cy + s);
      g.lineTo(cx + s, cy + s);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  /** Drops of sweat: working at the limit. */
  sweat({ x, y, z }, { size = 1, phase = 0 } = {}) {
    const { g } = this;
    const at = this.p(x, y, z);
    g.fillStyle = RAMPS.blue.left;
    for (const side of [-1, 1]) {
      const k = (phase + (side > 0 ? 0.5 : 0)) % 1;
      g.globalAlpha = 1 - k;
      g.beginPath();
      g.ellipse(at.x + side * (9 + k * 8) * size, at.y - (6 + k * 7) * size, 1.5 * size, 2.4 * size, side * 0.6, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  /** One track between nodes; `points` are its corners in tiles. `dashed`: takes no new requests. */
  track(points, { tone = 'wood', width = 0.74, dashed = false } = {}) {
    const { g } = this;
    const half = width / 2;
    const parts = points.slice(1).map((b, i) => {
      const a = points[i];
      const alongX = Math.abs(a.x - b.x) > Math.abs(a.y - b.y);
      // Inner corners belong to both pieces, so each reaches half a width further there.
      const [low, high] = (alongX ? a.x < b.x : a.y < b.y) ? [i > 0, i < points.length - 2] : [i < points.length - 2, i > 0];
      const start = low ? half : 0;
      const extra = start + (high ? half : 0);
      return alongX
        ? { x: Math.min(a.x, b.x) - start, y: a.y - half, w: Math.abs(a.x - b.x) + extra, d: width }
        : { x: a.x - half, y: Math.min(a.y, b.y) - start, w: width, d: Math.abs(a.y - b.y) + extra };
    });
    for (const part of parts) this.shadow({ ...part, r: 0.05, reach: 0.12 });
    // Sides first, then one common top: the pieces read as a single beam.
    for (const { x, y, w, d } of parts) this.solid(roundedCorners(x, y, w, d, 0.06, 2), 0, TRACK_H, tone);
    for (const { x, y, w, d } of parts) this._paint(roundedCorners(x, y, w, d, 0.06, 2).map(([a, b]) => this.p(a, b, TRACK_H)), dashed ? RAMPS.paper.left : RAMPS[tone].top);
    this._ink(RAMPS[tone].right, 3.4);
    if (dashed) g.setLineDash([5, 6]);
    for (const side of [-LANE, LANE]) {
      g.beginPath();
      this._trace(shifted(points, side).map((p) => this.p(p.x, p.y, TRACK_H)), false);
      g.stroke();
    }
    g.setLineDash([]);
  }
}

const TRACK_H = 0.2;

/**
 * A model on its own small canvas: palette items, inspector headings. draw(pen) works around (0, 0) in tiles;
 * `scale` is the zoom, `lift` moves it up by px.
 */
export function miniature(draw, { width = 56, height = 48, scale = 0.62, lift = -5 } = {}) {
  const canvas = document.createElement('canvas');
  const ratio = Math.min(3, Math.max(2, globalThis.devicePixelRatio || 1));
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.className = 'miniature';
  canvas.setAttribute('aria-hidden', 'true');
  const g = canvas.getContext('2d');
  g.setTransform(ratio * scale, 0, 0, ratio * scale, (width / 2) * ratio, (height / 2 - lift) * ratio);
  draw(new Pen(g));
  return canvas;
}
