/* 第 4 章：水平擴展。機制動畫是示意；數字一律取自 VK.DATA（videos/ch04/data.py）。
 * 版面：主要內容放在 y 150–860，只留字幕安全區（y ≥ 880）。 */
(() => {
  'use strict';
  const { C, text, box, circle, line, poly, arrow, chip, conditions, header, meter, ramp, lerp, clamp, fmt, linear, alpha, easeInOut } = VK;
  const D = VK.DATA;
  const illustr = (a = 1) => chip('示意動畫', 1856, 116, { align: 'right', size: 24, color: C.muted, border: C.line, bg: C.bg, alpha: a });
  const rng = (xs, d = 0) => {
    const lo = Math.min(...xs), hi = Math.max(...xs);
    return lo.toFixed(d) === hi.toFixed(d) ? lo.toFixed(d) : `${lo.toFixed(d)}–${hi.toFixed(d)}`;
  };
  const sec = ms => (ms >= 1000 ? `${fmt(ms / 1000)} s` : `${fmt(ms)} ms`);
  const RUNC = { fixed1: C.sync, hpa: C.violet, fixed4: C.green };
  const RUNN = { fixed1: '固定 1 Pod', hpa: 'HPA', fixed4: '固定 4 Pod' };

  // ---------- 0. 開場 ----------
  function sHook(s) {
    const g = s.seg('hook');
    header('', '第 4 章　加 Pod：吞吐量跟得上嗎？', ramp(g.t, 0, 0.6));
    const a1 = ramp(g.t, 0.2, 0.9);
    K8s.pod(200, 360, { w: 420, h: 190, name: 'limit 1 → 2 核', meter: { u: 1, label: 'CPU limit', color: C.async }, alpha: a1 });
    text('519 → 516 RPS', 410, 610, { size: 40, weight: 700, color: C.amber, align: 'center', alpha: a1 });
    text('加大單一 Pod：買不到吞吐量', 410, 660, { size: 28, color: C.red, align: 'center', alpha: a1 });
    const a2 = ramp(g.t, g.at(0.55), g.at(0.65));
    arrow(700, 455, 860, 455, { color: C.line2, lw: 4, alpha: a2 });
    const lay = K8s.podLayout(4, { x: 940, y: 250, w: 800, h: 420 }, { w: 360, h: 170, gap: 60 });
    lay.forEach((p, i) => {
      const a = ramp(g.t, g.at(0.58 + i * 0.07), g.at(0.64 + i * 0.07));
      K8s.pod(p.x, p.y, { w: p.w, h: p.h, name: `app-${i + 1}・1 worker`, alpha: a });
    });
  }

  // ---------- 1. C1：1 → 4 個 Pod ----------
  function sC1(s) {
    const g = s.seg('c1');
    const A = D.c1;
    header('C1', '1 → 4 個 Pod', ramp(g.t, 0, 0.6));
    conditions([`每個 Pod ${A.users_per_pod} users`, `delay_ms=${A.delay_ms}`, `pool ${A.pool}`, '1 worker・limit 1 核', '兩次平均'], ramp(g.t, 0.3, 0.9));
    const base = 640, top = 2100, sc = 430 / top, xs = [520, 860, 1200, 1540], bw = 170;
    const ax = ramp(g.t, 0.2, 0.8);
    for (const v of [0, 500, 1000, 1500, 2000]) {
      line(300, base - v * sc, 1700, base - v * sc, { color: C.line, lw: 2, alpha: ax });
      text(fmt(v), 286, base - v * sc + 9, { size: 24, color: C.muted, align: 'right', alpha: ax });
    }
    text('RPS', 300, base - top * sc - 16, { size: 26, color: C.muted, alpha: ax });
    const b1 = A.pods[0].rps;
    A.pods.forEach((P, i) => {
      const a = ramp(g.t, g.at(0.08 + i * 0.1), g.at(0.16 + i * 0.1));
      const x = xs[i], h = P.rps * sc * easeInOut(a);
      // 理想線性：虛線框
      box(x - bw / 2, base - b1 * P.n * sc, bw, b1 * P.n * sc, { r: 8, stroke: C.ink2, lw: 2, dash: [8, 6], alpha: a * 0.8 });
      box(x - bw / 2, base - h, bw, h, { r: 8, fill: C.async, alpha: 0.92 * Math.min(1, a * 3) });
      // 數字放在長條裡面：放在上方會被理想線性的虛線穿過
      text(fmt(P.rps), x, base - h + 46, { size: 36, weight: 700, color: C.ink, align: 'center', alpha: a * ramp(h, 50, 70) });
      for (let k = 0; k < P.n; k++) box(x - (P.n * 34 - 8) / 2 + k * 34, base + 18, 26, 26, { r: 5, fill: alpha(C.async, 0.3), stroke: C.async, lw: 2, alpha: a });
      text(`${P.n} 個 Pod`, x, base + 82, { size: 28, weight: 600, align: 'center', alpha: a });
      const ca = a * ramp(g.t, g.at(0.8), g.at(0.9));
      text(`PostgreSQL ${rng(P.db_cpu)}%`, x, base + 124, { size: 24, color: C.ink2, align: 'center', alpha: ca });
      text(`Locust ${rng(P.locust_cpu)}%`, x, base + 158, { size: 24, color: C.ink2, align: 'center', alpha: ca });
    });
    const la = ramp(g.t, g.at(0.35), g.at(0.45));
    text('虛線：1 個 Pod 的 RPS × Pod 數（理想線性）', 420, base - top * sc - 16, { size: 24, color: C.ink2, alpha: la });
    const ra = ramp(g.t, g.at(0.6), g.at(0.7));
    chip(`理想線性的 ${fmt(A.linear_pct)}%`, xs[3], 140, { size: 30, weight: 700, color: C.amber, border: C.amber, align: 'center', alpha: ra });
    text('CPU（100% = 1 核）', 100, base + 140, { size: 22, color: C.muted, alpha: ramp(g.t, g.at(0.8), g.at(0.9)) });
  }

  // ---------- 2. workers vs Pods ----------
  function sWorkers(s) {
    const g = s.seg('workers');
    const A = D.c1;
    const W4 = A.shapes.find(x => x.procs === 4);
    header('C1', 'uvicorn --workers 4　vs　4 個 Pod', ramp(g.t, 0, 0.6));
    conditions(['同樣 4 個 process', '同樣 4 核', '兩次平均'], ramp(g.t, 0.3, 0.9));
    const a1 = ramp(g.t, g.at(0.15), g.at(0.25));
    // 左：1 Pod × 4 workers
    K8s.pod(160, 200, { w: 640, h: 300, name: '1 個 Pod・limit 4 核', alpha: a1 });
    for (let k = 0; k < 4; k++) {
      box(190 + k * 150, 300, 130, 110, { r: 10, fill: alpha(C.async, 0.2), stroke: C.async, lw: 2, alpha: a1 });
      text(`worker ${k + 1}`, 255 + k * 150, 364, { size: 24, weight: 600, align: 'center', alpha: a1 });
    }
    // 右：4 Pods × 1 worker
    const a2 = ramp(g.t, g.at(0.25), g.at(0.35));
    for (let k = 0; k < 4; k++) {
      K8s.pod(1000 + (k % 2) * 400, 200 + Math.floor(k / 2) * 160, { w: 360, h: 140, name: `Pod ${k + 1}・1 worker`, alpha: a2 });
    }
    // RPS 長條
    const ba = ramp(g.t, g.at(0.45), g.at(0.6));
    const sc = 620 / 2100;
    [[W4.workers_rps, 160, '1 Pod × 4 workers'], [W4.pods_rps, 1000, '4 Pods × 1 worker']].forEach(([v, x, name]) => {
      text(name, x, 590, { size: 28, color: C.ink2, alpha: ba });
      box(x, 615, v * sc * ba, 64, { r: 8, fill: C.async, alpha: Math.min(1, ba * 3) });
      text(`${fmt(v)} RPS`, x + v * sc * ba + 18, 660, { size: 40, weight: 700, color: C.asyncL, alpha: ba });
    });
    const na = ramp(g.t, g.at(0.72), g.at(0.82));
    text(`同一個設定重跑：1 Pod × 4 workers 兩次是 ${W4.workers_runs.map(v => fmt(v)).join(' 與 ')}`, 960, 780, { size: 30, color: C.amber, align: 'center', alpha: na });
  }

  // ---------- 3. 卡住時：K8s 只看得到 Pod ----------
  function sStuck(s) {
    const g = s.seg('stuck');
    const A = D.c1;
    const SW = A.stuck.find(x => x.shape === 'workers'), SP = A.stuck.find(x => x.shape === 'pods');
    header('C1', '一起卡住時：K8s 只看得到 Pod', ramp(g.t, 0, 0.6));
    conditions([`${A.stuck_users} users 打 sync-sleep`, '+1 個 /healthz 探針', '2 個 process', `${A.stuck_s} s`], ramp(g.t, 0.3, 0.9));
    illustr(ramp(g.t, 0.3, 0.9) * (1 - ramp(g.t, g.at(0.9), g.at(0.95))));
    const stuck = g.t > g.at(0.2);
    const panel = (x0, title, a) => {
      box(x0, 170, 880, 520, { r: 18, fill: C.panel2, stroke: C.line, lw: 2, alpha: a });
      text(title, x0 + 30, 220, { size: 30, weight: 700, alpha: a });
    };
    const a1 = ramp(g.t, g.at(0.02), g.at(0.12));
    const a2 = ramp(g.t, g.at(0.55), g.at(0.65));
    panel(60, '1 個 Pod × 2 workers', a1);
    panel(980, '2 個 Pod × 1 worker', a2);
    // 左
    if (a1 > 0) {
      const svcOpt = { w: 230, name: 'app', alpha: a1, endpoints: [{ label: 'Pod', on: !stuck }] };
      const svc = K8s.service(300, 330, svcOpt);
      const pod = K8s.pod(620, 280, { w: 290, h: 300, name: 'Pod', state: stuck ? 'notready' : 'ready', alpha: a1 });
      for (let k = 0; k < 2; k++) {
        box(645, 360 + k * 80, 240, 64, { r: 10, fill: stuck ? alpha(C.red, 0.18) : alpha(C.async, 0.2), stroke: stuck ? C.red : C.async, lw: 2, alpha: a1 });
        text(stuck ? `worker ${k + 1}　卡住` : `worker ${k + 1}`, 765, 402 + k * 80, { size: 24, weight: 600, color: stuck ? C.red : C.ink, align: 'center', alpha: a1 });
      }
      const us = K8s.users(150, 300, 560, 3, { alpha: a1, label: 'users' });
      const tS = g.at(0.2);
      us.forEach((u, i) => {
        // i = 0：早就建立的 keep-alive 連線，NotReady 後仍連在 Pod 上，只是請求卡住；其他人是新連線，被拒絕
        if (i === 0 || !stuck) K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, pod.l], g.t, { T: 2, travel: 0.6, phase: i * 0.3, color: C.amber, alpha: a1, stuck: i === 0 ? tS : undefined, lineColor: i === 0 && stuck ? alpha(C.amber, 0.6) : undefined });
        else K8s.refused([[u[0] + 16, u[1]], [svc.l[0] - 16, svc.l[1]]], g.t, { T: 1.8, travel: 0.6, phase: i * 0.3, alpha: a1 });
      });
      K8s.service(300, 330, svcOpt);
      const la = a1 * ramp(g.t, g.at(0.25), g.at(0.32));
      if (stuck) text('整個 Pod 被拿出名單', 490, 632, { size: 28, weight: 700, color: C.red, align: 'center', alpha: la });
      if (stuck) text('只擋新連線；早就連上的還在，請求卡住', 490, 670, { size: 22, color: C.muted, align: 'center', alpha: la });
    }
    // 右
    if (a2 > 0) {
      const svcOpt = { w: 230, name: 'app', alpha: a2, endpoints: [{ label: 'Pod 1', on: false }, { label: 'Pod 2', on: true }] };
      const svc = K8s.service(1220, 310, svcOpt);
      const p1 = K8s.pod(1540, 250, { w: 290, h: 150, name: 'Pod 1', state: 'notready', status: 'NotReady（卡住）', alpha: a2 });
      const p2 = K8s.pod(1540, 450, { w: 290, h: 150, name: 'Pod 2', state: 'ready', alpha: a2 });
      const us = K8s.users(1070, 300, 560, 3, { alpha: a2, label: 'users' });
      us.forEach((u, i) => K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, i === 0 ? p1.l : p2.l], g.t, { T: 2, travel: 0.6, phase: i * 0.3, color: C.amber, alpha: a2, stuck: i === 0 ? 0 : undefined, lineColor: i === 0 ? alpha(C.amber, 0.6) : undefined }));
      K8s.service(1220, 310, svcOpt);
      text('新連線落到另一個 Pod', 1410, 632, { size: 28, weight: 700, color: C.green, align: 'center', alpha: a2 });
      text('卡住那個 Pod 上的舊連線不會搬過來', 1410, 670, { size: 22, color: C.muted, align: 'center', alpha: a2 });
    }
    // 數字
    const n1 = ramp(g.t, g.at(0.4), g.at(0.5)), n2 = ramp(g.t, g.at(0.82), g.at(0.9));
    text('沒有 Ready Pod 的時間', 100, 760, { size: 26, color: C.muted, alpha: n1 });
    text(`${fmt(SW.no_ready_pct)}%`, 100, 838, { size: 64, weight: 700, color: C.red, alpha: n1 });
    text(`/healthz 成功 ${SW.healthz_ok} / ${SW.healthz_sent}`, 330, 830, { size: 28, color: C.ink2, alpha: n1 });
    text('沒有 Ready Pod 的時間', 1020, 760, { size: 26, color: C.muted, alpha: n2 });
    text(`${fmt(SP.no_ready_pct)}%`, 1020, 838, { size: 64, weight: 700, color: C.green, alpha: n2 });
    text(`/healthz 成功 ${SP.healthz_ok} / ${SP.healthz_sent}`, 1250, 830, { size: 28, color: C.ink2, alpha: n2 });
  }

  // ---------- 4. 連線預算 ----------
  function sBudget(s) {
    const g = s.seg('budget');
    const O = D.c1.overflow;
    header('C1', 'Pod 一多，先撞到連線預算', ramp(g.t, 0, 0.6));
    conditions([`${O.pods} Pod`, `pool ${O.pool}`, `max_connections ${O.max_connections}`], ramp(g.t, 0.3, 0.9));
    const fa = ramp(g.t, g.at(0.1), g.at(0.2));
    text(`${O.pods} × 1 worker × 2 engine × (${O.pool} + 0) = ${O.need} > ${O.max_connections}`, 960, 200, { size: 40, weight: 700, color: C.red, align: 'center', alpha: fa });
    const per = O.need / O.pods;
    const fill = ramp(g.t, g.at(0.3), g.at(0.5), linear);
    const db = K8s.store(1240, 250, 600, 506, {
      name: 'PostgreSQL', sub: `max_connections ${O.max_connections}（每格 5 條）`, alpha: fa,
      slots: { used: Math.min(O.pg_max, O.ready * per * fill), total: O.max_connections, per: 5, cols: 10, color: C.async },
    });
    const crash = g.t > g.at(0.52);
    for (let i = 0; i < O.pods; i++) {
      const last = i === O.pods - 1;
      const y = 250 + i * 132;
      const p = K8s.pod(200, y, {
        w: 400, h: 120, name: last ? `Pod 4・0 條` : `Pod ${i + 1}・${fmt(per)} 條`,
        state: last ? (crash ? 'crash' : 'starting') : 'ready', restarts: last && crash ? Math.min(3, Math.floor(ramp(g.t, g.at(0.55), g.at(0.8), linear) * 3)) : 0,
        alpha: fa,
      });
      if (!last) line(p.r[0], p.r[1], db.l[0], p.r[1], { color: C.async, lw: 3, alpha: fa * fill });
      else if (crash) {
        arrow(p.r[0], p.r[1], db.l[0] - 10, p.r[1], { color: C.red, lw: 3, dash: [8, 6], alpha: fa });
        text('too many clients already', (p.r[0] + db.l[0]) / 2, p.r[1] - 14, { size: 24, weight: 600, color: C.red, align: 'center', alpha: fa });
      }
    }
    const ca = ramp(g.t, g.at(0.75), g.at(0.85));
    chip(`Ready ${O.ready} / ${O.pods}`, 200, 800, { size: 30, weight: 700, color: C.amber, border: C.amber, alpha: ca });
    chip(`${fmt(O.failures)} 失敗`, 440, 800, { size: 30, weight: 700, color: C.green, border: C.green, alpha: ca });
    chip(`${fmt(O.rps)} RPS（4 個 Pod 時 ${fmt(D.c1.pods[3].rps)}）`, 640, 800, { size: 30, weight: 600, color: C.ink, border: C.line2, alpha: ca });
  }

  // ---------- 5. PgBouncer ----------
  function sBouncer(s) {
    const g1 = s.seg('bouncer_short'), g2 = s.seg('bouncer_held');
    const B = D.c2;
    const held = s.t >= g2.start - g1.start;
    header('C2', held ? 'PgBouncer 解不掉的：真的被佔住的連線' : 'PgBouncer：交易進行中才借連線', ramp(s.t, 0, 0.6));
    conditions([`${B.pods} Pod`, `${B.users} users`, held ? `每個交易佔住 ${B.held_ms} ms` : '交易很短（delay_ms=0）'], ramp(s.t, 0.3, 0.9));
    illustr(ramp(s.t, 0.3, 0.9));
    const a = ramp(g1.t, g1.at(0.05), g1.at(0.15));
    // Pods
    const pods = [];
    for (let i = 0; i < B.pods; i++) pods.push(K8s.pod(120, 190 + i * 130, { w: 280, h: 118, name: `Pod ${i + 1}`, alpha: a }));
    const PB = { x: 760, y: 190, w: 320, h: 508 };
    box(PB.x, PB.y, PB.w, PB.h, { r: 18, fill: C.panel, stroke: C.pink, lw: 3, alpha: a });
    text('PgBouncer', PB.x + PB.w / 2, PB.y + 46, { size: 32, weight: 700, align: 'center', alpha: a });
    text('transaction pooling', PB.x + PB.w / 2, PB.y + 82, { size: 22, color: C.muted, align: 'center', alpha: a });
    const db = K8s.store(1460, 190, 380, 508, { name: 'PostgreSQL', sub: `server 連線 ${B.server_conns} 條`, alpha: a });
    // client 連線：每個 Pod 畫 8 條代表 40 條
    pods.forEach((p, i) => {
      for (let k = 0; k < 8; k++) line(p.r[0], p.y + 14 + k * 10, PB.x, PB.y + 120 + i * 80 + k * 8, { color: alpha(C.ink2, 0.25), lw: 1.5, alpha: a });
    });
    text(`client 連線 ${B.short_pg_direct} 條`, 580, 190, { size: 26, color: C.ink2, align: 'center', alpha: a });
    // server 連線
    const n = B.server_conns, y0 = PB.y + 120, dy = (PB.h - 150) / (n - 1);
    for (let k = 0; k < n; k++) {
      const y = y0 + k * dy;
      line(PB.x + PB.w, y, db.l[0], y, { color: alpha(C.teal, 0.6), lw: 2, alpha: a });
      if (!held) {
        const ph = ((s.t * 2.4 + K8s.hash(k) * 3) % 1);
        circle(lerp(PB.x + PB.w, db.l[0], ph < 0.5 ? ph * 2 : 2 - ph * 2), y, 6, { fill: ph < 0.5 ? C.amber : C.green, alpha: a });
      } else {
        // 被佔住 100 ms（放慢）：整條線大部分時間是佔用中
        const cyc = (s.t * 0.35 + K8s.hash(k)) % 1;
        const busy = cyc < 0.85;
        box(PB.x + PB.w + 6, y - 6, (db.l[0] - PB.x - PB.w - 12) * (busy ? cyc / 0.85 : 0), 12, { r: 4, fill: alpha(C.amber, 0.85), alpha: a * (busy ? 1 : 0) });
      }
    }
    // PgBouncer 裡排隊的 client
    const qa = held ? ramp(g2.t, g2.at(0.05), g2.at(0.2)) : 0;
    if (qa > 0) {
      const nq = Math.round(qa * 40);
      for (let k = 0; k < nq; k++) circle(PB.x + 40 + (k % 8) * 32, PB.y + 140 + Math.floor(k / 8) * 34, 9, { fill: C.amber, alpha: a });
      text(`client 在排隊（平均 ${fmt(B.held_waiting)} 個）`, PB.x + PB.w / 2, PB.y + PB.h - 30, { size: 22, color: C.amber, align: 'center', alpha: qa });
    }
    // 數字
    if (!held) {
      const na = ramp(g1.t, g1.at(0.5), g1.at(0.6));
      text(`直連　${fmt(B.short_direct)} RPS・PostgreSQL ${B.short_pg_direct} 條`, 120, 760, { size: 32, color: C.ink2, alpha: na });
      text(`PgBouncer　${fmt(B.short_bouncer)} RPS・PostgreSQL ${B.short_pg_bouncer} 條`, 120, 816, { size: 32, weight: 700, color: C.green, alpha: na });
    } else {
      const f = ramp(g2.t, g2.at(0.2), g2.at(0.3)), r = ramp(g2.t, g2.at(0.42), g2.at(0.52)), c = ramp(g2.t, g2.at(0.55), g2.at(0.65));
      text(`${B.server_conns} 條 ÷ ${B.held_ms / 1000} 秒 = 每秒最多 ${fmt(B.server_conns / (B.held_ms / 1000))} 個交易`, 120, 760, { size: 32, weight: 600, alpha: f });
      text(`實測 ${fmt(B.held_bouncer)} RPS・p95 ${rng(B.held_bouncer_p95.map(v => v / 1000), 1)} s`, 120, 816, { size: 34, weight: 700, color: C.red, alpha: r });
      text(`直連 ${fmt(B.held_direct)} RPS`, 1240, 760, { size: 30, color: C.ink2, alpha: c });
      text(`PgBouncer server ${B.server_big} 條：${fmt(B.held_big)} RPS`, 1240, 816, { size: 30, color: C.ink2, alpha: c });
    }
  }

  // ---------- 6. C3：階梯流量 ----------
  const T_END = () => D.c3.steps.length * D.c3.step_s;
  function sC3(s) {
    const g0 = s.seg('c3_setup'), g1 = s.seg('c3_result');
    const A = D.c3;
    header('C3', '同一份階梯流量，三種設定', ramp(s.t, 0, 0.6));
    conditions([`每階 ${A.step_s} s`, 'wait 1–3 s', `pool ${A.pool}`, `PgBouncer server ${A.server_conns}`], ramp(s.t, 0.3, 0.9));
    const X0 = 230, W = 1180, tx = t => X0 + (t / T_END()) * W;
    const a = ramp(g0.t, 0.2, 0.8);
    // users 階梯
    const sy = 170, sh = 70, umax = Math.max(...A.steps);
    A.steps.forEach((u, i) => {
      const x0 = tx(i * A.step_s), x1 = tx((i + 1) * A.step_s), h = Math.max(4, (u / umax) * sh);
      box(x0, sy + sh - h, x1 - x0 - 2, h, { r: 2, fill: alpha(C.ink2, 0.25), alpha: a });
      text(fmt(u), (x0 + x1) / 2, sy - 8, { size: 24, color: C.ink2, align: 'center', alpha: a });
    });
    text('users', X0 - 20, sy + sh - 10, { size: 22, color: C.muted, align: 'right', alpha: a });
    // RPS 面板
    const py = 290, ph = 380, rmax = 1600, yv = v => py + ph - (v / rmax) * ph;
    for (const v of [0, 400, 800, 1200, 1600]) {
      line(X0, yv(v), X0 + W, yv(v), { color: C.line, lw: 1.5, alpha: a });
      text(fmt(v), X0 - 12, yv(v) + 8, { size: 20, color: C.muted, align: 'right', alpha: a });
    }
    text('成功 RPS（每秒）', X0, py - 14, { size: 24, color: C.muted, alpha: a });
    // Ready Pod 面板
    const ry = 720, rh = 110, ryv = v => ry + rh - (v / 4) * rh;
    line(X0, ryv(0), X0 + W, ryv(0), { color: C.line2, lw: 1.5, alpha: a });
    line(X0, ryv(4), X0 + W, ryv(4), { color: C.line, lw: 1.5, alpha: a });
    text('4', X0 - 12, ryv(4) + 8, { size: 20, color: C.muted, align: 'right', alpha: a });
    text('0', X0 - 12, ryv(0) + 8, { size: 20, color: C.muted, align: 'right', alpha: a });
    text('Ready 的 Pod', X0, ry - 12, { size: 24, color: C.muted, alpha: a });
    for (let i = 0; i <= A.steps.length; i++) text(`${i * A.step_s}s`, tx(i * A.step_s), ry + rh + 30, { size: 20, color: C.muted, align: 'center', alpha: a });
    // 圖例
    A.runs.forEach((r, i) => {
      const la = ramp(g0.t, g0.at(0.45 + i * 0.12), g0.at(0.52 + i * 0.12));
      box(1450, 300 + i * 44, 28, 8, { r: 3, fill: RUNC[r.id], alpha: la });
      text(RUNN[r.id] + (r.id === 'hpa' ? '（目標 CPU 60%）' : ''), 1490, 310 + i * 44, { size: 26, color: C.ink, alpha: la });
    });
    // 線
    const reveal = T_END() * ramp(g1.t, 0, g1.at(0.4), linear);
    if (reveal > 0) {
      for (const r of A.runs) {
        const pts = [], rp = [];
        r.t.forEach((t, k) => { if (t <= reveal) pts.push([tx(t), yv(Math.min(rmax, r.ok[k]))]); });
        poly(pts, { color: RUNC[r.id], lw: 2.5 });
        r.ready_t.forEach((t, k) => { if (t <= reveal) rp.push([tx(t), ryv(r.ready[k]) + (r.id === 'fixed1' ? 3 : r.id === 'hpa' ? 0 : -3)]); });
        poly(rp, { color: RUNC[r.id], lw: 3 });
      }
    }
    // 3,000 users 的數字
    const last = A.steps.length - 1;
    const ca = ramp(g1.t, g1.at(0.42), g1.at(0.5));
    if (ca > 0) {
      box(tx(last * A.step_s + A.step_s / 2), py, tx(T_END()) - tx(last * A.step_s + A.step_s / 2), ph, { r: 0, fill: alpha(C.amber, 0.08), alpha: ca });
      text(`${fmt(A.steps[last])} users（後半段）`, 1450, 470, { size: 26, color: C.amber, alpha: ca });
    }
    const at = [0.5, 0.65, 0.8];
    A.runs.forEach((r, i) => {
      const st = r.steps[last];
      const ra = ramp(g1.t, g1.at(at[i]), g1.at(at[i] + 0.08));
      const y = 530 + i * 100;
      text(RUNN[r.id], 1450, y, { size: 26, color: RUNC[r.id], weight: 600, alpha: ra });
      text(`${fmt(st.ok_rps)} RPS・p95 ${sec(st.p95_ms)}` + (r.failures_last === 0 ? '・0 失敗' : ''), 1450, y + 42, { size: 28, weight: 700, color: C.ink, alpha: ra });
    });
  }

  // ---------- 7. 新 Pod 分不到流量 ----------
  function sConn(s) {
    const g = s.seg('c3_conn');
    const H = D.c3.hpa, PR = D.c3.probes;
    header('C3', 'HPA 加了 Pod，連線卻留在舊 Pod', ramp(g.t, 0, 0.6));
    illustr(ramp(g.t, 0.3, 0.9));
    const tNew = g.at(0.06), tReady = g.at(0.14), tUsers = g.at(0.88);
    const hasNew = g.t >= tNew, ready = g.t >= tReady, newUsers = g.t >= tUsers;
    const svcOpt = { w: 250, name: 'app', endpoints: [{ label: '舊 Pod', on: true }, ...(ready ? [{ label: '新 Pod', on: true }] : [])] };
    const svc = K8s.service(520, 300, svcOpt);
    const newU = ramp(g.t, tUsers, tUsers + 0.6);
    const newCpu = newUsers ? lerp(0.02, H.new_cpu / 100, ramp(g.t, tUsers + 0.4, tUsers + 1.6)) : 0.02;
    const oldPod = K8s.pod(1180, 190, { w: 420, h: 190, name: '舊 Pod', meter: { u: 0.9, label: 'CPU', color: C.red } });
    const newPod = K8s.pod(1180, 470, {
      w: 420, h: 190, name: '新 Pod', state: ready ? 'ready' : 'starting', alpha: hasNew ? ramp(g.t, tNew, tNew + 0.4) : 0,
      meter: { u: newCpu, label: 'CPU', color: newCpu > 0.1 ? C.amber : C.dim },
    });
    const us = K8s.users(200, 200, 600, 7);
    us.forEach((u, i) => K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, oldPod.l], g.t, { T: 2.4, travel: 0.7, phase: i * 0.21, color: C.amber, lineColor: alpha(C.ink2, 0.45) }));
    if (newU > 0) {
      for (let i = 0; i < 2; i++) {
        const u = [330, 250 + i * 70];
        circle(u[0], u[1], 14, { fill: C.green, alpha: newU });
        K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, newPod.l], g.t, { T: 2.4, travel: 0.7, phase: i * 0.3, color: C.green, lineColor: alpha(C.green, 0.5), alpha: newU, from: tUsers });
      }
    }
    K8s.service(520, 300, svcOpt);
    if (hasNew) K8s.hpa(1180, 140, { current: 1, desired: 2, alpha: ramp(g.t, tNew - 0.4, tNew) });
    const ka = ramp(g.t, g.at(0.3), g.at(0.4));
    text('Service 只在建立連線時挑 Pod', 120, 680, { size: 30, weight: 700, color: C.amber, alpha: ka });
    text('已經連上的 keep-alive 連線不會搬家', 120, 722, { size: 28, color: C.ink2, alpha: ka });
    // 重現：conn_probe
    const pa = ramp(g.t, g.at(0.55), g.at(0.65));
    const P0 = PR[0];
    box(120, 752, 940, 106, { r: 14, fill: C.panel, stroke: C.line2, lw: 2, alpha: pa });
    text(`另外重現（conn_probe）：${fmt(P0.users)} users 時加第 2 個 Pod，t ${fmt(P0.t_from)}–${fmt(P0.t_to)} s，兩個攻擊位置都一樣`, 144, 788, { size: 22, color: C.muted, alpha: pa });
    const same = PR.every(p => p.old.every(v => v === P0.old[0]) && p.new.every(v => v === P0.new[0]));
    text(same ? `舊 Pod ${fmt(P0.old[0])} 條　　新 Pod ${fmt(P0.new[0])} 條` : '（兩次數字不同，見 README）', 144, 836, { size: 34, weight: 700, color: C.amber, alpha: pa });
    // 時間軸（C3 hpa 那輪實測）
    const ta = ramp(g.t, g.at(0.14), g.at(0.24));
    const marks = [[H.created, '建立'], [H.ready, 'Ready'], [H.active, 'CPU > 10%']];
    const X0 = 1180, W = 640, tmin = H.created - 3, tmax = H.active + 4, tx = t => X0 + ((t - tmin) / (tmax - tmin)) * W;
    text('C3 hpa 那輪的新 Pod（實測）', X0, 736, { size: 22, color: C.muted, alpha: ta });
    line(X0, 790, X0 + W, 790, { color: C.line2, lw: 3, alpha: ta });
    marks.forEach(([t, name], i) => {
      const ma = i < 2 ? ta : ramp(g.t, g.at(0.8), g.at(0.88));
      circle(tx(t), 790, 9, { fill: i === 2 ? C.amber : C.ink2, alpha: ma });
      text(`${name} ${fmt(t)} s`, tx(t), i === 1 ? 830 : 772, { size: 22, color: C.ink2, align: i === 1 ? 'left' : 'right', alpha: ma });
    });
    const wa = ramp(g.t, g.at(0.8), g.at(0.88));
    text(`Ready 後 ${fmt(H.active - H.ready)} 秒，新 users 連進來才有負載`, X0 + W, 860, { size: 22, weight: 700, color: C.amber, align: 'right', alpha: wa });
  }

  // ---------- 8. HPA 看平均 ----------
  function sAvg(s) {
    const g = s.seg('c3_avg');
    const H = D.c3.hpa;
    const tolPct = H.target * (1 + H.tolerance);
    header('C3', '兩個 Pod 一忙一閒，平均把它蓋掉', ramp(g.t, 0, 0.6));
    conditions(['2,000 users 那一階後半段', `HPA 目標 CPU ${H.target}%`, `最多 ${H.max_replicas} 個 Pod`], ramp(g.t, 0.3, 0.9));
    const a1 = ramp(g.t, g.at(0.03), g.at(0.1)), a2 = ramp(g.t, g.at(0.12), g.at(0.19));
    const bar = (y, name, v, col, a) => {
      text(name, 120, y + 30, { size: 30, weight: 600, alpha: a });
      box(320, y, 700, 44, { r: 10, fill: C.panel2, stroke: C.line2, lw: 2, alpha: a });
      box(320, y, 700 * clamp(v / 100) * a, 44, { r: 10, fill: col, alpha: Math.min(1, a * 3) });
      text(`${fmt(v)}%`, 1040, y + 34, { size: 38, weight: 700, color: col, alpha: a });
    };
    bar(170, '舊 Pod', H.old_cpu, C.red, a1);
    bar(240, '新 Pod', H.new_cpu, C.amber, a2);
    const sa = ramp(g.t, g.at(0.26), g.at(0.34));
    text('HPA 看到', 120, 340, { size: 30, weight: 600, color: C.violet, alpha: sa });
    box(320 + 700 * H.seen[0] / 100, 310, 700 * (H.seen[1] - H.seen[0]) / 100, 44, { r: 8, fill: alpha(C.violet, 0.6), stroke: C.violet, lw: 2, alpha: sa });
    text(`${fmt(H.seen[0])}–${fmt(H.seen[1])}%`, 1040, 344, { size: 38, weight: 700, color: C.violet, alpha: sa });
    const tgA = ramp(g.t, g.at(0.2), g.at(0.28));
    line(320 + 700 * H.target / 100, 160, 320 + 700 * H.target / 100, 370, { color: C.ink, lw: 3, dash: [8, 6], alpha: tgA });
    text(`目標 ${H.target}%`, 320 + 700 * H.target / 100, 150, { size: 24, color: C.ink, align: 'center', alpha: tgA });
    const na = ramp(g.t, g.at(0.42), g.at(0.5));
    chip('看不出舊的那個已經滿了', 1240, 316, { size: 30, weight: 700, color: C.violet, border: C.violet, alpha: na });
    // 下方：時間序列
    const ta = ramp(g.t, g.at(0.08), g.at(0.16));
    const t0 = 240, t1 = T_END(), X0 = 160, W = 1600, Y0 = 470, Hh = 290;
    const tx = t => X0 + ((t - t0) / (t1 - t0)) * W, yv = v => Y0 + Hh - (Math.min(120, v) / 120) * Hh;
    text('紅：舊 Pod　橘：新 Pod（docker stats）　紫：HPA 看到的（metrics-server）', X0, 420, { size: 22, color: C.muted, alpha: ta });
    line(X0, yv(0), X0 + W, yv(0), { color: C.line2, lw: 1.5, alpha: ta });
    line(X0, yv(H.target), X0 + W, yv(H.target), { color: C.ink2, lw: 1.5, dash: [6, 6], alpha: ta });
    text(`${H.target}%`, X0 - 10, yv(H.target) + 7, { size: 20, color: C.muted, align: 'right', alpha: ta });
    text('100%', X0 - 10, yv(100) + 7, { size: 20, color: C.muted, align: 'right', alpha: ta });
    box(tx(H.seen_from), Y0, tx(360) - tx(H.seen_from), Hh, { r: 0, fill: alpha(C.violet, 0.08), alpha: sa });
    for (const [vals, col, tt] of [[H.cpu_old, C.red, H.cpu_t], [H.cpu_new, C.amber, H.cpu_t], [H.hpa_pct, C.violet, H.hpa_t]]) {
      const pts = [];
      tt.forEach((t, k) => { if (t >= t0 && vals[k] !== null) pts.push([tx(t), yv(vals[k])]); });
      poly(pts, { color: col, lw: col === C.violet ? 3.5 : 2.5, alpha: ta });
    }
    for (const t of [270, 360, 450]) text(`${t}s`, tx(t), Y0 + Hh + 28, { size: 20, color: C.muted, align: 'center', alpha: ta });
    text('2,000 users', (tx(270) + tx(360)) / 2, Y0 - 8, { size: 22, color: C.muted, align: 'center', alpha: ta });
    text('3,000 users', (tx(360) + tx(450)) / 2, Y0 - 8, { size: 22, color: C.muted, align: 'center', alpha: ta });
    // 更早：超過容忍度卻沒擴
    const oa = ramp(g.t, g.at(0.62), g.at(0.7));
    line(X0, yv(tolPct), X0 + W, yv(tolPct), { color: C.violet, lw: 1.5, dash: [3, 5], alpha: oa });
    text(`${fmt(tolPct)}%`, X0 + W + 10, yv(tolPct) + 7, { size: 20, color: C.violet, alpha: oa });
    H.over_tol.forEach(r => circle(tx(r.t), yv(r.pct), 10, { stroke: C.violet, lw: 3, fill: C.bg, alpha: oa }));
    text(`已有 ${H.over_tol[0].current} 個 Pod 時看到 ${H.over_tol.map(r => fmt(r.pct) + '%').join('、')}，超過 ${fmt(tolPct)}%（目標 × 1.1）也沒擴：原因未查明`, X0, 856, { size: 26, weight: 700, color: C.violet, alpha: oa });
  }

  // ---------- 9. 攻擊端 ----------
  function sAttacker(s) {
    const g = s.seg('attacker');
    header('C3', '第一次跑：1 個 Pod 和 4 個 Pod 一樣快', ramp(g.t, 0, 0.6));
    const a = ramp(g.t, g.at(0.05), g.at(0.15));
    [[1, 420], [4, 700]].forEach(([n, x]) => {
      box(x, 300, 160, 360, { r: 10, fill: n === 1 ? C.sync : C.green, alpha: a * 0.85 });
      text(`${n} 個 Pod`, x + 80, 700, { size: 30, weight: 600, align: 'center', alpha: a });
    });
    line(380, 300, 900, 300, { color: C.amber, lw: 3, dash: [8, 6], alpha: a });
    text('一樣高', 640, 280, { size: 30, weight: 700, color: C.amber, align: 'center', alpha: a });
    const b = ramp(g.t, g.at(0.4), g.at(0.5));
    box(1120, 300, 520, 300, { r: 18, fill: C.panel, stroke: C.red, lw: 3, alpha: b });
    text('Locust（攻擊端）', 1380, 360, { size: 34, weight: 700, align: 'center', alpha: b });
    chip('DNS 查詢卡住', 1180, 430, { size: 28, color: C.red, border: C.red, alpha: b });
    chip('本機 port 用完', 1180, 500, { size: 28, color: C.red, border: C.red, alpha: b });
    const c = ramp(g.t, g.at(0.7), g.at(0.8));
    text('第 0 章：吞吐量不隨資源改變時，先檢查攻擊端', 960, 790, { size: 34, weight: 700, color: C.amber, align: 'center', alpha: c });
  }

  // ---------- 10. 結尾 ----------
  function sEnding(s) {
    const g = s.seg('ending');
    header('', '整門課的順序', ramp(g.t, 0, 0.6));
    const steps = [
      ['1　先量', 'Locust、docker stats、kubectl；先確認攻擊端不是瓶頸', C.async],
      ['2　判斷瓶頸', 'CPU、連線池、連線預算、負載平衡', C.amber],
      ['3　決定旋鈕', 'process 數、pool、PgBouncer、minReplicas', C.green],
    ];
    steps.forEach(([t, sub, col], i) => {
      const a = ramp(g.t, g.at(0.04 + i * 0.12), g.at(0.12 + i * 0.12));
      const x = 120 + i * 590;
      box(x, 220, 520, 260, { r: 18, fill: C.panel, stroke: col, lw: 3, alpha: a });
      text(t, x + 36, 300, { size: 44, weight: 700, color: col, alpha: a });
      VK.para(sub, x + 36, 370, { size: 26, color: C.ink2, maxW: 456, alpha: a });
      if (i < 2) arrow(x + 530, 350, x + 580, 350, { color: C.line2, lw: 4, alpha: a });
    });
    const na = ramp(g.t, g.at(0.6), g.at(0.7));
    box(260, 600, 1400, 170, { r: 18, fill: C.panel2, stroke: C.line2, lw: 2, alpha: na });
    text('第 5 章　還沒量的', 300, 664, { size: 34, weight: 700, alpha: na });
    text('連線池內部的借出數・event loop lag・PgBouncer 排隊・雲端環境', 300, 726, { size: 30, color: C.ink2, alpha: na });
  }

  VK.start({
    scenes: [
      { segs: ['hook'], draw: sHook },
      { segs: ['c1'], draw: sC1 },
      { segs: ['workers'], draw: sWorkers },
      { segs: ['stuck'], draw: sStuck },
      { segs: ['budget'], draw: sBudget },
      { segs: ['bouncer_short', 'bouncer_held'], draw: sBouncer },
      { segs: ['c3_setup', 'c3_result'], draw: sC3 },
      { segs: ['c3_conn'], draw: sConn },
      { segs: ['c3_avg'], draw: sAvg },
      { segs: ['attacker'], draw: sAttacker },
      { segs: ['ending'], draw: sEnding },
    ],
  });
})();
