/**
 * The DOM side of the nodes. Each node has one element as large as its card on screen:
 *   <div class="node" data-node="locust" data-kind="locust" data-status="ok">
 *     <div class="node-card">                                         the parts of the node, see flat.js
 *     <button class="node-chip" data-chip="locust" aria-pressed>      the head of the card: label, focus, keyboard
 */
import { h, setText } from '../dom.js';

const STATUS_TEXT = { ok: '正常', busy: '忙碌', warn: '注意', bad: '有狀況', off: '沒在動' };

export function mountLabels(scene, { onChip, onKey }) {
  const layer = h('div', { class: 'scene-labels' });
  scene.append(layer);
  const items = new Map();

  function make(node) {
    const title = h('b');
    const figure = h('span', { class: 'chip-figure' });
    const chip = h('button', {
      type: 'button', class: 'node-chip', dataset: { chip: node.id }, 'aria-pressed': 'false', 'aria-describedby': 'node-keys',
      onclick: () => onChip(node.id), onkeydown: (e) => onKey(node.id, e),
    }, h('i', { class: 'dot', 'aria-hidden': 'true' }), title, figure);
    const el = h('div', { class: node.detail === 'compact' ? 'node compact' : 'node', dataset: { node: node.id, kind: node.kind.id } }, chip);
    layer.append(el);
    return { el, chip, title, figure };
  }

  return {
    layer,
    el: (id) => items.get(id)?.el ?? null,
    /** Elements for exactly these nodes. */
    sync(nodes, view) {
      for (const [id, item] of items) {
        if (nodes.has(id)) continue;
        item.el.remove();
        items.delete(id);
      }
      for (const node of nodes.values()) {
        if (items.has(node.id)) continue;
        items.set(node.id, make(node));
        this.fill(items.get(node.id), node, view);
      }
    },
    fill(item, node, view) {
      const { title, figure = '', status = 'ok', note = '', priority = false, spare = false } = node.kind.chip(view, node);
      setText(item.title, title);
      setText(item.figure, figure);
      item.figure.hidden = !figure;
      item.el.dataset.status = status;
      item.el.classList.toggle('has-priority', priority); // its figure stays where others lose theirs
      item.el.classList.toggle('is-spare', spare);
      const name = `${title}，${figure}${figure ? '，' : ''}${note || STATUS_TEXT[status]}`;
      if (item.chip.getAttribute('aria-label') !== name) item.chip.setAttribute('aria-label', name);
      item.chip.title = note;
    },
    select(selected) {
      for (const [id, item] of items) {
        item.chip.setAttribute('aria-pressed', String(selected === id));
        item.el.classList.toggle('is-selected', selected === id);
      }
    },
    update(view, nodes, { selected, wanted }) {
      this.select(selected);
      for (const node of nodes.values()) {
        const item = items.get(node.id);
        this.fill(item, node, view);
        item.el.classList.toggle('is-wanted', wanted.has(node.id));
      }
    },
    /** `box`: where the card is, in px of the canvas. */
    place(id, box, scale) {
      const item = items.get(id);
      if (!item) return;
      item.el.style.cssText = `width:${box.width.toFixed(1)}px;height:${box.height.toFixed(1)}px;transform:translate(${box.x.toFixed(1)}px,${box.y.toFixed(1)}px);z-index:50`;
      item.chip.style.transform = `scale(${scale})`;
    },
  };
}
