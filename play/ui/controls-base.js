/** Built-in controls: slider with number field, segmented choice, switch, wait_time. */
import { getPath } from '../sim/index.js';
import { h, setText } from './dom.js';
import { formatKnobValue, formatNumber } from './format.js';
import { registerControl, registerKnobGroup } from './registry.js';

registerKnobGroup('load', { label: '流量', order: 10 });
registerKnobGroup('endpoint', { label: '端點', order: 20 });
registerKnobGroup('server', { label: '伺服器', order: 30 });
registerKnobGroup('pool', { label: '連線池', order: 40 });
registerKnobGroup('db', { label: '資料庫', order: 50 });
registerKnobGroup('memory', { label: '記憶體', order: 60 });
registerKnobGroup('probe', { label: '旁觀者', order: 70 });

const TRACK = 1000;
/** Live updates while a slider moves: often enough to feel live, rare enough not to flood the simulator. */
const APPLY_MS = 80;

/** Slider position <-> value. Wide ranges get a curve so that 50 and 200 users are not the same pixel. */
function sliderScale(knob) {
  const span = knob.max - knob.min;
  const power = span / knob.step >= 150 ? 2.2 : 1;
  const decimals = Math.max(0, Math.ceil(-Math.log10(knob.step)));
  return {
    toTrack: (value) => Math.round(((value - knob.min) / span) ** (1 / power) * TRACK),
    toValue(track) {
      const raw = knob.min + (track / TRACK) ** power * span;
      const step = power > 1 && knob.integer && raw < 100 ? Math.min(knob.step, 5) : knob.step;
      const snapped = Math.round(raw / step) * step;
      return Number(Math.min(knob.max, Math.max(knob.min, snapped)).toFixed(decimals));
    },
  };
}

function help(knob, id) {
  return knob.help ? h('p', { class: 'knob-help', id: `${id}-help` }, knob.help) : null;
}

registerControl({
  type: 'number',
  create({ knob, session, id }) {
    const scale = sliderScale(knob);
    let target = null;
    let timer = null;
    let pending = null;
    const flush = () => {
      timer = null;
      if (pending === null) return;
      const value = pending;
      pending = null;
      session.set(knob.key, value);
    };
    const push = (value) => {
      pending = value;
      show(value);
      timer ??= setTimeout(flush, APPLY_MS);
    };
    const range = h('input', { type: 'range', min: 0, max: TRACK, step: 1, id: `${id}-range`, 'aria-label': knob.label, 'aria-describedby': knob.help ? `${id}-help` : null });
    const field = h('input', { type: 'number', min: knob.min, max: knob.max, step: knob.integer ? 1 : knob.step, id, inputmode: 'decimal' });
    const mark = h('span', { class: 'knob-target', hidden: true });
    const show = (value) => {
      range.value = scale.toTrack(value);
      range.style.setProperty('--fill', `${range.value / 10}%`);
      range.setAttribute('aria-valuetext', formatKnobValue(knob, value));
      if (document.activeElement !== field || pending !== null) field.value = value;
    };
    range.addEventListener('input', () => {
      const track = Number(range.value);
      const near = target !== null && Math.abs(scale.toTrack(target) - track) <= 14;
      push(near ? target : scale.toValue(track));
    });
    range.addEventListener('change', flush);
    range.addEventListener('keydown', (e) => {
      const steps = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (!steps) return;
      e.preventDefault();
      const now = pending ?? getPath(session.state.config, knob.key);
      const next = Math.min(knob.max, Math.max(knob.min, now + steps * knob.step));
      push(Number(next.toFixed(3)));
      flush();
    });
    field.addEventListener('change', () => {
      const value = field.value === '' ? NaN : Number(field.value);
      if (!session.set(knob.key, value)) field.value = getPath(session.state.config, knob.key);
    });
    const el = h('div', { class: 'knob' },
      h('div', { class: 'knob-head' },
        h('label', { class: 'knob-label', for: id }, knob.label),
        h('span', { class: 'knob-num' }, field, knob.unit ? h('span', { class: 'knob-unit' }, knob.unit) : null)),
      h('div', { class: 'knob-track' }, range, mark),
      h('div', { class: 'knob-ends', 'aria-hidden': 'true' }, [knob.min, knob.max].map((end) => h('span', {}, formatNumber(end, Number.isInteger(end) ? 0 : 1)))),
      help(knob, id));
    return {
      el,
      update({ config }, goal) {
        const value = getPath(config, knob.key);
        if (pending === null) show(value);
        target = goal ? getPath(goal, knob.key) : null;
        mark.hidden = target === null || target === value;
        if (!mark.hidden) {
          mark.style.setProperty('--at', scale.toTrack(target) / TRACK);
          mark.title = `目標 ${formatNumber(target, Number.isInteger(target) ? 0 : 1)}`;
        }
      },
    };
  },
});

