/** What the inspector shows for a node, or for no node at all. DOM-free. */
import { mayChange } from '../canvas/offers.js';

/** Edited on the canvas, on the handler board. */
const ELSEWHERE = new Set(['endpoint.program']);
/** More knobs than this in one list are easier to scan under the headings of their groups. */
const LONG = 6;

const known = (state) => new Map(state.knobs.filter((knob) => !ELSEWHERE.has(knob.key)).map((knob) => [knob.key, knob]));
const unique = (keys) => [...new Set(keys)];

/**
 * @param {object|null} kind  a node kind of ui/registry.js; null: nothing is selected
 * @param {object} state      the store's state
 * @param {Map<string, {label: string, order: number}>} groups  headings by Knob.group
 * @returns {{ sections: { title: string, keys: string[] }[], fixed: string[] }}
 *   `sections` hold what may be changed now, `fixed` what the question keeps as it is
 */
export function knobPlan(kind, state, groups) {
  const knobs = known(state);
  const { mission } = state;
  if (mission) {
    const own = kind ? listed(kind) : unique([...mission.focus, ...mission.runs.flatMap((run) => run.learner)]);
    const here = unique(own).filter((key) => knobs.has(key));
    const free = here.filter((key) => mayChange(state, key));
    return {
      sections: free.length > 0 ? [{ title: '這一題能調的', keys: free }] : [],
      fixed: here.filter((key) => !free.includes(key) && knobs.get(key).chapter <= mission.chapter), // later ones are not explained yet
    };
  }
  const own = kind ? unique(listed(kind)).filter((key) => knobs.has(key)) : [...knobs.keys()];
  if (kind && titled(kind)) return { sections: kind.knobs.map(({ title, keys }) => ({ title, keys: keys.filter((key) => knobs.has(key)) })).filter(({ keys }) => keys.length > 0), fixed: [] };
  if (kind && own.length <= LONG) return { sections: own.length > 0 ? [{ title: '旋鈕', keys: own }] : [], fixed: [] };
  const byGroup = new Map();
  for (const key of own) {
    const { group } = knobs.get(key);
    (byGroup.get(group) ?? byGroup.set(group, []).get(group)).push(key);
  }
  const entries = [...byGroup];
  if (!kind) entries.sort((a, b) => (groups.get(a[0])?.order ?? 999) - (groups.get(b[0])?.order ?? 999));
  return { sections: entries.map(([group, keys]) => ({ title: groups.get(group)?.label ?? group, keys })), fixed: [] };
}

const titled = ({ knobs = [] }) => knobs.some((entry) => typeof entry !== 'string');
const listed = ({ knobs = [] }) => knobs.flatMap((entry) => (typeof entry === 'string' ? [entry] : entry.keys));

/** Either the number of users or the curve decides how many there are. The one without effect only takes up room. */
export function hasEffect(key, { load }) {
  if (key === 'load.curve') return load.mode === 'curve';
  if (key === 'load.users' || key === 'load.spawnRate') return load.mode !== 'curve';
  return true;
}

/** What a change of the knob costs, for knobs that cannot change in a running process. */
export function restartNote(knob, topology) {
  if (!knob.restarts) return null;
  return topology === 'k8s' ? '改了會換版，Pod 逐一換新。' : '改了會重啟容器，所有連線斷開重連。';
}

/** Ids of registerMirror() a node shows, its own first. Who runs the handler also shows the code of it. */
export function mirrorsOf(kind, state, mirrors) {
  const here = mirrors.filter((mirror) => mirror.when(state));
  if (!kind) return here.map((mirror) => mirror.id).reverse(); // the environment's own source leads
  const ids = [kind.mirror, kind.runsHandler ? 'handler' : null].filter(Boolean);
  return unique(ids).filter((id) => here.some((mirror) => mirror.id === id));
}

/** Where a source that holds several objects opens: at the first line that reads `start`, otherwise at the top. */
export const startLine = (lines, start) => Math.max(0, lines.indexOf(start));
