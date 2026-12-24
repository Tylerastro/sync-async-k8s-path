/** Service + Deployment + kubelet + HPA + PgBouncer, plugged into the simulator as a topology. */
import { getPath } from '../schema.js';
import { Postgres } from '../database.js';
import { connectionBudget } from './budget.js';
import { K8S_MODEL } from './calibration.js';
import { Hpa } from './hpa.js';
import { K8S_KNOBS } from './knobs.js';
import { PgBouncer } from './pgbouncer.js';
import { Pod } from './pod.js';

/** Knobs that live in the Pod template. */
const TEMPLATE_SECTIONS = ['server.', 'pool.', 'memory.', 'readiness.', 'liveness.'];
const TEMPLATE_KEYS = ['k8s.preStopSec', 'k8s.graceSec', 'k8s.cpuRequest', 'pgbouncer.enabled'];
/** A running container cannot take these, so they start a rollout whatever k8s.applyMode says. */
const ROLLOUT_KEYS = ['server.workers', 'pool.engines', 'pool.prewarm', 'pgbouncer.enabled'];

const inTemplate = (key) => TEMPLATE_KEYS.includes(key) || TEMPLATE_SECTIONS.some((s) => key.startsWith(s));

function withKeys(config, source, keys) {
  const next = structuredClone(config);
  for (const key of keys) {
    const [section, field] = key.split('.');
    next[section][field] = structuredClone(getPath(source, key));
  }
  return next;
}

export class K8sTopology {
  /** @param {import('../topology.js').World} world */
  constructor(world) {
    this.world = world;
    this.sched = world.sched;
    this.rng = world.rng;
    this.config = world.config;
    this.onRespond = world.onRespond;
    this.connectionLost = world.connectionLost;
    this.database = new Postgres(world.sched, world.rng, { ...world.config.db, jitterMs: K8S_MODEL.dbJitterMs, tripAdjustMs: K8S_MODEL.dbTripAdjustMs });
    this.pgbouncer = new PgBouncer(world.sched, this.database, world.config.pgbouncer);
    /** @type {Pod[]} every Pod that still exists, oldest first */
    this.pods = [];
    /** What kube-proxy currently forwards to; lags behind readiness. */
    this.endpoints = [];
    this.template = this._newTemplate(world.config);
    this.previousTemplate = null;
    const { k8s, hpa } = world.config;
    this.desired = hpa.enabled ? Math.min(hpa.max, Math.max(hpa.min, k8s.replicas)) : k8s.replicas;
    this.rollout = { status: 'complete', startedAt: null, finishedAt: null, lastProgressAt: null };
    this._podNumber = 0;
    this._probeId = 0;
    this._rejects = K8S_MODEL.rejectBurst;
    this._rejectsAt = 0;
    this._reconcileQueued = false;
    this._reconcile = this._reconcile.bind(this);
    this.hpa = new Hpa({
      sched: world.sched,
      config: world.config,
      pods: () => this.pods.filter((p) => !p.terminating),
      current: () => this.desired,
      scale: (replicas, detail) => {
        this.event('hpa_scaled', { to: replicas, ...detail });
        this.desired = replicas;
        this._changed();
      },
    });
  }

  get containers() {
    return this.pods.map((p) => p.container);
  }

  /** Deploying is over when the load starts, as in the labs: Pods that fit are up and in the Service. */
  start() {
    for (let i = 0; i < this.desired; i++) this._createPod({ warm: true });
    this.endpoints = this._serving();
  }

  // ---- called by Pods ------------------------------------------------------------------------------------------

  backendFor(config) {
    return config.pgbouncer.enabled ? this.pgbouncer : this.database;
  }

  nextProbeId() {
    return `probe-${++this._probeId}`;
  }

  event(type, detail) {
    this.world.metrics.event(this.sched.now, type, detail);
  }

  podChanged(pod) {
    if (pod.ready && !pod.terminating) this.rollout.lastProgressAt = this.sched.now;
    this._syncEndpoints();
    this._changed();
  }

