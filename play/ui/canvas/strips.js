/**
 * Bands above the canvas, from registerStrip(): the live equation, the connection budget, the load curve.
 *
 * A question shows the one it is about. In the free build they are closed; each has a toggle in the lower left corner of the
 * canvas, and opens by itself only while it carries a warning.
 */
import { h } from '../dom.js';
import { strips } from '../registry.js';

/** ms a warning has to be over before a strip that came by itself goes again. */
const LINGER = 4000;

export function mountStrips(root, { store, session, engine, canvas, shell }) {
  const made = strips.map((strip) => {
    const parts = strip.create({ store, session, engine });
    const el = h('div', { class: 'strip', id: `strip-${strip.id}`, dataset: { strip: strip.id } }, parts.el);
    const one = { ...parts, inner: parts.el, el, asked: false, came: false, sent: false, warned: -Infinity };
    one.toggle = h('button', { type: 'button', class: 'corner-btn', dataset: { do: `open-${strip.id}` }, 'aria-controls': el.id, onclick: () => press(one) }, strip.label);
    root.append(el);
    canvas.corner.append(one.toggle);
    return one;
  });
  const free = () => store.get().mode === 'sandbox';

  /** In a small window the strips are in the panel, which may be closed or show something else. */
  const seen = (one) => one.el.offsetParent !== null && !(shell.sheets.matches && shell.panel !== 'card');

  function show(one) {
    one.el.hidden = !(!free() || one.asked || one.came);
    one.toggle.hidden = !free() || one.inner.hidden; // it has nothing to say about what is on the canvas
    one.toggle.setAttribute('aria-expanded', String(seen(one)));
    one.toggle.dataset.tone = one.warns?.() ? 'bad' : '';
  }

  function press(one) {
    if (seen(one)) Object.assign(one, { asked: false, came: false, sent: true });
    else {
      for (const other of made) other.asked = false; // one at a time
      one.asked = true;
    }
    made.forEach(show);
    if (one.asked && !seen(one)) shell.showPanel('card');
  }

  /** A warning opens a strip once. Whoever closes it has seen it, until it is over and comes back. */
  function listen(one, time) {
    const warns = one.warns?.() ?? false;
    if (warns) {
      if (!one.sent) one.came = true;
      one.warned = time;
    } else if (time - one.warned > LINGER) Object.assign(one, { came: false, sent: false });
  }

  store.subscribe((state, prev) => {
    root.classList.toggle('one', state.mode !== 'sandbox');
    if (state.mode !== prev.mode) for (const one of made) Object.assign(one, { asked: false, came: false, sent: false });
    made.forEach(show);
  });
  shell.onPanel(() => made.forEach(show));
  root.classList.toggle('one', !free());
  made.forEach(show);

  let last = null;
  return (time) => {
    const { view } = canvas;
    if (!view.snapshot) return;
    view.time = time;
    if (view.snapshot !== last) {
      last = view.snapshot;
      for (const one of made) one.update?.(view);
    }
    for (const one of made) {
      one.frame?.(view);
      if (!one.warns) continue;
      listen(one, time);
      show(one);
    }
  };
}
