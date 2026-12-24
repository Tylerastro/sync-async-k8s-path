/**
 * The words behind a thing that shows only its name: a small card beside it, for the mouse that rests on it and for the
 * keyboard that reaches it. A native `title` never opens for the keyboard.
 *
 *   withTip(el, text)   text: () => string, read every time it opens; '' keeps it shut
 *   hideTip()
 *
 * It repeats what the element's own accessible name or description says, so screen readers do not need it.
 */
import { h } from './dom.js';

const OPEN_AFTER = 260; // ms: a pointer that only passes by opens nothing
const GAP = 8;

let card = null;
let owner = null;
let timer = null;

/** Also for whoever replaces the elements a tip may stand beside. */
export function hideTip() {
  clearTimeout(timer);
  owner = null;
  card?.remove();
}

function show(el, text) {
  const words = text();
  if (!words || !el.isConnected || document.body.classList.contains('dragging')) return;
  card ??= h('div', { class: 'tip', 'aria-hidden': 'true' });
  card.textContent = words;
  document.body.append(card);
  owner = el;
  const box = el.getBoundingClientRect();
  const beside = innerWidth - box.right - GAP * 2 >= card.offsetWidth;
  const left = beside ? box.right + GAP : Math.max(GAP, Math.min(innerWidth - card.offsetWidth - GAP, box.left));
  const top = beside ? box.top + (box.height - card.offsetHeight) / 2 : box.top - card.offsetHeight - GAP >= 0 ? box.top - card.offsetHeight - GAP : box.bottom + GAP;
  card.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(GAP, Math.min(innerHeight - card.offsetHeight - GAP, top)))}px)`;
}

export function withTip(el, text) {
  el.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    clearTimeout(timer);
    timer = setTimeout(() => show(el, text), OPEN_AFTER);
  });
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('pointerdown', hideTip);
  el.addEventListener('focus', () => { if (el.matches(':focus-visible')) show(el, text); });
  el.addEventListener('blur', hideTip);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || owner !== el) return;
    e.stopPropagation();
    hideTip();
  });
  return el;
}
addEventListener('scroll', hideTip, { capture: true, passive: true });
