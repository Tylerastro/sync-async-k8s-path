/**
 * What to do now, in a few words above the canvas. It stays while anything else is open. In the free build it leads through the
 * first three things to do, skips what the learner has done already, and then it is gone.
 */
import { nextAction } from '../canvas/offers.js';
import { offeredItems } from '../canvas/palette.js';
import { h, rich, setText } from '../dom.js';
import { icon } from '../icons.js';
import { actionLabel, itemWithKnob, nodeWithAction, nodeWithKnob, showAction, showKnob } from './locate.js';
import { shareDone, timeLeft } from './round-summary.js';
import { pointersOf, stepOf } from './steps.js';

const WATCHED = ['mode', 'mission', 'topology', 'results', 'runIndex', 'revealed', 'phase', 'tainted', 'prompt', 'lastRun', 'config'];

export function mountStepBanner(root, context) {
  const { store, session, canvas, shell, go } = context;
  const pegs = h('span', { class: 'step-pegs', 'aria-hidden': 'true' });
  const round = h('span', { class: 'step-round' });
  const text = h('p', { class: 'step-text', 'aria-live': 'polite' });
  const show = h('button', { type: 'button', class: 'btn step-show', dataset: { do: 'show-me' }, title: '到要動手的地方', onclick: () => showMe() }, icon('goto'), h('span', {}, '帶我去'));
  const act = h('button', { type: 'button', class: 'btn', dataset: { do: 'step' }, onclick: () => perform() });
  // After a few seconds the rest of a round is computed. This plays it to its end instead.
  const whole = h('button', { type: 'button', class: 'btn quiet-link', dataset: { do: 'watch-all' }, hidden: true, onclick: () => watchAll() }, '看完整段');
  // How long the round still takes. The clock in the top bar is the timer for screen readers.
  const leftText = h('span');
  const leftHint = h('span', { class: 'step-hint' }, '，可以調快，或按「跑完」');
  const left = h('span', { class: 'step-left', 'aria-hidden': 'true', hidden: true }, leftText, leftHint);
  const fill = h('i');
  const bar = h('i', { class: 'step-bar', 'aria-hidden': 'true', hidden: true }, fill);
  root.append(h('div', { class: 'step-count' }, round, pegs), text, left, h('div', { class: 'step-buttons' }, whole, show, act), bar);
  let step = null;
  const tour = { ran: false, built: false, looked: false }; // in free build, since the page was opened

  /** Do the step for the learner. */
  function perform() {
    switch (step.kind) {
      case 'prompt':
        session.doPrompt();
        break;
      case 'fix':
        session.applyTarget();
        break;
      case 'astray':
        session.reset();
        break;
      case 'reveal':
        shell.showPanel('card'); // first: the reveal takes the focus, and what is hidden cannot
        session.reveal();
        break;
      case 'next':
        go(step.next);
        break;
      default:
        session.play();
        if (shell.sheets.matches) shell.showPanel(null); // the sheet covers the canvas, and that is where things now happen
    }
  }

  /** What 帶我去 opens: { node, action }, { node, knob }, { knob } for something still to be taken from the palette, or null. */
  function place(state) {
    if (step.kind === 'prompt') {
      const action = nextAction(state);
      const node = action && canvas.view.consistent && nodeWithAction(canvas, action);
      return node ? { node, action } : null;
    }
    const keys = step.wanted ?? [];
    const knob = keys.find((key) => key !== 'endpoint.program') ?? keys[0];
    const node = knob && nodeWithKnob(canvas, knob);
    if (node) return { node, knob };
    return knob && itemWithKnob(knob) ? { knob } : null;
  }

  function showMe() {
    const to = place(store.get());
    if (to?.action) showAction(to.action);
    else if (to) showKnob(to.knob);
  }

  function watchAll() {
    session.watchAll();
    document.querySelector('#run [data-do="play"]')?.focus({ preventScroll: true }); // the button goes, the focus must not
  }

  /** Every frame of a run. */
  function tick(state) {
    whole.hidden = step.kind !== 'watch' || state.phase !== 'running' || state.skipAt === null;
    const words = step.kind === 'watch' ? timeLeft(state) : '';
    setText(leftText, words);
    left.hidden = words === '';
    leftHint.hidden = !words.includes('分');
    const share = state.phase === 'running' || state.phase === 'paused' || state.phase === 'waiting' ? shareDone(state) : null;
    bar.hidden = share === null;
    if (share !== null) fill.style.transform = `scaleX(${share.toFixed(4)})`;
  }

  let shownText = null;
  function render(state) {
    step = stepOf(state, { ...context, tour });
    root.dataset.step = step.kind;
    root.hidden = step.kind === 'free-done';
    if (step.text !== shownText) {
      shownText = step.text;
      text.replaceChildren(...rich(step.text));
    }
    const lost = !step.label && document.activeElement === act;
    act.hidden = !step.label;
    if (lost) document.querySelector('#run [data-do="play"]')?.focus({ preventScroll: true }); // the next thing to press, instead of nowhere
    const to = place(state);
    // To find the place and do it is the exercise; having it done is there for whoever wants to go on.
    const alone = step.kind !== 'fix' || !to;
    act.classList.toggle('primary', alone && step.kind !== 'fix');
    act.classList.toggle('quiet-link', !alone);
    show.classList.toggle('primary', !alone);
    show.hidden = !to;
    if (step.label) setText(act, (to?.action && actionLabel(canvas, to.action)) || step.label); // called like the one on the node
    setText(round, step.round ? `第 ${step.round} / ${step.rounds} 輪` : '');
    root.classList.toggle('has-round', !!step.round);
    pegs.replaceChildren(...Array.from({ length: step.rounds ?? 0 }, (_, i) => h('i', { class: state.results[state.mission.runs[i].id] ? 'done' : i === step.round - 1 ? 'now' : null })));
    const refs = pointersOf(step, { config: state.config, items: step.wanted ? offeredItems(state) : [], target: session.target() });
    canvas.highlight(to?.action ? [to.node.id] : refs);
    tick(state);
  }

  store.subscribe((state, prev) => {
    if (state.mode === 'sandbox' && prev.mode === 'sandbox') {
      tour.ran ||= state.phase === 'running';
      tour.built ||= state.config !== prev.config;
    }
    if (WATCHED.some((key) => state[key] !== prev[key])) render(state);
    else if (state.t !== prev.t || state.speed !== prev.speed || state.finishing !== prev.finishing || state.seconds !== prev.seconds || state.skipAt !== prev.skipAt) tick(state);
  });
  canvas.onSelect((id) => {
    if (id === null || tour.looked || store.get().mode !== 'sandbox') return;
    tour.looked = true;
    render(store.get());
  });
  render(store.get());

  // The sheets of the phone end below the banner, or below the top bar when there is none.
  const topbar = document.querySelector('.topbar');
  new ResizeObserver(() => document.documentElement.style.setProperty('--step-bottom', `${Math.round((root.hidden ? topbar : root).getBoundingClientRect().bottom)}px`)).observe(root);

  // Nodes appear a frame after the state that needs them.
  let ids = '';
  return () => {
    const now = canvas.nodes.map((node) => node.id).join();
    if (now === ids) return;
    ids = now;
    render(store.get());
  };
}
