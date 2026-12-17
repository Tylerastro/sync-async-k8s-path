/* videokit：影片頁面的共用函式。
 *
 * 規則：畫面完全由時間 t 決定。window.seek(t) 畫出第 t 秒的畫面；不讀時鐘、不用亂數
 * （需要「看起來隨機」的地方用 VK.hash(i)）。只有預覽模式（沒有 ?render）的播放鍵會用真實時鐘。
 *
 * 版面（1920×1080）：
 *   y   0–110  頂列：左邊 lab 標籤 + 標題，右邊條件（users、delay、pool…）
 *   y 120–880  主舞台
 *   y 880–1080 字幕安全區：不放任何東西
 */
(function () {
  'use strict';
  const W = 1920, H = 1080;
  const STAGE_TOP = 130, SAFE_Y = 880;
  const C = {
    bg: '#0b0f14', panel: '#121a23', panel2: '#0e151c', line: '#233142', line2: '#33465b',
    ink: '#eef2f6', ink2: '#c3ccd5', muted: '#93a1af', dim: '#627181',
    sync: '#eb6834', syncL: '#f59a72', async: '#2a78d6', asyncL: '#76adf0',
    amber: '#ffb454', red: '#ff5a5f', green: '#3ecf8e', teal: '#1baf7a', pink: '#e87ba4', violet: '#9c8cf5',
  };
  const F = {
    sans: '"PingFang TC","Noto Sans TC","Heiti TC",sans-serif',
    mono: 'Menlo,"SF Mono",Monaco,monospace',
  };

  // ---------- 數學 ----------
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  const easeInOut = u => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const easeOut = u => 1 - Math.pow(1 - u, 3);
  const linear = u => u;
  const ramp = (t, a, b, ease = easeInOut) => (b <= a ? (t >= b ? 1 : 0) : ease(clamp((t - a) / (b - a))));
  const hash = n => { // 決定性的 0..1：同一個 n 永遠同一個值
    let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
    x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
  };
  const mixColor = (a, b, u) => {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = s => [(s >> 16) & 255, (s >> 8) & 255, s & 255];
    const [r1, g1, b1] = ch(pa), [r2, g2, b2] = ch(pb);
    const h = v => Math.round(v).toString(16).padStart(2, '0');
    return '#' + h(lerp(r1, r2, u)) + h(lerp(g1, g2, u)) + h(lerp(b1, b2, u));
  };
  const alpha = (hex, a) => {
    const p = parseInt(hex.slice(1), 16);
    return `rgba(${(p >> 16) & 255},${(p >> 8) & 255},${p & 255},${a})`;
  };

  // ---------- 數字格式 ----------
  const fmt = (v, d = 0) => {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Number(v).toFixed(d);
    const [i, f] = s.split('.');
    const ii = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return f ? ii + '.' + f : ii;
  };

  // ---------- 畫布 ----------
  let X = null; // CanvasRenderingContext2D

  const font = (size, weight = 500, fam = 'sans') => `${weight} ${size}px ${F[fam] || fam}`;

  function text(s, x, y, o = {}) {
    const size = o.size || 36;
    X.save();
    X.font = font(size, o.weight || 500, o.fam || 'sans');
    X.fillStyle = o.color || C.ink;
    X.textAlign = o.align || 'left';
    X.textBaseline = o.base || 'alphabetic';
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    if (o.ls) X.letterSpacing = o.ls + 'px';
    let sx = 1;
    if (o.maxW) {
      const w = X.measureText(s).width;
      if (w > o.maxW) sx = o.maxW / w;
    }
    if (sx !== 1) { X.translate(x, y); X.scale(sx, 1); X.fillText(s, 0, 0); }
    else X.fillText(s, x, y);
    X.restore();
  }

  function textW(s, size = 36, weight = 500, fam = 'sans') {
    X.save(); X.font = font(size, weight, fam);
    const w = X.measureText(s).width; X.restore(); return w;
  }

  // 中文逐字、西文逐詞換行
  function wrap(s, maxW, size = 36, weight = 500, fam = 'sans') {
    const toks = s.match(/[A-Za-z0-9_.,%/()'+\-=:]+\s*|\s+|./gu) || [];
    const lines = []; let cur = '';
    X.save(); X.font = font(size, weight, fam);
    for (const t of toks) {
      if (cur && X.measureText(cur + t).width > maxW && !/^[，。、：；？！）」]/.test(t)) {
        lines.push(cur.trimEnd()); cur = t.trimStart();
      } else cur += t;
    }
    if (cur) lines.push(cur.trimEnd());
    X.restore();
    return lines;
  }

  function para(s, x, y, o = {}) {
    const size = o.size || 36, lh = o.lh || size * 1.45;
    const lines = wrap(s, o.maxW || 800, size, o.weight || 500, o.fam || 'sans');
    lines.forEach((ln, i) => text(ln, x, y + i * lh, o));
    return lines.length * lh;
  }

  function rrect(x, y, w, h, r = 12) {
    r = Math.min(r, w / 2, h / 2);
    X.beginPath();
    X.moveTo(x + r, y); X.arcTo(x + w, y, x + w, y + h, r); X.arcTo(x + w, y + h, x, y + h, r);
    X.arcTo(x, y + h, x, y, r); X.arcTo(x, y, x + w, y, r); X.closePath();
  }

  function box(x, y, w, h, o = {}) {
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    rrect(x, y, w, h, o.r === undefined ? 14 : o.r);
    if (o.fill) { X.fillStyle = o.fill; X.fill(); }
    if (o.stroke) {
      X.strokeStyle = o.stroke; X.lineWidth = o.lw || 2;
      if (o.dash) X.setLineDash(o.dash);
      X.stroke();
    }
    X.restore();
  }

  function circle(x, y, r, o = {}) {
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    X.beginPath(); X.arc(x, y, r, 0, Math.PI * 2);
    if (o.glow) { X.shadowColor = o.glow; X.shadowBlur = o.blur || 16; }
    if (o.fill) { X.fillStyle = o.fill; X.fill(); }
    X.shadowBlur = 0;
    if (o.stroke) { X.strokeStyle = o.stroke; X.lineWidth = o.lw || 2; X.stroke(); }
    X.restore();
  }

  function line(x1, y1, x2, y2, o = {}) {
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    X.strokeStyle = o.color || C.line2; X.lineWidth = o.lw || 2; X.lineCap = 'round';
    if (o.dash) X.setLineDash(o.dash);
    X.beginPath(); X.moveTo(x1, y1); X.lineTo(x2, y2); X.stroke();
    X.restore();
  }

  function poly(pts, o = {}) {
    if (pts.length < 2) return;
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    X.strokeStyle = o.color || C.ink; X.lineWidth = o.lw || 4; X.lineJoin = 'round'; X.lineCap = 'round';
    if (o.dash) X.setLineDash(o.dash);
    X.beginPath(); X.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) X.lineTo(pts[i][0], pts[i][1]);
    X.stroke();
    X.restore();
  }

  function arrow(x1, y1, x2, y2, o = {}) {
    const hd = o.head || 16, ang = Math.atan2(y2 - y1, x2 - x1);
    line(x1, y1, x2 - Math.cos(ang) * hd * 0.6, y2 - Math.sin(ang) * hd * 0.6, o);
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    X.fillStyle = o.color || C.line2;
    X.beginPath();
    X.moveTo(x2, y2);
    X.lineTo(x2 - hd * Math.cos(ang - 0.45), y2 - hd * Math.sin(ang - 0.45));
    X.lineTo(x2 - hd * Math.cos(ang + 0.45), y2 - hd * Math.sin(ang + 0.45));
    X.closePath(); X.fill();
    X.restore();
  }

  // 進度環：u = 0..1
  function ring(x, y, r, u, o = {}) {
    X.save();
    if (o.alpha !== undefined) X.globalAlpha *= o.alpha;
    X.lineWidth = o.lw || 5; X.lineCap = 'round';
    if (o.track) { X.strokeStyle = o.track; X.beginPath(); X.arc(x, y, r, 0, Math.PI * 2); X.stroke(); }
    X.strokeStyle = o.color || C.ink;
    X.beginPath(); X.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(u)); X.stroke();
    X.restore();
  }

  // 小標籤（條件、狀態）：回傳寬度
  function chip(s, x, y, o = {}) {
    const size = o.size || 30, padX = o.padX || 18, h = o.h || size + 22;
    const w = textW(s, size, o.weight || 500, o.fam || 'sans') + padX * 2;
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    box(left, y, w, h, { r: h / 2, fill: o.bg || C.panel, stroke: o.border || C.line2, lw: 2, alpha: o.alpha });
    text(s, left + w / 2, y + h / 2 + 1, { size, color: o.color || C.ink2, align: 'center', base: 'middle', weight: o.weight || 500, fam: o.fam, alpha: o.alpha });
    return w;
  }

  // 一排條件 chips，靠右排在頂列
  function conditions(items, a = 1, y = 42) {
    if (!items || !items.length || a <= 0) return;
    let x = W - 60;
    for (let i = items.length - 1; i >= 0; i--) {
      const w = chip(items[i], x, y, { align: 'right', size: 28, alpha: a, color: C.ink2, border: C.line2 });
      x -= w + 12;
    }
  }

  // 頂列左側：kicker（lab 編號）＋ 標題
  function header(kicker, title, a = 1) {
    if (a <= 0) return;
    if (kicker) text(kicker, 64, 66, { size: 28, weight: 600, color: C.amber, fam: 'mono', alpha: a, base: 'middle' });
    const kx = kicker ? 64 + textW(kicker, 28, 600, 'mono') + 22 : 64;
    if (title) text(title, kx, 68, { size: 42, weight: 600, color: C.ink, alpha: a, base: 'middle' });
  }

  // 水平量表（CPU、記憶體）：u = 填滿比例；max 用來畫 100% 的刻度
  function meter(x, y, w, h, u, o = {}) {
    box(x, y, w, h, { r: h / 2, fill: C.panel2, stroke: C.line2, lw: 2, alpha: o.alpha });
    const fw = Math.max(0, Math.min(1, u)) * w;
    if (fw > 0) box(x, y, Math.max(fw, h), h, { r: h / 2, fill: o.color || C.amber, alpha: o.alpha });
    if (o.mark !== undefined) line(x + o.mark * w, y - 8, x + o.mark * w, y + h + 8, { color: C.ink2, lw: 2, dash: [6, 6], alpha: o.alpha });
  }

  // ---------- 圖表 ----------
  // 折線圖：xs 是類別（等距），series[i].values 對應 xs；reveal 0..1 逐點畫出
  function lineChart(o) {
    const { x, y, w, h } = o;
    const a = o.alpha === undefined ? 1 : o.alpha;
    const n = o.xs.length;
    const pad = o.padX === undefined ? 70 : o.padX;
    // xvals：數值型 x 軸（等比例）；沒給就是等距類別
    const xr = o.xvals ? [o.xMin === undefined ? Math.min(...o.xvals) : o.xMin, o.xMax === undefined ? Math.max(...o.xvals) : o.xMax] : null;
    const px = i => xr ? x + pad + ((o.xvals[i] - xr[0]) / (xr[1] - xr[0])) * (w - pad * 2)
      : x + pad + (n === 1 ? 0 : (i * (w - pad * 2)) / (n - 1));
    const yMax = o.yMax, yMin = o.yMin || 0;
    const py = v => y + h - ((v - yMin) / (yMax - yMin)) * h;
    // 格線與刻度
    for (const tv of o.yTicks || []) {
      line(x, py(tv), x + w, py(tv), { color: C.line, lw: 2, alpha: a });
      text(fmt(tv), x - 16, py(tv), { size: 28, color: C.muted, align: 'right', base: 'middle', alpha: a });
    }
    line(x, y + h, x + w, y + h, { color: C.line2, lw: 2, alpha: a });
    o.xs.forEach((lab, i) => text(String(lab), px(i), y + h + 40, { size: 30, color: C.ink2, align: 'center', alpha: a }));
    if (o.xTitle) text(o.xTitle, x + w / 2, y + h + 86, { size: 28, color: C.muted, align: 'center', alpha: a });
    if (o.yTitle) text(o.yTitle, x, y - 30, { size: 28, color: C.muted, alpha: a });
    // 參考線（例如理論上限）
    for (const ref of o.refs || []) {
      const ra = a * (ref.alpha === undefined ? 1 : ref.alpha);
      if (ra <= 0) continue;
      const pts = ref.values.map((v, i) => [px(i), py(Math.min(v, yMax))]);
      poly(pts, { color: ref.color, lw: 3, dash: [12, 10], alpha: ra * 0.8 });
      if (ref.label) {
        const li = ref.labelAt === undefined ? n - 1 : ref.labelAt;
        text(ref.label, px(li) + (ref.dx || 0), py(Math.min(ref.values[li], yMax)) + (ref.dy || -18), { size: 26, color: ref.color, align: ref.align || 'right', alpha: ra });
      }
    }
    // 資料線
    for (const s of o.series) {
      const sa = a * (s.alpha === undefined ? 1 : s.alpha);
      if (sa <= 0) continue;
      const rv = clamp(s.reveal === undefined ? 1 : s.reveal) * (n - 1);
      const full = Math.floor(rv), frac = rv - full;
      const pts = [];
      for (let i = 0; i <= full && i < n; i++) pts.push([px(i), py(s.values[i])]);
      if (full < n - 1 && frac > 0) pts.push([lerp(px(full), px(full + 1), frac), lerp(py(s.values[full]), py(s.values[full + 1]), frac)]);
      poly(pts, { color: s.color, lw: s.lw || 6, alpha: sa });
      for (let i = 0; i <= full && i < n; i++) {
        circle(px(i), py(s.values[i]), 10, { fill: s.color, stroke: C.bg, lw: 3, alpha: sa });
        const lbl = s.labels === false ? null : (s.fmtV || (v => fmt(v)))(s.values[i]);
        if (lbl !== null && (s.labelIdx === undefined || s.labelIdx.includes(i))) {
          const dy = typeof s.labelDy === 'function' ? s.labelDy(i) : (s.labelDy === undefined ? -26 : s.labelDy);
          text(lbl, px(i), py(s.values[i]) + dy, { size: s.labelSize || 32, weight: 600, color: s.textColor || s.color, align: 'center', alpha: sa * ramp(rv, i, i + 0.3, linear) });
        }
      }
      if (s.name && rv >= n - 1 - 1e-6) {
        text(s.name, px(n - 1) + 34, py(s.values[n - 1]) + (s.nameDy || 0), { size: 32, weight: 600, color: s.textColor || s.color, base: 'middle', alpha: sa });
      }
    }
    return { px, py };
  }

  // ---------- 場景與時間軸 ----------
  // timeline.js、data.js 可能在 vk.js 之後才載入：第一次用到時才讀
  let TL = null, DATA = null, segIndex = null;
  function load() {
    if (TL) return;
    TL = window.VK_TIMELINE;
    DATA = window.VK_DATA || {};
    if (!TL) throw new Error('沒有 window.VK_TIMELINE（timeline.js 沒載入？先跑 videokit prepare）');
    segIndex = {};
    TL.segments.forEach((s, i) => (segIndex[s.id] = i));
  }
  const seg = id => {
    load();
    const s = TL.segments[segIndex[id]];
    if (!s) throw new Error('timeline 沒有段 ' + id);
    return s;
  };

  const FADE = 0.45;
  let SCENES = [];
  let OPTS = {};

  function sceneCtx(sc, t) {
    const st = seg(sc.segs[0]).start, en = seg(sc.segs[sc.segs.length - 1]).end;
    const local = t - st;
    return {
      t: local, dur: en - st, abs: t, start: st,
      // 某一段在場景裡的時間：t = 從該段開始算的秒數（可能為負）、u = 0..1、start/end 為場景時間
      seg(id) {
        const s = seg(id);
        return {
          t: t - s.start, u: clamp((t - s.start) / (s.end - s.start)), dur: s.end - s.start,
          start: s.start - st, end: s.end - st, on: t >= s.start && t < s.end,
          speech: [s.speech_start - s.start, s.speech_end - s.start],
          // 旁白講到第 f（0..1）的位置，換算成這段的本地秒數：配音後段落變長，動畫跟著旁白走
          at: f => (s.speech_start - s.start) + f * (s.speech_end - s.speech_start),
        };
      },
      data: DATA,
    };
  }

  function draw(t) {
    X.save();
    X.setTransform(1, 0, 0, 1, 0, 0);
    X.globalAlpha = 1;
    X.fillStyle = C.bg; X.fillRect(0, 0, W, H);
    let sc = SCENES.find(s => t >= seg(s.segs[0]).start && t < seg(s.segs[s.segs.length - 1]).end);
    if (!sc) sc = SCENES[SCENES.length - 1];
    const s = sceneCtx(sc, t);
    sc.draw(s);
    // 場景切換：前後各 FADE 秒淡入淡出到底色
    const fa = Math.min(ramp(s.t, 0, FADE, linear), 1 - ramp(s.t, s.dur - FADE, s.dur, linear));
    if (fa < 1) { X.globalAlpha = 1 - fa; X.fillStyle = C.bg; X.fillRect(0, 0, W, H); X.globalAlpha = 1; }
    if (GUIDES) {
      X.fillStyle = 'rgba(255,0,0,0.12)'; X.fillRect(0, SAFE_Y, W, H - SAFE_Y);
      text('字幕安全區', W / 2, SAFE_Y + 60, { size: 30, color: '#ff8080', align: 'center' });
      line(0, STAGE_TOP, W, STAGE_TOP, { color: '#ff8080', lw: 1, dash: [6, 6] });
    }
    X.restore();
  }

  const params = new URLSearchParams(location.search);
  const RENDER = params.has('render');
  const GUIDES = params.has('guides');

  function start(opts) {
    load();
    OPTS = opts;
    SCENES = opts.scenes;
    // 每一段都要屬於某個場景，且依序不重疊
    const covered = SCENES.flatMap(s => s.segs);
    const ids = TL.segments.map(s => s.id);
    if (covered.join('|') !== ids.join('|')) {
      throw new Error('場景沒有依序涵蓋所有段：\n場景 ' + covered.join(',') + '\n講稿 ' + ids.join(','));
    }
    const cv = document.getElementById('vk');
    X = cv.getContext('2d', { alpha: false });
    window.seek = t => {
      try { draw(t); return null; } catch (e) { return String((e && e.stack) || e); }
    };
    if (!RENDER) preview(cv);
    document.fonts.ready.then(() => {
      // 先把用到的字重都畫過一次，確保字型已載入
      for (const wgt of [400, 500, 600, 700]) { X.font = font(40, wgt); X.fillText('預熱 0123 async', -999, -999); }
      window.VK_READY = true;
    });
  }

  // ---------- 預覽（瀏覽器直接開 index.html）----------
  function preview(cv) {
    document.body.classList.add('preview');
    const bar = document.createElement('div');
    bar.className = 'vk-bar';
    bar.innerHTML = '<button id="vkPlay">▶</button><input id="vkPos" type="range" min="0" step="0.0333"><span id="vkTime"></span>';
    document.body.appendChild(bar);
    const pos = bar.querySelector('#vkPos'), lab = bar.querySelector('#vkTime'), btn = bar.querySelector('#vkPlay');
    pos.max = TL.duration;
    let t = parseFloat(params.get('t') || '0'), playing = false, last = 0;
    const show = () => {
      draw(t); pos.value = t;
      const cur = TL.segments.find(s => t >= s.start && t < s.end);
      lab.textContent = `${t.toFixed(2)}s / ${TL.duration.toFixed(1)}s　${cur ? cur.id : ''}`;
    };
    const loop = now => {
      if (!playing) return;
      t = Math.min(TL.duration, t + (now - last) / 1000); last = now; show();
      if (t >= TL.duration) { playing = false; btn.textContent = '▶'; return; }
      requestAnimationFrame(loop);
    };
    const toggle = () => {
      playing = !playing; btn.textContent = playing ? '❚❚' : '▶';
      if (playing) { last = performance.now(); requestAnimationFrame(loop); }
    };
    btn.onclick = toggle;
    pos.oninput = () => { t = parseFloat(pos.value); show(); };
    addEventListener('keydown', e => {
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      if (e.code === 'ArrowRight') { t = Math.min(TL.duration, t + (e.shiftKey ? 5 : 1)); show(); }
      if (e.code === 'ArrowLeft') { t = Math.max(0, t - (e.shiftKey ? 5 : 1)); show(); }
    });
    document.fonts.ready.then(show);
  }

  window.VK = {
    W, H, STAGE_TOP, SAFE_Y, C, F,
    get TL() { load(); return TL; },
    get DATA() { load(); return DATA; },
    clamp, lerp, ramp, easeInOut, easeOut, linear, hash, mixColor, alpha, fmt,
    font, text, textW, wrap, para, rrect, box, circle, line, poly, arrow, ring, chip, conditions, header, meter, lineChart,
    seg, start,
    get ctx() { return X; },
  };
})();
