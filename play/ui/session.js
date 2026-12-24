/**
 * What the learner is doing: which mission and round, which knobs, what counts as a comparable run. DOM-free; it only
 * needs a store and something with the Engine interface (see engine.js).
 *
 * A run is compared with 實測 only if it started on the round's target config and nobody touched it on the way. A free round
 * (a diagnosis' repair) has no target: it counts once it reaches its goal, whatever the learner changed to get there.
 *
 * With `watchMs`, a round is shown for that long on the learner's clock and the rest of it is computed (engine.skip()), so
 * that nobody waits for a result that is certain already. It stops at a step the learner has to do, and is shown again from
 * there. A round the learner changed on the way, or asked to see in full, plays to its end.
 */
import { goalMarks } from '../missions/define.js';
import { getPath, mergeConfig, normalizeConfig, patchFor } from '../sim/index.js';
import { formatKnobValue } from './format.js';
import { sandboxStart } from './share.js';
import { knobsFor, TOPOLOGIES } from './topologies.js';

export const SPEEDS = [1, 2, 5, 10, 20];
const PROGRESS_KEY = 'play.progress.v1';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (value) => JSON.parse(JSON.stringify(value));

/** Knobs whose value differs between two full configs. */
function configDiff(from, to, knobs) {
  return knobs
    .filter((knob) => !same(getPath(from, knob.key), getPath(to, knob.key)))
    .map((knob) => ({
      key: knob.key,
      label: knob.label,
      from: formatKnobValue(knob, getPath(from, knob.key)),
      to: formatKnobValue(knob, getPath(to, knob.key)),
    }));
}

/** 'section.name' of everything a partial config sets. */
const patchKeys = (patch) => Object.entries(patch).flatMap(([section, values]) => Object.keys(values).map((name) => `${section}.${name}`));

export const initialState = {
  mode: 'mission', // 'mission' | 'sandbox'
  mission: null,
  topology: 'compose',
  knobs: knobsFor('compose'),
  config: sandboxStart('compose'),
  runIndex: 0, // the round the learner should do next; runs.length when all are recorded
  results: {}, // run id -> result of a comparable run
  lastRun: null, // { runId, label, recorded, result, config: what it began with, attempt: of a free round, or null }
  attempts: {}, // id of a free round -> { pass, marks, changed, why, hinted, tries }: the last try that ran to its end
  revealed: null, // { claims, outcome }: outcome is the option the rounds came to
  phase: 'idle', // idle | running | paused | waiting | done
  t: 0,
  seconds: null,
  tainted: false, // this run is not comparable: set up differently, or touched on the way
  prompt: null, // text of the timeline step the learner is asked to do
  finishing: false,
  skipAt: null, // simulated ms from which the rest of the round is computed; null: it plays to its end
  speed: 2,
  notice: null, // { text, tone, id }
  progress: {}, // mission id -> { done: true } once it was compared with 實測; older visits left { prediction, correct }
};

export class Session {
  constructor({ store, engine, missions, storage = null, watchMs = null }) {
    this.store = store;
    this.engine = engine;
    this.missions = missions;
    this.storage = storage;
    this._performed = 0;
    this._startConfig = null;
    this._onTarget = false;
    this._running = null;
    this._hinted = null; // id of the free round whose repair was shown
    this.watchMs = watchMs; // null: every round plays to its end
    this._watched = 0; // ms the learner has watched since the round began, or since their last step in it
    this._whole = false; // the learner asked to see this round in full
    this._noticeId = 0;
    store.set({ progress: this._loadProgress() });
    engine.speed = store.get().speed;
    engine.onFrame((frame) => this._frame(frame));
    engine.onError((message) => {
      store.set({ phase: 'paused', finishing: false });
      this.notify(`模擬器停住了：${message}。按「重設」再試一次。`, 'bad');
    });
  }

  get state() {
    return this.store.get();
  }

  /** The round to do next, or null in the sandbox and after the last round. */
  get run() {
    const { mission, runIndex } = this.state;
    return mission?.runs[runIndex] ?? null;
  }

  /** Full config of the current round, or null. A free round has none: its setup is the learner's. */
  target() {
    return this.run && !this.run.free ? normalizeConfig(this.run.config, this.state.knobs) : null;
  }

