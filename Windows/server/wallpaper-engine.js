'use strict';

/*
 * MJMJ · Wallpaper Engine（小红车）本地壁纸库
 *
 * 只读扫描 Steam 的 Wallpaper Engine：
 *   - 创意工坊：<Steam库>/steamapps/workshop/content/431960/<项目>/project.json
 *   - 本地项目：<Wallpaper Engine>/projects/myprojects/<项目>/project.json
 *
 * 视频 / 图片类壁纸可以直接作为 MJMJ 背景播放（由 renderer 消费 /api/wallpaper-engine/media/:id）。
 * 场景 / 网页 / 应用类壁纸不会在 MJMJ 里执行第三方 HTML 或引擎场景，只提供小红车自带的动态预览图。
 * 所有文件访问都被限制在扫描到的项目目录内，接口不会把本机绝对路径暴露给渲染层。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const WALLPAPER_ENGINE_APP_ID = '431960';
const SCAN_CACHE_MS = 15000;
const MAX_PROJECT_JSON_BYTES = 16 * 1024 * 1024;
const MAX_SCAN_DIRS = 4000;
const MAX_SCAN_DEPTH = 4;

const DIRECT_VIDEO_MIME = new Map([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.m4v', 'video/mp4'],
  ['.ogv', 'video/ogg'],
]);

const DIRECT_IMAGE_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
]);

const PREVIEW_MIME = new Map([
  ...DIRECT_IMAGE_MIME,
  ['.apng', 'image/apng'],
]);

function statSafe(file) {
  try { return fs.statSync(file); } catch (e) { return null; }
}

function isFile(file) {
  const st = statSafe(file);
  return !!(st && st.isFile());
}

function isDirectory(file) {
  const st = statSafe(file);
  return !!(st && st.isDirectory());
}

function readUtf8Limited(file, maxBytes) {
  const st = statSafe(file);
  if (!st || !st.isFile()) return '';
  if (st.size > maxBytes) throw new Error('文件超过大小限制');
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

function cleanTitle(value, fallback) {
  const text = String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const source = text || String(fallback || '未命名壁纸');
  return source.length > 240 ? source.slice(0, 239) + '…' : source;
}

function unescapeVdfString(value) {
  return String(value || '').replace(/\\\\/g, '\\').replace(/\\"/g, '"');
}

function normalizeSteamPath(value) {
  let text = String(value == null ? '' : value).trim();
  if (!text) return '';
  text = text.replace(/^"+|"+$/g, '').replace(/\//g, '\\');
  if (!path.isAbsolute(text)) return '';
  let resolved = path.resolve(text);
  try { resolved = fs.realpathSync.native(resolved); } catch (e) { /* 保留原路径，稍后存在性检查会过滤 */ }
  return resolved;
}

function readRegistryString(key, valueName) {
  if (process.platform !== 'win32') return '';
  try {
    const output = execFileSync('reg.exe', ['query', key, '/v', valueName], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = String(output || '').split(/\r?\n/);
    const prefix = valueName.toLowerCase();
    for (const line of lines) {
      if (!line.trim().toLowerCase().startsWith(prefix)) continue;
      const m = line.match(new RegExp(valueName + '\\s+REG_\\w+\\s+(.+)$', 'i'));
      if (m) return m[1].trim();
    }
  } catch (e) { /* 未安装 Steam 或注册表项不存在 */ }
  return '';
}

/** 从注册表、环境变量与常见安装位置收集 Steam 根目录。 */
function readSteamRoots(overrides) {
  const roots = [];
  const seen = new Set();
  const add = (candidate) => {
    const normalized = normalizeSteamPath(candidate);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    if (!isDirectory(path.join(normalized, 'steamapps')) && !isFile(path.join(normalized, 'steam.exe'))) return;
    seen.add(key);
    roots.push(normalized);
  };

  if (Array.isArray(overrides) && overrides.length) {
    overrides.forEach(add);
    return roots;
  }

  if (process.platform === 'win32') {
    add(readRegistryString('HKCU\\Software\\Valve\\Steam', 'SteamPath'));
    add(readRegistryString('HKCU\\Software\\Valve\\Steam', 'SteamExe'));
    add(readRegistryString('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'));
    add(readRegistryString('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'));
  }

  add(process.env.STEAM_PATH || process.env.STEAM_PATH_OVERRIDE || '');
  add(process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Steam') : '');
  add(process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Steam') : '');
  for (const drive of ['C', 'D', 'E', 'F']) {
    add(drive + ':\\Steam');
    add(drive + ':\\SteamLibrary');
  }
  return roots;
}

/** 解析 libraryfolders.vdf 里的库路径；兼容新版 "path" 与旧版数字键。 */
function readLibraryFolders(steamRoot) {
  const paths = [];
  const seen = new Set();
  const add = (value) => {
    const normalized = normalizeSteamPath(unescapeVdfString(value));
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    paths.push(normalized);
  };
  const files = [
    path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
    path.join(steamRoot, 'config', 'libraryfolders.vdf'),
  ];
  for (const file of files) {
    let text = '';
    try { text = readUtf8Limited(file, 2 * 1024 * 1024); } catch (e) { continue; }
    if (!text) continue;
    for (const line of text.split(/\r?\n/)) {
      const modern = line.match(/"path"\s+"((?:[^"\\]|\\.)*)"/i);
      if (modern) { add(modern[1]); continue; }
      const legacy = line.match(/^\s*"\d+"\s+"((?:[^"\\]|\\.)*)"\s*$/);
      if (legacy && /[\\/]/.test(legacy[1])) add(legacy[1]);
    }
  }
  return paths;
}

