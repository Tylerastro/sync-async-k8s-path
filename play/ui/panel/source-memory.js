/**
 * Remembers every generated source and which lines the last change touched, also while nobody looks at it: whoever opens
 * the app after moving a slider still sees what moved. DOM-free.
 */
import { changedLines } from '../diff.js';

export class SourceMemory {
  /** @param {object[]} mirrors  registerMirror() entries; the list may still grow */
  constructor(mirrors) {
    this.mirrors = mirrors;
    this.shown = new Map();
  }

  /** `fresh`: another question or environment, so nothing counts as changed. */
  see(state, { fresh = false } = {}) {
    if (fresh) this.shown.clear();
    for (const mirror of this.mirrors) {
      if (!mirror.when(state)) {
        this.shown.delete(mirror.id);
        continue;
      }
      const lines = mirror.lines(state.config, state);
      const before = this.shown.get(mirror.id);
      if (before && lines.join('\n') === before.lines.join('\n')) continue;
      this.shown.set(mirror.id, { lines, changed: before ? changedLines(before.lines, lines) : new Set() });
    }
  }

  /** { lines, changed: Set of line numbers } */
  get(id) {
    return this.shown.get(id) ?? { lines: [], changed: new Set() };
  }
}
