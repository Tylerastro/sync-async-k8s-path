/**
 * Drives one simulation run: time slicing, scripted timeline, end of run. DOM-free and clock-free (the caller passes a
 * clock), so the Worker and the node tests use the same code.
 *
 * Timeline items are { t: seconds, patch? | action?, learner?, prompt? }. An item with `learner: true` stops the run
 * at t (status 'waiting') until perform() is called; the learner is asked to do it. advance({ auto: true }) skips the stop.
 */
import { createSim, summarizeRun } from '../sim/index.js';
import { topologyFor } from './topologies.js';

const SLICE_EVENTS = 20000;
/** Failures per frame: all requests on screen may fail in one, and at 20x some try again within it. */
const MAX_FAILURES = 1500;

export class Runner {
  constructor({ config, topology = 'compose', seed = 1, seconds = null, timeline = [] }) {
    this.sim = createSim(config, { seed, topology: topologyFor(topology) });
    this.endMs = seconds === null ? Infinity : seconds * 1000;
    this.timeline = [...timeline].sort((a, b) => a.t - b.t);
    this.performed = 0;
    this.status = 'ready';
    this.seen = 0; // simulated ms up to which the last frame told about failures
  }

  /**
   * Advance up to `ms` of simulated time, but stop when `clock()` passes `deadline`.
   * @returns {number} simulated ms actually advanced
   */
  advance(ms, { auto = false, deadline = Infinity, clock = () => 0 } = {}) {
    if (this.status === 'done') return 0;
    if (this.status === 'waiting') {
      if (!auto) return 0;
      this.perform();
    }
    this.status = 'running';
    const from = this.sim.now;
    const until = Math.min(from + ms, this.endMs);
    for (;;) {
      const item = this.timeline[this.performed];
      const stop = Math.min(until, item ? item.t * 1000 : Infinity);
      let owed = Math.max(0, stop - this.sim.now);
      while (owed > 0) {
        owed = this.sim.step(owed, { maxEvents: SLICE_EVENTS });
        if (clock() >= deadline) break;
      }
      if (owed > 0) break;
      if (item && this.sim.now >= item.t * 1000) {
        if (item.learner && !auto) {
          this.status = 'waiting';
          break;
        }
        this.perform();
        continue;
      }
      break;
    }
    if (this.sim.now >= this.endMs) this.status = 'done';
    return this.sim.now - from;
  }

  /** Carry out the next timeline item now. */
  perform() {
    const item = this.timeline[this.performed++];
    if (item.patch) this.sim.apply(item.patch);
    if (item.action) this.sim.trigger(item.action);
    if (this.status === 'waiting') this.status = 'running';
  }

  /** The same object runScenario() returns, minus the live simulation, so it can cross the Worker boundary. */
  result() {
    const { sim, ...summary } = summarizeRun(this.sim);
    return summary;
  }

  frame({ since, maxRequests }) {
    const snapshot = this.sim.snapshot({ maxRequests, maxFailures: MAX_FAILURES, failuresSince: this.seen });
    this.seen = this.sim.now;
    return {
      t: this.sim.now,
      status: this.status,
      performed: this.performed,
      snapshot,
      buckets: this.sim.metrics({ since }),
      result: this.status === 'done' ? this.result() : null,
    };
  }
}
