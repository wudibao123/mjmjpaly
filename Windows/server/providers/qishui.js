// MJMJ · 汽水音乐适配器（qishui-music-api）
// 包只给协议，不给磁盘也不开服务：会话由这里加密落盘，扫码/搜索/取源都走它。
const crypto = require('crypto');
const path = require('path');
const { makeId, cover, imageOf, qrDataUrl, readJson, writeJson, pickLyric, toYrc, yrcToLrc, qualityChain } = require('./common');

let apiFactory = null;
let apiError = null;
function loadApi() {
  if (apiFactory) return apiFactory;
  if (apiError) return null;
  try {
    const mod = require('qishui-music-api');
    apiFactory = mod;
    return apiFactory;
  } catch (e) {
    apiError = e;
    console.warn('[多平台] 汽水音乐不可用：', e.message);
    return null;
  }
}

function isAvailable() {
  const m = loadApi();
  return Boolean(m && typeof m.createQishuiApi === 'function');
}

// session 仓库：qishui-music-api 要求同步读写，这里内存 + 加密文件
function createSessions(file, deviceIdValue) {
  let current = readJson(file, null) || null;
  let revision = 0;
  const persist = () => {
    try {
      if (current) writeJson(file, current);
      else require('fs').rmSync(file, { force: true });
    } catch (e) { /* 落盘失败不影响本次运行 */ }
  };
  return {
    deviceId: deviceIdValue,
    get revision() { return revision; },
    get: () => current,
    set(value) { current = value; revision++; persist(); },
    clear() { current = null; revision++; persist(); },
  };
}

const state = { dir: '', sessions: null };

function init(dir) {
  state.dir = dir;
  const mod = loadApi();
  if (!mod) return;
  const deviceIdValue = mod.createQishuiDeviceId();
  state.sessions = createSessions(path.join(dir, 'qishui-session.json'), deviceIdValue);
  state.api = mod.createQishuiApi({ deviceId: deviceIdValue, sessions: state.sessions });
  state.deviceIdValue = deviceIdValue;
}

async function call(operation, params) {
  const mod = loadApi();
  if (!mod || !state.api) throw new Error('汽水音乐后端没有加载成功');
  const r = await state.api.request(operation, params || {});
  if (!r || r.ok !== true) {
    const e = new Error((r && r.error && r.error.message) || '汽水音乐请求失败');
    e.code = r && r.error && r.error.code;
    throw e;
  }
  return r.data;
}

const trackName = (t) => (t.base_info && t.base_info.name) || '';
const trackArtists = (t) => {
  const list = (t.related_info && t.related_info.artist_links) || [];
  return list.map((a) => a.name).filter(Boolean).join(' / ');
};
const trackAlbum = (t) => (t.related_info && t.related_info.album_link && t.related_info.album_link.name) || '';
const trackPic = (t) => imageOf(t.display_info && t.display_info.cover_url) || '';
const trackDuration = (t) => Number((t.base_info && t.base_info.duration_ms) || 0);

function slim(t) {
  return {
    id: makeId('qishui', t.id),
    provider: 'qishui',
    name: trackName(t),
    artists: trackArtists(t),
    album: trackAlbum(t),
    pic: trackPic(t),
    duration: trackDuration(t),
    fee: '',
  };
}

async function search({ keywords, limit = 30 }) {
  const page = await call('search', { query: keywords, limit: Math.min(limit, 50), offset: 0 });
  const items = (page && page.items) || [];
  const songs = [];
  for (const t of items.slice(0, limit)) {
    // 搜索结果里的封面常常是空的，补一次详情（失败就先用空封面，不挡搜索）
    let song = slim(t);
    if (!song.pic) {
      try {
        song = slim(await call('song_detail', { id: t.id }));
      } catch (e) { /* 忽略 */ }
    }
    songs.push(song);
  }
  return { songs, count: songs.length };
}

async function detail(ids) {
  const out = [];
  for (const id of ids) {
    try {
      out.push(slim(await call('song_detail', { id })));
    } catch (e) { /* 跳过拿不到的 */ }
  }
  return out;
}

async function lyric(rawId) {
  const data = await call('lyrics', { id: rawId });
  const raw = (data && data.lyric_entity && data.lyric_entity.content) || '';
  if (!raw) return { yrc: '', lrc: '', tr: '', wordByWord: false };
  // 汽水给的是 [行起始ms,时长ms]<字偏移,时长,0>字…，转成统一 YRC（逐字）
  const yrc = toYrc(raw);
  const trMap = (data && data.lang_translations) || {};
  let tr = '';
  Object.keys(trMap).forEach((lang) => {
    const node = trMap[lang];
    const content = (node && (node.content || (node.lyric_entity && node.lyric_entity.content))) || '';
    if (!content) return;
    const lines = String(content).split('\n').map((l) => {
      const m = /^\[(\d+),\d+\](.*)$/.exec(l.trim());
      if (!m) return '';
      const text = m[2].replace(/<\d+,\d+(?:,\d+)?>/g, '').trim();
      if (!text) return '';
      const ms = Number(m[1]);
      return '[' + String(Math.floor(ms / 60000)).padStart(2, '0') + ':' +
        ((ms % 60000) / 1000).toFixed(3).padStart(6, '0') + ']' + text;
    }).filter(Boolean);
    if (lines.length) tr = lines.join('\n');
  });
  return { yrc, lrc: yrcToLrc(yrc), tr, wordByWord: Boolean(yrc) };
}

