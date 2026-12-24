/**
 * The load curve: users over time. Two views of one curve:
 *   - the editor, in the inspector of Locust (control of the knob `load.curve`). Everything a drag does also works with
 *     arrow keys, the two number fields and the buttons. Editing arithmetic is in curve-math.js.
 *   - a line above the canvas that the run plays through; it opens the editor.
 * There is one editor for the page, whichever inspector it stands in at the moment.
 */
import { C3_CURVE } from '../sim/k8s/index.js';
import { usersAt } from '../sim/index.js';
import {
  canRemove, curvePath, curveScale, curveSpan, hitTest, insertPoint, isLevel, middleAfter, movePoint, moveSegment,
  presetCurve, pullToGoal, removePoint, snapUsers, startAt, usersStep,
} from './curve-math.js';
import { mayChange } from './canvas/offers.js';
import { h, setText } from './dom.js';
import { formatNumber } from './format.js';
import { showKnob } from './panel/locate.js';
import { registerControl, registerStrip } from './registry.js';

const SVG = 'http://www.w3.org/2000/svg';
const s = (tag, attributes = {}) => {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
};

const APPLY_MS = 80;
const DRAG_FROM = 4;
const TOP = 12;
const BOTTOM = 20;
const LEFT = 48; // the numbers of users stand here, beside the first point and not under it
const RIGHT = 12;
const USER_LINES = [100, 1000, 2500, 5000];
const PRESETS = [
  { id: 'fixed', label: '固定' },
  { id: 'steps', label: '階梯' },
  { id: 'spike', label: '尖峰' },
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const steps = (topology) => (topology === 'k8s' ? C3_CURVE : undefined);

function timeTicks({ from, to }, width) {
  const step = [5, 10, 20, 30, 60, 120, 300, 600].find((n) => ((to - from) / n) * 46 <= width) ?? 1200;
  const ticks = [];
  for (let t = from; t <= to + 1e-6; t += step) ticks.push(t);
  return ticks;
}

function createEditor({ store, session }) {
  let curve = store.get().config.load.curve; // what is on screen: ahead of the config while dragging
  let selected = Math.max(0, curve.length - 2);
  let drag = null;
  let timer = null;
  let frozen = null; // the time axis stays put during a drag
  let width = 0;
  let height = 0;

  const lines = s('g', { class: 'curve-lines' });
  const labels = s('g', { class: 'curve-labels' });
  const area = s('path', { class: 'curve-area' });
  const past = s('path', { class: 'curve-past' });
  const goalPath = s('path', { class: 'curve-goal' });
  const path = s('path', { class: 'curve-path' });
  const hot = s('path', { class: 'curve-hot' });
  const svg = s('svg', { 'aria-hidden': 'true' });
  svg.append(lines, area, past, goalPath, path, hot, labels);
  const handles = h('div', { class: 'curve-points', role: 'group', 'aria-label': '負載曲線的點' });
  const head = h('div', { class: 'curve-head', hidden: true }, h('span', {}));
  const plot = h('div', { class: 'curve-plot' }, svg, head, handles);

  const seconds = h('input', { type: 'number', min: 0, step: 1, inputmode: 'decimal', 'aria-label': '這個點的時間，秒', onchange: () => typed({ t: seconds.value }) });
  const users = h('input', { type: 'number', min: 0, max: 5000, step: 10, inputmode: 'numeric', 'aria-label': '這個點的 users', onchange: () => typed({ users: users.value }) });
  const which = h('span', { class: 'curve-which' });
  const add = h('button', { type: 'button', class: 'btn small', dataset: { do: 'curve-add' }, onclick: () => insertAt(middleAfter(curve, selected)) }, '加一個點');
  const remove = h('button', { type: 'button', class: 'btn small', dataset: { do: 'curve-remove' }, onclick: () => dropPoint(selected) }, '刪掉');
  const again = h('button', { type: 'button', class: 'btn small', dataset: { do: 'curve-again' }, hidden: true, onclick: () => commit(startAt(curve, now())) }, '曲線再走一次');
  const presets = h('div', { class: 'segs', role: 'group', 'aria-label': '換成預設曲線' }, PRESETS.map(({ id, label }) =>
    h('button', { type: 'button', class: 'seg', dataset: { preset: id }, onclick: () => usePreset(id) }, h('span', {}, label))));
  const el = h('div', { class: 'curve-strip', role: 'group', 'aria-label': '負載曲線', hidden: true },
    presets,
    plot,
    h('div', { class: 'curve-row' }, which, h('span', { class: 'curve-field' }, seconds, '秒'), h('span', { class: 'curve-field' }, users, '人')),
    h('div', { class: 'curve-row' }, add, remove, again));

  const now = () => Math.round(store.get().t / 1000);
  const inSandbox = () => store.get().mode === 'sandbox';
  const goal = () => {
    const target = session.target();
    return target?.load.mode === 'curve' ? target.load.curve : null;
  };
  const span = () => frozen ?? curveSpan(curve, store.get().seconds);
  const scaleNow = () => {
    const scale = curveScale(span(), { width: width - LEFT - RIGHT, height: height - TOP - BOTTOM, top: TOP });
    return { ...scale, x: (t) => LEFT + scale.x(t), t: (x) => scale.t(x - LEFT) };
  };

  // --- changing the curve

  function push() {
    timer = null;
    session.set('load.curve', curve);
  }
  /** Show a new curve now and hand it to the simulator, at most every APPLY_MS during a drag. */
  function commit(next, { live = false } = {}) {
    if (same(next, curve)) return;
    curve = next;
    selected = Math.min(selected, curve.length - 1);
    draw();
    // Before the start nothing plays the curve yet, and changing the panels under a finger would move the page.
    if (live && ['idle', 'done'].includes(store.get().phase)) return;
    if (live) timer ??= setTimeout(push, APPLY_MS);
    else {
      clearTimeout(timer);
      push();
    }
  }

  function insertAt(t, count) {
    const added = insertPoint(curve, t, count);
    if (added.index < 0) {
      session.notify('曲線上的點夠多了，先刪掉幾個。', 'bad');
      return -1;
    }
    selected = added.index;
    commit(added.curve);
    return added.index;
  }

  function dropPoint(index) {
    if (!canRemove(curve, index)) {
      session.notify(index === 0 ? '起點不能刪，可以上下移動。' : '曲線至少要兩個點。', 'bad');
      return;
    }
    const refocus = handles.contains(document.activeElement);
    selected = Math.max(0, index - 1);
    commit(removePoint(curve, index));
    if (refocus) handles.children[selected]?.focus();
  }

  function usePreset(id) {
    const { config, seconds: length, topology } = store.get();
    const preset = presetCurve(id, { users: config.load.users, seconds: length, steps: steps(topology) });
    selected = preset.length - 2;
    commit(inSandbox() ? startAt(preset, now()) : preset);
  }

  function typed(change) {
    const [key, raw] = Object.entries(change)[0];
    const value = raw === '' ? NaN : Number(raw);
    if (Number.isFinite(value)) commit(movePoint(curve, selected, { [key]: value }, store.get().seconds ?? Infinity));
    draw();
  }

  // --- pointer

  const local = (e) => {
    const box = plot.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const from = (e) => ({ dx: e.clientX - drag.start.x, dy: e.clientY - drag.start.y });

  plot.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    const at = local(e);
    const hit = hitTest(curve, scaleNow(), at.x, at.y, e.pointerType === 'touch' ? 24 : 16);
    if (!hit) return;
    e.preventDefault();
    plot.setPointerCapture(e.pointerId);
    frozen = span();
    drag = { hit, at, start: { x: e.clientX, y: e.clientY }, before: curve, moved: false };
    if (hit.kind === 'point') select(hit.index);
  });

  plot.addEventListener('pointermove', (e) => {
    if (!drag) {
      const at = local(e);
      const hit = e.pointerType === 'mouse' ? hitTest(curve, scaleNow(), at.x, at.y) : null;
      hover(hit);
      return;
    }
    const { dx, dy } = from(e);
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_FROM) return;
      drag.moved = true;
      // A slope has no height of its own to move: pulling it makes a corner there.
      if (drag.hit.kind === 'segment' && !isLevel(curve, drag.hit.index)) {
        const index = insertAt(Math.round(scaleNow().t(drag.at.x)));
        if (index < 0) { drag = null; return; }
        drag.before = curve;
        drag.hit = { kind: 'point', index };
      }
      plot.classList.add('grabbing');
      hover(drag.hit);
    }
    const scale = scaleNow();
    const { hit, before } = drag;
    const level = (start) => snapUsers(scale.users(scale.y(start) + dy));
    if (hit.kind === 'segment') {
      const next = moveSegment(before, hit.index, level(before[hit.index].users));
      const target = goal();
      const wanted = target?.length === next.length && isLevel(target, hit.index) ? target[hit.index].users : null;
      const near = wanted !== null && Math.abs(scale.y(wanted) - scale.y(next[hit.index].users)) <= 9;
      commit(near ? moveSegment(next, hit.index, wanted) : next, { live: true });
      return;
    }
    const start = before[hit.index];
    const t = Math.abs(dx) < DRAG_FROM ? start.t : Math.round(scale.t(scale.x(start.t) + dx));
    commit(pullToGoal(movePoint(before, hit.index, { t, users: level(start.users) }, frozen.to), goal(), hit.index, scale), { live: true });
  });

  const release = (e) => {
    if (!drag) return;
    const { hit, moved, at, before } = drag;
    drag = null;
    plot.classList.remove('grabbing');
    if (e.type === 'pointercancel') commit(before);
    else if (!moved && hit.kind === 'segment') {
      insertAt(Math.round(scaleNow().t(at.x)));
      handles.children[selected]?.focus({ preventScroll: true });
    } else if (!moved) handles.children[hit.index]?.focus({ preventScroll: true });
    clearTimeout(timer);
    push();
    frozen = null;
    draw();
  };
  plot.addEventListener('pointerup', release);
  plot.addEventListener('pointercancel', release);
  plot.addEventListener('pointerleave', () => { if (!drag) hover(null); });

  function hover(hit) {
    plot.classList.toggle('can-grab', hit !== null);
    const segment = hit?.kind === 'segment' && isLevel(curve, hit.index);
    hot.setAttribute('d', segment ? curvePath(curve, scaleNow(), { from: curve[hit.index - 1].t, to: curve[hit.index].t }) : '');
    [...handles.children].forEach((el, i) => el.classList.toggle('hot', hit?.kind === 'point' && hit.index === i));
  }

  // --- keyboard

  handles.addEventListener('focusin', (e) => select([...handles.children].indexOf(e.target)));
  handles.addEventListener('keydown', (e) => {
    const p = curve[selected];
    const big = e.shiftKey ? 5 : 1;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      dropPoint(selected);
      return;
    }
    const down = usersStep(Math.max(0, p.users - 1));
    const change = {
      ArrowUp: { users: p.users + usersStep(p.users) * big },
      ArrowDown: { users: p.users - down * big },
      ArrowRight: { t: p.t + big },
      ArrowLeft: { t: p.t - big },
    }[e.key];
    if (!change) return;
    e.preventDefault();
    commit(movePoint(curve, selected, change, span().to));
  });

  function select(index) {
    if (index < 0 || index === selected) return;
    selected = index;
    draw();
  }

  // --- drawing

  function draw() {
    if (el.hidden || width === 0) return;
    const range = span();
    const scale = scaleNow();
    const base = height - BOTTOM;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    lines.replaceChildren(...USER_LINES.map((n) => s('line', { x1: LEFT, x2: width - RIGHT, y1: scale.y(n), y2: scale.y(n) })), s('line', { x1: LEFT, x2: width - RIGHT, y1: base, y2: base, class: 'base' }));
    const ticks = timeTicks(range, width).map((t, i, all) => {
      const label = s('text', { x: scale.x(t), y: height - 4, 'text-anchor': i === 0 ? 'start' : i === all.length - 1 && scale.x(t) > width - 30 ? 'end' : 'middle' });
      label.textContent = i === 0 ? `${t} 秒` : t;
      return label;
    });
    labels.replaceChildren(...ticks, ...USER_LINES.filter((n) => n !== 2500 || height > 170).map((n) => {
      const label = s('text', { x: LEFT - 10, y: scale.y(n) + 4, 'text-anchor': 'end', class: 'users' });
      label.textContent = formatNumber(n);
      return label;
    }));
    const line = curvePath(curve, scale, range);
    path.setAttribute('d', line);
    area.setAttribute('d', `${line}L${scale.x(range.to)},${base}L${scale.x(range.from)},${base}Z`);
    const target = goal();
    goalPath.setAttribute('d', target && !same(target, curve) ? curvePath(target, scale, range) : '');
    while (handles.children.length > curve.length) handles.lastChild.remove();
    while (handles.children.length < curve.length) handles.append(h('button', { type: 'button', class: 'curve-point', 'aria-roledescription': '曲線上的點，方向鍵移動，Delete 刪除' }));
    curve.forEach((p, i) => {
      const dot = handles.children[i];
      dot.style.transform = `translate(${scale.x(p.t)}px, ${scale.y(p.users)}px)`;
      dot.setAttribute('aria-label', `第 ${i + 1} 點：${formatNumber(p.t, Number.isInteger(p.t) ? 0 : 1)} 秒，${formatNumber(p.users)} 人`);
      dot.classList.toggle('selected', i === selected);
    });
    const p = curve[selected];
    setText(which, `第 ${selected + 1} 點`);
    if (drag?.hit.kind === 'segment') hover(drag.hit);
    if (document.activeElement !== seconds || drag) seconds.value = p.t;
    if (document.activeElement !== users || drag) users.value = p.users;
    seconds.disabled = selected === 0;
    remove.disabled = !canRemove(curve, selected);
    playhead();
  }

  function playhead() {
    if (el.hidden || width === 0) return;
    const { t, phase } = store.get();
    const range = span();
    const scale = scaleNow();
    const at = Math.min(range.to, Math.max(range.from, t / 1000));
    head.hidden = phase === 'idle';
    again.hidden = !(inSandbox() && t / 1000 > curve[curve.length - 1].t);
    if (head.hidden) {
      past.setAttribute('d', '');
      return;
    }
    const x = scale.x(at);
    const base = height - BOTTOM;
    past.setAttribute('d', at > range.from ? `${curvePath(curve, scale, { from: range.from, to: at })}L${x},${base}L${scale.x(range.from)},${base}Z` : '');
    head.style.transform = `translateX(${x}px)`;
    head.classList.toggle('left', x > width - 90);
    head.classList.toggle('low', usersAt(curve, t) > 1200);
  }

  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    height = entry.contentRect.height;
    draw();
  }).observe(plot);

  let busy = false;
  store.subscribe((state, prev) => {
    if (busy) return;
    const on = state.config.load.mode === 'curve';
    // The sandbox never ends, so a curve switched on late has to start now, and a reset takes it back to second 0.
    if (on && inSandbox() && !drag) {
      const { curve: set } = state.config.load;
      const live = state.phase !== 'idle' && state.phase !== 'done';
      const switchedOn = prev.config.load.mode !== 'curve' && prev.mode === state.mode;
      // Nobody drew this curve yet: carry on with the number of users there is.
      const untouched = switchedOn && same(set, state.knobs.find((k) => k.key === 'load.curve').default);
      const next = startAt(untouched ? presetCurve('fixed', { users: state.config.load.users }) : set, live ? (switchedOn ? now() : set[0].t) : 0);
      if (!same(next, set)) {
        busy = true;
        session.set('load.curve', next);
        busy = false;
      }
    }
    refresh();
  });

  let shown = {};
  function refresh() {
    const state = store.get();
    const on = state.config.load.mode === 'curve';
    if (el.hidden === on) {
      el.hidden = !on;
      if (!on) return;
    }
    if (!on) return;
    const { curve: set } = state.config.load;
    if (!drag && timer === null && !same(set, curve)) {
      curve = set;
      selected = Math.max(0, curve.length - 2);
    }
    const key = { config: state.config, runIndex: state.runIndex, seconds: state.seconds, mission: state.mission };
    if (Object.keys(key).some((k) => key[k] !== shown[k])) {
      shown = key;
      draw();
    }
  }
  refresh();
  return { el, playhead, users: (count) => setText(head.firstChild, `${formatNumber(count)} 人`) };
}

