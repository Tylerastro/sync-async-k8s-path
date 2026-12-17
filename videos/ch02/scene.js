/* 第 2 章：async 撐不住的時候。機制動畫是示意；數字一律取自 VK.DATA。 */
(() => {
  'use strict';
  const { C, text, textW, box, circle, line, poly, arrow, chip, conditions, header, lineChart, meter, ramp, lerp, clamp, fmt, linear, alpha } = VK;
  const D = VK.DATA;
  const illustr = (a = 1) => chip('示意動畫（放慢、縮小規模）', 1856, 116, { align: 'right', size: 24, color: C.muted, border: C.line, bg: C.bg, alpha: a });

  // ---------- 1. hook ----------
  function sHook(s) {
    const g = s.seg('hook');
    const A = D.a4;
    header('CH02', 'async 撐不住的時候', ramp(g.t, 0, 0.6));
    conditions([`A4 async`, `pool=${A.pool}`, `delay_ms=${A.delay_ms}`], ramp(g.t, 0.3, 0.9));
    const limit = A.users.map(u => Math.min(u, A.pool) / (A.delay_ms / 1000));
    lineChart({
      x: 300, y: 200, w: 1300, h: 390, xs: A.users, xTitle: '', yTitle: 'RPS', yMax: 1100, yTicks: [0, 500, 1000],
      alpha: ramp(g.t, 0.2, 0.8),
      refs: [{ values: limit, color: C.asyncL, label: `連線池算出的上限 ${fmt(A.pool_limit_rps)}`, labelAt: 3, dy: -22, alpha: ramp(g.t, g.at(0.15), g.at(0.3)) }],
      series: [{ values: A.async_rps, color: C.async, textColor: C.asyncL, reveal: ramp(g.t, 0.5, 2.0, linear), labelDy: -28, labelIdx: [2], name: 'async' }],
    });
    text('併發 users', 950, 690, { size: 26, color: C.muted, align: 'center', alpha: ramp(g.t, 0.2, 0.8) });
    const items = [['1', '連線池', C.teal], ['2', 'event loop 的 CPU', C.async], ['3', '記憶體與排隊', C.red]];
    items.forEach(([n, label, col], i) => {
      const a = ramp(g.t, g.at(0.55 + i * 0.12), g.at(0.6 + i * 0.12));
      const x = 260 + i * 480;
      box(x, 740, 440, 90, { fill: C.panel, stroke: col, lw: 3, alpha: a });
      text(`${n}　${label}`, x + 220, 798, { size: 36, weight: 600, align: 'center', alpha: a });
    });
  }

  // ---------- 2. 連線池 ----------
  const MOTION = { D: 1.6, cpu1: 0.12, cpu2: 0.28, travel: 0.7 };
  let poolSim = null, cpuSim = null;
  function users(n0, n1, t1, think, steps) {
    const out = [];
    for (let i = 0; i < n0 + n1; i++) out.push({ start: i < n0 ? 0.5 + i * 0.45 : t1 + (i - n0) * 0.3, think: () => think, steps });
    return out;
  }
  function sPool(s) {
    const g1 = s.seg('pool_mech'), g2 = s.seg('pool_formula');
    poolSim = poolSim || VK.simulate({ horizon: s.dur + 5, resources: { loop: 1, pool: 4 }, users: users(3, 9, g1.start + g1.at(0.4), 0.2, Flow.asyncSteps(MOTION)) });
    header('1　連線池', '連線借光了，請求就在池子前面等', ramp(s.t, 0, 0.6));
    const fade = 1 - ramp(g2.t, 0, 0.6);
    illustr(ramp(s.t, 0.3, 0.9) * fade);
    if (fade > 0) Flow.draw(poolSim, s.t, { mode: 'async', P: 4, a: fade, labels: { poolSub: '示意 4 條' } });
    const fa = ramp(g2.t, 0.4, 1.0);
    if (fa <= 0) return;
    const p = D.a5.points[0];
    conditions([`A5 async`, `${D.a5.users} users`, `pool=${p.pool}`, `delay_ms=${D.a5.delay_ms}`], fa);
    text('每條連線被一個請求佔多久 = pool ÷ RPS', 960, 270, { size: 50, weight: 700, align: 'center', alpha: fa });
    const a2 = fa * ramp(g2.t, g2.at(0.3), g2.at(0.4));
    text(`${p.pool} ÷ ${fmt(p.async_rps, 1)} RPS = ${fmt(p.async_hold_ms)} ms`, 960, 380, { size: 56, weight: 700, color: C.teal, align: 'center', alpha: a2 });
    // 65 ms 拆成 pg_sleep 50 ms ＋ 其餘
    const a3 = fa * ramp(g2.t, g2.at(0.5), g2.at(0.62));
    const x0 = 360, wTot = 1200, total = p.async_hold_ms, sleep = D.a5.delay_ms;
    const w1 = wTot * sleep / total;
    box(x0, 470, w1, 90, { r: 10, fill: C.teal, alpha: a3 * 0.85 });
    text(`pg_sleep ${sleep} ms`, x0 + w1 / 2, 528, { size: 36, weight: 600, color: C.bg, align: 'center', alpha: a3 });
    const a4 = fa * ramp(g2.t, g2.at(0.7), g2.at(0.8));
    box(x0 + w1 + 6, 470, wTot - w1 - 6, 90, { r: 10, fill: C.amber, alpha: a4 * 0.85 });
    text(`+${fmt(total - sleep)} ms`, x0 + w1 + (wTot - w1) / 2 + 3, 528, { size: 34, weight: 600, color: C.bg, align: 'center', alpha: a4 });
    text('連線還借著：撈 200 筆資料、轉物件', x0 + wTot, 620, { size: 32, color: C.amber, align: 'right', alpha: a4 });
    text('所以 pool 10、20 時，實測只有 pool ÷ delay 的四分之三左右', 960, 740, { size: 32, color: C.ink2, align: 'center', alpha: fa * ramp(g2.t, g2.at(0.85), g2.at(0.95)) });
  }

  // ---------- 3. A5 ----------
  function sA5(s) {
    const g1 = s.seg('a5_result'), g2 = s.seg('a5_split');
    const A = D.a5;
    header('A5', 'pool 多大，async 才有優勢？', ramp(s.t, 0, 0.6));
    conditions([`${A.users} users`, `delay_ms=${A.delay_ms}`, `threadpool=${A.threadpool}`], ramp(s.t, 0.3, 0.9));
    const xs = A.points.map(p => p.pool);
    const rv = Math.max(ramp(g1.t, g1.at(0.15), g1.at(0.45), linear) / 3, ramp(g2.t, g2.at(0.0), g2.at(0.4), linear) * 2 / 3 + 1 / 3 * (g2.t > 0 ? 1 : 0));
    const ch = lineChart({
      x: 240, y: 220, w: 1180, h: 510, xs, xTitle: 'pool（連線池大小）', yTitle: 'RPS', yMax: 700, yTicks: [0, 200, 400, 600],
      alpha: ramp(g1.t, 0.2, 0.8),
      series: [
        { values: A.points.map(p => p.sync_rps), color: C.sync, textColor: C.syncL, reveal: rv, labelDy: i => (i === 1 ? -28 : 52), name: 'sync', nameDy: 24 },
        { values: A.points.map(p => p.async_rps), color: C.async, textColor: C.asyncL, reveal: rv, labelDy: i => (i === 1 ? 52 : -28), name: 'async', nameDy: -20 },
      ],
    });
    // pool 10：CPU 很低
    const ca = ramp(g1.t, g1.at(0.7), g1.at(0.8)) * (1 - ramp(g2.t, 0, 0.5));
    const p0 = A.points[0];
    if (ca > 0) {
      box(ch.px(0) - 10, 250, 420, 110, { fill: C.panel, stroke: C.line2, lw: 2, alpha: ca });
      text(`pool ${p0.pool} 的靶機 CPU`, ch.px(0) + 200, 296, { size: 30, color: C.ink2, align: 'center', alpha: ca });
      text(`async ${fmt(p0.async_cpu)}%・sync ${fmt(p0.sync_cpu)}%`, ch.px(0) + 200, 342, { size: 32, weight: 600, align: 'center', alpha: ca });
    }
    // pool 50 → 100：async 只多幾 %
    const ga = ramp(g2.t, g2.at(0.5), g2.at(0.6));
    const p2 = A.points[2], p3 = A.points[3];
    if (ga > 0) {
      const gain = (p3.async_rps / p2.async_rps - 1) * 100;
      text(`+${fmt(gain)}%`, (ch.px(2) + ch.px(3)) / 2, ch.py(p3.async_rps) - 70, { size: 40, weight: 700, color: C.asyncL, align: 'center', alpha: ga });
    }
    const ma = ramp(g2.t, g2.at(0.68), g2.at(0.8));
    if (ma > 0) {
      box(1470, 300, 390, 300, { fill: C.panel, stroke: C.async, lw: 2, alpha: ma });
      text(`async・pool ${p3.pool}`, 1665, 356, { size: 30, color: C.ink2, align: 'center', alpha: ma });
      text('穩態 CPU', 1665, 404, { size: 30, color: C.ink2, align: 'center', alpha: ma });
      text(`${fmt(p3.async_cpu_steady, 1)}%`, 1665, 490, { size: 72, weight: 700, color: C.asyncL, align: 'center', alpha: ma });
      meter(1510, 526, 310, 24, p3.async_cpu_steady / 110, { color: C.async, mark: 100 / 110, alpha: ma });
      text('一顆核心', 1510 + 310 * 100 / 110, 586, { size: 24, color: C.muted, align: 'center', alpha: ma });
    }
  }

  // ---------- 4. event loop 的 CPU ----------
  function sCpu(s) {
    cpuSim = cpuSim || VK.simulate({
      horizon: s.dur + 5, resources: { loop: 1, pool: 8 },
      users: users(12, 0, 0, 0.2, Flow.asyncSteps({ D: 1.2, cpu1: 0.1, cpu2: 0.42, travel: 0.6 })),
    });
    header('2　event loop 的 CPU', '轉物件的工作只能一個接一個做', ramp(s.t, 0, 0.6));
    illustr(ramp(s.t, 0.3, 0.9));
    Flow.draw(cpuSim, s.t, { mode: 'async', P: 8, labels: { poolSub: '示意 8 條', loopSub: '一次只跑一段' } });
  }

  // ---------- 5. A7 ----------
  const LAYER = { raw: 'raw driver', core: 'SQLAlchemy Core', orm: 'SQLAlchemy ORM' };
  function sA7(s) {
    const g1 = s.seg('a7_result'), g2 = s.seg('a7_why');
    const A = D.a7;
    header('A7', 'ORM 讓每個請求多花多少 event loop 的時間', ramp(s.t, 0, 0.6));
    conditions([`${A.users} users`, `pool=${A.pool}`, `delay_ms=${A.delay_ms}`, '同一句 SQL'], ramp(s.t, 0.3, 0.9));
    const f1 = 1 - ramp(g2.t, 0, 0.5), f2 = ramp(g2.t, 0.3, 0.9);
    const ys = [300, 480, 660];
    // 共用：左邊的層名
    A.layers.forEach((L, i) => {
      const a = ramp(g1.t, g1.at(0.05 + i * 0.12), g1.at(0.12 + i * 0.12));
      box(80, ys[i] - 70, 1780, 140, { fill: C.panel, stroke: C.line2, lw: 2, alpha: a });
      text(LAYER[L.layer], 110, ys[i] + 12, { size: 36, weight: 600, alpha: a });
    });
    if (f1 > 0) {
      text('async 每請求 CPU', 470, 200, { size: 28, color: C.muted, alpha: f1 });
      text('RPS（async / sync）', 1000, 200, { size: 28, color: C.muted, alpha: f1 });
      text('是 sync 的幾倍', 1640, 200, { size: 28, color: C.muted, alpha: f1 });
      const maxMs = Math.max(...A.layers.map(L => L.async_cpu_ms));
      A.layers.forEach((L, i) => {
        const a = f1 * ramp(g1.t, g1.at(0.05 + i * 0.12), g1.at(0.12 + i * 0.12));
        const y = ys[i];
        box(470, y - 22, 300 * L.async_cpu_ms / maxMs, 44, { r: 8, fill: C.async, alpha: a });
        text(`${fmt(L.async_cpu_ms, 2)} ms`, 470 + 300 * L.async_cpu_ms / maxMs + 14, y + 12, { size: 34, weight: 600, alpha: a });
        const rmax = 850;
        box(1000, y - 40, 480 * L.async_rps / rmax, 34, { r: 6, fill: C.async, alpha: a });
        text(fmt(L.async_rps), 1000 + 480 * L.async_rps / rmax + 12, y - 12, { size: 30, weight: 600, color: C.asyncL, alpha: a });
        box(1000, y + 6, 480 * L.sync_rps / rmax, 34, { r: 6, fill: C.sync, alpha: a });
        text(fmt(L.sync_rps), 1000 + 480 * L.sync_rps / rmax + 12, y + 34, { size: 30, weight: 600, color: C.syncL, alpha: a });
        const la = f1 * ramp(g1.t, g1.at(0.75), g1.at(0.85));
        text(`${L.lead.toFixed(2)}×`, 1760, y + 16, { size: 48, weight: 700, align: 'center', alpha: la });
      });
      const ra = f1 * ramp(g1.t, g1.at(0.45), g1.at(0.55));
      const first = A.layers[0], last = A.layers[A.layers.length - 1];
      text(`×${(last.async_cpu_ms / first.async_cpu_ms).toFixed(0)}`, 640, 820, { size: 34, weight: 700, color: C.asyncL, align: 'center', alpha: ra });
      text(`RPS −${fmt((1 - last.async_rps / first.async_rps) * 100)}%`, 1240, 820, { size: 34, weight: 700, color: C.asyncL, align: 'center', alpha: ra });
    }
    if (f2 > 0) {
      text('async 穩態 CPU（沒有滿）', 470, 200, { size: 28, color: C.muted, alpha: f2 });
      text('async 平均延遲', 1180, 200, { size: 28, color: C.muted, alpha: f2 });
      const lmax = Math.max(...A.layers.map(L => L.async_avg_ms));
      A.layers.forEach((L, i) => {
        const y = ys[i];
        meter(470, y - 16, 520, 32, L.async_cpu_steady / 100, { color: C.async, mark: 1, alpha: f2 });
        text(`${fmt(L.async_cpu_steady)}%`, 1010, y + 12, { size: 34, weight: 600, alpha: f2 });
        box(1180, y - 22, 480 * L.async_avg_ms / lmax, 44, { r: 8, fill: C.violet, alpha: f2 * 0.9 });
        text(`${fmt(L.async_avg_ms)} ms`, 1180 + 480 * L.async_avg_ms / lmax + 14, y + 12, { size: 34, weight: 600, alpha: f2 });
      });
      const na = f2 * ramp(g2.t, g2.at(0.55), g2.at(0.65));
      text('推論：多出來的延遲是在等 event loop 有空（未量 event loop lag，尚未證實）', 960, 820, { size: 30, color: C.amber, align: 'center', alpha: na, maxW: 1760 });
    }
  }

  // ---------- 6. A8 ----------
  const P8 = { x: 250, w: 1170, strip: { y: 170, h: 44 }, rps: { y: 250, h: 170 }, p95: { y: 455, h: 170 }, mem: { y: 660, h: 170 } };
  const T_MAX = 245;
  const tx = t => P8.x + (t / T_MAX) * P8.w;
  const LOG = { lo: Math.log10(100), hi: Math.log10(40000) };
  const yP95 = ms => P8.p95.y + P8.p95.h - ((Math.log10(Math.max(100, ms)) - LOG.lo) / (LOG.hi - LOG.lo)) * P8.p95.h;
  const yRps = v => P8.rps.y + P8.rps.h - (v / 600) * P8.rps.h;
  const yMem = v => P8.mem.y + P8.mem.h - (v / 280) * P8.mem.h;

  function panel(p, title, ticks, ymap, fmtT, a) {
    for (const tv of ticks) {
      line(P8.x, ymap(tv), P8.x + P8.w, ymap(tv), { color: C.line, lw: 2, alpha: a });
      text(fmtT(tv), P8.x - 14, ymap(tv) + 9, { size: 24, color: C.muted, align: 'right', alpha: a });
    }
    text(title, P8.x + P8.w + 16, p.y + 30, { size: 26, weight: 600, color: C.ink2, alpha: a });
  }

  function series(ts, vs, ymap, tmax, o) {
    const pts = [];
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] > tmax) break;
      if (vs[i] === null || vs[i] === undefined) continue;
      pts.push([tx(ts[i]), ymap(vs[i])]);
    }
    poly(pts, o);
    return pts;
  }

  function sA8(s) {
    const g0 = s.seg('a8_setup'), g1 = s.seg('a8_result'), g2 = s.seg('a8_fail');
    const A = D.a8;
    const as = A.series.find(x => x.mode === 'async'), ss = A.series.find(x => x.mode === 'sync');
    header('3　A8', '記憶體與排隊', ramp(s.t, 0, 0.6));
    conditions([`每階 ${A.step_s} s`, 'wait 1–3 s', `pool=${A.pool}`, `threadpool=${A.threadpool}`, `記憶體上限 ${A.mem_limit_mib} MiB`], ramp(s.t, 0.3, 0.9));
    const ax = ramp(g0.t, 0.2, 0.9);
    // users 階梯
    const us = as.users;
    for (let i = 1; i < as.t.length; i++) {
      const u = us[i];
      if (!u) continue;
      const k = Math.log10(u) / Math.log10(5000);
      box(tx(as.t[i - 1]), P8.strip.y + P8.strip.h * (1 - k), tx(as.t[i]) - tx(as.t[i - 1]) + 0.5, P8.strip.h * k, { r: 0, fill: C.line2, alpha: ax });
    }
    for (const st of A.steps) {
      const i = us.findIndex(u => u === st);
      const j = us.lastIndexOf(st);
      text(fmt(st), (tx(as.t[i]) + tx(as.t[j])) / 2, P8.strip.y - 12, { size: 26, weight: 600, color: C.ink2, align: 'center', alpha: ax });
    }
    text('users', P8.x + P8.w + 16, P8.strip.y + 34, { size: 26, weight: 600, color: C.ink2, alpha: ax });
    panel(P8.rps, '成功 RPS', [0, 200, 400, 600], yRps, v => fmt(v), ax);
    panel(P8.p95, 'p95', [100, 1000, 10000], yP95, v => (v >= 1000 ? `${v / 1000} s` : `${v} ms`), ax);
    line(P8.x, yP95(A.p95_break_ms), P8.x + P8.w, yP95(A.p95_break_ms), { color: C.amber, lw: 2, dash: [8, 8], alpha: ax });
    panel(P8.mem, '記憶體 MiB', [0, 128, 256], yMem, v => fmt(v), ax);
    line(P8.x, yMem(A.mem_limit_mib), P8.x + P8.w, yMem(A.mem_limit_mib), { color: C.red, lw: 2, dash: [8, 8], alpha: ax });
    for (const t of [0, 60, 120, 180, 240]) text(`${t}s`, tx(t), P8.mem.y + P8.mem.h + 34, { size: 24, color: C.muted, align: 'center', alpha: ax });

    // 時間游標：a8_result 畫到 ~200 s，a8_fail 畫完
    // 資料游標跟著旁白：a8_setup 畫到 120 s，「1,000 users」那句畫完 1,000 階，記憶體那句畫到兩邊都滿，a8_fail 畫完
    const tmax = 120 * ramp(g0.t, g0.at(0.35), g0.dur - 0.3, linear) + 60 * ramp(g1.t, 0, g1.at(0.22), linear)
      + 16 * ramp(g1.t, g1.at(0.35), g1.at(0.8), linear) + (T_MAX - 196) * ramp(g2.t, 0, g2.at(0.3), linear);
    if (tmax <= 0) return;
    for (const [sr, col] of [[ss, C.sync], [as, C.async]]) {
      series(sr.t, sr.ok_rps, yRps, tmax, { color: col, lw: 4 });
      series(sr.t, sr.p95_ms, yP95, tmax, { color: col, lw: 4 });
      series(sr.mem_t, sr.mem_mib, yMem, tmax, { color: col, lw: 4 });
    }
    // 1,000 users 階的數字
    const s1 = ramp(g1.t, g1.at(0.18), g1.at(0.26)) * (1 - ramp(g2.t, 0, 0.4));
    if (s1 > 0) {
      const i = us.indexOf(1000), j = us.lastIndexOf(1000);
      const xm = (tx(as.t[i]) + tx(as.t[j])) / 2;
      box(tx(as.t[i]), P8.strip.y, tx(as.t[j]) - tx(as.t[i]), P8.mem.y + P8.mem.h - P8.strip.y, { r: 0, fill: alpha(C.amber, 0.07), alpha: s1 });
      box(P8.x + 16, P8.rps.y + 4, 600, 104, { fill: C.panel, stroke: C.amber, lw: 2, alpha: s1 });
      text('1,000 users 那一階（5 秒平均的範圍）', P8.x + 36, P8.rps.y + 36, { size: 24, color: C.amber, alpha: s1 });
      text(`async ${fmt(as.step1000_ok_lo)}–${fmt(as.step1000_ok_hi)} RPS・p95 ${fmt(as.step1000_p95_lo)}–${fmt(as.step1000_p95_hi)} ms`, P8.x + 36, P8.rps.y + 66, { size: 26, weight: 600, color: C.asyncL, alpha: s1 });
      text(`sync ${fmt(ss.step1000_ok_lo)}–${fmt(ss.step1000_ok_hi)} RPS・p95 ${fmt(ss.step1000_p95_lo)}–${fmt(ss.step1000_p95_hi)} ms`, P8.x + 36, P8.rps.y + 96, { size: 26, weight: 600, color: C.syncL, alpha: s1 });
    }
    // 記憶體頂到 256 MiB 的點
    const mems = [[ss, C.syncL, g1.at(0.72), -1], [as, C.asyncL, g1.at(0.86), 1]];
    for (const [sr, col, at, side] of mems) {
      const a = Math.min(ramp(g1.t, at, at + 0.5), ramp(tmax, sr.mem_full_t, sr.mem_full_t + 2));
      if (a <= 0 || sr.mem_full_t === null) continue;
      const x = tx(sr.mem_full_t), y = yMem(A.mem_limit_mib);
      circle(x, y, 11, { fill: col, stroke: C.bg, lw: 3, alpha: a });
      const label = sr.mode === 'sync' ? `sync：約 ${fmt(sr.mem_full_users)} users・CPU ${fmt(sr.mem_full_cpu)}%` : `async：約 ${fmt(sr.mem_full_users)} users`;
      text(label, side < 0 ? x - 20 : x + 20, y + 60, { size: 28, weight: 600, color: col, align: side < 0 ? 'right' : 'left', alpha: a });
    }
    // 崩潰：sync 容器消失、async 變慢
    const fa = ss.app_gone_t === null ? 0 : ramp(tmax, ss.app_gone_t, ss.app_gone_t + 4);
    if (fa > 0 && ss.app_gone_t !== null) {
      const x = tx(ss.app_gone_t);
      line(x, P8.rps.y, x, P8.p95.y + P8.p95.h, { color: C.sync, lw: 3, dash: [6, 6], alpha: fa });
      chip('sync 容器消失', x, P8.rps.y - 4, { align: 'right', size: 26, color: C.bg, bg: C.sync, border: C.sync, weight: 600, alpha: fa });
    }
    const ea = ramp(g2.t, g2.at(0.18), g2.at(0.3));
    if (ea > 0) {
      const bx = 1600, by = 230;
      box(bx, by, 290, 410, { fill: C.panel, stroke: C.sync, lw: 2, alpha: ea });
      text('sync 的失敗', bx + 20, by + 44, { size: 28, weight: 600, color: C.syncL, alpha: ea });
      let y = by + 96;
      for (const [k, v] of Object.entries(ss.errors)) {
        const name = k === 'gaierror' ? 'DNS 解析失敗' : k === 'ConnectionRefusedError' ? 'connection refused' : k === 'ConnectionResetError' ? 'connection reset' : k;
        text(name, bx + 20, y, { size: 24, color: C.ink2, alpha: ea, maxW: 260 });
        text(fmt(v), bx + 280, y + 36, { size: 32, weight: 700, align: 'right', alpha: ea });
        y += 84;
      }
      const oa = ramp(g2.t, g2.at(0.42), g2.at(0.52));
      text('很可能是 OOM', bx + 20, by + 346, { size: 26, color: C.amber, alpha: oa });
      text('（沒有記錄，未證實）', bx + 12, by + 386, { size: 23, color: C.amber, alpha: oa });
    }
    const aa = ramp(g2.t, g2.at(0.62), g2.at(0.72));
    if (aa > 0) {
      const bx = 1600, by = 670;
      box(bx, by, 290, 160, { fill: C.panel, stroke: C.async, lw: 2, alpha: aa });
      text('async 沒倒', bx + 20, by + 44, { size: 28, weight: 600, color: C.asyncL, alpha: aa });
      text(`p95 最高 ${fmt(as.p95_max_ms / 1000)} s`, bx + 20, by + 92, { size: 28, alpha: aa });
      text(`HTTP 500 × ${fmt(as.errors['HTTP 500'] || 0)}`, bx + 20, by + 136, { size: 28, alpha: aa });
    }
  }

  // ---------- 7. 帶回你的系統 ----------
  function sTake(s) {
    const g = s.seg('takeaway');
    header('', '帶回你的系統：p95 變高時，先分清楚在等什麼', ramp(g.t, 0, 0.6));
    const rows = [
      { at: 0.0, sym: 'p95 高、CPU 低', act: '看連線池：借出數、等待數、逾時', col: C.teal },
      { at: 0.28, sym: '單一 process CPU ≈ 一顆核心', act: '算每請求 CPU，熱路徑改 Core／raw', col: C.async },
      { at: 0.5, sym: '記憶體一路往上爬', act: '限制併發、設逾時，決定怎麼倒', col: C.red },
    ];
    rows.forEach((r, i) => {
      const a = ramp(g.t, g.at(r.at), g.at(r.at) + 0.6);
      const y = 190 + i * 170;
      box(120, y, 1680, 140, { fill: C.panel, stroke: r.col, lw: 3, alpha: a });
      text(r.sym, 160, y + 86, { size: 40, weight: 600, alpha: a });
      arrow(800, y + 72, 900, y + 72, { color: r.col, lw: 4, alpha: a });
      text(r.act, 930, y + 86, { size: 36, color: C.ink2, alpha: a });
    });
    const la = ramp(g.t, g.at(0.78), g.at(0.88));
    text('最後的上限：一個 process 大約一顆核心', 960, 780, { size: 44, weight: 700, color: C.amber, align: 'center', alpha: la });
  }

  // ---------- 8. 下一章 ----------
  function sNext(s) {
    const g = s.seg('next');
    const a = ramp(g.t, 0.2, 0.9);
    text('那開多個 worker 不就好了？', 960, 220, { size: 64, weight: 700, align: 'center', alpha: a });
    text('uvicorn --workers 4', 960, 320, { size: 52, weight: 600, fam: 'mono', color: C.amber, align: 'center', alpha: a });
    const qs = ['連線總數會變多少？', '記憶體上限誰分？', '一個 worker 卡住，健康檢查呢？'];
    qs.forEach((q, i) => {
      const qa = ramp(g.t, g.at(0.25 + i * 0.1), g.at(0.3 + i * 0.1));
      chip(q, 960 + (i - 1) * 560, 400 + 20, { align: 'center', size: 32, alpha: qa });
    });
    const na = ramp(g.t, g.at(0.6), g.at(0.75));
    box(330, 560, 580, 160, { fill: C.panel, stroke: C.line2, lw: 2, alpha: na });
    text('第 3 章', 620, 625, { size: 32, color: C.amber, align: 'center', alpha: na });
    text('搬上 Kubernetes', 620, 685, { size: 40, weight: 600, align: 'center', alpha: na });
    const n2 = ramp(g.t, g.at(0.8), g.at(0.92));
    box(1010, 560, 580, 160, { fill: C.panel, stroke: C.line2, lw: 2, alpha: n2 });
    text('第 4 章', 1300, 625, { size: 32, color: C.amber, align: 'center', alpha: n2 });
    text('用數據回答', 1300, 685, { size: 40, weight: 600, align: 'center', alpha: n2 });
  }

  VK.start({
    scenes: [
      { segs: ['hook'], draw: sHook },
      { segs: ['pool_mech', 'pool_formula'], draw: sPool },
      { segs: ['a5_result', 'a5_split'], draw: sA5 },
      { segs: ['cpu_mech'], draw: sCpu },
      { segs: ['a7_result', 'a7_why'], draw: sA7 },
      { segs: ['a8_setup', 'a8_result', 'a8_fail'], draw: sA8 },
      { segs: ['takeaway'], draw: sTake },
      { segs: ['next'], draw: sNext },
    ],
  });
})();
