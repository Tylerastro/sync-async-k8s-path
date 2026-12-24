/**
 * Where a dragged thing may go: on a node (kind.drops) or on the ground (registerDropTarget). Both say in words what a
 * drop would do; dnd.js shows that at the pointer. What only one node takes may be dropped anywhere on the canvas: it goes
 * to that node, which lights up. Targets have elements for the tests: [data-node][data-drop-state] and
 * [data-ground="<target id>"].
 */
import { addDropZone, onDrag } from '../dnd.js';
import { h } from '../dom.js';
import { dropTargets } from '../registry.js';

/** From the bottom up. The boards on the canvas lie over all of these. */
const LAYERS = { anywhere: -3, ground: -2, node: -1 };

export function mountDrops(canvas, { scene }) {
  const states = new Map(); // node id -> 'ready' | 'over'
  let zones = [];

  const targetsOf = (node, payload) => (node.kind.drops ?? []).filter((drop) => drop.accepts(payload, canvas.view, node));

  function mark(id, state) {
    if (state === null) states.delete(id);
    else states.set(id, state);
    const el = scene.querySelector(`[data-node="${CSS.escape(id)}"]`);
    if (el) el.dataset.dropState = state ?? '';
    canvas.changed();
  }

  /** The nodes that take it, when it makes no difference on which of them it lands. */
  function takersOf(payload) {
    const takers = canvas.nodes.map((node) => ({ node, target: targetsOf(node, payload)[0] })).filter(({ target }) => target);
    return new Set(takers.map(({ target }) => target.id)).size === 1 ? takers : [];
  }

  let takers = [];
  addDropZone({
    layer: LAYERS.anywhere,
    rect: () => scene.getBoundingClientRect(),
    accepts: (payload) => {
      takers = takersOf(payload);
      return takers.length > 0;
    },
    onDrop: (payload) => takers[0].target.drop(payload, canvas.view, takers[0].node),
    onMove(payload) {
      const [{ node, target }] = takers;
      const effect = target.preview(payload, canvas.view, node);
      return takers.length > 1 ? effect : `${node.kind.chip(canvas.view, node).title}：${effect}`;
    },
    onHover: (state) => { for (const { node } of state === null ? [] : takers) mark(node.id, state); },
  });

  const outline = h('div', { class: 'ground-drop', hidden: true });
  scene.append(outline);

  for (const target of dropTargets) {
    addDropZone({
      layer: LAYERS.ground,
      rect: () => scene.getBoundingClientRect(),
      accepts: (payload) => target.accepts(payload, canvas.view),
      onDrop: (payload, point) => target.drop(payload, canvas.view, canvas.groundAt(point)),
      onMove: (payload) => target.preview(payload, canvas.view),
      onHover(state) {
        outline.hidden = state === null;
        outline.dataset.ground = target.id;
        outline.dataset.dropState = state ?? '';
        canvas.changed();
      },
    });
  }

  // Nodes come and go, so their zones are made for each drag.
  onDrag((payload) => {
    for (const remove of zones) remove();
    zones = [];
    for (const id of [...states.keys()]) mark(id, null);
    if (!payload) return;
    for (const node of canvas.nodes) {
      const [target] = targetsOf(node, payload);
      if (!target) continue;
      const { id } = node;
      const live = () => canvas.node(id);
      mark(id, 'ready');
      zones.push(addDropZone({
        layer: LAYERS.node,
        rect: () => canvas.rectOf(id),
        hit: (point) => canvas.isOver(id, point),
        accepts: () => live() !== null,
        onDrop: () => target.drop(payload, canvas.view, live()),
        onMove: () => target.preview(payload, canvas.view, live()),
        onHover: (state) => mark(id, state),
      }));
    }
  });

  return { stateOf: (id) => states.get(id) ?? null };
}
