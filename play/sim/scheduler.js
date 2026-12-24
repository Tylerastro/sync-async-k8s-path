/** Discrete-event scheduler, FIFO queue and constant-delay timeout queue. Times are simulated milliseconds. */

export class Scheduler {
  constructor() {
    this.now = 0;
    this.processed = 0;
    this._seq = 0;
    this._heap = [];
  }

  /** Call fn(a, b) at simulated time t. Events at the same time run in scheduling order. */
  at(t, fn, a, b) {
    const heap = this._heap;
    const event = { t: t < this.now ? this.now : t, seq: this._seq++, fn, a, b };
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = heap[parent];
      if (p.t < event.t || (p.t === event.t && p.seq < event.seq)) break;
      heap[i] = p;
      i = parent;
    }
    heap[i] = event;
  }

  _pop() {
    const heap = this._heap;
    const top = heap[0];
    const last = heap.pop();
    const n = heap.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        const right = child + 1;
        if (right < n) {
          const l = heap[child];
          const r = heap[right];
          if (r.t < l.t || (r.t === l.t && r.seq < l.seq)) child = right;
        }
        const c = heap[child];
        if (last.t < c.t || (last.t === c.t && last.seq < c.seq)) break;
        heap[i] = c;
        i = child;
      }
      heap[i] = last;
    }
    return top;
  }

  /** Run events up to and including `until`. Returns false when maxEvents stopped it early. */
  run(until, maxEvents = Infinity) {
    const heap = this._heap;
    let n = 0;
    while (heap.length > 0 && heap[0].t <= until) {
      if (n >= maxEvents) {
        this.processed += n;
        return false;
      }
      const e = this._pop();
      this.now = e.t;
      e.fn(e.a, e.b);
      n++;
    }
    this.now = until;
    this.processed += n;
    return true;
  }
}

/** Array-backed FIFO with O(1) amortised shift. */
export class Fifo {
  constructor() {
    this._items = [];
    this._head = 0;
  }

  get length() {
    return this._items.length - this._head;
  }

  push(item) {
    this._items.push(item);
  }

  peek() {
    return this._items[this._head];
  }

  shift() {
    if (this._head >= this._items.length) return undefined;
    const item = this._items[this._head];
    this._items[this._head++] = undefined;
    if (this._head > 1024 && this._head * 2 > this._items.length) {
      this._items = this._items.slice(this._head);
      this._head = 0;
    }
    return item;
  }

  clear() {
    this._items = [];
    this._head = 0;
  }
}

/**
 * asyncio's ready list. The loop runs passes: everything that was ready when the pass began. Work scheduled by running
 * code (push) joins the next pass; I/O (push with io = true) is only noticed between passes, so it comes after that.
 */
export class PassQueue {
  constructor() {
    this._ready = new Fifo();
    this._io = new Fifo();
    this._left = 0; // items of the current pass still to run
  }

  get length() {
    return this._ready.length + this._io.length;
  }

  push(item, io = false) {
    (io ? this._io : this._ready).push(item);
  }

  peek() {
    return this._ready.peek() ?? this._io.peek();
  }

  shift() {
    if (this._left === 0) {
      while (this._io.length > 0) this._ready.push(this._io.shift());
      this._left = this._ready.length;
    }
    if (this._left > 0) this._left--;
    return this._ready.shift();
  }

  clear() {
    this._ready.clear();
    this._io.clear();
    this._left = 0;
  }
}

/**
 * Many timers with the same delay, using one scheduler event at a time.
 * `isDone(item)` lets finished items drop out lazily; `onExpire(item)` fires for the rest.
 */
export class TimeoutQueue {
  constructor(sched, delayMs, isDone, onExpire) {
    this.sched = sched;
    this.delayMs = delayMs;
    this.isDone = isDone;
    this.onExpire = onExpire;
    this._queue = new Fifo();
    this._armed = false;
    this._fire = () => {
      this._armed = false;
      this._drain();
    };
  }

  push(item) {
    this._queue.push({ item, deadline: this.sched.now + this.delayMs });
    if (!this._armed) this._drain();
  }

  _drain() {
    const q = this._queue;
    while (q.length > 0) {
      const head = q.peek();
      if (this.isDone(head.item)) {
        q.shift();
      } else if (head.deadline <= this.sched.now) {
        q.shift();
        this.onExpire(head.item);
      } else {
        this._armed = true;
        this.sched.at(head.deadline, this._fire);
        return;
      }
    }
  }
}
