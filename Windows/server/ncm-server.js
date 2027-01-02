// MJMJ 本地后端
// 职责：静态托管渲染层 / 网易云 API 反向代理 / 音频流代理（同源，供 WebAudio 分析）/ 登录态本地持久化
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const express = require('express');
const NeteaseCloudMusicApi = require('NeteaseCloudMusicApi');
const QRCode = require('qrcode');
const providers = require('./providers');
const { parseId } = require('./providers/common');
const wallpaperEngine = require('./wallpaper-engine');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function findFreePort(start) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      if (p > start + 50) return reject(new Error('no free port'));
      const srv = http.createServer();
      srv.once('error', () => { tryPort(p + 1); });
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolve(p));
      });
    };
    tryPort(start);
  });
}

/** 各平台 CDN 要的防盗链头：发错了就是 403 */
function refererFor(urlStr, extra) {
  if (extra && typeof extra === 'object' && Object.keys(extra).length) return extra;
  let host = '';
  try { host = new URL(urlStr).hostname.toLowerCase(); } catch (e) { host = ''; }
  if (/(^|\.)douyinpic\.com$|(^|\.)douyinvod\.com$|(^|\.)365yg\.com$|(^|\.)douyin\.com$|(^|\.)zjcdn\.com$/.test(host)) {
    return { Referer: 'https://www.douyin.com/', Origin: 'https://www.douyin.com' };
  }
  if (/(^|\.)kugou\.com$|(^|\.)kuwo\.cn$/.test(host)) {
    return { Referer: 'https://www.kugou.com/', Origin: 'https://www.kugou.com' };
  }
  if (/(^|\.)y\.gtimg\.cn$|(^|\.)qq\.com$|(^|\.)qqmusic\.qq\.com$/.test(host)) {
    return { Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' };
  }
  if (/(^|\.)googlevideo\.com$|(^|\.)youtube\.com$|(^|\.)ytimg\.com$/.test(host)) {
    return { Referer: 'https://music.youtube.com/', Origin: 'https://music.youtube.com' };
  }
  if (/(^|\.)scdn\.co$|(^|\.)spotify\.com$/.test(host)) {
    return { Referer: '', Origin: '' };
  }
  return { Referer: 'https://music.163.com/', Origin: 'https://music.163.com' };
}

/** 流式转发远程音频（带 Range/重定向支持） */
function streamRemote(urlStr, req, res, extraHeaders) {
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) {
    return res.status(400).send('bad url');
  }
  const fetchStream = (target) => {
    const u = new URL(target);
    const mod = u.protocol === 'https:' ? https : http;
    const guard = refererFor(target, extraHeaders);
    const headers = {
      'User-Agent': UA,
      Accept: '*/*',
    };
    Object.keys(guard).forEach((k) => { if (guard[k]) headers[k] = guard[k]; });
    if (!headers.Referer) headers.Referer = 'https://music.163.com/';
    if (req.headers.range) headers.Range = req.headers.range;
    let settled = false;
    const r = mod.get(u.href, { headers }, (resp) => {
      settled = true;
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
        resp.resume();
        return fetchStream(new URL(resp.headers.location, target).href);
      }
      if (resp.statusCode !== 200 && resp.statusCode !== 206) {
        resp.resume();
        return res.status(502).send('upstream ' + resp.statusCode);
      }
      const h = {};
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        if (resp.headers[k]) h[k] = resp.headers[k];
      }
      res.writeHead(resp.statusCode, h);
      resp.pipe(res);
    });
    // 8 秒拿不到响应头就判失败：没有这道超时，上游卡住时播放器会永远 pending，
    // 用户看到的就是「进度条不动、也不弹音源失败」
    r.setTimeout(8000, () => {
      if (settled || res.headersSent) return;
      settled = true;
      try { r.destroy(); } catch (e) {}
      try { res.status(502).end('upstream timeout'); } catch (e) {}
    });
    r.on('error', () => {
      if (settled || res.headersSent) return;
      settled = true;
      try { res.status(502).end('proxy error'); } catch (e) {}
    });
  };
  fetchStream(urlStr);
}

