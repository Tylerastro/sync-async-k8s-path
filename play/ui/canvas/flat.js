/**
 * Every node as a card. A card is the lower part of the node's element in labels.js; the label is its head. On it stand the
 * parts of the node, one block each: its name, how full it is, and in a colour whether that is a problem (nodes/gauge.js).
 * Without a plan (cards.js) a card is as large as what it says; with one it has the size of its place and one line per part.
 */
import { h, setText } from '../dom.js';
import { gaugesOf, NARROW } from './cards.js';
import { levelOfFigures } from './gauge.js';
import { FLAT_TILE } from './iso.js';

/** Blocks on a card that may take the room it likes. */
const MOST = 8;

export function mountFlatCards(labels) {
  const cards = new Map();

  function make() {
    const list = h('div', { class: 'gauges' });
    return { el: h('div', { class: 'node-card' }, list), list, rows: [], level: 'off' };
  }

  function dress(card, node, place) {
    const { el } = card;
    el.dataset.card = node.id;
    el.classList.toggle('wide', !place && !!node.kind.runsHandler && node.detail !== 'compact');
    el.classList.toggle('planned', !!place);
    el.classList.toggle('narrow', !!place && place.w < NARROW);
    const [width, height, row] = place ? [`${place.w}px`, `${place.h}px`, `${place.row}px`] : ['', '', ''];
    if (el.style.width !== width) el.style.width = width;
    if (el.style.height !== height) el.style.height = height;
    el.style.setProperty('--row', row);
    // The head stays inside its card.
    const chip = el.nextElementSibling;
    if (chip && chip.style.width !== width) chip.style.width = width;
  }

  function fill(card, node, view, place) {
    const figures = node.kind.figures(view, node);
    card.level = levelOfFigures(figures);
    const gauges = place ? gaugesOf(figures, place) : gaugesOf(figures, { w: Infinity, rows: MOST, terse: false });
    while (card.rows.length > gauges.length) card.rows.pop().row.remove();
    while (card.rows.length < gauges.length) {
      const parts = { name: h('span', { class: 'g-name' }), value: h('b', { class: 'g-value' }), more: h('span', { class: 'g-more' }) };
      const row = h('div', { class: 'gauge' }, parts.name, parts.value, parts.more);
      card.list.append(row);
      card.rows.push({ ...parts, row });
    }
    card.list.classList.toggle('single', gauges.length < 2);
    const resting = view.snapshot.t === 0; // nothing runs yet: the line below a figure would be one more row of zeros
    gauges.forEach(({ name, value, more = '', level }, i) => {
      const { row, ...parts } = card.rows[i];
      setText(parts.name, name);
      setText(parts.value, value);
      setText(parts.more, resting ? '' : more);
      if (row.dataset.level !== level) row.dataset.level = level;
    });
  }

  const drop = (card) => {
    const chip = card.el.nextElementSibling;
    if (chip) chip.style.width = '';
    card.el.remove();
  };

  return {
    /** `places`: Map id -> its place in the plan, or null. The inspector has what does not fit. */
    update(view, nodes, places) {
      for (const [id, card] of cards) {
        if (nodes.has(id)) continue;
        drop(card);
        cards.delete(id);
      }
      for (const node of nodes.values()) {
        const host = labels.el(node.id);
        if (!cards.has(node.id)) cards.set(node.id, make());
        const card = cards.get(node.id);
        if (card.el.parentNode !== host) host.prepend(card.el);
        const place = places?.get(node.id) ?? null;
        dress(card, node, place);
        fill(card, node, view, place);
      }
    },
    /** The worst level among the parts of a node, also of those the card has no room for. */
    levelOf: (id) => cards.get(id)?.level ?? 'off',
    /** In tiles, for the layout. */
    sizeOf(id, place) {
      const { el } = cards.get(id);
      return { w: (place?.w ?? el.offsetWidth) / FLAT_TILE, d: (place?.h ?? el.offsetHeight) / FLAT_TILE, h: 0, port: undefined };
    },
    place(id, scale) {
      const card = cards.get(id);
      if (card) card.el.style.transform = `scale(${scale})`;
    },
  };
}
