/** "Show me": from a knob or an action to the node that has it, with the right side of the panel up. */
import { knobKeys } from '../canvas/scene.js';

let page = null;

/** Called once by the inspector; whoever has no context of its own (the strips) can use showKnob() as well. */
export function useLocator({ canvas, shell }) {
  page = { canvas, shell };
}

export const nodeWithAction = (canvas, action) => canvas.nodes.find((node) => node.kind.actions?.(canvas.view, node).some((a) => a.id === action)) ?? null;
/** What the button of that action says, or null. */
export const actionLabel = (canvas, id) => (canvas.view.consistent && nodeWithAction(canvas, id)?.kind.actions(canvas.view, nodeWithAction(canvas, id)).find((one) => one.id === id).label) || null;
export const nodeWithKnob = (canvas, key) => canvas.nodes.find((node) => (key === 'endpoint.program' ? node.kind.runsHandler : node.kind.switch === key || knobKeys(node.kind).includes(key))) ?? null;

/** The palette item that brings the knob's component along, such as PgBouncer while it is not there. */
export const itemWithKnob = (key) => document.querySelector(`.item[data-keys~="${key}"]:not([aria-disabled])`);

/** Open the inspector of a node, or of nothing at all. */
function showNode(id) {
  const { canvas, shell } = page;
  canvas.select(id);
  shell.showPanel('inspector');
}

/** Bring one knob in front of the learner, ready for the keyboard. */
export function showKnob(key) {
  const { canvas, shell } = page;
  const node = nodeWithKnob(canvas, key);
  // The handler is edited on the canvas, with blocks from the palette; what is not there yet comes from there too.
  const item = key === 'endpoint.program' ? document.querySelector('.handler-board .surplus [data-key^="cut-"]') ?? document.querySelector('.item.is-wanted') ?? document.querySelector('.handler-board button:not([hidden])') : node ? null : itemWithKnob(key);
  if (item) {
    if (shell.sheets.matches) shell.showPanel(null);
    item.scrollIntoView({ block: 'nearest', inline: 'center' });
    item.focus({ preventScroll: true });
    return;
  }
  showNode(node?.id ?? null);
  point(node?.kind.switch === key ? '[data-action="remove"]' : `[data-knob="${key}"], [data-covers~="${key}"]`);
}

export function showAction(id) {
  const node = nodeWithAction(page.canvas, id);
  if (!node) return;
  showNode(node.id);
  point(`[data-action="${id}"]`);
}

function point(selector) {
  const el = document.querySelector(`#inspector :is(${selector})`);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  const target = el.matches('button') ? el : el.querySelector('input:checked, input[type="range"], input, button, select');
  target?.focus({ preventScroll: true });
  el.classList.remove('is-shown');
  void el.offsetWidth; // so that the same knob flashes again
  el.classList.add('is-shown');
}
