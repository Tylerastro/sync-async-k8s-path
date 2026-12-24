/**
 * The selected node, built from its registered kind: what it is, its figures now, what can be done to it, its knobs and the
 * source they write. With nothing selected: the knobs of the question, or in free build all of them.
 */
import { h, rich, setText } from '../dom.js';
import { formatKnobValue } from '../format.js';
import { icon } from '../icons.js';
import { getPath } from '../../sim/index.js';
import { nextAction } from '../canvas/offers.js';
import { controls, knobGroups, mirrors } from '../registry.js';
import { chooseTab, tabKeys } from '../tabs.js';
import { hasEffect, knobPlan, mirrorsOf, restartNote, startLine } from './inspector-data.js';
import { useLocator } from './locate.js';
import { SourceMemory } from './source-memory.js';
import { scrollToChange, sourceView } from './source-view.js';

const FIGURES_EVERY_MS = 250;

export function mountInspector(root, context) {
  const { store, session, canvas, shell } = context;

  const memory = new SourceMemory(mirrors);
  /** Groups the learner opened stay open when the list is built again. */
  const opened = new Set();
  let id = null;
  let slots = []; // [{ knob, keys, el, control, goal }]
  let live = null; // the parts that follow the simulation
  let fixed = []; // [{ knob, el }]
  let source = null; // { ids, id, el, from }
  let at = 0;

  useLocator(context);

  // --- knobs

  /** One knob with everything around it that is the same for all: the target of the round and what a change costs. */
  function slot(knob, state) {
    const create = controls.byKey.get(knob.key) ?? controls.byType.get(knob.type);
    if (!create) return null;
    const control = create({ knob, session, id: `knob-${knob.key.replace('.', '-')}` });
    const keys = [knob.key, ...(control.covers ?? [])];
    const note = restartNote(knob, state.topology);
    const text = h('b');
    const goal = h('button', { type: 'button', class: 'knob-goal', hidden: true, dataset: { do: 'goal' }, title: '調成這個值', onclick: () => useGoal(keys) }, '這一輪要 ', text);
    const el = h('div', { class: 'knob-slot', dataset: { knob: knob.key, covers: keys.slice(1).join(' ') } }, control.el, goal, note ? h('p', { class: 'knob-restart' }, icon('restart'), note) : null);
    slots.push({ knob, keys, el, control, goal, text });
    return el;
  }

  function useGoal(keys) {
    const target = session.target();
    if (!target) return;
    const patch = {};
    for (const key of keys) {
      const [section, name] = key.split('.');
      (patch[section] ??= {})[name] = getPath(target, key);
    }
    session.patch(patch);
  }

  function knobParts(kind, state) {
    const { sections, fixed: rest } = knobPlan(kind, state, knobGroups);
    const known = new Map(state.knobs.map((knob) => [knob.key, knob]));
    const covered = new Set();
    const parts = sections.map(({ title, keys }) => {
      const els = keys.map((key) => {
        if (covered.has(key)) return null;
        const el = slot(known.get(key), state);
        for (const k of slots[slots.length - 1]?.keys ?? []) covered.add(k);
        return el;
      }).filter(Boolean);
      if (els.length === 0) return null;
      if (kind || state.mission) return h('section', { class: 'knobs' }, kind ? h('h3', {}, title) : null, els);
      return h('details', { class: 'knobs', open: opened.has(title), ontoggle: (e) => (e.target.open ? opened.add(title) : opened.delete(title)) }, h('summary', {}, title), els);
    });
    fixed = rest.map((key) => ({ knob: known.get(key), el: h('dd') }));
    if (fixed.length > 0) {
      parts.push(h('details', { class: 'knobs fixed' }, h('summary', {}, sections.length > 0 ? '其他設定，這一題不動' : '設定，這一題不動'),
        h('dl', {}, fixed.map(({ knob, el }) => h('div', {}, h('dt', {}, knob.label), el)))));
    }
    return parts.filter(Boolean);
  }

  // --- what follows the simulation

  function livePart(kind, node) {
    const dot = h('i', { class: 'dot', 'aria-hidden': 'true' });
    const note = h('span', { class: 'insp-note' });
    const title = h('h2');
    const about = h('p', { class: 'insp-about' });
    const figures = h('dl', { class: 'figures' });
    const does = h('ul', { class: 'does' });
    live = { kind, node, note, title, about, figures, does, rows: [], text: null, buttons: '', list: [] };
    return [h('header', { class: 'insp-head' }, title, h('p', { class: 'insp-state' }, dot, note)), about, figures, does];
  }

  function showLive() {
    if (!live) return;
    const node = canvas.node(id);
    const { view } = canvas;
    if (!node || !view.consistent) return; // it leaves the canvas in this very frame
    const { kind } = live;
    const chip = kind.chip(view, node);
    root.dataset.status = chip.status ?? 'ok';
    setText(live.title, chip.title);
    setText(live.note, chip.note ?? '');
    const about = typeof kind.about === 'function' ? kind.about(view, node) : kind.about ?? '';
    if (about !== live.text) {
      live.text = about;
      live.about.replaceChildren(...rich(about));
    }
    showFigures(kind.figures(view, node));
    showActions(kind.actions?.(view, node) ?? [], kind.remove?.(view, node));
  }

  function showFigures(figures) {
    const { rows } = live;
    while (rows.length > figures.length) rows.pop().row.remove();
    while (rows.length < figures.length) {
      const parts = { label: h('dt'), value: h('dd'), bar: h('dd', { class: 'meter', 'aria-hidden': 'true' }, h('i')) };
      const row = h('div', {}, parts.label, parts.value, parts.bar);
      live.figures.append(row);
      rows.push({ ...parts, row });
    }
    figures.forEach(({ label, value, share, tone = 'plain' }, i) => {
      const { row, bar, ...parts } = rows[i];
      row.dataset.tone = tone;
      setText(parts.label, label);
      setText(parts.value, value);
      bar.hidden = share === undefined;
      if (share !== undefined) bar.firstChild.style.transform = `scaleX(${Math.min(1, Math.max(0, share))})`;
    });
  }

  /** Buttons are only replaced when they read differently, never under a finger. */
  function showActions(list, remove) {
    const all = [...list, ...(remove ? [{ id: 'remove', label: remove.label, hint: remove.reason, blocked: !!remove.reason, danger: true, run: () => canvas.remove(id) }] : [])];
    live.list = all;
    const step = nextAction(store.get()); // the run waits for this one
    const now = JSON.stringify([step, all.map((a) => [a.id, a.label, a.hint, !!a.disabled, !!a.blocked])]);
    if (now === live.buttons) return;
    live.buttons = now;
    const focused = live.does.contains(document.activeElement) ? document.activeElement.dataset.action : null;
    live.does.replaceChildren(...all.map((a, i) => h('li', {},
      h('button', {
        type: 'button', class: `btn small${a.danger ? ' danger' : ''}${a.id === step ? ' wanted' : ''}`, disabled: a.disabled, 'aria-disabled': a.blocked ? 'true' : null, 'aria-describedby': a.hint ? `does-${i}` : null,
        dataset: { action: a.id }, onclick: () => live.list.find((one) => one.id === a.id)?.run(),
      }, a.label), a.hint ? h('span', { id: `does-${i}` }, a.hint) : null)));
    if (focused) live.does.querySelector(`[data-action="${focused}"]`)?.focus({ preventScroll: true });
  }

  // --- source

  function sourcePart(kind, state) {
    const ids = mirrorsOf(kind, state, mirrors);
    source = null;
    if (ids.length === 0) return null;
    const tabs = h('div', { class: 'mirror-tabs', role: 'tablist', 'aria-label': '對應的原始碼' });
    tabKeys(tabs);
    source = { ids, id: ids[0], kind, el: h('pre', { class: 'mirror-code', tabindex: 0, id: 'mirror-code' }), tabs };
    for (const one of ids.length > 1 ? ids : []) {
      tabs.append(h('button', { type: 'button', role: 'tab', 'aria-controls': 'mirror-code', dataset: { mirror: one }, onclick: () => { source.id = one; showSource(); } }, mirrors.find((m) => m.id === one).label));
    }
    return h('section', { class: 'insp-source' }, h('h3', {}, ids.length > 1 ? '這些旋鈕寫出來的檔案' : mirrors.find((m) => m.id === ids[0]).label), ids.length > 1 ? tabs : null, source.el);
  }

  function showSource() {
    if (!source) return;
    const now = memory.get(source.id);
    chooseTab(source.tabs, [...source.tabs.children].find((one) => one.dataset.mirror === source.id));
    source.shown = now;
    const mirror = mirrors.find((m) => m.id === source.id);
    source.from = startLine(now.lines, mirror.starts?.[source.kind?.id]);
    sourceView(mirror, now, { el: source.el, from: source.from });
  }

  // --- together

  function build() {
    const state = store.get();
    const node = id === null ? null : canvas.node(id);
    const kind = node?.kind ?? null;
    slots = [];
    live = null;
    delete root.dataset.status;

    const { mission } = state;
    root.replaceChildren(...[
      ...(kind ? [
        h('button', { type: 'button', class: 'insp-back', dataset: { do: 'deselect' }, onclick: deselect }, mission ? '這一題的旋鈕' : '全部的旋鈕'),
        ...livePart(kind, node),
      ] : [
        h('header', { class: 'insp-head' }, h('h2', {}, mission ? '這一題的旋鈕' : '全部的旋鈕')),
        h('p', { class: 'insp-about' }, '點畫布上的元件，這裡會換成它現在的數字和它自己的設定。'),
      ]),
      ...knobParts(kind, state),
      sourcePart(kind, state),
    ].filter(Boolean));
    refresh(state);
    showLive();
    showSource();
  }

  function deselect() {
    canvas.select(null);
    shell.showPanel('inspector'); // also on a phone, where nothing selected closes the sheet
    root.focus({ preventScroll: true });
  }

  function refresh(state) {
    const target = state.mission ? session.target() : null;
    const left = new Map(session.remaining().map((d) => [d.key, d]));
    for (const { keys, el, control, goal, text } of slots) {
      control.update(state, target);
      const off = keys.map((key) => left.get(key)).filter(Boolean);
      el.classList.toggle('wanted', off.length > 0);
      goal.hidden = off.length === 0;
      if (off.length > 0) setText(text, control.say?.(target) ?? off.map((d) => d.to).join('，'));
      el.hidden = off.length === 0 && !keys.some((key) => hasEffect(key, state.config));
    }
    for (const { knob, el } of fixed) setText(el, formatKnobValue(knob, getPath(state.config, knob.key)));
  }

  canvas.onSelect((next) => {
    id = next;
    root.scrollTop = 0;
    build();
    if (id !== null) shell.showPanel('inspector');
    else if (shell.sheets.matches) shell.showPanel(null);
  });
  memory.see(store.get());
  store.subscribe((state, prev) => {
    const elsewhere = state.mission !== prev.mission || state.topology !== prev.topology || state.mode !== prev.mode;
    if (elsewhere || state.config !== prev.config) memory.see(state, { fresh: elsewhere });
    if (elsewhere) build();
    else if (state.config !== prev.config || state.runIndex !== prev.runIndex || state.revealed !== prev.revealed) {
      refresh(state);
      if (source && memory.get(source.id) !== source.shown) showSource();
    }
  });
  build();

  /** Called every frame: the figures are read a few times a second. */
  let wasHidden = true;
  return (time) => {
    if (root.hidden) {
      wasHidden = true;
      return;
    }
    if (wasHidden && source) scrollToChange(source.el, source.from); // it had no size until now
    wasHidden = false;
    if (time - at < FIGURES_EVERY_MS) return;
    at = time;
    showLive();
  };
}
