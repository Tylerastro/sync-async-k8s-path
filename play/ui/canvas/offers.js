/** What the learner may change right now. In a mission that is what the mission is about; in free build, everything. DOM-free. */
import { BLOCK_TYPES, getPath, mergeConfig } from '../../sim/index.js';
import { connectionBudget } from '../../sim/k8s/index.js';
import { formatKnobValue } from '../format.js';
import { sandboxStart } from '../share.js';
import { knobsFor } from '../topologies.js';

/** May the learner turn this knob here? In free build also knobs of the other environment: using them switches to it. */
export function mayChange(state, key) {
  if (state.mode === 'sandbox' || !state.mission) return true;
  if (!state.knobs.some((knob) => knob.key === key)) return false;
  return state.mission.focus.includes(key) || state.mission.runs.some((run) => run.learner.includes(key));
}

/** Does the knob exist in the environment that is running? */
export const inEnvironment = (state, key) => state.knobs.some((knob) => knob.key === key);

/** May the learner use this one-off action? */
export const mayTrigger = (state, id) => state.mode === 'sandbox' || !state.mission || (state.mission.actions ?? []).includes(id) || (state.phase === 'waiting' && nextAction(state) === id);

/** The action type of the timeline step the learner is asked to do, or null. */
export const nextAction = (state) => (state.phase === 'waiting' ? state.mission.runs[state.runIndex]?.timeline.find((item) => item.learner && item.action)?.action.type ?? null : null);

/**
 * Handler blocks on offer: [{ type, ms | holdMs, note? }], or null when the round is not about the handler (an empty
 * palette in the mission, or neither focus nor a round touches the endpoint).
 */
export function blocksOffered(state) {
  const { mission } = state;
  if (state.mode === 'sandbox' || !mission) return Object.keys(BLOCK_TYPES).map((type) => ({ type }));
  if (mission.palette?.length === 0) return null;
  const about = mission.focus.some((key) => key.startsWith('endpoint.')) || mission.runs.some((run) => run.learner.includes('endpoint.program'));
  return about ? mission.palette ?? Object.keys(BLOCK_TYPES).map((type) => ({ type })) : null;
}

/** Change knobs, some of which may belong to Kubernetes: from the single-container environment this moves to the cluster first. */
export function patchAnywhere(session, patch) {
  const { state } = session;
  const missing = Object.entries(patch).some(([section, values]) => Object.keys(values).some((name) => !inEnvironment(state, `${section}.${name}`)));
  if (!missing) return session.patch(patch);
  if (state.mode !== 'sandbox') return false;
  return switchEnvironment(session, 'k8s', patch);
}

/**
 * Go on in the other environment with what the learner has built: the handler, the workers and every setting that exists in
 * both and that the learner had changed. What could not stay as it was, a notice says. `patch`: what else to change there.
 */
export function switchEnvironment(session, to, patch = {}) {
  const { config: from, topology, phase } = session.state;
  const knobs = knobsFor(to);
  const carried = carriedOver(from, sandboxStart(topology), knobs);
  let { config } = mergeConfig(mergeConfig(sandboxStart(to), carried, knobs).config, patch, knobs);
  const size = carried.pool?.size === undefined && to === 'k8s' ? fittingPool(config) : config.pool.size;
  config = mergeConfig(config, { pool: { size } }, knobs).config;
  session.openSandbox({ setup: { topology: to, config } });
  if (phase === 'running') session.play();
  const changed = SHOWN.map((key) => knobs.find((knob) => knob.key === key)).map((knob) => [knob, formatKnobValue(knob, getPath(from, knob.key)), formatKnobValue(knob, getPath(config, knob.key))]).filter(([, was, is]) => was !== is);
  session.notify(`已換到${NAMES[to]}，重新開始計時。${changed.length > 0 ? `跟著改的：${changed.map(([knob, was, is]) => `${spaced(knob.label)}從 ${spaced(was)}改成 ${is}`).join('，')}。` : ''}`);
  return true;
}

const NAMES = { k8s: ' Kubernetes', compose: '單一容器' };
/** Latin letters and digits keep a space to the Chinese after them. */
const spaced = (text) => (/\w$/.test(text) ? `${text} ` : text);

/** Settings that mean the same in both environments: the traffic, the handler and what the handler uses. */
const CARRIED = ['load.', 'endpoint.', 'server.', 'pool.size', 'pool.maxOverflow', 'pool.timeoutMs', 'db.maxConnections', 'memory.limitMiB'];
/** These stay even where the environments start with different ones: they are what the learner sees on the canvas. */
const BUILT = ['endpoint.kind', 'endpoint.program', 'server.workers'];
/** Of the settings that did not come along, those a learner would miss. */
const SHOWN = ['pool.size', 'server.cpuLimit', 'memory.limitMiB'];

/** Only what the learner changed: a Pod's own defaults differ from the container's for good reasons. */
function carriedOver(from, start, knobs) {
  const patch = {};
  for (const { key } of knobs) {
    if (!CARRIED.some((prefix) => key.startsWith(prefix))) continue;
    const value = getPath(from, key);
    if (value === undefined || (!BUILT.includes(key) && JSON.stringify(value) === JSON.stringify(getPath(start, key)))) continue;
    const [section, name] = key.split('.');
    (patch[section] ??= {})[name] = value;
  }
  return patch;
}

/** The pool the environment starts with, or as much of it as leaves room for all Pods and the one of a rollout. */
function fittingPool(config) {
  const { perPod, peak, limit, fits } = connectionBudget(config);
  if (fits) return config.pool.size;
  const { size, maxOverflow } = config.pool;
  return Math.max(1, Math.min(size, Math.floor((limit / peak) * (perPod / (config.server.workers * config.pool.engines))) - maxOverflow));
}