function discoverLibraries(steamRoots) {
  const libraries = [];
  const seen = new Set();
  const add = (candidate) => {
    const normalized = normalizeSteamPath(candidate);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    const steamapps = path.join(normalized, 'steamapps');
    if (!isDirectory(steamapps)) return;
    seen.add(key);
    libraries.push({ path: normalized, steamapps });
  };
  for (const root of steamRoots) {
    add(root);
    for (const libraryPath of readLibraryFolders(root)) add(libraryPath);
  }
  return libraries;
}

/** 找到 Wallpaper Engine 本体（只用于确认已安装、读取版本与小 red 车路径，不执行它）。 */
function discoverEngine(libraries) {
  for (const library of libraries) {
    let installDir = 'wallpaper_engine';
    const manifest = path.join(library.steamapps, 'appmanifest_' + WALLPAPER_ENGINE_APP_ID + '.acf');
    try {
      const acf = readUtf8Limited(manifest, 1024 * 1024);
      const m = acf.match(/"installdir"\s+"([^"]+)"/i);
      if (m && m[1]) installDir = m[1];
    } catch (e) { /* 没有 appmanifest 时按默认目录探测 */ }
    const enginePath = path.join(library.steamapps, 'common', installDir);
    if (!isDirectory(enginePath)) continue;
    const executable = ['wallpaper64.exe', 'wallpaper32.exe'].map((name) => path.join(enginePath, name)).find(isFile) || '';
    if (!executable && !isFile(manifest)) continue;
    let version = '';
    try {
      const parsed = JSON.parse(readUtf8Limited(path.join(enginePath, 'version.json'), 64 * 1024));
      version = String(parsed.version || parsed.Version || '').trim();
    } catch (e) { /* 版本号只用于展示，读不到不影响扫描 */ }
    return { installed: true, path: enginePath, executable, version, manifest: isFile(manifest) ? manifest : '' };
  }
  return { installed: false, path: '', executable: '', version: '', manifest: '' };
}

function resolveInside(root, relative) {
  if (typeof relative !== 'string') return '';
  const cleaned = relative.trim();
  if (!cleaned) return '';
  const unified = cleaned.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) return '';
  if (unified.split('/').includes('..')) return '';
  const full = path.resolve(root, ...unified.split('/'));
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return isFile(full) ? full : '';
}

function firstExisting(root, candidates) {
  for (const candidate of candidates) {
    const hit = resolveInside(root, candidate);
    if (hit) return hit;
  }
  return '';
}

