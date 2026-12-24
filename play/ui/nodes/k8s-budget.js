/**
 * The connection budget above the canvas: how many connections all Pods may open together, against what the other side
 * allows. The numbers follow from the settings; live are 現在 and the piece of the Pods that are shutting down. It takes the
 * place of the live equation in the missions that are about it.
 *
 * In the free build it opens on request, or by itself when it is used up: one line above the canvas, which needs the room, and
 * the rest over the canvas for whoever asks.
 */
import { h, setText } from '../dom.js';
import { formatNumber as n } from '../format.js';
import { closingConnections } from '../narrate-k8s.js';
import { budgetParts, openNow, showsBudget } from './budget.js';
import { registerStrip } from '../registry.js';

const PIECES = { pod: '一個 Pod', surge: '換版時多出來的 Pod', closing: '關閉中的 Pod', pool: 'PgBouncer 的 server 連線' };

function mountBudget() {
  const terms = h('p', { class: 'budget-terms' });
  const bars = h('div', { class: 'budget-bars' });
  const verdict = h('p', { class: 'budget-verdict' });
  const more = h('button', { type: 'button', class: 'budget-more', 'aria-expanded': 'false', onclick: () => open(!el.classList.contains('open')) }, '細節');
  const el = h('section', { class: 'budget', 'aria-label': '連線預算' }, h('h2', {}, '連線預算'), terms, bars, verdict, more);
  function open(yes) {
    el.classList.toggle('open', yes);
    more.setAttribute('aria-expanded', String(yes));
    setText(more, yes ? '收起' : '細節');
  }
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !el.classList.contains('open')) return;
    e.stopPropagation();
    open(false);
  });
  document.addEventListener('pointerdown', (e) => { if (!el.contains(e.target)) open(false); });
  let shape = '';
  let scales = [];
  let warns = false;

  function draw(parts) {
    const all = parts.terms.map(({ op, value, label, main }) => (op ? h('span', { class: main ? 'op main' : 'op' }, op) : h('span', { class: main ? 'bt main' : 'bt', title: label }, h('b', {}, value), h('small', {}, label))));
    const equals = parts.terms.findIndex(({ op }) => op === '＝'); // on a phone the result goes on a line of its own
    terms.replaceChildren(h('span', { class: 'budget-side' }, all.slice(0, equals)), h('span', { class: 'budget-side' }, all.slice(equals)));
    scales = parts.bars.map(({ pieces, limit }) => Math.max(limit, pieces.reduce((sum, p) => sum + p.size, 0), 1) * 1.04);
    bars.replaceChildren(...parts.bars.map(({ id, label, pieces, limit, fits }, i) => {
      const scale = scales[i];
      let from = 0;
      const total = pieces.reduce((sum, p) => sum + p.size, 0);
      const blocks = pieces.map(({ kind, size }) => {
        // A Pod that goes past the limit gets only a part of its pool, or nothing.
        const over = from + size > limit;
        const block = h('i', { class: `piece ${kind}${over ? ' over' : ''}`, title: PIECES[kind], style: `left:${(from / scale) * 100}%;width:${(size / scale) * 100}%` });
        from += size;
        return block;
      });
      return h('div', { class: 'budget-bar', dataset: { bar: id, fits: String(fits) } },
        h('span', { class: 'budget-label' }, label),
        h('span', { class: 'budget-track', role: 'img', 'aria-label': `${label}：最多 ${n(total)} 條，上限 ${n(limit)} 條` }, blocks, h('i', { class: 'open' }), h('i', { class: 'limit', style: `left:${(limit / scale) * 100}%` })),
        h('span', { class: 'budget-open' }));
    }));
  }

  return {
    el,
    get warns() { return warns; },
    brief(yes) {
      el.classList.toggle('brief', yes);
      if (!yes) open(false);
    },
    set(config, closing = 0) {
      const parts = budgetParts(config, { closing });
      const now = JSON.stringify([parts.terms, parts.bars]);
      el.dataset.tone = parts.verdict.tone;
      warns = parts.warns;
      setText(verdict, parts.verdict.text);
      if (now === shape) return;
      shape = now;
      draw(parts);
    },
    /** From the simulation. */
    live(view) {
      this.set(view.config, closingConnections(view.topo, view.config.pgbouncer.enabled));
      openNow(view).forEach(({ open, text }, i) => {
        const bar = bars.children[i];
        if (!bar) return;
        bar.querySelector('.open').style.width = `${Math.min(100, (open / scales[i]) * 100)}%`;
        setText(bar.lastChild, text);
      });
    },
  };
}

registerStrip({
  id: 'budget',
  order: 80,
  label: '連線預算',
  create({ store }) {
    const budget = mountBudget();
    const render = (state) => {
      budget.el.hidden = !showsBudget(state);
      budget.brief(state.mode === 'sandbox');
      if (!budget.el.hidden) budget.set(state.config);
    };
    store.subscribe(render);
    render(store.get());
    return { el: budget.el, warns: () => !budget.el.hidden && budget.warns, update: (view) => !budget.el.hidden && view.consistent && budget.live(view) };
  },
});
