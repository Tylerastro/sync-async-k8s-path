/**
 * 元件盤: what can be put on the canvas right now, in groups. Every item is a button that can also be dragged: click, tap
 * or Enter does the same as the drop. Items come from registerPalette(). Nothing here knows an item by name.
 *
 * An item shows its picture, its name and, if it has one, a count. What it does and why it is not available stands in its
 * tip. A question shows only the items it uses.
 */
import { makeDraggable } from '../dnd.js';
import { h, reducedMotion } from '../dom.js';
import { paletteGroups, paletteSources } from '../registry.js';
import { hideTip, withTip } from '../tip.js';
import { miniature } from './kit.js';

const MINI = { width: 58, height: 46, scale: 0.6 };

/** The items of all sources for a state: [{ ...item, group, source }]. Items with offered: false are left out. */
export function offeredItems(state) {
  return paletteSources.flatMap((source) => source.items(state).filter((item) => item && item.offered !== false).map((item) => ({ ...item, group: source.group })));
}

export function mountPalette(root, { store, session, canvas }) {
  const title = h('h2', { class: 'palette-title' }, '元件盤');
  const body = h('div', { class: 'palette-body' });
  root.append(title, body);
  let shown = '';
  let live = new Map(); // id -> item, always the latest

  function use(id) {
    const item = live.get(id);
    if (!item) return;
    if (item.enabled === false) {
      session.notify(item.reason ?? '現在還不能用這個。', 'ask');
      return;
    }
    item.use(session);
  }

  /** What the tip says, and a screen reader after the name. */
  const wordsOf = ({ note, enabled, reason, hint }) => [note, enabled === false ? reason : hint].filter(Boolean).join('。');

  /** `twin`: another item has the same name, so the note has to tell them apart. */
  function card(item, twin) {
    const el = h('button', {
      type: 'button', class: 'item', dataset: { item: item.id, keys: (item.keys ?? []).join(' '), tone: item.tone ?? 'wood' },
      'aria-label': `${item.label}。${wordsOf(item)}`,
      'aria-disabled': item.enabled === false ? 'true' : null, onclick: () => use(item.id),
    }, miniature(item.mini, { ...MINI, ...item.miniOptions }), h('b', {}, item.label), twin ? h('small', {}, item.note) : null, item.badge ? h('i', { class: 'item-count' }, item.badge) : null);
    makeDraggable(el, {
      payload: () => (live.get(item.id)?.enabled === false ? null : { away: '放到畫布上', ...live.get(item.id)?.payload }),
      ghost: () => h('div', { class: 'ghost-model' }, miniature(item.mini, { width: 110, height: 88, scale: 1.1, lift: (item.miniOptions?.lift ?? -5) * 1.8 })),
    });
    return withTip(el, () => wordsOf(live.get(item.id) ?? item));
  }

  function render(state) {
    const items = offeredItems(state);
    live = new Map(items.map((item) => [item.id, item]));
    const now = JSON.stringify(items.map(({ id, group, label, note, badge, hint, enabled, reason }) => [id, group, label, note, badge, hint, enabled, reason]));
    if (now === shown) return;
    shown = now;
    const focused = document.activeElement?.closest?.('[data-item]')?.dataset.item;
    const groups = new Map();
    for (const item of items) (groups.get(item.group) ?? groups.set(item.group, []).get(item.group)).push(item);
    hideTip();
    const order = (id) => paletteGroups.get(id)?.order ?? 999;
    body.replaceChildren(...[...groups].sort((a, b) => order(a[0]) - order(b[0])).map(([id, list]) => h('section', { class: 'palette-group', dataset: { group: id }, 'aria-label': paletteGroups.get(id)?.label ?? id }, list.map((item) => card(item, items.some((other) => other !== item && other.label === item.label))))));
    if (items.length === 0) body.append(h('p', { class: 'palette-empty' }, '這一題不用加元件。'));
    if (focused) body.querySelector(`[data-item="${CSS.escape(focused)}"]`)?.focus();
    canvas.highlight(canvas.highlighted); // the new elements do not carry the mark yet
  }

  // The strip on a phone scrolls sideways; a wheel over it should too.
  body.addEventListener('wheel', (e) => {
    if (body.scrollWidth <= body.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    body.scrollBy({ left: e.deltaY, behavior: reducedMotion.matches ? 'auto' : 'instant' });
    e.preventDefault();
  }, { passive: false });

  store.subscribe((state, prev) => {
    if (['mode', 'mission', 'topology', 'config', 'runIndex', 'phase'].some((key) => state[key] !== prev[key])) render(state);
  });
  render(store.get());
}
