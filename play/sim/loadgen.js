/** Locust: closed-loop users with think time, a user curve, a client timeout and a CPU cost of its own. */
import { Core } from './cpu.js';
import { TimeoutQueue } from './scheduler.js';
import { MODEL } from './calibration.js';
import { compileProgram } from './program.js';
import { STAGE } from './process.js';

/** Locust starts users in one-second batches. */
export const DISPATCH_MS = 1000;

/** How many of the latest failures snapshot() can still show. */
const FAILURES_KEPT = 4096; // when a container dies, everything it had fails in the same instant

/** Users wanted at time `ms` by a piecewise-linear curve [{ t: seconds, users }]. Holds the ends. */
export function usersAt(curve, ms) {
  const t = ms / 1000;
  if (curve.length === 0) return 0;
  if (t <= curve[0].t) return curve[0].users;
  for (let i = 1; i < curve.length; i++) {
    const b = curve[i];
    if (t < b.t) {
      const a = curve[i - 1];
      return a.users + ((b.users - a.users) * (t - a.t)) / (b.t - a.t);
    }
  }
  return curve[curve.length - 1].users;
}

/**
 * Router interface the load generator talks to: route(connection) is called when a NEW connection is needed and
 * returns one of
 *   { process }         connected; keep-alive then pins the connection to that process
 *   { error, delayMs }  failed after delayMs. Infinity: nobody ever answers, the client runs into its own timeout
 *   { retryMs }         no answer yet: ask again after retryMs, with attempt + 1
 * @typedef {{ route(connection: object, attempt: number): object }} Frontend
 */
export class LoadGenerator {
  /**
   * @param {object} o
   * @param {Frontend} o.frontend
   * @param {import('./metrics.js').Metrics} o.metrics
   */
  constructor({ sched, rng, config, endpoints, frontend, metrics }) {
    this.sched = sched;
    this.rng = rng;
    this.frontend = frontend;
    this.metrics = metrics;
    this.users = [];
    this.nextUserId = 0;
    this.nextRequestId = 1;
    this.cores = [];
    this.pending = new Set(); // requests the client is still waiting for
    this.failures = []; // the latest ones, oldest first; only read by snapshot()
    this.probeUser = null;
    this.started = 0;
    this._cycle = this._cycle.bind(this);
    this._send = this._send.bind(this);
    this._connect = this._connect.bind(this);
    this._arrive = this._arrive.bind(this);
    this._routeFailed = this._routeFailed.bind(this);
    this._reachedClient = this._reachedClient.bind(this);
    this._received = this._received.bind(this);
    this._probeSend = this._probeSend.bind(this);
    this.reconfigure(config, endpoints);
  }

  reconfigure(config, endpoints) {
    this.config = config;
    this.setEndpoints(endpoints, config.server.layer);
    const { load, probe } = config;
    while (this.cores.length < load.processes) this.cores.push(new Core(this.sched));
    this.costMs = MODEL.clientCpuMs[load.client];
    this._timeouts = this._timerFor(this._timeouts, load.timeoutMs);
    this._probeTimeouts = this._timerFor(this._probeTimeouts, probe.timeoutMs);
    if (probe.enabled && !this.probeUser) {
      this.probeUser = { isProbe: true, dead: false, connection: null };
      this.sched.at(this.sched.now, this._probeSend, this.probeUser);
    } else if (!probe.enabled && this.probeUser) {
      this._stopUser(this.probeUser);
      this.probeUser = null;
    }
  }

  _timerFor(current, delayMs) {
    if (current && current.delayMs === delayMs) return current;
    return new TimeoutQueue(
      this.sched,
      delayMs,
      (req) => req.settled,
      (req) => {
        this._drop(req.user);
        this._settle(req, 'timeout');
      },
    );
  }

  setEndpoints(endpoints, layer) {
    let total = 0;
    this.endpoints = endpoints.map((e) => {
      total += e.weight;
      return { ...e, cumulative: total, ops: compileProgram(e, layer) };
    });
    this.totalWeight = total;
    this.healthz ??= { name: '/healthz', kind: 'async', ops: compileProgram({ kind: 'async', program: [] }, layer) };
  }

  /**
   * Follow the user target. Like Locust's dispatcher this happens once per second, and a whole second's worth of
   * users starts at the same instant.
   */
  dispatchUsers() {
    const { load } = this.config;
    let target;
    if (load.mode === 'curve') {
      target = usersAt(load.curve, this.sched.now + DISPATCH_MS);
    } else {
      const { users } = load;
      const count = this.users.length;
      target = count < users ? Math.min(users, count + load.spawnRate) : Math.max(users, count - load.spawnRate);
    }
    const count = Math.floor(target + 1e-6);
    while (this.users.length > count) this._stopUser(this.users.pop());
    while (this.users.length < count) {
      const user = { id: this.nextUserId++, isProbe: false, dead: false, connection: null };
      this.users.push(user);
      this._cycle(user);
    }
  }

  /**
   * What the users are doing: `waiting` for a response + `thinking` (think time or the attacker's own CPU) = `users`.
   * `abandoned` are requests of users that have been stopped. The server still works on them, but nobody waits for the
   * answer and no user is counted for them.
   */
  census() {
    let waiting = 0;
    let abandoned = 0;
    for (const { isProbe, injected, user } of this.pending) {
      if (isProbe || injected) continue;
      if (user.dead) abandoned++;
      else waiting++;
    }
    const users = this.users.length;
    return { users, waiting, thinking: users - waiting, abandoned };
  }

  cpuMs() {
    let sum = 0;
    for (const core of this.cores) sum += core.busyMs;
    return sum;
  }

