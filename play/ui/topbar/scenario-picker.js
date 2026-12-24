/** Which question, or which free build: a button that opens the whole course as a list. */
import { h, setText } from '../dom.js';
import { icon } from '../icons.js';
import { addressOf, freeBuilds, openScenario, progressOf, scenarioOf, titleOf } from './scenarios.js';

export function mountScenarioPicker(root, context) {
  const { chapters, missions, store } = context;
  const code = h('span', { class: 'pick-code' });
  const title = h('span', { class: 'pick-title' });
  const button = h('button', { type: 'button', class: 'pick-button', dataset: { do: 'scenarios' }, 'aria-expanded': 'false', 'aria-controls': 'scenarios', 'aria-haspopup': 'true', onclick: () => (list.hidden ? show() : hide()) },
    code, title, icon('down'));

  const entries = new Map();
  /** A real link: it can be copied, bookmarked and opened in a new tab. */
  function entry(id, label, text, cls = '') {
    const done = h('span', { class: 'pick-done', hidden: true }, icon('check'), h('span', { class: 'sr' }, '（做過了）'));
    const link = h('a', { class: `pick ${cls}`.trim(), href: `#${addressOf(id)}`, dataset: { mission: id }, onclick: (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      choose(id);
    } }, h('span', { class: 'pick-code' }, label), h('span', { class: 'pick-name' }, text), done);
    entries.set(id, { link, done });
    return link;
  }

  const progress = h('span', { class: 'pick-progress' });
  const list = h('nav', { id: 'scenarios', class: 'scenarios', 'aria-label': '選一題，或自由搭建', hidden: true },
    h('a', { class: 'pick-home', href: '../' }, '回課程首頁'), // where the top bar has no room for it
    h('section', { class: 'pick-free' }, h('h2', {}, '自由搭建'), h('div', {}, freeBuilds().map(({ id, name, hint }) => entry(id, name, hint, 'free')))),
    h('div', { class: 'pick-head' }, h('h2', {}, '跟著課程做'), progress),
    h('div', { class: 'pick-chapters' }, chapters.map((chapter) => h('section', {},
      h('h3', {}, `第 ${chapter.no} 章　${chapter.title}`),
      chapter.missions.map((mission) => entry(mission.id, mission.lab, mission.title))))));
  root.append(button, list);

  function choose(id) {
    hide();
    button.focus({ preventScroll: true });
    if (id !== scenarioOf(store.get())) openScenario(id, context); // a second visit would throw the setup away
  }

  function show() {
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const { link } = entries.get(scenarioOf(store.get())) ?? entries.values().next().value;
    link.focus({ preventScroll: true });
    link.scrollIntoView({ block: 'nearest' });
    addEventListener('pointerdown', outside, true);
  }

  function hide() {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', outside, true);
  }
  const outside = (e) => { if (!root.contains(e.target)) hide(); };

  root.addEventListener('keydown', (e) => {
    if (list.hidden) {
      if (e.key === 'ArrowDown') { e.preventDefault(); show(); }
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation(); // it closes this list, not the sheet below it
      hide();
      button.focus();
      return;
    }
    const links = [...entries.values()].map(({ link }) => link);
    const at = links.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    links[(to + links.length) % links.length].focus();
  });
  root.addEventListener('focusout', (e) => { if (!list.hidden && e.relatedTarget && !root.contains(e.relatedTarget)) hide(); });

  function render(state) {
    const here = titleOf(state);
    setText(code, here.code);
    setText(title, here.title);
    button.setAttribute('aria-label', `${here.code} ${here.title}，換一題`);
    const open = scenarioOf(state);
    for (const [id, { link, done }] of entries) {
      if (id === open) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
      done.hidden = !state.progress[id];
    }
    const { done, total } = progressOf(missions, state.progress);
    setText(progress, `完成 ${done} / ${total}`);
  }
  store.subscribe((state, prev) => {
    if (['mission', 'mode', 'topology', 'progress'].some((key) => state[key] !== prev[key])) render(state);
  });
  render(store.get());
}
