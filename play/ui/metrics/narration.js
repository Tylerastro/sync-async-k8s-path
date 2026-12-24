/**
 * One sentence on what is stuck where, below the canvas and for screen readers. The words are those of narrate.js, which puts
 * what matters most first; anything it adds waits behind 細節.
 */
import { h, rich, setText } from '../dom.js';
import { narrate, splitSentence } from '../narrate.js';

const EVERY_MS = 300;
/** A screen reader would never finish a sentence that is replaced several times a second. */
const SPEAK_EVERY_MS = 4000;
/** Once it is said, the sentence on the screen is the only one: whoever reads line by line meets it once. */
const SAID_AFTER_MS = 1500;

/** How serious a diagnosis of narrate.js and narrate-k8s.js is; anything else is a queue. */
const TONES = {
  idle: 'off', quiet: 'ok', clear: 'ok', sticky: 'warn', booting: 'busy', rollout: 'busy', retry: 'busy',
  down: 'bad', blocked: 'bad', memory: 'bad', attacker: 'bad', deadline: 'bad', startup: 'bad', stranded: 'bad', 'no-endpoint': 'bad', 'no-pod': 'bad', pending: 'bad', 'pgbouncer-full': 'bad',
};

export function mountNarration(root, { store, engine }) {
  const first = h('span');
  const rest = h('span', { id: 'narration-rest', hidden: true });
  const more = h('button', { type: 'button', class: 'narration-more', dataset: { do: 'narration-more' }, 'aria-controls': 'narration-rest', hidden: true, onclick: () => { open = !open; unfold(); } });
  const sentence = h('p', { class: 'sentence' }, first, rest);
  const spoken = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });
  root.append(h('i', { class: 'narration-dot', 'aria-hidden': 'true' }), sentence, more, spoken);
  let bucket = null;
  let token = -1;
  let last = { at: 0, text: '' };
  let said = { at: -Infinity, kind: 'idle' };
  let trailing = 0;
  let clearing = 0;
  let open = false; // as the learner left it, for as long as the page is open
  function unfold() {
    more.hidden = rest.childNodes.length === 0 && document.activeElement !== more; // the focus keeps its place
    rest.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    setText(more, open ? '收起' : '細節');
  }
  unfold();

  function speak(kind, text) {
    const now = performance.now();
    if (kind === said.kind || (now - said.at < SPEAK_EVERY_MS && store.get().phase !== 'done')) return; // how it ended is always said
    said = { at: now, kind };
    if (kind === 'idle') return;
    setText(spoken, text.replaceAll('`', ''));
    clearTimeout(clearing);
    clearing = setTimeout(() => setText(spoken, ''), SAID_AFTER_MS);
  }

  function show(frame) {
    clearTimeout(trailing);
    const { phase, config } = store.get();
    const { kind, text } = narrate({ snapshot: frame.snapshot, bucket, config, phase: frame.t === 0 ? 'idle' : phase });
    const now = kind === 'idle' ? '還沒開始送流量。' : text;
    const [main, extra] = splitSentence(now);
    if (now !== last.text) {
      first.replaceChildren(...rich(main));
      rest.replaceChildren(...rich(extra));
      unfold();
    }
    root.dataset.tone = TONES[kind] ?? 'warn';
    last = { at: performance.now(), text: now };
    speak(kind, main);
  }

  engine.onFrame((frame) => {
    if (frame.token !== token) {
      token = frame.token;
      bucket = null;
    }
    bucket = frame.buckets[frame.buckets.length - 1] ?? bucket;
    clearTimeout(trailing);
    if (performance.now() - last.at < EVERY_MS && frame.t > 0) trailing = setTimeout(() => frame.token === token && show(frame), EVERY_MS); // the last frame before a pause counts too
    else show(frame);
  });
}
