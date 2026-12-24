/**
 * The message that a round is over: what it gave, next to the round before, and in one sentence where the requests stood at
 * the end. It comes up over the lower edge of the canvas, takes no focus, and goes with the first thing the learner does
 * next: a click or a tap anywhere else, Escape, or the next run.
 */
import { h, rich } from '../dom.js';
import { icon } from '../icons.js';
import { narrate, splitSentence } from '../narrate.js';
import { roundSummary } from './round-summary.js';

const ICONS = { ok: 'check', miss: 'cross', aside: 'restart' };

export function mountRoundResult(root, { store, engine }) {
  let frame = null;
  let bucket = null;
  let token = -1;
  let shown = null; // the lastRun it is about
  engine.onFrame((next) => {
    if (next.token !== token) {
      token = next.token;
      bucket = null;
    }
    bucket = next.buckets[next.buckets.length - 1] ?? bucket;
    frame = next;
  });

  function close() {
    if (shown === null) return;
    shown = null;
    root.hidden = true;
    root.replaceChildren();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', escape);
  }
  const away = (e) => { if (!root.contains(e.target)) close(); };
  const escape = (e) => { if (e.key === 'Escape') close(); };

  /** Where the requests stood when it ended, in the words of the line below the canvas. */
  function ending(state) {
    if (!frame?.snapshot) return '';
    const { kind, text } = narrate({ snapshot: frame.snapshot, bucket, config: state.config, phase: state.phase });
    return kind === 'idle' ? '' : splitSentence(text)[0];
  }

  function show(state) {
    const summary = roundSummary(state);
    if (!summary) return;
    close();
    shown = state.lastRun;
    const said = ending(state);
    root.replaceChildren(h('div', { class: 'rr-card', dataset: { tone: summary.tone } },
      h('header', {},
        h('span', { class: 'rr-icon', 'aria-hidden': 'true' }, icon(ICONS[summary.tone])),
        h('h2', {}, summary.title),
        h('span', { class: 'rr-label' }, summary.label),
        h('button', { type: 'button', class: 'btn small', dataset: { do: 'result-close' }, onclick: close }, '知道了')),
      summary.marks
        ? h('ul', { class: 'rr-marks' }, summary.marks.map((mark) => h('li', { class: mark.ok ? 'ok' : 'miss' }, icon(mark.ok ? 'check' : 'cross'), h('span', {}, mark.text))))
        : h('dl', { class: 'rr-figures' }, summary.figures.map(({ label, text, before }) => h('div', {}, h('dt', {}, label), h('dd', {}, text), before === null ? null : h('small', {}, `上一輪 ${before}`)))),
      summary.changed ? h('p', { class: 'rr-note' }, summary.changed) : null,
      summary.note ? h('p', { class: 'rr-note' }, rich(summary.note)) : null,
      said ? h('p', { class: 'rr-said' }, rich(said)) : null));
    root.hidden = false;
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', escape);
  }

  store.subscribe((state, prev) => {
    if (state.lastRun !== prev.lastRun && state.lastRun && state.phase === 'done') {
      // The frame the run ended with may come after the state that says so.
      const { lastRun } = state;
      requestAnimationFrame(() => { if (store.get().lastRun === lastRun && store.get().phase === 'done') show(store.get()); });
    } else if (shown !== null && (state.phase !== 'done' || state.lastRun !== shown || state.mission !== prev.mission || (state.revealed && !prev.revealed))) close();
  });
}
