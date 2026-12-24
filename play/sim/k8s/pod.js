/** One Pod: a container plus what the kubelet does to it (start, probe, restart with back-off, terminate). */
import { Container } from '../container.js';
import { compileProgram } from '../program.js';
import { K8S_MODEL } from './calibration.js';

const PROBE_PROGRAM = Object.freeze({
  readiness: [{ type: 'db', holdMs: 0, rows: 0 }], // /readyz: SELECT 1 through the async pool (app/main.py)
  liveness: [], // /healthz
});
const DRAIN_POLL_MS = 20;
const K8S_ENV = Object.freeze({
  cpuScale: K8S_MODEL.cpuScale,
  coldStartCpuMs: K8S_MODEL.coldStartCpuMs,
  coldStartTauMs: K8S_MODEL.coldStartTauMs,
  gcPauseMs: K8S_MODEL.gcPauseMs,
  inflightCpuFactor: K8S_MODEL.inflightCpuFactor,
  loadMemoryScale: K8S_MODEL.loadMemoryScale,
  asyncio: true,
});

export class Pod {
  /**
   * @param {object} o
   * @param {{ id: number, config: object }} o.template  Pod template (revision) this Pod was created from
   * @param {object} o.host  the topology: { sched, rng, backendFor(config), onRespond, connectionLost, podChanged(pod), podGone(pod), event }
   */
  constructor({ name, template, host }) {
    this.name = name;
    this.template = template;
    this.host = host;
    this.sched = host.sched;
    /** @type {'Pending'|'ContainerCreating'|'Running'} */
    this.phase = 'Pending';
    this.createdAt = this.sched.now;
    this.readyAt = null;
    this.ready = false;
    this.everReady = false;
    this.terminating = false;
    this.terminatingAt = null;
    /** The Pod's IP is gone: nobody answers any more, not even with a reset. */
    this.gone = false;
    this.restarts = 0;
    this.lastReason = null;
    this.backoffUntil = null;
    this.next = 0;
    this.cpuCores = null; // last value from metrics-server
    this.scrape = null;
    this.probes = { readiness: { failures: 0, lastOk: null }, liveness: { failures: 0, lastOk: null } };
    this._run = 0; // changes with every container start, so timers of an earlier container do nothing
    this._stopping = false;
    this._retiredCpuMs = 0;
    this._crashes = 0;
    this._startedAt = null;
    this.container = new Container({
      sched: host.sched,
      id: name,
      config: template.config,
      backend: host.backendFor(template.config),
      onRespond: host.onRespond,
      onExit: (_container, reason, dropped, mode) => this._exited(reason, dropped, mode),
      env: K8S_ENV,
    });
  }

  get config() {
    return this.template.config;
  }

  /** What `kubectl get pods` shows in the STATUS column. */
  get status() {
    if (this.terminating) return 'Terminating';
    if (this.phase === 'Running' && this.backoffUntil !== null) return 'CrashLoopBackOff';
    return this.phase;
  }

  get connections() {
    return this.container.processes.reduce((sum, p) => sum + p.connections, 0);
  }

  cpuMs() {
    return this.container.processes.reduce((sum, p) => sum + p.core.busyMs, this._retiredCpuMs);
  }

  // ---- start ---------------------------------------------------------------------------------------------------

  /** Scheduled onto the node. */
  schedule() {
    this.phase = 'ContainerCreating';
    this.sched.at(this.sched.now + K8S_MODEL.containerCreateMs, () => {
      if (!this.terminating) this._startContainer();
    });
  }

  /** The Pod has been up for a while already when the simulation starts. */
  startWarm() {
    this.phase = 'Running';
    const run = ++this._run;
    if (this._boot(run)) this._setReady(true);
    for (const kind of ['readiness', 'liveness']) {
      const first = this.host.rng() * this.config[kind].periodSec * 1000;
      this.sched.at(this.sched.now + first, () => this._probeTick(kind, run));
    }
  }

  _startContainer() {
    const run = ++this._run;
    this.phase = 'Running';
    this.backoffUntil = null;
    this.probes.readiness.failures = this.probes.liveness.failures = 0;
    this.sched.at(this.sched.now + K8S_MODEL.appStartMs, () => this._boot(run));
    const spread = K8S_MODEL.firstProbeMaxMs - K8S_MODEL.firstProbeMinMs;
    for (const kind of ['readiness', 'liveness']) {
      const first = K8S_MODEL.firstProbeMinMs + this.host.rng() * spread;
      this.sched.at(this.sched.now + first, () => this._probeTick(kind, run));
    }
    if (!this.config.readiness.enabled) this._setReady(true);
    this.host.podChanged(this);
  }

