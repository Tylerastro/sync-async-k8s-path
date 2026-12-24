/** One live equation above the canvas: the one a mission names in `formula`, or the learner's choice in free build. */
import { FORMULAS } from './formulas.js';
import { h, rich, setText } from './dom.js';
import { registerStrip } from './registry.js';

/** Numbers that change faster than this cannot be read. */
const REFRESH_MS = 400;

/** About how many px a label in a bar needs: a Chinese character is twice as wide as a digit. */
const widthOf = (text) => 12 + [...text].reduce((sum, char) => sum + (char > '\u2e80' ? 12 : 7), 0);

function createStrip({ store }) {
  let choice = 'little';
  let shape = '';
  let lastAt = -Infinity;
  let live = [];
  const title = h('h2');
  const select = h('select', { 'aria-label': '看哪一條式子', onchange: () => { choice = select.value; shape = ''; lastAt = -Infinity; refresh(); } },
    Object.entries(FORMULAS).map(([id, { label }]) => h('option', { value: id }, label)));
  const terms = h('p', { class: 'formula-terms' });
  const bars = h('div', { class: 'formula-bars', 'aria-hidden': 'true' });
  const note = h('p', { class: 'formula-note' });
  const el = h('section', { class: 'formula-strip', 'aria-label': '用模擬數字代入的算式', hidden: true }, h('div', { class: 'formula-head' }, title, select), terms, h('div', { class: 'formula-read' }, bars, note));

  const idOf = (state) => (state.mode === 'sandbox' ? choice : state.mission?.formula);

  function build(reading) {
    live = [];
    const text = (tag, cls) => {
      const node = h(tag, { class: cls });
      live.push(node);
      return node;
    };
    terms.replaceChildren(...reading.terms.map((term) => (term.op ? h('span', { class: 'op' }, term.op) : h('span', { class: term.main ? 'term main' : 'term' }, text('b'), text('small')))));
    bars.replaceChildren(...reading.bars.map((bar) => h('div', { class: 'formula-bar' }, bar.label ? h('span', { class: 'bar-label' }, bar.label) : null,
      h('div', { class: 'bar-track' }, bar.parts.map((part) => {
        const fill = text('span', 'bar-part');
        fill.dataset.tone = part.tone;
        return fill;
      })))));
  }

  function show(reading) {
    const now = JSON.stringify([reading.terms.map((t) => t.op ?? 0), reading.bars.map((b) => b.parts.length)]);
    if (now !== shape) {
      shape = now;
      build(reading);
    }
    let i = 0;
    for (const term of reading.terms) {
      if (term.op) continue;
      setText(live[i++], term.value);
      setText(live[i++], term.label);
    }
    for (const bar of reading.bars) {
      for (const part of bar.parts) {
        const node = live[i++];
        node.style.flexBasis = `${Math.min(1, Math.max(0, part.share)) * 100}%`;
        node.dataset.tone = part.tone;
        setText(node, part.share * node.parentElement.clientWidth < widthOf(part.text) ? '' : part.text);
      }
    }
    if (note.dataset.text !== reading.note) {
      note.dataset.text = reading.note;
      note.replaceChildren(...rich(reading.note));
    }
  }

  function wait() {
    shape = '';
    live = [];
    terms.replaceChildren();
    bars.replaceChildren();
    note.dataset.text = '';
    note.textContent = idOf(store.get()) === 'demand' && store.get().config.load.waitMax === 0 ? 'constant(0) 沒有等待間隔，每個 user 永遠有一個請求在路上。' : '開始跑之後，這裡會用模擬的數字代入算式。';
  }

  let bucket = null;
  function refresh() {
    const state = store.get();
    const id = idOf(state);
    el.hidden = !id;
    if (!id) return;
    select.hidden = state.mode !== 'sandbox';
    title.hidden = state.mode === 'sandbox';
    select.value = id;
    setText(title, FORMULAS[id].title);
    const reading = bucket && state.t > 0 ? FORMULAS[id].read({ bucket, config: state.config }) : null;
    el.classList.toggle('is-empty', !reading && state.mode === 'mission'); // the panel of a narrow window has no room for a promise
    if (reading) show(reading);
    else wait();
  }

  store.subscribe((state, prev) => {
    if (state.mission === prev.mission && state.mode === prev.mode && !(state.t === 0 && prev.t > 0)) return;
    bucket = null;
    lastAt = -Infinity;
    refresh();
  });
  new ResizeObserver(refresh).observe(el); // which words fit into the bars; also when it opens
  return {
    el,
    update(view) {
      if (view.bucket === bucket || view.time - lastAt < REFRESH_MS) return;
      lastAt = view.time;
      bucket = view.bucket;
      refresh();
    },
  };
}

registerStrip({ id: 'formula-strip', order: 91, label: '算式', create: createStrip });