let editor = null;
const editorOf = (context) => (editor ??= createEditor(context));

/** The curve as a thin line above the canvas, with what has been so far filled in. */
function createLine({ store, session }) {
  const HEIGHT = 34;
  const area = s('path', { class: 'curve-area' });
  const past = s('path', { class: 'curve-past' });
  const goalPath = s('path', { class: 'curve-goal' });
  const path = s('path', { class: 'curve-path' });
  const svg = s('svg', { 'aria-hidden': 'true' });
  svg.append(area, past, goalPath, path);
  const head = h('i', { class: 'curve-line-head', hidden: true });
  const plot = h('span', { class: 'curve-line-plot' }, svg, head);
  const count = h('b');
  const edit = h('span', { class: 'curve-line-edit' });
  const el = h('button', { type: 'button', class: 'curve-line', hidden: true, dataset: { do: 'curve-open' }, onclick: () => showKnob('load.curve') },
    h('span', { class: 'curve-line-title' }, '負載曲線'), plot, count, edit);
  let width = 0;
  let range = { from: 0, to: 60 };

  const scaleNow = () => curveScale(range, { width, height: HEIGHT - 6, top: 4 });
  const closed = (line, from, to, scale) => `${line}L${scale.x(to)},${HEIGHT}L${scale.x(from)},${HEIGHT}Z`;

  function draw() {
    const { config, seconds } = store.get();
    el.hidden = config.load.mode !== 'curve';
    setText(edit, mayChange(store.get(), 'load.curve') ? '編輯' : '看 Locust');
    if (el.hidden || width === 0) return;
    const { curve } = config.load;
    range = curveSpan(curve, seconds);
    const scale = scaleNow();
    svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    const line = curvePath(curve, scale, range);
    path.setAttribute('d', line);
    area.setAttribute('d', closed(line, range.from, range.to, scale));
    const target = session.target()?.load;
    goalPath.setAttribute('d', target?.mode === 'curve' && !same(target.curve, curve) ? curvePath(target.curve, scale, range) : '');
    playhead();
  }

  function playhead() {
    if (el.hidden || width === 0) return;
    const { t, phase, config } = store.get();
    const at = Math.min(range.to, Math.max(range.from, t / 1000));
    const scale = scaleNow();
    head.hidden = phase === 'idle';
    head.style.transform = `translateX(${scale.x(at).toFixed(1)}px)`;
    past.setAttribute('d', !head.hidden && at > range.from ? closed(curvePath(config.load.curve, scale, { from: range.from, to: at }), range.from, at, scale) : '');
    if (phase === 'idle') setText(count, `最多 ${formatNumber(Math.max(...config.load.curve.map((p) => p.users)))} 人`);
  }

  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    draw();
  }).observe(plot);
  store.subscribe((state, prev) => {
    if (['config', 'seconds', 'runIndex', 'mission'].some((key) => state[key] !== prev[key])) draw();
  });
  draw();
  return { el, playhead, users: (n) => { if (store.get().phase !== 'idle') setText(count, `現在 ${formatNumber(n)} 人`); } };
}

