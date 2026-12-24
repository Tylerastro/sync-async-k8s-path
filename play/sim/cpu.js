/** CPU model: one interpreter core per process (GIL), and a CFS-style quota that several processes can share. */
import { Fifo } from './scheduler.js';

/** Kubernetes / cgroup CPU limit: `limit` cores means limit x 100 ms of CPU time per 100 ms period. */
export class CpuQuota {
  constructor(limit, periodMs = 100) {
    this.limit = limit;
    this.periodMs = periodMs;
    this.index = 0;
    this.used = 0;
    this.throttled = false;
    this.throttledPeriods = 0;
  }

  _roll(index) {
    if (index > this.index) {
      this.index = index;
      this.used = 0;
      this.throttled = false;
    }
  }

  /** Charge `ms` of CPU starting at `now`; returns the finish time, including throttled pauses. */
  run(now, ms) {
    let t = now;
    let left = ms;
    this._roll(Math.floor(t / this.periodMs));
    for (;;) {
      const available = this.limit * this.periodMs - this.used;
      if (left <= available + 1e-9) {
        this.used += left;
        return t + left;
      }
      if (available > 0) {
        this.used += available;
        t += available;
        left -= available;
      }
      // The quota comes back when the next period starts, which may be right now or already in the past.
      const next = Math.max(this.index + 1, Math.floor(t / this.periodMs + 1e-9));
      const refill = next * this.periodMs;
      if (refill > t + 1e-6 && !this.throttled) {
        this.throttled = true;
        this.throttledPeriods++;
      }
      t = Math.max(t, refill);
      this._roll(next);
    }
  }
}

/**
 * One core running one burst at a time, FIFO, in slices of at most `sliceMs` (the 5 ms GIL switch interval),
 * so a long burst from one thread shares the core with the others.
 */
export class Core {
  /** coldMs: extra CPU for the first burst after a long idle gap, approached with time constant coldTauMs. */
  constructor(sched, { quota = null, sliceMs = 5, coldMs = 0, coldTauMs = 1 } = {}) {
    this.sched = sched;
    this.quota = quota;
    this.sliceMs = sliceMs;
    this.coldMs = coldMs;
    this.coldTauMs = coldTauMs;
    this.idleSince = 0;
    this.queue = new Fifo();
    this.running = null;
    this.busyMs = 0;
    this.dead = false;
    this._onSlice = this._onSlice.bind(this);
  }

  /** Run `ms` of CPU, then call fn(arg). `onStart(arg)` is optional and fires when the burst first gets the core. */
  submit(ms, fn, arg, onStart) {
    const burst = { left: ms, fn, arg, onStart };
    if (this.running) {
      this.queue.push(burst);
      return;
    }
    if (this.coldMs > 0) burst.left += this.coldMs * (1 - Math.exp((this.idleSince - this.sched.now) / this.coldTauMs));
    this._start(burst);
  }

  _start(burst) {
    this.running = burst;
    if (burst.onStart) {
      burst.onStart(burst.arg);
      burst.onStart = undefined;
    }
    const slice = burst.left > this.sliceMs ? this.sliceMs : burst.left;
    const now = this.sched.now;
    const end = this.quota ? this.quota.run(now, slice) : now + slice;
    this.sched.at(end, this._onSlice, burst, slice);
  }

  _onSlice(burst, slice) {
    if (this.dead) return;
    this.busyMs += slice;
    burst.left -= slice;
    const finished = burst.left <= 1e-9;
    if (!finished) this.queue.push(burst);
    this.running = null;
    this.idleSince = this.sched.now;
    if (finished) burst.fn(burst.arg);
    if (!this.running && this.queue.length > 0) this._start(this.queue.shift());
  }
}
