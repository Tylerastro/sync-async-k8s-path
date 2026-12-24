/**
 * The seconds of this run, the ones of the run before it, and when somebody changed something. One per page: the tiles and
 * the charts read the same one. DOM-free.
 */
const MARK_GAP_MS = 3000;
const KEEP = 900;
/** A run shorter than this says nothing the next one could be held against. */
const WORTH_KEEPING = 3;

const EVENT_LABELS = {
  oom: '記憶體不足', killed: '被終止', restart: '重啟', redeploy: '重新部署', startup_failed: '啟動失敗', inject: '送入一個請求',
  crashed: '容器當掉', liveness_failed: 'liveness 失敗', rollout_started: '換版', rollout_finished: '換版完成',
  rollout_deadline_exceeded: 'ProgressDeadlineExceeded', hpa_scaled: 'HPA 擴縮',
};

export class History {
  constructor() {
    this.token = -1;
    this.version = 0; // counts changes, for whoever redraws
    this.forget();
  }

  /** Another question: the old run has nothing to do with the next one. */
  forget() {
    this.buckets = [];
    this.previous = [];
    this.previousLabel = '';
    this.marks = []; // [{ t: ms, label }]
    this._label = '';
    this.version++;
  }

  /** A frame of the engine. `label` names the run, `knobs` the settings. */
  see(frame, { label = '', knobs = [] } = {}) {
    if (frame.token !== this.token) {
      this.token = frame.token;
      if (this.buckets.length >= WORTH_KEEPING) Object.assign(this, { previous: this.buckets, previousLabel: this._label });
      this.buckets = [];
      this.marks = [];
      this.version++;
    }
    if (frame.buckets.length === 0) return;
    this._label = label;
    for (const bucket of frame.buckets) {
      this.buckets.push(bucket);
      for (const event of bucket.events) this._mark(event, knobs);
    }
    if (this.buckets.length > KEEP * 1.3) this.buckets = this.buckets.slice(-KEEP);
    this.version++;
  }

  get last() {
    return this.buckets[this.buckets.length - 1] ?? null;
  }

  _mark(event, knobs) {
    if (event.type === 'knob' && event.t === 0) return;
    const label = event.type === 'knob' ? event.keys.map((key) => knobs.find((knob) => knob.key === key)?.label ?? key).join('、') : EVENT_LABELS[event.type] ?? event.label;
    if (!label) return;
    const last = this.marks[this.marks.length - 1];
    if (last && last.label === label && event.t - last.t < MARK_GAP_MS) last.t = event.t;
    else this.marks.push({ t: event.t, label });
  }
}

const made = new WeakMap();

/** The history of an engine; the first caller starts it. */
export function historyOf({ engine, store }) {
  if (made.has(engine)) return made.get(engine);
  const history = new History();
  made.set(engine, history);
  engine.onFrame((frame) => {
    const { mission, runIndex, knobs, phase, lastRun } = store.get();
    // The round moves on in the same frame that ends the run.
    const label = phase === 'done' ? lastRun?.label : mission?.runs[runIndex]?.label;
    history.see(frame, { label: label ?? '', knobs });
  });
  store.subscribe((state, prev) => {
    if (state.mission !== prev.mission || state.topology !== prev.topology || state.mode !== prev.mode) history.forget();
  });
  return history;
}