  /** The setup a free round starts from: that of the round before it. Null where the round is not free. */
  base(index = this.state.runIndex) {
    const { mission, knobs } = this.state;
    if (!mission?.runs[index]?.free) return null;
    return normalizeConfig(mission.runs.slice(0, index).findLast((run) => !run.free).config, knobs);
  }

  /** What still differs from the current round's setup, in the order in which it can be changed: an HPA keeps `replicas` to itself. */
  remaining() {
    const target = this.target();
    if (!target) return [];
    const left = configDiff(this.state.config, target, this.state.knobs);
    const first = left.findIndex((d) => d.key === 'hpa.enabled' && !target.hpa.enabled);
    return first > 0 ? [left[first], ...left.toSpliced(first, 1)] : left;
  }

  notify(text, tone = 'info') {
    this.store.set({ notice: { text, tone, id: ++this._noticeId } });
  }

  // --- where we are

  openMission(id) {
    const mission = this.missions.find((m) => m.id === id);
    if (!mission) return false;
    const knobs = knobsFor(mission.topology);
    this.store.set({
      mode: 'mission',
      mission,
      topology: mission.topology,
      knobs,
      config: normalizeConfig(mission.runs[0].config, knobs),
      runIndex: 0,
      results: {},
      lastRun: null,
      attempts: {},
      revealed: null,
      notice: null,
    });
    this._hinted = null;
    this._fresh();
    return true;
  }

  /** Free play. `keep` carries the current knobs over, `setup` = { topology, config } brings its own. */
  openSandbox({ keep = false, setup = null } = {}) {
    const topology = setup?.topology ?? this.state.topology;
    const config = setup?.config ?? (keep ? this.state.config : sandboxStart(topology));
    this.store.set({ mode: 'sandbox', mission: null, config, topology, knobs: knobsFor(topology), results: {}, lastRun: null, attempts: {}, revealed: null, runIndex: 0, notice: null });
    this._fresh();
  }

  setTopology(id) {
    if (!TOPOLOGIES[id] || id === this.state.topology) return;
    // A Pod and a compose container have different shapes, so the environment brings its own setup.
    this.store.set({ topology: id, knobs: knobsFor(id), config: sandboxStart(id) });
    this._fresh();
  }

  // --- mission flow

  /** Set every knob to the current round's value. */
  applyTarget() {
    const target = this.target();
    if (target) this._setConfig(target);
  }

  /** Go back to any round, with its exact setup. */
  selectRun(index) {
    const { mission, knobs } = this.state;
    const run = mission?.runs[index];
    if (!run) return;
    this.store.set({ runIndex: index, config: run.free ? this.base(index) : normalizeConfig(run.config, knobs) });
    this._fresh();
  }

  /** One repair that works, for whoever is stuck in a free round. */
  solve() {
    if (!this.run?.free) return;
    this._hinted = this.run.id;
    const to = normalizeConfig(this.run.config, this.state.knobs);
    const changes = configDiff(this.base(), to, this.state.knobs).map((d) => `${d.label} ${d.from} → ${d.to}`).join('，');
    this._setConfig(to);
    this.notify(`一種解法：${changes}。跑跑看。`);
  }

  reveal() {
    const { mission, results, progress, revealed } = this.state;
    if (revealed || !mission || !mission.runs.every((run) => results[run.id])) return;
    const next = { ...progress, [mission.id]: { done: true } };
    this.store.set({ revealed: { claims: mission.check(results), outcome: mission.outcome(results) }, progress: next, notice: null });
    try {
      this.storage?.setItem(PROGRESS_KEY, JSON.stringify(next));
    } catch {
      // private mode or full storage: progress lasts for this visit only
    }
  }

