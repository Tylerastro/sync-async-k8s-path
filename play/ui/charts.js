/** Small time-series charts on canvas. Pointing at a second in one of them, with the mouse or the arrow keys, shows it in all. */
import { defaultFormat } from './chart-defs.js';
import { h, setText } from './dom.js';
import { historyOf } from './metrics/history.js';
import { chartsFor, gridValues } from './metrics/tile-defs.js';
import { charts as registered } from './registry.js';

const SANDBOX_WINDOW = 120;
const PAD = { top: 16, right: 8, bottom: 17, left: 8 };
const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';

/**
 * @returns {{ draw(): void, show(chartId: string | null): void }} draw() is called once per animation frame while the charts
 *   can be seen; show() brings one chart into view and marks it
 */
export function mountCharts(root, context) {
  const { store } = context;
  const history = historyOf(context);
  let views = [];
  let hoverT = null;
  let dirty = true;
  let seen = -1;
  let shown = '';
  const styles = getComputedStyle(document.documentElement);
  const color = (name, state) => styles.getPropertyValue(name === '--series' ? (state.config.endpoint.kind === 'sync' ? '--sync' : '--async') : name).trim();

  function build(state) {
    const ids = chartsFor(state);
    if (ids.join() === shown) return;
    shown = ids.join();
    views = ids.map((id) => {
      const chart = registered.get(id);
      const canvas = h('canvas', { role: 'img', tabindex: 0 });
      const values = chart.series.map(() => h('b', {}, '–'));
      const keys = chart.series.map((s, i) => h('span', { class: 'chart-key' }, chart.series.length > 1 ? [h('i'), s.label] : null, values[i], i === 0 && chart.unit ? h('small', {}, chart.unit) : null));
      const el = h('figure', { class: 'chart', dataset: { chart: id } }, h('figcaption', {}, h('span', { class: 'chart-title' }, chart.title), h('span', { class: 'chart-keys' }, keys)), canvas);
      canvas.addEventListener('pointermove', (e) => {
        const box = canvas.getBoundingClientRect();
        const [from, to] = span(store.get());
        point(from + ((e.clientX - box.left - PAD.left) / (box.width - PAD.left - PAD.right)) * (to - from));
      });
      canvas.addEventListener('pointerleave', () => point(null));
      canvas.addEventListener('blur', () => point(null));
      canvas.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -10, PageDown: 10 }[e.key];
        if (!step || !history.last) return;
        e.preventDefault();
        point(Math.min(history.last.t, Math.max(history.buckets[0].t, (hoverT ?? history.last.t) + step)));
      });
      return { chart, canvas, values, keys, el, g: canvas.getContext('2d'), width: 0, height: 0 };
    });
    root.replaceChildren(...views.map((v) => v.el));
    observer.disconnect();
    for (const v of views) observer.observe(v.canvas);
    dirty = true;
  }

  function point(t) {
    hoverT = t === null ? null : Math.round(t);
    dirty = true;
  }

  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const view = views.find((v) => v.canvas === entry.target);
      if (!view) continue;
      const ratio = Math.min(2, devicePixelRatio || 1);
      view.width = entry.contentRect.width;
      view.height = entry.contentRect.height;
      view.canvas.width = Math.round(view.width * ratio);
      view.canvas.height = Math.round(view.height * ratio);
      view.g.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    dirty = true;
  });

  function span(state) {
    if (state.seconds !== null) return [0, state.seconds];
    const end = Math.max(SANDBOX_WINDOW, state.t / 1000);
    return [end - SANDBOX_WINDOW, end];
  }

  function draw(view, state) {
    const { chart, g, width, height } = view;
    if (width === 0) return;
    const [from, to] = span(state);
    const { marks } = history;
    const here = history.buckets.filter((b) => b.t >= from);
    const ghost = state.seconds === null ? [] : history.previous;
    const limit = chart.limit?.(state.config);
    const format = chart.format ?? defaultFormat;
    const ink = (name) => color(name, state);
    let top = chart.floor ?? 1;
    for (const s of chart.series) for (const b of here) top = Math.max(top, s.get(b) ?? 0);
    for (const b of ghost) top = Math.max(top, chart.series[0].get(b) ?? 0);
    if (limit && limit.value <= top * 1.6) top = Math.max(top, limit.value);
    top *= 1.06;
    const x = (t) => PAD.left + ((t - from) / (to - from)) * (width - PAD.left - PAD.right);
    const y = (v) => height - PAD.bottom - (v / top) * (height - PAD.top - PAD.bottom);
    const rule = (at, tone) => {
      g.strokeStyle = tone;
      g.beginPath();
      g.moveTo(PAD.left, Math.round(at) + 0.5);
      g.lineTo(width - PAD.right, Math.round(at) + 0.5);
      g.stroke();
    };
    /** Text keeps its distance from the lines it may lie on. */
    const write = (text, tx, ty, { align = 'left', base = 'bottom', tone = '--dim' } = {}) => {
      g.textAlign = align;
      g.textBaseline = base;
      g.lineWidth = 3;
      g.lineJoin = 'round';
      g.strokeStyle = ink('--well');
      g.strokeText(text, tx, ty);
      g.fillStyle = ink(tone);
      g.fillText(text, tx, ty);
      g.lineWidth = 1;
    };
    g.clearRect(0, 0, width, height);
    g.font = `11px ${MONO}`;
    g.lineWidth = 1;
    const grid = gridValues(top);
    for (const v of grid) rule(y(v), ink('--line'));
    rule(y(0), ink('--line-2'));
    write(`${Math.round(from)}`, PAD.left, height - 1);
    write(`${Math.round(to)} 秒`, width - PAD.right, height - 1, { align: 'right' });

    // When something was changed, and which change it was: the numbers are those of the list above the charts.
    let lastLabel = -Infinity;
    marks.forEach((mark, i) => {
      const mx = Math.round(x(mark.t / 1000)) + 0.5;
      if (mx < PAD.left) return;
      g.strokeStyle = ink('--amber-fill');
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(mx, PAD.top - 2);
      g.lineTo(mx, height - PAD.bottom);
      g.stroke();
      if (mx - lastLabel < 12) return; // two numbers on one spot can be read by nobody
      lastLabel = mx;
      write(`${i + 1}`, Math.min(width - PAD.right - 4, Math.max(PAD.left + 4, mx)), PAD.top - 3, { align: 'center', tone: '--amber' });
    });

    const line = (data, get) => {
      g.beginPath();
      let pen = false;
      const lone = [];
      data.forEach((b, i) => {
        const v = get(b);
        if (v === null || v === undefined) { pen = false; return; }
        if (pen) g.lineTo(x(b.t), y(v));
        else {
          g.moveTo(x(b.t), y(v));
          if (data[i + 1] === undefined || (get(data[i + 1]) ?? null) === null) lone.push([x(b.t), y(v)]);
        }
        pen = true;
      });
      g.stroke();
      g.fillStyle = g.strokeStyle;
      for (const [px, py] of lone) g.fillRect(px - 2, py - 2, 4, 4); // a single second with data has no line
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';
    if (ghost.length > 1) {
      g.strokeStyle = ink('--dim');
      g.globalAlpha = 0.75;
      g.lineWidth = 1.5;
      g.setLineDash([1.5, 4]);
      line(ghost, chart.series[0].get);
      g.setLineDash([]);
      g.globalAlpha = 1;
    }
    if (limit && limit.value <= top) {
      g.strokeStyle = ink('--muted');
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      g.beginPath();
      g.moveTo(PAD.left, y(limit.value));
      g.lineTo(width - PAD.right, y(limit.value));
      g.stroke();
      g.setLineDash([]);
    }
    g.lineWidth = 2;
    [...chart.series].reverse().forEach((s) => {
      g.strokeStyle = ink(s.color);
      line(here, s.get);
    });
    for (const v of grid) write(format(v), PAD.left + 1, y(v) - 1);
    if (limit && limit.value <= top) {
      const above = y(limit.value) > PAD.top + 14;
      write(`${limit.label} ${limit.value === 100 && chart.unit === '%' ? '100%' : format(limit.value)}`, width - PAD.right - 1, y(limit.value) + (above ? -2 : 3), { align: 'right', base: above ? 'bottom' : 'top', tone: '--muted' });
    }

    const last = here[here.length - 1];
    const hovered = hoverT === null ? null : here.find((b) => b.t === hoverT);
    if (hovered) {
      const hx = Math.round(x(hovered.t)) + 0.5;
      g.strokeStyle = ink('--ink');
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(hx, PAD.top);
      g.lineTo(hx, height - PAD.bottom);
      g.stroke();
      for (const s of chart.series) {
        const v = s.get(hovered);
        if (v === null || v === undefined) continue;
        g.beginPath();
        g.arc(hx, y(v), 4, 0, Math.PI * 2);
        g.fillStyle = ink(s.color);
        g.strokeStyle = ink('--well');
        g.lineWidth = 2;
        g.stroke();
        g.fill();
      }
      const right = hx > width / 2;
      write(`${hovered.t} 秒`, hx + (right ? -6 : 6), PAD.top, { align: right ? 'right' : 'left', base: 'top', tone: '--ink' });
    }
    const current = hovered ?? last;
    chart.series.forEach((s, i) => {
      view.keys[i].style.setProperty('--key', ink(s.color));
      setText(view.values[i], current ? format(s.get(current)) : '–');
    });
    view.canvas.setAttribute('aria-label', `${chart.title}${hovered ? `，第 ${hovered.t} 秒` : ''}：${chart.series.map((s) => `${s.label} ${current ? format(s.get(current)) : '沒有資料'}`).join('，')}`);
  }

  store.subscribe((state, prev) => {
    if (['mission', 'topology', 'mode', 'config'].some((key) => state[key] !== prev[key])) build(state);
    if (state.config !== prev.config || state.seconds !== prev.seconds) dirty = true;
  });
  build(store.get());

  return {
    draw() {
      if (!dirty && history.version === seen) return;
      dirty = false;
      seen = history.version;
      const state = store.get();
      for (const view of views) draw(view, state);
    },
    show(id) {
      dirty = true;
      for (const { el, chart } of views) el.classList.toggle('is-shown', chart.id === id);
      const el = views.find((view) => view.chart.id === id)?.el;
      if (el) root.scrollTop = Math.max(0, el.offsetTop - root.offsetTop - 12);
    },
  };
}
