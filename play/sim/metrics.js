/** One-second metric buckets, latency histograms and the run summary. */

const BIN_BASE_MS = 0.1;
const BIN_GROWTH = Math.log(1.03);
const BIN_COUNT = 500; // 0.1 ms .. ~260 s in 3% steps

/** Log-binned latency histogram: percentiles within 3%, mergeable, constant memory. */
export class Histogram {
  constructor() {
    this.bins = new Uint32Array(BIN_COUNT);
    this.count = 0;
    this.sum = 0;
  }

  add(ms) {
    const i = ms <= BIN_BASE_MS ? 0 : Math.min(BIN_COUNT - 1, Math.floor(Math.log(ms / BIN_BASE_MS) / BIN_GROWTH));
    this.bins[i]++;
    this.count++;
    this.sum += ms;
  }

  merge(other) {
    for (let i = 0; i < BIN_COUNT; i++) this.bins[i] += other.bins[i];
    this.count += other.count;
    this.sum += other.sum;
  }

  /** @returns {number|null} milliseconds, null when empty */
  quantile(q) {
    if (this.count === 0) return null;
    const target = Math.max(1, Math.ceil(q * this.count));
    let seen = 0;
    for (let i = 0; i < BIN_COUNT; i++) {
      seen += this.bins[i];
      if (seen >= target) return BIN_BASE_MS * Math.exp((i + 0.5) * BIN_GROWTH);
    }
    return null;
  }

  mean() {
    return this.count === 0 ? null : this.sum / this.count;
  }
}

class EndpointStats {
  constructor() {
    this.requests = 0;
    this.failures = 0;
    this.failuresByType = {};
    this.latency = new Histogram();
  }

  add(status, ms) {
    this.requests++;
    this.latency.add(ms);
    if (status !== 'ok') {
      this.failures++;
      this.failuresByType[status] = (this.failuresByType[status] ?? 0) + 1;
    }
  }

  summary(seconds) {
    return {
      requests: this.requests,
      failures: this.failures,
      failuresByType: { ...this.failuresByType },
      rps: this.requests / seconds,
      okRps: (this.requests - this.failures) / seconds,
      avgMs: this.latency.mean(),
      p50Ms: this.latency.quantile(0.5),
      p95Ms: this.latency.quantile(0.95),
    };
  }
}

/** Percentile window of the *Window fields, same as Locust's sliding percentiles. */
export const WINDOW_SECONDS = 10;

export class Metrics {
  constructor({ maxBuckets = 900 } = {}) {
    this.maxBuckets = maxBuckets;
    this.buckets = [];
    this.events = [];
    this.total = new EndpointStats();
    this.probe = new EndpointStats();
    this.byEndpoint = {};
    this._recent = [];
    this._reset();
  }

  _reset() {
    this._ok = 0;
    this._failed = 0;
    this._failures = {};
    this._latency = new Histogram();
    this._probe = { ok: 0, failed: 0, maxMs: null };
    this._events = [];
    this._samples = 0;
    this._gauges = null;
  }

  /** Record a finished request as the client saw it. */
  record(endpoint, status, ms) {
    this.total.add(status, ms);
    (this.byEndpoint[endpoint] ??= new EndpointStats()).add(status, ms);
    this._latency.add(ms);
    if (status === 'ok') this._ok++;
    else {
      this._failed++;
      this._failures[status] = (this._failures[status] ?? 0) + 1;
    }
  }

  recordProbe(status, ms) {
    this.probe.add(status, ms);
    if (status === 'ok') this._probe.ok++;
    else this._probe.failed++;
    this._probe.maxMs = Math.max(this._probe.maxMs ?? 0, ms);
  }

  /** Log a notable moment (knob change, OOM, restart, injection). Also attached to its bucket for chart marks. */
  event(t, type, detail = {}) {
    const entry = { t, type, ...detail };
    this.events.push(entry);
    if (this.events.length > 500) this.events.shift();
    this._events.push(entry);
  }

  /** Average gauge samples taken during the bucket. */
  sample(gauges) {
    if (!this._gauges) this._gauges = { ...gauges };
    else for (const key of Object.keys(gauges)) this._gauges[key] += gauges[key];
    this._samples++;
  }

  /** Close the current one-second bucket. `extra` carries values measured over the bucket (CPU, lag). */
  close(second, extra) {
    this._recent.push(this._latency);
    if (this._recent.length > WINDOW_SECONDS) this._recent.shift();
    const window = new Histogram();
    for (const h of this._recent) window.merge(h);
    const bucket = {
      t: second,
      rps: this._ok,
      failRps: this._failed,
      failures: this._failures,
      p50Ms: this._latency.quantile(0.5),
      p95Ms: this._latency.quantile(0.95),
      p50WindowMs: window.quantile(0.5),
      p95WindowMs: window.quantile(0.95),
      avgWindowMs: window.mean(),
      rpsWindow: window.count / this._recent.length, // finished requests per second, failures included
      probe: this._probe,
      events: this._events,
    };
    const n = this._samples || 1;
    for (const [key, value] of Object.entries(this._gauges ?? {})) bucket[key] = value / n;
    Object.assign(bucket, extra);
    this.buckets.push(bucket);
    if (this.buckets.length > this.maxBuckets) this.buckets.shift();
    this._reset();
    return bucket;
  }

  summary(seconds) {
    const span = Math.max(seconds, 1e-9);
    const byEndpoint = {};
    for (const [name, stats] of Object.entries(this.byEndpoint)) byEndpoint[name] = stats.summary(span);
    return { ...this.total.summary(span), byEndpoint, probe: this.probe.summary(span) };
  }
}
