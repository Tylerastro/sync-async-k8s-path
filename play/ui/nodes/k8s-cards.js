/**
 * The cluster as a grid of cards. A card is as high as what it says (`need`), the Pods all alike. DOM-free.
 *
 *   a wide window, from left to right          a tall one, from top to bottom
 *   [Locust ] | [pod 0] [pod 2] | [PgBouncer ]    [Locust] [Service] [Deployment] [HPA]
 *   [Service] | [pod 1] [pod 3] | [PostgreSQL]     | [pod 0] [pod 1] [pod 2] [pod 3] |
 *        [Deployment] [HPA] [機器]                  | [pod 4] ...                     |
 *                                                 [PgBouncer] [PostgreSQL] [機器]
 *
 * Tracks run in the streets between the rows, on the way in above a Pod and on the way out below it, and in the trunks at
 * both sides. More Pods than eight, during a rollout, stand in further rows, so that nobody has to move for them.
 */
import { cardHeight, firstPlan, share, snug, TALLEST } from '../canvas/cards.js';
import { FLAT_TILE } from '../canvas/iso.js';
import { cardColumns, downTrack, seatsOf, tidy } from './k8s-layout.js';

const PLACES = 8; // in the first rows
const WIDE = { trunk: 40, gap: 10, top: 18, street: 36, last: 26, side: [132, 200], pod: 230, track: { width: 13, near: 10, lane: 0.1, marble: 3.3 } };
const TALL = { trunk: 16, gap: 8, beside: 18, first: 13, street: 24, track: { width: 10, near: 6.5, lane: 0.075, marble: 2.6 } };
/** How much room the words on a card take, next to each other. */
const WEIGHT = { deployment: 1.32, hpa: 1.05, pgbouncer: 1.25, db: 1.1, machine: 1.05 };
/** px that their names and longest figures need. Rather a zoom further out than text that is cut off. */
const LEAST = { deployment: 107, pgbouncer: 121, db: 108 };
const tooSlim = (at) => Object.entries(LEAST).some(([id, least]) => at.has(id) && at.get(id).w < least);
const weigh = (ids) => ids.map((id) => WEIGHT[id] ?? 1);
/** What a grid has to offer, best first: lines on every card, and the width of a Pod. */
const WISHES = [{ rows: 4, pod: 135 }, { rows: 4, pod: 104 }, { rows: 3, pod: 104 }];
const NARROW = [{ rows: 4, pod: 135 }, { rows: 4, pod: 76 }, { rows: 3, pod: 76 }];

const present = (nodes, ...ids) => ids.filter((id) => nodes.has(id));

/** Column and row of a place. In a wide window columns fill first, so that a new Pod stands to the right of the others. */
function cellOf(place, cols, flow) {
  if (flow === 'y') return { col: place % cols, row: Math.floor(place / cols) };
  if (place < PLACES) return { col: Math.floor(place / 2), row: place % 2 };
  return { col: (place - PLACES) % cols, row: 2 + Math.floor((place - PLACES) / cols) };
}

