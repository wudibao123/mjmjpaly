// MJMJ · 波点音乐适配器（bodian-music-api）
// 曲库是酷我，扫码后能拿到完整音源；音源/歌词都走同一个包。
const path = require('path');
const crypto = require('crypto');
const { makeId, cover, qrDataUrl, readJson, writeJson, toYrc, yrcToLrc, qualityChain } = require('./common');

let mod = null;
let modError = null;
function loadApi() {
  if (mod) return mod;
  if (modError) return null;
  try {
    mod = require('bodian-music-api');
    return mod;
  } catch (e) {
    modError = e;
    console.warn('[多平台] 波点音乐不可用：', e.message);
    return null;
  }
}

function isAvailable() {
  const m = loadApi();
  return Boolean(m && typeof m.createBodianApi === 'function');
}

function createSessions(file) {
  let current = readJson(file, null) || null;
  let revision = 0;
  const persist = () => {
    try {
      if (current) writeJson(file, current);
      else require('fs').rmSync(file, { force: true });
    } catch (e) { /* 忽略 */ }
  };
  return {
    get revision() { return revision; },
    get: () => current,
    set(v) { current = v; revision++; persist(); },
    clear() { current = null; revision++; persist(); },
  };
}

const state = { api: null };

function init(dir) {
  const m = loadApi();
  if (!m) return;
  const deviceFile = path.join(dir, 'bodian-device.json');
  const saved = readJson(deviceFile, null);
  const deviceId = saved && /^[a-f0-9]{32}$/.test(saved.id || '') ? saved.id : crypto.randomBytes(16).toString('hex');
  if (!saved) writeJson(deviceFile, { id: deviceId, createdAt: Date.now() });
  state.api = m.createBodianApi({ deviceId, sessions: createSessions(path.join(dir, 'bodian-session.json')) });
}

async function call(operation, params) {
  if (!state.api) throw new Error('波点音乐后端没有加载成功');
  const r = await state.api.request(operation, params || {});
  if (!r || r.ok !== true) {
    const e = new Error((r && r.error && r.error.message) || '波点音乐请求失败');
    e.code = r && r.error && r.error.code;
    throw e;
  }
  return r.data;
}

function slim(it) {
  const artists = Array.isArray(it.artists) && it.artists.length
    ? it.artists.map((a) => a.name).filter(Boolean).join(' / ')
    : (it.artist || '');
  const feeType = (it.payInfo && it.payInfo.paytype) || 0;
  return {
    id: makeId('bodian', it.id || it.musicRid),
    provider: 'bodian',
    name: it.name || it.songName || '',
    artists,
    album: it.album || '',
    pic: cover(it.albumPic || it.albumPic120 || ''),
    duration: Number(it.duration ? it.duration * 1000 : 0),
    fee: feeType ? 'VIP' : '',
  };
}

async function search({ keywords, limit = 30 }) {
  const data = await call('search', { query: keywords, limit: Math.min(limit, 50), offset: 0 });
  const list = (data && (data.resultList || data.list)) || [];
  return { songs: list.slice(0, limit).map(slim), count: list.length };
}

async function detail(ids) {
  const out = [];
  for (const id of ids) {
    try {
      out.push(slim(await call('song_detail', { id })));
    } catch (e) { /* 跳过 */ }
  }
  return out;
}

async function lyric(rawId) {
  const data = await call('lyrics', { id: rawId });
  const main = (data && data.mainText) || '';
  const wordByWordText = (data && data.wordByWordText) || '';
  // 波点两套都给：wordByWordText 是 AWLRC 逐字，mainText 是行级
  const yrc = toYrc(wordByWordText);
  return {
    yrc,
    lrc: main || yrcToLrc(yrc),
    tr: '',
    wordByWord: Boolean(yrc),
  };
}

async function resolveUrl(rawId, preferQuality) {
  const chain = qualityChain(preferQuality, ['standard', 'high', 'lossless']);
  for (const quality of chain) {
    try {
      const a = await call('audio', { id: rawId, quality });
      if (a && a.url) {
        return {
          url: a.url,
          quality: a.quality || quality,
          headers: {},
          preview: Boolean(a.preview),
          clipStartMs: (a.preview && a.preview.startTime) || 0,
        };
      }
    } catch (e) {
      if (e.code === 'auth-required') return { url: '', quality: '', headers: {}, reason: '这首需要登录波点账号才能播放' };
      if (e.code === 'region-restricted') return { url: '', quality: '', headers: {}, reason: '波点音源仅限中国大陆网络' };
    }
  }
  return { url: '', quality: '', headers: {}, reason: '波点音乐没有返回可用音源' };
}

/* ---------------- 歌单 / 收藏 ---------------- */
const guarded = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    const msg = String((e && e.message) || e);
    if ((e && e.code === 'auth-required') || /sign-in|sign in|login|auth/i.test(msg)) {
      throw new Error('请先扫码登录波点音乐');
    }
    throw e;
  }
};

const asList = (value) => (Array.isArray(value) ? value : (value && Array.isArray(value.list) ? value.list : []));

