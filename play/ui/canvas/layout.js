/**
 * Auto layout along the request path. DOM-free.
 *
 * Nodes with the same `group` stand together in a block; blocks follow each other by `order`. `lane: 'above' | 'below'`
 * puts a block beside the path instead of in it, next to the block named `beside`.
 *
 * `flow` is the direction of the path:
 *   'x'         left to right: along +x, for wide windows
 *   'diagonal'  top to bottom on an isometric page, for tall ones
 *   'y'         top to bottom on a flat page
 * `flat`: seen from above, where tracks need less room.
 */
import { HW, ZH } from './iso.js';

const GAP = { x: 2.1, diagonal: 1.1, y: 1.3 };
const FLAT_GAP = 3; // room for a line of lights that can be read
const ITEM_GAP = 0.9;
/** The label above a model needs room when something stands higher up on the page. */
const LABEL = 2.4;

/** Columns of a block with n places: Pods stand in twos and threes instead of one long row. */
export const columnsFor = (n) => (n <= 3 ? 1 : n <= 8 ? 2 : 3);

/** Nodes keep their place in a block while others come and go. */
export class Places {
  constructor() {
    this.groups = new Map();
  }

  /** ids in the order they appeared -> Map id -> place number */
  assign(group, ids) {
    const map = this.groups.get(group) ?? this.groups.set(group, new Map()).get(group);
    const wanted = new Set(ids);
    for (const id of map.keys()) if (!wanted.has(id)) map.delete(id);
    const taken = new Set(map.values());
    let next = 0;
    for (const id of ids) {
      if (map.has(id)) continue;
      while (taken.has(next)) next++;
      taken.add(next);
      map.set(id, next);
    }
    return map;
  }
}

function block(items, places, flow) {
  const map = places.assign(items[0].group, items.map((i) => i.id));
  const count = Math.max(...map.values()) + 1;
  const across = flow === 'y' ? count : columnsFor(count);
  const w = Math.max(...items.map((i) => i.w));
  const d = Math.max(...items.map((i) => i.d));
  const rows = Math.ceil(count / across);
  const cell = (id) => {
    const place = map.get(id);
    // Down the page in flat view, Pods stand side by side.
    return flow === 'y' ? { col: place % Math.min(across, 2), row: Math.floor(place / 2) } : { col: Math.floor(place / rows), row: place % rows };
  };
  const cols = flow === 'y' ? Math.min(across, 2) : across;
  const lines = flow === 'y' ? Math.ceil(count / 2) : rows;
  const width = cols * w + (cols - 1) * (flow === 'x' && cols > 1 ? ITEM_GAP * 1.9 : ITEM_GAP);
  const depth = lines * d + (lines - 1) * ITEM_GAP;
  const stepX = cols > 1 ? (width - w) / (cols - 1) : 0;
  return {
    items: items.map((item) => ({ item, dx: cell(item.id).col * stepX, dy: cell(item.id).row * (d + ITEM_GAP) })),
    w: width,
    d: depth,
    h: Math.max(...items.map((i) => i.h ?? 0)),
    port: items.length === 1 && count === 1 ? items[0].port ?? depth / 2 : depth / 2,
  };
}

/**
 * @param {{ id, group, order, lane?, beside?, w, d, h?, port? }[]} nodes  sizes in tiles; `port`: where the path crosses, along y
 * @returns {Map<string, { x: number, y: number }>} the corner of every node with the smallest x and y
 */
export function autoLayout(nodes, { flow = 'x', flat = false, places = new Places() } = {}) {
  const at = new Map();
  const groups = new Map();
  for (const node of nodes) (groups.get(node.group) ?? groups.set(node.group, []).get(node.group)).push(node);
  const blocks = [...groups].map(([id, items]) => ({ id, order: items[0].order, lane: items[0].lane ?? 'path', beside: items[0].beside, ...block(items, places, flow) }));
  blocks.sort((a, b) => a.order - b.order);
  const put = (b, x, y) => {
    b.x = x;
    b.y = y;
    for (const { item, dx, dy } of b.items) at.set(item.id, { x: x + dx, y: y + dy });
  };

  let cursor = 0;
  let last = null;
  for (const b of blocks.filter((b) => b.lane === 'path')) {
    if (flow === 'x') {
      put(b, cursor, -b.port);
      cursor += b.w + (flat ? FLAT_GAP : GAP.x);
    } else if (flow === 'y') {
      put(b, -b.w / 2, cursor);
      cursor += b.d + GAP.y;
    } else {
      // Half the height of a block on the page, in steps of (1, 1).
      const half = (b.w + b.d) / 4;
      cursor += last === null ? half : half + GAP.diagonal + LABEL + (b.h * ZH) / (2 * HW);
      put(b, cursor - b.w / 2, cursor - b.d / 2);
      cursor += half;
    }
    last = b;
  }
  const path = blocks.filter((b) => b.lane === 'path');
  for (const b of blocks.filter((b) => b.lane !== 'path')) {
    const host = path.find((p) => p.id === b.beside) ?? path[Math.floor(path.length / 2)];
    if (!host) put(b, 0, 0);
    else if (flow === 'y') put(b, b.lane === 'above' ? host.x + host.w + GAP.y : host.x - b.w - GAP.y, host.y);
    else put(b, host.x + (host.w - b.w) / 2, b.lane === 'above' ? host.y - b.d - ITEM_GAP * 2 : host.y + host.d + ITEM_GAP * 2);
  }
  return at;
}