/** 反向代理到内部网易云 API 服务 */
function proxyToNcm(req, res, ncmPort) {
  const targetPath = req.originalUrl.replace(/^\/api/, '') || '/';
  const options = {
    hostname: '127.0.0.1',
    port: ncmPort,
    path: targetPath,
    method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + ncmPort },
  };
  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', () => { try { res.status(502).send('api proxy error'); } catch (e) {} });
  req.pipe(proxyReq);
}

/**
 * 启动 MJMJ 本地后端
 * @param {{mainPort?:number, ncmPort?:number, dataDir:string, rendererDir:string}} opts
 */
async function start(opts) {
  const mainPort = opts.mainPort || 31999;
  const dataDir = opts.dataDir;
  const rendererDir = opts.rendererDir;
  const authFile = path.join(dataDir, 'auth.json');
  fs.mkdirSync(dataDir, { recursive: true });

  // 1) 内部网易云 API 服务（独立端口）
  const ncmPort = await findFreePort(opts.ncmPort || 31998);
  await NeteaseCloudMusicApi.serveNcmApi({
    port: ncmPort,
    host: '127.0.0.1',
    checkVersion: false,
  });

  // 2) 主服务
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  // Wallpaper Engine（小红车）本地壁纸库：只读扫描 Steam，接口在 /api 反向代理之前注册
  wallpaperEngine.registerRoutes(app);

  // ===== 多平台音源 =====
  const providersDir = path.join(dataDir, 'providers');
  fs.mkdirSync(providersDir, { recursive: true });
  providers.ALL.forEach((p) => {
    try {
      if (p.init) p.init(providersDir);
    } catch (e) {
      console.warn('[多平台] 初始化失败：' + p.id, e.message);
    }
  });
  // 网易云走内嵌 HTTP 实例
  providers.get('netease').bind(ncmPort);

  // 当前平台：先看请求带的 ?platform，再退回上次选择（持久化）
  const platformFile = path.join(dataDir, 'platform.json');
  let currentPlatform = 'netease';
  try { currentPlatform = JSON.parse(fs.readFileSync(platformFile, 'utf8')).id || 'netease'; } catch (e) {}
  if (!providers.list().some((p) => p.id === currentPlatform)) currentPlatform = providers.DEFAULT_ID;
  const savePlatform = () => {
    try { fs.writeFileSync(platformFile, JSON.stringify({ id: currentPlatform })); } catch (e) {}
  };
  // 音质偏好：前后端都记，取源时按它降级
  const audioFile = path.join(dataDir, 'audio.json');
  let qualityPref = 'standard';
  try {
    const saved = JSON.parse(fs.readFileSync(audioFile, 'utf8'));
    if (['standard', 'high', 'lossless'].includes(saved.quality)) qualityPref = saved.quality;
  } catch (e) {}
  const saveQuality = () => {
    try { fs.writeFileSync(audioFile, JSON.stringify({ quality: qualityPref })); } catch (e) {}
  };
  const platformOf = (req) => {
    const want = String((req.query && req.query.platform) || (req.body && req.body.platform) || '');
    return want ? providers.get(want) : providers.get(currentPlatform);
  };

  // ===== 局域网访问开关（默认关；开启后同一局域网可用浏览器打开本播放器）=====
  const lanFile = path.join(dataDir, 'lan.json');
  let lanAllowed = false;
  try { lanAllowed = JSON.parse(fs.readFileSync(lanFile, 'utf8')).allowed === true; } catch (e) {}
  const lanUrls = () => {
    const urls = [];
    try {
      const nets = os.networkInterfaces();
      Object.keys(nets).forEach((name) => {
        (nets[name] || []).forEach((ni) => {
          if (ni.family === 'IPv4' && !ni.internal) urls.push('http://' + ni.address + ':' + mainPort);
        });
      });
    } catch (e) {}
    return urls;
  };
  app.get('/lan', (req, res) => {
    if (req.query.allow !== undefined) {
      lanAllowed = String(req.query.allow) === '1';
      try { fs.writeFileSync(lanFile, JSON.stringify({ allowed: lanAllowed })); } catch (e) {}
    }
    res.json({ ok: true, allowed: lanAllowed, urls: lanUrls() });
  });
  // 门禁：未开启时，非本机来源一律 403（本机 WebView / 浏览器不受影响）
  app.use((req, res, next) => {
    if (lanAllowed || req.path === '/lan') return next();
    const ip = (req.socket && req.socket.remoteAddress) || '';
    const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    if (isLocal) return next();
    res.status(403).type('text/plain; charset=utf-8').send('本机未允许其他设备访问：请在灵动岛「设置」中打开“允许其他设备访问”');
  });

  // 静态托管渲染层
  app.use(express.static(rendererDir));

  // 封面代理：各家图床（网易云 p1.music.126.net、抖音 douyinpic、酷我 kuwo…）都有防盗链，
  // <img> 直接引会 403。走这里同源转发，按域名带上对的头。
  app.get('/img', (req, res) => {
    const target = String(req.query.url || '');
    if (!/^https?:\/\//i.test(target)) return res.status(400).send('bad url');
    let u;
    try { u = new URL(target); } catch (e) { return res.status(400).send('bad url'); }
    const mod = u.protocol === 'https:' ? https : http;
    const guard = refererFor(target, null);
    const headers = { 'User-Agent': UA, Accept: 'image/*,*/*' };
    Object.keys(guard).forEach((k) => { if (guard[k]) headers[k] = guard[k]; });
    const up = mod.get(u.href, { headers, timeout: 12000 }, (resp) => {
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
        resp.resume();
        const next = new URL(resp.headers.location, target).href;
        return res.redirect(302, '/img?url=' + encodeURIComponent(next));
      }
      if (resp.statusCode !== 200) {
        resp.resume();
        return res.status(502).send('upstream ' + resp.statusCode);
      }
      res.writeHead(200, {
        'Content-Type': resp.headers['content-type'] || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      });
      resp.pipe(res);
    });
    up.on('timeout', () => { try { up.destroy(); } catch (e) {} res.status(504).end('timeout'); });
    up.on('error', () => { try { res.status(502).end('img error'); } catch (e) {} });
  });

  // 音频代理：/proxy?url=...（同源，WebAudio 分析可用）；参考头由各家平台的 CDN 要求决定
  app.get('/proxy', (req, res) => {
    let extra = null;
    if (req.query.ref) {
      try { extra = JSON.parse(String(req.query.ref)); } catch (e) { extra = null; }
    }
    streamRemote(req.query.url, req, res, extra);
  });

  /* ================= 多平台：搜索 / 详情 / 音源 / 歌词 ================= */
  app.get('/platforms', (req, res) => {
    res.json({ ok: true, current: currentPlatform, platforms: providers.list() });
  });
  app.post('/platforms/current', (req, res) => {
    const id = String((req.body && req.body.id) || '');
    if (!providers.ALL.some((p) => p.id === id)) return res.status(400).json({ ok: false, error: '未知平台：' + id });
    currentPlatform = id;
    savePlatform();
    res.json({ ok: true, current: currentPlatform });
  });

  app.get('/api/search', async (req, res) => {
    const keywords = String(req.query.keywords || req.query.q || '').trim();
    if (!keywords) return res.status(400).json({ ok: false, error: '缺少 keywords' });
    const p = platformOf(req);
    try {
      const limit = Math.max(1, Math.min(Number(req.query.limit) || 30, 50));
      const r = await p.search({ keywords, limit });
      res.json({ ok: true, platform: p.id, songs: r.songs || [], count: r.count || (r.songs || []).length });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/track', async (req, res) => {
    const id = String(req.query.id || '');
    const parsed = parseId(id);
    if (!parsed.raw) return res.status(400).json({ ok: false, error: '缺少 id' });
    const p = parsed.provider ? providers.get(parsed.provider) : platformOf(req);
    try {
      const songs = await p.detail([parsed.raw]);
      res.json({ ok: true, platform: p.id, song: songs[0] || null });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/play-url', async (req, res) => {
    const id = String(req.query.id || '');
    const parsed = parseId(id);
    if (!parsed.raw) return res.status(400).json({ ok: false, error: '缺少 id' });
    const p = parsed.provider ? providers.get(parsed.provider) : platformOf(req);
    // 请求里带了音质就用它，否则用设置里存的偏好
    const want = String(req.query.quality || '');
    const quality = ['standard', 'high', 'lossless'].includes(want) ? want : qualityPref;
    try {
      const r = await p.resolveUrl(parsed.raw, quality);
      res.json({
        ok: Boolean(r.url),
        platform: p.id,
        url: r.url || '',
        quality: r.quality || '',
        headers: r.headers || {},
        preview: Boolean(r.preview),
        reason: r.reason || '',
      });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/audio-quality', (req, res) => {
    if (req.query.quality !== undefined) {
      const q = String(req.query.quality || '');
      if (['standard', 'high', 'lossless'].includes(q)) {
        qualityPref = q;
        saveQuality();
      }
    }
    res.json({ ok: true, quality: qualityPref });
  });

  app.get('/api/lyric', async (req, res) => {
    const id = String(req.query.id || '');
    const parsed = parseId(id);
    if (!parsed.raw) return res.status(400).json({ ok: false, error: '缺少 id' });
    const p = parsed.provider ? providers.get(parsed.provider) : platformOf(req);
    try {
      const r = await p.lyric(parsed.raw);
      res.json({
        ok: true,
        platform: p.id,
        yrc: r.yrc || '',
        lrc: r.lrc || '',
        tr: r.tr || '',
        wordByWord: Boolean(r.wordByWord || r.yrc),
      });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  /* ================= 多平台：歌单 / 收藏 ================= */
  const needLibrary = (req, res) => {
    const p = platformOf(req);
    if (p.id === 'netease') { res.status(400).json({ ok: false, error: 'netease' }); return null; }
    if (!p.library) { res.status(400).json({ ok: false, platform: p.id, error: '这个平台暂不支持歌单同步' }); return null; }
    return p;
  };

  app.get('/api/my/playlists', async (req, res) => {
    const p = platformOf(req);
    if (p.id === 'netease') return res.status(400).json({ ok: false, error: 'netease' });
    if (!p.library) return res.json({ ok: true, platform: p.id, playlists: [], note: '这个平台暂不支持歌单同步' });
    try {
      const playlists = await p.library.playlists();
      res.json({ ok: true, platform: p.id, playlists });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/my/playlist-tracks', async (req, res) => {
    const p = platformOf(req);
    if (p.id === 'netease') return res.status(400).json({ ok: false, error: 'netease' });
    const parsed = parseId(String(req.query.id || ''));
    if (!parsed.raw) return res.status(400).json({ ok: false, error: '缺少 id' });
    try {
      const songs = await p.library.playlistTracks(parsed.raw, String(req.query.owner || ''));
      res.json({ ok: true, platform: p.id, songs });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/my/liked', async (req, res) => {
    const p = platformOf(req);
    if (p.id === 'netease') return res.status(400).json({ ok: false, error: 'netease' });
    try {
      const songs = await p.library.likedTracks();
      res.json({ ok: true, platform: p.id, songs });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/my/liked-ids', async (req, res) => {
    const p = platformOf(req);
    if (p.id === 'netease') return res.status(400).json({ ok: false, error: 'netease' });
    try {
      const ids = await p.library.likedIds(Boolean(req.query.force));
      res.json({ ok: true, platform: p.id, ids });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  app.post('/api/my/like', async (req, res) => {
    const p = platformOf(req);
    const id = String((req.body && req.body.id) || '');
    const parsed = parseId(id);
    const like = Boolean(req.body && req.body.like);
    if (!parsed.raw) return res.status(400).json({ ok: false, error: '缺少 id' });
    if (p.id === 'netease') return res.status(400).json({ ok: false, error: 'netease' });
    try {
      await p.library.setLike(parsed.raw, like);
      res.json({ ok: true, platform: p.id });
    } catch (e) {
      res.status(502).json({ ok: false, platform: p.id, error: String((e && e.message) || e) });
    }
  });

  /* ================= 多平台：登录（扫码 / 浏览器授权） ================= */
  app.get('/api/platform/:id/login/status', async (req, res) => {
    const p = providers.get(req.params.id);
    try {
      if (p.id === 'netease') {
        // 网易云登录态由渲染层既有的 /api/login/status 判定
        return res.json({ ok: true, kind: 'qr', loggedIn: false });
      }
      if (!p.login) return res.json({ ok: true, kind: 'none', loggedIn: false, reason: '这个平台不需要登录' });
      const st = await p.login.status();
      res.json({ ok: true, kind: p.login.kind, loggedIn: Boolean(st.loggedIn), profile: st.profile || null });
    } catch (e) {
      res.status(502).json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  app.post('/api/platform/:id/login/start', async (req, res) => {
    const p = providers.get(req.params.id);
    if (!p.login) return res.status(400).json({ ok: false, error: '这个平台不需要登录' });
    try {
      if (p.login.kind === 'browser') {
        const r = await p.login.start();
        return res.json({ ok: true, kind: 'browser', key: r.key, url: r.url });
      }
      const r = await p.login.start();
      res.json({ ok: true, kind: 'qr', key: r.key, qrimg: r.qrimg });
    } catch (e) {
      res.status(502).json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/platform/:id/login/check', async (req, res) => {
    const p = providers.get(req.params.id);
    if (!p.login) return res.status(400).json({ ok: false, error: '这个平台不需要登录' });
    try {
      const st = await p.login.check(String(req.query.key || ''));
      res.json({ ok: true, state: st });
    } catch (e) {
      res.status(502).json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  app.post('/api/platform/:id/login/cancel', async (req, res) => {
    const p = providers.get(req.params.id);
    try {
      if (p.login && p.login.cancel) await p.login.cancel(String((req.body && req.body.key) || ''));
    } catch (e) { /* 取消失败无所谓 */ }
    res.json({ ok: true });
  });

  app.post('/api/platform/:id/logout', async (req, res) => {
    const p = providers.get(req.params.id);
    try {
      if (p.id === 'netease') {
        if (fs.existsSync(authFile)) fs.unlinkSync(authFile);
      } else if (p.login && p.login.logout) {
        await p.login.logout();
      }
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  // Spotify 的浏览器授权回调（redirect_uri 指向这里）
  app.get('/spotify/callback', async (req, res) => {
    const code = String(req.query.code || '');
    const p = providers.get('spotify');
    if (!code) return res.status(400).type('text/html; charset=utf-8').send('<h3>授权失败：没有拿到 code</h3>');
    try {
      await p.login.complete(code);
      res.type('text/html; charset=utf-8').send('<body style="background:#0b1220;color:#e6edf3;font-family:sans-serif;padding:40px"><h3>授权完成 ✓</h3><p>可以回到 MJMJ 了。</p></body>');
    } catch (e) {
      res.status(500).type('text/html; charset=utf-8').send('<h3>授权失败：' + String(e.message || e) + '</h3>');
    }
  });
  app.post('/api/platform/spotify/config', (req, res) => {
    const p = providers.get('spotify');
    res.json({ ok: true, ...p.login.configure(req.body || {}) });
  });

  // 随机一首（首屏有个东西放，别空着）
  app.get('/api/random', async (req, res) => {
    const p = platformOf(req);
    try {
      const r = await p.search({ keywords: String(req.query.keywords || '热歌'), limit: 20 });
      const songs = r.songs || [];
      res.json({ ok: true, platform: p.id, song: songs.length ? songs[Math.floor(Math.random() * songs.length)] : null });
    } catch (e) {
      res.status(502).json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  // 二维码生成：/api/qr-image?url=...（qr/create 的 qrimg 可能为空，用 qrurl 生成）
  app.get('/api/qr-image', async (req, res) => {
    const url = req.query.url;
    if (!url || !/^https?:\/\//i.test(url)) return res.status(400).json({ ok: false, error: 'bad url' });
    try {
      const data = await QRCode.toDataURL(url, { width: 260, margin: 1 });
      res.json({ ok: true, data });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message || e) });
    }
  });

  /* ================= 多账号：快照 / 切换 ================= */
  // 每个平台的凭据各存各的文件，这里给它们套一层统一的"账号快照"：
  // accounts.json 里放每个账号当时的凭据副本，切换就是把副本写回去再重启。
  const accountsFile = path.join(dataDir, 'accounts.json');
  const credFile = (pid) => {
    if (pid === 'netease') return authFile;
    if (pid === 'kugou') return path.join(providersDir, 'kugou-cookie.json');
    if (pid === 'qishui') return path.join(providersDir, 'qishui-session.json');
    if (pid === 'bodian') return path.join(providersDir, 'bodian-session.json');
    if (pid === 'spotify') return path.join(providersDir, 'spotify-auth.json');
    return '';
  };
  const readCred = (pid) => {
    const f = credFile(pid);
    if (!f) return null;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
  };
  const writeCred = (pid, payload) => {
    const f = credFile(pid);
    if (!f) return false;
    try {
      if (payload === null) { if (fs.existsSync(f)) fs.unlinkSync(f); return true; }
      fs.writeFileSync(f, JSON.stringify(payload, null, 2), 'utf8');
      return true;
    } catch (e) {
      console.warn('[多账号] 写入凭据失败：', pid, e.message);
      return false;
    }
  };
  const loadAccounts = () => {
    const saved = (() => { try { return JSON.parse(fs.readFileSync(accountsFile, 'utf8')); } catch (e) { return null; } })();
    return saved && Array.isArray(saved.accounts) ? saved : { accounts: [], active: {} };
  };
  const saveAccounts = (state) => {
    try { fs.writeFileSync(accountsFile, JSON.stringify(state, null, 2), 'utf8'); } catch (e) {}
  };
  /** 把某个平台"现在"的凭据存成一个账号快照（同一账号覆盖，不重复堆积） */
  const snapshotAccount = (pid, profile) => {
    if (pid === 'netease') {
      // 网易云的 profile 由渲染层给
      const cred = readCred('netease');
      if (!cred || !cred.cookie) return null;
      const state = loadAccounts();
      const key = String((profile && (profile.userId || profile.nickname)) || 'netease');
      const id = 'netease:' + key;
      const row = {
        id, platform: pid,
        nickname: (profile && profile.nickname) || cred.profile && cred.profile.nickname || '网易云用户',
        avatarUrl: (profile && profile.avatarUrl) || cred.profile && cred.profile.avatarUrl || '',
        payload: { cookie: cred.cookie },
        savedAt: Date.now(),
      };
      state.accounts = state.accounts.filter((a) => a.id !== id).concat([row]);
      state.active = Object.assign({}, state.active, { netease: id });
      saveAccounts(state);
      return row;
    }
    const cred = readCred(pid);
    if (!cred || !Object.keys(cred).length) return null;
    const p = providers.get(pid);
    // 汽水/波点存的是 session（里面有 userId），酷狗是 cookie 里的 userid
    const key = cred.userId || cred.userid || (cred.user && cred.user.id) || (cred.user && cred.user.uid) || pid;
    const id = pid + ':' + String(key);
    const state = loadAccounts();
    const row = {
      id, platform: pid,
      nickname: (cred.user && (cred.user.nickname || cred.user.name)) ||
        (profile && profile.nickname) || (p.name + '账号'),
      avatarUrl: (cred.user && (cred.user.avatarUrl || cred.user.avatar)) ||
        (profile && profile.avatarUrl) || '',
      payload: cred,
      savedAt: Date.now(),
    };
    state.accounts = state.accounts.filter((a) => a.id !== id).concat([row]);
    state.active = Object.assign({}, state.active, { [pid]: id });
    saveAccounts(state);
    return row;
  };

  app.get('/api/accounts', (req, res) => {
    const state = loadAccounts();
    // 顺手把当前登录但还没入册的平台补一条（老用户升级上来不会空）
    providers.ALL.forEach((p) => {
      try {
        const st = readCred(p.id);
        if (!st) return;
        const has = state.accounts.some((a) => a.platform === p.id && state.active[p.id] === a.id);
        if (!has) snapshotAccount(p.id, null);
      } catch (e) {}
    });
    const fresh = loadAccounts();
    res.json({
      ok: true,
      active: fresh.active,
      accounts: fresh.accounts.map((a) => ({
        id: a.id, platform: a.platform, nickname: a.nickname, avatarUrl: a.avatarUrl,
        savedAt: a.savedAt, isActive: fresh.active[a.platform] === a.id,
      })),
    });
  });

  app.post('/api/accounts/snapshot', (req, res) => {
    const pid = String((req.body && req.body.platform) || currentPlatform);
    const profile = (req.body && req.body.profile) || null;
    try {
      const row = snapshotAccount(pid, profile);
      res.json({ ok: Boolean(row), account: row });
    } catch (e) {
      res.json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  app.post('/api/accounts/activate', (req, res) => {
    const id = String((req.body && req.body.id) || '');
    const state = loadAccounts();
    const row = state.accounts.find((a) => a.id === id);
    if (!row) return res.status(404).json({ ok: false, error: '没有这个账号' });
    if (!writeCred(row.platform, row.payload)) {
      return res.status(500).json({ ok: false, error: '写回凭据失败' });
    }
    state.active = Object.assign({}, state.active, { [row.platform]: id });
    saveAccounts(state);
    currentPlatform = row.platform;
    savePlatform();
    // 凭据换了必须重启整套后端（各平台的 session 是启动时读进内存的）
    res.json({ ok: true, platform: row.platform, needRestart: true });
  });

  app.post('/api/accounts/remove', (req, res) => {
    const id = String((req.body && req.body.id) || '');
    const state = loadAccounts();
    const row = state.accounts.find((a) => a.id === id);
    if (!row) return res.status(404).json({ ok: false, error: '没有这个账号' });
    state.accounts = state.accounts.filter((a) => a.id !== id);
    if (state.active[row.platform] === id) delete state.active[row.platform];
    saveAccounts(state);
    res.json({ ok: true });
  });

  // 网易云 API 反向代理：/api/xxx -> 127.0.0.1:ncmPort/xxx
  app.use('/api', (req, res) => proxyToNcm(req, res, ncmPort));

  // 登录态本地持久化
  app.get('/auth/load', (req, res) => {
    try {
      if (fs.existsSync(authFile)) {
        const data = JSON.parse(fs.readFileSync(authFile, 'utf8'));
        return res.json({ ok: true, data });
      }
      res.json({ ok: true, data: null });
    } catch (e) {
      res.json({ ok: false, error: String(e && e.message || e) });
    }
  });
  app.post('/auth/save', (req, res) => {
    try {
      const { cookie, profile } = req.body || {};
      if (!cookie) return res.json({ ok: false, error: 'no cookie' });
      fs.writeFileSync(authFile, JSON.stringify({ cookie, profile, savedAt: Date.now() }, null, 2), 'utf8');
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: String(e && e.message || e) });
    }
  });
  app.post('/auth/clear', (req, res) => {
    try {
      if (fs.existsSync(authFile)) fs.unlinkSync(authFile);
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: String(e && e.message || e) });
    }
  });

  // 首页兜底
  app.get('/', (req, res) => res.sendFile(path.join(rendererDir, 'index.html')));

  await new Promise((resolve, reject) => {
    const srv = app.listen(mainPort, '0.0.0.0', resolve);
    srv.on('error', reject);
  });

  return { url: `http://127.0.0.1:${mainPort}`, mainPort, ncmPort };
}

module.exports = { start };
