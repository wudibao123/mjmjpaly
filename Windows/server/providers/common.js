// MJMJ · 多平台通用小工具：平台 ID 编解码、封面代理、歌词解析
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');

const ID_RE = /^([a-z0-9]+):(.+)$/i;

/** "qishui:123" → { provider:'qishui', raw:'123' }；没有前缀的一律当网易云（历史 id 都不带前缀） */
function parseId(value) {
  const s = String(value || '').trim();
  const m = ID_RE.exec(s);
  if (!m) return { provider: 'netease', raw: s };
  return { provider: m[1].toLowerCase(), raw: m[2] };
}

/** 统一歌曲 id：平台前缀 + 原始 id，前端拿着它就能回到正确的平台取音源 */
function makeId(provider, raw) {
  return provider === 'netease' ? String(raw) : provider + ':' + String(raw);
}

function qrDataUrl(text) {
  return QRCode.toDataURL(String(text), { width: 260, margin: 1 }).catch(() => '');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

/** 封面地址 → 交给渲染层之前统一去重、补协议 */
function cover(url) {
  if (!url) return '';
  let s = String(url).trim();
  if (s.startsWith('//')) s = 'https:' + s;
  if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
  return /^https?:\/\//i.test(s) ? s : '';
}

/** 汽水那种 { urls: [...], uri } 的图床对象 → 一个可用的地址 */
function imageOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return cover(node);
  const base = Array.isArray(node.urls) && node.urls.length ? node.urls[0] : node.url || '';
  if (!base) return '';
  if (!node.uri) return cover(base);
  let url = base.endsWith('/') ? base + node.uri : base + '/' + node.uri;
  // 抖音图床（douyinpic）不接裸 uri：必须带 ~tplv-… 的模板后缀，否则一律 400 fail to handle request
  if (/douyinpic\.com/i.test(url) && url.indexOf('~tplv') < 0) {
    url += '~tplv-dy-aweme-images:q75.webp';
  }
  return cover(url);
}

function deviceId(dir) {
  const file = path.join(dir, 'device.json');
  const saved = readJson(file, null);
  if (saved && typeof saved.id === 'string' && saved.id) return saved.id;
  const id = crypto.randomBytes(16).toString('hex');
  writeJson(file, { id, createdAt: Date.now() });
  return id;
}

/** LRC/逐字歌词 → [{time, text}]，前端解析器两种都吃，返回原文最关键 */
function pickLyric(...candidates) {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

/**
 * 把各家逐字歌词统一成前端吃的 YRC 格式：
 *   [行起始ms,行时长ms](字绝对ms,字时长ms,0)字...
 *
 * 三种来源都收：
 *  - 波点 AWLRC：  [00:00.000]<0,160>晴<160,160>天
 *  - 酷狗/汽水 KRC：[0,2250]<0,160,0>晴<160,160,0>天
 *  - 网易云 YRC：  [0,2250](0,160,0)晴(160,160,0)天
 * 后两种的字偏移是相对行首，统一换算成绝对毫秒。
 */
function toYrc(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  if (!src.trim()) return '';
  const out = [];
  src.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let lineStart = 0;
    let lineDur = 0;
    let body = '';

    // [mm:ss.xxx] 形式（波点）
    const mmss = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]([\s\S]*)$/.exec(trimmed);
    // [起始ms,时长ms] 形式（酷狗 / 汽水 / 网易云）
    const msms = /^\[(\d+),(\d+)\]([\s\S]*)$/.exec(trimmed);
    if (mmss) {
      const frac = mmss[3] ? Number('0.' + mmss[3]) : 0;
      lineStart = Math.round((Number(mmss[1]) * 60 + Number(mmss[2]) + frac) * 1000);
      body = mmss[4];
    } else if (msms) {
      lineStart = Number(msms[1]);
      lineDur = Number(msms[2]);
      body = msms[3];
    } else {
      return; // 元信息行、空行
    }

    // 已是绝对时间的 (ms,dur,?)字
    let words = [];
    let absolute = false;
    if (/\(\d+,\d+,\d+\)/.test(body)) {
      absolute = true;
      const re = /\((\d+),(\d+),(\d+)\)([^(]*)/g;
      let w;
      while ((w = re.exec(body)) !== null) {
        const wt = w[4];
        if (!wt) continue;
        words.push({ t: wt, s: Number(w[1]), d: Number(w[2]) });
      }
    } else {
      // <相对偏移,dur[,0]>字
      const re = /<(\d+),(\d+)(?:,\d+)?>([^<]*)/g;
      let w;
      while ((w = re.exec(body)) !== null) {
        const wt = w[3];
        if (!wt) continue;
        words.push({ t: wt, s: lineStart + Number(w[1]), d: Number(w[2]) });
      }
    }
    if (!words.length) return;
    if (!lineDur) {
      const last = words[words.length - 1];
      lineDur = Math.max(1, last.s + last.d - lineStart);
    }
    void absolute;
    out.push(
      '[' + lineStart + ',' + lineDur + ']' +
      words.map((w) => '(' + w.s + ',' + Math.max(1, w.d) + ',0)' + w.t).join(''),
    );
  });
  return out.join('\n');
}

/** 逐字歌词 → 行级 LRC（某些平台只给逐字，前端兜底要用行级） */
function yrcToLrc(yrc) {
  const out = [];
  String(yrc || '').split(/\r?\n/).forEach((line) => {
    const m = /^\[(\d+),(\d+)\]([\s\S]*)$/.exec(line.trim());
    if (!m) return;
    const text = m[3].replace(/\(\d+,\d+,\d+\)/g, '').trim();
    if (!text) return;
    const ms = Number(m[1]);
    const mm = String(Math.floor(ms / 60000)).padStart(2, '0');
    const ss = ((ms % 60000) / 1000).toFixed(3).padStart(6, '0');
    out.push('[' + mm + ':' + ss + ']' + text);
  });
  return out.join('\n');
}

/** 音质档位：前端只给三档，各平台自己映射到它的叫法 */
const QUALITY_ORDER = { standard: 0, high: 1, lossless: 2, hires: 3 };

/** 取出不超过偏好档位的候选（从高到低），用于「拿不到就降级」 */
function qualityChain(prefer, available) {
  const want = QUALITY_ORDER[String(prefer || 'standard')] ?? 0;
  const picked = available.filter((q) => (QUALITY_ORDER[q] ?? 0) <= want);
  const rest = available.filter((q) => (QUALITY_ORDER[q] ?? 0) > want);
  // 先按偏好档位能给的、从高到低；再按剩下的从低到高补齐，保证总有东西可放
  return picked.slice().reverse().concat(rest.slice().sort((a, b) => (QUALITY_ORDER[a] || 0) - (QUALITY_ORDER[b] || 0)));
}

module.exports = {
  parseId, makeId, qrDataUrl, readJson, writeJson, cover, imageOf, deviceId,
  pickLyric, toYrc, yrcToLrc, QUALITY_ORDER, qualityChain,
};
