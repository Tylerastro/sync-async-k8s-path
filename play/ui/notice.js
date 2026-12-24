/** Short messages of the session: what just happened, or why something did not. */
import { h, rich } from './dom.js';
import { icon } from './icons.js';

const STAY_MS = { info: 6000, ask: 8000, bad: 12000 };

export function mountNotice(root, { store, shell }) {
  let timer = null;
  const close = () => {
    clearTimeout(timer);
    root.replaceChildren();
  };
  /** Whoever is reading or about to press the button gets the time for it. */
  const wait = () => {
    clearTimeout(timer);
    const { notice } = store.get();
    if (notice && root.firstChild) timer = setTimeout(close, STAY_MS[notice.tone] ?? STAY_MS.info);
  };
  root.addEventListener('pointerenter', () => clearTimeout(timer));
  root.addEventListener('pointerleave', wait);
  root.addEventListener('focusin', () => clearTimeout(timer));
  root.addEventListener('focusout', wait);

  function show({ notice, prediction, mode }) {
    close();
    if (!notice) return;
    root.append(h('div', { class: `notice-card ${notice.tone}` }, h('p', {}, rich(notice.text)), h('button', { type: 'button', class: 'notice-close', 'aria-label': '關掉訊息', dataset: { do: 'notice-close' }, onclick: close }, icon('close'))));
    wait();
    if (notice.tone === 'ask' && prediction === null && mode === 'mission') {
      shell.showPanel('card');
      document.querySelector('.predict input')?.focus();
    }
  }

  store.subscribe((state, prev) => {
    if (state.notice !== prev.notice) show(state);
  });
  show(store.get()); // the address may already have caused one
}