async function resolveUrl(rawId, preferQuality) {
  // 汽水请求音质的合法值就是 standard / high / lossless / hires（包内自己映射到车机档位）
  const chain = qualityChain(preferQuality, ['standard', 'high', 'lossless']);
  let lastReason = '';
  for (const quality of Array.from(new Set(chain))) {
    try {
      const a = await call('audio', { id: rawId, quality });
      if (a && a.url) {
        return {
          url: a.url,
          quality: a.quality || 'standard',
          headers: {},
          preview: a.preview === true,
          clipStartMs: a.clipStartMs || 0,
        };
      }
    } catch (e) {
      lastReason = e.message || '';
      // 这一档只有加密流，换下一档
      if (/protected audio|decryption|Unsupported/i.test(lastReason)) continue;
    }
  }
  return { url: '', quality: '', headers: {}, reason: lastReason || '汽水音乐没有返回未加密音源' };
}

/* ---------------- 歌单 / 收藏 ---------------- */
const needLogin = (e) => {
  const msg = String((e && e.message) || e);
  if ((e && e.code === 'auth-required') || /sign in|login|auth/i.test(msg)) return new Error('请先扫码登录汽水音乐');
  return e;
};
const guarded = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    throw needLogin(e);
  }
};

const playlistTitle = (p) => {
  const b = (p && p.base_info) || p || {};
  return b.name || b.title || '';
};
const playlistPic = (p) => {
  const b = (p && p.base_info) || p || {};
  return imageOf(b.cover_url || b.url_cover || b.cover || b.pic) || '';
};

async function playlists() {
  return guarded(async () => {
    const page = await call('user_playlists', { limit: 100, offset: 0 });
    const items = (page && page.items) || [];
    return items.map((p) => {
      const b = (p && p.base_info) || p || {};
      return {
        id: makeId('qishui', b.id || p.id || ''),
        rawId: String(b.id || p.id || ''),
        ownerId: String(b.owner_id || p.owner_id || ''),
        name: playlistTitle(p) || '未命名歌单',
        pic: playlistPic(p),
        trackCount: Number(b.total_count || b.count || p.total_count || 0) || 0,
        liked: Number(b.type) === 1,
      };
    }).filter((p) => p.rawId);
  });
}

async function playlistTracks(rawId, ownerId) {
  return guarded(async () => {
    const page = await call('playlist_tracks', { id: rawId, ownerId: ownerId || '', limit: 100, offset: 0 });
    const items = (page && page.items) || [];
    return items.map(slim);
  });
}

async function likedTracks() {
  return guarded(async () => {
    // 汽水只给收藏的 id，时长/封面要再按 id 拉
    const data = await call('liked_songs', {});
    const ids = (data && data.ids) || [];
    const out = [];
    for (const id of ids.slice(0, 100)) {
      try { out.push(slim(await call('song_detail', { id }))); } catch (e) { /* 跳过 */ }
    }
    return out;
  });
}

async function likedIds() {
  return guarded(async () => {
    const data = await call('liked_songs', {});
    return (data && data.ids) || [];
  });
}

async function setLike(rawId, like) {
  return guarded(async () => {
    await call('like_song', { id: rawId, liked: Boolean(like) });
    return true;
  });
}

/* ---------------- 登录 ---------------- */
const login = {
  kind: 'qr',
  title: '汽水音乐',
  hint: '用「抖音 / 汽水音乐」App 扫码登录',
  async status() {
    const mod = loadApi();
    if (!mod || !state.api) return { loggedIn: false };
    try {
      const user = await call('login_status');
      if (!user) return { loggedIn: false };
      return { loggedIn: true, profile: { nickname: user.nickname || '汽水用户', avatarUrl: cover(user.avatar) || '' } };
    } catch (e) {
      return { loggedIn: false };
    }
  },
  async start() {
    const { key } = await call('login_qr_key');
    const { imageUrl } = await call('login_qr_create', { key });
    return { key, qrimg: imageUrl || (await qrDataUrl('https://music.douyin.com/qishui')) };
  },
  async check(key) {
    const r = await call('login_qr_check', { key });
    return r && r.state ? r.state : 'waiting';
  },
  async cancel(key) {
    try { await call('login_qr_cancel', { key }); } catch (e) { /* 过期也无所谓 */ }
  },
  async logout() {
    try { await call('logout'); } catch (e) { /* 忽略 */ }
  },
};

module.exports = {
  id: 'qishui',
  name: '汽水音乐',
  short: '汽水',
  color: '#19a58c',
  letter: '汽',
  note: '抖音扫码；只提供未加密音源',
  login,
  init,
  isAvailable,
  search,
  detail,
  lyric,
  resolveUrl,
  library: { playlists, playlistTracks, likedTracks, likedIds, setLike },
};
