/* 第 1 章：sync vs async。機制動畫是示意（放慢、縮小規模）；數字一律取自 VK.DATA。 */
(() => {
  'use strict';
  const { C, text, textW, box, circle, line, arrow, chip, conditions, header, lineChart, meter, ramp, lerp, clamp, fmt, linear, alpha } = VK;
  const D = VK.DATA;
  const illustr = (a = 1, label = '示意動畫（放慢、縮小規模）') => chip(label, 1856, 116, { align: 'right', size: 24, color: C.muted, border: C.line, bg: C.bg, alpha: a });

  // ---------- 1. hook ----------
  function sHook(s) {
    const g = s.seg('hook');
    header('CH01', 'sync vs async 到底差在哪', ramp(g.t, 0, 0.6));
    const cards = [
      { x: 180, col: C.sync, head: 'sync', code: ['def get_posts():', '    rows = session.execute(q)', '    return rows'], at: 0.4 },
      { x: 1000, col: C.async, head: 'async', code: ['async def get_posts():', '    rows = await session.execute(q)', '    return rows'], at: 1.0 },
    ];
    for (const c of cards) {
      const a = ramp(g.t, c.at, c.at + 0.6);
      box(c.x, 250, 740, 330, { fill: C.panel, stroke: c.col, lw: 3, alpha: a });
      text(c.head, c.x + 36, 310, { size: 34, weight: 600, color: c.col, alpha: a });
      c.code.forEach((ln, i) => text(ln, c.x + 36, 390 + i * 58, { size: 32, fam: 'mono', color: C.ink, alpha: a }));
    }
    const qa = ramp(g.t, g.at(0.3), g.at(0.4));
    text('哪一個比較快？', 960, 700, { size: 56, weight: 600, align: 'center', alpha: qa });
    text('先看請求在伺服器裡怎麼走', 960, 780, { size: 36, color: C.ink2, align: 'center', alpha: ramp(g.t, g.at(0.7), g.at(0.8)) });
  }

  // ---------- 2. sync 機制 ----------
  const MOTION = { D: 1.8, cpu: 0.35, cpu1: 0.14, cpu2: 0.32, travel: 0.7 };
  let syncSim = null, asyncSim = null;
  function users(n0, n1, t1, think) {
    const out = [];
    for (let i = 0; i < n0 + n1; i++) out.push({ start: i < n0 ? 0.5 + i * 0.45 : t1 + (i - n0) * 0.32, think: () => think });
    return out;
  }
  function sSync(s) {
    const g1 = s.seg('sync_path'), g2 = s.seg('sync_queue');
    if (!syncSim) {
      const us = users(3, 7, g2.start + 0.2, 0.25).map(u => ({ ...u, steps: Flow.syncSteps(MOTION) }));
      syncSim = VK.simulate({ horizon: s.dur + 5, resources: { tp: 4, pool: 6 }, users: us });
    }
    header('def', 'sync：每個等待佔住一條 thread', ramp(s.t, 0, 0.6));
    illustr(ramp(s.t, 0.3, 0.9));
    Flow.draw(syncSim, s.t, {
      mode: 'sync', T: 4, P: 6,
      labels: { tpSub: '示意 4 條（預設 40）', poolSub: '示意 6 條' },
      freeHint: ramp(g2.t, g2.at(0.6), g2.at(0.7)),
    });
  }

  // ---------- 3. async 機制 ----------
  function sAsync(s) {
    const g2 = s.seg('async_limit');
    if (!asyncSim) {
      const us = users(3, 9, g2.start + 0.2, 0.25).map(u => ({ ...u, steps: Flow.asyncSteps(MOTION) }));
      asyncSim = VK.simulate({ horizon: s.dur + 5, resources: { loop: 1, pool: 6 }, users: us });
    }
    header('async def', 'async：等待時把 event loop 讓出來', ramp(s.t, 0, 0.6));
    illustr(ramp(s.t, 0.3, 0.9));
    Flow.draw(asyncSim, s.t, { mode: 'async', P: 6, labels: { poolSub: '示意 6 條' } });
  }

  // ---------- 4. A3 ----------
  let a3Sim = null;
  function buildA3(s) {
    const gb = s.seg('a3_block');
    const sleepSteps = () => [
      { go: 'in', d: 0.7 }, { acq: 'loop' }, { go: 'cpu1', d: 0.12 }, { rel: 'loop' },
      { go: 'sleep', d: 2.2 }, { acq: 'loop' }, { go: 'cpu2', d: 0.12 }, { rel: 'loop' }, { go: 'out', d: 0.7 },
    ];
    const us = [];
    for (let i = 0; i < 7; i++) us.push({ start: 0.4 + i * 0.4, steps: sleepSteps, think: () => 0.2 });
    us.splice(3, 0, {
      kind: 'probe', start: 0.8,
      steps: () => [{ go: 'in', d: 0.6 }, { acq: 'loop' }, { go: 'cpu1', d: 0.06 }, { rel: 'loop' }, { go: 'out', d: 0.6 }],
      think: () => 0.8,
    });
    us.push({
      kind: 'block', start: gb.start + gb.at(0.3),
      steps: () => [{ go: 'in', d: 0.7 }, { acq: 'loop' }, { go: 'block', d: 3.4 }, { rel: 'loop' }, { go: 'out', d: 0.7 }],
      think: k => (k < 1 ? 0.2 : null),
    });
    return VK.simulate({ horizon: s.dur + 5, resources: { loop: 1 }, users: us });
  }

  function sA3(s) {
    const g1 = s.seg('a3_block'), g2 = s.seg('a3_data');
    a3Sim = a3Sim || buildA3(s);
    const A = D.a3;
    header('A3', '一個 blocking 呼叫，凍結整個服務', ramp(s.t, 0, 0.6));
    const fade = 1 - ramp(g2.t, 0, 0.7);
    illustr(ramp(s.t, 0.3, 0.9) * fade);
    if (fade > 0) {
      Flow.draw(a3Sim, s.t, { mode: 'async', db: false, park: true, a: fade, srvLabel: '靶機・1 個 uvicorn worker（不碰 DB）' });
      // /healthz 狀態：探針請求在 event loop 前面等超過 0.6 秒就算卡住（示意）
      let stuck = false;
      for (const r of a3Sim.reqs) {
        if (a3Sim.users[r.user].kind !== 'probe' || r.t0 > s.t || s.t >= r.t1) continue;
        const ph = r.phases[a3Sim.phaseAt(r, s.t)];
        if (ph && ph.p === 'q' && s.t - ph.t0 > 0.6) stuck = true;
      }
      chip(stuck ? '/healthz 卡住' : '/healthz 正常', 1500, 300, { align: 'center', size: 34, weight: 600, color: C.bg, bg: stuck ? C.red : C.green, border: stuck ? C.red : C.green, alpha: fade });
      text('● /healthz 探針', 1500, 400, { size: 28, color: C.pink, align: 'center', alpha: fade });
      text('● time.sleep(1) 的請求', 1500, 450, { size: 28, color: C.red, align: 'center', alpha: fade });
    }
    // 實測結果
    const ta = ramp(g2.t, 0.3, 1.0);
    if (ta <= 0) return;
    conditions([`${A.users} users ＋ 1 個 /healthz 探針`, `探針每 ${A.probe_interval_s} s、逾時 ${fmt(A.probe_timeout_s)} s`], ta);
    const byId = Object.fromEntries(A.runs.map(r => [r.id, r]));
    const rows = [
      { r: byId.b_async_sleep, name: 'await asyncio.sleep(1)', col: C.green, at: 0.02,
        probe: `${byId.b_async_sleep.probe_requests} 次全部成功・p95 ${fmt(byId.b_async_sleep.probe_p95_ms)} ms` },
      { r: byId.a_sync_sleep, name: 'time.sleep(1)', col: C.red, at: 0.3,
        probe: `只送出 ${byId.a_sync_sleep.probe_requests} 次，${byId.a_sync_sleep.probe_failures} 次逾時` },
      { r: byId.c_cpu, name: `fib(${A.fib_n})　CPU 計算`, col: C.amber, at: 0.75,
        probe: `${byId.c_cpu.probe_requests} 次，${byId.c_cpu.probe_failures} 次逾時` },
    ];
    const X0 = 110, cols = [X0, 740, 1040, 1490];
    const hy = 200;
    text('async def 端點裡', cols[0], hy, { size: 28, color: C.muted, alpha: ta });
    text('主端點 RPS', cols[1], hy, { size: 28, color: C.muted, alpha: ta });
    text('/healthz 探針（30 秒內）', cols[2], hy, { size: 28, color: C.muted, alpha: ta });
    text('靶機 CPU', cols[3], hy, { size: 28, color: C.muted, alpha: ta });
    rows.forEach((row, i) => {
      const a = ta * ramp(g2.t, g2.at(row.at), g2.at(row.at) + 0.6);
      const y = 300 + i * 175;
      box(X0 - 30, y - 70, 1760, 140, { fill: C.panel, stroke: row.col, lw: 2, alpha: a });
      text(row.name, cols[0], y + 12, { size: 38, fam: 'mono', weight: 600, color: row.col, alpha: a });
      text(fmt(row.r.rps, row.r.rps < 10 ? 2 : 1), cols[1], y + 18, { size: 56, weight: 700, alpha: a });
      text(row.probe, cols[2], y + 12, { size: 32, color: C.ink, alpha: a, maxW: 420 });
      meter(cols[3], y - 14, 150, 24, row.r.app_cpu / 100, { color: row.col, alpha: a });
      text(`${fmt(row.r.app_cpu, row.r.app_cpu < 10 ? 1 : 0)}%`, cols[3] + 168, y + 10, { size: 38, weight: 600, alpha: a });
    });
  }

  // ---------- 5. A4 ----------
  function sA4(s) {
    const g0 = s.seg('a4_setup'), g1 = s.seg('a4_result'), g2 = s.seg('a4_ceiling');
    const A = D.a4;
    header('A4', 'sync vs async 打真的資料庫', ramp(s.t, 0, 0.6));
    conditions([`pool=${A.pool}`, `threadpool=${A.threadpool}`, `delay_ms=${A.delay_ms}`, 'constant(0)'], ramp(s.t, 0.3, 0.9));
    const xs = A.points.map(p => p.x);
    const sv = A.points.map(p => p.sync_rps), av = A.points.map(p => p.async_rps);
    const limit = A.points.map(p => Math.min(p.x, A.pool) / (A.delay_ms / 1000));
    const ra = ramp(g2.t, g2.at(0.0), g2.at(0.15));
    const ch = lineChart({
      x: 230, y: 230, w: 1220, h: 500, xs, xTitle: '併發（users，constant(0)）', yTitle: 'RPS',
      yMax: 1100, yTicks: [0, 250, 500, 750, 1000], alpha: ramp(g0.t, 0.2, 0.9),
      refs: [{ values: limit, color: C.asyncL, label: '連線池算出的上限', labelAt: 3, dy: -22, alpha: ra }],
      series: [
        { values: sv, color: C.sync, textColor: C.syncL, reveal: ramp(g1.t, g1.at(0.0), g1.at(0.4), linear), labelDy: i => (i === 0 ? -28 : 52), name: 'sync', nameDy: 0 },
        { values: av, color: C.async, textColor: C.asyncL, reveal: ramp(g1.t, g1.at(0.55), g1.at(0.78), linear), labelDy: i => (i === 0 ? 52 : -28), name: 'async', nameDy: 0 },
      ],
    });
    // 200、400 併發時 async 是 sync 的幾倍
    [[2, 0.80, 0.86], [3, 0.91, 0.97]].forEach(([i, a0, a1]) => {
      const la = ramp(g1.t, g1.at(a0), g1.at(a1));
      if (la <= 0) return;
      const p = A.points[i];
      const x = ch.px(i) - 60;
      line(x, ch.py(p.async_rps), x, ch.py(p.sync_rps), { color: C.ink2, lw: 3, alpha: la });
      text(`${(p.async_rps / p.sync_rps).toFixed(i === 2 ? 2 : 1)}×`, x - 16, (ch.py(p.async_rps) + ch.py(p.sync_rps)) / 2 + 14, { size: 40, weight: 700, align: 'right', alpha: la });
    });
    // 天花板：穩態 CPU
    const ca = ramp(g2.t, g2.at(0.45), g2.at(0.58));
    if (ca > 0) {
      const p = A.points[2];
      box(1500, 300, 360, 300, { fill: C.panel, stroke: C.async, lw: 2, alpha: ca });
      text(`async・${p.x} 併發`, 1680, 356, { size: 30, color: C.ink2, align: 'center', alpha: ca });
      text('穩態 CPU', 1680, 410, { size: 30, color: C.ink2, align: 'center', alpha: ca });
      text(`${fmt(p.async_cpu_steady)}%`, 1680, 494, { size: 72, weight: 700, color: C.asyncL, align: 'center', alpha: ca });
      meter(1540, 530, 280, 24, p.async_cpu_steady / 120, { color: C.async, mark: 100 / 120, alpha: ca });
      text('一顆核心', 1540 + 280 * 100 / 120, 590, { size: 24, color: C.muted, align: 'center', alpha: ca });
    }
  }

  // ---------- 6. A6 ----------
  function sA6(s) {
    const g1 = s.seg('a6_result'), g2 = s.seg('a6_why');
    const A = D.a6;
    header('A6', 'threadpool 調大，sync 追得上嗎？', ramp(s.t, 0, 0.6));
    conditions([`${A.users} users`, `pool=${A.pool}`, `delay_ms=${A.delay_ms}`], ramp(s.t, 0.3, 0.9));
    const xs = A.points.map(p => p.x);
    const fade = 1 - ramp(g2.t, 0, 0.6);
    if (fade > 0) {
      lineChart({
        x: 230, y: 230, w: 1300, h: 500, xs, xTitle: 'threadpool 大小（條）', yTitle: 'RPS', alpha: fade * ramp(g1.t, 0.2, 0.9),
        yMax: 600, yTicks: [0, 200, 400, 600],
        series: [
          { values: A.points.map(p => p.async_rps), color: C.async, textColor: C.asyncL, reveal: ramp(g1.t, g1.at(0.2), g1.at(0.3), linear), labelDy: -28, labelIdx: [0, 3], name: 'async', nameDy: -30 },
          { values: A.points.map(p => p.sync_rps), color: C.sync, textColor: C.syncL, reveal: ramp(g1.t, g1.at(0.3), g1.at(0.62), linear), labelDy: 52, name: 'sync', nameDy: 30 },
        ],
      });
      const lastP = A.points[A.points.length - 1];
      text(`threadpool ${lastP.x}：sync ${fmt(lastP.sync_rps)}・async ${fmt(lastP.async_rps)}`, 1440, 272, { size: 32, weight: 700, align: 'right', alpha: fade * ramp(g1.t, g1.at(0.62), g1.at(0.72)) });
      chip('預設 40', 230 + 70 + (1300 - 140) / 3, 660, { align: 'center', size: 26, alpha: fade * ramp(g1.t, 0.6, 1.2) });
    }
    // 為什麼打平
    const wa = ramp(g2.t, 0.4, 1.0);
    if (wa <= 0) return;
    const a1 = wa * ramp(g2.t, g2.at(0.0), g2.at(0.12));
    text('同時能等資料庫的請求', 160, 210, { size: 34, weight: 600, color: C.ink2, alpha: a1 });
    const bars = [
      { label: 'sync・threadpool 40', n: 40, col: C.sync, at: 0.05 },
      { label: 'async・連線池 100', n: A.pool, col: C.async, at: 0.1 },
      { label: 'sync・threadpool 160（連線池 100）', n: Math.min(160, A.pool), col: C.sync, at: 0.3 },
    ];
    bars.forEach((b, i) => {
      const a = wa * ramp(g2.t, g2.at(b.at), g2.at(b.at) + 0.5);
      const y = 260 + i * 78;
      box(160, y, 900 * (b.n / A.pool), 46, { r: 8, fill: b.col, alpha: a * 0.85 });
      text(`${b.n}`, 160 + 900 * (b.n / A.pool) + 16, y + 35, { size: 34, weight: 700, alpha: a });
      text(b.label, 1180, y + 35, { size: 30, color: C.ink2, alpha: a });
    });
    // 一顆核心的牆
    const ma = wa * ramp(g2.t, g2.at(0.5), g2.at(0.62));
    const last = A.points[A.points.length - 1];
    const aMin = Math.min(...A.points.map(p => p.async_cpu_steady)), aMax = Math.max(...A.points.map(p => p.async_cpu_steady));
    text('之後兩邊撞上同一面牆：一個 process 大約一顆核心', 160, 560, { size: 34, weight: 600, color: C.ink2, alpha: ma });
    const mx = 160, mw = 1000, sc = 120;
    meter(mx, 610, mw, 34, last.sync_cpu_steady / sc, { color: C.sync, mark: 100 / sc, alpha: ma * ramp(g2.t, g2.at(0.55), g2.at(0.62)) });
    text(`sync（threadpool ${last.x}）穩態 ${fmt(last.sync_cpu_steady)}%`, mx + mw + 30, 640, { size: 30, color: C.syncL, alpha: ma * ramp(g2.t, g2.at(0.55), g2.at(0.62)) });
    meter(mx, 690, mw, 34, aMax / sc, { color: C.async, mark: 100 / sc, alpha: ma * ramp(g2.t, g2.at(0.66), g2.at(0.73)) });
    text(`async 四輪穩態 ${fmt(aMin)}–${fmt(aMax)}%`, mx + mw + 30, 720, { size: 30, color: C.asyncL, alpha: ma * ramp(g2.t, g2.at(0.66), g2.at(0.73)) });
    text('100% = 一顆核心', mx + mw * 100 / sc, 780, { size: 26, color: C.muted, align: 'center', alpha: ma });
    text('還沒到 100% 就開始排隊 → 第 2 章', mx + mw + 30, 780, { size: 28, weight: 600, color: C.amber, alpha: ma * ramp(g2.t, g2.at(0.82), g2.at(0.9)) });
  }

  // ---------- 7. 帶回你的系統 ----------
  function sTake(s) {
    const g = s.seg('takeaway');
    header('', '帶回你的系統：值不值得改成 async？', ramp(g.t, 0, 0.6));
    const fa = ramp(g.t, g.at(0.02), g.at(0.14));
    box(260, 170, 1400, 130, { fill: C.panel, stroke: C.amber, lw: 3, alpha: fa });
    text('同時在等 I/O 的請求數 = 每秒請求數 × 每個請求等待的秒數', 960, 250, { size: 40, weight: 600, align: 'center', alpha: fa, maxW: 1340 });
    const br = [
      { at: 0.38, cond: '一兩百以內', act: '先調大 threadpool（最便宜）', col: C.sync },
      { at: 0.58, cond: '上千，或單次等待以秒計', act: '改成 async 才值得', col: C.async },
      { at: 0.78, cond: '單一 process CPU 接近一顆核心', act: '改寫沒用 → 第 2 章', col: C.red },
    ];
    br.forEach((b, i) => {
      const a = ramp(g.t, g.at(b.at), g.at(b.at) + 0.6);
      const x = 120 + i * 580;
      arrow(960, 310, x + 270, 390, { color: C.line2, lw: 3, alpha: a });
      box(x, 400, 540, 260, { fill: C.panel, stroke: b.col, lw: 3, alpha: a });
      VK.para(b.cond, x + 34, 470, { size: 36, weight: 600, maxW: 480, alpha: a });
      VK.para(b.act, x + 34, 590, { size: 32, color: C.ink2, maxW: 480, alpha: a });
    });
  }

  VK.start({
    scenes: [
      { segs: ['hook'], draw: sHook },
      { segs: ['sync_path', 'sync_queue'], draw: sSync },
      { segs: ['async_path', 'async_limit'], draw: sAsync },
      { segs: ['a3_block', 'a3_data'], draw: sA3 },
      { segs: ['a4_setup', 'a4_result', 'a4_ceiling'], draw: sA4 },
      { segs: ['a6_result', 'a6_why'], draw: sA6 },
      { segs: ['takeaway'], draw: sTake },
    ],
  });
})();
