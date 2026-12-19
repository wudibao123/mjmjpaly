// MJMJ · 酷狗适配器（KuGouMusicApi 库模式）
// 这个包既是 HTTP 服务也能直接当库用：这里 require 它的 main.js，不额外起服务。
// 登录态就是一组 cookie（token/userid/dfid），由这里加密落盘。
const path = require('path');
const crypto = require('crypto');
const { makeId, cover, qrDataUrl, readJson, writeJson, toYrc, yrcToLrc, qualityChain } = require('./common');

let lib = null;
let libError = null;

function loadLib() {
  if (lib) return lib;
  if (libError) return null;
  try {
    process.env.platform = process.env.platform || 'lite';
    lib = require('kugoumusicapi/main.js');
    return lib;
  } catch (e) {
    libError = e;
    console.warn('[多平台] 酷狗音乐不可用：', e.message);
    return null;
  }
}

function isAvailable() {
  return Boolean(loadLib());
}

const state = { dir: '', cookies: null, file: '' };

function deviceCookies() {
  const guid = crypto.randomUUID().replace(/-/g, '').toUpperCase();
  const digest = crypto.createHash('md5').update(guid).digest('hex');
  const mac = Array.from(crypto.randomBytes(6)).map((v) => v.toString(16).padStart(2, '0')).join(':').toUpperCase();
  return {
    KUGOU_API_PLATFORM: 'lite',
    KUGOU_API_GUID: guid,
    KUGOU_API_MID: BigInt('0x' + digest).toString(10),
    KUGOU_API_DEV: crypto.randomBytes(5).toString('hex').toUpperCase(),
    KUGOU_API_MAC: mac,
    KUGOU_API_WEBGL: BigInt('0x' + crypto.randomBytes(8).toString('hex')).toString(10),
  };
}

function save() {
  try {
    writeJson(state.file, state.cookies);
  } catch (e) { /* 落盘失败不拦运行 */ }
}

function init(dir) {
  state.dir = dir;
  state.file = path.join(dir, 'kugou-cookie.json');
  const saved = readJson(state.file, null);
  state.cookies = saved && typeof saved === 'object' && Object.keys(saved).length ? saved : deviceCookies();
  save();
  // 设备注册（拿 dfid）：注册过就不再做，失败也不影响搜索，等取源时再补
  void register(false).catch(() => {});
}

// 设备注册：酷狗给每个设备一个 dfid，没有它连普通音源都不给
let registering = null;
function register(force) {
  const c = ensure();
  if (!force && c.dfid) return Promise.resolve(true);
  if (registering) return registering;
  if (force) {
    delete c.dfid;
    save();
  }
  registering = invoke('register_dev', {})
    .then(() => Boolean(ensure().dfid))
    .finally(() => { registering = null; });
  return registering;
}

function ensure() {
  if (!state.cookies) init(state.dir || '.');
  return state.cookies;
}

async function invoke(name, params) {
  const api = loadLib();
  if (!api) throw new Error('酷狗音乐后端没有加载成功');
  if (typeof api[name] !== 'function') throw new Error('酷狗不支持这个接口：' + name);
  let res;
  try {
    res = await api[name]({ ...(params || {}), cookie: { ...ensure() } });
  } catch (e) {
    const msg = e && e.body ? JSON.stringify(e.body).slice(0, 200) : String((e && e.message) || e);
    throw new Error('酷狗接口失败（' + ((e && e.status) || '?') + '）：' + msg);
  }
  // 回包里带的新 cookie（token/userid/dfid）合并进会话
  const list = Array.isArray(res && res.cookie) ? res.cookie : [];
  let changed = false;
  list.forEach((entry) => {
    const first = String(entry || '').split(';')[0];
    const i = first.indexOf('=');
    if (i <= 0) return;
    const k = first.slice(0, i).trim();
    const v = first.slice(i + 1).trim();
    if (!v || v === 'undefined' || v === 'null') return;
    if (state.cookies[k] !== v) {
      state.cookies[k] = v;
      changed = true;
    }
  });
  if (changed) save();
  return res && res.body !== undefined ? res.body : res;
}

/* 搜索结果的图片地址是带 {size} 占位的模板 */
const picOf = (it) => {
  const tpl = (it.trans_param && it.trans_param.union_cover) || (it.album_info && it.album_info.cover) || '';
  return tpl ? cover(String(tpl).replace('{size}', '400')) : '';
};

