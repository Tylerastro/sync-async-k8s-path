/** The simulator: wires scheduler, load generator, topology and metrics together. No DOM, no wall clock. */
import { Scheduler } from './scheduler.js';
import { createRng } from './rng.js';
import { Metrics, WINDOW_SECONDS } from './metrics.js';
import { DISPATCH_MS, LoadGenerator } from './loadgen.js';
import { composeTopology } from './topology.js';
import { checkValue, endpointsFor, KNOBS, mergeConfig, normalizeConfig } from './schema.js';

export const TICK_MS = 100;
const BUCKET_MS = 1000;
/** Failures in a snapshot, unless the caller asks for more. A renderer sees each of them in several snapshots and tells them apart by id. */
const MAX_FAILURES = 64;

/** Program used by trigger({ type: 'inject', block }). */
const PROGRAM_KNOB = KNOBS.find((knob) => knob.key === 'endpoint.program');

export class Simulation {
  constructor(config, { seed = 1, topology = composeTopology } = {}) {
    this.knobs = [...KNOBS, ...topology.knobs];
    this.config = normalizeConfig(config, this.knobs);
    this.seed = seed;
    this.sched = new Scheduler();
    this._metrics = new Metrics();
    const rng = createRng(seed);
    this.topology = topology.create({
      sched: this.sched,
      rng,
      config: this.config,
      metrics: this._metrics,
      onRespond: (req) => (req.onDone ? req.onDone(req.status) : this.load.respond(req)),
      connectionLost: (dropped, mode) => this.load.connectionLost(dropped, mode),
    });
    this.load = new LoadGenerator({
      sched: this.sched,
      rng,
      config: this.config,
      endpoints: endpointsFor(this.config),
      frontend: this.topology,
      metrics: this._metrics,
    });
    this._cpuSeen = new WeakMap();
    this._attackerSeen = 0;
    this._dbCpuSeen = 0;
    this._tick = this._tick.bind(this);
    this._closeBucket = this._closeBucket.bind(this);
    this.topology.start();
    this.sched.at(0, this._tick);
    this.sched.at(BUCKET_MS, this._closeBucket);
  }

  /** Simulated time in ms. */
  get now() {
    return this.sched.now;
  }

  /**
   * Advance simulated time by dtMs. With maxEvents the call may stop early so a UI thread can breathe:
   * it returns the milliseconds still owed, 0 when done. Slicing never changes the result.
   */
  step(dtMs, { maxEvents = Infinity } = {}) {
    const until = this.sched.now + dtMs;
    return this.sched.run(until, maxEvents) ? 0 : until - this.sched.now;
  }

  /** Change knobs while running. Takes a partial config; throws RangeError (with .errors) and changes nothing if invalid. */
  apply(patch) {
    const { config, changed } = mergeConfig(this.config, patch, this.knobs);
    if (changed.length === 0) return [];
    this.config = config;
    this._metrics.event(this.now, 'knob', { keys: changed });
    this.load.reconfigure(config, endpointsFor(config));
    this.topology.reconfigure(config, changed);
    return changed;
  }

  /**
   * One-off events.
   *   { type: 'inject', block: { type: 'blockingIO', ms: 1000 }, kind?: 'async'|'sync', count?: 1 } -> request ids
   *   { type: 'kill' } / { type: 'restart' } and whatever the topology adds -> true
   */
  trigger(action) {
    if (action.type === 'inject') {
      const program = action.program ?? [action.block];
      const problem = checkValue(PROGRAM_KNOB, program);
      if (problem) throw new RangeError(problem);
      const kind = action.kind ?? 'async';
      this._metrics.event(this.now, 'inject', { kind, program });
      return this.load.inject({ name: 'injected', kind, program }, action.count ?? 1);
    }
    if (!this.topology.trigger(action)) throw new RangeError(`unknown action: ${action.type}`);
    this._metrics.event(this.now, 'action', { action: { ...action } });
    return true;
  }

  *_processes() {
    for (const container of this.topology.containers) for (const p of container.processes) if (p.alive) yield p;
  }

