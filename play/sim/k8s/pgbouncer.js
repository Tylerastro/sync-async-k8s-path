/** PgBouncer in transaction pooling mode: many cheap client connections, few server connections. */
import { Fifo } from '../scheduler.js';
import { K8S_MODEL } from './calibration.js';

/** Implements the backend interface of ../database.js in front of a Postgres. */
export class PgBouncer {
  constructor(sched, postgres, { defaultPoolSize, maxClientConn }) {
    this.sched = sched;
    this.postgres = postgres;
    this.maxServers = defaultPoolSize;
    this.maxClientConn = maxClientConn;
    this.clients = 0;
    this.servers = 0; // open server connections
    this.active = 0; // server connections running a transaction
    this.waiting = 0;
    this.refused = 0;
    this.cpuMs = 0;
    this._queue = new Fifo();
  }

  reconfigure({ defaultPoolSize, maxClientConn }) {
    this.maxServers = defaultPoolSize;
    this.maxClientConn = maxClientConn;
    this._settle();
  }

  connect() {
    if (this.clients >= this.maxClientConn) {
      this.refused++;
      return false;
    }
    this.clients++;
    return true;
  }

  disconnect() {
    if (this.clients > 0) this.clients--;
  }

  _takeServer() {
    if (this.active >= this.maxServers) return false;
    if (this.active >= this.servers) {
      if (!this.postgres.connect()) return false;
      this.servers++;
    }
    this.active++;
    this.postgres.begin();
    return true;
  }

  begin(tx, resume) {
    if (this.waiting === 0 && this._takeServer()) return true;
    this._queue.push({ tx, process: tx.process, resume, since: this.sched.now });
    this.waiting++;
    return false;
  }

  exec(tx, ms, fn, arg) {
    this.cpuMs += K8S_MODEL.pgbouncerCpuMs;
    this.postgres.exec(tx, ms + K8S_MODEL.pgbouncerHopMs, fn, arg);
  }

  end(tx) {
    this.postgres.end(tx);
    this.active--;
    this._settle();
  }

  /** Forget waiting transactions whose process died. */
  purge() {
    for (let n = this._queue.length; n > 0; n--) {
      const entry = this._queue.shift();
      if (entry.process.alive) this._queue.push(entry);
    }
    this.waiting = this._queue.length;
  }

  /** How long the oldest waiting client has been waiting (SHOW POOLS maxwait). */
  maxWaitMs() {
    return this.waiting > 0 ? this.sched.now - this._queue.peek().since : 0;
  }

  /** Close every server connection, for when PgBouncer is taken out. Only call it with no clients left. */
  close() {
    while (this.servers > 0) {
      this.servers--;
      this.postgres.disconnect();
    }
  }

  _settle() {
    while (this.waiting > 0) {
      if (!this._queue.peek().process.alive) {
        this._queue.shift();
        this.waiting--;
        continue;
      }
      if (!this._takeServer()) break;
      const { tx, resume } = this._queue.shift();
      this.waiting--;
      resume(tx);
    }
    while (this.servers > this.maxServers && this.servers > this.active) {
      this.servers--;
      this.postgres.disconnect();
    }
  }
}