  /** Python has started: open the pools and listen. */
  _boot(run) {
    if (run !== this._run || this._stopping) return false;
    this._retiredCpuMs = this.cpuMs();
    this.container.processes = [];
    this._startedAt = this.sched.now;
    return this.container.start();
  }

  // ---- traffic -------------------------------------------------------------------------------------------------

  /** A new connection reached the Pod's IP. */
  accept() {
    if (this.gone) return { error: 'timeout', delayMs: Infinity };
    const listening = this.container.processes.filter((p) => p.alive && p.accepting);
    if (listening.length === 0) return { error: 'connection_refused', delayMs: K8S_MODEL.refusedMs };
    return { process: listening[this.next++ % listening.length] };
  }

  // ---- probes --------------------------------------------------------------------------------------------------

  _probeTick(kind, run) {
    if (run !== this._run) return;
    const { periodSec, timeoutSec, enabled } = this.config[kind];
    this.sched.at(this.sched.now + periodSec * 1000, () => this._probeTick(kind, run));
    if (!enabled || (kind === 'liveness' && this._stopping)) return;
    let settled = false;
    const finish = (ok) => {
      if (settled || run !== this._run) return;
      settled = true;
      this._probed(kind, ok);
    };
    const { process } = this.accept();
    if (!process) {
      finish(false);
      return;
    }
    const req = {
      id: this.host.nextProbeId(),
      kind: 'async',
      ops: compileProgram({ kind: 'async', program: PROBE_PROGRAM[kind] }, this.config.server.layer),
      newConnection: true,
      settled: false,
      onDone: (status) => finish(status === 'ok'),
    };
    process.receive(req);
    this.sched.at(this.sched.now + timeoutSec * 1000, () => {
      req.settled = true;
      finish(false);
    });
  }

  _probed(kind, ok) {
    const state = this.probes[kind];
    state.lastOk = ok;
    state.failures = ok ? 0 : state.failures + 1;
    if (ok) {
      if (kind === 'readiness') this._setReady(true);
      return;
    }
    if (state.failures < this.config[kind].failureThreshold) return;
    if (kind === 'readiness') this._setReady(false);
    else if (!this._stopping) {
      this.host.event('liveness_failed', { pod: this.name });
      this._stop('liveness');
    }
  }

  _setReady(ready) {
    if (this.ready === ready) return;
    this.ready = ready;
    if (ready) {
      this.everReady = true;
      this.readyAt = this.sched.now;
    }
    this.host.event(ready ? 'pod_ready' : 'pod_not_ready', { pod: this.name });
    this.host.podChanged(this);
  }

  // ---- stop ----------------------------------------------------------------------------------------------------

  /** Delete the Pod. Gracefully: preStop, SIGTERM, SIGKILL when the grace period is over. */
  terminate({ force = false } = {}) {
    if (this.terminating && !force) return;
    if (!this.terminating) {
      this.terminating = true;
      this.terminatingAt = this.sched.now;
      this.host.event('pod_terminating', { pod: this.name, force });
    }
    if (this.container.state !== 'running') this._teardown();
    else if (force) this.container.exit('killed');
    else if (!this._stopping) this._stop('deleted');
    this.host.podChanged(this);
  }

  /** The process dies by itself; the Pod stays and the kubelet restarts the container. */
  crash() {
    this.container.exit('crashed');
  }

  _stop(reason) {
    if (this.container.state !== 'running') return;
    this._stopping = true;
    this._stopReason = reason;
    const run = this._run;
    const { preStopSec, graceSec } = this.config.k8s;
    this.sched.at(this.sched.now + preStopSec * 1000, () => this._sigterm(run));
    this.sched.at(this.sched.now + graceSec * 1000, () => {
      if (run === this._run && this._stopping) this.container.exit('grace_period_exceeded');
    });
  }