function collectProjectDirs(container, warnings, label) {
  const roots = [];
  if (!isDirectory(container)) return roots;
  if (isFile(path.join(container, 'project.json'))) { roots.push(container); return roots; }

  const queue = [{ dir: container, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < MAX_SCAN_DIRS) {
    const current = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch (e) {
      warnings.push(label + '：有目录无法读取');
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (visited >= MAX_SCAN_DIRS) break;
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      visited++;
      const child = path.join(current.dir, entry.name);
      if (isFile(path.join(child, 'project.json'))) {
        roots.push(child);
        continue;
      }
      if (current.depth + 1 < MAX_SCAN_DEPTH) queue.push({ dir: child, depth: current.depth + 1 });
    }
  }
  return roots;
}

function indexProject(projectRoot, source, warnings) {
  let raw = '';
  try {
    raw = readUtf8Limited(path.join(projectRoot, 'project.json'), MAX_PROJECT_JSON_BYTES);
  } catch (e) {
    warnings.push((source.label || '项目') + '/' + path.basename(projectRoot) + '：project.json 无法读取');
    return null;
  }
  let project = null;
  try { project = JSON.parse(raw); } catch (e) {
    warnings.push((source.label || '项目') + '/' + path.basename(projectRoot) + '：project.json 不是有效 JSON');
    return null;
  }
  if (!project || typeof project !== 'object') return null;

  const declaredType = String(project.type || '').trim().toLowerCase();
  const title = cleanTitle(project.title, path.basename(projectRoot));
  const id = 'we-' + crypto.createHash('sha1').update(projectRoot.toLowerCase()).digest('hex').slice(0, 16);

  const previewFile = firstExisting(projectRoot, [
    project.preview,
    'preview.jpg', 'preview.jpeg', 'preview.png', 'preview.webp', 'preview.gif', 'preview.apng',
    'cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp', 'cover.gif',
  ]);
  const previewExt = previewFile ? path.extname(previewFile).toLowerCase() : '';
  const previewMime = PREVIEW_MIME.get(previewExt) || '';
  const usablePreview = previewFile && previewMime ? previewFile : '';

  let mediaFile = '';
  let mediaMime = '';
  let mediaKind = '';
  const declaredFile = resolveInside(projectRoot, project.file);
  if (declaredFile) {
    const ext = path.extname(declaredFile).toLowerCase();
    if (declaredType === 'video' && DIRECT_VIDEO_MIME.has(ext)) {
      mediaFile = declaredFile; mediaMime = DIRECT_VIDEO_MIME.get(ext); mediaKind = 'video';
    } else if ((declaredType === 'image' || declaredType === 'gif') && DIRECT_IMAGE_MIME.has(ext)) {
      mediaFile = declaredFile; mediaMime = DIRECT_IMAGE_MIME.get(ext); mediaKind = 'image';
    } else if (!declaredType && DIRECT_VIDEO_MIME.has(ext)) {
      mediaFile = declaredFile; mediaMime = DIRECT_VIDEO_MIME.get(ext); mediaKind = 'video';
    } else if (!declaredType && DIRECT_IMAGE_MIME.has(ext)) {
      mediaFile = declaredFile; mediaMime = DIRECT_IMAGE_MIME.get(ext); mediaKind = 'image';
    }
  }

  const knownKinds = new Set(['video', 'image', 'gif', 'scene', 'web', 'application']);
  const kind = declaredType === 'gif'
    ? 'image'
    : (knownKinds.has(declaredType) ? declaredType : (mediaKind || 'unknown'));

  let workshopId = '';
  if (source.kind === 'workshop' && /^\d{5,32}$/.test(path.basename(projectRoot))) workshopId = path.basename(projectRoot);
  if (!workshopId && (project.workshopid || project.workshopId)) workshopId = String(project.workshopid || project.workshopId).trim();

  const item = {
    id,
    title,
    kind,
    declaredType: declaredType || 'unknown',
    source: source.kind,
    sourceLabel: source.kind === 'workshop' ? '创意工坊' : '本地项目',
    workshopId,
    playable: !!mediaFile,
    renderKind: mediaKind || (usablePreview ? 'preview' : 'none'),
    hasPreview: !!usablePreview,
    previewAnimated: usablePreview ? (previewExt === '.gif' || previewExt === '.apng') : false,
    previewUrl: usablePreview ? '/api/wallpaper-engine/thumb/' + encodeURIComponent(id) : '',
    mediaUrl: mediaFile ? '/api/wallpaper-engine/media/' + encodeURIComponent(id) : '',
  };

  return {
    item,
    files: {
      preview: usablePreview ? { file: usablePreview, mime: previewMime } : null,
      media: mediaFile ? { file: mediaFile, mime: mediaMime } : null,
    },
  };
}

class WallpaperEngineLibrary {
  constructor(options) {
    this.options = options || {};
    this._cache = null;
    this._cacheAt = 0;
    this._scanning = null;
    this._files = new Map();
  }

  async scan(force) {
    const now = Date.now();
    if (!force && this._cache && now - this._cacheAt < SCAN_CACHE_MS) return this._cache;
    if (this._scanning) return this._scanning;
    this._scanning = Promise.resolve().then(() => this._scanNow()).finally(() => { this._scanning = null; });
    return this._scanning;
  }

  _scanNow() {
    const started = Date.now();
    const warnings = [];
    const steamRoots = readSteamRoots(this.options.steamRoots);
    const libraries = discoverLibraries(steamRoots);
    const engine = discoverEngine(libraries);

    const containers = [];
    const seenContainers = new Set();
    const addContainer = (dir, kind, label) => {
      if (!isDirectory(dir)) return;
      const key = path.resolve(dir).toLowerCase();
      if (seenContainers.has(key)) return;
      seenContainers.add(key);
      containers.push({ dir, kind, label });
    };
    for (const library of libraries) {
      addContainer(path.join(library.steamapps, 'workshop', 'content', WALLPAPER_ENGINE_APP_ID), 'workshop', '创意工坊');
    }
    if (engine.path) addContainer(path.join(engine.path, 'projects', 'myprojects'), 'local', '本地项目');

    const items = [];
    const files = new Map();
    const seenProjects = new Set();
    let workshopProjects = 0;
    let localProjects = 0;
    for (const container of containers) {
      const projectDirs = collectProjectDirs(container.dir, warnings, container.label);
      for (const projectRoot of projectDirs) {
        const key = path.resolve(projectRoot).toLowerCase();
        if (seenProjects.has(key)) continue;
        seenProjects.add(key);
        const indexed = indexProject(projectRoot, { kind: container.kind, label: container.label }, warnings);
        if (!indexed) continue;
        if (container.kind === 'workshop') workshopProjects++; else localProjects++;
        items.push(indexed.item);
        files.set(indexed.item.id, indexed.files);
      }
    }

    const order = { video: 0, image: 1, scene: 2, web: 3, application: 4, unknown: 5 };
    items.sort((a, b) => {
      if (a.playable !== b.playable) return a.playable ? -1 : 1;
      const ao = order[a.kind] == null ? 9 : order[a.kind];
      const bo = order[b.kind] == null ? 9 : order[b.kind];
      if (ao !== bo) return ao - bo;
      return a.title.localeCompare(b.title, 'zh-Hans-CN');
    });

    const stats = { total: items.length, video: 0, image: 0, scene: 0, web: 0, application: 0, unknown: 0, playable: 0, previewOnly: 0 };
    for (const item of items) {
      stats[item.kind] = (stats[item.kind] || 0) + 1;
      if (item.playable) stats.playable++; else stats.previewOnly++;
    }

    this._files = files;
    this._cacheAt = Date.now();
    this._cache = {
      ok: true,
      platform: process.platform,
      steamFound: steamRoots.length > 0,
      libraryCount: libraries.length,
      installed: !!engine.installed,
      engineVersion: engine.version || '',
      sources: {
        workshop: containers.some((c) => c.kind === 'workshop'),
        local: containers.some((c) => c.kind === 'local'),
      },
      workshopProjects,
      localProjects,
      items,
      stats,
      warnings: warnings.slice(0, 12),
      scannedAt: this._cacheAt,
      durationMs: Date.now() - started,
    };
    return this._cache;
  }

  getFile(id, which) {
    const entry = this._files.get(String(id || ''));
    if (!entry) return null;
    return which === 'preview' ? entry.preview : (which === 'media' ? entry.media : null);
  }
}

function createLibrary(options) {
  return new WallpaperEngineLibrary(options);
}

function contentTypeFor(file, fallback) {
  const ext = path.extname(file).toLowerCase();
  return DIRECT_VIDEO_MIME.get(ext) || DIRECT_IMAGE_MIME.get(ext) || PREVIEW_MIME.get(ext) || fallback || 'application/octet-stream';
}

function sendLocalFile(req, res, file, mime, cacheControl) {
  const st = statSafe(file);
  if (!st || !st.isFile()) return res.status(404).end('not found');
  const headers = {
    'Content-Type': contentTypeFor(file, mime),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl || 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  };
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, Object.assign({}, headers, { 'Content-Length': st.size }));
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => { try { res.destroy(); } catch (e) {} });
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!m || (m[1] === '' && m[2] === '')) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
    return res.end();
  }
  let start;
  let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
      return res.end();
    }
    start = Math.max(0, st.size - suffix);
    end = st.size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= st.size) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
    return res.end();
  }
  res.writeHead(206, Object.assign({}, headers, {
    'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size,
    'Content-Length': end - start + 1,
  }));
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch (e) {} });
  res.on('close', () => stream.destroy());
  return stream.pipe(res);
}