registerStrip({
  id: 'curve-strip',
  order: 90,
  label: '負載曲線',
  create(context) {
    const line = createLine(context);
    editorOf(context); // it also starts a curve that is switched on in the middle of a free run
    const inUse = ({ state }) => state.config.load.mode === 'curve';
    return {
      el: line.el,
      update(view) {
        if (!inUse(view)) return;
        const { users } = view.snapshot.topology.attacker;
        editor.users(users);
        line.users(users);
      },
      frame(view) {
        if (!inUse(view)) return;
        editor.playhead();
        line.playhead();
      },
    };
  },
});

registerControl({
  key: 'load.curve',
  create({ session }) {
    const { el: strip } = editorOf({ session, store: session.store });
    const value = h('span', { class: 'knob-value' });
    const text = h('p', { class: 'knob-help' });
    const use = h('button', { type: 'button', class: 'btn small', dataset: { do: 'curve-use' }, onclick: () => session.set('load.mode', 'curve') }, '改用曲線');
    return {
      el: h('div', { class: 'knob' }, h('div', { class: 'knob-head' }, h('span', { class: 'knob-label' }, '負載曲線'), value), strip, text, use),
      update({ config }) {
        const { curve, mode } = config.load;
        const on = mode === 'curve';
        setText(value, on ? `最多 ${formatNumber(Math.max(...curve.map((p) => p.users)))} 人` : '沒在用');
        setText(text, on ? '拖點改時間和人數，拖平的線段移動整階，點一下線段加一個點。縱軸是平方根刻度，10 人和 1,000 人才都看得清楚，所以等速增加畫出來是彎的。' : '讓人數隨時間變化：階梯、尖峰，或自己拉一條。');
        use.hidden = on;
      },
    };
  },
});