function slim(it) {
  const singers = Array.isArray(it.Singers) && it.Singers.length
    ? it.Singers.map((s) => s.name).filter(Boolean).join(' / ')
    : String(it.SingerName || '').replace(/\s*[、,]\s*/g, ' / ');
  return {
    id: makeId('kugou', it.FileHash),
    provider: 'kugou',
    name: it.OriSongName || it.SongName || it.FileName || '',
    artists: singers,
    album: it.AlbumName || '',
    pic: picOf(it),
    duration: Number(it.Duration ? it.Duration * 1000 : 0),
    fee: Number(it.PayType || 0) > 0 ? 'VIP' : '',
    raw: { hash: it.FileHash, album_id: it.AlbumID, audio_id: it.Audioid, mix: it.MixSongID },
  };
}

async function search({ keywords, limit = 30 }) {
  try { await register(false); } catch (e) { /* 没有 dfid 也能搜 */ }
  const body = await invoke('search', { keywords, pagesize: Math.min(limit, 50), page: 1 });
  const data = body && body.data;
  const lists = (data && data.lists) || [];
  return { songs: lists.map(slim), count: (data && data.total) || lists.length };
}

async function detail(ids) {
  // 酷狗没有按 hash 批量查详情的稳定接口：从本地搜索缓存回捞，拿不到就给个占位
  const out = [];
  for (const hash of ids) {
    const cached = recent.get(hash);
    out.push(cached ? { ...cached, id: makeId('kugou', hash) } : {
      id: makeId('kugou', hash), provider: 'kugou', name: '未知歌曲', artists: '', album: '', pic: '', duration: 0, fee: '',
    });
  }
  return out;
}

// 最近搜索结果索引：命令行按 id 点歌、前端回捞详情、歌词补名字都用它
const recent = new Map();
function remember(song) {
  if (song && song.raw && song.raw.hash) recent.set(song.raw.hash, {
    name: song.name, artists: song.artists, album: song.album, pic: song.pic,
    duration: song.duration, fee: song.fee, album_id: song.raw.album_id, audio_id: song.raw.audio_id,
  });
}
const origSearch = search;
async function searchAndRemember(opts) {
  const r = await origSearch(opts);
  r.songs.forEach(remember);
  return r;
}

async function lyric(rawId) {
  // 酷狗的歌词要两步：先按 hash 搜出候选拿 accesskey，再按 id + accesskey 下载并解码
  const meta = recent.get(rawId) || {};
  let candidates = [];
  try {
    const s = await invoke('search_lyric', {
      hash: rawId,
      keywords: meta.name ? meta.name + ' ' + (meta.artists || '') : '',
      duration: Math.round((meta.duration || 0) / 1000),
      man: 'yes',
    });
    candidates = (s && s.candidates) || [];
  } catch (e) {
    candidates = [];
  }
  for (const c of candidates.slice(0, 3)) {
    try {
      // fmt=krc 拿的是逐字（酷狗把 krc 解码成 <偏移,时长,0>字 的文本）
      const body = await invoke('lyric', { id: c.id, accesskey: c.accesskey, decode: true, fmt: 'krc' });
      const text = (body && (body.decodeContent || body.content)) || '';
      if (typeof text === 'string' && text.trim()) {
        const yrc = toYrc(text);
        if (yrc) return { yrc, lrc: yrcToLrc(yrc), tr: '', wordByWord: true };
      }
    } catch (e) { /* 试下一个候选 */ }
  }
  return { yrc: '', lrc: '', tr: '', wordByWord: false };
}