  /** Send extra one-off requests on their own connections. They do not count towards RPS. */
  inject(endpoint, count = 1) {
    const compiled = { ...endpoint, ops: compileProgram(endpoint, this.config.server.layer) };
    const ids = [];
    for (let i = 0; i < count; i++) {
      const user = { isProbe: false, dead: false, connection: null };
      ids.push(this._dispatch(user, compiled, true).id);
    }
    return ids;
  }

  /** Clients whose server side died: 'reset' fails at once, 'blackhole' waits for the client timeout. */
  connectionLost(dropped, mode) {
    if (mode === 'blackhole') return;
    for (const req of dropped) {
      if (req.settled || req.onDone) continue; // onDone: a probe owned by the topology, not one of our clients
      this._drop(req.user);
      this._settle(req, 'connection_reset');
    }
  }

  // ---- one user ----------------------------------------------------------------------------------------------

  _coreFor(user) {
    return this.cores[user.id % this.config.load.processes];
  }

  _cycle(user) {
    if (user.dead) return;
    this._coreFor(user).submit(this.costMs * MODEL.clientSendShare, this._send, user);
  }

  _send(user) {
    if (user.dead) return;
    let endpoint = this.endpoints[0];
    if (this.endpoints.length > 1) {
      const pick = this.rng() * this.totalWeight;
      endpoint = this.endpoints.find((e) => pick < e.cumulative);
    }
    this._dispatch(user, endpoint, false);
  }

  _probeSend(user) {
    if (!user.dead) this._dispatch(user, this.healthz, false);
  }

  _dispatch(user, endpoint, injected) {
    const now = this.sched.now;
    const req = {
      id: this.nextRequestId++,
      user,
      endpoint: endpoint.name,
      kind: endpoint.kind,
      ops: endpoint.ops,
      isProbe: user.isProbe,
      injected,
      startedAt: now,
      settled: false,
      newConnection: false,
      status: 'ok',
      process: null,
      stage: STAGE.NET_IN,
      stageAt: now,
      stageMs: MODEL.networkMs,
    };
    this.pending.add(req);
    this.started++;
    (user.isProbe ? this._probeTimeouts : this._timeouts).push(req); // connecting counts towards the timeout
    const { connection } = user;
    if (connection && connection.epoch === connection.process.connectionEpoch) this._transmit(req, connection);
    else this._connect(req, 0);
    return req;
  }

  /** Open a connection for the request. The frontend decides what happens, see Frontend. */
  _connect(req, attempt) {
    if (req.settled) return;
    const { now } = this.sched;
    const { user } = req;
    const connection = { process: null, epoch: 0 };
    user.connection = null;
    const route = this.frontend.route(connection, attempt);
    if (route.retryMs !== undefined) {
      this.sched.at(now + route.retryMs, this._connect, req, attempt + 1);
      return;
    }
    if (route.error) {
      if (Number.isFinite(route.delayMs)) this.sched.at(now + route.delayMs, this._routeFailed, req, route.error);
      return;
    }
    connection.process = route.process;
    connection.epoch = route.process.connectionEpoch;
    route.process.connections++;
    user.connection = connection;
    req.newConnection = true;
    this._transmit(req, connection);
  }

  _transmit(req, connection) {
    req.process = connection.process;
    this.sched.at(this.sched.now + MODEL.networkMs, this._arrive, req, connection);
  }

  _arrive(req, connection) {
    if (!connection.process.alive) {
      this.connectionLost([req], connection.process.container.exitMode);
      return;
    }
    connection.process.receive(req);
  }

  _routeFailed(req, error) {
    this._settle(req, error);
  }

  /** Server side finished (Process.onRespond). */
  respond(req) {
    this.sched.at(this.sched.now + MODEL.networkMs, this._reachedClient, req);
  }

  _reachedClient(req) {
    if (req.settled) return;
    if (req.isProbe || req.injected || req.user.dead) this._settle(req, req.status);
    else this._coreFor(req.user).submit(this.costMs * (1 - MODEL.clientSendShare), this._received, req);
  }

  _received(req) {
    this._settle(req, req.status);
  }

  /** The client has its answer (or gave up): record it and start the next cycle. */
  _settle(req, status) {
    if (req.settled) return;
    req.settled = true;
    if (status !== 'ok') this._noteFailure(req, status);
    req.stage = null;
    this.pending.delete(req);
    const { user } = req;
    const now = this.sched.now;
    if (req.injected) {
      this._drop(user);
      this.metrics.event(now, 'injected_done', { id: req.id, endpoint: req.endpoint, status, ms: now - req.startedAt });
      return;
    }
    if (user.dead) return;
    if (req.isProbe) {
      this.metrics.recordProbe(status, now - req.startedAt);
      this.sched.at(now + this.config.probe.intervalMs, this._probeSend, user);
      return;
    }
    this.metrics.record(req.endpoint, status, now - req.startedAt);
    const { waitMin, waitMax } = this.config.load;
    const wait = (waitMin + (waitMax - waitMin) * this.rng()) * 1000;
    if (wait > 0) this.sched.at(now + wait, this._cycle, user);
    else this._cycle(user);
  }

  _noteFailure({ id, isProbe, injected, stage, process }, status) {
    this.failures.push({ id, status, stage, processId: process?.id ?? null, probe: isProbe, injected, t: this.sched.now });
    if (this.failures.length > FAILURES_KEPT) this.failures.shift();
  }

  _drop(user) {
    const connection = user.connection;
    if (connection && connection.epoch === connection.process.connectionEpoch) connection.process.connections--;
    user.connection = null;
  }

  _stopUser(user) {
    user.dead = true;
    this._drop(user);
  }
}