registerControl({
  type: 'enum',
  create({ knob, session, id }) {
    const inputs = knob.options.map((option, i) =>
      h('label', { class: 'seg' },
        h('input', { type: 'radio', name: id, value: option.value, id: `${id}-${i}`, onchange: () => { if (!session.set(knob.key, option.value)) sync(); } }),
        h('span', {}, option.label)));
    const sync = () => {
      const value = getPath(session.state.config, knob.key);
      for (const label of inputs) label.firstChild.checked = label.firstChild.value === value;
    };
    const el = h('fieldset', { class: 'knob' }, h('legend', { class: 'knob-label' }, knob.label), h('div', { class: knob.options.length > 2 ? 'segs stacked' : 'segs' }, inputs), help(knob, id));
    return {
      el,
      update: sync,
    };
  },
});

registerControl({
  type: 'boolean',
  create({ knob, session, id }) {
    const input = h('input', { type: 'checkbox', id, role: 'switch', onchange: () => session.set(knob.key, input.checked) });
    return {
      el: h('div', { class: 'knob knob-switch' }, h('label', { class: 'knob-label', for: id }, knob.label), input, help(knob, id)),
      update({ config }) {
        input.checked = getPath(config, knob.key);
      },
    };
  },
});

registerControl({
  key: 'load.waitMin',
  create({ session, id }) {
    const apply = (waitMin, waitMax) => session.patch({ load: { waitMin, waitMax } });
    const seg = (value, label, onchange) => h('label', { class: 'seg' }, h('input', { type: 'radio', name: `${id}-kind`, value, onchange }), h('span', {}, h('code', {}, label)));
    const none = seg('constant', 'constant(0)', () => apply(0, 0));
    const some = seg('between', 'between(a, b)', () => apply(1, 3));
    const number = (label, onchange) => h('input', { type: 'number', min: 0, max: 10, step: 0.1, 'aria-label': label, inputmode: 'decimal', onchange });
    const read = () => {
      if (!apply(Number(min.value), Number(max.value))) sync(session.state);
    };
    const min = number('wait_time 最短，秒', read);
    const max = number('wait_time 最長，秒', read);
    const range = h('div', { class: 'pair' }, min, h('span', {}, '到'), max, h('span', { class: 'knob-unit' }, '秒'));
    const sync = ({ config }) => {
      const { waitMin, waitMax } = config.load;
      const constant = waitMin === 0 && waitMax === 0;
      none.firstChild.checked = constant;
      some.firstChild.checked = !constant;
      range.hidden = constant;
      if (document.activeElement !== min) min.value = waitMin;
      if (document.activeElement !== max) max.value = waitMax;
    };
    return {
      covers: ['load.waitMax'],
      say: ({ load }) => (load.waitMin === 0 && load.waitMax === 0 ? 'constant(0)' : `between(${load.waitMin}, ${load.waitMax})`),
      el: h('fieldset', { class: 'knob' }, h('legend', { class: 'knob-label' }, 'wait_time'), h('div', { class: 'segs' }, none, some), range,
        h('p', { class: 'knob-help' }, '每個 user 收到回應後，等多久才送下一個請求。')),
      update: sync,
    };
  },
});