  podGone(pod) {
    this.pods.splice(this.pods.indexOf(pod), 1);
    this.event('pod_deleted', { pod: pod.name });
    this.rollout.lastProgressAt = this.sched.now;
    this._syncEndpoints();
    this._changed();
  }

  // ---- Service -------------------------------------------------------------------------------------------------

  /** Ready Pods; when every remaining endpoint is terminating, kube-proxy falls back to those still serving. */
  _serving() {
    const ready = this.pods.filter((p) => p.ready && !p.gone);
    const staying = ready.filter((p) => !p.terminating);
    return staying.length > 0 ? staying : ready;
  }

  /** EndpointSlice and kube-proxy rules follow a little later. */
  _syncEndpoints() {
    this.pgbouncer.purge();
    this.sched.at(this.sched.now + K8S_MODEL.endpointSyncMs, (serving) => {
      this.endpoints = serving;
    }, this._serving());
  }

  /** Every NEW connection picks a random endpoint; keep-alive then stays on that Pod. */
  route(_connection, attempt = 0) {
    if (this.endpoints.length > 0) return this.endpoints[Math.floor(this.rng() * this.endpoints.length)].accept();
    const { now } = this.sched;
    const { rejectsPerSecond, rejectBurst, synRetryMs, refusedMs } = K8S_MODEL;
    this._rejects = Math.min(rejectBurst, this._rejects + ((now - this._rejectsAt) / 1000) * rejectsPerSecond);
    this._rejectsAt = now;
    if (this._rejects < 1) return { retryMs: synRetryMs * 2 ** attempt };
    this._rejects--;
    return { error: 'connection_refused', delayMs: refusedMs };
  }

  // ---- Deployment ----------------------------------------------------------------------------------------------

  _newTemplate(config) {
    this._templateCount = (this._templateCount ?? 0) + 1;
    // Kubernetes does not give containers swap.
    return { id: this._templateCount, config: { ...config, memory: { ...config.memory, swapMiB: 0 } } };
  }

  _createPod({ warm = false } = {}) {
    const pod = new Pod({ name: `app-r${this.template.id}-${++this._podNumber}`, template: this.template, host: this });
    this.pods.push(pod);
    if (warm) pod.startWarm();
    else {
      this.event('pod_created', { pod: pod.name });
      this.rollout.lastProgressAt = this.sched.now;
    }
    return pod;
  }

  /** Reconcile once per instant, after everything else that happens at that instant. */
  _changed() {
    if (this._reconcileQueued) return;
    this._reconcileQueued = true;
    this.sched.at(this.sched.now, this._reconcile);
  }

  _surge() {
    const { strategy, maxSurge, maxUnavailable } = this.config.k8s;
    if (strategy === 'Recreate') return { maxSurge: 0, maxUnavailable: 0 };
    return { maxSurge, maxUnavailable: maxSurge === 0 && maxUnavailable === 0 ? 1 : maxUnavailable };
  }

  _reconcile() {
    this._reconcileQueued = false;
    const live = this.pods.filter((p) => !p.terminating);
    const fresh = live.filter((p) => p.template === this.template);
    const old = live.filter((p) => p.template !== this.template);
    if (old.length === 0) {
      this._scaleTo(fresh, this.desired);
    } else if (this.config.k8s.strategy === 'Recreate') {
      for (const pod of old) pod.terminate();
    } else {
      this._roll(live, fresh, old);
    }
    this._schedulePending();
    this._updateRollout();
  }

  _scaleTo(fresh, replicas) {
    // Recreate: new Pods only after the old ones are completely gone.
    if (this.config.k8s.strategy === 'Recreate' && this.pods.some((p) => p.template !== this.template)) return;
    for (let n = fresh.length; n < replicas; n++) this._createPod();
    this._remove(fresh, fresh.length - replicas);
  }

  /** Not-ready Pods go first, then the youngest. */
  _remove(pods, count) {
    if (count <= 0) return;
    const order = [...pods].sort((a, b) => Number(a.ready) - Number(b.ready) || b.createdAt - a.createdAt);
    for (const pod of order.slice(0, count)) pod.terminate();
  }

