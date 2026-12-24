/**
 * The question with its rounds and the reveal. In free build: what this place is, and the environment. What is not needed for
 * the step at hand folds to one line; a fold stays as the learner left it.
 */
import { GLOSSARY } from '../../missions/glossary.js';
import { normalizeConfig } from '../../sim/index.js';
import { nextAction, switchEnvironment } from '../canvas/offers.js';
import { h, repoLink, rich } from '../dom.js';
import { icon } from '../icons.js';
import { copyShareLink } from '../share-link.js';
import { withTip } from '../tip.js';
import { freeBuilds, scenarioOf } from '../topbar/scenarios.js';
import { attemptLines, compareTables, gapsOf, repairOf, roundFigures, signsOf, sourcesOf } from './card-data.js';
import { actionLabel, showAction, showKnob } from './locate.js';

const WATCHED = ['mode', 'mission', 'topology', 'prediction', 'results', 'runIndex', 'revealed', 'phase', 'tainted', 'prompt', 'lastRun', 'config', 'attempts'];

const IDEAS = {
  compose: ['把連線池縮到 10 條，隊伍會移到哪裡？', '在 `async def` 裡多放一個 10 ms 的 `time.sleep`，RPS 剩多少？', 'CPU 滿了之後，再加一個 worker。'],
  k8s: ['拖一個 Pod 進叢集，看新 Pod 要等多久才分到連線。', '把 `pool_size` 拉到 50 再按「換版」，看哪個 Pod 起不來。', '把 PgBouncer 拖到資料庫前面，PostgreSQL 的連線剩幾條？'],
};