  _gauges() {
    const { users, waiting, abandoned } = this.load.census();
    const g = {
      users,
      waitingUsers: waiting,
      abandoned,
      inflight: 0,
      connections: 0,
      loopQueued: 0,
      threadsInUse: 0,
      threadsQueued: 0,
      threadsTotal: 0,
      poolInUse: 0,
      poolWaiting: 0,
      poolTotal: 0,
      dbConnections: this.topology.database.connections,
      dbActive: this.topology.database.activeTransactions,
      memoryMiB: 0,
      memoryDemandMiB: 0,
    };
    for (const p of this._processes()) {
      const pool = p.poolFor(this.config.endpoint.kind);
      g.inflight += p.inflight.size;
      g.connections += p.connections;
      g.loopQueued += p.loopQueue.length;
      g.threadsInUse += p.threadsInUse;
      g.threadsQueued += p.threadWaiters.length;
      g.threadsTotal += p.threads;
      g.poolInUse += pool.inUse;
      g.poolWaiting += pool.waiting;
      g.poolTotal += pool.size + pool.maxOverflow;
    }
    for (const container of this.topology.containers) {
      g.memoryMiB += container.memoryMiB();
      g.memoryDemandMiB += container.memoryDemandMiB();
    }
    return Object.assign(g, this.topology.gauges());
  }

  _tick() {
    if (this.now % DISPATCH_MS === 0) this.load.dispatchUsers();
    this.topology.tick(TICK_MS);
    this._metrics.sample(this._gauges());
    this.sched.at(this.now + TICK_MS, this._tick);
  }

  _closeBucket() {
    const processes = [];
    let cpuPct = 0;
    let lagSum = 0;
    let lagCount = 0;
    let loopLagMs = 0;
    for (const p of this._processes()) {
      const busy = p.core.busyMs - (this._cpuSeen.get(p) ?? 0);
      this._cpuSeen.set(p, p.core.busyMs);
      const lagMs = Math.max(p.lagMax, p.currentLagMs());
      processes.push({ id: p.id, cpuPct: busy / 10, loopLagMs: lagMs, inflight: p.inflight.size });
      cpuPct += busy / 10;
      lagSum += p.lagSum;
      lagCount += p.lagCount;
      loopLagMs = Math.max(loopLagMs, lagMs);
      p.lagSum = p.lagCount = p.lagMax = 0;
    }
    const attacker = this.load.cpuMs();
    const { cpuMs } = this.topology.database;
    this._metrics.close(this.now / 1000, {
      cpuPct,
      processes,
      loopLagMs,
      loopLagAvgMs: lagCount > 0 ? lagSum / lagCount : loopLagMs,
      attackerCpuPct: (attacker - this._attackerSeen) / 10,
      dbCpuPct: (cpuMs - this._dbCpuSeen) / 10,
    });
    this._attackerSeen = attacker;
    this._dbCpuSeen = cpuMs;
    this.sched.at(this.now + BUCKET_MS, this._closeBucket);
  }

  /** Closed one-second buckets, oldest first. Pass the last `t` you have seen to get only newer ones. */
  metrics({ since = -1 } = {}) {
    const { buckets } = this._metrics;
    if (since < 0) return buckets.slice();
    let i = buckets.length;
    while (i > 0 && buckets[i - 1].t > since) i--;
    return buckets.slice(i);
  }

  /** Bounded log of notable moments: knob, inject, injected_done, oom, restart, ... */
  events() {
    return this._metrics.events.slice();
  }

  /** Totals since the start. */
  summary() {
    return { seconds: this.now / 1000, ...this._metrics.summary(this.now / 1000), events: this.events() };
  }

