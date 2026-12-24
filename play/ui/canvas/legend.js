/** What the colours of the lines and of the blocks mean. */
import { h } from '../dom.js';
import { LIGHTS } from './lights.js';

const BLOCKS = [['ok', '有餘裕'], ['warn', '快滿了'], ['full', '滿了，有人在等'], ['off', '沒用到']];
const KEY = 'play.legend.v1';

/** Closed until somebody asks for it, and then as they left it, also on the next visit. */
export function mountLegend(corner) {
  const list = h('ul', { id: 'legend-list', class: 'legend-list' },
    h('li', { class: 'legend-head' }, '線：這一段的狀況'),
    ...['ok', 'wait', 'fail', 'idle'].map((id) => h('li', { dataset: { light: id } }, h('i', { class: 'led', style: `--c:${LIGHTS[id].color}` }), LIGHTS[id].label)),
    h('li', { class: 'legend-head' }, '區塊：這個零件的壓力'),
    ...BLOCKS.map(([level, label]) => h('li', {}, h('i', { class: 'gauge', dataset: { level } }), label)));
  const toggle = h('button', { type: 'button', class: 'corner-btn', dataset: { do: 'legend' }, 'aria-controls': 'legend-list', onclick: () => {
    open(list.hidden);
    try { localStorage.setItem(KEY, list.hidden ? 'closed' : 'open'); } catch { /* storage blocked: for this visit only */ }
  } }, '圖例');
  const open = (yes) => {
    list.hidden = !yes;
    toggle.setAttribute('aria-expanded', String(yes));
  };
  open(savedOpen());
  corner.append(toggle, list);
  return { list };
}

function savedOpen() {
  try {
    return localStorage.getItem(KEY) === 'open';
  } catch {
    return false;
  }
}