export function mountScenarioCard(root, context) {
  const { store, session, go, missions, canvas, shell } = context;
  const open = {}; // fold name -> as the learner left it

  /** A <details> that stays as the learner left it when the card is drawn again. `first`: how it starts. */
  function fold(name, cls, summary, content, first = false) {
    return h('details', { class: cls, open: open[name] ?? first, ontoggle: (e) => { open[name] = e.target.open; } }, h('summary', { dataset: { do: name } }, summary), content);
  }

  // --- a question

  function options({ mission, prediction, revealed }) {
    return h('fieldset', { class: 'predict', 'aria-label': prediction === null ? '先押一個答案' : '你押的答案' }, mission.options.map((option) => {
      const right = revealed && option.id === mission.answer;
      const wrong = revealed && option.id === prediction && !right;
      return h('label', { class: `option${right ? ' right' : ''}${wrong ? ' wrong' : ''}` },
        h('input', { type: 'radio', name: 'predict', value: option.id, checked: option.id === prediction, disabled: !!revealed, onchange: (e) => { open.bet = e.target.matches(':focus-visible'); session.predict(option.id); } }),
        h('span', {}, rich(option.text)),
        right ? h('em', {}, '答案') : wrong ? h('em', {}, '你押的') : null);
    }));
  }

  /** The bet comes first and alone. Once it is placed it shrinks to one line, unless the arrow keys are still going through the options. */
  function betBlock(state) {
    const { mission, prediction, revealed } = state;
    if (prediction === null) return [options(state)];
    const bet = mission.options.find((option) => option.id === prediction);
    return [fold('bet', 'bet', h('span', {}, h('b', {}, '你押'), rich(bet.text), h('i', {}, revealed ? '看全部選項' : '改押')), options(state))];
  }

  function roundsBlock(state) {
    const { mission, results, runIndex } = state;
    const figures = roundFigures(mission, results);
    return h('div', {}, figures.of.size > 0 ? h('p', { class: 'rounds-of' }, `模擬的${/^\w/.test(figures.label) ? ' ' : ''}${figures.label}`) : null, h('ol', { class: 'rounds', 'aria-label': '這一題的每一輪' }, mission.runs.map((run, i) => {
      const figure = figures.of.get(run.id);
      const current = i === runIndex;
      return h('li', { class: `round${current ? ' current' : ''}${figure ? ' done' : ''}`, 'aria-current': current ? 'step' : null },
        h('button', { type: 'button', class: 'round-name', disabled: !figure && !current, title: figure ? '回到這一輪的設定，可以再跑一次' : null, onclick: () => session.selectRun(i) },
          h('span', {}, run.label),
          figure ? h('b', {}, figure.text) : null,
          figure ? h('i', { class: 'round-bar', 'aria-hidden': 'true' }, h('i', { style: `transform: scaleX(${figure.share.toFixed(3)})` })) : null),
        current ? h('div', { class: 'round-body' }, currentRound(state, run)) : null);
    })));
  }

  function currentRound(state, run) {
    const { phase, lastRun, tainted, prompt } = state;
    if (prompt) {
      const action = nextAction(state);
      return h('div', { class: 'prompt' }, h('p', {}, rich(prompt)),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', dataset: { do: 'prompt' }, onclick: () => session.doPrompt() }, (action && actionLabel(canvas, action)) || '現在做'),
          action ? h('button', { type: 'button', class: 'btn', dataset: { do: 'where' }, onclick: () => showAction(action) }, '自己到畫布上做') : null));
    }
    if (['running', 'paused', 'waiting'].includes(phase)) {
      const astray = run.free ? '中途改了設定，這一輪不算。想看什麼就繼續調，看完再從頭跑一次。' : '這一輪的設定和 lab 不同，跑完不會和實測比較。想看什麼就繼續調，看完按「重設」。';
      return h('p', { class: 'watch' }, rich(tainted ? astray : run.watch));
    }
    if (run.free) return repairRound(state, run);
    const left = session.remaining();
    return [
      h('p', { class: 'task' }, rich(run.task)),
      lastRun && !lastRun.recorded && lastRun.runId === run.id ? h('p', { class: 'aside' }, '剛才那輪的設定和 lab 不同，不列入比較。') : null,
      left.length > 0 ? h('ul', { class: 'todo' }, left.map((d) => h('li', {}, h('span', {}, h('b', {}, d.label), h('span', {}, h('s', {}, d.from), ' ', h('b', {}, d.to))),
        h('button', { type: 'button', class: 'btn small', dataset: { do: 'where', key: d.key }, 'aria-label': `帶我去：${d.label}`, onclick: () => showKnob(d.key) }, icon('goto'), '帶我去')))) : null,
      // 幫我調好 and 跑第 n 輪 are in the step banner, which is always in sight.
    ];
  }

  /** A free round: the goal, how the last try went, and a way out for whoever is stuck. Which knob to turn is the exercise. */
  function repairRound({ lastRun }, run) {
    const tried = lastRun?.runId === run.id && !lastRun.recorded ? lastRun : null;
    const lines = tried?.attempt ? attemptLines(tried.attempt) : null;
    return [
      h('p', { class: 'task' }, rich(run.task)),
      lines ? h('div', { class: 'attempt', role: 'status' },
        h('ul', {}, lines.marks.map((mark) => h('li', { class: mark.ok ? 'ok' : 'miss' }, icon(mark.ok ? 'check' : 'cross'), h('span', {}, mark.text)))),
        lines.changed ? h('p', { class: 'aside' }, lines.changed) : null,
        lines.note ? h('p', { class: 'why' }, rich(lines.note)) : null) : null,
      tried && !tried.attempt ? h('p', { class: 'aside' }, '剛才那輪中途改了設定，不算。') : null,
      fold('stuck', 'fold', '卡住了', [
        h('p', {}, '先看「更多」裡的指標：哪一個數字貼著它的上限？'),
        h('button', { type: 'button', class: 'btn small', dataset: { do: 'solution' }, onclick: () => session.solve() }, '看一種解法'),
      ]),
    ];
  }

  /** What the dashboard showed: the lab's own numbers, before anything is run here. */
  function signsBlock({ mission }) {
    if (mission.signs.length === 0) return null;
    return h('dl', { class: 'signs', 'aria-label': '儀表板上的實測' }, signsOf(mission).map(({ label, text }) => h('div', {}, h('dt', {}, label), h('dd', {}, text))));
  }

  /** For whoever starts here without the chapter: the words of this question, and where to read more. */
  function termsBlock({ mission, prediction }) {
    return fold('terms', 'terms', '這一題會用到的詞',
      [h('dl', {}, mission.terms.map((term) => [h('dt', {}, term), h('dd', {}, rich(GLOSSARY[term].text))])),
        prediction === null ? h('p', {}, h('a', { href: repoLink(mission.links.chapter) }, `先讀第 ${mission.chapter} 章`)) : null]);
  }

  // --- the reveal

  function tables({ mission, results }) {
    return compareTables(mission, results).map(({ title, compared, rows }) => h('table', {}, h('caption', {}, title),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '這一輪'), h('th', { scope: 'col', class: 'sim' }, '模擬'), h('th', { scope: 'col', class: 'lab' }, '實測'), compared ? h('th', { scope: 'col' }, '差') : null)),
      h('tbody', {}, rows.map((row) => h('tr', {}, h('th', { scope: 'row' }, row.label), h('td', { class: 'sim' }, row.sim),
        h('td', { class: row.measured ? 'lab' : 'none' }, row.lab),
        compared ? h('td', { class: row.far ? 'off' : '' }, row.off ?? '–') : null)))));
  }

  function revealBlock(state) {
    const { mission, revealed, prediction, results, attempts } = state;
    const answer = mission.options.find((o) => o.id === mission.answer);
    const repair = repairOf(mission, results, attempts);
    const gaps = gapsOf(mission);
    const [main, ...rest] = tables(state);
    const [why, ...more] = mission.explain;
    const next = missions[missions.indexOf(mission) + 1];
    return h('section', { class: 'reveal', tabindex: -1, 'aria-label': '揭曉' },
      h('div', { class: `verdict ${revealed.correct ? 'right' : 'wrong'}` },
        h('h2', {}, icon(revealed.correct ? 'check' : 'cross'), revealed.correct ? '押對了' : '和你押的不一樣'),
        h('p', {}, revealed.correct ? '答案是「' : ['你押「', rich(mission.options.find((o) => o.id === prediction).text), '」，答案是「'], rich(answer.text), '」。')),
      revealed.outcome !== mission.answer ? h('p', { class: 'aside' }, '這次模擬的結果沒有支持這個答案，以實測為準。') : null,
      h('p', {}, rich(why)),
      repair ? h('p', { class: 'repair' }, h('b', {}, repair.hinted ? '這次用的解法' : '你的修法'), repair.changed, h('span', {}, repair.figure)) : null,
      more.length > 0 ? fold('why', 'fold', '為什麼，說完整一點', more.map((text) => h('p', {}, rich(text)))) : null,
      h('h3', {}, '模擬和實測'),
      h('div', { class: 'compare' }, main),
      rest.length > 0 ? fold('tables', 'fold more-tables', `另外 ${rest.length} 張對照表`, h('div', { class: 'compare' }, rest)) : null,
      h('p', { class: 'source' }, '實測出處：', sourcesOf(mission).map((path, i) => [i > 0 ? '、' : '', h('a', { href: repoLink(path) }, path)])),
      // What the simulation did not show has to be seen without looking for it.
      fold('claims', 'fold', '這次模擬看到的', h('ul', { class: 'claims' }, revealed.claims.map((claim) => h('li', { class: claim.ok ? 'ok' : 'miss' }, icon(claim.ok ? 'check' : 'cross'), h('span', {}, claim.ok ? null : '這次沒有出現：', rich(claim.text))))), revealed.claims.some((claim) => !claim.ok)),
      gaps.length > 0 ? fold('gaps', 'fold', `模型和實測對不上的地方（${gaps.length}）`, h('ul', {}, gaps.map((text) => h('li', {}, text)))) : null,
      mission.hedges.length > 0 ? fold('hedges', 'fold', `量測的限制（${mission.hedges.length}）`, h('ul', {}, mission.hedges.map((text) => h('li', {}, rich(text))))) : null,
      mission.closing ? fold('closing', 'fold closing', mission.closing.title, closingBlock(mission.closing)) : null,
      h('p', { class: 'links' }, h('a', { href: repoLink(mission.links.chapter) }, `讀第 ${mission.chapter} 章`), mission.links.labs.map((path) => h('a', { href: repoLink(`${path}/README.md`) }, `lab ${path.split('/').pop().split('_')[0].toUpperCase()} 的數據`))),
      h('div', { class: 'after' },
        next ? h('button', { type: 'button', class: 'btn primary', dataset: { do: 'next' }, onclick: () => go(next.id) }, `下一題：${next.lab}`) : null,
        h('button', { type: 'button', class: 'btn', dataset: { do: 'keep' }, onclick: () => go('sandbox', { keep: true }) }, '帶著這組設定去自由搭建'),
        h('button', { type: 'button', class: 'btn', dataset: { do: 'again' }, onclick: () => session.openMission(mission.id) }, '重做這一題')));
  }

  /** `setup` is a lab's config as far as it is not the default. What the last round had does not belong to it. */
  function reproduce(setup) {
    const { topology, knobs } = store.get();
    go('sandbox', { setup: { topology, config: normalizeConfig(setup, knobs) } });
  }

  /** The chapter's own table, one entry per symptom: the panel is too narrow for four columns. */
  function closingBlock({ source, rows }) {
    return [h('p', { class: 'aside' }, '出處：', h('a', { href: repoLink(source) }, source)),
      h('ol', { class: 'symptoms' }, rows.map((row) => h('li', {}, h('p', { class: 'see' }, rich(row.see)),
        h('dl', {}, h('dt', {}, '瓶頸'), h('dd', { class: 'who' }, rich(row.who)), h('dt', {}, '旋鈕'), h('dd', {}, rich(row.knob)), h('dt', {}, '證據'), h('dd', { class: 'proof' }, rich(row.proof))),
        row.setup ? h('button', { type: 'button', class: 'btn small', dataset: { do: 'setup' }, onclick: () => reproduce(row.setup) }, '在自由搭建裡重現') : null)))];
  }

  function missionView(state) {
    const { mission, revealed, results, prediction } = state;
    const all = mission.runs.every((run) => results[run.id]);
    return [
      h('header', {}, h('p', { class: 'where' }, `第 ${mission.chapter} 章　${/^[A-Z]\d/.test(mission.lab) ? 'lab ' : ''}${mission.lab}`), h('h1', {}, mission.title)),
      h('p', { class: 'question' }, rich(mission.question)),
      signsBlock(state),
      ...betBlock(state),
      prediction === null ? null : roundsBlock(state),
      all && !revealed ? h('button', { type: 'button', class: 'btn primary big', dataset: { do: 'reveal' }, onclick: () => session.reveal() }, '揭曉：對照實測') : null,
      termsBlock(state),
      revealed ? revealBlock(state) : null,
    ];
  }

  // --- free build

  const nextMission = ({ progress }) => missions.find((mission) => !progress[mission.id]) ?? missions[0];

  function freeView(state) {
    return [
      h('h1', {}, '自由搭建'),
      h('p', {}, '自己組一個系統，看請求在哪裡排隊。'),
      h('fieldset', { class: 'environment', 'aria-label': '環境，你組的東西會一起帶過去' }, h('div', { class: 'segs' }, freeBuilds().map(({ id, environment, name, hint }) => {
        const input = h('input', { type: 'radio', name: 'topology', value: environment, 'aria-label': `${name}：${hint}`, checked: state.topology === environment, onchange: () => { if (id !== scenarioOf(store.get())) switchEnvironment(session, environment); } });
        return h('label', { class: 'seg' }, withTip(input, () => `${hint}。你組的東西會一起帶過去`), h('span', {}, name));
      }))),
      h('div', { class: 'folds' },
        fold('ideas', 'fold', '可以試試看', h('ul', { class: 'ideas' }, (IDEAS[state.topology] ?? []).map((text) => h('li', {}, rich(text))))),
        fold('take', 'fold', '帶走這組設定', [
          h('p', {}, '網址會跟著旋鈕更新，存成書籤或傳給別人，都能回到同一組設定。'),
          h('button', { type: 'button', class: 'btn', dataset: { do: 'share' }, onclick: () => copyShareLink(context) }, '複製連結'),
          h('p', { class: 'aside' }, '這裡的數字全部是模擬，沒有對應的實測。模擬了什麼、和實測差多少，寫在「模型假設」裡。'),
        ])),
      h('button', { type: 'button', class: 'btn', dataset: { do: 'course' }, title: '有題目，也有實測數據可以對照', onclick: () => go(nextMission(state).id) }, `跟著課程做：${nextMission(state).lab}`),
    ];
  }

  // --- drawing

  /** A change of the config alone only matters while a round lists what is left to do: no new card for every step of a slider. */
  function partsOf(state) {
    const left = state.mission && state.prediction !== null && !state.revealed ? JSON.stringify(session.remaining()) : '';
    return [scenarioOf(state), state.prediction, state.runIndex, state.phase === 'paused' ? 'running' : state.phase, state.prompt, state.tainted, state.results, state.lastRun, state.revealed, left, state.attempts];
  }

  let shape = '';
  let seen = [];
  function render(state) {
    const parts = partsOf(state);
    if (seen.length > 0 && parts.every((part, i) => part === seen[i])) return;
    seen = parts;
    const active = root.contains(document.activeElement) ? document.activeElement.closest('[data-do], input') : null;
    const focusKey = active && (active.dataset.do ? `[data-do="${active.dataset.do}"]` : `input[name="${active.name}"][value="${active.value}"]`);
    const top = root.scrollTop;
    root.replaceChildren(...(state.mode === 'mission' && state.mission ? missionView(state) : freeView(state)).filter(Boolean));
    const here = scenarioOf(state);
    root.scrollTop = here === shape ? top : 0;
    shape = here;
    if (focusKey) (root.querySelector(`:is(${focusKey}):not(details:not([open]) > :not(summary) *)`) ?? root.querySelector('.current .btn, [data-do="reveal"]'))?.focus({ preventScroll: true });
    if (!state.revealed && state.prediction !== null && root.scrollHeight > root.clientHeight) {
      const current = root.querySelector('[data-do="reveal"], .round.current');
      if (current) root.scrollTop = Math.max(0, current.offsetTop + current.offsetHeight - root.clientHeight + 24);
    }
  }

  function showReveal() {
    const reveal = root.querySelector('.reveal');
    if (!reveal) return;
    reveal.focus({ preventScroll: true });
    root.scrollTop = reveal.offsetTop - 8;
  }

  /** A try that fell short says so where the learner is looking: the card is closed on a phone while a round runs, and behind the inspector after a knob was turned. */
  function sayAttempt({ lastRun }) {
    const attempt = lastRun?.attempt;
    if (!attempt || attempt.pass || shell.panel === 'card') return;
    const { marks, note } = attemptLines(attempt);
    session.notify(note ?? `還沒到：${marks.find((mark) => !mark.ok).text}。`, 'ask');
  }

  store.subscribe((state, prev) => {
    if (state.mission !== prev.mission || state.mode !== prev.mode) for (const name of Object.keys(open)) delete open[name];
    if (state.lastRun !== prev.lastRun) sayAttempt(state);
    if (WATCHED.some((key) => state[key] !== prev[key])) render(state);
    if (state.revealed && !prev.revealed) showReveal();
  });
  render(store.get());
}
