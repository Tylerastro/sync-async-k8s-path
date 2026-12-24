/** The figures that matter now, each with its course over the run, and the others behind 更多. A tile opens the full charts at its own. */
import { defaultFormat } from '../chart-defs.js';
import { h, setText } from '../dom.js';
import { historyOf } from './history.js';
import { averageOf, MAIN, tilesFor } from './tile-defs.js';

const SVG = 'http://www.w3.org/2000/svg';
/** Free build has no end: the tiles then show the last minute. */
const FREE_SECONDS = 60;
/** At 20x a figure would change twenty times a second, too fast to read. */
const EVERY_MS = 220;
const HIGH = 24;

const colorOf = (name, state) => `var(${name === '--series' ? (state.config.endpoint.kind === 'sync' ? '--sync' : '--async') : name})`;

function shape(tag, cls) {
  const el = document.createElementNS(SVG, tag);
  el.setAttribute('class', cls);
  return el;
}

/** Stretches with data as [[x, y], ...]: a second in which nothing finished is a gap, not a zero. */
function stretches(buckets, { get, bridge = 0 }, { from, to }, top) {
  const all = [];
  let open = null;
  let before = -Infinity;
  for (const bucket of buckets) {
    const value = get(bucket);
    if (value === null || value === undefined || bucket.t < from || bucket.t > to) {
      if (bucket.t - before >= bridge) open = null;
      continue;
    }
    before = bucket.t;
    if (!open) all.push(open = []);
    open.push([(((bucket.t - from) / (to - from)) * 100).toFixed(2), (HIGH - 1.5 - (value / top) * (HIGH - 4)).toFixed(2)]);
  }
  return all;
}
/** The bucket a figure is read from: the last one, or one shortly before that has a value. */
const readFrom = (buckets, { get, bridge = 0 }) => {
  const last = buckets.at(-1) ?? null;
  return buckets.slice(-1 - bridge).findLast((b) => (get(b) ?? null) !== null) ?? last;
};
const lineOf = (parts) => parts.map((points) => `M${points.map((p) => p.join(' ')).join('L')}${points.length === 1 ? 'h.8' : ''}`).join('');
const areaOf = (parts) => parts.filter((points) => points.length > 1).map((points) => `M${points[0][0]} ${HIGH}L${points.map((p) => p.join(' ')).join('L')}L${points.at(-1)[0]} ${HIGH}Z`).join('');