async function resolveUrl(rawId, preferQuality) {
  const meta = recent.get(rawId) || {};
  try { await register(false); } catch (e) { /* 下面失败时再说 */ }
  let lastCode = 0;
  // 酷狗的档位就是码率：128 / 320 / flac
  const mapQ = { standard: '128', high: '320', lossless: 'flac' };
  const chain = qualityChain(preferQuality, ['standard', 'high', 'lossless']).map((q) => mapQ[q]);
  for (const quality of Array.from(new Set(chain))) {
    try {
      const body = await invoke('song_url', {
        hash: rawId,
        quality,
        album_id: meta.album_id || 0,
        album_audio_id: meta.audio_id || 0,
        cookie: { ...ensure() },
      });
      const list = (body && (body.url || body.data)) || [];
      const url = Array.isArray(list) ? (list[0] && (list[0].url || list[0])) : '';
      if (url && /^https?:/i.test(String(url))) {
        const resolved = quality === '128' ? 'standard' : quality === '320' ? 'high' : 'lossless';
        return { url: String(url), quality: resolved, headers: {} };
      }
    } catch (e) {
      const m = /error_code["\s:]+(\d+)/.exec(String((e && e.message) || ''));
      if (m) lastCode = Number(m[1]);
      if (lastCode === 35104) break; // 版权/VIP 限制：换音质也没用
    }
  }
  if (lastCode === 35104) {
    return {
      url: '',
      quality: '',
      headers: {},
      reason: (state.cookies && state.cookies.token) ? '酷狗这首需要 VIP 版权，当前账号放不了' : '酷狗这首需要登录/VIP；先扫码登录再试',
    };
  }
  return {
    url: '',
    quality: '',
    headers: {},
    reason: (state.cookies && state.cookies.token) ? '酷狗没有返回可用音源' : '未登录酷狗账号，普通音源也拿不到；扫码登录后再试',
  };
}

/* ---------------- 歌单 / 收藏 ---------------- */
const playlistPic = (p) => {
  const tpl = p.imgurl || p.pic || p.cover || '';
  return tpl ? cover(String(tpl).replace('{size}', '400')) : '';
};

async function playlists() {
  const body = await invoke('user_playlist', { pagesize: 100, page: 1 });
  const data = (body && body.data) || {};
  const list = data.info || data.list || data.playlists || [];
  return list.map((p) => {
    const id = String(p.listid || p.specialid || p.list_id || p.id || '');
    const name = p.listname || p.name || '未命名歌单';
    const special = Boolean(p.specialname || p.special);
    const row = {
      id: makeId('kugou', id),
      rawId: id,
      name: special ? (p.specialname || name) : name,
      pic: playlistPic(p),
      trackCount: Number(p.songcount || p.song_count || p.count || 0) || 0,
      liked: Number(p.special_type) === 2 || /我喜欢/.test(name) || /我喜欢/.test(p.specialname || ''),
      globalId: p.global_collection_id ? String(p.global_collection_id) : '',
    };
    // 曲目接口要 global_collection_id，这里把映射记住
    playlistCache.set(id, { globalId: row.globalId });
    return row;
  }).filter((p) => p.rawId);
}

/** 歌单曲目接口（get_other_list_file_nofilt）的条目：name 是「歌手 - 歌名」的整串 */
function slimFromListFile(it) {
  const whole = String(it.name || it.filename || '');
  const parts = whole.split(' - ');
  const trackName = parts.length > 1 ? parts.slice(1).join(' - ') : whole;
  const singers = Array.isArray(it.singerinfo)
    ? it.singerinfo.map((s) => s && s.name).filter(Boolean).join(' / ')
    : (parts.length > 1 ? parts[0] : '');
  const album = (it.albuminfo && (it.albuminfo.name || it.albuminfo.albumname)) || '';
  const tpl = (it.trans_param && it.trans_param.union_cover) || it.cover || (it.albuminfo && it.albuminfo.pic) || '';
  const song = {
    id: makeId('kugou', it.hash),
    provider: 'kugou',
    name: trackName,
    artists: singers,
    album,
    pic: tpl ? cover(String(tpl).replace('{size}', '400')) : '',
    duration: Number(it.timelen ? it.timelen * 1000 : 0),
    fee: Number(it.feetype || 0) > 0 ? 'VIP' : '',
    raw: { hash: it.hash, album_id: it.album_id, audio_id: it.audio_id },
  };
  remember(song);
  return song;
}

async function playlistTracks(rawId) {
  // 曲目接口认的是 global_collection_id：缓存里没有就先把歌单列表拉一遍补上
  if (!playlistCache.has(rawId)) {
    try { await playlists(); } catch (e) { /* 拿不到就用 rawId 试一次 */ }
  }
  const meta = playlistCache.get(rawId) || {};
  const id = meta.globalId || rawId;
  const body = await invoke('playlist_track_all', { id, pagesize: 100, page: 1 });
  const data = (body && body.data) || {};
  const list = data.songs || data.info || data.list || [];
  return list.map(slimFromListFile);
}

// 酷狗的收藏走 user_listen / playlist_add：这里用"我喜欢"那条特殊歌单
async function likedTracks() {
  const all = await playlists();
  const likedList = all.find((p) => p.liked);
  if (!likedList) throw new Error('没找到酷狗的「我喜欢」歌单，先扫码登录');
  return playlistTracks(likedList.rawId);
}

let likedCache = { at: 0, ids: [] };
async function likedIds(force) {
  const now = Date.now();
  if (!force && likedCache.ids.length && now - likedCache.at < 60000) return likedCache.ids;
  try {
    const all = await playlists();
    const likedList = all.find((p) => p.liked);
    if (!likedList) return [];
    // 红心状态要全量：一次多要几条，比逐页翻快
    const body = await invoke('playlist_track_all', { id: likedList.globalId || likedList.rawId, pagesize: 500, page: 1 });
    const list = ((body && body.data) || {}).songs || [];
    likedCache = { at: now, ids: list.map((x) => String(x.hash || '')).filter(Boolean) };
    return likedCache.ids;
  } catch (e) {
    return [];
  }
}

async function setLike(rawId, like) {
  const all = await playlists();
  const likedList = all.find((p) => p.liked);
  if (!likedList) throw new Error('没找到酷狗的「我喜欢」歌单，先扫码登录');
  const meta = recent.get(rawId) || {};
  if (like) {
    // add_song 的 data 是「歌名|hash|album_id|mixsongid」的逗号串
    const line = [String(meta.name || ''), rawId, meta.album_id || 0, meta.mix || 0].join('|');
    await invoke('playlist_tracks_add', { listid: likedList.rawId, data: line });
  } else {
    // delete_songs 要的是 fileid，逐个 hash 查一次曲目拿 fileid
    const tracks = await invoke('playlist_track_all', { id: likedList.globalId || likedList.rawId, pagesize: 300, page: 1 });
    const list = ((tracks && tracks.data) || {}).songs || [];
    const target = list.find((x) => String(x.hash || '').toUpperCase() === String(rawId).toUpperCase());
    if (!target || target.fileid === undefined) throw new Error('这个收藏里没找到这首歌');
    await invoke('playlist_tracks_del', { listid: likedList.rawId, fileids: String(target.fileid) });
  }
  likedCache = { at: 0, ids: [] };
  return true;
}

const playlistCache = new Map();

const login = {
  kind: 'qr',
  title: '酷狗音乐',
  hint: '用「酷狗音乐」App 扫码登录',
  async status() {
    const c = ensure();
    if (!c.token || !c.userid) return { loggedIn: false };
    try {
      const body = await invoke('user_detail', {});
      const data = (body && (body.data || body)) || {};
      const name = data.nickname || data.nick || data.username || (data.user_name) || '酷狗用户';
      const avatar = data.pic || data.avatar || data.user_pic || '';
      return { loggedIn: true, profile: { nickname: String(name), avatarUrl: cover(avatar) || '' } };
    } catch (e) {
      return { loggedIn: !!(c.token && c.userid), profile: c.token ? { nickname: '酷狗用户', avatarUrl: '' } : null };
    }
  },
  async start() {
    const body = await invoke('login_qr_key', {});
    const data = (body && body.data) || {};
    const key = data.qrcode || data.key || '';
    if (!key) throw new Error('酷狗没有返回二维码');
    const created = await invoke('login_qr_create', { key, qrimg: true });
    const base64 = created && created.data && created.data.base64;
    return { key, qrimg: base64 || (await qrDataUrl('https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=' + key)) };
  },
  async check(key) {
    const body = await invoke('login_qr_check', { key });
    const st = Number(body && body.data && body.data.status);
    if (st === 4) return 'confirmed';
    if (st === 2) return 'scanned';
    if (st === 0) return 'expired';
    return 'waiting';
  },
  async cancel() { /* 酷狗没有取消接口，过期即可 */ },
  async logout() {
    const c = ensure();
    delete c.token;
    delete c.userid;
    delete c.user_id;
    save();
  },
};

module.exports = {
  id: 'kugou',
  name: '酷狗音乐',
  short: '酷狗',
  color: '#2f9bff',
  letter: '狗',
  note: '酷狗 App 扫码；库模式内嵌，无需额外服务',
  login,
  init,
  isAvailable,
  search: searchAndRemember,
  detail,
  lyric,
  resolveUrl,
  library: { playlists, playlistTracks, likedTracks, likedIds, setLike },
};
