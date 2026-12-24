/** PostgreSQL and the per-engine connection pool. */
import { Fifo, TimeoutQueue } from './scheduler.js';
import { MODEL } from './calibration.js';

/**
 * PostgreSQL. Also defines the "backend" interface a ConnectionPool talks to, so a pooler such as
 * PgBouncer can be placed in between by implementing the same five methods:
 *   connect() -> boolean, disconnect(), begin(tx, resume) -> boolean, exec(tx, ms, fn, arg), end(tx)
 */
export class Postgres {
  constructor(sched, rng, { maxConnections, jitterMs = MODEL.dbJitterMs, tripAdjustMs = 0 }) {
    this.sched = sched;
    this.rng = rng;
    this.maxConnections = maxConnections;
    this.jitterMs = jitterMs;
    this.tripAdjustMs = tripAdjustMs; // added to every round trip: how far this platform's database is away
    this.connections = 0;
    this.activeTransactions = 0;
    this.refused = 0;
    this.transactions = 0;
    this.cpuMs = 0;
  }

  /**
   * PostgreSQL only takes a new max_connections when it restarts, which closes every connection. That matters when more
   * are open than the new limit allows: returns true, and the topology has to restart its clients so that they connect
   * again. In every other case the new limit simply applies.
   */
  setMaxConnections(maxConnections) {
    this.maxConnections = maxConnections;
    return this.connections > maxConnections;
  }

  /** Open one server connection. False = FATAL: sorry, too many clients already. */
  connect() {
    if (this.connections >= this.maxConnections) {
      this.refused++;
      return false;
    }
    this.connections++;
    return true;
  }

  disconnect() {
    if (this.connections > 0) this.connections--;
  }

  /** Start a transaction. True = started now; a pooler may return false and call resume(tx) later. */
  begin(_tx, _resume) {
    this.activeTransactions++;
    return true;
  }

  /**
   * One round trip that keeps the connection busy for `ms`, then fn(arg).
   * No CPU queueing: the labs never got PostgreSQL near saturation (at most 33% of a core, labs/c1_replicas).
   */
  exec(_tx, ms, fn, arg) {
    const jitter = -this.jitterMs * Math.log(1 - this.rng());
    this.sched.at(this.sched.now + Math.max(0, ms + this.tripAdjustMs) + jitter, fn, arg);
  }

  end(_tx) {
    this.activeTransactions--;
    this.transactions++;
    this.cpuMs += MODEL.dbCpuPerTransactionMs;
  }
}

/**
 * SQLAlchemy QueuePool: pool_size + max_overflow, pool_timeout. One per engine per process.
 * Without onWake waiters are served strictly in order. With onWake the pool behaves like the asyncio.Queue behind an
 * async engine: a returned connection only wakes the first waiter, which has to come back through the event loop and
 * call acquire() again. A request that gets there first takes the connection, and the waiter goes to the end of the
 * queue (labs/c3_hpa, 1 Pod at 2,000 users: latencies cluster at 3.4, 6.8 and 10 s, one / two / three rounds).
 */
export class ConnectionPool {
  constructor(sched, { size, maxOverflow, timeoutMs, backend, onGrant, onTimeout, onWake = null }) {
    this.sched = sched;
    this.size = size;
    this.maxOverflow = maxOverflow;
    this.backend = backend;
    this.onGrant = onGrant;
    this.onTimeout = onTimeout;
    this.onWake = onWake;
    this._woken = new Map(); // request -> waiter on its way back to acquire()
    this.open = 0;
    this.inUse = 0;
    this.waiting = 0;
    this.timeouts = 0;
    this.closed = false;
    this._waiters = new Fifo();
    this.setTimeoutMs(timeoutMs);
  }

  setTimeoutMs(timeoutMs) {
    if (this.timeoutMs === timeoutMs) return;
    this.timeoutMs = timeoutMs;
    this._timer = new TimeoutQueue(
      this.sched,
      timeoutMs,
      (w) => w.done || this.closed,
      (w) => {
        if (this._woken.has(w.req)) {
          w.expired = true;
          return;
        }
        w.done = true;
        this.waiting--;
        this.timeouts++;
        this.onTimeout(w.req);
      },
    );
  }

  /** Open connections up to pool_size, as app/main.py does at startup. False if the database refused one. */
  prewarm() {
    while (this.open < this.size) {
      if (!this.backend.connect()) return false;
      this.open++;
    }
    return true;
  }

  /** @returns {'ok'|'wait'|'refused'|'timeout'} */
  acquire(req) {
    const woken = this._woken.get(req);
    if (woken) this._woken.delete(req);
    if (this.waiting === 0 || this.onWake) {
      if (this.inUse < this.open) {
        this.inUse++;
        if (woken) woken.done = true;
        return 'ok';
      }
      if (this.open < this.size + this.maxOverflow) {
        if (this.backend.connect()) {
          this.open++;
          this.inUse++;
          if (woken) woken.done = true;
          return 'ok';
        }
        if (!woken) return 'refused';
      }
    }
    if (woken) {
      if (woken.expired) {
        woken.done = true;
        this.timeouts++;
        return 'timeout';
      }
      this._waiters.push(woken);
      this.waiting++;
      return 'wait';
    }
    const waiter = { req, done: false };
    this._waiters.push(waiter);
    this.waiting++;
    this._timer.push(waiter);
    return 'wait';
  }

  release() {
    this.inUse--;
    this._settle();
  }

  resize(size, maxOverflow, prewarm) {
    this.size = size;
    this.maxOverflow = maxOverflow;
    if (prewarm) this.prewarm();
    this._settle();
  }

  _settle() {
    const capacity = this.size + this.maxOverflow;
    // A woken waiter has no connection yet, but there is no point in waking more than there are free ones.
    while (this.waiting > 0 && this.inUse + this._woken.size < capacity) {
      if (this.inUse + this._woken.size >= this.open) {
        if (!this.backend.connect()) break;
        this.open++;
      }
      let waiter = this._waiters.shift();
      while (waiter.done) waiter = this._waiters.shift();
      this.waiting--;
      if (this.onWake) {
        this._woken.set(waiter.req, waiter);
        this.onWake(waiter.req);
        continue;
      }
      waiter.done = true;
      this.inUse++;
      this.onGrant(waiter.req);
    }
    while (this.open > this.size && this.open > this.inUse) {
      this.open--;
      this.backend.disconnect();
    }
  }

  close() {
    this.closed = true;
    while (this.open > 0) {
      this.open--;
      this.backend.disconnect();
    }
    this.inUse = 0;
    this.waiting = 0;
    this._waiters.clear();
    this._woken.clear();
  }
}