function wide({ nodes, places, seats, need }, { width, height }, wish, force) {
  const { trunk, gap, top, street, last, side: [slim, broad] } = WIDE;
  const cols = cardColumns(Math.min(seats, PLACES), 'x');
  const lines = 2 + Math.ceil(Math.max(0, seats - PLACES) / cols);
  const tall = Math.min(TALLEST, (height - top - (lines - 1) * street - last) / (lines + 1));
  const inner = width - 2 * trunk - (cols - 1) * gap;
  const side = Math.min(broad, Math.max(slim, inner - cols * wish.pod > 2 * 150 ? inner / (cols + 2) : slim));
  const w = Math.min(WIDE.pod, (inner - 2 * side) / cols);
  if (!force && (tall < cardHeight(wish.rows) || w < wish.pod)) return null;
  const slot = Math.max(tall, cardHeight(wish.rows));
  const podW = Math.max(w, wish.pod);
  const at = new Map();
  const stores = present(nodes, 'pgbouncer', 'db');
  const beside = [...present(nodes, 'locust', 'service').map((id, i) => ({ id, i, x: 0 })), ...stores.map((id, i) => ({ id, i: stores.length > 1 ? i : 0.5 }))].map((one) => ({ ...one, card: snug(side, slot, need(one.id)) }));
  const pod = snug(podW, slot, podNeed(places, need));
  const h = Math.max(pod.h, ...beside.map(({ card }) => card.h)); // of a row
  const line = (i) => top + i * (h + street);
  const pods = { x: side + trunk, w: cols * podW + (cols - 1) * gap };
  const right = pods.x + pods.w + trunk;
  // Next to a lone Pod there is nobody: it stands between both rows.
  const lone = seats === 1 ? { y: (line(0) + line(1)) / 2, ...pod } : null;
  for (const [id, place] of places) {
    const { col, row } = cellOf(place, cols, 'x');
    at.set(id, { x: pods.x + col * (podW + gap), ...(lone ?? { y: line(row), ...pod }) });
  }
  // Their middles at the middle of a row, where the ways to the Pods begin and end.
  for (const { id, i, x = right, card } of beside) at.set(id, { x, y: line(i) + (h - card.h) / 2, ...card });
  const above = present(nodes, 'deployment', 'hpa', 'machine');
  const under = pods.w >= above.length * 150 ? pods : { x: 0, w: right + side };
  const y = line(lines - 1) + h + last;
  share(weigh(above), under.x, under.w, Array(above.length - 1).fill(gap), 230).forEach(({ x, w: own }, i) => at.set(above[i], { x, y, ...snug(own, slot, need(above[i])) }));
  return { at, track: WIDE.track };
}

/** The Pods are all as high as the one that says the most. */
const podNeed = (places, need) => Math.max(1, ...[...places.keys()].map(need));

function tall({ nodes, places, seats, need }, { width, height }, wish, force) {
  const { gap, beside, first, street } = TALL;
  const cols = cardColumns(seats, 'y');
  const lines = Math.ceil(seats / cols);
  const trunk = lines > 1 ? TALL.trunk : 0;
  const w = Math.min(260, (width - 2 * trunk - (cols - 1) * gap) / cols);
  const own = Math.min(TALLEST, (height - 2 * first - (lines - 1) * street) / (lines + 2));
  if (!force && (own < cardHeight(wish.rows) || w < wish.pod)) return null;
  const slot = Math.max(own, cardHeight(wish.rows));
  const at = new Map();
  const row = (ids, y) => share(weigh(ids), 0, width, ids.slice(1).map((_, i) => (i === 0 ? beside : gap)), 260).forEach(({ x, w: each }, i) => at.set(ids[i], { x, y, ...snug(each, slot, need(ids[i])) }));
  const head = present(nodes, 'locust', 'service', 'deployment', 'hpa');
  row(head, 0);
  const pod = snug(w, slot, podNeed(places, need));
  const left = (width - cols * w - (cols - 1) * gap) / 2;
  const line = (i) => Math.max(0, ...head.map((id) => at.get(id).h)) + first + i * (pod.h + street);
  for (const [id, place] of places) {
    const { col, row: i } = cellOf(place, cols, 'y');
    at.set(id, { x: left + col * (w + gap), y: line(i), ...pod });
  }
  row(present(nodes, 'pgbouncer', 'db', 'machine'), line(lines - 1) + pod.h + first);
  if (!force && tooSlim(at)) return null;
  return { at, track: TALL.track };
}

/**
 * `window`: { flow, room: { width, height }, need }. `need(id)`: how many lines that card has to say; without it every card
 * is as high as its place. Returns a plan as described in canvas/cards.js.
 */
