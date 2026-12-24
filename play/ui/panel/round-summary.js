/**
 * What a round that has just ended gave, and how long a round that runs still takes: the words of the message over the canvas
 * (round-result.js) and of the countdown in the step banner. DOM-free.
 */
import { METRICS } from '../../missions/define.js';
import { attemptLines, formatMetric } from './card-data.js';

/** Figures in the message. More than these are in the card and in the reveal. */
const MOST = 3;

/**
 * @returns null while no round of a question has ended, or
 *   { round, rounds, label, tone: 'ok' | 'miss' | 'aside', title, figures: [{ label, text, before }], marks, changed, note }
 *     figures   what the question compares, at most three; `before` is the same figure of the round before, or null
 *     marks     a free round: its goal, line by line: [{ ok, text }]
 *     changed   a free round: what the learner had turned
 *     note      why the round does not count, or why a repair is a dead end
 */
export function roundSummary({ mission, lastRun, results }) {
  if (!mission || !lastRun?.result) return null;
  const index = mission.runs.findIndex((run) => run.id === lastRun.runId);
  if (index === -1) return null;
  const run = mission.runs[index];
  const keys = [...new Set(mission.compare.filter(({ runs }) => !runs || runs.includes(run.id)).map(({ key }) => key))].slice(0, MOST);
  const earlier = index > 0 ? results[mission.runs[index - 1].id] ?? null : null;
  const figures = keys.map((key) => {
    const metric = METRICS[key];
    return { label: metric.label, text: formatMetric(metric, metric.get(lastRun.result)), before: earlier ? formatMetric(metric, metric.get(earlier)) : null };
  });
  const at = { round: index + 1, rounds: mission.runs.length, label: lastRun.label, figures, marks: null, changed: '', note: '' };
  if (run.free) {
    if (!lastRun.attempt) return { ...at, tone: 'aside', title: '這一輪不算', note: '中途改了設定。改好之後，從頭再跑一次。' };
    const lines = attemptLines(lastRun.attempt);
    const pass = lastRun.attempt.pass;
    return { ...at, tone: pass ? 'ok' : 'miss', title: pass ? '修好了' : '還沒修好', marks: lines.marks, changed: lines.changed, note: pass ? '' : lines.note ?? '' };
  }
  if (!lastRun.recorded) return { ...at, tone: 'aside', title: `第 ${index + 1} 輪跑完，不列入比較`, note: '這一輪的設定和 lab 不同。' };
  return { ...at, tone: 'ok', title: `第 ${index + 1} 輪跑完` };
}

/**
 * How long the round still takes on the learner's clock, in words: '' when there is nothing to count down.
 * `t` in ms, `seconds` the length of the round or null, `speed` how many simulated seconds pass in one, `skipAt` the ms from
 * which the rest is computed instead of shown, or null.
 */
export function timeLeft({ phase, t, seconds, speed, finishing, skipAt = null }) {
  if (seconds === null || phase !== 'running') return '';
  if (finishing) return '直接算到結束';
  const left = Math.max(0, Math.ceil((endOf({ seconds, skipAt }) - t) / 1000 / Math.max(1, speed)));
  if (left < 60) return `還要 ${left} 秒`;
  return `還要 ${Math.floor(left / 60)} 分 ${String(left % 60).padStart(2, '0')} 秒`;
}

/** Where the waiting ends, in simulated ms. */
const endOf = ({ seconds, skipAt }) => Math.min(seconds * 1000, skipAt ?? Infinity);

/** How much of what the learner has to wait for is over, 0 to 1; null where a run has no end. */
export const shareDone = ({ t, seconds, skipAt = null }) => (seconds === null ? null : Math.min(1, Math.max(0, t / endOf({ seconds, skipAt }))));
