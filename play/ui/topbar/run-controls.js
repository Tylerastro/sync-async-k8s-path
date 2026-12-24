/** Start, pause, restart, jump to the end, speed and the simulated clock. The space bar starts and pauses. */
import { h, setText } from '../dom.js';
import { formatClock } from '../format.js';
import { icon } from '../icons.js';
import { SPEEDS } from '../session.js';

/** Elements that have a use for the space bar themselves. */
const USES_SPACE = 'button, a, input, select, textarea, summary, dialog, [role="tab"], [role="switch"], [tabindex="0"]';
const PLAY_TEXT = { running: '暫停', paused: '繼續', done: '再跑一次' };

export function mountRunControls(root, { store, engine, session, shell }) {
  const playText = h('span', {}, '執行');
  const playIcon = h('span', { class: 'play-icon' }, icon('play'));
  const pauseIcon = h('span', { class: 'pause-icon' }, icon('pause'));
  const play = h('button', { type: 'button', class: 'btn primary', dataset: { do: 'play' }, title: '空白鍵也可以', 'aria-keyshortcuts': 'Space', onclick: press }, playIcon, pauseIcon, playText);
  const reset = h('button', { type: 'button', class: 'btn', dataset: { do: 'reset' }, title: '重設：回到第 0 秒', 'aria-label': '重設', onclick: () => session.reset() }, icon('restart'), h('span', { class: 'run-text' }, '重設'));
  const finish = h('button', { type: 'button', class: 'btn', dataset: { do: 'finish' }, title: '跑完：直接算到這一輪結束', 'aria-label': '跑完', onclick: () => session.finish() }, icon('finish'), h('span', { class: 'run-text' }, '跑完'));
  const speed = h('select', { 'aria-label': '模擬速度', title: '模擬速度', name: 'speed', onchange: () => session.setSpeed(Number(speed.value)) }, SPEEDS.map((n) => h('option', { value: n }, `${n}×`)));
  const now = h('b');
  const total = h('span', {}, h('i', {}, '/'), h('span'));
  const clock = h('div', { class: 'clock', role: 'timer', 'aria-label': '模擬時間' }, now, total);
  const fill = h('i');
  const steps = h('span');
  const bar = h('div', { class: 'progress', 'aria-hidden': 'true' }, fill, steps);
  const actual = h('span', { class: 'actual' });
  root.append(play, reset, finish, speed, h('div', { class: 'time' }, clock, bar, actual));

  const mustPredict = ({ mode, prediction }) => mode === 'mission' && prediction === null;

  function press() {
    const state = store.get();
    if (state.phase === 'running') session.pause();
    else if (state.phase === 'done') session.again();
    else {
      if (mustPredict(state)) shell.showPanel('card');
      session.play();
    }
  }

  /** Something else comes first: a bet, a setting, the next round, the reveal. The banner has the button for it. */
  const waits = (state) => state.mode === 'mission' && (mustPredict(state) || state.phase === 'done' || state.revealed !== null || (state.phase === 'idle' && (session.remaining().length > 0 || untouched(state))));
  /** A free round as the round before left it: there is a knob to turn first. */
  const untouched = ({ config }) => {
    const base = session.base();
    return base !== null && JSON.stringify(base) === JSON.stringify(config);
  };

  document.addEventListener('keydown', (e) => {
    if (e.key !== ' ' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.(USES_SPACE) || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (!play.disabled) press();
  });

  engine.onFrame(() => {
    const slow = engine.playing && engine.actualSpeed !== null && engine.actualSpeed < store.get().speed * 0.7;
    setText(actual, slow ? `負載太重，實際約 ${engine.actualSpeed.toFixed(1)}×` : '');
  });

  /** Moments at which the run stops and waits for the learner. */
  let marked = null;
  function markSteps({ mission, runIndex, seconds }) {
    const run = seconds === null ? null : mission?.runs[Math.min(runIndex, mission.runs.length - 1)] ?? null;
    if (run === marked) return;
    marked = run;
    steps.replaceChildren(...(run?.timeline ?? []).filter((item) => item.learner).map((item) => h('b', { style: `left: ${(100 * item.t) / seconds}%` })));
  }

  function render(state) {
    const { phase, t, seconds, finishing } = state;
    const text = PLAY_TEXT[phase] ?? '執行';
    setText(playText, text);
    playIcon.hidden = phase === 'running';
    pauseIcon.hidden = phase !== 'running';
    play.disabled = phase === 'waiting' || finishing;
    play.classList.toggle('quiet', waits(state));
    finish.hidden = seconds === null;
    finish.disabled = finishing || phase === 'done' || mustPredict(state);
    reset.disabled = phase === 'idle';
    speed.value = state.speed;
    setText(now, formatClock(t));
    total.hidden = seconds === null;
    if (seconds !== null) setText(total.lastChild, formatClock(seconds * 1000));
    bar.hidden = seconds === null;
    if (seconds !== null) fill.style.transform = `scaleX(${Math.min(1, t / (seconds * 1000))})`;
    if (phase === 'idle' || phase === 'done') markSteps(state);
  }
  store.subscribe(render);
  markSteps(store.get());
  render(store.get());
}