export function clusterCards(view, nodes, { flow, room, need = () => Infinity }) {
  const pods = [...nodes.values()].filter((n) => n.kind.id === 'pod');
  const seated = seatsOf(view);
  // Whoever the scheduler has found no room for stands behind the others.
  let outside = seated;
  const places = new Map(pods.map((pod) => [pod.id, pod.pending ? outside++ : pod.slot]));
  const grid = { nodes, places, need, seats: Math.max(1, outside, ...[...places.values()].map((place) => place + 1)) };
  return flow === 'x' ? firstPlan((...args) => wide(grid, ...args), room, WISHES) : firstPlan((...args) => tall(grid, ...args), room, NARROW);
}

// --- tracks, in tiles

const across = (node) => node.x + node.w / 2;
const down = (node) => node.y + node.d / 2;

/** Between cards that stand side by side or one below the other. */
export function cardTrack(from, to) {
  const y = Math.max(from.y, to.y);
  const height = Math.min(from.y + from.d, to.y + to.d) - y;
  if (to.x >= from.x + from.w && to.x - from.x - from.w < 3 && height > 1) return [{ x: from.x + from.w, y: y + height / 2 }, { x: to.x, y: y + height / 2 }];
  return downTrack(from, to);
}

/**
 * From the Service into a Pod and from there to the store: through the streets between the rows. null when the learner has
 * put the cards somewhere else, where these ways would lead through them.
 */
export function podCardTracks({ service, pod, store, pods }) {
  const left = Math.min(...pods.map((p) => p.x));
  const right = Math.max(...pods.map((p) => p.x + p.w));
  const top = Math.min(...pods.map((p) => p.y));
  const bottom = Math.max(...pods.map((p) => p.y + p.d));
  const px = (value) => value / FLAT_TILE;
  if (service.x + service.w < left && store.x > right) {
    const near = px(WIDE.track.near);
    const [enter, leave] = [left - px(WIDE.trunk / 2), right + px(WIDE.trunk / 2)];
    const from = { x: service.x + service.w, y: down(service) };
    const to = { x: store.x, y: down(store) };
    if (from.x > enter || to.x < leave) return null;
    // A lone Pod has the way in on its left and the way out on its right.
    if (pods.length === 1) return { into: tidy([from, { x: enter, y: from.y }, { x: enter, y: down(pod) }, { x: pod.x, y: down(pod) }]), out: tidy([{ x: pod.x + pod.w, y: down(pod) }, { x: leave, y: down(pod) }, { x: leave, y: to.y }, to]) };
    return {
      into: tidy([from, { x: enter, y: from.y }, { x: enter, y: pod.y - near }, { x: across(pod), y: pod.y - near }, { x: across(pod), y: pod.y }]),
      out: tidy([{ x: across(pod), y: pod.y + pod.d }, { x: across(pod), y: pod.y + pod.d + near }, { x: leave, y: pod.y + pod.d + near }, { x: leave, y: to.y }, to]),
    };
  }
  const near = px(TALL.track.near);
  if (service.y + service.d > top - near || store.y < bottom + near) return null;
  const from = { x: across(service), y: service.y + service.d };
  const to = { x: across(store), y: store.y };
  const [enter, leave] = [left - px(TALL.trunk / 2), right + px(TALL.trunk / 2)];
  const first = pod.y - top < 0.5;
  const last = bottom - pod.y - pod.d < 0.5;
  return {
    into: tidy([from, { x: from.x, y: top - near }, ...(first ? [] : [{ x: enter, y: top - near }, { x: enter, y: pod.y - near }]), { x: across(pod), y: pod.y - near }, { x: across(pod), y: pod.y }]),
    out: tidy([{ x: across(pod), y: pod.y + pod.d }, { x: across(pod), y: pod.y + pod.d + near }, ...(last ? [] : [{ x: leave, y: pod.y + pod.d + near }, { x: leave, y: bottom + near }]), { x: to.x, y: bottom + near }, to]),
  };
}
