/* MJMJ · 网易云 API 客户端 + 登录态管理 */
(function () {
  'use strict';

  const NCM = {
    cookie: null,
    profile: null,
    handlers: [],
  };

  // 登录态变化订阅
  NCM.onAuth = (fn) => { NCM.handlers.push(fn); };
  function emitAuth() { NCM.handlers.forEach((fn) => { try { fn(NCM); } catch (e) {} }); }

  /**
   * Cookie 归一化。本地存的是整条 Set-Cookie 串（MUSIC_R_T=...; Max-Age=...; Expires=...; Path=/api/clientlog; ...），
   * 直接拼进请求头会被网易云当成畸形 Cookie → /song/url 一律 400/-460，表现就是「能搜到、有歌词、就是没音源」。
   * 这里只保留 name=value 对，去掉属性段，同一键只留第一次出现的值。
   */
  function cookieHeader(raw) {
    if (!raw) return '';
    const out = [];
    const seen = Object.create(null);
    String(raw).split(';').forEach((part) => {
      const seg = part.trim();
      if (!seg) return;
      const eq = seg.indexOf('=');
      if (eq <= 0) return;
      const k = seg.slice(0, eq).trim();
      const v = seg.slice(eq + 1).trim();
      if (!k || !v) return;
      if (/^(max-age|expires|path|domain|secure|httponly|samesite|version|comment)$/i.test(k)) return;
      if (seen[k]) return;
      seen[k] = 1;
      out.push(k + '=' + v);
    });
    return out.join('; ');
  }

  // 统一请求：同源 /api，登录后自动带 cookie
  NCM.get = async function (path, params = {}) {
    const p = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null) p.set(k, v);
    });
    if (NCM.cookie && !p.has('cookie')) p.set('cookie', cookieHeader(NCM.cookie));
    const res = await fetch('/api' + path + '?' + p.toString());
    if (!res.ok) {
      // 服务端把具体原因放在 body.error 里（各平台的失败原因都在这里），别只甩一个 HTTP 502
      let detail = '';
      try {
        const j = await res.clone().json();
        detail = (j && (j.error || j.msg || j.message)) || '';
      } catch (e) { /* 不是 JSON 就拉倒 */ }
      throw new Error(detail || ('HTTP ' + res.status));
    }
    return res.json();
  };

  // 登录状态校验（兼容 profile / account 两种返回结构，profile 为空但 account 有 id 也算已登录）
  NCM.checkLoginStatus = async function () {
    try {
      const j = await NCM.get('/login/status', { timestamp: Date.now() });
      // 三种返回形态：Java 侧 {code,data:{profile,account}}；NeteaseCloudMusicApi 侧 {data:{code,account,profile}}；
      // 少数版本还会再包一层 data.data —— 一路往 data 里剥，直到出现 profile/account 或剥不下去
      let d = j;
      for (let i = 0; i < 3; i++) {
        if (!d || typeof d !== 'object') break;
        if (d.profile || d.account) break;
        if (!d.data || typeof d.data !== 'object') break;
        d = d.data;
      }
      const p = d && d.profile;
      const a = d && d.account;
      // 判据只看「有没有身份」：有 profile，或 account 里有 id，就算已登录。
      // 不能把 code 挂在外层 j 上当硬条件——NeteaseCloudMusicApi 把 code 包在 data 里，外层永远是 undefined
      if (p || (a && a.id)) {
        NCM.profile = p || { userId: a.id, nickname: a.userName || '网易云用户', avatarUrl: a.avatarUrl || '' };
        emitAuth();
        return true;
      }
    } catch (e) { console.warn('login status check failed', e); }
    NCM.profile = null;
    return false;
  };

  // 从本地缓存恢复登录态
  NCM.restore = async function () {
    // 非网易云平台没有 Cookie 登录：直接看平台自己的登录态
    if ((NCM.platform || 'netease') !== 'netease') {
      return await NCM.refreshProfile();
    }
    try {
      const r = await fetch('/auth/load');
      const j = await r.json();
      if (j.ok && j.data && j.data.cookie) {
        NCM.cookie = j.data.cookie;
        if (await NCM.checkLoginStatus()) {
          NCM.profile = j.data.profile || NCM.profile;
          emitAuth();
          return true;
        }
        // cookie 失效则清除
        NCM.cookie = null;
        await fetch('/auth/clear', { method: 'POST' });
      }
    } catch (e) { console.warn('restore auth failed', e); }
    return false;
  };

  NCM.save = async function () {
    if (!NCM.cookie) return;
    try {
      await fetch('/auth/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookie: NCM.cookie, profile: NCM.profile }),
      });
    } catch (e) { console.warn('save auth failed', e); }
  };

  NCM.setLoggedIn = async function (cookie) {
    NCM.cookie = cookie;
    if (await NCM.checkLoginStatus()) {
      await NCM.save();
      emitAuth();
      return true;
    }
    NCM.cookie = null;
    return false;
  };

  NCM.logout = async function () {
    try { await NCM.get('/logout', { timestamp: Date.now() }); } catch (e) {}
    NCM.cookie = null;
    NCM.profile = null;
    try { await fetch('/auth/clear', { method: 'POST' }); } catch (e) {}
    emitAuth();
  };

  /* ===== 二维码登录 ===== */
  // 本地生成二维码（qrcodejs）：qrurl 是登录网页地址而不是图片，
  // 抓取网页当图片必然白板，必须在客户端把它编码成二维码位图。
  function localQrDataUrl(text, size) {
    return new Promise((resolve) => {
      try {
        if (typeof QRCode === 'undefined') { resolve(''); return; }
        const holder = document.createElement('div');
        holder.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
        document.body.appendChild(holder);
        new QRCode(holder, {
          text: text,
          width: size,
          height: size,
          colorDark: '#000000',
          colorLight: '#ffffff',
          correctLevel: QRCode.CorrectLevel.M,
        });
        setTimeout(() => {
          try {
            const c = holder.querySelector('canvas');
            const img = holder.querySelector('img');
            let out = '';
            if (c && typeof c.toDataURL === 'function') out = c.toDataURL('image/png');
            if (!out && img && img.src) out = img.src;
            if (holder.parentNode) holder.parentNode.removeChild(holder);
            resolve(out);
          } catch (e) { resolve(''); }
        }, 80);
      } catch (e) { resolve(''); }
    });
  }

  // 网易云 API 新旧返回结构兼容：字段可能直接在顶层，也可能包在 data 里
  function pickField(obj, key) {
    if (!obj) return undefined;
    if (obj.data && obj.data[key] !== undefined && obj.data[key] !== null && obj.data[key] !== '') return obj.data[key];
    return obj[key];
  }

  NCM.qr = {
    key: null,
    timer: null,
    _onState: null,
    _startedAt: 0,
    start: async function (onState) {
      this.stop();
      this._onState = onState;
      this._startedAt = Date.now();
      try {
        const k = await NCM.get('/login/qr/key', { timestamp: Date.now() });
        const unikey = pickField(k, 'unikey');
        if (k.code !== 200 || !unikey) throw new Error('获取二维码失败');
        this.key = unikey;
        // 不强制创建新 key、不传 qrcodeWidth：减少触发网易云风控的频次
        const c = await NCM.get('/login/qr/create', { key: this.key });
        const qrurlFromApi = pickField(c, 'qrurl');
        const qrimg = pickField(c, 'qrimg');
        // 新版接口有时把 key 吞掉、qrurl/qrimg 都是空，直接用 unikey 本地拼（与 Folia 一致）
        const qrurl = qrurlFromApi && qrurlFromApi.indexOf('codekey=' + this.key) >= 0
          ? qrurlFromApi
          : 'https://music.163.com/login?codekey=' + this.key;
        let img = qrimg;
        if (!img) {
          img = await localQrDataUrl(qrurl, 240);
        }
        if (!img) throw new Error('生成二维码失败');
        onState({ stage: 'qr', qrimg: img });
        // 轮询 6 秒一次，避免高频请求被网易云风控
        this.timer = setInterval(() => this.poll(), 6000);
        this.poll();
      } catch (e) {
        onState({ stage: 'error', message: e.message });
      }
    },
    poll: async function () {
      if (!this.key) return;
      // 3 分钟未完成扫码则停止，提示刷新或改用 Cookie
      if (Date.now() - this._startedAt > 180000) {
        this.stop();
        this._onState && this._onState({ stage: 'timeout' });
        return;
      }
      try {
        const j = await NCM.get('/login/qr/check', { key: this.key, timestamp: Date.now() });
        const cookie = pickField(j, 'cookie');
        if (j.code === 803 && cookie) {
          this.stop();
          this._onState && this._onState({ stage: 'authorized' });
          const ok = await NCM.setLoggedIn(cookie);
          this._onState && this._onState(ok ? { stage: 'success' } : { stage: 'error', message: '登录状态无效' });
          return;
        }
        // 802 等待扫码 / 801 已扫码待确认 / 800 过期 / 其他码视为异常（风控、参数错误等）
        if (j.code === 800) {
          this.stop();
          this._onState && this._onState({ stage: 'expired' });
          return;
        }
        if (j.code !== 801 && j.code !== 802) {
          this.stop();
          this._onState && this._onState({ stage: 'blocked', code: j.code });
          return;
        }
        this._onState && this._onState({ stage: 'wait', code: j.code });
      } catch (e) {
        this._onState && this._onState({ stage: 'error', message: '轮询失败' });
      }
    },
    stop: function () {
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
    },
  };

  NCM.cookieLogin = async function (cookie) {
    if (!cookie || !/=/i.test(cookie)) throw new Error('Cookie 格式不正确');
    if (!await NCM.setLoggedIn(cookie)) throw new Error('Cookie 无效或已过期');
    return NCM.profile;
  };

  /* ===== 多平台：当前平台 / 平台清单 ===== */