  _loadProgress() {
    try {
      const value = JSON.parse(this.storage?.getItem(PROGRESS_KEY) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  // --- transport

  setSpeed(speed) {
    this.engine.speed = speed;
    this.store.set({ speed });
    this._replan();
  }

  play() {
    if (!this._mayStart()) return;
    if (this.state.phase === 'waiting') return;
    this.store.set({ phase: 'running' });
    this._replan();
    this.engine.play();
  }

  pause() {
    if (this.state.phase !== 'running') return;
    this.engine.pause();
    this.store.set({ phase: 'paused', finishing: false });
  }

  /** Jump to the end of the run. Only runs with an end have one. */
  finish() {
    if (this.state.seconds === null || !this._mayStart()) return;
    this.store.set({ phase: 'running', finishing: true, prompt: null, skipAt: null });
    this.engine.finish();
  }

  /** Play this round to its end. */
  watchAll() {
    this._whole = true;
    this._replan();
  }

  /** From where the rest of the round is computed, for a state: simulated ms, or null. */
  _skipAt({ seconds, tainted, phase, finishing, t, speed }) {
    if (this.watchMs === null || this._whole || seconds === null || tainted || finishing || (phase !== 'running' && phase !== 'paused')) return null;
    return Math.round(t + Math.max(0, this.watchMs - this._watched) * speed);
  }

  _replan() {
    const skipAt = this._skipAt(this.state);
    if (skipAt !== this.state.skipAt) this.store.set({ skipAt });
  }

  /** Compute the rest of the round, up to the learner's next step or to the end. */
  _skip() {
    this.store.set({ finishing: true, skipAt: null });
    this.engine.skip();
  }

  /** Once more the round that has just ended. After a comparable run the state is already at the next one. */
  again() {
    const { mission, lastRun } = this.state;
    if (lastRun?.recorded) {
      const index = mission.runs.findIndex((run) => run.id === lastRun.runId);
      if (mission.runs[index].free) { // the learner's own repair, not where the round began
        this.store.set({ runIndex: index, config: lastRun.config });
        this._fresh();
      } else this.selectRun(index);
    }
    this.play();
  }

  reset() {
    if (this.state.phase !== 'idle' && this._performed > 0 && this._startConfig) this.store.set({ config: this._startConfig });
    this._fresh();
  }

  /** Do the timeline step the learner was asked for. */
  doPrompt() {
    if (this.state.phase !== 'waiting') return;
    this._watched = 0; // what the step does is worth seeing
    this.store.set({ phase: 'running', prompt: null });
    this._replan();
    this.engine.perform();
    this.engine.play();
  }

  _mayStart() {
    const { mode, phase } = this.state;
    if (phase === 'done') this._fresh();
    if (this.state.phase === 'idle') {
      this._startConfig = this.state.config;
      this._onTarget = this.run !== null && this.remaining().length === 0;
      this.store.set({ tainted: mode === 'mission' && !this._onTarget });
    }
    return true;
  }

  /** New simulation at t = 0 with the current config. */
  _fresh() {
    const { mission, config, topology, runIndex, mode } = this.state;
    const run = mission ? mission.runs[Math.min(runIndex, mission.runs.length - 1)] : null;
    this._running = run;
    this._performed = 0;
    this._onTarget = false;
    this._watched = 0;
    this._whole = false;
    this.store.set({ phase: 'idle', t: 0, seconds: mode === 'mission' ? run.seconds : null, tainted: false, prompt: null, finishing: false, skipAt: null });
    this.engine.init({ config, topology, seconds: run?.seconds ?? null, timeline: run?.timeline ?? [] });
  }

  // --- knobs

  set(key, value) {
    return this.patch(patchFor(key, value));
  }

  /** Change knobs, live when a run is under way. Returns false (with a notice) when the values are not allowed. */
  patch(patch) {
    const { config, knobs, phase, mode } = this.state;
    let merged;
    try {
      merged = mergeConfig(config, patch, knobs);
      if (merged.config.endpoint.kind === 'sync' && merged.config.endpoint.program.some((b) => b.type === 'awaitIO')) {
        throw new RangeError('`def` 裡不能寫 `await`。換成 `time.sleep`，或留在 `async def`。');
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      this.notify(error.message, 'bad');
      return false;
    }
    if (merged.changed.length === 0) return true;
    if (phase === 'waiting') {
      const step = this._running.timeline[this._performed];
      if (step.patch && same(mergeConfig(config, step.patch, knobs).config, merged.config)) {
        this.doPrompt();
        return true;
      }
    }
    if (phase === 'idle' || phase === 'done') {
      this._setConfig(merged.config);
      return true;
    }
    this.store.set({ config: merged.config, tainted: mode === 'mission' });
    this._replan();
    this.engine.apply(patch);
    return true;
  }

  _setConfig(config) {
    this.store.set({ config: clone(config), notice: null });
    this._fresh();
  }

  /** One-off action such as { type: 'kill' }. */
  trigger(action) {
    const { phase, mode } = this.state;
    if (phase === 'waiting' && this._running.timeline[this._performed].action?.type === action.type) {
      this.doPrompt();
      return;
    }
    if (phase === 'idle' || phase === 'done') {
      this.notify('先按「執行」，再做這個動作。', 'ask');
      return;
    }
    if (mode === 'mission') this.store.set({ tainted: true });
    this._replan();
    this.engine.trigger(action);
  }

  // --- from the engine

  _frame(frame) {
    if (frame.notice) this.notify(frame.notice, 'bad');
    const patch = { t: frame.t };
    if (this.state.phase === 'running' && !this.state.finishing) this._watched += (frame.t - this.state.t) / this.state.speed;
    if (frame.performed > this._performed) {
      let { config } = this.state;
      for (const item of this._running.timeline.slice(this._performed, frame.performed)) {
        if (item.patch) config = mergeConfig(config, item.patch, this.state.knobs).config;
      }
      this._performed = frame.performed;
      patch.config = config;
    }
    if (frame.status === 'waiting' && this.state.phase === 'running') {
      patch.phase = 'waiting';
      patch.finishing = false;
      patch.prompt = this._running.timeline[this._performed].prompt;
    } else if (frame.status === 'running' && this.state.phase === 'waiting') {
      Object.assign(patch, { phase: 'running', prompt: null });
    }
    patch.skipAt = this._skipAt({ ...this.state, ...patch });
    this.store.set(patch);
    if (frame.status === 'done' && this.state.phase !== 'done') this._finished(frame.result);
    else if (this.state.skipAt !== null && this.state.phase === 'running' && this._watched >= this.watchMs) this._skip(); // last: a local engine answers at once
  }

  _finished(result) {
    const { mission, results, tainted, knobs, attempts } = this.state;
    const run = this._running;
    let recorded = mission !== null && this._onTarget && !tainted;
    const attempt = recorded && run.free ? this._attempt(run, result) : null;
    if (attempt) recorded = attempt.pass;
    const patch = { phase: 'done', finishing: false, skipAt: null, prompt: null, lastRun: { runId: run?.id ?? null, label: run?.label ?? '', recorded, result, config: this._startConfig, attempt } };
    if (attempt) patch.attempts = { ...attempts, [run.id]: { ...attempt, tries: (attempts[run.id]?.tries ?? 0) + 1 } };
    if (recorded) {
      patch.results = { ...results, [run.id]: result };
      const next = mission.runs.findIndex((r) => !patch.results[r.id]);
      patch.runIndex = next === -1 ? mission.runs.length : next;
      if (next !== -1) patch.config = this._prepare(mission.runs[next], knobs);
    }
    this.store.set(patch);
  }

  /** How a free round went: against its goal, and what the learner had changed. A change that is a known dead end says why. */
  _attempt(run, result) {
    const { mission, knobs } = this.state;
    const marks = goalMarks(run, result);
    const pass = marks.every((mark) => mark.ok);
    const changed = configDiff(this.base(mission.runs.indexOf(run)), this._startConfig, knobs);
    const keys = changed.map((d) => d.key);
    const decoy = pass || keys.length === 0 ? null : (run.decoys ?? []).find((one) => keys.every((key) => patchKeys(one.patch).includes(key)));
    return { pass, marks, changed, why: decoy?.why ?? null, hinted: this._hinted === run.id };
  }

  /** The next round's setup, except the knobs the learner has to change: those stay where the last run began. A free round goes on from the one before it. */
  _prepare(run, knobs) {
    if (run.free) return this.base(this.state.mission.runs.indexOf(run));
    const kept = {}; // merged in one go: the two ends of wait_time are only valid together
    for (const key of run.learner) {
      const [section, name] = key.split('.');
      (kept[section] ??= {})[name] = getPath(this._startConfig, key);
    }
    return mergeConfig(normalizeConfig(run.config, knobs), kept, knobs).config;
  }
}
