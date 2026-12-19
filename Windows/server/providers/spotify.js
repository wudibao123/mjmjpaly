// MJMJ · Spotify 适配器（Web API + PKCE 登录，仅曲库检索）
// Spotify 没有扫码登录，也没有可以直接播的直链（受 Widevine 保护）：
// 这里只提供搜索与歌曲信息，播放需要账号会员与 Spotify 客户端。
const crypto = require('crypto');
const path = require('path');
const { makeId, cover, readJson, writeJson } = require('./common');

const SCOPES = 'user-read-private user-read-email streaming';
const API = 'https://api.spotify.com/v1';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const AUTH_URL = 'https://accounts.spotify.com/authorize';

const state = { dir: '', auth: null, pending: null, verifier: '' };

function clientId() {
  return (state.auth && state.auth.clientId) || process.env.SPOTIFY_CLIENT_ID || '';
}
function redirectUri() {
  return (state.auth && state.auth.redirectUri) || process.env.SPOTIFY_REDIRECT_URI || 'http://127.0.0.1:31999/spotify/callback';
}

function load() {
  state.auth = readJson(path.join(state.dir, 'spotify-auth.json'), null) || {};
}
function save() {
  writeJson(path.join(state.dir, 'spotify-auth.json'), state.auth);
}

function init(dir) {
  state.dir = dir;
  load();
}

function isAvailable() {
  return Boolean(clientId());
}

async function token() {
  if (!state.auth) load();
  const t = state.auth || {};
  if (t.accessToken && t.expiresAt && t.expiresAt > Date.now() + 60000) return t.accessToken;
  if (!t.refreshToken) return '';
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refreshToken, client_id: clientId() });
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error('Spotify 令牌刷新失败：HTTP ' + r.status);
  const j = await r.json();
  state.auth.accessToken = j.access_token;
  state.auth.expiresAt = Date.now() + (j.expires_in || 3600) * 1000;
  save();
  return state.auth.accessToken;
}

async function api(p) {
  const tk = await token();
  if (!tk) throw new Error('Spotify 未登录');
  const r = await fetch(API + p, { headers: { authorization: 'Bearer ' + tk } });
  if (!r.ok) throw new Error('Spotify 接口失败：HTTP ' + r.status);
  return r.json();
}

function slim(t) {
  return {
    id: makeId('spotify', t.id),
    provider: 'spotify',
    name: t.name || '',
    artists: (t.artists || []).map((a) => a.name).filter(Boolean).join(' / '),
    album: (t.album && t.album.name) || '',
    pic: cover(thumbImg(t.album && t.album.images)) || cover(thumbImg(t.images)),
    duration: Number(t.duration_ms || 0),
    fee: '',
  };
}

function thumbImg(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return (list[list.length > 1 ? 1 : 0] || list[0] || {}).url || '';
}

async function search({ keywords, limit = 30 }) {
  const j = await api('/search?' + new URLSearchParams({ q: keywords, type: 'track', limit: String(Math.min(limit, 50)) }));
  const items = (j && j.tracks && j.tracks.items) || [];
  return { songs: items.map(slim), count: items.length };
}

async function detail(ids) {
  const out = [];
  for (const id of ids) {
    try {
      const j = await api('/tracks/' + encodeURIComponent(id));
      out.push(slim({ ...j, album: j.album }));
    } catch (e) { /* 跳过 */ }
  }
  return out;
}

async function lyric() {
  return { lrc: '', tr: '', wordByWord: false };
}

async function resolveUrl() {
  // Spotify 的音频受 Widevine 保护，拿不到可直接播放的直链
  return { url: '', quality: '', headers: {}, reason: 'Spotify 音源受版权保护，只能在官方客户端播放；这里只做曲库检索' };
}

/* ---- 登录：浏览器授权码 + PKCE ---- */
const login = {
  kind: 'browser',
  title: 'Spotify',
  hint: '点下面按钮打开浏览器授权；没配置 Client ID 时在「设置」里填',
  canLogin() {
    return Boolean(clientId());
  },
  async status() {
    if (!state.auth) load();
    if (!state.auth || !state.auth.accessToken) return { loggedIn: false };
    try {
      const me = await api('/me');
      return { loggedIn: true, profile: { nickname: me.display_name || me.id || 'Spotify 用户', avatarUrl: cover(thumbImg(me.images)) || '' } };
    } catch (e) {
      return { loggedIn: Boolean(state.auth.refreshToken) };
    }
  },
  /** 生成授权地址（PKCE），宿主打开浏览器 */
  async start() {
    if (!clientId()) throw new Error('还没配置 Spotify Client ID');
    state.verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(state.verifier).digest('base64url');
    const params = new URLSearchParams({
      client_id: clientId(),
      response_type: 'code',
      redirect_uri: redirectUri(),
      code_challenge_method: 'S256',
      code_challenge: challenge,
      scope: SCOPES,
    });
    return { key: state.verifier, url: AUTH_URL + '?' + params.toString() };
  },
  async check() { return (await login.status()).loggedIn ? 'confirmed' : 'waiting'; },
  async cancel() { /* 不占资源 */ },
  /** 授权回调里带回 code 时换 token */
  async complete(code) {
    if (!state.verifier) throw new Error('授权流程已失效，请重新点「授权登录」');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      client_id: clientId(),
      code_verifier: state.verifier,
    });
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok) throw new Error('Spotify 换取令牌失败：HTTP ' + r.status);
    const j = await r.json();
    state.auth = {
      clientId: clientId(),
      redirectUri: redirectUri(),
      accessToken: j.access_token,
      refreshToken: j.refresh_token || (state.auth && state.auth.refreshToken) || '',
      expiresAt: Date.now() + (j.expires_in || 3600) * 1000,
    };
    save();
    return true;
  },
  async logout() {
    state.auth = { clientId: clientId(), redirectUri: redirectUri() };
    save();
  },
  /** 设置 Client ID（没配置时 UI 里让用户填） */
  configure({ clientId: id, redirectUri: uri }) {
    load();
    if (id !== undefined) state.auth.clientId = String(id || '').trim();
    if (uri !== undefined) state.auth.redirectUri = String(uri || '').trim();
    save();
    return { clientId: clientId(), redirectUri: redirectUri() };
  },
  info() {
    return { clientId: clientId(), redirectUri: redirectUri(), loggedIn: Boolean(state.auth && state.auth.accessToken) };
  },
};

module.exports = {
  id: 'spotify',
  name: 'Spotify',
  short: 'Spotify',
  color: '#1db954',
  letter: 'S',
  note: '只做曲库检索；播放需官方客户端',
  login,
  init,
  isAvailable,
  search,
  detail,
  lyric,
  resolveUrl,
};
