/* 第 0 章：先學會量。畫面只由 t 決定；數字一律取自 VK.DATA（data.py 從 results/ 產生）。 */
(() => {
  'use strict';
  const { C, W, text, textW, box, circle, line, arrow, ring, chip, conditions, header, lineChart, ramp, lerp, clamp, fmt, hash, easeOut, linear, alpha } = VK;
  const D = VK.DATA;
  const a2 = D.a2.runs;

  // ---------- 小元件 ----------
  function person(x, y, s = 1, color = C.ink2, a = 1) {
    circle(x, y - 22 * s, 15 * s, { fill: color, alpha: a });
    box(x - 22 * s, y - 2 * s, 44 * s, 34 * s, { r: 16 * s, fill: color, alpha: a });
  }
  const illustr = (a = 1) => chip('示意動畫', 64, 112, { size: 24, color: C.muted, border: C.line, bg: C.bg, alpha: a });

  // ---------- 1. hook ----------
  function sHook(s) {
    const g = s.seg('hook');
    const rps = a2[0].rps;
    const v = rps * ramp(g.t, 0.3, 1.8, easeOut);
    header('CH00', '先學會量', ramp(g.t, 0, 0.6));
    conditions(['A2', a2[0].label, `${D.a2.users} users`], ramp(g.t, 1.2, 1.8));
    const num = fmt(v);
    const nw = textW(num, 170, 700);
    text(num, 960 - 70, 380, { size: 170, weight: 700, color: C.amber, align: 'center' });
    text('RPS', 960 - 70 + nw / 2 + 24, 380, { size: 64, weight: 600, color: C.amber });
    const qa = ramp(g.t, g.at(0.28), g.at(0.36));
    text('量到的是哪一邊的極限？', 960, 480, { size: 46, color: C.ink2, align: 'center', alpha: qa });
    // 兩個框：Locust → 靶機
    const ba = ramp(g.t, g.at(0.3), g.at(0.45));
    const L = { x: 330, y: 560, w: 520, h: 240 }, R = { x: 1070, y: 560, w: 520, h: 240 };
    for (const [b, t1, t2, col] of [[L, '壓測工具', 'Locust', C.violet], [R, '你的服務', '靶機', C.teal]]) {
      box(b.x, b.y, b.w, b.h, { fill: C.panel, stroke: col, lw: 3, alpha: ba });
      text(t1, b.x + 40, b.y + 70, { size: 40, weight: 600, color: C.ink, alpha: ba });
      text(t2, b.x + 40, b.y + 124, { size: 34, color: col, alpha: ba, fam: 'sans' });
      const qq = 0.5 + 0.5 * Math.sin(g.t * 3 + b.x);
      text('?', b.x + b.w - 80, b.y + 168, { size: 120, weight: 700, color: col, align: 'center', alpha: ba * (0.6 + 0.4 * qq) });
    }
    // 請求流
    for (let i = 0; i < 40; i++) {
      const t0 = i * 0.18 + 1.0, u = (g.t - t0) / 1.1;
      if (u < 0 || u > 1) continue;
      const y = 680 + (hash(i) - 0.5) * 120;
      circle(lerp(L.x + L.w + 10, R.x - 10, u), y, 6, { fill: C.amber, alpha: ba * Math.min(1, (1 - u) * 6, u * 6) });
    }
  }

  // ---------- 2. 封閉迴圈 + 公式 ----------
  const N_USERS = 6;
  let loopSim = null;
  const UY = i => 215 + i * 82;
  const SRV = { x: 1330, y: 230, w: 330, h: 380 };
  function buildLoop() {
    const users = [];
    for (let i = 0; i < N_USERS; i++) {
      users.push({
        start: 0.6 + i * 0.55,
        steps: () => [{ go: 'in', d: 0.9 }, { go: 'srv', d: 0.45 }, { go: 'out', d: 0.9 }],
        think: k => 1.3 + 2.6 * hash(i * 131 + k * 7),
      });
    }
    return VK.simulate({ horizon: 200, resources: {}, users });
  }

  function sLoop(s) {
    loopSim = loopSim || buildLoop();
    const g1 = s.seg('closed_loop'), g2 = s.seg('rps_formula');
    const t = s.t;
    header('Locust', '封閉迴圈：users 和 RPS 是兩回事', ramp(t, 0, 0.6));
    illustr(ramp(t, 0.3, 0.9));
    // 靶機
    box(SRV.x, SRV.y, SRV.w, SRV.h, { fill: C.panel, stroke: C.teal, lw: 3 });
    text('靶機', SRV.x + SRV.w / 2, SRV.y + 64, { size: 40, weight: 600, align: 'center' });
    text(`${N_USERS} 個 users`, 300, 160, { size: 32, color: C.muted, align: 'center' });
    // users 與思考環
    const think = i => loopSim.users[i].thinks.find(h => h.t0 <= t && t < h.t1);
    for (let i = 0; i < N_USERS; i++) {
      const y = UY(i);
      const th = think(i);
      person(300, y + 10, 1, th ? C.violet : C.ink2);
      ring(300, y + 4, 40, th ? (t - th.t0) / (th.t1 - th.t0) : 0, { color: C.violet, lw: 6, track: alpha(C.line2, 0.6), alpha: th ? 1 : 0.5 });
    }
    // 請求與回應
    const pos = (ph, r, tt, q, u) => {
      const y = UY(r.user) + 4;
      const sy = SRV.y + 130 + r.user * 38;
      if (ph.p === 'in') return [lerp(352, SRV.x - 14, u), lerp(y, sy, u)];
      if (ph.p === 'srv') return [lerp(SRV.x + 60, SRV.x + SRV.w - 60, u), sy];
      return [lerp(SRV.x - 14, 352, u), lerp(sy, y, u)];
    };
    let inflight = 0;
    for (const d of loopSim.place(t, pos)) {
      inflight++;
      const col = d.ph.p === 'out' ? C.teal : C.amber;
      circle(d.x, d.y, 12, { fill: col, glow: col, blur: 14 });
    }
    // 圖例
    const ly = 700;
    const la = 1 - ramp(t, g2.start, g2.start + 0.5);
    circle(560, ly, 11, { fill: C.amber, alpha: la }); text('請求', 584, ly + 11, { size: 30, color: C.ink2, alpha: la });
    circle(720, ly, 11, { fill: C.teal, alpha: la }); text('回應', 744, ly + 11, { size: 30, color: C.ink2, alpha: la });
    ring(880, ly, 14, 0.7, { color: C.violet, lw: 5, alpha: la }); text('思考時間（wait）', 906, ly + 11, { size: 30, color: C.ink2, alpha: la });
    text(`在飛的請求：${inflight}`, SRV.x + SRV.w / 2, SRV.y + SRV.h + 56, { size: 32, color: C.muted, align: 'center' });
    const one = ramp(g1.t, g1.at(0.72), g1.at(0.82));
    text('每個 user 同時最多 1 個請求', 960, 790, { size: 40, color: C.ink, align: 'center', alpha: one * la });

    // 公式
    const fa = ramp(g2.t, 0.2, 0.9);
    if (fa > 0) {
      const y = 760;
      const parts = [
        ['RPS = users ÷ (', C.ink, 0],
        ['wait', C.violet, g2.at(0.45)],
        [' + ', C.ink, g2.at(0.45)],
        ['回應時間', C.teal, g2.at(0.62)],
        [')', C.ink, g2.at(0.45)],
      ];
      const size = 64;
      const total = parts.reduce((acc, p) => acc + textW(p[0], size, 600), 0);
      let x = 960 - total / 2;
      for (const [str, col, at] of parts) {
        text(str, x, y, { size, weight: 600, color: col, alpha: fa * ramp(g2.t, at, at + 0.5) });
        x += textW(str, size, 600);
      }
      text('每個 user 跑一輪 = 思考 + 等回應', 960, 836, { size: 32, color: C.muted, align: 'center', alpha: ramp(g2.t, g2.at(0.7), g2.at(0.8)) });
    }
  }

  // ---------- 3. A1 ----------
  function sA1(s) {
    const g = s.seg('a1_data');
    const a1 = D.a1;
    header('A1', 'RPS ≈ users ÷（wait + 回應時間）', ramp(g.t, 0, 0.6));
    conditions([`wait ${a1.wait_min_s}–${a1.wait_max_s} s`, `delay_ms=${a1.delay_ms}`, `pool=${a1.pool}`], ramp(g.t, 0.3, 0.9));
    const users = a1.runs.map(r => r.users);
    const rv = ramp(g.t, g.at(0.22), g.at(0.62), linear);
    const ch = lineChart({
      x: 300, y: 230, w: 1300, h: 470, xs: users, xvals: users, xMin: 0, xMax: 100, padX: 40,
      yMax: 60, yTicks: [0, 20, 40, 60], xTitle: 'users（同時在線的人數）', yTitle: 'RPS',
      alpha: ramp(g.t, 0.2, 0.8),
      refs: [{ values: a1.runs.map(r => r.theory_rps), color: C.ink2, label: '虛線：公式算出的 RPS', labelAt: 2, align: 'right', dx: 0, dy: 124, alpha: ramp(g.t, 0.8, 1.6) }],
      series: [{
        values: a1.runs.map(r => r.rps), color: C.amber, reveal: rv,
        fmtV: v => (v < 10 ? fmt(v, 2) : fmt(v, 1)), labelDy: -30, labelSize: 36,
      }],
    });
    // 100 users → 48 RPS 的提示
    const ca = ramp(g.t, g.at(0.72), g.at(0.8));
    const last = a1.runs[a1.runs.length - 1];
    const px = ch.px(2), py = ch.py(last.rps);
    if (ca > 0) {
      box(px - 640, py - 150, 420, 120, { fill: C.panel, stroke: C.amber, lw: 2, alpha: ca });
      text(`${last.users} users`, px - 430, py - 102, { size: 38, weight: 600, align: 'center', alpha: ca });
      text(`→ ${fmt(last.rps, 1)} RPS`, px - 430, py - 52, { size: 38, weight: 600, color: C.amber, align: 'center', alpha: ca });
      arrow(px - 220, py - 80, px - 20, py - 8, { color: C.amber, lw: 3, alpha: ca });
    }
  }

  // ---------- 4. Little's Law ----------
  const SYS = { x: 600, y: 240, w: 720, h: 290 };
  const LAM = 2.5, WAIT = 2.4; // 示意：每秒進 2.5 個、每個待 2.4 秒 → 框裡平均 6 個
  function sLittle(s) {
    const g1 = s.seg('littles_law'), g2 = s.seg('littles_check');
    const t = s.t;
    const L = D.little;
    header("Little's Law", '在系統裡的請求數 = 吞吐量 × 停留時間', ramp(t, 0, 0.6));
    const ca = ramp(g2.t, 0, 0.6);
    conditions([`${L.lab} ${L.mode}`, `${L.users} users`, `delay_ms=${L.delay_ms}`, `pool=${L.pool}`], ca);
    illustr(ramp(t, 0.3, 0.9) * (1 - ca));
    // 框與流動
    box(SYS.x, SYS.y, SYS.w, SYS.h, { fill: C.panel, stroke: C.line2, lw: 3 });
    text('系統', SYS.x + 30, SYS.y + 52, { size: 36, weight: 600, color: C.ink2 });
    let inside = 0;
    for (let i = 0; i < 600; i++) {
      const t0 = i / LAM - 3;
      const tin = t0 + 1.0, tout = tin + WAIT; // 1 秒飛進來、待 WAIT 秒、1 秒飛出去
      if (t < t0 || t > tout + 1.2) continue;
      const y = SYS.y + 110 + hash(i) * (SYS.h - 150);
      let x;
      if (t < tin) x = lerp(200, SYS.x + 30, (t - t0) / 1.0);
      else if (t < tout) { x = lerp(SYS.x + 40, SYS.x + SYS.w - 40, (t - tin) / WAIT); inside++; }
      else x = lerp(SYS.x + SYS.w - 30, 1720, (t - tout) / 1.2);
      circle(x, y, 12, { fill: C.amber, glow: C.amber, blur: 10 });
    }
    // 標註
    const la = ramp(g1.t, g1.at(0.55), g1.at(0.65));
    arrow(240, SYS.y + SYS.h + 50, SYS.x - 20, SYS.y + SYS.h + 50, { color: C.asyncL, lw: 4, alpha: la });
    text('λ 每秒進來幾個', 240, SYS.y + SYS.h + 104, { size: 32, color: C.asyncL, alpha: la });
    const wa = ramp(g1.t, g1.at(0.75), g1.at(0.85));
    line(SYS.x + 40, SYS.y + SYS.h + 50, SYS.x + SYS.w - 40, SYS.y + SYS.h + 50, { color: C.violet, lw: 4, alpha: wa });
    line(SYS.x + 40, SYS.y + SYS.h + 36, SYS.x + 40, SYS.y + SYS.h + 64, { color: C.violet, lw: 4, alpha: wa });
    line(SYS.x + SYS.w - 40, SYS.y + SYS.h + 36, SYS.x + SYS.w - 40, SYS.y + SYS.h + 64, { color: C.violet, lw: 4, alpha: wa });
    text('W 每個待多久', SYS.x + SYS.w / 2, SYS.y + SYS.h + 104, { size: 32, color: C.violet, align: 'center', alpha: wa });
    const lla = ramp(g1.t, g1.at(0.62), g1.at(0.72));
    text(`L 框裡有幾個：${inside}`, SYS.x + SYS.w - 30, SYS.y + 52, { size: 34, weight: 600, color: C.amber, align: 'right', alpha: lla });
    // 公式（第一段）→ 代入（第二段）
    const fa = ramp(g1.t, g1.at(0.6), g1.at(0.75)) * (1 - ramp(g2.t, 0, 0.5));
    if (fa > 0) formula(760, ['L', C.amber], [' = ', C.ink], ['λ', C.asyncL], [' × ', C.ink], ['W', C.violet], 80, fa);
    if (ca > 0) {
      const a1 = ramp(g2.t, g2.at(0.02), g2.at(0.15));
      formula(718, [`${L.users} users`, C.amber], [' = ', C.ink], [`${fmt(L.rps)} RPS`, C.asyncL], [' × ', C.ink], ['W', C.violet], 56, a1);
      const a2v = ramp(g2.t, g2.at(0.2), g2.at(0.32));
      const W_s = L.predicted_ms / 1000;
      formula(808, ['W = ', C.violet], [`${L.users} ÷ ${fmt(L.rps)} = `, C.ink2], [`${W_s.toFixed(2)} s`, C.violet], 50, a2v);
      // 實測對照
      const ma = ramp(g2.t, g2.at(0.36), g2.at(0.48));
      box(1440, 640, 400, 190, { fill: C.panel, stroke: C.green, lw: 3, alpha: ma });
      text('Locust 實測平均延遲', 1640, 700, { size: 30, color: C.ink2, align: 'center', alpha: ma });
      text(`${fmt(L.measured_avg_ms)} ms`, 1640, 790, { size: 64, weight: 700, color: C.green, align: 'center', alpha: ma });
      // 撞頂之後：同一個 lab 加倍 users
      const ka = ramp(g2.t, g2.at(0.55), g2.at(0.65));
      box(60, 662, 400, 172, { fill: C.panel, stroke: C.amber, lw: 2, alpha: ka });
      text(`${L.more_users} users 那一輪`, 260, 704, { size: 30, color: C.ink2, align: 'center', alpha: ka });
      text(`${fmt(L.more_rps)} RPS`, 260, 762, { size: 44, weight: 700, color: C.asyncL, align: 'center', alpha: ka });
      text(`平均 ${fmt(L.more_avg_ms)} ms`, 260, 812, { size: 36, weight: 700, color: C.amber, align: 'center', alpha: ka });
    }
  }

  function formula(y, ...args) {
    const size = args[args.length - 2], a = args[args.length - 1];
    const parts = args.slice(0, -2);
    const total = parts.reduce((acc, p) => acc + textW(p[0], size, 700), 0);
    let x = 960 - total / 2;
    for (const [str, col] of parts) { text(str, x, y, { size, weight: 700, color: col, alpha: a }); x += textW(str, size, 700); }
  }

  // ---------- 5. A2 ----------
  const LOC = { x: 110, y: 250, w: 560, h: 420 }, APP = { x: 1250, y: 250, w: 560, h: 420 };
  const ROUND_SEGS = ['a2_http', 'a2_fast', 'a2_proc'];
  function sA2(s) {
    const t = s.t;
    const gi = s.seg('a2_intro');
    header('A2', '量到的是靶機，還是 Locust？', ramp(t, 0, 0.6));
    conditions([`${D.a2.users} users`, 'constant(0)', 'GET /healthz'], ramp(t, 0.3, 0.9));
    // 目前是第幾輪，以及切換進度
    let round = -1, k = 1;
    ROUND_SEGS.forEach((id, i) => { const g = s.seg(id); if (g.t >= 0) { round = i; k = ramp(g.t, 0.3, 1.5); } });
    const val = (f, i) => (i < 0 ? 0 : f(a2[i]));
    const mix = f => lerp(val(f, round - 1), val(f, round), round < 0 ? 0 : k);
    const locCpu = mix(r => r.locust_cpu), appCpu = mix(r => r.app_cpu), rps = mix(r => r.rps);
    const bottleneck = round < 0 ? null : (round < 2 ? 'loc' : 'app');
    // 兩個框
    const boxA = ramp(gi.t, 0.2, 0.9);
    for (const [b, title, sub, cores, cpu, key, col] of [
      [LOC, 'Locust', '攻擊端・cpuset 4 核', D.a2.locust_cores, locCpu, 'loc', C.violet],
      [APP, '靶機', '1 個 uvicorn worker・cpuset 2 核', 2, appCpu, 'app', C.teal],
    ]) {
      const hot = bottleneck === key;
      box(b.x, b.y, b.w, b.h, { fill: C.panel, stroke: hot ? C.red : col, lw: hot ? 5 : 3, alpha: boxA });
      text(title, b.x + 36, b.y + 66, { size: 44, weight: 600, alpha: boxA });
      text(sub, b.x + 36, b.y + 114, { size: 28, color: C.muted, alpha: boxA });
      // 核心格子：100% = 填滿一格
      const cw = 100, gap = 22, cx0 = b.x + 36;
      for (let c = 0; c < cores; c++) {
        const fill = clamp(cpu / 100 - c);
        const cx = cx0 + c * (cw + gap), cy = b.y + 160;
        box(cx, cy, cw, cw, { r: 10, fill: C.panel2, stroke: C.line2, lw: 2, alpha: boxA });
        if (fill > 0) box(cx, cy + cw * (1 - fill), cw, cw * fill, { r: 10, fill: hot && fill > 0.95 ? C.red : col, alpha: boxA * 0.9 });
      }
      text(`核心 ×${cores}`, cx0, b.y + 300, { size: 26, color: C.muted, alpha: boxA });
      text(`CPU ${fmt(cpu)}%`, b.x + 36, b.y + 378, { size: 56, weight: 700, color: hot ? C.red : C.ink, alpha: boxA });
      if (hot) chip('瓶頸', b.x + b.w - 30, b.y + 30, { align: 'right', size: 30, color: C.ink, bg: C.red, border: C.red, weight: 600 });
    }
    // 第三輪：靶機的穩態 CPU（整輪平均含開頭爬升）
    if (round === 2) {
      const ma = ramp(s.seg('a2_proc').t, s.seg('a2_proc').at(0.5), s.seg('a2_proc').at(0.62));
      text(`穩態 ${fmt(a2[2].app_cpu_steady)}%`, APP.x + APP.w - 36, APP.y + 378, { size: 34, color: C.amber, align: 'right', alpha: ma });
    }
    // 請求流：密度跟 RPS 成正比（示意）
    const rate = rps / 700;
    if (rate > 0) {
      const n0 = Math.floor((t - 1.3) * 60), n1 = Math.ceil(t * 60);
      for (let i = Math.max(0, n0); i <= n1; i++) {
        if (hash(i * 7 + 3) > rate / 60) continue;
        const u = (t - i / 60) / 1.3;
        if (u < 0 || u > 1) continue;
        const y = LOC.y + 60 + hash(i) * (LOC.h - 120);
        circle(lerp(LOC.x + LOC.w + 12, APP.x - 12, u), y, 6, { fill: C.amber, alpha: Math.min(1, (1 - u) * 5, u * 5) });
      }
    }
    // RPS 與這一輪的設定
    if (round >= 0) {
      text(`${fmt(rps)} RPS`, 960, 200, { size: 64, weight: 700, color: C.amber, align: 'center' });
      const r = a2[round];
      const label = r.label;
      chip(label, 960, 720, { align: 'center', size: 34, color: C.ink, border: C.amber, weight: 600 });
      if (round === 1) {
        const ga = ramp(s.seg('a2_fast').t, s.seg('a2_fast').at(0.3), s.seg('a2_fast').at(0.4));
        text(`× ${(a2[1].rps / a2[0].rps).toFixed(1)}`, 960, 290, { size: 48, weight: 700, color: C.green, align: 'center', alpha: ga });
      }
    }
  }

  // ---------- 6. 帶回你的系統 ----------
  function sTake(s) {
    const g = s.seg('takeaway');
    header('', '讀壓測報告之前，先看兩件事', ramp(g.t, 0, 0.6));
    const a1 = ramp(g.t, g.at(0.12), g.at(0.22)), a2v = ramp(g.t, g.at(0.48), g.at(0.58));
    const cards = [
      { y: 190, a: a1, n: '1', title: '攻擊端的 CPU 有沒有頂到？', note: '接近 100%：RPS 只是靶機能力的下限' },
      { y: 450, a: a2v, n: '2', title: 'RPS 停住時，延遲有沒有跟著變長？', note: 'L = λ × W：多出來的 users 變成排隊時間' },
    ];
    for (const c of cards) {
      box(200, c.y, 1520, 210, { fill: C.panel, stroke: C.line2, lw: 2, alpha: c.a });
      circle(290, c.y + 105, 46, { fill: C.amber, alpha: c.a });
      text(c.n, 290, c.y + 106, { size: 52, weight: 700, color: C.bg, align: 'center', base: 'middle', alpha: c.a });
      text(c.title, 380, c.y + 90, { size: 48, weight: 600, alpha: c.a });
      text(c.note, 380, c.y + 158, { size: 34, color: C.ink2, alpha: c.a });
    }
    // 第一張卡的小量表：每個 process 一條，任何一條頂到就停
    if (a1 > 0) {
      const mx = 1400, mw = 260;
      [0.98, 0.35].forEach((u, i) => {
        const my = 236 + i * 56;
        VK.meter(mx, my, mw, 24, u * ramp(g.t, g.at(0.15), g.at(0.3)), { color: i === 0 ? C.red : C.violet, alpha: a1 });
        text(`process ${i + 1}`, mx - 16, my + 20, { size: 24, color: C.muted, align: 'right', alpha: a1 });
      });
    }
    const na = ramp(g.t, g.at(0.85), g.at(0.95));
    text('下一章：sync vs async →', 960, 790, { size: 44, weight: 600, color: C.amber, align: 'center', alpha: na });
  }

  VK.start({
    chapter: 'CH00',
    scenes: [
      { segs: ['hook'], draw: sHook },
      { segs: ['closed_loop', 'rps_formula'], draw: sLoop },
      { segs: ['a1_data'], draw: sA1 },
      { segs: ['littles_law', 'littles_check'], draw: sLittle },
      { segs: ['a2_intro', 'a2_http', 'a2_fast', 'a2_proc'], draw: sA2 },
      { segs: ['takeaway'], draw: sTake },
    ],
  });
})();