  _roll(live, fresh, old) {
    const { maxSurge, maxUnavailable } = this._surge();
    const create = Math.min(this.desired - fresh.length, this.desired + maxSurge - live.length);
    for (let i = 0; i < create; i++) this._createPod();
    this._remove(fresh, fresh.length - this.desired);
    const minAvailable = this.desired - maxUnavailable;
    const available = live.filter((p) => p.ready).length;
    // Old Pods that do not serve anyway can go as long as the total stays high enough.
    const unready = old.filter((p) => !p.ready);
    const freshUnready = fresh.filter((p) => !p.ready).length;
    this._remove(unready, Math.min(unready.length, live.length - minAvailable - freshUnready));
    this._remove(old.filter((p) => p.ready), Math.max(0, available - minAvailable));
  }

  _schedulePending() {
    let used = 0;
    for (const p of this.pods) if (p.phase !== 'Pending') used += p.config.k8s.cpuRequest;
    for (const p of this.pods) {
      if (p.phase !== 'Pending' || p.terminating) continue;
      if (used + p.config.k8s.cpuRequest > this.config.k8s.nodeCores + 1e-9) continue;
      used += p.config.k8s.cpuRequest;
      p.schedule();
    }
  }

  _startRollout(template) {
    const { now } = this.sched;
    this.previousTemplate = this.template;
    this.template = template;
    this.rollout = { status: 'progressing', startedAt: now, finishedAt: null, lastProgressAt: now };
    this.event('rollout_started', { revision: template.id, strategy: this.config.k8s.strategy });
    this._changed();
  }

  _updateRollout() {
    if (this.rollout.startedAt === null || this.rollout.status === 'complete') return;
    const old = this.pods.some((p) => p.template !== this.template && !p.terminating);
    const ready = this.pods.filter((p) => p.template === this.template && !p.terminating && p.ready).length;
    if (old || ready < this.desired) return;
    this.rollout.status = 'complete';
    this.rollout.finishedAt = this.sched.now;
    this.event('rollout_finished', { revision: this.template.id, ms: this.sched.now - this.rollout.startedAt });
  }

  // ---- topology interface --------------------------------------------------------------------------------------

  reconfigure(config, changed) {
    this.config = config;
    const databaseRestarts = this.database.setMaxConnections(config.db.maxConnections);
    this.pgbouncer.reconfigure(config.pgbouncer);
    if (changed.includes('hpa.enabled') || changed.includes('k8s.replicas') || (config.hpa.enabled && changed.some((k) => k.startsWith('hpa.')))) {
      const base = changed.includes('k8s.replicas') || !config.hpa.enabled ? config.k8s.replicas : this.desired;
      this.desired = config.hpa.enabled ? Math.min(config.hpa.max, Math.max(config.hpa.min, base)) : base;
    }
    this.hpa.reconfigure(config);

    const keys = changed.filter(inTemplate);
    const rollAll = config.k8s.applyMode === 'rollout';
    const rolled = keys.filter((key) => rollAll || ROLLOUT_KEYS.includes(key));
    const live = keys.filter((key) => !rolled.includes(key) && key !== 'memory.swapMiB');
    if (live.length > 0) {
      for (const template of new Set([this.template, this.previousTemplate, ...this.pods.map((p) => p.template)])) {
        if (template) template.config = withKeys(template.config, config, live);
      }
      for (const pod of this.pods) pod.reconfigure();
    }
    if (databaseRestarts) {
      for (const pod of [...this.pods]) pod.container.exit('redeploy');
      this.pgbouncer.purge();
      this.pgbouncer.close();
    }
    if (rolled.length > 0) this._startRollout(this._newTemplate(withKeys(this.template.config, config, keys)));
    this._changed();
  }

  tick() {
    for (const pod of [...this.pods]) pod.container.checkMemory();
    if (!this.config.pgbouncer.enabled && this.pgbouncer.clients === 0) this.pgbouncer.close();
    const { rollout } = this;
    if (rollout.status === 'progressing' && this.sched.now - rollout.lastProgressAt > this.config.k8s.progressDeadlineSec * 1000) {
      rollout.status = 'deadline_exceeded';
      this.event('rollout_deadline_exceeded', { revision: this.template.id });
    }
  }

