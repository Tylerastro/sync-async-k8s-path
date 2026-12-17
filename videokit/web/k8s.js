/* K8s 元件：Pod、Service、Deployment、資料庫／PgBouncer、HPA，以及連線上的請求流。
 * 與 flow.js 同風格：純函式，畫面只由參數（時間）決定；第 3、4 章共用。
 *
 *   K8s.pod(x, y, o)             一個 Pod；回傳錨點 {x, y, w, h, cx, cy, l, r}
 *       o.state: 'ready' | 'notready' | 'starting' | 'terminating' | 'crash'
 *       o.rev: 'v1' | 'v2'（換版時的顏色）、o.restarts、o.probes {ready, live}（true/false/null）
 *       o.meter {u, label, color, mark}（Pod 內的小量表，例如 CPU 用量）、o.note（Pod 下方的一行字）
 *   K8s.service(x, y, o)         Service；o.endpoints: [{label, on}]（名單裡的 Pod）
 *   K8s.deployment(x, y, w, h, o) Deployment 的虛線框；o.replicas、o.strategy
 *   K8s.store(x, y, w, h, o)     PostgreSQL / PgBouncer 方塊；o.slots {used, total, color}（連線格）
 *   K8s.users(x, y0, y1, n, o)   Locust users 一欄；回傳每個 user 的座標
 *   K8s.hpa(x, y, o)             HPA 標籤：目前 → 目標副本數、CPU%
 *   K8s.podLayout(n, area, o)    n 個 Pod 在一個區域內的排列（第 4 章加 Pod 用）
 *   K8s.along(pts, u)            折線上比例 u 的點
 *   K8s.conn(pts, t, o)          一條（keep-alive）連線：線 + 週期性的請求／回應點
 *   K8s.refused(pts, t, o)       新連線被拒：點走到終點後打 ×
 */