NCM.platform = (function () {
  try { return localStorage.getItem('mjmj.platform') || ''; } catch (e) { return ''; }
})();
NCM.platformList = [];

/** 拉一次平台清单（含各平台登录形态），并让服务端记住当前平台 */
NCM.loadPlatforms = async function (prefer) {
  try {
    const r = await fetch('/platforms');
    const j = await r.json();
    NCM.platformList = (j && j.platforms) || [];
    if (!NCM.platform || !NCM.platformList.some((p) => p.id === NCM.platform)) {
      NCM.platform = prefer || j.current || 'netease';
    }
    await NCM.setPlatform(NCM.platform);
    return NCM.platformList;
  } catch (e) {
    console.warn('load platforms failed', e);
    return [];
  }
};

/** 切平台：服务端当前平台、本地记忆、登录态一起切 */
NCM.setPlatform = async function (id) {
  if (!id) return;
  NCM.platform = id;
  try { localStorage.setItem('mjmj.platform', id); } catch (e) {}
  try {
    await fetch('/platforms/current', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
  } catch (e) { console.warn('set platform failed', e); }
  // 换了平台，上一个平台的 profile 不能继续挂在界面上
  NCM.profile = null;
  emitAuth();
  await NCM.refreshProfile();
};

NCM.platformInfo = function (id) {
  return NCM.platformList.find((p) => p.id === (id || NCM.platform)) || null;
};

/** 当前平台的登录态（网易云仍走原来的 /api/login/status） */
NCM.refreshProfile = async function () {
  const pid = NCM.platform || 'netease';
  if (pid === 'netease') {
    if (!NCM.cookie) { NCM.profile = null; emitAuth(); return false; }
    const ok = await NCM.checkLoginStatus();
    if (!ok) NCM.profile = null;
    emitAuth();
    return ok;
  }
  try {
    const r = await fetch('/api/platform/' + pid + '/login/status');
    const j = await r.json();
    NCM.profile = j && j.loggedIn ? (j.profile || { nickname: '已登录', avatarUrl: '' }) : null;
  } catch (e) {
    NCM.profile = null;
  }
  emitAuth();
  return Boolean(NCM.profile);
};

/** 在任意平台上扫码：start → 轮询 → confirmed */
NCM.platformQr = {
  timer: null,
  key: '',
  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.key) {
      const k = this.key, pid = this._pid;
      this.key = '';
      fetch('/api/platform/' + pid + '/login/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: k }),
      }).catch(function () {});
    }
  },
  async start(pid, onState) {
    this.stop();
    this._pid = pid;
    const started = Date.now();
    try {
      const r = await fetch('/api/platform/' + pid + '/login/start', { method: 'POST' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '获取二维码失败');
      this.key = j.key;
      onState({ stage: 'qr', qrimg: j.qrimg, url: j.url, kind: j.kind });
      this.timer = setInterval(() => this.poll(onState, started), 2500);
    } catch (e) {
      onState({ stage: 'error', message: e.message });
    }
  },
  async poll(onState, started) {
    if (!this.key) return;
    if (Date.now() - started > 240000) {
      this.stop();
      onState({ stage: 'timeout' });
      return;
    }
    try {
      const r = await fetch('/api/platform/' + this._pid + '/login/check?key=' + encodeURIComponent(this.key));
      const j = await r.json();
      if (!j.ok) { onState({ stage: 'error', message: j.error || '轮询失败' }); return; }
      if (j.state === 'confirmed') {
        this.stop();
        onState({ stage: 'authorized' });
        await NCM.refreshProfile();
        onState({ stage: 'success' });
      } else if (j.state === 'expired') {
        this.stop();
        onState({ stage: 'expired' });
      } else {
        onState({ stage: 'wait', state: j.state });
      }
    } catch (e) {
      onState({ stage: 'error', message: '轮询失败' });
    }
  },
};

  const isNet = () => (NCM.platform || 'netease') === 'netease';

  NCM.myPlaylists = async function (uid) {
    if (!isNet()) {
      const j = await NCM.get('/my/playlists', { platform: NCM.platform });
      if (!j || !j.ok) throw new Error((j && j.error) || '获取歌单失败');
      // 统一成网易云那套字段，界面不用分别处理
      return (j.playlists || []).map(function (p) {
        return {
          id: p.id, name: p.name, coverImgUrl: p.pic,
          trackCount: p.trackCount || 0, liked: p.liked,
          creator: { nickname: NCM.profile ? NCM.profile.nickname : '' },
        };
      });
    }
    const j = await NCM.get('/user/playlist', { uid: uid || (NCM.profile && NCM.profile.userId), limit: 200 });
    if (j.code !== 200) throw new Error('获取歌单失败');
    return j.playlist || [];
  };

  NCM.playlistTracks = async function (id) {
    if (!isNet()) {
      const j = await NCM.get('/my/playlist-tracks', { id: String(id), platform: NCM.platform });
      if (!j || !j.ok) throw new Error((j && j.error) || '获取歌单歌曲失败');
      return (j.songs || []).map(normalizeTrack);
    }
    const j = await NCM.get('/playlist/track/all', { id, limit: 1000 });
    if (j.code !== 200) throw new Error('获取歌单歌曲失败');
    return j.songs || j.tracks || [];
  };

  NCM.search = async function (keywords, limit = 30) {
    const pid = NCM.platform || 'netease';
    const j = await NCM.get('/search', { keywords, limit, platform: pid });
    if (!j || !j.ok) throw new Error((j && j.error) || '搜索失败');
    // 非网易云的条目已经是统一结构，直接过一遍 normalizeTrack 兼容两种字段
    return (j.songs || []).map(function (s) { return normalizeTrack(s); });
  };

  NCM.songUrl = async function (id) {
    const r = await NCM.resolvePlay(id);
    return r.url || null;
  };

  /** 取播放地址（带音源参考头）：统一的 /api/play-url，id 里自带平台前缀 */
  NCM.resolvePlay = async function (id) {
    try {
      const params = { id: String(id) };
      if (NCM.quality) params.quality = NCM.quality;
      const j = await NCM.get('/play-url', params);
      if (j && j.url) return { url: String(j.url), headers: j.headers || {}, preview: !!j.preview, quality: j.quality || '', reason: '' };
      return { url: '', headers: {}, preview: false, quality: '', reason: (j && j.reason) || '没有可用音源' };
    } catch (e) {
      return { url: '', headers: {}, preview: false, quality: '', reason: (e && e.message) || '取音源失败' };
    }
  };

  /** 音质偏好：标准 / 高 / 无损 */
  NCM.quality = (function () {
    try { return localStorage.getItem('mjmj.quality') || 'standard'; } catch (e) { return 'standard'; }
  })();
  NCM.setQuality = async function (q) {
    if (!['standard', 'high', 'lossless'].includes(q)) return;
    NCM.quality = q;
    try { localStorage.setItem('mjmj.quality', q); } catch (e) {}
    try { await fetch('/api/audio-quality?quality=' + encodeURIComponent(q)); } catch (e) {}
  };
  NCM.loadQuality = async function () {
    try {
      const r = await fetch('/api/audio-quality');
      const j = await r.json();
      if (j && j.quality) {
        // 本地有记忆就用本地的，否则跟服务端
        const local = (function () { try { return localStorage.getItem('mjmj.quality'); } catch (e) { return null; } })();
        if (!local && j.quality) NCM.quality = j.quality;
      }
    } catch (e) { /* 用默认 */ }
    await NCM.setQuality(NCM.quality);
  };

  /* 逐字歌词：走 /lyric/new（NeteaseCloudMusicApi 的 lyric_new → /api/song/lyric/v1，
     请求体里 yv/ytv/yrv 就是逐字正文、逐字译文、逐字罗马音的开关）。
     yrc 每字自带 <起始ms,时长ms,0>，这才是 Folia 那种“念白慢、高亮也跟着慢”的数据来源；
     老 /lyric 只有行级时间，拿它做卡拉OK只能按行均分，必然算歪。 */
  NCM.lyric = async function (id) {
    // 网易云：保持原来那条路（/lyric/new 直连，逐字 yrc 本来就有），一个字都不动
    if (isNet()) {
      let j = null;
      try { j = await NCM.get('/lyric/new', { id, yv: 1, ytv: 1 }); } catch (e) { console.warn('lyric/new failed', e); }
      if (j && j.code === 200) {
        const lyricOf = (o) => (o && o.lyric) || '';
        const yrc = lyricOf(j.yrc) || (j.lrc && j.lrc.yrc && lyricOf(j.lrc.yrc)) || '';
        const lrc = lyricOf(j.lrc) || '';
        const ytlrc = lyricOf(j.ytlrc) || (j.lrc && j.lrc.ytlrc && lyricOf(j.lrc.ytlrc)) || '';
        const tlrc = lyricOf(j.tlyric) || '';
        if (yrc || lrc) {
          return { yrc: yrc, lrc: lrc, tr: ytlrc || tlrc, ytr: ytlrc, wordByWord: !!yrc };
        }
      }
      try {
        const old = await NCM.get('/lyric', { id });
        if (old && old.code === 200 && old.lrc && old.lrc.lyric) {
          return { yrc: '', lrc: old.lrc.lyric, tr: (old.tlyric && old.tlyric.lyric) || '', ytr: '', wordByWord: false };
        }
      } catch (e) { console.warn('lyric fallback failed', e); }
      return null;
    }
    // 其它平台：统一走后端 /api/lyric（各家逐字已在后端转成同一套 YRC）
    try {
      const j = await NCM.get('/lyric', { id: String(id) });
      if (!j || !j.ok) return null;
      return {
        yrc: j.yrc || '',
        lrc: j.lrc || '',
        tr: j.tr || '',
        ytr: '',
        wordByWord: !!j.wordByWord,
      };
    } catch (e) { console.warn('lyric failed', e); }
    return null;
  };

  /* 我喜欢的音乐（收藏） */
  NCM.likedTracks = async function (uid) {
    if (!isNet()) {
      const j = await NCM.get('/my/liked', { platform: NCM.platform });
      if (!j || !j.ok) throw new Error((j && j.error) || '获取收藏列表失败');
      return (j.songs || []).map(normalizeTrack);
    }
    const uid2 = uid || (NCM.profile && NCM.profile.userId);
    if (!uid2) throw new Error('未登录');
    const j = await NCM.get('/likelist', { uid: uid2 });
    if (j.code !== 200 || !j.ids) throw new Error('获取收藏列表失败');
    const ids = j.ids.slice(0, 1000);
    if (!ids.length) return [];
    const d = await NCM.get('/song/detail', { ids: ids.join(',') });
    if (d.code !== 200 || !d.songs) throw new Error('获取收藏歌曲失败');
    return d.songs.map(normalizeTrack);
  };

  /* 收藏状态缓存（Folia getLikedSongs 带 timestamp 破两分钟缓存） */
  let likeCache = { at: 0, ids: null };

  NCM.likedIds = async function (force) {
    if (!isNet()) {
      const now = Date.now();
      if (!force && likeCache.ids && now - likeCache.at < 30000) return likeCache.ids;
      const j = await NCM.get('/my/liked-ids', { platform: NCM.platform, force: force ? 1 : '' });
      if (!j || !j.ok) throw new Error((j && j.error) || '获取收藏列表失败');
      likeCache = { at: now, ids: new Set((j.ids || []).map(String)) };
      return likeCache.ids;
    }
    const now = Date.now();
    if (!force && likeCache.ids && now - likeCache.at < 30000) return likeCache.ids;
    const uid = NCM.profile && NCM.profile.userId;
    if (!uid) throw new Error('未登录');
    const j = await NCM.get('/likelist', { uid: uid, timestamp: now });
    if (j.code !== 200 || !j.ids) throw new Error('获取收藏列表失败');
    likeCache = { at: now, ids: new Set(j.ids) };
    return likeCache.ids;
  };

  /* 收藏 / 取消收藏：Folia netease.ts 的 likeSong(id, like) → /like?id=&like= */
  NCM.setLike = async function (id, like) {
    if (!isNet()) {
      const r = await fetch('/api/my/like?platform=' + encodeURIComponent(NCM.platform), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: String(id), like: Boolean(like) }),
      });
      const j = await r.json().catch(function () { return null; });
      if (!j || !j.ok) {
        const msg = (j && j.error) || ('HTTP ' + r.status);
        if (/auth|login/i.test(msg)) throw new Error('请先登录');
        throw new Error(msg);
      }
      const raw = String(id).replace(/^[a-z0-9]+:/i, '');
      if (likeCache.ids) {
        if (like) likeCache.ids.add(raw); else likeCache.ids.delete(raw);
      }
      return j;
    }
    const j = await NCM.get('/like', { id: id, like: like ? 'true' : 'false' });
    if (j.code === 301) throw new Error('请先登录');
    if (j.code !== 200) throw new Error(j.msg || j.message || ('收藏接口返回 ' + (j.code || '?') + '）'));
    if (!likeCache.ids || !likeCache.at) {
      likeCache.at = 0;
    } else if (like) {
      likeCache.ids.add(id);
    } else {
      likeCache.ids.delete(id);
    }
    return j;
  };

  function normalizeTrack(t) {
    // 网易云的条目是 ar/al 结构，其它平台已经是 artists/album/pic 的扁平结构
    if (Array.isArray(t.ar) || (t.al && typeof t.al === 'object')) {
      const ar = t.ar || [];
      return {
        id: t.id,
        name: t.name,
        artists: ar.map((a) => a.name).join(' / '),
        artistsList: ar.map((a) => ({ id: a.id, name: a.name })),
        album: ((t.al || {}).name || ''),
        pic: ((t.al || {}).picUrl || ''),
        duration: t.dt || 0,
        provider: 'netease',
      };
    }
    return {
      id: t.id,
      name: t.name || '',
      artists: t.artists || '',
      artistsList: [],
      album: t.album || '',
      pic: t.pic || '',
      duration: t.duration || 0,
      provider: t.provider || '',
    };
  }

  // 歌手全部歌曲（Folia：eapi /api/v1/artist/songs，失败退 /api/artist/top/song）
  NCM.artistSongs = async function (id, limit = 100) {
    try {
      const j = await NCM.get('/artist/songs', { id, limit, offset: 0, order: 'hot' });
      const list = j.songs || (j.data && j.data.songs) || [];
      return list.map(normalizeTrack);
    } catch (e) { console.warn('artist songs failed', e); }
    return [];
  };

  NCM.normalizeTrack = normalizeTrack;

  window.NCM = NCM;
})();