function registerRoutes(app, library) {
  const service = library || createLibrary();

  app.get('/api/wallpaper-engine/library', async (req, res) => {
    try {
      const force = req.query.refresh === '1' || req.query.refresh === 'true';
      const result = await service.scan(force);
      res.set('Cache-Control', 'no-store');
      res.json(result);
    } catch (e) {
      res.status(500).json({ ok: false, error: String((e && e.message) || e) });
    }
  });

  app.get('/api/wallpaper-engine/thumb/:id', (req, res) => {
    const entry = service.getFile(req.params.id, 'preview');
    if (!entry) return res.status(404).json({ ok: false, error: '预览图不存在' });
    return sendLocalFile(req, res, entry.file, entry.mime, 'private, max-age=300');
  });

  app.get('/api/wallpaper-engine/media/:id', (req, res) => {
    const entry = service.getFile(req.params.id, 'media');
    if (!entry) return res.status(404).json({ ok: false, error: '这个壁纸没有可直接播放的媒体文件' });
    return sendLocalFile(req, res, entry.file, entry.mime, 'private, max-age=600');
  });

  return service;
}

module.exports = {
  WALLPAPER_ENGINE_APP_ID,
  WallpaperEngineLibrary,
  createLibrary,
  registerRoutes,
  readSteamRoots,
  readLibraryFolders,
  discoverLibraries,
  discoverEngine,
};
