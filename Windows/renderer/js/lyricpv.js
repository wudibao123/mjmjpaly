/* ==========================================================================
 * MJMJ · 歌词 PV 舞台  lyricpv.js
 * --------------------------------------------------------------------------
 * 十套 PV 歌词主题：文字PV(typo) / 动态文字(kinetic) / 和风(wa) / 波普(pop)
 *                  / 叙事(ballad) / 恐怖(horror) / 透明回声(echo) / 霓虹灯管(neon)
 *                  / 镀铬(chrome) / 镂空稿纸(stencil)
 *
 * 数据口径（重要）：
 *   Player.state.lyricsData -> [{ time, end, text, tr, words:[{text,start,end}] }]
 *   words 来自 yrc，是逐字绝对时间 -> 逐字推进直接吃它，绝不按行均分；
 *   只有纯 LRC（没有 words）时，才按字在行时长内均分兜底。
 *
 * 层级：#lyric-pv（canvas, fixed, pointer-events:none, z-index:6）
 *       body[data-lyric-style^="pv"] 时接管，DOM 歌词层让位。
 * 对外：window.MJMJLyricPV = { tick, isActive, invalidate, getPalette, presets }
 * ========================================================================== */
(function () {
  'use strict';

  var STYLES = ['pvtypo', 'pvkinetic', 'pvwa', 'pvpop', 'pvballad', 'pvhorror', 'pvecho', 'pvneon', 'pvchrome', 'pvstencil'];
  var NAME_OF = {
    pvtypo: '文字PV', pvkinetic: '动态文字', pvwa: '和风',
    pvpop: '波普', pvballad: '叙事', pvhorror: '恐怖', pvecho: '透明回声',
    pvneon: '霓虹灯管', pvchrome: '镀铬', pvstencil: '镂空稿纸'
  };

  var F_HEAVY = '"HarmonyOS Sans SC","Source Han Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
  var F_SANS  = '"HarmonyOS Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif';
  var F_SERIF = '"Songti SC","SimSun","STSong","Times New Roman",serif';
  var F_MONO  = '"JetBrains Mono","Consolas","Menlo",monospace';

  var DEFAULTS = {
    pvtypo:    { bg: '#08080b', fg: '#f4f4f7', accent: '#ff3b5c', ghost: '#6c6c78', glow: '#ff3b5c' },
    pvkinetic: { bg: '#050508', fg: '#ffffff', accent: '#eaff3b', ghost: '#5d5d68', glow: '#eaff3b' },
    pvwa:      { bg: '#17120d', fg: '#f0e3ca', accent: '#c0392b', ghost: '#8a7355', glow: '#e8c88a' },
    pvpop:     { bg: '#fff3e2', fg: '#221436', accent: '#ff2d6f', ghost: '#9b8fc4', glow: '#ffd93b' },
    pvballad:  { bg: '#080e1c', fg: '#eaf3ff', accent: '#7fb2ff', ghost: '#5e7290', glow: '#7fb2ff' },
    pvhorror:  { bg: '#000000', fg: '#e6e2e2', accent: '#c1121f', ghost: '#575757', glow: '#ff2a2a' },
    pvecho:    { bg: '#08080a', fg: '#f2f4f7', accent: '#cbd5e1', ghost: '#6d747d', glow: '#9aa8b8' },
    pvneon:    { bg: '#04050a', fg: '#f4fbff', accent: '#3fd0ff', ghost: '#243447', glow: '#3fd0ff' },
    pvchrome:  { bg: '#0a0c10', fg: '#eef2f8', accent: '#9aabbd', ghost: '#4d5866', glow: '#d6dee8' },
    pvstencil: { bg: '#f2f0e9', fg: '#1b1b1b', accent: '#3c4249', ghost: '#a8a49a', glow: '#c9c5ba' }
  };

  var PRESETS = [
    { name: '霓虹夜市', pal: { bg: '#07060f', fg: '#f7f2ff', accent: '#ff2e88', ghost: '#6a5fa0', glow: '#00e5ff' } },
    { name: '和纸朱印', pal: { bg: '#1b1510', fg: '#f3e7d0', accent: '#b8352f', ghost: '#8d7a5f', glow: '#e8c88a' } },
    { name: '糖果波普', pal: { bg: '#fff2df', fg: '#1b1235', accent: '#ff2d78', ghost: '#9d8fc7', glow: '#ffe14d' } },
    { name: '午夜叙事', pal: { bg: '#050a16', fg: '#e9f3ff', accent: '#6ea8ff', ghost: '#5b6f8c', glow: '#9ad0ff' } },
    { name: '血书',     pal: { bg: '#000000', fg: '#dedada', accent: '#c1121f', ghost: '#5a5a5a', glow: '#ff2a2a' } },
    { name: '素白胶片', pal: { bg: '#f2f0ea', fg: '#14140f', accent: '#14140f', ghost: '#9a978d', glow: '#d8d4c6' } },
    { name: '玻璃回声', pal: { bg: '#08080a', fg: '#f2f4f7', accent: '#cbd5e1', ghost: '#6d747d', glow: '#9aa8b8' } },
    { name: '白噪回声', pal: { bg: '#f4f5f7', fg: '#15171a', accent: '#41474f', ghost: '#9aa0a8', glow: '#c4c9cf' } },
    { name: '电子霓虹', pal: { bg: '#04050a', fg: '#f4fbff', accent: '#3fd0ff', ghost: '#243447', glow: '#3fd0ff' } },
    { name: '冷银镀铬', pal: { bg: '#0a0c10', fg: '#eef2f8', accent: '#9aabbd', ghost: '#4d5866', glow: '#d6dee8' } },
    { name: '灰纸镂空', pal: { bg: '#f2f0e9', fg: '#1b1b1b', accent: '#3c4249', ghost: '#a8a49a', glow: '#c9c5ba' } }
  ];

  /* ------------------------------------------------------------------ 小工具 */

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function easeOut(x) { x = clamp(x, 0, 1); return 1 - Math.pow(1 - x, 3); }
  function easeIn(x) { x = clamp(x, 0, 1); return x * x; }
  function rnd(n) { var x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

  function hexToRgb(h) {
    h = String(h || '#000').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return { r: 0, g: 0, b: 0 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function rgba(hex, a) {
    var c = hexToRgb(hex);
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + (a == null ? 1 : a) + ')';
  }
  function mixHex(c1, c2, k) {
    var a = hexToRgb(c1), b = hexToRgb(c2);
    k = clamp(k, 0, 1);
    return 'rgb(' + Math.round(a.r + (b.r - a.r) * k) + ',' +
      Math.round(a.g + (b.g - a.g) * k) + ',' +
      Math.round(a.b + (b.b - a.b) * k) + ')';
  }
  function luma(hex) { var c = hexToRgb(hex); return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255; }
  function sat(hex) {
    var c = hexToRgb(hex), mx = Math.max(c.r, c.g, c.b), mn = Math.min(c.r, c.g, c.b);
    return mx === 0 ? 0 : (mx - mn) / mx;
  }
  function isDark(hex) { return luma(hex) < 0.55; }

  var mcache = new Map();
  function mw(g, font, text) {
    var k = font + '|' + text;
    var v = mcache.get(k);
    if (v == null) { g.font = font; v = g.measureText(text).width; if (mcache.size > 3000) mcache.clear(); mcache.set(k, v); }
    return v;
  }

  /* 逐字时间：优先 words，退化为按字数均分 */
  function unitsOf(line, next) {
    if (!line) return [];
    if (line.words && line.words.length) {
      return line.words.map(function (w) {
        return { text: w.text, start: w.start, end: w.end };
      }).filter(function (w) { return w.text; });
    }
    var chars = Array.from(String(line.text || ''));
    var s = line.time || 0;
    var e = line.end || (next ? next.time : s + 0.3 * chars.length);
    if (e <= s) e = s + 0.28 * chars.length;
    var step = (e - s) / Math.max(1, chars.length);
    return chars.map(function (ch, i) {
      return { text: ch, start: s + i * step, end: s + (i + 1) * step };
    });
  }

  function explode(units) {
    var out = [];
    for (var i = 0; i < units.length; i++) {
      var u = units[i], arr = Array.from(String(u.text || ''));
      var span = Math.max(0.001, u.end - u.start);
      for (var j = 0; j < arr.length; j++) {
        out.push({ text: arr[j], start: u.start + span * j / arr.length, end: u.start + span * (j + 1) / arr.length });
      }
    }
    return out;
  }

  function fillOf(u, t) {
    if (t >= u.end) return 1;
    if (t <= u.start) return 0;
    return (t - u.start) / Math.max(0.001, u.end - u.start);
  }

  function rowWidth(g, units, font, tracking) {
    var w = 0;
    for (var i = 0; i < units.length; i++) {
      w += mw(g, font, units[i].text) + (i < units.length - 1 ? tracking : 0);
    }
    return w;
  }

  function layoutRows(g, units, maxW, baseFs, family, weight, tracking, maxRows) {
    var fs = baseFs, rows, guard = 0;
    do {
      var font = weight + ' ' + fs + 'px ' + family;
      rows = [[]];
      var w = 0;
      for (var i = 0; i < units.length; i++) {
        var uw = mw(g, font, units[i].text) + tracking;
        if (w + uw > maxW && rows[rows.length - 1].length) { rows.push([]); w = 0; }
        rows[rows.length - 1].push(units[i]);
        w += uw;
      }
      if (rows.length <= maxRows) break;
      fs *= 0.9;
      guard++;
    } while (guard < 16);
    return { fs: fs, rows: rows, font: weight + ' ' + fs + 'px ' + family };
  }

  /* 尽量排成一行：缩字号直到塞得下，塞不下返回 null 交给两行排版 */
  function fitSingleRow(g, units, maxW, baseFs, family, weight, trackingRatio) {
    var fs = baseFs, floor = baseFs * 0.56;
    for (var i = 0; i < 12; i++) {
      var font = weight + ' ' + fs + 'px ' + family;
      if (rowWidth(g, units, font, fs * (trackingRatio || 0)) <= maxW) {
        return { fs: fs, rows: [units], font: font };
      }
      fs *= 0.93;
      if (fs < floor) break;
    }
    return null;
  }

  /* 统一逐字绘制：颜色按每个字自己的进度推进 */
  function drawUnits(g, units, x, y, font, pal, t, opt) {
    opt = opt || {};
    g.font = font;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    var tracking = opt.tracking || 0;
    var total = rowWidth(g, units, font, tracking);
    var sx = opt.align === 'center' ? x - total / 2 : (opt.align === 'right' ? x - total : x);
    var cx = sx;

    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      var w = mw(g, font, u.text);
      var f = fillOf(u, t);
      var col;
      if (opt.color) col = opt.color;
      else if (f >= 0.999) col = opt.sung || pal.fg;
      else if (f <= 0.001) col = rgba(opt.unsung || pal.fg, opt.dim == null ? 0.24 : opt.dim);
      else col = opt.active || pal.accent;

      var dy = opt.dy ? opt.dy(u, i, f) : 0;
      var sc = opt.scale ? opt.scale(u, i, f) : 1;
      var rot = opt.rotate ? opt.rotate(u, i, f) : 0;

      g.save();
      g.translate(cx + w / 2, y + dy);
      if (rot) g.rotate(rot);
      if (sc !== 1) g.scale(sc, sc);
      g.fillStyle = col;
      if (opt.blur) { g.shadowColor = rgba(pal.glow, opt.glowAlpha || 0.45); g.shadowBlur = opt.blur; }
      if (opt.stroke) { g.lineWidth = opt.stroke; g.strokeStyle = opt.strokeColor || pal.bg; g.strokeText(u.text, -w / 2, 0); }
      g.fillText(u.text, -w / 2, 0);
      g.restore();

      cx += w + tracking;
    }
    return total;
  }

  /* ------------------------------------------------------------------ 调色存储 */

  var livePal = {};
  var LS = 'mjmj.pvPal.';

  function getPal(style) {
    if (livePal[style]) return livePal[style];
    var base = DEFAULTS[style] || DEFAULTS.pvtypo;
    var p = {};
    for (var k in base) p[k] = base[k];
    try {
      var saved = JSON.parse(localStorage.getItem(LS + style) || 'null');
      if (saved) for (var k2 in base) if (saved[k2]) p[k2] = saved[k2];
    } catch (e) {}
    livePal[style] = p;
    return p;
  }
  function setPal(style, patch) {
    var p = getPal(style);
    for (var k in patch) if (patch[k]) p[k] = patch[k];
    try { localStorage.setItem(LS + style, JSON.stringify(p)); } catch (e) {}
    livePal[style] = p;
    return p;
  }
  function resetPal(style) {
    try { localStorage.removeItem(LS + style); } catch (e) {}
    delete livePal[style];
    return getPal(style);
  }

  /* ------------------------------------------------------------------ 画布管理 */

  var cv = null, g = null, dpr = 1, cw = 0, ch = 0;
  var activeStyle = '';
  var lastIdx = -1;

  function ensureCanvas() {
    if (!cv) {
      cv = document.getElementById('lyric-pv');
      if (!cv) {
        cv = document.createElement('canvas');
        cv.id = 'lyric-pv';
        cv.setAttribute('aria-hidden', 'true');
        document.body.appendChild(cv);
      }
      g = cv.getContext('2d');
    }
    var w = window.innerWidth, h = window.innerHeight;
    var d = Math.min(window.devicePixelRatio || 1, 2);
    if (cw !== w || ch !== h || dpr !== d) {
      cw = w; ch = h; dpr = d;
      cv.width = Math.max(1, Math.round(w * d));
      cv.height = Math.max(1, Math.round(h * d));
      cv.style.width = w + 'px';
      cv.style.height = h + 'px';
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  }

  /* ------------------------------------------------------------------ 节拍 */

  var beatCache = { bass: 0, energy: 0, tick: 0 };
  function beatNow() {
    if (--beatCache.tick > 0) return beatCache;
    var st = window.getComputedStyle(document.documentElement);
    var b = parseFloat(st.getPropertyValue('--bass')) || 0;
    var e = parseFloat(st.getPropertyValue('--energy')) || 0;
    beatCache = { bass: b, energy: e, tick: 4 };
    return beatCache;
  }

  /* ------------------------------------------------------------------ 找当前行 */

  function findIndex(lines, t) {
    var lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      var m = (lo + hi) >> 1;
      if ((lines[m].time || 0) <= t + 0.02) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans;
  }

  /* ==================================================================
   * 主题一 · 文字PV（日式排版 / 框线 / 尘埃 / 竖排注脚）
   * ================================================================== */
  function themeTypo(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;
    var pad = Math.min(W, H) * 0.07;
    var unit = Math.min(W, H);

    g.fillStyle = rgba(pal.bg, 0.95);
    g.fillRect(0, 0, W, H);

    /* 细尘 */
    g.fillStyle = rgba(pal.fg, 0.07);
    for (var i = 0; i < 110; i++) {
      var rx = rnd(i * 3.7 + 1), ry = rnd(i * 8.1 + 5);
      g.fillRect(rx * W, ry * H, i % 7 === 0 ? 2 : 1, i % 7 === 0 ? 2 : 1);
    }

    /* 框线 */
    var bx = pad * 0.8, by = pad * 0.8, bw = W - pad * 1.6, bh = H - pad * 1.6;
    g.strokeStyle = rgba(pal.fg, 0.13);
    g.lineWidth = 1;
    g.strokeRect(bx, by, bw, bh);

    /* 四角刻度 */
    var cl = Math.min(W, H) * 0.04;
    g.strokeStyle = rgba(pal.accent, 0.85);
    g.lineWidth = 2;
    [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]].forEach(function (c) {
      g.beginPath();
      g.moveTo(c[0] + c[2] * cl, c[1]);
      g.lineTo(c[0], c[1]);
      g.lineTo(c[0], c[1] + c[3] * cl);
      g.stroke();
    });

    /* 角标 */
    g.font = '600 11px ' + F_MONO;
    g.fillStyle = rgba(pal.fg, 0.42);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText('JIZURA / LYRIC PV', bx + 10, by + 10);
    g.textAlign = 'right';
    g.fillText(String(S.idx + 1).padStart(2, '0') + ' / ' + String(S.total).padStart(2, '0'), bx + bw - 10, by + 10);

    /* 背景巨字 */
    if (units.length) {
      var ghost = units[units.length > 2 ? 1 : 0];
      g.save();
      g.globalAlpha = 0.055;
      g.translate(W * 0.5, H * 0.55);
      g.rotate(-0.12);
      g.font = '900 ' + Math.min(H * 0.7, W * 0.7) + 'px ' + F_HEAVY;
      g.fillStyle = pal.fg;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(ghost.text, 0, 0);
      g.restore();
    }

    /* 主字块 */
    var maxW = W - pad * 3.6;
    var baseFs = Math.min(H * 0.15, W * 0.17);
    var L = layoutRows(g, units, maxW, baseFs, F_HEAVY, '900', 0, 2);
    var fs = L.fs, rows = L.rows, font = L.font;
    var lh = fs * 1.26;
    var top = H * 0.5 - (lh * rows.length) / 2 + fs * 0.76;
    var variant = S.idx % 3;

    var align = variant === 0 ? 'center' : 'left';
    var edge = pad * 1.2;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var x = align === 'center' ? W / 2 : edge + (r === 1 ? fs * 0.45 : 0);

      /* 色分离残影 */
      g.save();
      g.globalAlpha = 0.16 + S.beatScore * 0.14;
      drawUnits(g, row, x + 2 + S.beatScore * 3, y, font, pal, t, { align: align, tracking: fs * 0.01, color: pal.accent });
      drawUnits(g, row, x - 2 - S.beatScore * 3, y, font, pal, t, { align: align, tracking: fs * 0.01, color: '#29e0ff' });
      g.restore();

      drawUnits(g, row, x, y, font, pal, t, {
        align: align,
        tracking: fs * 0.01,
        sung: pal.fg,
        unsung: pal.fg,
        dim: 0.2,
        active: pal.accent,
        blur: 8 + S.beatScore * 22,
        glowAlpha: 0.5
      });
    }

    /* 上一句竖排注脚 */
    if (S.prev && S.prev.text && S.prev.text !== '......') {
      g.save();
      g.translate(W - bx - 12, by + 58);
      g.rotate(Math.PI / 2);
      g.font = '400 10px ' + F_MONO;
      g.fillStyle = rgba(pal.fg, 0.3);
      g.textAlign = 'left';
      g.textBaseline = 'top';
      g.fillText(String(S.prev.text).slice(0, 16), 0, 0);
      g.restore();
    }

    /* 下一句预告（左下角，等宽小字） */
    if (S.next && S.next.text && S.next.text !== '......') {
      g.save();
      g.font = '400 11px ' + F_MONO;
      g.fillStyle = rgba(pal.fg, 0.34);
      g.textAlign = 'left';
      g.textBaseline = 'bottom';
      g.fillText('NEXT · ' + String(S.next.text).slice(0, 20), bx + 12, by + bh - 16);
      g.restore();
    }

    /* 进度 */
    g.fillStyle = rgba(pal.fg, 0.1);
    g.fillRect(bx, by + bh - 3, bw, 1);
    g.fillStyle = rgba(pal.accent, 0.9);
    g.fillRect(bx, by + bh - 3, bw * S.lineP, 1);
  }

  /* ==================================================================
   * 主题二 · 动态文字（大色块 / 斜线 / 逐组入场）
   * ================================================================== */
  function themeKinetic(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    g.fillStyle = rgba(pal.bg, 0.96);
    g.fillRect(0, 0, W, H);

    /* 斜线背景 */
    g.save();
    g.globalAlpha = 0.1;
    g.strokeStyle = pal.accent;
    g.lineWidth = 1;
    var off = (t * 46) % 96;
    for (var x = -H; x < W + H; x += 96) {
      g.beginPath();
      g.moveTo(x + off, 0);
      g.lineTo(x + off - H * 0.55, H);
      g.stroke();
    }
    g.restore();

    /* 分组：每 3~4 个词一块 */
    var groups = [];
    var per = Math.max(2, Math.ceil(units.length / 3));
    for (var i = 0; i < units.length; i += per) groups.push(units.slice(i, i + per));
    if (!groups.length) groups.push([]);

    var maxW = W * 0.8;
    var maxH = H * 0.64;
    var gap = Math.min(H * 0.035, 26);
    var sizes = groups.map(function (gr) {
      var fs = Math.min(H * 0.22, W * 0.26);
      var guard = 0;
      while (guard++ < 40 && rowWidth(g, gr, '800 ' + fs + 'px ' + F_HEAVY, fs * 0.02) > maxW) fs *= 0.92;
      return fs;
    });
    var totalH = 0;
    for (var si = 0; si < sizes.length; si++) totalH += sizes[si] * 1.1;
    totalH += gap * Math.max(0, groups.length - 1);
    if (totalH > maxH) {
      var kk = maxH / totalH;
      for (var sj = 0; sj < sizes.length; sj++) sizes[sj] *= kk;
      totalH = maxH;
    }

    var y = H * 0.5 - totalH / 2;

    for (var k = 0; k < groups.length; k++) {
      var gr = groups[k], fs = sizes[k];
      var lineH = fs * 1.1;
      var cy = y + lineH / 2 + fs * 0.34;
      y += lineH + gap;

      var since = t - (gr[0] ? gr[0].start : t);
      if (since < -0.05) continue;              /* 还没唱到就不画，避免满屏乱入 */
      var enter = easeOut(since / 0.26);

      var font = '800 ' + fs + 'px ' + F_HEAVY;
      var dir = k % 2 === 0 ? -1 : 1;
      var bw = rowWidth(g, gr, font, fs * 0.02) + fs * 0.62;
      var x = W / 2 + (1 - enter) * dir * Math.min(W * 0.12, 84);

      g.save();
      g.globalAlpha = enter;

      /* 色块 */
      g.fillStyle = rgba(pal.accent, 0.12 + S.beatScore * 0.2);
      g.fillRect(x - bw / 2, cy - fs * 0.8, bw, fs);

      /* 左边编号 */
      g.font = '600 10px ' + F_MONO;
      g.fillStyle = rgba(pal.fg, 0.5);
      g.textAlign = 'right';
      g.textBaseline = 'middle';
      g.fillText('0' + (k + 1), x - bw / 2 - 10, cy);

      drawUnits(g, gr, x, cy, font, pal, t, {
        align: 'center',
        tracking: fs * 0.02,
        sung: pal.fg,
        unsung: pal.fg,
        dim: 0.26,
        active: pal.accent,
        blur: 14 + S.beatScore * 18,
        dy: function (u, i2, f) {
          var sc = t - u.start;
          var pop = sc > 0 ? Math.exp(-sc * 6) : 0;
          return -pop * fs * 0.14;
        },
        scale: function (u, i2, f) {
          var sc = t - u.start;
          var pop = sc > 0 ? Math.exp(-sc * 7) : 0;
          return 1 + pop * 0.1 + S.beatScore * 0.02;
        }
      });
      g.restore();
    }

    /* 角标 */
    g.save();
    g.font = '600 10px ' + F_MONO;
    g.fillStyle = rgba(pal.fg, 0.32);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText('KINETIC / ' + String(S.idx + 1).padStart(2, '0'), Math.min(W, H) * 0.05, Math.min(W, H) * 0.05);
    g.restore();
  }

  /* ==================================================================
   * 主题三 · 和风（竖排 / 纸纹 / 朱印 / 花瓣）
   * ================================================================== */
  function themeWa(g, W, H, S) {
    var pal = S.pal, t = S.t;
    var chars = explode(S.units);

    g.fillStyle = rgba(pal.bg, 0.97);
    g.fillRect(0, 0, W, H);

    /* 竖细线 */
    g.strokeStyle = rgba(pal.fg, 0.07);
    g.lineWidth = 1;
    var step = Math.min(W * 0.12, 110);
    for (var x = W * 0.06; x < W; x += step) {
      g.beginPath();
      g.moveTo(x, H * 0.12);
      g.lineTo(x, H * 0.88);
      g.stroke();
    }

    /* 花瓣 */
    for (var p = 0; p < 9; p++) {
      var ph = rnd(p * 5.1);
      var px = (rnd(p * 2.3) * W + Math.sin(t * 0.35 + ph * 6.28) * 34 + W) % W;
      var py = ((t * 16 + ph * (H + 120)) % (H + 120)) - 60;
      g.save();
      g.translate(px, py);
      g.rotate(t * 0.5 + ph * 3);
      g.fillStyle = rgba(pal.accent, 0.22);
      g.beginPath();
      g.ellipse(0, 0, 7, 3.4, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }

    /* 竖排正文：右起，每列 7 字 */
    var fs = clamp(Math.min(W * 0.1, H * 0.075), 18, 72);
    var perCol = Math.max(3, Math.floor((H * 0.72) / (fs * 1.16)));
    var cols = [];
    for (var i = 0; i < chars.length; i += perCol) cols.push(chars.slice(i, i + perCol));

    var rowsN = Math.min(perCol, chars.length);
    var colGap = fs * 2.05;
    var rightX = W * 0.8;
    var topY = H * 0.5 - (rowsN * fs * 1.16) / 2 + fs * 0.32;

    for (var c = 0; c < cols.length; c++) {
      var col = cols[c];
      var cx = rightX - c * colGap;
      for (var j = 0; j < col.length; j++) {
        var u = col[j], f = fillOf(u, t);
        var y = topY + j * fs * 1.16;
        var enter = easeOut((t - u.start) / 0.22);
        g.save();
        g.font = '500 ' + fs + 'px ' + F_SERIF;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.globalAlpha = 0.35 + 0.65 * enter;
        if (f >= 1) g.fillStyle = pal.fg;
        else if (f <= 0) g.fillStyle = rgba(pal.fg, 0.42);
        else g.fillStyle = pal.accent;
        if (f > 0 && f < 1) { g.shadowColor = rgba(pal.glow, 0.6); g.shadowBlur = 16; }
        g.fillText(u.text, cx, y + (1 - enter) * 14);
        g.restore();
      }
      /* 列尾细线 */
      g.strokeStyle = rgba(pal.fg, 0.16);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx, topY + col.length * fs * 1.16 - fs * 0.2);
      g.lineTo(cx, topY + col.length * fs * 1.16 + fs * 0.5);
      g.stroke();
    }

    /* 朱印 */
    var sealS = clamp(fs * 1.1, 32, 54);
    var sx = W * 0.9, sy = H * 0.84;
    g.save();
    g.translate(sx, sy);
    g.rotate(-0.04);
    g.fillStyle = rgba(pal.accent, 0.92);
    g.fillRect(-sealS / 2, -sealS / 2, sealS, sealS);
    g.fillStyle = rgba('#ffffff', 0.92);
    g.font = '700 ' + (sealS * 0.52) + 'px ' + F_SERIF;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('歌', 0, sealS * 0.02);
    g.restore();

    /* 左下一行小字（上一句） */
    if (S.prev && S.prev.text && S.prev.text !== '......') {
      g.save();
      g.font = '400 12px ' + F_SERIF;
      g.fillStyle = rgba(pal.fg, 0.34);
      g.textAlign = 'left';
      g.textBaseline = 'bottom';
      g.fillText(String(S.prev.text).slice(0, 26), W * 0.08, H * 0.9);
      g.restore();
    }
  }

  /* ==================================================================
   * 主题四 · 波普（网点 / 厚描边 / 弹跳）
   * ================================================================== */
  function themePop(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;
    var dark = isDark(pal.bg);

    g.fillStyle = rgba(pal.bg, 0.97);
    g.fillRect(0, 0, W, H);

    /* 网点 */
    g.fillStyle = rgba(pal.fg, dark ? 0.09 : 0.08);
    var sp = 20;
    for (var yy = sp / 2; yy < H; yy += sp) {
      for (var xx = sp / 2; xx < W; xx += sp) {
        var rr = 1.6 + 1.4 * Math.sin(xx * 0.01 + yy * 0.01 + t * 0.6);
        g.beginPath();
        g.arc(xx, yy, Math.max(0.6, rr), 0, Math.PI * 2);
        g.fill();
      }
    }

    /* 星芒 */
    g.save();
    g.translate(W * 0.5, H * 0.5);
    g.rotate(t * 0.12);
    g.fillStyle = rgba(pal.glow, dark ? 0.12 : 0.22);
    for (var i = 0; i < 16; i++) {
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(H * 0.36, -7);
      g.lineTo(H * 0.36, 7);
      g.closePath();
      g.rotate(Math.PI * 2 / 16);
      g.fill();
    }
    g.restore();

    var maxW = W * 0.8;
    var baseFs = Math.min(H * 0.16, W * 0.18);
    var L = layoutRows(g, units, maxW, baseFs, F_HEAVY, '900', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '900 ' + fs + 'px ' + F_HEAVY;
    var lh = fs * 1.34;
    var top = H * 0.5 - (lh * rows.length) / 2 + fs * 0.74;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var x = W / 2 + (r === 1 ? fs * 0.18 : -fs * 0.1);

      /* 投影块 */
      g.save();
      g.globalAlpha = 0.9;
      drawUnits(g, row, x + fs * 0.09, y + fs * 0.08, font, pal, t, {
        align: 'center', tracking: fs * 0.03, color: pal.accent
      });
      g.restore();

      /* 粉笔描边 + 主体 */
      drawUnits(g, row, x, y, font, pal, t, {
        align: 'center',
        tracking: fs * 0.03,
        sung: pal.fg,
        unsung: pal.fg,
        dim: 0.3,
        active: pal.accent,
        stroke: fs * 0.14,
        strokeColor: pal.bg,
        dy: function (u, i2, f) {
          var since = t - u.start;
          var pop = since > 0 ? Math.max(0, 1 - since / 0.42) : 0;
          return -Math.sin(pop * Math.PI) * fs * 0.22 + Math.sin(t * 3 + i2) * fs * 0.012;
        },
        scale: function (u, i2, f) {
          var since = t - u.start;
          var pop = since > 0 ? Math.max(0, 1 - since / 0.3) : 0;
          return 1 + pop * 0.18;
        }
      });
    }

    /* 边缘贴纸 */
    g.save();
    g.globalAlpha = 0.9;
    g.font = '900 12px ' + F_HEAVY;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillStyle = rgba(pal.accent, 0.95);
    g.fillText('PV 04', W * 0.07, H * 0.08);
    g.restore();
  }

  /* ==================================================================
   * 主题五 · 叙事（衬线 / 宽字距 / 渐显 / 细线）
   * ================================================================== */
  function themeBallad(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    var grad = g.createRadialGradient(W * 0.5, H * 0.46, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    grad.addColorStop(0, rgba(pal.bg, 0.84));
    grad.addColorStop(1, rgba(pal.bg, 0.97));
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);

    /* 柔光 */
    g.save();
    g.globalAlpha = 0.1 + S.beatScore * 0.12;
    var rg = g.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.min(W, H) * 0.5);
    rg.addColorStop(0, rgba(pal.accent, 1));
    rg.addColorStop(1, rgba(pal.accent, 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);
    g.restore();

    var maxW = W * 0.78;
    var baseFs = Math.min(H * 0.1, W * 0.12);
    var L = layoutRows(g, units, maxW, baseFs, F_SERIF, '400', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '400 ' + fs + 'px ' + F_SERIF;
    var tracking = fs * 0.06;
    var lh = fs * 1.5;
    var top = H * 0.5 - (lh * rows.length) / 2 + fs * 0.72;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      drawUnits(g, row, W / 2, y, font, pal, t, {
        align: 'center',
        tracking: tracking,
        sung: pal.fg,
        unsung: pal.fg,
        dim: 0.22,
        active: pal.accent,
        blur: 18,
        glowAlpha: 0.35,
        dy: function (u, i2, f) {
          var since = t - u.start;
          var e = easeOut(since / 0.5);
          return (1 - e) * fs * 0.35;
        }
      });
    }

    /* 细线 + 进度点 */
    var lineY = top + (rows.length - 1) * lh + fs * 0.86;
    var fullW = Math.min(W * 0.44, rowWidth(g, rows[0] || [], font, tracking) + fs * 0.6);
    g.fillStyle = rgba(pal.fg, 0.14);
    g.fillRect(W / 2 - fullW / 2, lineY, fullW, 1);
    g.fillStyle = rgba(pal.accent, 0.85);
    g.fillRect(W / 2 - fullW / 2, lineY, fullW * S.lineP, 1);

    /* 下一句预览 */
    if (S.next && S.next.text && S.next.text !== '......') {
      g.save();
      g.globalAlpha = 0.28;
      g.font = '400 ' + (fs * 0.52) + 'px ' + F_SERIF;
      g.fillStyle = pal.fg;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.fillText(String(S.next.text).slice(0, 30), W / 2, lineY + fs * 0.5);
      g.restore();
    }
  }

  /* ==================================================================
   * 主题六 · 恐怖（抖动 / 扫描撕裂 / 血滴）
   * ================================================================== */
  function themeHorror(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    g.fillStyle = rgba(pal.bg, 0.99);
    g.fillRect(0, 0, W, H);

    /* 暗角 */
    var vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.15, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, rgba(pal.bg, 0.95));
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    var maxW = W * 0.76;
    var baseFs = Math.min(H * 0.14, W * 0.16);
    var L = layoutRows(g, units, maxW, baseFs, F_SERIF, '700', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '700 ' + fs + 'px ' + F_SERIF;
    var tracking = fs * 0.02;
    var lh = fs * 1.52;
    var top = H * 0.5 - (lh * (rows.length - 1)) / 2 + fs * 0.36;
    var flick = 0.86 + rnd(Math.floor(t * 11)) * 0.14;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;

      /* 撕裂：两条横向切片错位重影（整行还没开口时不撕，避免未唱的字先红） */
      if (t >= (row[0] ? row[0].start : 0) - 0.1) {
        for (var band = 0; band < 2; band++) {
          var by = y - fs * 0.82 + band * fs * 0.58;
          g.save();
          g.beginPath();
          g.rect(0, by, W, fs * 0.36);
          g.clip();
          g.globalAlpha = 0.32 * flick;
          drawUnits(g, row, W / 2 + (rnd(band * 3 + r + S.idx) - 0.5) * 34, y, font, pal, t, {
            align: 'center', color: pal.accent, tracking: tracking
          });
          g.restore();
        }
      }

      /* 主体：逐字抖动 + 血滴 */
      g.save();
      g.globalAlpha = flick;
      var total = rowWidth(g, row, font, tracking);
      var px = W / 2 - total / 2;

      for (var i2 = 0; i2 < row.length; i2++) {
        var u = row[i2];
        var w = mw(g, font, u.text);
        var f = fillOf(u, t);
        var jx = (rnd(i2 * 7.3 + S.idx * 3.1) - 0.5) * 3.2;
        var jy = (rnd(i2 * 11.7 + S.idx * 1.7) - 0.5) * 3.2 + Math.sin(t * 7 + i2) * 1.1;

        g.font = font;
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        g.save();
        g.translate(px + w / 2 + jx, y + jy);
        g.rotate((rnd(i2 * 3.1 + S.idx) - 0.5) * 0.05);
        if (f > 0 && f < 1) { g.shadowColor = rgba(pal.glow, 0.8); g.shadowBlur = 14; }
        g.fillStyle = f >= 0.999 ? pal.fg : (f <= 0.001 ? rgba(pal.fg, 0.14) : pal.accent);
        g.fillText(u.text, 0, 0);
        g.restore();

        if (f > 0.3) {
          var dl = f * fs * (0.18 + rnd(i2 * 5.7) * 0.42);
          g.fillStyle = rgba(pal.accent, 0.45);
          g.fillRect(px + w * 0.5, y + fs * 0.06, Math.max(1, fs * 0.03), dl);
        }
        px += w + tracking;
      }
      g.restore();
    }
    g.globalAlpha = 1;

    /* 细红框 + 角标 */
    var pad2 = Math.min(W, H) * 0.06;
    g.strokeStyle = rgba(pal.accent, 0.26);
    g.lineWidth = 1;
    g.strokeRect(pad2, pad2, W - pad2 * 2, H - pad2 * 2);
    g.font = '600 10px ' + F_MONO;
    g.fillStyle = rgba(pal.accent, 0.5);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText('SIDE ' + String(S.idx + 1).padStart(2, '0') + ' — REC', pad2 + 10, pad2 + 10);
  }

  /* ==================================================================
   * 主题七 · 透明回声（空心字 / 多重残影 / 玻璃质感）
   *   未唱的字几乎透明，只留一圈轮廓；唱到的字一层层实起来，
   *   身后拖出 4 层向右下溢散的残影，像玻璃里的回声。
   * ================================================================== */
  function themeEcho(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    /* 底：近黑 + 中心冷光 */
    g.fillStyle = rgba(pal.bg, 0.97);
    g.fillRect(0, 0, W, H);

    var rg = g.createRadialGradient(W * 0.5, H * 0.48, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    rg.addColorStop(0, rgba(pal.glow, 0.09 + S.beatScore * 0.09));
    rg.addColorStop(0.6, rgba(pal.bg, 0));
    rg.addColorStop(1, rgba(pal.bg, 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);

    /* 上一句留在背后的淡残影（压到几乎只是气） */
    if (S.prev && S.prev.text && String(S.prev.text) !== '......') {
      g.save();
      g.globalAlpha = 0.022;
      g.font = '800 ' + Math.min(H * 0.15, W * 0.16) + 'px ' + F_HEAVY;
      g.fillStyle = pal.fg;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(S.prev.text).slice(0, 16), W * 0.5, H * 0.66);
      g.restore();
    }

    var maxW = W * 0.8;
    var baseFs = Math.min(H * 0.15, W * 0.17);
    /* 先尽量排成一行（缩字号），排不下再退两行，避免只剩两个字吊在第二行 */
    var oneFont = '', oneFs = baseFs, probe = baseFs;
    var allW = 0;
    for (var guard = 0; guard < 8; guard++) {
      oneFont = '800 ' + probe + 'px ' + F_HEAVY;
      allW = rowWidth(g, units, oneFont, probe * 0.05);
      if (allW <= maxW) break;
      probe *= 0.92;
    }
    var L;
    if (allW <= maxW) {
      oneFs = probe;
      L = { fs: oneFs, rows: [units], font: oneFont };
    } else {
      L = layoutRows(g, units, maxW, baseFs, F_HEAVY, '800', 0, 2);
    }
    var fs = L.fs, rows = L.rows;
    var font = '800 ' + fs + 'px ' + F_HEAVY;
    var tracking = fs * 0.05;
    var lh = fs * 1.34;
    var top = H * 0.5 - (lh * (rows.length - 1)) / 2;
    var beat = S.beatScore;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var total = rowWidth(g, row, font, tracking);
      var x0 = W / 2 - total / 2;

      g.save();
      g.font = font;
      g.textAlign = 'left';
      g.textBaseline = 'middle';

      /* 残影：越远越淡越糊，偏移跟着低频推一点 */
      for (var k = 4; k >= 1; k--) {
        var off = fs * (0.045 + 0.03 * k) * (1 + beat * 0.45);
        g.save();
        g.globalAlpha = 0.12 / k + 0.015;
        g.shadowColor = rgba(pal.glow, 0.5);
        g.shadowBlur = 5 + k * 5;
        g.fillStyle = rgba(k % 2 ? pal.ghost : pal.accent, 0.9);
        var ex = x0 + off;
        for (var i2 = 0; i2 < row.length; i2++) {
          var u2 = row[i2];
          var w2 = mw(g, font, u2.text);
          g.fillText(u2.text, ex, y + off * 0.32);
          ex += w2 + tracking;
        }
        g.restore();
      }

      /* 本体：空心 + 极淡玻璃填充 */
      var cx = x0;
      for (var i = 0; i < row.length; i++) {
        var u = row[i];
        var w = mw(g, font, u.text);
        var f = fillOf(u, t);
        var sung = f >= 0.999;

        g.save();
        g.lineJoin = 'round';
        g.lineWidth = Math.max(1.1, fs * 0.026);
        g.strokeStyle = rgba(sung ? pal.fg : pal.ghost, 0.16 + 0.74 * f);
        g.strokeText(u.text, cx, y);
        g.fillStyle = rgba(sung ? pal.accent : pal.fg, 0.07 + 0.15 * f);
        g.fillText(u.text, cx, y);

        if (f > 0 && f < 1) {
          g.shadowColor = rgba(pal.glow, 0.8);
          g.shadowBlur = fs * 0.26;
          g.strokeStyle = rgba(pal.accent, 0.8);
          g.strokeText(u.text, cx, y);
        }
        g.restore();
        cx += w + tracking;
      }
      g.restore();
    }

    /* 下一句，压得很淡 */
    if (S.next && S.next.text && String(S.next.text) !== '......') {
      g.save();
      g.globalAlpha = 0.16;
      g.font = '400 ' + (fs * 0.42) + 'px ' + F_SANS;
      g.fillStyle = pal.fg;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.fillText(String(S.next.text).slice(0, 26), W / 2, top + (rows.length - 1) * lh + fs * 0.78);
      g.restore();
    }
  }

  /* ==================================================================
   * 主题八 · 霓虹灯管（空心玻璃管 + 外发光 + 轻微闪烁）
   * ================================================================== */
  function themeNeon(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    g.fillStyle = rgba(pal.bg, 0.98);
    g.fillRect(0, 0, W, H);

    var rg = g.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.62);
    rg.addColorStop(0, rgba(pal.glow, 0.07 + S.beatScore * 0.10));
    rg.addColorStop(1, rgba(pal.bg, 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);

    var maxW = W * 0.82;
    var baseFs = Math.min(H * 0.15, W * 0.17);
    var L = fitSingleRow(g, units, maxW, baseFs, F_HEAVY, '800', 0.045) ||
      layoutRows(g, units, maxW, baseFs, F_HEAVY, '800', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '800 ' + fs + 'px ' + F_HEAVY;
    var tracking = fs * 0.045;
    var lh = fs * 1.36;
    var top = H * 0.5 - (lh * (rows.length - 1)) / 2;
    var flick = 0.9 + rnd(Math.floor(t * 9)) * 0.1;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var x = W / 2 - rowWidth(g, row, font, tracking) / 2;

      g.save();
      g.font = font;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.lineJoin = 'round';

      for (var i = 0; i < row.length; i++) {
        var u = row[i];
        var w = mw(g, font, u.text);
        var f = fillOf(u, t);
        var lit = f >= 0.999;
        var hot = f > 0 && f < 1;

        /* 玻璃管外面的光 */
        g.save();
        g.shadowColor = rgba(pal.accent, 0.95);
        g.shadowBlur = lit ? fs * 0.42 * flick : (hot ? fs * 0.5 : fs * 0.16);
        g.strokeStyle = rgba(pal.accent, lit ? 0.95 : (hot ? 0.9 : 0.16 + f * 0.5));
        g.lineWidth = Math.max(1.6, fs * 0.042);
        g.strokeText(u.text, x, y);
        g.restore();

        /* 管芯那一道亮线 */
        g.save();
        g.shadowColor = rgba(pal.fg, 0.9);
        g.shadowBlur = lit ? fs * 0.22 : 0;
        g.strokeStyle = rgba(pal.fg, lit ? 0.95 : (hot ? 0.85 : 0.1 + f * 0.35));
        g.lineWidth = Math.max(0.9, fs * 0.014);
        g.strokeText(u.text, x, y);
        g.restore();

        x += w + tracking;
      }

      /* 灯管在地面上的倒影：镜像的空心轮廓，很淡 */
      g.save();
      g.globalAlpha = 0.07;
      g.translate(0, 2 * (y + fs * 0.8));
      g.scale(1, -1);
      g.font = font;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = Math.max(1, fs * 0.03);
      g.strokeStyle = rgba(pal.accent, 0.9);
      g.strokeText(row.map(function (u3) { return u3.text; }).join(''), W / 2, y);
      g.restore();
      g.restore();
    }
  }

  /* ==================================================================
   * 主题九 · 镀铬（金属纵向渐变 + 高光棱线）
   * ================================================================== */
  function themeChrome(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    var bgGrad = g.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, rgba(pal.bg, 0.99));
    bgGrad.addColorStop(0.52, mixHex(pal.bg, pal.accent, 0.045));
    bgGrad.addColorStop(1, rgba(pal.bg, 1));
    g.fillStyle = bgGrad;
    g.fillRect(0, 0, W, H);

    var vg = g.createRadialGradient(W * 0.5, H * 0.46, Math.min(W, H) * 0.1, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
    vg.addColorStop(0, 'rgba(255,255,255,0.028)');
    vg.addColorStop(1, 'rgba(0,0,0,0.55)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    var maxW = W * 0.8;
    var baseFs = Math.min(H * 0.16, W * 0.18);
    var L = fitSingleRow(g, units, maxW, baseFs, F_HEAVY, '900', 0.028) ||
      layoutRows(g, units, maxW, baseFs, F_HEAVY, '900', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '900 ' + fs + 'px ' + F_HEAVY;
    var tracking = fs * 0.028;
    var lh = fs * 1.3;
    var top = H * 0.5 - (lh * (rows.length - 1)) / 2;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var x = W / 2 - rowWidth(g, row, font, tracking) / 2;

      /* 金属渐变：上白 → 中偏冷灰 → 下暗 → 底缘一道反光 */
      var mg = g.createLinearGradient(0, y - fs * 0.78, 0, y + fs * 0.2);
      mg.addColorStop(0, pal.fg);
      mg.addColorStop(0.28, mixHex(pal.fg, pal.accent, 0.35));
      mg.addColorStop(0.5, mixHex(pal.accent, pal.bg, 0.55));
      mg.addColorStop(0.72, mixHex(pal.fg, pal.accent, 0.55));
      mg.addColorStop(1, mixHex(pal.glow, pal.fg, 0.35));

      g.save();
      g.font = font;
      g.textAlign = 'left';
      g.textBaseline = 'middle';

      for (var i = 0; i < row.length; i++) {
        var u = row[i];
        var w = mw(g, font, u.text);
        var f = fillOf(u, t);
        var k = 0.24 + 0.76 * f;

        g.save();
        g.globalAlpha = k;
        /* 打底，让金属字在深底上不糊 */
        g.fillStyle = rgba(pal.bg, 0.7);
        g.fillText(u.text, x, y + fs * 0.015);
        /* 本体 */
        g.fillStyle = mg;
        g.fillText(u.text, x, y);
        /* 顶部棱线高光 */
        g.globalAlpha = k * 0.55;
        g.lineWidth = Math.max(0.8, fs * 0.012);
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.strokeText(u.text, x, y - fs * 0.012);
        g.restore();

        if (f > 0 && f < 1) {
          g.save();
          g.shadowColor = rgba(pal.glow, 0.9);
          g.shadowBlur = fs * 0.35;
          g.fillStyle = rgba(pal.fg, 0.55);
          g.fillText(u.text, x, y);
          g.restore();
        }
        x += w + tracking;
      }
      g.restore();
    }

    /* 水平扫光 */
    var sweep = ((t * 0.22) % 1.6) - 0.3;
    if (sweep > 0 && sweep < 1.2) {
      var sx = W * sweep - W * 0.2;
      var sg = g.createLinearGradient(sx, 0, sx + W * 0.28, 0);
      sg.addColorStop(0, 'rgba(255,255,255,0)');
      sg.addColorStop(0.5, 'rgba(255,255,255,0.16)');
      sg.addColorStop(1, 'rgba(255,255,255,0)');
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = sg;
      g.fillRect(sx, 0, W * 0.28, H);
      g.restore();
    }
  }

  /* ==================================================================
   * 主题十 · 镂空稿纸（方格纸 + 空心凿刻字）
   * ================================================================== */
  function themeStencil(g, W, H, S) {
    var pal = S.pal, t = S.t, units = S.units;

    g.fillStyle = pal.bg;
    g.fillRect(0, 0, W, H);

    /* 方格纸 */
    var cell = Math.max(26, Math.min(W, H) * 0.045);
    g.save();
    g.strokeStyle = rgba(mixHex(pal.bg, pal.fg, 0.5), 0.19);
    g.lineWidth = 1;
    for (var gx = cell; gx < W; gx += cell) {
      g.beginPath(); g.moveTo(Math.round(gx) + 0.5, 0); g.lineTo(Math.round(gx) + 0.5, H); g.stroke();
    }
    for (var gy = cell; gy < H; gy += cell) {
      g.beginPath(); g.moveTo(0, Math.round(gy) + 0.5); g.lineTo(W, Math.round(gy) + 0.5); g.stroke();
    }
    /* 左侧装订线 */
    g.strokeStyle = rgba(mixHex(pal.bg, pal.accent, 0.6), 0.45);
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(cell * 3.2, 0); g.lineTo(cell * 3.2, H); g.stroke();
    g.restore();

    var maxW = W * 0.72;
    var baseFs = Math.min(H * 0.15, W * 0.17);
    var L = fitSingleRow(g, units, maxW, baseFs, F_HEAVY, '900', 0.06) ||
      layoutRows(g, units, maxW, baseFs, F_HEAVY, '900', 0, 2);
    var fs = L.fs, rows = L.rows;
    var font = '900 ' + fs + 'px ' + F_HEAVY;
    var tracking = fs * 0.06;
    var lh = fs * 1.42;
    var top = H * 0.5 - (lh * (rows.length - 1)) / 2;

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var y = top + r * lh;
      var x = W / 2 - rowWidth(g, row, font, tracking) / 2;

      g.save();
      g.font = font;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.lineJoin = 'round';

      for (var i = 0; i < row.length; i++) {
        var u = row[i];
        var w = mw(g, font, u.text);
        var f = fillOf(u, t);

        /* 墨迹渗开的一层 */
        g.save();
        g.globalAlpha = 0.16 + 0.3 * f;
        g.lineWidth = fs * 0.085;
        g.strokeStyle = rgba(pal.fg, 0.55);
        g.strokeText(u.text, x, y);
        g.restore();

        /* 凿刻的笔画：只描边，字里面的方格子透出来 */
        g.save();
        g.globalAlpha = 0.22 + 0.78 * f;
        g.lineWidth = fs * 0.055;
        g.strokeStyle = pal.fg;
        g.strokeText(u.text, x, y);
        g.restore();

        if (f > 0 && f < 1) {
          g.save();
          g.globalAlpha = 0.5;
          g.lineWidth = fs * 0.11;
          g.strokeStyle = rgba(pal.accent, 0.5);
          g.strokeText(u.text, x, y);
          g.restore();
        }
        x += w + tracking;
      }
      g.restore();
    }

    /* 右下角小方章 + 角标 */
    var bs = Math.min(W, H) * 0.072;
    var bx = W - bs - Math.min(W, H) * 0.06;
    var by = H - bs - Math.min(W, H) * 0.06;
    g.save();
    g.strokeStyle = rgba(pal.accent, 0.55);
    g.lineWidth = 1.6;
    g.strokeRect(bx, by, bs, bs);
    g.fillStyle = rgba(pal.accent, 0.75);
    g.font = '700 ' + (bs * 0.42) + 'px ' + F_MONO;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('PV', bx + bs / 2, by + bs / 2);
    g.font = '600 10px ' + F_MONO;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillStyle = rgba(pal.fg, 0.4);
    g.fillText('STENCIL ' + String(S.idx + 1).padStart(2, '0'), Math.min(W, H) * 0.06, Math.min(W, H) * 0.06);
    g.restore();
  }

  /* ------------------------------------------------------------------ 间奏 */

  function drawInterlude(g, W, H, S) {
    var pal = S.pal, t = S.t;
    var dots = S.units.length ? S.units : [];

    g.fillStyle = rgba(pal.bg, 0.94);
    g.fillRect(0, 0, W, H);

    var n = dots.length || 6;
    var gap = Math.min(W * 0.07, 46);
    var cx = W / 2, cy = H * 0.5;
    var startX = cx - (n - 1) * gap / 2;

    g.save();
    g.font = '600 10px ' + F_MONO;
    g.fillStyle = rgba(pal.fg, 0.32);
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText('INTERLUDE', cx, cy - Math.min(H * 0.09, 54));
    g.restore();

    for (var i = 0; i < n; i++) {
      var u = dots[i];
      var f = u ? fillOf(u, t) : 0;
      var x = startX + i * gap;
      var r = Math.min(gap * 0.12, 5);
      g.beginPath();
      g.arc(x, cy, r, 0, Math.PI * 2);
      g.fillStyle = f >= 1 ? rgba(pal.accent, 0.95) : rgba(pal.fg, 0.12 + f * 0.4);
      g.fill();
      if (f > 0 && f < 1) {
        g.beginPath();
        g.arc(x, cy, r + 4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * f);
        g.strokeStyle = rgba(pal.accent, 0.8);
        g.lineWidth = 1.4;
        g.stroke();
      }
    }
  }

  /* ------------------------------------------------------------------ 主循环 */

  function tick() {
    var style = document.body.dataset.lyricStyle || '';
    if (STYLES.indexOf(style) < 0) {
      if (activeStyle) { activeStyle = ''; if (g && cv) g.clearRect(0, 0, cw, ch); }
      return;
    }

    var st = window.Player && window.Player.state;
    var lines = (st && st.lyricsData) || [];
    if (!lines.length) {
      var gg0 = ensureCanvas();
      gg0.clearRect(0, 0, cw, ch);
      if (activeStyle !== style) { activeStyle = style; refreshTune(style); }
      return;
    }

    var gg = ensureCanvas();
    var pal = getPal(style);
    var t = (st.audioEl && st.audioEl.currentTime) || 0;
    var idx = findIndex(lines, t);
    if (idx < 0) idx = 0;

    var cur = lines[idx];
    var next = lines[idx + 1] || null;
    var prev = idx > 0 ? lines[idx - 1] : null;
    var b = beatNow();
    var beatScore = clamp(b.bass * 0.7 + b.energy * 0.5, 0, 1);

    var lineEnd = cur.end || (next ? next.time : cur.time + 4);
    var lineP = clamp((t - cur.time) / Math.max(0.4, lineEnd - cur.time), 0, 1);

    var S = {
      pal: pal,
      t: t,
      idx: idx,
      total: lines.length,
      cur: cur,
      next: next,
      prev: prev,
      units: unitsOf(cur, next),
      beatScore: beatScore,
      lineP: lineP
    };

    var isInterlude = !cur.text || /^[.。·…\s]+$/.test(String(cur.text)) || cur.text === '......';

    if (isInterlude) {
      drawInterlude(gg, cw, ch, S);
    } else if (style === 'pvtypo') {
      themeTypo(gg, cw, ch, S);
    } else if (style === 'pvkinetic') {
      themeKinetic(gg, cw, ch, S);
    } else if (style === 'pvwa') {
      themeWa(gg, cw, ch, S);
    } else if (style === 'pvpop') {
      themePop(gg, cw, ch, S);
    } else if (style === 'pvballad') {
      themeBallad(gg, cw, ch, S);
    } else if (style === 'pvecho') {
      themeEcho(gg, cw, ch, S);
    } else if (style === 'pvneon') {
      themeNeon(gg, cw, ch, S);
    } else if (style === 'pvchrome') {
      themeChrome(gg, cw, ch, S);
    } else if (style === 'pvstencil') {
      themeStencil(gg, cw, ch, S);
    } else {
      themeHorror(gg, cw, ch, S);
    }

    if (activeStyle !== style) { activeStyle = style; refreshTune(style); }
    lastIdx = idx;
  }

  /* ==================================================================
   * 灵动岛 ·「新歌词随心配」配色面板
   * ================================================================== */
  var KEYS = [['bg', '底色'], ['fg', '主色'], ['accent', '高亮'], ['ghost', '辅色'], ['glow', '辉光']];
  var tuneEl = null;

  function hintText(style) {
    return STYLES.indexOf(style) >= 0
      ? '正在给「' + NAME_OF[style] + '」调配色，改一下立刻看得见；每套主题各记一套。'
      : '当前不是 PV 主题。切到「形态」里的任一套（文字PV / 动态文字 / 和风 / 波普 / 叙事 / 恐怖 / 透明回声 / 霓虹灯管 / 镀铬 / 镂空稿纸）就能看到这套配色。';
  }

  function flash(msg) {
    var hint = tuneEl && tuneEl.querySelector('#pvTuneHint');
    if (!hint) return;
    hint.textContent = msg;
    hint.dataset.flash = '1';
    clearTimeout(flash._t);
    flash._t = setTimeout(function () {
      hint.dataset.flash = '';
      hint.textContent = hintText(activeStyle || '');
    }, 2600);
  }

  function refreshTune(style) {
    if (!tuneEl) return;
    var pal = getPal(style || activeStyle || STYLES[0]);
    tuneEl.querySelectorAll('.pv-color').forEach(function (inp) {
      inp.value = pal[inp.dataset.key] || '#000000';
    });
    tuneEl.querySelectorAll('.pv-hex').forEach(function (sp) {
      sp.textContent = (pal[sp.dataset.hex] || '').toUpperCase();
    });
    tuneEl.querySelectorAll('.pv-preset').forEach(function (btn) {
      var p = PRESETS[Number(btn.dataset.p)];
      var same = p && ['bg', 'fg', 'accent'].every(function (k) {
        return String(p.pal[k]).toLowerCase() === String(pal[k]).toLowerCase();
      });
      btn.classList.toggle('active', !!same);
    });
    var hint = tuneEl.querySelector('#pvTuneHint');
    if (hint && !hint.dataset.flash) hint.textContent = hintText(style);
  }

  function applyPalette(patch) {
    var style = activeStyle || STYLES[0];
    setPal(style, patch);
    refreshTune(style);
  }

  function mountTune() {
    var panel = document.getElementById('panelPv');
    if (!panel || panel.querySelector('#pvTune')) { tuneEl = panel && panel.querySelector('#pvTune'); return; }

    tuneEl = document.createElement('div');
    tuneEl.className = 'pv-tune';
    tuneEl.id = 'pvTune';
    tuneEl.innerHTML =
      '<div class="pv-tune-head"><b>新歌词随心配</b><span>给 PV 歌词调配色</span></div>' +
      '<div class="pv-kicker">配色预设</div>' +
      '<div class="pv-presets" id="pvPresets"></div>' +
      '<div class="pv-kicker">手动调配</div>' +
      '<div class="pv-swatches" id="pvSwatches"></div>' +
      '<div class="pv-tune-actions">' +
        '<button type="button" class="pv-mini" id="pvCoverBtn">从封面取色</button>' +
        '<button type="button" class="pv-mini" id="pvResetBtn">恢复默认</button>' +
      '</div>' +
      '<div class="island-hint" id="pvTuneHint">改动即时生效，按主题分别记住；只在 PV 系歌词里起作用。</div>';

    var saveBox = panel.querySelector('.save-btn-container');
    if (saveBox) panel.insertBefore(tuneEl, saveBox); else panel.appendChild(tuneEl);

    var sw = tuneEl.querySelector('#pvSwatches');
    KEYS.forEach(function (k) {
      var row = document.createElement('label');
      row.className = 'pv-swatch';
      row.innerHTML = '<span class="pv-name">' + k[1] + '</span>' +
        '<input type="color" class="pv-color" data-key="' + k[0] + '">' +
        '<span class="pv-hex" data-hex="' + k[0] + '"></span>';
      sw.appendChild(row);
    });

    sw.addEventListener('input', function (e) {
      var inp = e.target.closest('.pv-color');
      if (!inp) return;
      var patch = {};
      patch[inp.dataset.key] = inp.value;
      applyPalette(patch);
    });

    var box = tuneEl.querySelector('#pvPresets');
    PRESETS.forEach(function (p, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pv-preset';
      btn.dataset.p = String(i);
      btn.style.background = 'linear-gradient(135deg,' + p.pal.accent + ' 0%,' + p.pal.glow + ' 48%,' + p.pal.bg + ' 100%)';
      btn.innerHTML = '<span>' + p.name + '</span>';
      btn.addEventListener('click', function () {
        applyPalette(p.pal);
        box.querySelectorAll('.pv-preset').forEach(function (x) { x.classList.remove('active'); });
        btn.classList.add('active');
      });
      box.appendChild(btn);
    });

    tuneEl.querySelector('#pvResetBtn').addEventListener('click', function () {
      var style = activeStyle || STYLES[0];
      resetPal(style);
      refreshTune(style);
      box.querySelectorAll('.pv-preset').forEach(function (x) { x.classList.remove('active'); });
      flash('已恢复这套主题的默认配色');
    });

    tuneEl.querySelector('#pvCoverBtn').addEventListener('click', function () {
      var tr = window.Player && window.Player.state && window.Player.state.currentTrack;
      var url = tr && (tr.picUrl || tr.cover || tr.artwork || (tr.al && tr.al.picUrl));
      var CC = window.MJMJCoverColors;
      if (!url || !CC || typeof CC.extract !== 'function') { flash('还没播放歌曲，拿不到封面，手动挑吧'); return; }
      flash('正在从封面里取色…');
      Promise.resolve(CC.extract(url, 6)).then(function (cols) {
        var list = (cols || []).map(function (c) {
          if (typeof c === 'string') return c;
          if (c && typeof c === 'object' && c.r != null) return '#' + [c.r, c.g, c.b].map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join('');
          return null;
        }).filter(Boolean);
        if (list.length < 2) throw new Error('few colors');
        var sorted = list.slice().sort(function (a, b2) { return luma(a) - luma(b2); });
        var bg = sorted[0], fg = sorted[sorted.length - 1];
        var accent = list.slice().sort(function (a, b2) { return sat(b2) - sat(a); })[0];
        var ghost = sorted[Math.floor(sorted.length / 2)];
        applyPalette({ bg: bg, fg: fg, accent: accent, ghost: ghost, glow: accent });
        flash('已按当前封面重配这套主题');
      }).catch(function () {
        flash('封面取色失败（跨域限制），手动挑更稳');
      });
    });

    refreshTune(activeStyle || STYLES[0]);
  }

  /* ------------------------------------------------------------------ 启动 */

  function boot() {
    mountTune();
    if (typeof window.requestAnimationFrame === 'function') {
      window.addEventListener('resize', function () { mcache.clear(); });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.MJMJLyricPV = {
    tick: tick,
    styles: STYLES,
    presets: PRESETS,
    isActive: function () { return STYLES.indexOf(document.body.dataset.lyricStyle || '') >= 0; },
    getPalette: function (style) { return getPal(style || activeStyle || STYLES[0]); },
    setPalette: function (style, patch) { return setPal(style, patch); },
    resetPalette: function (style) { return resetPal(style); },
    invalidate: function () { mcache.clear(); }
  };
})();