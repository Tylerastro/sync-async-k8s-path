/* 第 3 章：搬上 Kubernetes。機制動畫是示意；數字一律取自 VK.DATA（videos/ch03/data.py）。
 * 版面：主要內容放在 y 150–860，只留字幕安全區（y ≥ 880）。 */
(() => {
  'use strict';
  const { C, text, textW, box, circle, line, poly, arrow, chip, conditions, header, meter, ramp, lerp, clamp, fmt, linear, alpha, easeInOut } = VK;
  const D = VK.DATA;
  const illustr = (a = 1) => chip('示意動畫', 1856, 116, { align: 'right', size: 24, color: C.muted, border: C.line, bg: C.bg, alpha: a });
  const pct = v => `${fmt(v)}%`;
  const rng = (xs, d = 0) => {
    const lo = Math.min(...xs), hi = Math.max(...xs);
    return lo.toFixed(d) === hi.toFixed(d) ? lo.toFixed(d) : `${lo.toFixed(d)}–${hi.toFixed(d)}`;
  };

  // ---------- 1. 開場 + Pod / Deployment / Service ----------
  const CL = {
    users: { x: 170, y0: 300, y1: 780 },
    svc: { x: 470, y: 420, w: 290 },
    dep: { x: 900, y: 200, w: 520, h: 650 },
    pods: [{ x: 960, y: 300 }, { x: 960, y: 520 }],
    podW: 400, podH: 150,
    db: { x: 1540, y: 400, w: 300, h: 220 },
  };
  function sObjects(s) {
    const g0 = s.seg('hook'), g1 = s.seg('objects');
    // 開場：第 2 章的問題 → compose 容器變成 Pod
    const qa = g0.on ? 1 - ramp(g0.t, g0.at(0.5), g0.at(0.65)) : 0;
    if (qa > 0) {
      text('第 2 章最後的問題', 960, 300, { size: 34, color: C.muted, align: 'center', alpha: qa * ramp(g0.t, 0.2, 0.8) });
      text('那開多個 worker 不就好了？', 960, 400, { size: 64, weight: 700, align: 'center', alpha: qa * ramp(g0.t, 0.2, 0.8) });
    }
    const m = easeInOut(ramp(s.t, g0.at(0.55), g0.at(0.95)));  // 0 = compose 容器，1 = Pod
    const ca = ramp(g0.t, g0.at(0.5), g0.at(0.6));
    header(m > 0.5 ? 'K8s' : '', m > 0.5 ? '同一台靶機，搬上 Kubernetes' : '', ramp(m, 0.5, 1));
    const P0 = CL.pods[0];
    const px = lerp(760, P0.x, m), py = lerp(560, P0.y, m);
    if (m < 0.5) {
      const a = ca * (1 - ramp(m, 0.3, 0.5));
      box(px, py, CL.podW, CL.podH, { r: 12, fill: C.panel, stroke: C.ink2, lw: 3, alpha: a });
      text('compose', px + 18, py + 34, { size: 22, color: C.muted, alpha: a });
      text('app 容器・1 個 uvicorn worker', px + 18, py + 74, { size: 28, weight: 600, alpha: a, maxW: CL.podW - 36 });
      return;
    }
    const k = ramp(m, 0.5, 1);
    // 物件依旁白亮起：Pod → Deployment → Service
    const onPod = g1.on ? ramp(g1.t, g1.at(0.0), g1.at(0.08)) * (1 - ramp(g1.t, g1.at(0.3), g1.at(0.36))) : 0;
    const onDep = g1.on ? ramp(g1.t, g1.at(0.33), g1.at(0.4)) * (1 - ramp(g1.t, g1.at(0.64), g1.at(0.7))) : 0;
    const onSvc = g1.on ? ramp(g1.t, g1.at(0.67), g1.at(0.74)) : 0;
    const showSvc = g1.on ? ramp(g1.t, g1.at(0.6), g1.at(0.7)) : 0;
    const pod2 = g1.on ? ramp(g1.t, g1.at(0.42), g1.at(0.52)) : 0;
    const depA = k * (g1.on ? 1 : ramp(m, 0.7, 1));
    K8s.deployment(CL.dep.x, CL.dep.y, CL.dep.w, CL.dep.h, { replicas: pod2 > 0.5 ? 2 : 1, alpha: depA });
    if (onDep > 0) {
      box(CL.dep.x, CL.dep.y, CL.dep.w, CL.dep.h, { r: 22, stroke: C.amber, lw: 4, alpha: onDep });
      text('要幾個一樣的 Pod・少了會補・負責換版', CL.dep.x + CL.dep.w / 2, CL.dep.y + CL.dep.h - 30, { size: 26, color: C.amber, align: 'center', alpha: onDep });
    }
    const pods = [
      K8s.pod(px, py, { w: CL.podW, h: CL.podH, name: 'app-7d9f…', highlight: onPod > 0.5, alpha: k }),
      K8s.pod(CL.pods[1].x, CL.pods[1].y, { w: CL.podW, h: CL.podH, name: 'app-4kq2…', state: pod2 < 1 ? 'starting' : 'ready', alpha: pod2, highlight: onPod > 0.5 }),
    ];
    if (onPod > 0) text('Pod：一個靶機容器', CL.dep.x + CL.dep.w / 2, CL.dep.y + CL.dep.h - 30, { size: 26, color: C.amber, align: 'center', alpha: onPod });
    const db = K8s.store(CL.db.x, CL.db.y, CL.db.w, CL.db.h, { name: 'PostgreSQL', sub: 'Pod（db）', alpha: k });
    for (const p of pods) if (p.y === py ? k : pod2) line(p.r[0], p.r[1], db.l[0], db.l[1], { color: C.line2, lw: 2, alpha: p.y === py ? k : pod2 });
    // Service 與 users
    const svcOpt = {
      w: CL.svc.w, name: 'app', alpha: showSvc,
      endpoints: [{ label: 'app-7d9f…', on: true }, ...(pod2 >= 1 ? [{ label: 'app-4kq2…', on: true }] : [])],
    };
    const svc = K8s.service(CL.svc.x, CL.svc.y, svcOpt);
    const ua = showSvc;
    const us = K8s.users(CL.users.x, CL.users.y0, CL.users.y1, 6, { alpha: ua });
    if (ua > 0) {
      us.forEach((u, i) => {
        const p = pods[pod2 >= 1 ? i % 2 : 0];
        const path = [[u[0] + 16, u[1]], svc.l, svc.r, p.l];
        K8s.conn(path, s.t, { T: 2.2, travel: 0.7, hold: 0.15, phase: i * 0.17, alpha: ua, color: C.amber });
      });
      K8s.service(CL.svc.x, CL.svc.y, svcOpt);
    }
    if (onSvc > 0) {
      box(CL.svc.x, CL.svc.y, CL.svc.w, svc.h, { r: 18, stroke: C.amber, lw: 4, alpha: onSvc });
      text('固定名稱・新連線分給 Ready 的 Pod', CL.svc.x + CL.svc.w / 2, CL.svc.y + svc.h + 44, { size: 26, color: C.amber, align: 'center', alpha: onSvc });
    }
  }

  // ---------- 2. B1 ----------
  function sB1(s) {
    const g = s.seg('b1');
    const B = D.b1;
    header('B1', '搬家的成本：compose vs K8s', ramp(g.t, 0, 0.6));
    conditions([`${B.users} users`, `delay_ms=${B.delay_ms}`, `pool ${B.pool}`, '1 個 worker', '每輪 30 s'], ramp(g.t, 0.3, 0.9));
    const order = B.order.filter(id => id.includes('async')).map(id => B.runs.find(r => r.id === id));
    const base = 800, scale = 560 / 600, bw = 230, gap = 110, x0 = 260;
    for (const v of [0, 200, 400, 600]) {
      line(200, base - v * scale, 1420, base - v * scale, { color: C.line, lw: 2, alpha: ramp(g.t, 0.2, 0.8) });
      text(fmt(v), 186, base - v * scale + 9, { size: 24, color: C.muted, align: 'right', alpha: ramp(g.t, 0.2, 0.8) });
    }
    text('async RPS・依執行順序', 200, 210, { size: 26, color: C.muted, alpha: ramp(g.t, 0.2, 0.8) });
    order.forEach((r, i) => {
      const a = ramp(g.t, g.at(0.08 + i * 0.12), g.at(0.14 + i * 0.12));
      const x = x0 + i * (bw + gap), h = r.rps * scale * easeInOut(a);
      const col = r.platform === 'k8s' ? C.violet : C.ink2;
      box(x, base - h, bw, h, { r: 8, fill: col, alpha: 0.85 * Math.min(1, a * 3) });
      text(fmt(r.rps), x + bw / 2, base - h - 16, { size: 40, weight: 700, align: 'center', alpha: a });
      text(`${r.platform === 'k8s' ? 'K8s' : 'compose'}・第 ${r.rep} 次`, x + bw / 2, base + 40, { size: 28, color: r.platform === 'k8s' ? C.violet : C.ink2, align: 'center', alpha: a });
    });
    // 右欄：平均差 vs 重跑差
    const ra = ramp(g.t, g.at(0.62), g.at(0.72));
    if (ra > 0) {
      const ca = B.runs.filter(r => r.platform === 'compose' && r.mode === 'async').map(r => r.rps);
      const ka = B.runs.filter(r => r.platform === 'k8s' && r.mode === 'async').map(r => r.rps);
      const diff = (B.avg.k8s_async / B.avg.compose_async - 1) * 100;
      const bx = 1480, by = 260;
      box(bx, by, 380, 440, { fill: C.panel, stroke: C.line2, lw: 2, alpha: ra });
      text('兩次平均', bx + 24, by + 50, { size: 26, color: C.muted, alpha: ra });
      text(`${fmt(B.avg.compose_async)} → ${fmt(B.avg.k8s_async)}`, bx + 24, by + 104, { size: 40, weight: 700, alpha: ra });
      text(`K8s ${diff >= 0 ? '+' : '−'}${fmt(Math.abs(diff))}%`, bx + 24, by + 148, { size: 28, color: C.violet, alpha: ra });
      const rb = ramp(g.t, g.at(0.78), g.at(0.88));
      text('同平台重跑一次', bx + 24, by + 230, { size: 26, color: C.muted, alpha: rb });
      text(`compose 差 ${fmt(Math.abs(ca[0] - ca[1]))}`, bx + 24, by + 280, { size: 32, weight: 600, alpha: rb });
      text(`K8s 差 ${fmt(Math.abs(ka[0] - ka[1]))}`, bx + 24, by + 326, { size: 32, weight: 600, color: C.violet, alpha: rb });
      text('分不出搬家成本與雜訊', bx + 24, by + 400, { size: 28, weight: 600, color: C.amber, alpha: rb });
    }
  }

  // ---------- 3. B2 機制：CFS 配額 ----------
  function sB2mech(s) {
    const g = s.seg('b2_mech');
    header('B2', 'CPU limit 是配額，不是核心數', ramp(g.t, 0, 0.6));
    illustr(ramp(g.t, 0.3, 0.9));
    const P = D.b2.period_ms, NP = 4;
    const X0 = 420, W = 1360, pw = W / NP;
    const rows = [
      { lim: 0.5, y: 300, run: [86, 90, 82, 88] },
      { lim: 1, y: 500, run: [74, 80, 77, 78] },
      { lim: 2, y: 700, run: [76, 79, 75, 80] },
    ];
    const ax = ramp(g.t, 0.2, 0.8);
    for (let i = 0; i <= NP; i++) {
      line(X0 + i * pw, 230, X0 + i * pw, 790, { color: C.line, lw: 2, alpha: ax });
      text(`${i * P} ms`, X0 + i * pw, 830, { size: 24, color: C.muted, align: 'center', alpha: ax });
    }
    const head = ramp(g.t, g.at(0.12), g.at(0.9), linear) * NP * P;  // 播放頭（ms）
    rows.forEach((r, ri) => {
      const ra = ramp(g.t, g.at(0.0 + ri * 0.06), g.at(0.08 + ri * 0.06));
      const quota = r.lim * P;
      text(`limit ${r.lim} 核`, 64, r.y + 20, { size: 36, weight: 700, alpha: ra });
      text(`每 ${P} ms 最多 ${fmt(quota)} ms`, 64, r.y + 64, { size: 24, color: C.muted, alpha: ra });
      box(X0, r.y - 30, W, 100, { r: 8, fill: C.panel2, alpha: ra });
      for (let p = 0; p < NP; p++) {
        const p0 = p * P;
        if (head <= p0) break;
        const want = r.run[p], used = Math.min(want, quota), upTo = Math.min(head - p0, P);
        const runW = Math.min(used, upTo) / P * pw;
        if (runW > 0) box(X0 + p * pw, r.y - 22, runW, 84, { r: 6, fill: C.async, alpha: ra });
        if (want > quota && upTo > quota) {
          const tw = (Math.min(upTo, P) - quota) / P * pw;
          box(X0 + p * pw + quota / P * pw, r.y - 22, tw, 84, { r: 6, fill: alpha(C.red, 0.35), stroke: C.red, lw: 2, alpha: ra });
          if (upTo >= P * 0.9) text('節流', X0 + p * pw + (quota + P) / 2 / P * pw, r.y + 30, { size: 28, weight: 700, color: C.red, align: 'center', alpha: ra });
        }
      }
      if (quota < P) for (let p = 0; p < NP; p++) line(X0 + p * pw + quota / P * pw, r.y - 40, X0 + p * pw + quota / P * pw, r.y + 80, { color: C.amber, lw: 3, dash: [8, 6], alpha: ra });
    });
    const la = ramp(g.t, g.at(0.15), g.at(0.25));
    chip('藍：process 在跑　紅：還有工作，但配額用完、被暫停', X0, 186, { size: 24, color: C.ink2, alpha: la });
  }

  // ---------- 4. B2 結果 ----------
  function sB2(s) {
    const g = s.seg('b2_result');
    const B = D.b2;
    const L1 = B.limits[1], L2 = B.limits[2];
    header('B2', `limit ${L1.limit} → ${L2.limit} 核，RPS 不動`, ramp(g.t, 0, 0.6));
    conditions([`${B.users} users`, `delay_ms=${B.delay_ms}`, `pool ${B.pool}`, '1 個 worker', '兩次平均'], ramp(g.t, 0.3, 0.9));
    const base = 590, scale = 360 / 600, xs = [560, 1060, 1560], bw = 150;
    const ax = ramp(g.t, 0.2, 0.8);
    for (const v of [0, 200, 400, 600]) {
      line(330, base - v * scale, 1800, base - v * scale, { color: C.line, lw: 2, alpha: ax });
      text(fmt(v), 316, base - v * scale + 9, { size: 24, color: C.muted, align: 'right', alpha: ax });
    }
    text('RPS', 330, base - 600 * scale - 22, { size: 26, color: C.muted, alpha: ax });
    text('被節流的週期', 64, 752, { size: 26, color: C.muted, alpha: ax });
    text('實際用掉的 CPU', 64, 820, { size: 26, color: C.muted, alpha: ax });
    B.limits.forEach((L, i) => {
      const a = ramp(g.t, g.at(0.05 + i * 0.1), g.at(0.12 + i * 0.1));
      const x = xs[i];
      const bars = [[L.async_rps, C.async, C.asyncL, 'async'], [L.sync_rps, C.sync, C.syncL, 'sync']];
      bars.forEach(([v, col, tc, name], j) => {
        const bx = x - bw - 8 + j * (bw + 16), h = v * scale * easeInOut(a);
        box(bx, base - h, bw, h, { r: 8, fill: col, alpha: 0.9 * Math.min(1, a * 3) });
        text(fmt(v), bx + bw / 2, base - h - 14, { size: 36, weight: 700, color: tc, align: 'center', alpha: a });
        text(name, bx + bw / 2, base + 32, { size: 24, color: tc, align: 'center', alpha: a });
      });
      text(`limit ${L.limit} 核`, x, base + 84, { size: 34, weight: 700, align: 'center', alpha: a });
      const thr = L.async_throttled.concat(L.sync_throttled);
      const hot = Math.max(...thr) > 50;
      text(`async ${rng(L.async_throttled)}%・sync ${rng(L.sync_throttled)}%`, x, 752, { size: 28, weight: 600, color: hot ? C.red : C.ink2, align: 'center', alpha: a });
      text(`async ${rng(L.async_cores, 2)} 核`, x, 810, { size: 26, weight: 600, color: C.asyncL, align: 'center', alpha: a });
      text(`sync ${rng(L.sync_cores, 2)} 核`, x, 846, { size: 26, weight: 600, color: C.syncL, align: 'center', alpha: a });
    });
    // 旁白重點
    const h1 = ramp(g.t, g.at(0.2), g.at(0.3)) * (1 - ramp(g.t, g.at(0.52), g.at(0.58)));
    if (h1 > 0) box(xs[0] - 230, 714, 460, 54, { r: 10, stroke: C.red, lw: 3, alpha: h1 });
    const h2 = ramp(g.t, g.at(0.55), g.at(0.65));
    if (h2 > 0) {
      box(xs[1] - 230, 776, 960, 84, { r: 10, stroke: C.amber, lw: 3, alpha: h2 });
      text(`${fmt(L1.async_rps)} → ${fmt(L2.async_rps)}`, (xs[1] + xs[2]) / 2, 168, { size: 40, weight: 700, color: C.amber, align: 'center', alpha: h2 });
    }
    const h3 = ramp(g.t, g.at(0.8), g.at(0.9));
    text('加大單一 Pod 的 limit，買不到吞吐量', (xs[1] + xs[2]) / 2, 212, { size: 30, weight: 600, color: C.amber, align: 'center', alpha: h3 });
  }

  // ---------- 5. B3 機制：readiness / liveness ----------
  function sB3mech(s) {
    const g = s.seg('b3_mech');
    header('B3', '兩種 probe，各管一件事', ramp(g.t, 0, 0.6));
    illustr(ramp(g.t, 0.3, 0.9));
    const readyFail = ramp(g.t, g.at(0.1), g.at(0.18));
    const liveFail = ramp(g.t, g.at(0.6), g.at(0.66));
    const restartAt = g.at(0.72), restarted = g.t > restartAt;
    const backUp = g.t > restartAt + 1.6;
    const ready = !(readyFail > 0.5) || backUp;
    const state = restarted && !backUp ? 'starting' : readyFail > 0.5 && !backUp ? 'notready' : 'ready';
    const svcOpt = { w: 290, name: 'app', endpoints: [{ label: 'app-7d9f…', on: ready }] };
    const svc = K8s.service(470, 360, svcOpt);
    const pod = K8s.pod(980, 330, {
      w: 420, h: 170, name: 'app-7d9f…', state, restarts: restarted ? 1 : 0,
      probes: { ready: ready, live: !(liveFail > 0.5) || restarted },
    });
    // kubelet 定期打兩個端點
    box(1540, 330, 300, 170, { r: 16, fill: C.panel, stroke: C.line2, lw: 2 });
    text('kubelet', 1690, 380, { size: 30, weight: 600, align: 'center' });
    text('readiness → /readyz', 1690, 430, { size: 22, color: C.ink2, align: 'center' });
    text('liveness → /healthz', 1690, 466, { size: 22, color: C.ink2, align: 'center' });
    for (let i = 0; i < 2; i++) {
      const y = 390 + i * 60, ph = ((g.t * 0.8 + i * 0.5) % 1);
      line(1540, y, 1400, y, { color: C.line2, lw: 2, dash: [6, 6] });
      if (ph < 0.5) circle(lerp(1540, 1400, ph * 2), y, 7, { fill: C.ink2 });
    }
    const us = K8s.users(170, 320, 700, 5);
    us.forEach((u, i) => {
      if (ready) K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, pod.l], g.t, { T: 2, travel: 0.6, phase: i * 0.2, color: C.amber });
      else K8s.refused([[u[0] + 16, u[1]], [svc.l[0] - 16, svc.l[1]]], g.t, { T: 1.8, travel: 0.6, phase: i * 0.2 });
    });
    K8s.service(470, 360, svcOpt);
    // 說明
    const a1 = ramp(g.t, g.at(0.12), g.at(0.2)) * (1 - ramp(g.t, g.at(0.55), g.at(0.6)));
    const a2 = ramp(g.t, g.at(0.62), g.at(0.7));
    const cap = (s1, s2, col, a) => {
      if (a <= 0) return;
      box(470, 650, 1370, 150, { r: 16, fill: C.panel, stroke: col, lw: 3, alpha: a });
      text(s1, 510, 712, { size: 36, weight: 700, color: col, alpha: a });
      text(s2, 510, 764, { size: 28, color: C.ink2, alpha: a });
    };
    cap('readiness 失敗 → 拿出 Service 名單', '不再分到新連線；容器照跑、不重啟', C.amber, a1);
    cap('liveness 失敗 → kubelet 重啟容器', '排隊中的請求跟著被切斷', C.red, a2);
  }

  // ---------- 6. B3 結果 ----------
  function sB3(s) {
    const g = s.seg('b3_result');
    const B = D.b3;
    header('B3', 'event loop 卡住時，重啟救不了', ramp(g.t, 0, 0.6));
    conditions([`${B.users} users 打 time.sleep(${fmt(B.sleep_s)})`, '1 Pod・limit 1 核', `${B.duration_s} s`], ramp(g.t, 0.3, 0.9));
    const X0 = 250, W = 1080, tx = t => X0 + (t / B.duration_s) * W;
    const reveal = B.duration_s * ramp(g.t, g.at(0.1), g.at(0.55), linear);
    const rows = [B.runs.find(r => r.liveness), B.runs.find(r => !r.liveness)];
    rows.forEach((r, i) => {
      const y = 230 + i * 300, a = ramp(g.t, 0.3 + i * 0.2, 0.9 + i * 0.2);
      text(r.liveness ? 'readiness + liveness' : '只有 readiness', X0, y - 14, { size: 30, weight: 600, alpha: a });
      // Ready 帶
      text('Ready', X0 - 16, y + 34, { size: 22, color: C.muted, align: 'right', alpha: a });
      box(X0, y + 12, W, 30, { r: 4, fill: C.panel2, alpha: a });
      for (let k = 0; k < r.ready_t.length - 1; k++) {
        const t0 = Math.max(0, r.ready_t[k]), t1 = Math.min(reveal, r.ready_t[k + 1]);
        if (t1 <= t0) continue;
        box(tx(t0), y + 12, tx(t1) - tx(t0) + 0.5, 30, { r: 0, fill: r.ready[k] > 0 ? C.green : alpha(C.red, 0.55), alpha: a });
      }
      // 每秒成功數
      const by = y + 200, sc = 120 / 12;
      text('每秒成功', X0 - 16, by - 50, { size: 22, color: C.muted, align: 'right', alpha: a });
      line(X0, by, X0 + W, by, { color: C.line2, lw: 2, alpha: a });
      r.t.forEach((t, k) => {
        if (t > reveal || r.ok[k] <= 0) return;
        box(tx(t) - 3, by - r.ok[k] * sc, 6, r.ok[k] * sc, { r: 1, fill: C.asyncL, alpha: a });
      });
      // 重啟記號
      r.restart_t.forEach(t => {
        if (t > reveal) return;
        line(tx(t), y + 4, tx(t), by + 6, { color: C.red, lw: 3, dash: [6, 5], alpha: a });
        text('↻', tx(t), y + 2, { size: 28, weight: 700, color: C.red, align: 'center', alpha: a });
      });
      if (!r.liveness && r.not_ready_from !== null && reveal > r.not_ready_from + 4)
        text(`第 ${fmt(r.not_ready_from)} 秒起一直 NotReady`, tx(r.not_ready_from) + 16, y + 74, { size: 24, color: C.red, alpha: a });
      if (r.liveness && reveal >= B.duration_s - 1)
        text(`重啟 ${r.restart_t.length} 次`, tx(B.duration_s), y + 74, { size: 24, color: C.red, align: 'right', alpha: a });
    });
    for (const t of [0, 50, 100, 150]) text(`${t}s`, tx(t), 812, { size: 22, color: C.muted, align: 'center', alpha: ramp(g.t, 0.3, 0.9) });
    // 右欄：主端點成功數 vs 上限
    const ra = ramp(g.t, g.at(0.45), g.at(0.55));
    if (ra > 0) {
      const bx = 1440, top = 260, hgt = 520, sc = hgt / (B.ceiling * 1.1);
      const yb = top + hgt;
      line(bx - 10, yb - B.ceiling * sc, 1860, yb - B.ceiling * sc, { color: C.amber, lw: 3, dash: [10, 8], alpha: ra });
      text(`上限 ${B.ceiling}（每秒 1 個）`, 1860, yb - B.ceiling * sc - 14, { size: 24, color: C.amber, align: 'right', alpha: ra });
      rows.forEach((r, i) => {
        const a = ra * ramp(g.t, g.at(0.5 + i * 0.12), g.at(0.58 + i * 0.12));
        const x = bx + 20 + i * 210, h = r.main_ok * sc * easeInOut(a);
        box(x, yb - h, 150, h, { r: 8, fill: r.liveness ? C.red : C.green, alpha: 0.85 * Math.min(1, a * 3) });
        text(fmt(r.main_ok), x + 75, yb - h + 58, { size: 44, weight: 700, align: 'center', alpha: a });
        text(r.liveness ? '有 liveness' : '沒有 liveness', x + 75, yb + 36, { size: 24, color: C.ink2, align: 'center', alpha: a });
      });
      text('主端點成功', bx + 20, top - 6, { size: 26, color: C.muted, alpha: ra });
    }
  }

  // ---------- 7. B3：NotReady 只擋新連線 ----------
  function sKeep(s) {
    const g = s.seg('b3_keepalive');
    const r = D.b3.runs.find(x => !x.liveness);
    header('B3', 'NotReady 只擋新連線', ramp(g.t, 0, 0.6));
    illustr(ramp(g.t, 0.3, 0.9));
    const svcOpt = { w: 290, name: 'app', endpoints: [{ label: 'app-7d9f…', on: false }] };
    const svc = K8s.service(560, 330, svcOpt);
    const pod = K8s.pod(1180, 400, { w: 440, h: 180, name: 'app-7d9f…', state: 'notready', status: `NotReady（第 ${fmt(r.not_ready_from)} 秒起）` });
    const us = K8s.users(180, 260, 800, 7);
    const ka = ramp(g.t, g.at(0.45), g.at(0.55));
    us.forEach((u, i) => {
      if (i === 4 || i === 5) {
        // 早就建立的 keep-alive 連線：繞過 Service 的名單，直接連在 Pod 上
        const y = i === 4 ? pod.cy - 30 : pod.cy + 30;
        const path = [[u[0] + 16, u[1]], [960, u[1]], [1060, y], [pod.l[0], y]];
        K8s.conn(path, g.t, { T: 3.2, travel: 0.9, hold: 1.0, phase: i * 0.3, color: C.amber, lineColor: alpha(C.green, 0.7), lw: 3 });
      } else {
        K8s.refused([[u[0] + 16, u[1]], [svc.l[0] - 16, svc.l[1]]], g.t, { T: 2, travel: 0.7, phase: i * 0.23, from: g.at(0.1) });
      }
    });
    K8s.service(560, 330, svcOpt);
    const a1 = ramp(g.t, g.at(0.15), g.at(0.25));
    chip('新連線：大多 Connection refused', 560, 260, { size: 26, color: C.red, border: C.red, alpha: a1 });
    if (ka > 0) {
      box(1040, 180, 800, 150, { r: 16, fill: C.panel, stroke: C.green, lw: 3, alpha: ka });
      text('推論：走早就建立的 keep-alive 連線', 1076, 242, { size: 34, weight: 700, color: C.green, alpha: ka });
      text('NotReady 之後仍陸續有請求成功（沒有抓封包直接證明）', 1076, 292, { size: 26, color: C.ink2, alpha: ka });
    }
  }

  // ---------- 8. B4 機制：RollingUpdate ----------
  function sB4mech(s) {
    const g = s.seg('b4_mech');
    header('B4', 'RollingUpdate：先加新的，再停舊的', ramp(g.t, 0, 0.6));
    illustr(ramp(g.t, 0.3, 0.9));
    // 時間點（本段旁白比例）
    const T = f => g.at(f);
    const phases = {
      a1: T(0.12), a1r: T(0.32), o1: T(0.5), o1g: T(0.5) + 3.0,
      a2: T(0.5) + 3.0, a2r: T(0.5) + 4.6, o2: T(0.5) + 5.0, o2g: T(0.5) + 8.0,
    };
    const t = g.t;
    const slots = [{ x: 1020, y: 210 }, { x: 1020, y: 430 }, { x: 1020, y: 650 }];
    const P = [];
    // 舊 Pod 0、1；新 Pod a（slot 2）、b（slot 0）
    const old0 = t < phases.o1 ? 'ready' : t < phases.o1g ? 'terminating' : null;
    const old1 = t < phases.o2 ? 'ready' : t < phases.o2g ? 'terminating' : null;
    const newA = t < phases.a1 ? null : t < phases.a1r ? 'starting' : 'ready';
    const newB = t < phases.a2 ? null : t < phases.a2r ? 'starting' : 'ready';
    K8s.deployment(960, 170, 560, 690, { replicas: 2, strategy: 'maxSurge 1・maxUnavailable 0' });
    if (old0) P.push({ ...slots[0], name: 'app-v1-a', rev: 'v1', state: old0, note: old0 === 'terminating' ? 'preStop：sleep 5 → SIGTERM' : null });
    if (!old0 && newB) P.push({ ...slots[0], name: 'app-v2-b', rev: 'v2', state: newB });
    if (old1) P.push({ ...slots[1], name: 'app-v1-b', rev: 'v1', state: old1, note: old1 === 'terminating' ? 'preStop：sleep 5 → SIGTERM' : null });
    if (newA) P.push({ ...slots[2], name: 'app-v2-a', rev: 'v2', state: newA });
    const drawn = P.map(p => ({ p, a: K8s.pod(p.x, p.y + 40, { w: 400, h: 140, name: p.name, rev: p.rev, state: p.state }) }));
    drawn.forEach(({ p, a }) => {
      if (p.note) text(p.note, a.cx, a.y + a.h + 30, { size: 24, color: C.amber, align: 'center' });
    });
    const eps = drawn.map(({ p }) => ({ label: p.name, on: p.state === 'ready' }));
    const svcOpt = { w: 290, name: 'app', endpoints: eps };
    const svc = K8s.service(520, 360, svcOpt);
    const live = drawn.filter(({ p }) => p.state === 'ready');
    const us = K8s.users(170, 300, 760, 6);
    us.forEach((u, i) => {
      if (!live.length) return;
      const tgt = live[i % live.length].a;
      K8s.conn([[u[0] + 16, u[1]], svc.l, svc.r, tgt.l], t, { T: 2, travel: 0.6, phase: i * 0.17, color: C.amber });
    });
    K8s.service(520, 360, svcOpt);
    const n = drawn.length;
    chip(`Pod 數 ${n}（replicas 2 + maxSurge 1）`, 520, 270, { size: 24, color: n > 2 ? C.amber : C.ink2, border: n > 2 ? C.amber : C.line2 });
  }

  // ---------- 9. B4 結果 ----------
  function sB4(s) {
    const g = s.seg('b4_result');
    const B = D.b4;
    header('B4', '換版時掉多少請求', ramp(g.t, 0, 0.6));
    conditions([`${B.replicas} Pod`, `${B.users} users`, `第 ${fmt(B.rollout_at)} 秒換版`, `client 逾時 ${B.client_timeout_s} s`], ramp(g.t, 0.3, 0.9));
    const X0 = 250, W = 1180, TMAX = 120, tx = t => X0 + (t / TMAX) * W;
    const names = { rolling: 'RollingUpdate + preStop', rolling_no_prestop: 'RollingUpdate，沒有 preStop', recreate: 'Recreate' };
    const at = [0.04, 0.22, 0.62];
    B.runs.forEach((r, i) => {
      const y = 170 + i * 235, h = 150, a = ramp(g.t, g.at(at[i]), g.at(at[i] + 0.08));
      if (a <= 0) return;
      const sy = v => y + 40 + h - (v / 600) * h;
      text(names[r.id], X0, y + 22, { size: 30, weight: 600, alpha: a });
      line(X0, sy(0), X0 + W, sy(0), { color: C.line2, lw: 2, alpha: a });
      line(X0, sy(600), X0 + W, sy(600), { color: C.line, lw: 1.5, alpha: a });
      text('600', X0 - 12, sy(600) + 8, { size: 20, color: C.muted, align: 'right', alpha: a });
      text('0', X0 - 12, sy(0) + 8, { size: 20, color: C.muted, align: 'right', alpha: a });
      line(tx(B.rollout_at), y + 30, tx(B.rollout_at), sy(0), { color: C.amber, lw: 2, dash: [6, 6], alpha: a });
      if (r.no_ready_from !== null) {
        box(tx(r.no_ready_from - 0.5), y + 40, tx(r.no_ready_to + 0.5) - tx(r.no_ready_from - 0.5), h, { r: 0, fill: alpha(C.red, 0.25), alpha: a });
      }
      const reveal = TMAX * ramp(g.t, g.at(at[i]), g.at(at[i] + 0.15), linear);
      const pts = [];
      r.t.forEach((t, k) => { if (t <= reveal) pts.push([tx(t), sy(r.ok[k])]); });
      poly(pts, { color: C.async, lw: 3, alpha: a });
      r.t.forEach((t, k) => {
        if (t > reveal || r.fail[k] <= 0) return;
        const fh = Math.min(h, (r.fail[k] / 150) * h);
        box(tx(t) - 3, sy(0) - fh, 6, fh, { r: 1, fill: C.red, alpha: a });
      });
      // 右欄
      const rx = 1480;
      if (r.failures === 0) {
        text('0 失敗', rx, y + 90, { size: 44, weight: 700, color: C.green, alpha: a });
        text(`${fmt(r.base_rps)} → ${fmt(r.mid_rps)} RPS`, rx, y + 136, { size: 28, color: C.ink2, alpha: a });
      } else if (r.no_ready_from === null) {
        text(`${fmt(r.failures)} 失敗`, rx, y + 80, { size: 40, weight: 700, color: C.red, alpha: a });
        text(`refused ${fmt(r.errors.refused)}・逾時 ${fmt(r.errors.timeout)}`, rx, y + 120, { size: 26, color: C.ink2, alpha: a });
        text(`成功 RPS ${fmt(r.base_rps)} → ${fmt(r.mid_rps)}`, rx, y + 160, { size: 28, weight: 600, color: C.amber, alpha: a });
      } else {
        const noPod = Math.round(r.no_ready_to - r.no_ready_from) + 1;
        text(`沒有 Pod ${noPod} 秒`, rx, y + 80, { size: 34, weight: 700, color: C.red, alpha: a });
        const a2 = ramp(g.t, g.at(0.8), g.at(0.88));
        text(`使用者停 ${fmt(r.degraded_s)} 秒`, rx, y + 126, { size: 34, weight: 700, color: C.amber, alpha: a2 });
        if (r.timeout_t !== null) text(`第 ${fmt(r.timeout_t)} 秒 ${fmt(r.errors.timeout)} 個逾時`, rx, y + 166, { size: 26, color: C.ink2, alpha: a2 });
      }
    });
    for (const t of [0, 30, 60, 90, 120]) text(`${t}s`, tx(t), 860, { size: 22, color: C.muted, align: 'center', alpha: ramp(g.t, 0.3, 0.9) });
    // 沒有 preStop：卡住的 20 個（換版 → 逾時）
    const r2 = B.runs.find(r => r.id === 'rolling_no_prestop');
    const sa = ramp(g.t, g.at(0.42), g.at(0.5));
    if (sa > 0 && r2.timeout_t !== null) {
      const y = 170 + 235 + 30;
      const t0 = r2.timeout_t - B.client_timeout_s;
      line(tx(t0), y, tx(r2.timeout_t), y, { color: C.amber, lw: 4, alpha: sa });
      text(`${fmt(r2.errors.timeout)} 個請求卡 ${B.client_timeout_s} 秒`, (tx(t0) + tx(r2.timeout_t)) / 2, y - 10, { size: 24, weight: 600, color: C.amber, align: 'center', alpha: sa });
    }
  }

  // ---------- 10. 連線預算 ----------
  function sBudget(s) {
    const g = s.seg('b4_budget');
    const Dl = D.b4.deadlock;
    header('B4', '連線預算：rollout 卡死，錯誤率 0', ramp(g.t, 0, 0.6));
    const fa = ramp(g.t, g.at(0.02), g.at(0.12));
    text('(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow)', 960, 186, { size: 34, weight: 700, align: 'center', alpha: fa });
    text('≤ max_connections − 保留連線', 960, 232, { size: 34, weight: 700, align: 'center', alpha: fa });
    const n = Dl.replicas + Dl.max_surge, per = Dl.workers * Dl.engines * (Dl.pool + Dl.max_overflow);
    const sub = p => `(${Dl.replicas} + ${Dl.max_surge}) × ${Dl.workers} × ${Dl.engines} × (${p} + ${Dl.max_overflow})`;
    const ok = n * Dl.workers * Dl.engines * (Dl.pool_ok + Dl.max_overflow), bad = n * per;
    const a1 = ramp(g.t, g.at(0.25), g.at(0.32));
    text(`pool ${Dl.pool_ok}：${sub(Dl.pool_ok)} = ${ok} ≤ ${Dl.max_connections}`, 960, 294, { size: 32, color: C.green, align: 'center', alpha: a1 });
    const a2 = ramp(g.t, g.at(0.42), g.at(0.5));
    text(`pool ${Dl.pool}：${sub(Dl.pool)} = ${bad} > ${Dl.max_connections}`, 960, 340, { size: 32, weight: 600, color: C.red, align: 'center', alpha: a2 });
    text(`本專案 workers=${Dl.workers}、max_overflow=${Dl.max_overflow}，啟動時把池子預熱到滿；這個實驗沒有另外留保留連線`, 960, 384, { size: 24, color: C.muted, align: 'center', alpha: a1 });
    // 下半：pool 50 的實況
    const la = ramp(g.t, g.at(0.45), g.at(0.55));
    const fill = ramp(g.t, g.at(0.5), g.at(0.6));
    const db = K8s.store(1260, 420, 560, 400, {
      name: 'PostgreSQL', sub: `max_connections ${Dl.max_connections}（每格 5 條）`, alpha: la,
      slots: { used: Math.min(Dl.max_connections, Dl.replicas * per * fill), total: Dl.max_connections, per: 5, cols: 10, color: C.async },
    });
    const crashA = ramp(g.t, g.at(0.6), g.at(0.68));
    const restarts = Math.min(Dl.restarts, Math.floor(ramp(g.t, g.at(0.62), g.at(0.82), linear) * Dl.restarts + 0.0001));
    const pods = [
      K8s.pod(220, 420, { w: 380, h: 120, name: `舊 Pod・${per} 條`, rev: 'v1', alpha: la }),
      K8s.pod(220, 555, { w: 380, h: 120, name: `舊 Pod・${per} 條`, rev: 'v1', alpha: la }),
      K8s.pod(220, 690, { w: 380, h: 120, name: '新 Pod・0 條', rev: 'v2', state: crashA > 0.5 ? 'crash' : 'starting', restarts, alpha: ramp(g.t, g.at(0.55), g.at(0.6)) }),
    ];
    pods.slice(0, 2).forEach(p => line(p.r[0], p.r[1], db.l[0], p.r[1], { color: C.async, lw: 3, alpha: la }));
    if (crashA > 0) {
      arrow(pods[2].r[0], pods[2].r[1], db.l[0] - 10, pods[2].r[1], { color: C.red, lw: 3, dash: [8, 6], alpha: crashA });
      text('too many clients already', (pods[2].r[0] + db.l[0]) / 2, pods[2].r[1] - 14, { size: 24, weight: 600, color: C.red, align: 'center', alpha: crashA });
    }
    const ca = ramp(g.t, g.at(0.72), g.at(0.8));
    chip(`舊 Pod 照常服務：${fmt(Dl.rps)} RPS・${fmt(Dl.failures)} 失敗`, 640, 450, { size: 26, color: C.green, border: C.green, alpha: ca });
    const pa = ramp(g.t, g.at(0.86), g.at(0.94));
    if (Dl.pde_t !== null) chip(`第 ${fmt(Dl.pde_t)} 秒 ProgressDeadlineExceeded`, 640, 510, { size: 26, color: C.amber, border: C.amber, alpha: pa });
  }

  // ---------- 11. 下一章 ----------
  function sNext(s) {
    const g = s.seg('next');
    const L = D.b2.limits;
    const l1 = L.find(x => x.limit === 1), l2 = L.find(x => x.limit === 2);
    header('', '這一章的結論', ramp(g.t, 0, 0.6));
    const a1 = ramp(g.t, g.at(0.0), g.at(0.12));
    const grow = easeInOut(ramp(g.t, g.at(0.1), g.at(0.3)));
    K8s.pod(200, 330, { w: 460, h: 200, name: `limit ${grow > 0.5 ? 2 : 1} 核`, meter: { u: lerp(0.5, 1, grow), label: 'CPU limit', color: C.async }, alpha: a1 });
    text(`async ${fmt(l1.async_rps)} → ${fmt(l2.async_rps)} RPS`, 430, 600, { size: 36, weight: 700, align: 'center', alpha: a1 * grow });
    text('加大單一 Pod：買不到吞吐量', 430, 650, { size: 28, color: C.red, align: 'center', alpha: a1 * grow });
    const a2 = ramp(g.t, g.at(0.45), g.at(0.55));
    arrow(740, 430, 900, 430, { color: C.line2, lw: 4, alpha: a2 });
    const lay = K8s.podLayout(4, { x: 980, y: 250, w: 760, h: 360 }, { w: 340, h: 150, gap: 40 });
    lay.forEach((p, i) => {
      const a = ramp(g.t, g.at(0.5 + i * 0.08), g.at(0.56 + i * 0.08));
      K8s.pod(p.x, p.y, { w: p.w, h: p.h, name: `app-${i + 1}`, alpha: a });
    });
    const na = ramp(g.t, g.at(0.82), g.at(0.92));
    text('第 4 章　加 Pod：吞吐量能不能跟著成長？', 1360, 790, { size: 36, weight: 700, color: C.amber, align: 'center', alpha: na });
  }

  VK.start({
    scenes: [
      { segs: ['hook', 'objects'], draw: sObjects },
      { segs: ['b1'], draw: sB1 },
      { segs: ['b2_mech'], draw: sB2mech },
      { segs: ['b2_result'], draw: sB2 },
      { segs: ['b3_mech'], draw: sB3mech },
      { segs: ['b3_result'], draw: sB3 },
      { segs: ['b3_keepalive'], draw: sKeep },
      { segs: ['b4_mech'], draw: sB4mech },
      { segs: ['b4_result'], draw: sB4 },
      { segs: ['b4_budget'], draw: sBudget },
      { segs: ['next'], draw: sNext },
    ],
  });
})();