  /**
   * uvicorn stops listening, closes idle keep-alive connections and finishes the requests it has already accepted.
   * A stuck event loop does not get to closing anything: its clients stay connected and lose their next request
   * when the process exits (labs/b3_probes: most resets fall into the second of the restart).
   */
  _sigterm(run) {
    if (run !== this._run || this.container.state !== 'running') return;
    const accepted = [];
    for (const process of this.container.processes) {
      const stuck = process.currentLagMs() > K8S_MODEL.shutdownTickMs;
      accepted.push([process, new Set([...process.inflight].filter((req) => !stuck || req.pc > 0))]); // pc 0: not read yet
      process.accepting = false;
      if (stuck) continue;
      process.connectionEpoch++;
      process.connections = 0;
    }
    this._drain(run, accepted);
  }

  _drain(run, accepted) {
    if (run !== this._run || this.container.state !== 'running') return;
    for (const [process, requests] of accepted) {
      // Nobody waits for a request whose client gave up (settled), such as a timed-out probe.
      for (const req of requests) if (req.settled || !process.inflight.has(req)) requests.delete(req);
    }
    if (accepted.some(([, requests]) => requests.size > 0)) {
      this.sched.at(this.sched.now + DRAIN_POLL_MS, () => this._drain(run, accepted));
      return;
    }
    this.sched.at(this.sched.now + K8S_MODEL.shutdownTickMs, () => {
      if (run === this._run) this.container.exit(this._stopReason);
    });
  }

  _exited(reason, dropped, mode) {
    const { now } = this.sched;
    this._run++;
    this._stopping = false;
    this.lastReason = reason;
    this.host.connectionLost(dropped, mode);
    this.host.event(reason === 'liveness' || reason === 'deleted' ? 'container_stopped' : reason, { pod: this.name, reason });
    if (this.terminating) {
      this._teardown();
      return;
    }
    let delayMs = 0;
    if (reason !== 'liveness' && reason !== 'redeploy') {
      // The kubelet delays repeated restarts of a container that ended by itself: 0, 10, 20, 40 ... 300 s.
      if (now - this._startedAt > K8S_MODEL.backoffResetMs) this._crashes = 0;
      if (this._crashes > 0) {
        delayMs = Math.min(K8S_MODEL.backoffMaxMs, K8S_MODEL.backoffBaseMs * 2 ** (this._crashes - 1));
        delayMs += this.host.rng() * K8S_MODEL.backoffSlackMs;
        this.backoffUntil = now + delayMs;
      }
      this._crashes++;
    }
    const run = this._run;
    this.sched.at(now + delayMs, () => {
      if (run !== this._run || this.terminating) return;
      this.restarts++;
      this.host.event('restart', { pod: this.name, reason });
      this._startContainer();
    });
    // Probes keep failing while nothing listens; the Pod leaves the Service without waiting for three of them.
    this._setReady(false);
    this.host.podChanged(this);
  }

  _teardown() {
    this._run++;
    this.backoffUntil = null;
    this.sched.at(this.sched.now + K8S_MODEL.networkTeardownMs, () => {
      if (this.gone) return;
      this.gone = true;
      this.host.podGone(this);
    });
  }

  reconfigure() {
    this.container.reconfigure(this.config);
    if (!this.config.readiness.enabled && this.phase === 'Running' && this.backoffUntil === null) this._setReady(true);
  }

  snapshot() {
    const { now } = this.sched;
    const { memory, k8s } = this.config;
    return {
      name: this.name,
      containerId: this.container.id,
      revision: this.template.id,
      /** Where its pools connect to. Changes with the revision, not with the knob. */
      viaPgbouncer: this.config.pgbouncer.enabled,
      phase: this.phase,
      status: this.status,
      ready: this.ready,
      terminating: this.terminating,
      /** 0..1 through the grace period while terminating, else null. */
      terminationProgress: this.terminating ? Math.min(1, (now - this.terminatingAt) / (k8s.graceSec * 1000)) : null,
      ageMs: now - this.createdAt,
      readyAt: this.readyAt,
      restarts: this.restarts,
      lastReason: this.lastReason,
      backoffLeftMs: this.backoffUntil === null ? 0 : Math.max(0, this.backoffUntil - now),
      connections: this.connections,
      hpaCpuPct: this.cpuCores === null ? null : (100 * this.cpuCores) / k8s.cpuRequest,
      memoryLimitMiB: memory.limitMiB,
      probes: {
        readiness: { ...this.probes.readiness, threshold: this.config.readiness.failureThreshold, enabled: this.config.readiness.enabled },
        liveness: { ...this.probes.liveness, threshold: this.config.liveness.failureThreshold, enabled: this.config.liveness.enabled },
      },
    };
  }
}
