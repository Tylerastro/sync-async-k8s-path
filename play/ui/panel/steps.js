/**
 * The one thing to do now, worked out from the state, in a few words. The step banner shows it; the question, the task in
 * full and what to watch stand on the card. DOM-free.
 */
import { BLOCK_TYPES } from '../../sim/index.js';
import { BLOCK_NAMES, blockTime, KINDS, surplusBlocks } from '../nodes/handler-program.js';

/**
 * @returns {{ kind: string, text: string, label?: string, round?: number, rounds?: number, wanted?: string[] }}
 * `text` is rich text, `label` the button that does the step for the learner, `wanted` the knob keys that still differ.
 *   free, free-idle   no question; `tour` is what the learner has done here: { ran, built, looked }
 *   free-done         no question and nothing left to show: no banner
 *   bet      choose an answer first            fix      the setup is not the round's yet
 *   repair   a free round: the learner has to find what to change, nothing is done for them
 *   run      the setup is right, start         watch    running
 *   astray   running with another setup than the lab's
 *   prompt   the run stopped and waits for the learner       reveal, next   all rounds are in
 */
export function stepOf(state, { session, missions, tour = {} }) {
  const { mode, mission, phase, prediction, prompt, runIndex, revealed, lastRun, tainted } = state;
  if (mode === 'sandbox' || !mission) {
    if (phase === 'idle' && !tour.ran) return { kind: 'free-idle', text: '按「執行」，讓請求跑起來', label: '執行' };
    if (!tour.built) return { kind: 'free', text: '從元件盤拖一個東西進來' };
    if (!tour.looked) return { kind: 'free', text: '點一個元件，看它的細節' };
    return { kind: 'free-done', text: '' };
  }
  const rounds = mission.runs.length;
  if (prediction === null) return { kind: 'bet', text: mission.kind === 'diagnose' ? '先押：瓶頸是誰' : '先押一個答案', label: '看選項' };
  if (revealed) {
    const next = missions[missions.indexOf(mission) + 1];
    return { kind: 'next', text: '對照完了', label: next ? `下一題：${next.lab}` : '去自由搭建', next: next?.id ?? 'sandbox' };
  }
  if (runIndex >= rounds) return { kind: 'reveal', text: `${rounds} 輪都跑完了`, label: '揭曉：對照實測', round: rounds, rounds };
  const at = { round: runIndex + 1, rounds };
  if (prompt) return { kind: 'prompt', text: shortPrompt(prompt), label: '現在做', ...at };
  const run = mission.runs[runIndex];
  if (phase === 'running' || phase === 'paused') {
    if (tainted && run.free) return { kind: 'astray', text: '中途改了設定，這輪不算', label: '重跑', ...at };
    if (tainted) return { kind: 'astray', text: '設定和 lab 不同，不會和實測比較', label: '重設', ...at };
    return { kind: 'watch', text: phase === 'paused' ? '暫停中，按「繼續」' : '看畫布，等這一輪跑完', ...at };
  }
  if (run.free) return { ...repairStep(state, run, session.base()), ...at };
  const left = session.remaining();
  const again = lastRun && !lastRun.recorded && lastRun.runId === run.id;
  if (left.length > 0) return { kind: 'fix', text: again ? '上一輪不列入比較，先調回設定' : surplusText(state, session) || changeText(left, state.config, session.target()), label: '幫我調好', wanted: left.map((d) => d.key), ...at };
  return { kind: 'run', text: again ? '上一輪不列入比較，再跑一次' : '設定好了，開始跑', label: `跑第 ${runIndex + 1} 輪`, ...at };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A free round: nothing to start while the setup is the one that has just been seen to fall short. */
function repairStep({ config, lastRun, runIndex }, run, base) {
  const tried = lastRun?.runId === run.id && !lastRun.recorded ? lastRun : null;
  if (same(config, base) && !tried) return { kind: 'repair', text: '選一個旋鈕，動手修' };
  if (tried?.attempt && same(config, tried.config)) return { kind: 'repair', text: '還沒修好，換個做法' };
  if (same(config, base)) return { kind: 'repair', text: '回到原樣了，換個做法' };
  return { kind: 'run', text: tried && !tried.attempt ? '這次不要中途改，再跑' : '改好了，跑跑看', label: `跑第 ${runIndex + 1} 輪` };
}

/** The sentence of a prompt that names the button. */
const shortPrompt = (prompt) => /按「[^」]+」/.exec(prompt)?.[0] ?? prompt.split('。')[0];

/** Things that are put on the canvas or taken off it, not switched. */
const PLACED = new Set(['pgbouncer.enabled']);

/** The first change that is still missing. The next one gets its turn when this one is done. */
function changeText(left, config, target) {
  const { kind, program } = target.endpoint;
  if (left.some((d) => d.key === 'endpoint.program')) {
    const now = config.endpoint.program.map((block) => JSON.stringify(block));
    const block = program.find((one) => !now.includes(JSON.stringify(one))) ?? program[0];
    const twin = config.endpoint.program.some((one) => one.type === block.type); // then only the time tells them apart
    return `把 \`${BLOCK_NAMES[block.type]}\`${twin ? ` ${blockTime(block)}` : ''} 拖進 \`${KINDS[kind].title}\``;
  }
  const [{ key, label, to }] = left;
  if (key === 'endpoint.kind') return `端點改成 \`${KINDS[kind].title}\``;
  const placed = PLACED.has(key);
  if (to === '開') return `${placed ? '加上' : '打開'} \`${label}\``;
  if (to === '關') return `${placed ? '拿掉' : '關掉'} \`${label}\``;
  return `\`${label}\` 改成 ${to.split('，').at(-1)}`;
}

/** The blocks of the round are all there, but not alone. */
function surplusText({ config }, session) {
  const names = surplusBlocks(session).map((i) => `\`${BLOCK_NAMES[config.endpoint.program[i].type]}\``);
  return names.length > 0 ? `多了積木，拿掉 ${[...new Set(names)].join('、')}` : '';
}

/** Is a palette item the very block a round asks for? An item without a time stands for any time. */
function isBlock(item, block) {
  const { field } = BLOCK_TYPES[block.type];
  return item?.type === block.type && (item[field] === undefined || item[field] === block[field]);
}

/**
 * What canvas.highlight() should mark for a step: the knobs, and for a change of the handler the blocks to drag.
 * `items` are the palette items on offer, `target` the config the round needs.
 */
export function pointersOf({ wanted = [] }, { config, items, target }) {
  if (!target || !wanted.some((key) => key.startsWith('endpoint.'))) return wanted;
  const now = config.endpoint.program.map((block) => JSON.stringify(block));
  const goal = target.endpoint.program;
  const fresh = goal.filter((block) => !now.includes(JSON.stringify(block)));
  // The same block in the other lane is still a block to drag.
  const blocks = wanted.includes('endpoint.kind') && fresh.length === 0 ? goal : fresh;
  return [...wanted, ...items.filter((item) => blocks.some((block) => isBlock(item.payload?.item, block))).map((item) => `item:${item.id}`)];
}
