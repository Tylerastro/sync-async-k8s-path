/* 決定性的離散事件模擬：用來畫「請求怎麼走」的示意動畫（不是實測數據）。
 *
 * 一個 user = 封閉迴圈：送出請求 → 照 steps 走完 → 思考 think 秒 → 下一個請求。
 * steps 由三種步驟組成：
 *   {go: '名稱', d: 秒}   停在某個狀態 d 秒（移動、等 DB、CPU 工作…）
 *   {acq: '資源'}         借一個資源的 slot（thread、連線、event loop）；沒有空的就排隊（FIFO）
 *   {rel: '資源'}         還 slot，隊伍最前面的人接手
 * 模擬在頁面載入時一次算完；畫面只查表，所以 seek(t) 仍然只由 t 決定。
 */
(function () {
  'use strict';
  const { clamp, ramp, linear, easeInOut, lerp } = VK;

  class Heap { // (t, seq) 最小堆：同時間的事件依加入順序處理
    constructor() { this.a = []; }
    push(e) { const a = this.a; a.push(e); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (less(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; } else break; } }
    pop() {
      const a = this.a, top = a[0], last = a.pop();
      if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && less(a[l], a[m])) m = l; if (r < a.length && less(a[r], a[m])) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } }
      return top;
    }
    get size() { return this.a.length; }
  }
  const less = (x, y) => x.t < y.t || (x.t === y.t && x.seq < y.seq);

  function simulate(cfg) {
    const horizon = cfg.horizon;
    const res = {};
    for (const [name, cap] of Object.entries(cfg.resources)) {
      res[name] = { name, cap, free: [...Array(cap).keys()], waiting: [], slots: [...Array(cap)].map(() => []), queue: [] };
    }
    const heap = new Heap();
    let seq = 0;
    const at = (t, fn) => heap.push({ t, seq: seq++, fn });
    const reqs = [];
    const users = cfg.users.map((u, i) => ({ ...u, i, thinks: [] }));

    function startReq(user, k, now) {
      if (now >= horizon) return;
      const steps = user.steps(k, now);
      if (!steps) return;
      const r = { id: reqs.length, user: user.i, k, kind: user.kind || 'req', t0: now, t1: Infinity, phases: [], held: {}, steps };
      reqs.push(r);
      advance(r, 0, now);
    }

    function advance(r, i, now) {
      for (; i < r.steps.length; i++) {
        const s = r.steps[i];
        if (s.go !== undefined) {
          r.phases.push({ p: s.go, t0: now, t1: now + s.d, held: { ...r.held }, info: s });
          const next = i + 1;
          at(now + s.d, t => advance(r, next, t));
          return;
        }
        if (s.acq !== undefined) {
          const R = res[s.acq];
          if (R.free.length) {
            grab(r, R, R.free.shift(), now);
          } else {
            const q = { p: 'q', res: s.acq, t0: now, t1: Infinity, held: { ...r.held }, seq: seq++ };
            r.phases.push(q);
            R.queue.push(q);
            R.waiting.push({ r, i, q });
            return;
          }
        } else if (s.rel !== undefined) {
          const R = res[s.rel];
          const slot = r.held[s.rel];
          const log = R.slots[slot];
          log[log.length - 1].t1 = now;
          delete r.held[s.rel];
          if (R.waiting.length) {
            const w = R.waiting.shift();
            w.q.t1 = now;
            grab(w.r, R, slot, now);
            const next = w.i + 1;
            at(now, t => advance(w.r, next, t));
          } else {
            R.free.push(slot); R.free.sort((a, b) => a - b);
          }
        }
      }
      // 走完：回到 client，思考後送下一個
      r.t1 = now;
      const user = users[r.user];
      const th = user.think(r.k, now);
      if (th === null || th === undefined) return;
      user.thinks.push({ t0: now, t1: now + th, k: r.k });
      at(now + th, t => startReq(user, r.k + 1, t));
    }

    function grab(r, R, slot, now) {
      r.held[R.name] = slot;
      R.slots[slot].push({ r, t0: now, t1: Infinity });
    }

    for (const u of users) at(u.start || 0, t => startReq(u, 0, t));
    while (heap.size) {
      const e = heap.pop();
      if (e.t > horizon + 60) break;
      e.fn(e.t);
    }
    return new SimResult(cfg, reqs, res, users);
  }

  const SMOOTH = 0.28; // 隊伍往前補位、狀態切換的過場秒數

  class SimResult {
    constructor(cfg, reqs, res, users) { this.cfg = cfg; this.reqs = reqs; this.res = res; this.users = users; }

    phaseAt(r, t) {
      const ph = r.phases;
      for (let i = ph.length - 1; i >= 0; i--) if (ph[i].t0 <= t && t < ph[i].t1) return i;
      return -1;
    }

    // 排在第幾位（0 = 最前面），補位時平滑移動
    queueIndex(q, t) {
      let idx = 0;
      for (const o of this.res[q.res].queue) {
        if (o === q) continue;
        if (o.t0 > q.t0 || (o.t0 === q.t0 && o.seq > q.seq)) continue;
        if (o.t0 > t) continue;
        if (o.t1 > t) idx += 1;
        else if (t - o.t1 < SMOOTH) idx += 1 - easeInOut(clamp((t - o.t1) / SMOOTH));
      }
      return idx;
    }

    queueLen(name, t) {
      let n = 0;
      for (const o of this.res[name].queue) if (o.t0 <= t && t < o.t1) n++;
      return n;
    }

    occupant(name, slot, t) {
      for (const h of this.res[name].slots[slot]) if (h.t0 <= t && t < h.t1) return h.r;
      return null;
    }

    inUse(name, t) {
      let n = 0;
      for (let s = 0; s < this.res[name].cap; s++) if (this.occupant(name, s, t)) n++;
      return n;
    }

    // 過去 win 秒裡，資源平均被佔用的比例（0..1）
    busy(name, t, win = 2) {
      const R = this.res[name];
      let tot = 0;
      for (const log of R.slots) for (const h of log) {
        const a = Math.max(h.t0, t - win), b = Math.min(h.t1, t);
        if (b > a) tot += b - a;
      }
      return tot / (win * R.cap);
    }

    done(t, kind) {
      let n = 0;
      for (const r of this.reqs) if (r.t1 <= t && (!kind || r.kind === kind)) n++;
      return n;
    }

    // 每個在途請求的位置：pos(phase, req, t, queueIdx) → [x, y]
    // 切換狀態的前 SMOOTH 秒，從上一個位置滑過來
    place(t, pos) {
      const out = [];
      for (const r of this.reqs) {
        if (r.t0 > t || t >= r.t1) continue;
        const i = this.phaseAt(r, t);
        if (i < 0) continue;
        const ph = r.phases[i];
        const here = this._pos(ph, r, t, pos);
        let p = here;
        if (i > 0 && t - ph.t0 < SMOOTH) {
          const prev = r.phases[i - 1];
          const from = this._pos(prev, r, Math.max(prev.t0, prev.t1 - 1e-6), pos);
          const u = easeInOut(clamp((t - ph.t0) / SMOOTH));
          p = [lerp(from[0], here[0], u), lerp(from[1], here[1], u)];
        }
        out.push({ r, ph, x: p[0], y: p[1], u: ph.t1 > ph.t0 ? clamp((t - ph.t0) / (ph.t1 - ph.t0)) : 1 });
      }
      return out;
    }

    _pos(ph, r, t, pos) {
      const u = ph.t1 > ph.t0 && Number.isFinite(ph.t1) ? clamp((t - ph.t0) / (ph.t1 - ph.t0)) : 0;
      return pos(ph, r, t, ph.p === 'q' ? this.queueIndex(ph, t) : 0, u);
    }
  }

  VK.simulate = simulate;
})();
