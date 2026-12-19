// MJMJ · 网易云适配器
// 沿用原来的 NeteaseCloudMusicApi 内嵌实例（HTTP 反代），这里只把返回压成前端通用结构。
const http = require('http');
const { makeId, cover, qualityChain, yrcToLrc } = require('./common');

let ncmPort = 0;

function bind(port) {
  ncmPort = port;
}

function request(method, targetPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { host: '127.0.0.1:' + ncmPort };
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const req = http.request({ hostname: '127.0.0.1', port: ncmPort, path: targetPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(JSON.parse(text));
        } catch (e) {
          reject(new Error('网易云接口返回了非 JSON（HTTP ' + res.statusCode + '）'));
        }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('网易云接口超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const qs = (params) => {
  const p = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  });
  return p.toString();
};

// 网易云的歌名会带 (live) 之类的尾巴；歌手名放在 ar / artists 里
const artistNames = (song) => (song.ar || song.artists || []).map((a) => a && a.name).filter(Boolean).join(' / ');
const albumOf = (song) => song.al || song.album || {};
const durationOf = (song) => Number(song.dt || song.duration || 0);

function slim(song) {
  const al = albumOf(song);
  return {
    id: makeId('netease', song.id),
    provider: 'netease',
    name: song.name || '',
    artists: artistNames(song),
    album: al.name || '',
    pic: cover(al.picUrl || al.img1x1Url || ''),
    duration: durationOf(song),
    fee: Number(song.fee || 0),
  };
}

async function search({ keywords, limit = 30 }) {
  const j = await request('GET', '/cloudsearch?' + qs({ keywords, type: 1, limit }));
  const songs = (j.result && j.result.songs) || [];
  return { songs: songs.map(slim), count: (j.result && j.result.songCount) || songs.length };
}

async function detail(ids) {
  if (!ids.length) return [];
  const j = await request('GET', '/song/detail?' + qs({ ids: ids.join(',') }));
  return (j.songs || []).map(slim);
}

// 网易云歌词：保持原来的做法（yrc 逐字 / lrc 行级 都原样取，不做任何统一转换）
async function lyric(rawId) {
  const j = await request('GET', '/lyric/new?' + qs({ id: rawId, yv: 1, ytv: 1 }));
  const lyricOf = (o) => (o && o.lyric) || '';
  const yrc = lyricOf(j.yrc) || (j.lrc && j.lrc.yrc && lyricOf(j.lrc.yrc)) || '';
  const lrc = lyricOf(j.lrc) || '';
  const tr = lyricOf(j.ytlrc) || lyricOf(j.tlyrc) || '';
  if (yrc || lrc) return { yrc, lrc: lrc || yrcToLrc(yrc), tr, wordByWord: Boolean(yrc) };
  try {
    const old = await request('GET', '/lyric?' + qs({ id: rawId }));
    return {
      yrc: '',
      lrc: (old.lrc && old.lrc.lyric) || '',
      tr: (old.tlyric && old.tlyric.lyric) || '',
      wordByWord: false,
    };
  } catch (e) {
    return { yrc: '', lrc: '', tr: '', wordByWord: false };
  }
}

/** 取播放直链：按偏好音质降级（登录与否都试） */
async function resolveUrl(rawId, preferQuality) {
  const pick = (j) => (j && j.code === 200 && j.data && j.data[0] && j.data[0].url ? String(j.data[0].url) : '');
  const chain = qualityChain(preferQuality, ['standard', 'high', 'lossless'])
    .map((q) => ({ standard: 'standard', high: 'exhigh', lossless: 'lossless' })[q] || 'standard')
    // 网易云的档位名：standard / higher / exhigh / lossless，按从高到低再加一次 higher 兜底
    .flatMap((level) => [level, level === 'standard' ? 'higher' : null])
    .filter(Boolean);
  for (const level of Array.from(new Set(chain))) {
    try {
      const u = pick(await request('GET', '/song/url/v1?' + qs({ id: rawId, level })));
      if (u) return { url: u, quality: level, headers: {} };
    } catch (e) { /* 换下一档 */ }
  }
  try {
    const u = pick(await request('GET', '/song/url?' + qs({ id: rawId, br: 128000 })));
    if (u) return { url: u, quality: 'standard', headers: {} };
  } catch (e) { /* 没有就没有 */ }
  return { url: '', quality: '', headers: {}, reason: '该歌曲暂时没有可用音源（可能需要 VIP 或已下架）' };
}

module.exports = {
  id: 'netease',
  name: '网易云音乐',
  short: '网易云',
  color: '#e4393c',
  letter: '云',
  note: '网易云 App 扫码，登录后可用完整音源',
  bind,
  search,
  detail,
  lyric,
  resolveUrl,
  // 登录沿用原来的 /api 反代：前端直接打 /api/login/qr/*，这里只声明登录形态
  login: null,
};
