/**
 * What the load generator talks to. The compose topology is one container straight in front of PostgreSQL.
 * A Kubernetes layer supplies its own object with the same shape (see README.md, "Topology").
 */
import { Container } from './container.js';
import { Postgres } from './database.js';
import { MODEL } from './calibration.js';

/** @typedef {{ sched, rng, config: object, metrics, onRespond: Function, connectionLost: (dropped: object[], mode: string) => void }} World */

/** Settings a running process cannot take: change them and the container is recreated. */
const RESTART_KEYS = ['server.workers', 'pool.engines', 'pool.prewarm'];

export class ComposeTopology {
  /** @param {World} world */
  constructor(world) {
    this.world = world;
    this.config = world.config;
    this.database = new Postgres(world.sched, world.rng, world.config.db);
    this.container = new Container({
      sched: world.sched,
      id: 'app',
      config: world.config,
      backend: this.database,
      onRespond: world.onRespond,
      onExit: (container, reason, dropped, mode) => this._exited(reason, dropped, mode),
    });
    this.containers = [this.container];
    this._next = 0;
    this._start = this._start.bind(this);
  }

  start() {
    this._start();
  }

  _start() {
    if (this.container.state === 'running') return;
    const again = this.container.startedAt !== null;
    if (this.container.start() && again) {
      this.world.metrics.event(this.world.sched.now, 'restart', { container: this.container.id });
    }
  }

  _exited(reason, dropped, mode) {
    const { sched, metrics } = this.world;
    metrics.event(sched.now, reason, { container: this.container.id });
    this.world.connectionLost(dropped, mode);
    if (reason === 'redeploy') sched.at(sched.now, this._start);
    else if (this.config.memory.restart === 'always') sched.at(sched.now + this.config.memory.restartMs, this._start);
  }

  /** Frontend: which process a new connection lands on. */
  route() {
    const ready = this.container.processes.filter((p) => p.alive && p.accepting);
    if (ready.length > 0) return { process: ready[this._next++ % ready.length] };
    return this.config.memory.restart === 'never'
      ? { error: 'dns_error', delayMs: MODEL.deadTargetFailMs }
      : { error: 'connection_refused', delayMs: 1 };
  }

  reconfigure(config, changed) {
    this.config = config;
    const databaseRestarts = this.database.setMaxConnections(config.db.maxConnections);
    this.container.reconfigure(config);
    if (databaseRestarts || changed.some((key) => RESTART_KEYS.includes(key))) this.container.exit('redeploy');
  }

  /** Every 100 ms of simulated time. */
  tick() {
    this.container.checkMemory();
  }

  /** Topology-specific one-off actions. Returns false when the action is not known here. */
  trigger(action) {
    if (action.type === 'kill') {
      this.container.exit('killed');
      return true;
    }
    if (action.type === 'restart') {
      if (this.container.state === 'running') this.container.exit('redeploy');
      else this._start();
      return true;
    }
    return false;
  }

  /** Extra numeric gauges for the metric buckets. */
  gauges() {
    return {};
  }

  /** Extra fields for sim.snapshot().topology. */
  snapshot() {
    return {};
  }
}

/** @type {{ knobs: object[], create: (world: World) => ComposeTopology }} */
export const composeTopology = Object.freeze({ knobs: [], create: (world) => new ComposeTopology(world) });
