/** What the handler board above the app and the handler editor in the inspector have in common. */
import { BLOCK_TYPES } from '../../sim/index.js';
import { h } from '../dom.js';

/** Names that still fit when a handler has many blocks. */
export const SHORT = { awaitIO: 'await', blockingIO: 'time.sleep', cpu: 'CPU', db: 'DB' };

/** The time of one block. A value the engine does not take is put back; the session says why. */
export function timeField({ session, index, key }) {
  const block = session.state.config.endpoint.program[index];
  const spec = BLOCK_TYPES[block.type];
  const field = h('input', {
    type: 'number', min: spec.min, max: spec.max, step: spec.step, value: block[spec.field], inputmode: 'numeric',
    'aria-label': `第 ${index + 1} 個，${spec.label}，毫秒`, dataset: { key },
    onchange() {
      const { program } = session.state.config.endpoint;
      const value = field.value === '' ? NaN : Number(field.value);
      if (!session.patch({ endpoint: { program: program.map((b, i) => (i === index ? { ...b, [spec.field]: value } : b)) } })) field.value = program[index][spec.field];
    },
  });
  return field;
}

/**
 * Rebuild a list without taking the focus from somebody who works with the keyboard. Elements that can have it carry
 * data-key. `next` names where it should go when the block it was on has moved; the first one that is there gets it.
 */
export function keepFocus(root, rebuild, next = []) {
  const had = root.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  rebuild();
  if (had === undefined) return;
  for (const key of [...next, had]) {
    const el = root.querySelector(`[data-key="${key}"]:not(:disabled)`);
    if (el) {
      el.focus({ preventScroll: true });
      return;
    }
  }
  root.querySelector('[data-key]:not(:disabled)')?.focus({ preventScroll: true });
}
