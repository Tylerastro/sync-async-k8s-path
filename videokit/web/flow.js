/* 「一個請求在靶機裡怎麼走」的示意圖：client → threadpool 或 event loop → 連線池 → PostgreSQL。
 * 由 VK.simulate 的結果驅動；所有時間都是放慢的示意時間，畫面上不顯示任何實測數字。
 *
 *   Flow.syncSteps({...})   def 端點：借 thread → 借連線 → 等 DB → 轉物件 → 還連線 → 還 thread
 *   Flow.asyncSteps({...})  async def：event loop 跑一小段 → await 借連線 → 等 DB → 排隊等 event loop 轉物件 → 還連線
 *   Flow.draw(sim, t, opt)  畫出整張圖
 */
(function () {
  'use strict';
  const { C, text, box, circle, line, ring, chip, lerp, clamp, hash, alpha } = VK;

  const G = {
    client: { x: 170, top: 215, bot: 770 },
    srv: { x: 330, y: 158, w: 1180, h: 690 },
    entry: [360, 495],
    tp: { x: 600, w: 250, cy: 495, gap: 68 },
    loop: { x: 735, y: 495, r: 78 },
    pool: { x: 1110, w: 250, cy: 495, gap: 56 },
    poolQ: { x: 1080, y: 800 },
    db: { x: 1590, y: 310, w: 260, h: 370 },
    park: { x: 560, y: 225, w: 380, h: 110 },
  };

  const syncSteps = o => () => [
    { go: 'in', d: o.travel || 0.7 },
    { acq: 'tp' },
    { acq: 'pool' },
    { go: 'db', d: o.D },
    { go: 'cpu', d: o.cpu },
    { rel: 'pool' },
    { rel: 'tp' },
    { go: 'out', d: o.travel || 0.7 },
  ];

  const asyncSteps = o => () => [
    { go: 'in', d: o.travel || 0.7 },
    { acq: 'loop' }, { go: 'cpu1', d: o.cpu1 }, { rel: 'loop' },
    { acq: 'pool' },
    { go: 'db', d: o.D },
    { acq: 'loop' }, { go: 'cpu2', d: o.cpu2 }, { rel: 'loop' },
    { rel: 'pool' },
    { go: 'out', d: o.travel || 0.7 },
  ];

  const laneY = (blk, n, k) => blk.cy + (k - (n - 1) / 2) * blk.gap;

  function clientY(i, n) {
    return n <= 1 ? (G.client.top + G.client.bot) / 2 : lerp(G.client.top, G.client.bot, i / (n - 1));
  }

  function queuePos(x0, y0, idx, spacing = 34, perRow = 8) {
    const row = Math.floor(idx / perRow);
    return [x0 - (idx - row * perRow) * spacing, y0 + row * 38];
  }

  // opt: { mode: 'sync'|'async', T, P, color, a, db: true/false, labels: {tp, loop, pool}, park: bool, freeHint: 0..1 }
  function draw(sim, t, opt) {
    const a = opt.a === undefined ? 1 : opt.a;
    if (a <= 0) return;
    const mode = opt.mode, T = opt.T || 0, P = opt.P || 0;
    const col = opt.color || (mode === 'sync' ? C.sync : C.async);
    const colL = mode === 'sync' ? C.syncL : C.asyncL;
    const n = sim.users.length;

    // 伺服器框
    box(G.srv.x, G.srv.y, G.srv.w, G.srv.h, { fill: C.panel2, stroke: C.line2, lw: 2, alpha: a });
    text(opt.srvLabel || '靶機・1 個 uvicorn worker', G.srv.x + 24, G.srv.y + 44, { size: 28, color: C.muted, alpha: a });

    // clients
    for (let i = 0; i < n; i++) {
      const on = t >= (sim.users[i].start || 0) - 0.3;
      const u = sim.users[i];
      circle(G.client.x, clientY(i, n), 15, { fill: u.kind === 'probe' ? C.pink : u.kind === 'block' ? C.red : C.ink2, alpha: a * (on ? 1 : 0.18) });
    }
    text('users', G.client.x, G.client.top - 40, { size: 28, color: C.muted, align: 'center', alpha: a });

    const phaseOf = r => { const i = sim.phaseAt(r, t); return i < 0 ? null : r.phases[i]; };

    // threadpool（sync）或 event loop（async）
    if (mode === 'sync') {
      const L = G.tp;
      text(opt.labels?.tp || 'threadpool', L.x + L.w / 2, laneY(L, T, 0) - 76, { size: 34, weight: 600, color: colL, align: 'center', alpha: a });
      if (opt.labels?.tpSub) text(opt.labels.tpSub, L.x + L.w / 2, laneY(L, T, 0) - 40, { size: 26, color: C.muted, align: 'center', alpha: a });
      for (let k = 0; k < T; k++) {
        const y = laneY(L, T, k);
        const r = sim.occupant('tp', k, t);
        box(L.x, y - 25, L.w, 50, { r: 10, fill: r ? alpha(C.sync, 0.22) : C.panel, stroke: r ? C.sync : C.line2, lw: 2, alpha: a });
        if (r) {
          const ph = phaseOf(r);
          const st = !ph ? '' : ph.p === 'db' ? '等 DB' : ph.p === 'q' ? '等連線' : ph.p === 'cpu' ? '轉物件' : '';
          text(st, L.x + L.w - 16, y + 9, { size: 26, color: C.syncL, align: 'right', alpha: a });
        }
      }
      const busy = sim.inUse('tp', t), q = sim.queueLen('tp', t);
      text(`使用中 ${busy}/${T}`, L.x + L.w / 2, laneY(L, T, T - 1) + 64, { size: 28, color: C.ink2, align: 'center', alpha: a });
      if (q > 0) text(`排隊 ${q}`, L.x - 40, G.tp.cy - 44, { size: 28, color: C.amber, align: 'right', alpha: a });
    } else {
      const L = G.loop;
      const occ = sim.occupant('loop', 0, t);
      const ph = occ ? phaseOf(occ) : null;
      const blocked = ph && ph.p === 'block';
      const ringCol = blocked ? C.red : col;
      circle(L.x, L.y, L.r, { fill: occ ? alpha(ringCol, 0.22) : C.panel, stroke: ringCol, lw: 4, alpha: a });
      // 轉動的刻度：event loop 在跑；被卡住時停住
      if (!blocked) {
        const ang = t * 2.4;
        VK.ctx.save(); VK.ctx.globalAlpha *= a;
        VK.ctx.strokeStyle = ringCol; VK.ctx.lineWidth = 6; VK.ctx.lineCap = 'round';
        VK.ctx.beginPath(); VK.ctx.arc(L.x, L.y, L.r + 14, ang, ang + 0.9); VK.ctx.stroke();
        VK.ctx.restore();
      }
      text(opt.labels?.loop || 'event loop', L.x, L.y - L.r - 58, { size: 34, weight: 600, color: blocked ? C.red : colL, align: 'center', alpha: a });
      text(blocked ? (opt.labels?.blocked || 'time.sleep()：卡住') : (opt.labels?.loopSub || '1 條，一次跑一段'), L.x, L.y - L.r - 22, { size: 26, color: blocked ? C.red : C.muted, align: 'center', alpha: a });
      const q = sim.queueLen('loop', t);
      if (q > 0) text(`排隊 ${q}`, L.x - L.r - 30, L.y - 50, { size: 28, color: C.amber, align: 'right', alpha: a });
      if (opt.loopMeter) {
        const u = sim.busy('loop', t, 2.0);
        VK.meter(L.x - 110, L.y + L.r + 36, 220, 22, u, { color: u > 0.9 ? C.red : col, alpha: a });
        text(`忙碌 ${Math.round(u * 100)}%`, L.x, L.y + L.r + 96, { size: 28, color: C.ink2, align: 'center', alpha: a });
      }
    }

    // await 中（asyncio.sleep）的停車區
    if (opt.park) {
      box(G.park.x, G.park.y, G.park.w, G.park.h, { r: 14, stroke: C.line2, lw: 2, dash: [8, 8], alpha: a });
      text(opt.labels?.park || 'await asyncio.sleep(1)', G.park.x + G.park.w + 18, G.park.y + 64, { size: 26, color: C.muted, alpha: a });
    }

    // 連線池與資料庫
    if (opt.db !== false) {
      const L = G.pool;
      text(opt.labels?.pool || '連線池', L.x + L.w / 2, laneY(L, P, 0) - 70, { size: 34, weight: 600, color: C.teal, align: 'center', alpha: a });
      if (opt.labels?.poolSub) text(opt.labels.poolSub, L.x + L.w / 2, laneY(L, P, 0) - 34, { size: 26, color: C.muted, align: 'center', alpha: a });
      box(G.db.x, G.db.y, G.db.w, G.db.h, { fill: C.panel, stroke: C.line2, lw: 2, alpha: a });
      text('PostgreSQL', G.db.x + G.db.w / 2, G.db.y + 56, { size: 32, weight: 600, align: 'center', alpha: a });
      text(opt.labels?.dbSub || 'pg_sleep 佔住連線', G.db.x + G.db.w / 2, G.db.y + 100, { size: 24, color: C.muted, align: 'center', alpha: a });
      for (let k = 0; k < P; k++) {
        const y = laneY(L, P, k);
        const r = sim.occupant('pool', k, t);
        line(L.x + L.w, y, G.db.x, lerp(G.db.y + 140, G.db.y + G.db.h - 30, P === 1 ? 0.5 : k / (P - 1)), { color: r ? C.teal : C.line, lw: 2, alpha: a * (r ? 0.9 : 0.6) });
        box(L.x, y - 21, L.w, 42, { r: 9, fill: r ? alpha(C.teal, 0.2) : C.panel, stroke: r ? C.teal : C.line2, lw: 2, dash: r ? null : [6, 6], alpha: a });
        if (r) {
          const ph = phaseOf(r);
          if (ph && ph.p === 'db') ring(L.x + L.w - 30, y, 13, (t - ph.t0) / (ph.t1 - ph.t0), { color: C.teal, lw: 5, track: C.line2, alpha: a });
          else if (ph) text(mode === 'sync' ? '轉物件' : ph.p === 'q' ? '等 event loop' : ph.p.startsWith('cpu') ? '轉物件' : '', L.x + L.w - 14, y + 9, { size: 22, color: C.ink2, align: 'right', alpha: a });
        } else if (opt.freeHint) {
          text('空著', L.x + L.w - 16, y + 9, { size: 24, color: C.green, align: 'right', alpha: a * opt.freeHint });
        }
      }
      const busy = sim.inUse('pool', t);
      text(`使用中 ${busy}/${P}`, L.x + L.w / 2, laneY(L, P, P - 1) + 58, { size: 28, color: C.ink2, align: 'center', alpha: a });
      const pq = mode === 'async' ? sim.queueLen('pool', t) : 0;
      if (pq > 0) text(`等連線 ${pq}`, G.poolQ.x + 28, G.poolQ.y + 10, { size: 28, color: C.amber, align: 'left', alpha: a });
    }

    // sync：thread 被佔著等 DB 的那條虛線
    if (mode === 'sync' && opt.db !== false) {
      for (let k = 0; k < T; k++) {
        const r = sim.occupant('tp', k, t);
        if (!r) continue;
        const ph = phaseOf(r);
        if (!ph || ph.held.pool === undefined) continue;
        line(G.tp.x + G.tp.w, laneY(G.tp, T, k), G.pool.x, laneY(G.pool, P, ph.held.pool), { color: C.sync, lw: 2, dash: [6, 8], alpha: a * 0.8 });
      }
    }

    // 請求
    const pos = (ph, r, tt, qi, u) => {
      const cy = clientY(r.user, n);
      const held = ph.held || {};
      switch (ph.p) {
        case 'in': return [lerp(G.client.x + 24, G.entry[0], u), lerp(cy, G.entry[1], u)];
        case 'out': return [lerp(G.entry[0], G.client.x + 24, u), lerp(G.entry[1], cy, u)];
        case 'q':
          if (ph.res === 'tp') return queuePos(G.tp.x - 34, G.tp.cy, qi);
          if (ph.res === 'loop') return queuePos(G.loop.x - G.loop.r - 32, G.loop.y, qi, 32, 6);
          if (mode === 'sync') return [G.tp.x + 34, laneY(G.tp, T, held.tp)];
          return queuePos(G.poolQ.x, G.poolQ.y, qi, 32, 12);
        case 'db': return [G.pool.x + 34, laneY(G.pool, P, held.pool)];
        case 'sleep': return [G.park.x + 30 + hash(r.id * 3 + 1) * (G.park.w - 60), G.park.y + 30 + hash(r.id * 5 + 2) * (G.park.h - 60)];
        default: // cpu / cpu1 / cpu2 / block
          if (mode === 'sync') return [G.tp.x + 34, laneY(G.tp, T, held.tp)];
          return [G.loop.x, G.loop.y];
      }
    };
    for (const d of sim.place(t, pos)) {
      const kind = sim.users[d.r.user].kind;
      const c = kind === 'probe' ? C.pink : kind === 'block' ? C.red : col;
      const big = d.ph.p === 'cpu1' || d.ph.p === 'cpu2' || d.ph.p === 'block';
      circle(d.x, d.y, big ? 15 : 12, { fill: c, glow: c, blur: 12, alpha: a });
    }
  }

  window.Flow = { G, syncSteps, asyncSteps, draw, laneY, clientY };
})();