  /**
   * State for a renderer. `requests` is a stable sample (a request stays in it for its whole life as long as the
   * sampling rate does not change); each one stands for `sampleRate` requests. `failures` are the latest requests of
   * the same sample that ended without an answer or with an error: they are gone from `requests` by then. With
   * `failuresSince` (simulated ms) only those from then on; `failuresCut` says whether there were more than fit.
   */
  snapshot({ maxRequests = 200, maxFailures = MAX_FAILURES, failuresSince = 0 } = {}) {
    const now = this.now;
    const { pending } = this.load;
    let sampleRate = 1;
    while (pending.size / sampleRate > maxRequests) sampleRate *= 2;
    const requests = [];
    for (const req of pending) {
      if (!req.isProbe && !req.injected && req.id % sampleRate !== 0) continue;
      const age = now - req.stageAt;
      requests.push({
        id: req.id,
        endpoint: req.endpoint,
        kind: req.kind,
        processId: req.process?.id ?? null,
        stage: req.stage,
        progress: req.stageMs > 0 ? Math.min(1, age / req.stageMs) : null,
        stageAgeMs: age,
        ageMs: now - req.startedAt,
        onThread: req.onThread === true,
        probe: req.isProbe,
        injected: req.injected,
        failed: req.status !== 'ok',
      });
    }
    const { load } = this.config;
    const failures = this.load.failures.filter((f) => f.t >= failuresSince && (f.probe || f.injected || f.id % sampleRate === 0));
    return {
      t: now,
      gauges: this._gauges(),
      topology: {
        attacker: { client: load.client, processes: load.processes, ...this.load.census() },
        containers: this.topology.containers.map((c) => ({
          id: c.id,
          state: c.state,
          exitReason: c.exitReason,
          restarts: c.restarts,
          memoryMiB: c.memoryMiB(),
          memoryDemandMiB: c.memoryDemandMiB(),
          memoryLimitMiB: c.config.memory.limitMiB,
          throttledPeriods: c.quota.throttledPeriods,
          processes: c.processes.map((p) => {
            const { loopCurrent } = p;
            return {
              id: p.id,
              alive: p.alive,
              accepting: p.accepting,
              connections: p.connections,
              inflight: p.inflight.size,
              loop: {
                queued: p.loopQueue.length,
                lagMs: p.currentLagMs(),
                busy: p.loopBusy,
                blocked: loopCurrent?.stage === 'blocking',
                requestId: loopCurrent?.id ?? null,
              },
              threads: { total: p.threads, inUse: p.threadsInUse, queued: p.threadWaiters.length },
              pools: Object.entries(p.pools).map(([kind, pool]) => ({
                kind,
                size: pool.size,
                maxOverflow: pool.maxOverflow,
                open: pool.open,
                inUse: pool.inUse,
                waiting: pool.waiting,
                timeouts: pool.timeouts,
              })),
            };
          }),
        })),
        database: {
          connections: this.topology.database.connections,
          maxConnections: this.topology.database.maxConnections,
          active: this.topology.database.activeTransactions,
          refused: this.topology.database.refused,
        },
        ...this.topology.snapshot(),
      },
      sampleRate,
      requests,
      failures: failures.slice(-maxFailures),
      failuresCut: failures.length > maxFailures,
    };
  }
}

/** @returns {Simulation} */
export function createSim(config = {}, options = {}) {
  return new Simulation(config, options);
}

/** Locust's history shows a sliding rate; a single second would be noisier than what the labs report. */
function peakSlidingRps(buckets) {
  let sum = 0;
  let peak = 0;
  buckets.forEach((b, i) => {
    sum += b.rps - (i >= WINDOW_SECONDS ? buckets[i - WINDOW_SECONDS].rps : 0);
    if (i >= WINDOW_SECONDS - 1) peak = Math.max(peak, sum / WINDOW_SECONDS);
  });
  return peak;
}

const mean = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

/**
 * Run a config headless.
 * @param {object} config  partial config
 * @param {number} seconds simulated seconds
 * @param {object} [options]
 * @param {number} [options.seed]
 * @param {object} [options.topology]
 * @param {{ t: number, patch?: object, action?: object }[]} [options.timeline]  knob changes / actions at second t
 * @returns summary: locust-style totals plus cpuPct, cpuSteadyPct (5 s .. end - 2 s), attackerCpuPct,
 *   cpuPerRequestMs, peakOkRps (10 s sliding), peakMemoryMiB, buckets, sim
 */
export function runScenario(config, seconds, { seed = 1, topology, timeline = [] } = {}) {
  const sim = createSim(config, { seed, topology });
  for (const item of [...timeline].sort((a, b) => a.t - b.t)) {
    if (item.t * 1000 > sim.now) sim.step(item.t * 1000 - sim.now);
    if (item.patch) sim.apply(item.patch);
    if (item.action) sim.trigger(item.action);
  }
  sim.step(seconds * 1000 - sim.now);
  return summarizeRun(sim);
}

/** What runScenario returns, for a simulation that something else has been stepping (the browser UI). */
export function summarizeRun(sim) {
  const seconds = sim.now / 1000;
  const buckets = sim.metrics();
  const steady = buckets.filter((b) => b.t > 5 && b.t <= seconds - 2);
  const summary = sim.summary();
  const cpuPct = mean(buckets.map((b) => b.cpuPct));
  return {
    ...summary,
    cpuPct,
    cpuSteadyPct: mean(steady.map((b) => b.cpuPct)),
    attackerCpuPct: mean(buckets.map((b) => b.attackerCpuPct)),
    cpuPerRequestMs: summary.rps > 0 ? (cpuPct * 10) / summary.rps : null,
    peakOkRps: peakSlidingRps(buckets),
    peakMemoryMiB: Math.max(0, ...buckets.map((b) => b.memoryMiB)),
    buckets,
    sim,
  };
}