function playlistSlim(p, owned) {
  const id = String(p.id || p.pid || p.playlistId || '');
  const name = p.name || p.title || p.playlistName || '未命名歌单';
  const pic = cover(p.pic || p.cover || p.coverUrl || p.picUrl || p.albumPic || '');
  const count = Number(p.musicCount || p.musicNum || p.songNum || p.total || p.count || 0) || 0;
  return {
    id: makeId('bodian', id),
    rawId: id,
    name,
    pic,
    trackCount: count,
    liked: Boolean(p.isFond) || (!owned && /喜欢/.test(name)),
  };
}

// 记住哪些歌单是「我喜欢」：它的曲目要走 liked_songs，不是普通歌单接口
const playlistMeta = new Map();

async function playlists() {
  return guarded(async () => {
    const data = await call('user_playlists', { limit: 100, offset: 0 });
    const out = [];
    // 自建歌单：{ owned: { playLists: [...] } }
    const ownedBox = data && data.owned;
    const ownedList = Array.isArray(ownedBox) ? ownedBox : ((ownedBox && (ownedBox.playLists || ownedBox.list)) || []);
    ownedList.forEach((p) => out.push(playlistSlim(p, true)));
    // 我喜欢：liked 是单个歌单对象（不是数组），字段 isFond=true
    const likedBox = data && data.liked;
    if (likedBox && (likedBox.id || likedBox.pid)) {
      const row = { ...playlistSlim(likedBox, true), liked: true, name: likedBox.name || '我喜欢的音乐' };
      out.push(row);
      playlistMeta.set(row.rawId, { liked: true });
    }
    // 收藏的歌单：{ collected: { playLists: [...] } }
    const collBox = data && data.collected;
    const collList = Array.isArray(collBox) ? collBox : ((collBox && collBox.playLists) || []);
    collList.forEach((p) => out.push(playlistSlim(p, false)));
    out.forEach((p) => {
      if (!playlistMeta.has(p.rawId)) playlistMeta.set(p.rawId, { liked: Boolean(p.liked) });
    });
    // 同一个歌单可能在两类里都出现，按 id 去重
    const seen = new Set();
    return out.filter((p) => {
      if (!p.rawId || seen.has(p.rawId)) return false;
      seen.add(p.rawId);
      return true;
    });
  });
}

async function playlistTracks(rawId) {
  // 「我喜欢」没有普通歌单曲目，得走 liked_songs
  if (!playlistMeta.has(rawId)) {
    try { await playlists(); } catch (e) { /* 拿不到就按普通歌单试 */ }
  }
  if (playlistMeta.get(rawId) && playlistMeta.get(rawId).liked) {
    const liked = await call('liked_songs', { limit: 100, offset: 0 });
    const list = asList(liked && (liked.list || liked.resultList));
    return list.map(slim);
  }
  return guarded(async () => {
    const data = await call('playlist_tracks', { id: rawId, limit: 100, offset: 0 });
    const list = asList(data && (data.list || data.resultList));
    return list.map(slim);
  });
}

async function likedTracks() {
  return guarded(async () => {
    const data = await call('liked_songs', { limit: 100, offset: 0 });
    const list = asList(data && (data.list || data.resultList));
    return list.map(slim);
  });
}

async function likedIds() {
  try {
    const list = await likedTracks();
    return list.map((s) => String(s.id).replace(/^bodian:/, ''));
  } catch (e) {
    return [];
  }
}

async function setLike(rawId, like) {
  return guarded(async () => {
    // 波点这个接口的字段叫 liked（不是 like）
    await call('like_song', { id: rawId, liked: Boolean(like) });
    return true;
  });
}

const login = {
  kind: 'qr',
  title: '波点音乐',
  hint: '用「波点音乐」App 扫码登录',
  async status() {
    if (!state.api) return { loggedIn: false };
    try {
      const user = await call('login_status');
      if (!user) return { loggedIn: false };
      return { loggedIn: true, profile: { nickname: user.nickname || '波点用户', avatarUrl: cover(user.avatarUrl) || '' } };
    } catch (e) {
      return { loggedIn: false };
    }
  },
  async start() {
    const { key } = await call('login_qr_key');
    const created = await call('login_qr_create', { key });
    const qrimg = (created && (created.imageUrl || created.qrimg)) || (await qrDataUrl('https://bodian.kuwo.cn'));
    return { key, qrimg };
  },
  async check(key) {
    const r = await call('login_qr_check', { key });
    return (r && r.state) || 'waiting';
  },
  async cancel(key) {
    try { await call('login_qr_cancel', { key }); } catch (e) { /* 忽略 */ }
  },
  async logout() {
    try { await call('logout'); } catch (e) { /* 忽略 */ }
  },
};

module.exports = {
  id: 'bodian',
  name: '波点音乐',
  short: '波点',
  color: '#f472b6',
  letter: '波',
  note: '波点 App 扫码；曲库来自酷我',
  login,
  init,
  isAvailable,
  search,
  detail,
  lyric,
  resolveUrl,
  library: { playlists, playlistTracks, likedTracks, likedIds, setLike },
};