  _pick(podId) {
    if (podId !== undefined) return this.pods.find((p) => p.name === podId) ?? null;
    return this.pods.find((p) => p.ready && !p.terminating) ?? this.pods.find((p) => !p.terminating) ?? null;
  }

  trigger(action) {
    switch (action.type) {
      case 'rollout':
        this._startRollout(this._newTemplate(this.template.config));
        return true;
      case 'rollback':
        if (!this.previousTemplate) throw new RangeError('還沒有換過版，沒有上一版可以回滾');
        this._startRollout(this.previousTemplate);
        return true;
      case 'kill':
      case 'deletePod':
      case 'crash':
      case 'restart': {
        const pod = this._pick(action.podId);
        if (!pod) throw new RangeError(action.podId === undefined ? '現在沒有 Pod' : `沒有這個 Pod：${action.podId}`);
        if (action.type === 'crash') pod.crash();
        else pod.terminate({ force: action.type === 'kill' });
        return true;
      }
      default:
        return false;
    }
  }

  gauges() {
    const live = this.pods.filter((p) => !p.terminating);
    return {
      podsDesired: this.desired,
      podsReady: live.filter((p) => p.ready).length,
      podsUpdated: live.filter((p) => p.template === this.template).length,
      podsTotal: this.pods.length,
      podsTerminating: this.pods.length - live.length,
      podsCrashLooping: live.filter((p) => p.status === 'CrashLoopBackOff').length,
      serviceEndpoints: this.endpoints.length,
      containerRestarts: this.pods.reduce((sum, p) => sum + p.restarts, 0),
      hpaDesired: this.hpa.desired ?? this.desired,
      hpaCpuPct: this.hpa.utilizationPct ?? 0,
      pgbouncerClients: this.pgbouncer.clients,
      pgbouncerServers: this.pgbouncer.servers,
      pgbouncerActive: this.pgbouncer.active,
      pgbouncerWaiting: this.pgbouncer.waiting,
    };
  }

  snapshot() {
    const { config, rollout, pgbouncer, sched } = this;
    const { maxSurge, maxUnavailable } = this._surge();
    const live = this.pods.filter((p) => !p.terminating);
    const updated = live.filter((p) => p.template === this.template);
    return {
      pods: this.pods.map((p) => p.snapshot()),
      service: { endpoints: this.endpoints.map((p) => p.name) },
      deployment: {
        replicas: this.desired,
        ready: live.filter((p) => p.ready).length,
        updated: updated.length,
        updatedReady: updated.filter((p) => p.ready).length,
        old: this.pods.filter((p) => p.template !== this.template).length,
        revision: this.template.id,
        canRollback: this.previousTemplate !== null,
        strategy: config.k8s.strategy,
        maxSurge,
        maxUnavailable,
        rollout: {
          ...rollout,
          elapsedMs: rollout.startedAt === null ? null : (rollout.finishedAt ?? sched.now) - rollout.startedAt,
          progress: this.desired === 0 ? 1 : Math.min(1, updated.filter((p) => p.ready).length / this.desired),
        },
      },
      hpa: this.hpa.snapshot(),
      pgbouncer: {
        enabled: config.pgbouncer.enabled,
        clients: pgbouncer.clients,
        maxClientConn: pgbouncer.maxClientConn,
        servers: pgbouncer.servers,
        active: pgbouncer.active,
        maxServers: pgbouncer.maxServers,
        waiting: pgbouncer.waiting,
        maxWaitMs: pgbouncer.maxWaitMs(),
        refused: pgbouncer.refused,
      },
      budget: connectionBudget(config),
      node: { cores: config.k8s.nodeCores, requested: this.pods.filter((p) => p.phase !== 'Pending').reduce((sum, p) => sum + p.config.k8s.cpuRequest, 0) },
    };
  }
}

/** Pass as `topology` to createSim() / runScenario(). */
export const k8sTopology = Object.freeze({ knobs: K8S_KNOBS, create: (world) => new K8sTopology(world) });
