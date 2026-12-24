/**
 * The lines between the nodes. A line has two rows of lights: requests on the way there, answers on the way back. No light
 * stands for a request; the colour of a row says how it goes on that stretch right now. DOM-free.
 *
 *   idle   nothing goes there
 *   ok     it goes through
 *   wait   requests arrive at a node where a part is full, and stand in a queue
 *   fail   failures come back from there
 *
 * A failure is known by the process it ended in (`snapshot.failures`). It colours the way back from that node to where the
 * requests come from, for as long as it takes to see it.
 */
import { hops } from './links.js';

/** s on the clock of the lights: what was seen stays that long. */
const SHOWS = { fail: 1.6, flow: 1.2 };
const NOTED = 6000;

/** What a row looks like. `rank`: where lines share a street, the worse one lies on top. */
export const LIGHTS = Object.freeze({
  idle: { label: '沒有流量', color: '#c9c0aa', rank: 0 },
  ok: { label: '順暢', color: '#4fb673', rank: 1 },
  wait: { label: '在排隊', color: '#f2ad1f', rank: 2 },
  fail: { label: '失敗', color: '#e4524f', rank: 3 },
});

export class Lights {
  constructor() {
    this.clear();
  }

  clear() {
    this.clock = 0;
    this.noted = new Set(); // failures already known
    this.fresh = []; // process ids of failures since the last update
    this.failed = new Map(); // link id -> clock at which the last failure came back over it
    this.flowed = new Map(); // link id -> clock at which something last went over it
    this.rows = new Map();
  }

  /** Every frame of the engine, drawn or not. */
  see({ failures = [] }) {
    for (const failure of failures) {
      if (this.noted.has(failure.id)) continue;
      if (this.noted.size >= NOTED) this.noted.clear();
      this.noted.add(failure.id);
      this.fresh.push(failure.processId ?? null);
    }
  }

  /**
   * `links`: Map id -> { from, to, dashed }. `home`: the node the requests come from. `hostOf(processId)`: the node a process
   * runs in, or null. `levels`: Map node id -> worst level of its parts. `flows(link)`: does anything go over it now?
   * `moving`: the simulation runs. Returns Map link id -> { out, back }.
   */
  update({ dt, moving, links, home, hostOf, levels, flows }) {
    if (moving) this.clock += dt;
    const first = [...links.values()].find((link) => link.from === home);
    for (const processId of this.fresh.splice(0)) {
      const path = hops(links, home, hostOf(processId)) ?? (first ? [first.from, first.to] : []);
      for (let i = 1; i < path.length; i++) this.failed.set(linkBetween(links, path[i - 1], path[i]), this.clock);
    }
    this.rows = new Map();
    for (const link of links.values()) {
      if (flows(link)) this.flowed.set(link.id, this.clock);
      const lit = this.flowed.has(link.id) && this.clock - this.flowed.get(link.id) <= SHOWS.flow;
      const failing = this.failed.has(link.id) && this.clock - this.failed.get(link.id) <= SHOWS.fail;
      this.rows.set(link.id, {
        out: !lit || link.dashed ? 'idle' : levels.get(link.to) === 'full' ? 'wait' : 'ok',
        back: failing ? 'fail' : lit ? 'ok' : 'idle',
      });
    }
    return this.rows;
  }
}

function linkBetween(links, a, b) {
  for (const link of links.values()) if ((link.from === a && link.to === b) || (link.from === b && link.to === a)) return link.id;
  return null;
}

/** px at zoom 1: a light, the dark between two, how thick a row is, and how far the two rows stand from the middle. */
export const LED = Object.freeze({ on: 8, off: 4, thick: 4, apart: 3.5 });
/** The glow: one every `every` px, moving `pace` px a second, and what a light has outside it. */
export const GLOW = Object.freeze({ every: 132, pace: 42, dim: 0.42 });

/**
 * The lights of one row along a line of corners, in the units of the points. `pitch`: from one light to the next. `from`:
 * 'start' or 'end', the end of the line at which the pattern is fixed, so that lines that share a stretch at that end have
 * their lights in the same places. Returns [{ a, b, s }]: both ends of a light, and how far along the way it is, counted
 * from the fixed end and growing in the direction of travel.
 */
export function ledsAlong(points, { on, pitch, from = 'start' }) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  const total = lengths.reduce((a, b) => a + b, 0);
  const mod = (n) => ((n % pitch) + pitch) % pitch;
  const base = from === 'end' ? mod(total - on) : 0; // where a light begins, modulo the pitch
  const leds = [];
  let before = 0;
  lengths.forEach((length, i) => {
    const [a, b] = [points[i], points[i + 1]];
    const at = (s) => ({ x: a.x + ((b.x - a.x) * (s - before)) / length, y: a.y + ((b.y - a.y) * (s - before)) / length });
    // One that began before the corner goes on behind it.
    for (let s = before - pitch + mod(base - (before - pitch)); length > 0 && s < before + length; s += pitch) {
      const [first, last] = [Math.max(before, s), Math.min(before + length, s + on)];
      if (last - first >= on * 0.3) leds.push({ a: at(first), b: at(last), s: from === 'end' ? s - total : s });
    }
    before += length;
  });
  return leds;
}

/** How bright a light is, 0 to 1. `s`: px along the way, in the direction of travel. `t`: seconds of glow so far. */
export function glowAt(s, t) {
  const phase = (((s - t * GLOW.pace) / GLOW.every) % 1 + 1) % 1;
  const bump = Math.max(0, Math.cos((phase - 0.5) * Math.PI * 1.6)) ** 2;
  return GLOW.dim + (1 - GLOW.dim) * bump;
}
