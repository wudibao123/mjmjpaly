// MJMJ · 多平台音源注册表
// 每个平台一个适配器，对外暴露统一的三个动作：search / resolveUrl / lyric / detail / 登录（可选）。
// 前端的「当前平台」由服务端记住，搜索和播放都按它路由，保证「登录哪个平台就用哪个平台的接口」。
const netease = require('./netease');
const kugou = require('./kugou');
const qishui = require('./qishui');
const bodian = require('./bodian');
const ytmusic = require('./ytmusic');
const spotify = require('./spotify');

const ALL = [netease, kugou, qishui, bodian, ytmusic, spotify];

const byId = new Map(ALL.map((p) => [p.id, p]));
const DEFAULT_ID = 'netease';

function get(id) {
  return byId.get(String(id || '')) || byId.get(DEFAULT_ID);
}

/** 给前端看的平台清单（不含任何凭据） */
function list() {
  return ALL.map((p) => ({
    id: p.id,
    name: p.name,
    short: p.short,
    color: p.color,
    letter: p.letter,
    login: p.login || null,
    note: p.note || '',
    available: !p.isAvailable || p.isAvailable(),
  }));
}

module.exports = { get, list, DEFAULT_ID, ALL };