export function mountTiles(root, context) {
  const { store, engine, shell } = context;
  const history = historyOf(context);
  const row = h('div', { class: 'tiles' });
  const more = h('button', { type: 'button', class: 'tiles-more', dataset: { do: 'tiles-more' }, title: '其他指標', onclick: () => { all = !all; showAll(); } });
  root.append(h('span', { class: 'sim-label', title: '這些數字都是模擬出來的' }, '模擬'), row, more);
  let all = false; // as the learner left it, for as long as the page is open
  let tiles = [];
  let shown = '';
  let seen = -1;
  let last = 0;
  let timer = null;
  let open = null; // chart the drawer is at

  function make(tile) {
    const value = h('b', {}, '–');
    const unit = h('small');
    const aside = h('span', { class: 'tile-aside' });
    const area = shape('path', 'spark-area');
    const ghost = shape('path', 'spark-ghost');
    const line = shape('path', 'spark-line');
    const svg = shape('svg', 'spark');
    for (const [key, text] of [['viewBox', `0 0 100 ${HIGH}`], ['preserveAspectRatio', 'none'], ['aria-hidden', 'true']]) svg.setAttribute(key, text);
    svg.append(area, ghost, line);
    const el = h('button', { type: 'button', class: 'tile', dataset: { tile: tile.id, opens: tile.chart }, 'aria-controls': 'drawer', 'aria-expanded': 'false', title: '看完整圖表', onclick: () => press(tile) },
      h('span', { class: 'tile-title' }, tile.title, aside), h('span', { class: 'tile-value' }, value, unit), svg);
    return { def: tile, el, value, unit, aside, area, ghost, line };
  }

  function press(tile) {
    if (open === tile.chart) shell.closeDrawer();
    else shell.openDrawer(tile.chart);
  }

  function build(state) {
    const next = tilesFor(state);
    const now = next.map((tile) => tile.id + tile.chart).join();
    if (now === shown) return;
    shown = now;
    tiles = next.map(make);
    row.replaceChildren(...tiles.map((tile) => tile.el));
    showAll();
    mark();
    draw();
  }

  function showAll() {
    tiles.forEach(({ el }, i) => { el.hidden = !all && i >= MAIN; });
    more.hidden = tiles.length <= MAIN;
    more.setAttribute('aria-expanded', String(all));
    setText(more, all ? '收起' : '更多');
    if (all) row.scrollLeft = row.scrollWidth; // in a narrow window the new ones are further along
  }

  function draw() {
    clearTimeout(timer);
    timer = null;
    last = performance.now();
    seen = history.version;
    const state = store.get();
    const end = Math.max(FREE_SECONDS, history.last?.t ?? 0);
    const span = state.seconds === null ? { from: end - FREE_SECONDS, to: end } : { from: 0, to: state.seconds };
    const ghosts = state.seconds === null ? [] : history.previous;
    const here = history.buckets.filter((b) => b.t >= span.from);
    for (const { def, el, value, unit, aside, area, ghost, line } of tiles) {
      const bucket = readFrom(history.buckets, def);
      const whole = def.whole !== undefined && state.phase === 'done' && state.lastRun !== null;
      const figure = whole ? def.whole(state.lastRun.result) : !bucket ? null : def.over ? averageOf(history.buckets, def) : def.get(bucket);
      const known = figure !== null && figure !== undefined;
      const words = known ? def.says?.(bucket) ?? null : null;
      const [number, scale = ''] = (def.format ?? defaultFormat)(figure).split(' '); // '1.1 秒'
      setText(value, words ?? number);
      el.title = whole ? '整輪的平均。看完整圖表' : '看完整圖表';
      setText(unit, whole ? '平均' : known && !words ? scale || (def.unit?.(bucket, state.config) ?? '') : '');
      setText(aside, known && !whole ? def.aside?.(bucket) ?? '' : '');
      el.dataset.tone = (known && def.tone?.(bucket, state.config)) || 'plain';
      const top = Math.max(def.floor ?? 1, ...[...here, ...ghosts].map((b) => def.get(b) ?? 0));
      const nothing = here.every((b) => !def.get(b)); // a red line for no failures at all would only alarm
      const parts = stretches(here, def, span, top);
      line.setAttribute('d', lineOf(parts));
      area.setAttribute('d', areaOf(parts));
      ghost.setAttribute('d', lineOf(stretches(ghosts, def, span, top)));
      el.style.setProperty('--spark', nothing ? 'var(--line-2)' : colorOf(def.color, state));
    }
  }

  function due() {
    if (history.version === seen || timer !== null) return;
    const wait = EVERY_MS - (performance.now() - last);
    if (wait <= 0) draw();
    else timer = setTimeout(draw, wait);
  }

  function mark() {
    for (const { el, def } of tiles) el.setAttribute('aria-expanded', String(open === def.chart));
  }
  shell.onDrawer((isOpen, chartId) => {
    open = isOpen ? chartId ?? open ?? 'rps' : null;
    mark();
  });

  // The drawer stands on the tiles, however tall they are.
  new ResizeObserver(() => root.parentElement.style.setProperty('--tiles-h', `${root.offsetHeight}px`)).observe(root);
  // A row that does not fit scrolls sideways; a wheel over it should too.
  row.addEventListener('wheel', (e) => {
    if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    row.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  engine.onFrame(due);
  store.subscribe((state, prev) => {
    if (['mission', 'topology', 'mode', 'config'].some((key) => state[key] !== prev[key])) build(state);
    if (state.seconds !== prev.seconds || state.phase !== prev.phase) draw();
    else due();
  });
  build(store.get());
}
