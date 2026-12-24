/** Numbers of the scenario card: what a round gave, and the simulated next to the measured ones. DOM-free. */
import { differencePct, METRICS } from '../../missions/define.js';
import { formatAsWritten, formatCompact, formatNumber } from '../format.js';

const withUnit = (metric, text) => (metric.unit ? `${text} ${metric.unit}` : text);
const signed = (percent) => `${Math.round(percent) > 0 ? '+' : ''}${Math.round(percent) || 0}%`;

export function formatMetric(metric, value) {
  if (value === null || value === undefined) return '–';
  const digits = metric.unit === '%' && value < 10 ? 1 : metric.digits;
  return withUnit(metric, metric.unit ? formatNumber(value, digits) : formatCompact(value));
}

/** What the rounds so far gave in the first metric the question compares: { label, of: run id -> { text, share } }. */
export function roundFigures(mission, results) {
  const metric = METRICS[mission.compare[0].key];
  const values = new Map(mission.runs.filter((run) => results[run.id]).map((run) => [run.id, metric.get(results[run.id])]));
  const top = Math.max(0, ...[...values.values()].map((value) => value ?? 0));
  return {
    label: metric.label,
    of: new Map([...values].map(([id, value]) => [id, { text: formatMetric(metric, value), share: top > 0 ? (value ?? 0) / top : 0 }])),
  };
}

/**
 * The tables of the reveal: [{ title, compared: boolean, rows: [{ label, sim, lab, measured: boolean, off: text | null, far: boolean }] }].
 * A figure only counts as measured when the lab wrote it down.
 */
export function compareTables(mission, results) {
  return mission.compare.map(({ key, label, runs }) => {
    const metric = METRICS[key];
    return {
      title: label ?? metric.label,
      compared: !!metric.tolerance,
      rows: mission.runs.filter((run) => !runs || runs.includes(run.id)).map((run) => {
        const sim = metric.get(results[run.id]);
        const lab = run.measured?.[key];
        const measured = lab !== undefined && lab !== null;
        const off = metric.tolerance ? differencePct(metric, sim, lab) : null;
        return {
          label: run.label,
          sim: formatMetric(metric, sim),
          lab: measured ? withUnit(metric, formatAsWritten(lab)) : run.measured ? 'README 沒寫' : '沒有量',
          measured,
          off: off === null ? null : signed(off),
          far: off !== null && Math.abs(off) > metric.tolerance,
        };
      }),
    };
  });
}

/** What the dashboard of a diagnosis showed, 實測 of its first round: [{ label, text }]. */
export function signsOf(mission) {
  const { measured } = mission.runs[0];
  return mission.signs.map(({ key, label, of }) => {
    const metric = METRICS[key];
    const value = formatAsWritten(measured[key]);
    return { label: label ?? metric.label, text: withUnit(metric, of === undefined ? value : `${value} / ${formatAsWritten(of)}`) };
  });
}

const changesOf = (changed) => changed.map((d) => `${d.label} ${d.from} → ${d.to}`).join('，');

/**
 * A try at a free round that fell short, in words: { marks: [{ ok, text }], changed, note }. `changed` is what the learner
 * had turned, `note` why that is a dead end where the mission knows it.
 */
export function attemptLines(attempt) {
  return {
    marks: attempt.marks.map(({ key, label, value, min, ok }) => ({
      ok,
      text: `${label} ${formatMetric(METRICS[key], value)}，目標${min === undefined ? '最多' : '至少'} ${formatMetric(METRICS[key], min ?? attempt.marks.find((mark) => mark.key === key).max)}`,
    })),
    changed: attempt.changed.length > 0 ? `你改了：${changesOf(attempt.changed)}` : '',
    note: attempt.changed.length === 0 ? '什麼都沒改，結果和現況一樣。' : attempt.why,
  };
}

/** The repair that worked, for the reveal: what was turned, and the first figure of the goal before and after. Null where no round was free. */
export function repairOf(mission, results, attempts) {
  const index = mission.runs.findIndex((run) => run.free);
  const run = mission.runs[index];
  const attempt = run && attempts[run.id];
  if (!attempt?.pass || !results[run.id]) return null;
  const metric = METRICS[run.goal[0].key];
  const before = results[mission.runs[index - 1].id];
  return {
    changed: changesOf(attempt.changed),
    figure: `${metric.label} ${formatMetric(metric, metric.get(before))} → ${formatMetric(metric, metric.get(results[run.id]))}`,
    hinted: attempt.hinted,
    tries: attempt.tries,
  };
}

/** Lab files behind the measured numbers of a mission, each once. */
export const sourcesOf = (mission) => [...new Set(mission.runs.filter((run) => run.measured).map((run) => run.measured.source))];
export const gapsOf = (mission) => [...new Set(mission.runs.flatMap((run) => run.gaps))];