(() => {
  'use strict';
  const { C, text, textW, box, circle, line, chip, alpha, clamp, lerp, ramp, hash } = VK;

  const REV = { v1: C.async, v2: C.green };
  const STATE = {
    ready: { label: 'Ready', color: C.green },
    notready: { label: 'NotReady', color: C.amber },
    starting: { label: '啟動中', color: C.amber },
    terminating: { label: '結束中', color: C.dim },
    crash: { label: 'CrashLoopBackOff', color: C.red },
  };

  function pod(x, y, o = {}) {
    const w = o.w || 260, h = o.h || 130, a = o.alpha === undefined ? 1 : o.alpha;
    const anchors = { x, y, w, h, cx: x + w / 2, cy: y + h / 2, l: [x, y + h / 2], r: [x + w, y + h / 2] };
    if (a <= 0) return anchors;
    const st = STATE[o.state || 'ready'];
    const col = o.color || REV[o.rev || 'v1'] || C.async;
    const dim = o.state === 'terminating';
    box(x, y, w, h, {
      r: 16, fill: o.state === 'crash' ? alpha(C.red, 0.08) : C.panel, stroke: o.state === 'ready' ? col : st.color,
      lw: o.highlight ? 5 : 3, dash: o.state === 'starting' || dim ? [10, 7] : null, alpha: a,
    });
    text('Pod', x + 18, y + 34, { size: 22, color: C.muted, alpha: a });
    text(o.name || 'app', x + 18, y + 70, { size: 30, weight: 600, color: dim ? C.dim : C.ink, alpha: a, maxW: w - 36 });
    if (o.rev) chip(o.rev, x + w - 14, y + 12, { align: 'right', size: 20, h: 32, color: C.bg, bg: col, border: col, weight: 600, alpha: a });
    // 狀態：左下角的燈 + 字
    circle(x + 26, y + h - 26, 9, { fill: st.color, alpha: a });
    text(o.status || st.label, x + 44, y + h - 18, { size: 22, weight: 600, color: st.color, alpha: a, maxW: w - 60 });
    if (o.restarts) text(`↻ ${o.restarts}`, x + w - 16, y + h - 18, { size: 24, weight: 700, color: C.red, align: 'right', alpha: a });
    if (o.probes) {
      const lamps = [['readiness', o.probes.ready], ['liveness', o.probes.live]];
      lamps.forEach(([name, ok], i) => {
        if (ok === undefined) return;
        const ly = y + h + 30 + i * 34;
        circle(x + 22, ly - 8, 9, { fill: ok === null ? C.dim : ok ? C.green : C.red, alpha: a });
        text(name, x + 40, ly, { size: 22, color: C.ink2, alpha: a });
      });
    }
    if (o.meter) {
      const m = o.meter, mw = w - 36;
      box(x + 18, y + h - 64, mw, 14, { r: 7, fill: C.panel2, stroke: C.line2, lw: 1.5, alpha: a });
      box(x + 18, y + h - 64, Math.max(14, clamp(m.u) * mw), 14, { r: 7, fill: m.color || C.amber, alpha: a });
      if (m.mark !== undefined) line(x + 18 + m.mark * mw, y + h - 72, x + 18 + m.mark * mw, y + h - 42, { color: C.ink2, lw: 2, dash: [4, 4], alpha: a });
      if (m.label) text(m.label, x + w - 16, y + h - 74, { size: 20, color: C.ink2, align: 'right', alpha: a });
    }
    if (o.note) text(o.note, x + w / 2, y + h + 34, { size: 24, color: o.noteColor || C.ink2, align: 'center', alpha: a });
    return anchors;
  }

  function service(x, y, o = {}) {
    const w = o.w || 250, eps = o.endpoints || [], a = o.alpha === undefined ? 1 : o.alpha;
    const h = o.h || 120 + eps.length * 34;
    const anchors = { x, y, w, h, cx: x + w / 2, cy: y + h / 2, l: [x, y + h / 2], r: [x + w, y + h / 2] };
    if (a <= 0) return anchors;
    box(x, y, w, h, { r: 18, fill: C.bg, alpha: a }); // 不透明底：連線畫完後再畫一次 Service，可蓋住穿過的線
    box(x, y, w, h, { r: 18, fill: alpha(C.violet, 0.1), stroke: C.violet, lw: 3, alpha: a });
    text('Service', x + 20, y + 36, { size: 22, color: C.muted, alpha: a });
    text(o.name || 'app', x + 20, y + 72, { size: 30, weight: 600, alpha: a, maxW: w - 40 });
    if (eps.length) text('endpoints', x + 20, y + 108, { size: 20, color: C.muted, alpha: a });
    eps.forEach((e, i) => {
      const ey = y + 140 + i * 34;
      circle(x + 30, ey - 7, 8, { fill: e.on ? C.green : C.dim, alpha: a });
      text(e.label, x + 48, ey, { size: 22, color: e.on ? C.ink : C.dim, alpha: a, maxW: w - 64 });
      if (!e.on) line(x + 46, ey - 7, x + 48 + Math.min(w - 64, textW(e.label, 22)), ey - 7, { color: C.dim, lw: 2, alpha: a });
    });
    return anchors;
  }

  function deployment(x, y, w, h, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    if (a <= 0) return;
    box(x, y, w, h, { r: 22, fill: alpha(C.async, 0.04), stroke: C.line2, lw: 2, dash: [12, 8], alpha: a });
    const label = `Deployment ${o.name || 'app'}` + (o.replicas !== undefined ? `・replicas ${o.replicas}` : '') + (o.strategy ? `・${o.strategy}` : '');
    text(label, x + 22, y + 40, { size: 24, weight: 600, color: C.ink2, alpha: a, maxW: w - 44 });
  }

  function store(x, y, w, h, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    const anchors = { x, y, w, h, cx: x + w / 2, cy: y + h / 2, l: [x, y + h / 2], r: [x + w, y + h / 2] };
    if (a <= 0) return anchors;
    const col = o.color || C.ink2;
    box(x, y, w, h, { r: 18, fill: C.panel, stroke: col, lw: 2.5, alpha: a });
    text(o.name || 'PostgreSQL', x + w / 2, y + 44, { size: 30, weight: 600, align: 'center', alpha: a, maxW: w - 24 });
    if (o.sub) text(o.sub, x + w / 2, y + 80, { size: 22, color: C.muted, align: 'center', alpha: a, maxW: w - 24 });
    if (o.slots) {
      // 連線格：每格一條連線（total 很大時每格代表 o.slots.per 條）
      const s = o.slots, per = s.per || 1, cells = Math.ceil(s.total / per), cols = s.cols || 10;
      const cw = (w - 40) / cols, rows = Math.ceil(cells / cols), ch = Math.min(cw, (h - 130) / rows);
      for (let i = 0; i < cells; i++) {
        const cx = x + 20 + (i % cols) * cw, cy = y + 110 + Math.floor(i / cols) * ch;
        const used = i < Math.round(s.used / per);
        box(cx + 2, cy + 2, cw - 4, ch - 4, { r: 3, fill: used ? s.color || C.teal : C.panel2, stroke: C.line, lw: 1, alpha: a });
      }
    }
    return anchors;
  }

  function users(x, y0, y1, n, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const y = n === 1 ? (y0 + y1) / 2 : lerp(y0, y1, i / (n - 1));
      pts.push([x, y]);
      if (a > 0) circle(x, y, o.r || 14, { fill: (o.colors && o.colors[i]) || C.ink2, alpha: a });
    }
    if (a > 0) text(o.label || 'Locust users', x, y0 - 40, { size: 26, color: C.muted, align: 'center', alpha: a });
    return pts;
  }

  function hpa(x, y, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    if (a <= 0) return;
    const s = `HPA　${o.current ?? '?'} → ${o.desired ?? '?'} 個 Pod` + (o.cpu !== undefined ? `・CPU ${Math.round(o.cpu)}%` : '');
    chip(s, x, y, { size: 26, color: C.ink, bg: alpha(C.pink, 0.15), border: C.pink, weight: 600, alpha: a, align: o.align });
  }

  // n 個 Pod 排在 area {x, y, w, h} 裡：一欄放不下就換到下一欄
  function podLayout(n, area, o = {}) {
    const pw = o.w || 260, ph = o.h || 130, gap = o.gap || 24;
    const perCol = Math.max(1, Math.floor((area.h + gap) / (ph + gap)));
    const cols = Math.ceil(n / perCol);
    const colGap = cols > 1 ? (area.w - cols * pw) / (cols - 1) : 0;
    const out = [];
    for (let i = 0; i < n; i++) {
      const c = Math.floor(i / perCol), r = i % perCol, inCol = Math.min(perCol, n - c * perCol);
      const y0 = area.y + (area.h - (inCol * ph + (inCol - 1) * gap)) / 2;
      out.push({ x: area.x + c * (pw + colGap), y: y0 + r * (ph + gap), w: pw, h: ph });
    }
    return out;
  }

  function along(pts, u) {
    u = clamp(u);
    const seg = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      seg.push(d); total += d;
    }
    let want = u * total;
    for (let i = 0; i < seg.length; i++) {
      if (want <= seg[i] || i === seg.length - 1) {
        const k = seg[i] ? clamp(want / seg[i]) : 0;
        return [lerp(pts[i][0], pts[i + 1][0], k), lerp(pts[i][1], pts[i + 1][1], k)];
      }
      want -= seg[i];
    }
    return pts[pts.length - 1];
  }

  function polyline(pts, o) {
    for (let i = 1; i < pts.length; i++) line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], o);
  }

  /* 一條連線上的請求：每 o.T 秒一輪，請求點花 o.travel 秒走到終點，停 o.hold 秒（伺服器處理），回應點走回來。
   * o.from / o.to：這條連線存在的時間；o.stuck：之後送出的請求走到終點就停住（對方已經不回應）。 */
  function conn(pts, t, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    const from = o.from === undefined ? -1e9 : o.from, to = o.to === undefined ? 1e9 : o.to;
    if (a <= 0 || t < from) return;
    const la = a * (t > to ? Math.max(0, 1 - (t - to) / 0.4) : 1);
    if (la <= 0) return;
    polyline(pts, { color: o.lineColor || alpha(C.ink2, 0.35), lw: o.lw || 2, dash: o.dash, alpha: la });
    if (o.dots === false) return;
    const T = o.T || 1.6, tr = o.travel || 0.5, hold = o.hold === undefined ? 0.1 : o.hold;
    const ph = (o.phase || 0) * T;
    const k = Math.floor((t - from + ph) / T), u = (t - from + ph) - k * T;
    const t0 = t - u;  // 這一輪請求送出的時間
    if (o.stuck !== undefined && t0 >= o.stuck) {
      // 卡住：請求停在終點附近，不會回來
      const p = along(pts, Math.min(1, u / tr) * 0.96);
      circle(p[0], p[1], o.r || 9, { fill: o.color || C.amber, alpha: la });
      return;
    }
    if (t0 > to) return;
    if (u < tr) {
      const p = along(pts, u / tr);
      circle(p[0], p[1], o.r || 9, { fill: o.color || C.amber, alpha: la });
    } else if (u > tr + hold && u < 2 * tr + hold) {
      const p = along(pts, 1 - (u - tr - hold) / tr);
      circle(p[0], p[1], o.r || 9, { fill: o.respColor || C.green, alpha: la });
    }
  }

  // 新連線被拒：每 o.T 秒一次，點走到終點、打 ×、淡出
  function refused(pts, t, o = {}) {
    const a = o.alpha === undefined ? 1 : o.alpha;
    if (a <= 0 || (o.from !== undefined && t < o.from)) return;
    const T = o.T || 1.4, tr = o.travel || 0.45;
    const u = (t + (o.phase || 0) * T) % T;
    if (u < tr) {
      const p = along(pts, u / tr);
      circle(p[0], p[1], o.r || 9, { fill: o.color || C.amber, alpha: a });
    } else if (u < tr + 0.6) {
      const p = pts[pts.length - 1], f = 1 - (u - tr) / 0.6, s = 12;
      line(p[0] - s, p[1] - s, p[0] + s, p[1] + s, { color: C.red, lw: 5, alpha: a * f });
      line(p[0] - s, p[1] + s, p[0] + s, p[1] - s, { color: C.red, lw: 5, alpha: a * f });
    }
  }

  window.K8s = { REV, pod, service, deployment, store, users, hpa, podLayout, along, conn, refused, polyline, hash, ramp };
})();
