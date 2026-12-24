/**
 * How large the cards of the flat view are, and where they stand. The text on them has a size below which nobody can read
 * it, so the room decides how much a card says: first come fewer lines, then shorter ones, and what still does not fit is a
 * matter of moving the view. DOM-free; everything in px at zoom 1.
 *
 * A plan is { at: Map id -> { x, y, w, h, rows, row, terse }, scale, fits, track }.
 *   rows, row     how many figures the card shows and how high a line is
 *   terse         a small one: figures that are only nice to have make room for the others
 *   scale, fits   the zoom at which all of it is in sight, and whether that is possible at all
 *   track         { width, near, lane, marble }: tracks and marbles that go through the streets of this plan
 */

/** The smallest text on a card has 12 px. The view that shows everything goes no further out than this: 11 px. */
export const READABLE = 0.92;
export const CLOSEST = 1.1;
/** From near to far: the first one at which a layout fits is used. */
export const ZOOMS = [CLOSEST, 1.05, 1, 0.96, READABLE];

const HEAD = 24;
const PAD = 7;
export const ROW = Object.freeze({ least: 18, most: 23 });
const MOST_ROWS = 7;
/** Narrower cards are terse, and those with fewer lines. */
export const NARROW = 135;
const FEW = 4;

export const cardHeight = (rows, row = ROW.least) => HEAD + PAD + rows * row;
export const TALLEST = cardHeight(MOST_ROWS, ROW.most);

/** What fits into a card of that size. */
export function inside(w, h) {
  const rows = Math.max(1, Math.min(MOST_ROWS, Math.floor((h - HEAD - PAD) / ROW.least + 1e-6)));
  return { w, h, rows, row: Math.min(ROW.most, (h - HEAD - PAD) / rows), terse: w < NARROW || rows < FEW };
}

/** The same for a card with `need` lines: no higher than what it says. Without a number it takes the place as it is. */
export function snug(w, h, need = Infinity) {
  const room = inside(w, h);
  if (need >= room.rows) return room;
  const rows = Math.max(1, need);
  const row = Math.min(ROW.most, (h - HEAD - PAD) / rows);
  return { w, h: cardHeight(rows, row), rows, row, terse: room.terse };
}

/** Roughly how wide a text is at 12 px. Close enough to choose between two of them, and it costs no layout. */
export const textWidth = (text) => [...text].reduce((sum, ch) => sum + (ch > '\u2e7f' ? 12 : 7), 0);

const SEVERITY = { off: 0, ok: 1, warn: 2, full: 3 };
/** px of a planned card that its name and value cannot use: the edges of the card and of the block, and the gap between both. */
const AROUND = 38;

/**
 * The blocks a card shows: [{ name, value, more, level }]. Where not all of them fit, those in trouble stay, in the order
 * the kind gave them. A narrow card has the short names, and so has a name that would not fit beside its value.
 */
export function gaugesOf(figures, { w, rows, terse }) {
  const parts = figures.filter(({ gauge, minor }) => gauge && !(terse && minor));
  const kept = parts.length <= rows ? parts : new Set(parts.map((part, i) => ({ part, i })).sort((a, b) => SEVERITY[b.part.gauge.level] - SEVERITY[a.part.gauge.level] || a.i - b.i).slice(0, rows).map(({ part }) => part));
  const short = ({ label, gauge }) => w < NARROW || textWidth(label) + textWidth(gauge.value) + AROUND > w;
  return parts.filter((part) => kept === parts || kept.has(part)).map((part) => ({ name: (short(part) && part.brief?.label) || part.label, ...part.gauge }));
}

/** Cards side by side over `width`, each as wide as its weight says. `gaps`: px before each one but the first. Returns [{ x, w }]. */
export function share(weights, x, width, gaps, most = Infinity) {
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const unit = Math.min(most / Math.max(...weights), (width - sum(gaps)) / sum(weights));
  let left = x + (width - unit * sum(weights) - sum(gaps)) / 2;
  return weights.map((weight, i) => {
    const place = { x: left, w: unit * weight };
    left += place.w + (gaps[i] ?? 0);
    return place;
  });
}

/** The first plan that `make(room at that zoom, wish)` can offer, over all wishes and zooms; the last wish always has one. */
export function firstPlan(make, room, wishes) {
  for (const wish of wishes) {
    for (const scale of ZOOMS) {
      const plan = make({ width: room.width / scale, height: room.height / scale }, wish, false);
      if (plan) return { ...plan, scale, fits: true };
    }
  }
  return { ...make({ width: room.width / READABLE, height: room.height / READABLE }, wishes[wishes.length - 1], true), scale: READABLE, fits: false };
}

const GAP = 28;
const TRACK = Object.freeze({ width: 14, lane: 0.1, marble: 3.6 });

/**
 * A few nodes along one path, for a canvas too small for full cards. The one the question is about (`main`) says the most.
 * `nodes`: [{ id, order, main, need }]. `need`: how many lines the card has to say; without it, as many as there is room for.
 */
export function pathCards(nodes, { flow, room }) {
  const path = [...nodes].sort((a, b) => a.order - b.order);
  const gaps = Array(path.length - 1).fill(GAP);
  const need = path.map((node) => node.need ?? Infinity);
  const make = ({ width, height }, { rows, main }, force) => {
    const at = new Map();
    if (flow === 'x') {
      const h = Math.min(TALLEST, height);
      const places = share(path.map(() => 1), 0, width, gaps, 260);
      if (!force && (places[0].w < NARROW || h < cardHeight(rows))) return null;
      const cards = places.map(({ w }, i) => snug(w, Math.max(h, cardHeight(rows)), need[i]));
      const tallest = Math.max(...cards.map((card) => card.h));
      // Their middles on one line, so that the lines between them run straight.
      path.forEach(({ id }, i) => at.set(id, { x: places[i].x, y: (tallest - cards[i].h) / 2, ...cards[i] }));
      return { at, track: TRACK };
    }
    const w = Math.min(width, 330);
    const lines = path.map((node, i) => Math.min(need[i], node.main ? main : rows));
    const most = (i) => Math.min(MOST_ROWS, need[i]);
    let left = Math.floor((height - gaps.length * GAP - lines.reduce((sum, n) => sum + cardHeight(n), 0)) / ROW.least);
    if (left < 0 && !force) return null;
    while (left > 0 && lines.some((n, i) => n < most(i))) lines.forEach((n, i) => { if (left > 0 && n < most(i)) { lines[i]++; left--; } });
    let y = 0;
    path.forEach(({ id }, i) => {
      at.set(id, { x: (width - w) / 2, y, ...inside(w, cardHeight(lines[i])) });
      y += cardHeight(lines[i]) + GAP;
    });
    return { at, track: TRACK };
  };
  return firstPlan(make, room, [{ rows: 4, main: 6 }, { rows: 3, main: 5 }, { rows: 3, main: 4 }, { rows: 3, main: 3 }]);
}
