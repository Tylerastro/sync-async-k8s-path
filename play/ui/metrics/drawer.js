/** The full charts, in a drawer that stands on the tiles: this run, the one before it, and when a knob was turned. */
import { mountCharts } from '../charts.js';
import { h, setText } from '../dom.js';
import { formatNumber } from '../format.js';
import { historyOf } from './history.js';

/** Older changes scroll out of the list; their lines stay in the charts. */
const MARKS_SHOWN = 6;

export function mountDrawer(root, context) {
  const { shell, store } = context;
  const history = historyOf(context);
  const ghost = h('span', { class: 'k-ghost' });
  const markKey = h('span', { class: 'k-mark' }, '改動的時刻');
  const marks = h('ol', { class: 'chart-marks', 'aria-label': '這一輪改過什麼' });
  const close = h('button', { type: 'button', class: 'btn small', dataset: { do: 'drawer-close' }, onclick: () => shell.closeDrawer() }, '收起圖表');
  const box = h('div', { class: 'charts', role: 'group', 'aria-label': '圖表' });
  root.append(h('header', {}, h('p', { class: 'legend-line' }, h('b', {}, '模擬'), h('span', { class: 'k-now' }, '這一輪'), ghost, markKey), close), marks, box);
  const charts = mountCharts(box, context);
  let seen = null;

  function legend() {
    const past = store.get().seconds !== null && history.previous.length > 1;
    ghost.hidden = !past;
    setText(ghost, history.previousLabel ? `上一輪：${history.previousLabel}` : '上一輪');
    markKey.hidden = history.marks.length > 0; // the list says it better
    const key = history.marks.map((mark) => `${mark.t}${mark.label}`).join('|');
    if (key === seen) return;
    seen = key;
    marks.hidden = history.marks.length === 0;
    marks.replaceChildren(...history.marks.map((mark, i) => h('li', { value: i + 1 }, h('b', {}, String(i + 1)), `${formatNumber(mark.t / 1000)} 秒　${mark.label}`)).slice(-MARKS_SHOWN));
  }

  shell.onDrawer((open, id) => {
    if (!open) return;
    legend();
    close.focus({ preventScroll: true });
    charts.show(id);
  });
  /** Called every frame. */
  return () => {
    if (root.hidden) return;
    legend();
    charts.draw();
  };
}
