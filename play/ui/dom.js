/** Small DOM helpers. */

/** h('button', { class: 'x', onclick: fn, 'aria-label': 't' }, 'text', node, [more]) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** Text with `code` and **strong** to nodes. Never parses HTML. */
export function rich(text) {
  return text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith('`')) return h('code', {}, part.slice(1, -1));
      if (part.startsWith('**')) return h('strong', {}, part.slice(2, -2));
      return document.createTextNode(part);
    });
}

export const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};

const COURSE = 'https://github.com/Tylerastro/sync-async-k8s-path';

/** Link to a repo path on GitHub, as the course home page does (.md is not rendered by GitHub Pages). */
export const repoLink = (path) => `${COURSE}/${path.endsWith('.md') ? 'blob' : 'tree'}/main/${path}`;

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
