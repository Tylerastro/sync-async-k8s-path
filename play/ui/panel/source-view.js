/** The generated source behind the knobs, read-only, with the lines of the last change marked. */
import { h } from '../dom.js';

const TOKENS = {
  python: /(#.*$)|("[^"]*")|\b(async|await|def|with|as|return|import|from)\b|(@[\w.]+)|\b(\d[\d.]*)\b/g,
  yaml: /(#.*$)|("[^"]*")|(^\s*(?:- )?[\w./-]+(?=:))|(\$\{?\w+\}?)|\b(\d[\w.]*%?)\b/g,
};
const CLASSES = ['t-comment', 't-string', 't-key', 't-meta', 't-number'];

function highlight(line, lang) {
  const nodes = [];
  /** Long lines may break after an opening bracket. */
  const plain = (text) => text.split(/(?<=\()/).forEach((part, i) => nodes.push(...(i > 0 ? [h('wbr')] : []), part));
  let at = 0;
  for (const match of line.matchAll(TOKENS[lang])) {
    if (match.index > at) plain(line.slice(at, match.index));
    nodes.push(h('span', { class: CLASSES[match.slice(1).findIndex((m) => m !== undefined)] }, match[0]));
    at = match.index + match[0].length;
  }
  if (at < line.length) plain(line.slice(at));
  return nodes;
}

/**
 * @param {object} mirror                         a registerMirror() entry
 * @param {{ lines: string[], changed: Set<number> }} source
 * @param {{ from?: number, el?: HTMLElement }} options  line to start at while nothing has changed; element to fill again
 */
export function sourceView(mirror, { lines, changed }, { from = 0, el = h('pre', { class: 'mirror-code', tabindex: 0 }) } = {}) {
  el.setAttribute('aria-label', `${mirror.label}，跟著旋鈕變`);
  el.dataset.mirror = mirror.id;
  el.replaceChildren(...lines.map((line, i) => h('span', { class: changed.has(i) ? 'ln changed' : 'ln', style: `--indent: ${line.search(/\S|$/)}` }, highlight(line, mirror.lang), '\n')));
  scrollToChange(el, from);
  return el;
}

/** Does nothing until the element has been laid out. */
export function scrollToChange(el, from = 0) {
  const first = el.querySelector('.changed') ?? (from > 0 ? el.children[from] : null);
  if (first && el.scrollHeight > el.clientHeight) el.scrollTop = Math.max(0, first.offsetTop - (first.classList.contains('changed') ? el.clientHeight / 3 : 4));
}
