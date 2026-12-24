/** A container (compose service or Pod): shared CPU quota and memory limit around one or more worker processes. */
import { CpuQuota } from './cpu.js';
import { MODEL } from './calibration.js';
import { Process } from './process.js';

/**
 * What differs between platforms. cpuScale: CPU cost relative to MODEL. coldStartCpuMs, coldStartTauMs, gcPauseMs, inflightCpuFactor: see MODEL.
 * loadMemoryScale: memory per connection and in-flight request relative to MODEL.
 * asyncio: finer event loop. The loop runs in passes (PassQueue) and async pools behave like asyncio.Queue instead of
 * serving waiters strictly in order (ConnectionPool). Off for compose: MODEL was fitted to phase A without it.
 */
export const COMPOSE_ENV = Object.freeze({
  cpuScale: 1,
  coldStartCpuMs: MODEL.coldStartCpuMs,
  coldStartTauMs: MODEL.coldStartTauMs,
  gcPauseMs: MODEL.gcPauseMs,
  inflightCpuFactor: MODEL.inflightCpuFactor,
  loadMemoryScale: 1,
  asyncio: false,
});

export class Container {
  /**
   * @param {object} o
   * @param {typeof COMPOSE_ENV} [o.env]
   * @param {(container: Container, reason: string, dropped: object[], mode: 'reset'|'blackhole') => void} o.onExit
   *   called after every exit ('oom', 'startup_failed', 'killed', ...). The topology decides about restarting.
   */
  constructor({ sched, id, config, backend, onRespond, onExit, env = COMPOSE_ENV }) {
    this.sched = sched;
    this.id = id;
    this.config = config;
    this.backend = backend;
    this.onRespond = onRespond;
    this.onExit = onExit;
    this.quota = new CpuQuota(config.server.cpuLimit);
    /** @type {'waiting'|'running'|'exited'} */
    this.state = 'waiting';
    this.exitReason = null;
    /** How clients experience the last exit, also for requests still on the wire. */
    this.exitMode = 'reset';
    this.restarts = 0;
    this.startedAt = null;
    this.pagingFactor = 1;
    this.env = env;
    /** @type {Process[]} */
    this.processes = [];
  }

  /** Create the worker processes. Returns false when startup failed (for example the database refused the pool). */
  start() {
    if (this.startedAt !== null) this.restarts++;
    this.startedAt = this.sched.now;
    this.state = 'running';
    this.exitReason = null;
    this.pagingFactor = 1;
    this.processes = Array.from(
      { length: this.config.server.workers },
      (_, i) =>
        new Process({
          sched: this.sched,
          id: `${this.id}/w${i}`,
          config: this.config,
          backend: this.backend,
          container: this,
          onRespond: this.onRespond,
        }),
    );
    if (this.processes.every((p) => p.boot())) return true;
    this.exit('startup_failed');
    return false;
  }

  /**
   * Stop every process.
   * mode 'reset': clients see their connection drop at once. 'blackhole': they hear nothing until they time out.
   */
  exit(reason, mode = 'reset') {
    if (this.state !== 'running') return;
    this.exitMode = mode;
    const dropped = this.processes.flatMap((p) => p.kill());
    this.state = 'exited';
    this.exitReason = reason;
    this.onExit(this, reason, dropped, mode);
  }

  reconfigure(config) {
    this.config = config;
    this.quota.limit = config.server.cpuLimit;
    for (const p of this.processes) if (p.alive) p.reconfigure(config);
  }

  memoryDemandMiB() {
    let sum = 0;
    for (const p of this.processes) if (p.alive) sum += p.memoryDemandMiB();
    return sum;
  }

  /** What docker stats would show: never above the limit. */
  memoryMiB() {
    return Math.min(this.memoryDemandMiB(), this.config.memory.limitMiB);
  }

  /** Called on every tick: page when over the limit, die when limit + swap is exhausted. */
  checkMemory() {
    if (this.state !== 'running') return;
    const { limitMiB, swapMiB } = this.config.memory;
    const demand = this.memoryDemandMiB();
    if (demand > limitMiB + swapMiB) {
      this.exit('oom');
      return;
    }
    const over = Math.max(0, demand / limitMiB - 1);
    this.pagingFactor = 1 + MODEL.pagingCpuFactor * over;
  }
}
