/**
 * Main-thread side of the Worker. It asks for one tick per animation frame and never queues a second one, so a slow
 * simulation lowers the effective speed instead of piling up work.
 *
 * Interface (session.js depends on nothing else; the node tests use a synchronous stand-in):
 *   init(run), play(), pause(), finish(), skip(), apply(patch), trigger(action), perform(), speed, onFrame(fn), onError(fn)
 * finish() computes the run to its end and does the learner's steps on the way; skip() stops at the next of them.
 */
export class Engine {
  constructor({ maxRequests = 200 } = {}) {
    this.worker = new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' });
    this.maxRequests = maxRequests;
    this.speed = 1;
    this.actualSpeed = null;
    this.token = 0;
    this.playing = false;
    this._ticking = false;
    this._last = null;
    this._frameListeners = new Set();
    this._errorListeners = new Set();
    this._loop = this._loop.bind(this);
    this.worker.onmessage = ({ data }) => this._receive(data);
    this.worker.onerror = (event) => this._fail(event.message || '模擬器沒有載入');
  }

  onFrame(fn) {
    this._frameListeners.add(fn);
    return () => this._frameListeners.delete(fn);
  }

  onError(fn) {
    this._errorListeners.add(fn);
    return () => this._errorListeners.delete(fn);
  }

  init(run) {
    this.playing = false;
    this._ticking = false;
    this.actualSpeed = null;
    this.token++;
    this._post('init', { run, maxRequests: this.maxRequests });
  }

  play() {
    if (this.playing) return;
    this.playing = true;
    this._last = null;
    requestAnimationFrame(this._loop);
  }

  pause() {
    this.playing = false;
    this._post('pause');
  }

  finish() {
    this.playing = false;
    this._post('finish');
  }

  skip() {
    this.playing = false;
    this._post('skip');
  }

  apply(patch) {
    this._post('apply', { patch });
  }

  trigger(action) {
    this._post('trigger', { action });
  }

  perform() {
    this._post('perform');
  }

  _post(type, extra) {
    this.worker.postMessage({ type, token: this.token, ...extra });
  }

  _loop(now) {
    if (!this.playing) return;
    if (!this._ticking) {
      const dt = Math.min(100, now - (this._last ?? now - 16));
      this._last = now;
      this._ticking = true;
      this._post('tick', { ms: dt * this.speed });
    }
    requestAnimationFrame(this._loop);
  }

  _receive(data) {
    if (data.token !== this.token) return;
    if (data.type === 'error') {
      this._fail(data.message);
      return;
    }
    if (data.tick) {
      this._ticking = false;
      const { asked, advanced } = data.tick;
      if (asked > 0) {
        const speed = (advanced / asked) * this.speed;
        this.actualSpeed = this.actualSpeed === null ? speed : this.actualSpeed * 0.9 + speed * 0.1;
      }
    }
    if (data.status === 'done' || (data.tick && data.status === 'waiting')) this.playing = false;
    for (const fn of this._frameListeners) fn(data);
  }

  _fail(message) {
    this.playing = false;
    this._ticking = false;
    for (const fn of this._errorListeners) fn(message);
  }
}
