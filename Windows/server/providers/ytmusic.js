// MJMJ · YouTube Music 适配器（youtubei.js，匿名模式）
// YouTube Music 没有扫码登录：曲库匿名可读可放，付费歌受版权限制。
let YTMusic = null;
let ytError = null;

function loadLib() {
  if (YTMusic) return YTMusic;
  if (ytError) return null;
  try {
    // youtubei.js 是 ESM 包，Electron/Node 里用动态 import
    return null;
  } catch (e) {
    ytError = e;
    return null;
  }
}

let ytPromise = null;
function getYt() {
  if (ytPromise) return ytPromise;
  ytPromise = (async () => {
    const mod = await import('youtubei.js');
    // 18.x 把入口换成了 Innertube，老版本叫 YTMusic
    YTMusic = mod.Innertube || mod.YTMusic || mod.default;
    if (!YTMusic || typeof YTMusic.create !== 'function') throw new Error('youtubei.js 没有可用的入口');
    return await YTMusic.create({ retrieve_player: false });
  })().catch((e) => {
    ytError = e;
    const msg = /Connect Timeout|ETIMEDOUT|ENOTFOUND|fetch failed/i.test(String(e && e.message))
      ? '连不上 YouTube（国内网络需要代理）'
      : e.message;
    console.warn('[多平台] YouTube Music 不可用：', msg);
    ytPromise = null;
    return null;
  });
  return ytPromise;
}

function isAvailable() {
  try {
    require.resolve('youtubei.js');
    return true;
  } catch (e) {
    return false;
  }
}

const thumb = (thumbs) => {
  const list = (thumbs && (thumbs.contents || thumbs)) || [];
  if (!Array.isArray(list) || !list.length) return '';
  const item = list[list.length - 1] || list[0];
  return (item && (item.url || item)) || '';
};

function slim(t) {
  const artists = (t.artists || []).map((a) => a.name).filter(Boolean).join(' / ');
  return {
    id: 'ytmusic:' + t.id,
    provider: 'ytmusic',
    name: t.title || t.name || '',
    artists,
    album: (t.album && (t.album.name || t.album.title)) || '',
    pic: thumb(t.thumbnails) || thumb(t.thumbnail),
    duration: Number(t.duration_seconds ? t.duration_seconds * 1000 : 0) || (t.duration && t.duration.seconds ? t.duration.seconds * 1000 : 0),
    fee: '',
  };
}

async function search({ keywords, limit = 30 }) {
  const yt = await getYt();
  if (!yt) throw new Error(ytError ? 'YouTube Music 连不上（国内网络需要代理）' : 'YouTube Music 后端没有加载成功');
  const res = await yt.music.search(keywords, { type: 'song' });
  const items = (res && res.songs && (res.songs.contents || res.songs)) || [];
  return { songs: items.filter((x) => x && x.id).slice(0, limit).map(slim), count: items.length };
}

async function detail(ids) {
  const yt = await getYt();
  if (!yt) return [];
  const out = [];
  for (const id of ids) {
    try {
      const info = await yt.music.getInfo(id);
      const d = info && info.basic_info ? info.basic_info : {};
      out.push({
        id: 'ytmusic:' + id,
        provider: 'ytmusic',
        name: d.title || '',
        artists: d.author || '',
        album: (d.album && d.album.name) || '',
        pic: thumb(d.thumbnail) || '',
        duration: Number(d.duration * 1000) || 0,
        fee: '',
      });
    } catch (e) { /* 跳过 */ }
  }
  return out;
}

async function lyric(rawId) {
  // YouTube Music 只给纯文本歌词，没有时间轴
  return { lrc: '', tr: '', wordByWord: false, plain: '' };
}

async function resolveUrl(rawId) {
  try {
    const yt = await getYt();
    if (!yt) throw new Error('YouTube Music 后端没有加载成功');
    const info = await yt.getInfo(rawId);
    const format = info.chooseFormat({ type: 'audio', quality: 'best' });
    if (!format) return { url: '', quality: '', headers: {}, reason: 'YouTube Music 没有给出音频格式（可能是会员专属）' };
    const headers = {};
    if (format.url) return { url: format.url, quality: 'standard', headers };
    return { url: '', quality: '', headers, reason: 'YouTube Music 只给了加密流，暂不支持' };
  } catch (e) {
    return { url: '', quality: '', headers: {}, reason: 'YouTube Music 取流失败：' + e.message };
  }
}

module.exports = {
  id: 'ytmusic',
  name: 'YouTube Music',
  short: 'YT Music',
  color: '#ff0033',
  letter: 'Y',
  note: '免登录；国内网络需要代理',
  login: null,
  init() {},
  isAvailable,
  search,
  detail,
  lyric,
  resolveUrl,
};
