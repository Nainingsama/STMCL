'use strict';
/**
 * 壁纸。
 *
 * 用户导入的图片一律复制到 userData/wallpapers/，渲染层通过自定义协议
 * smcl-wall://local/<文件名> 读取。不直接放 file: URL 的原因：
 *   - img-src 放开 file: 等于允许渲染层探测磁盘任意图片；
 *   - 自定义协议只认「本目录 + 本模块生成的文件名」，穿越在校验阶段即被挡掉。
 * 还包含主题取色：前景优先提取主体色生成整套配色；无主体时用整图主色，纯灰图回落校徽蓝。
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { app, dialog, protocol, nativeImage } = require('electron');
const palette = require('./palette');

const SCHEME = 'smcl-wall';
const HOST = 'local';
const MAX_BYTES = 512 * 1024 * 1024;
const NAME_RE = /^wall-[0-9]{10,16}\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|ogv)$/;
const VIDEO_RE = /\.(mp4|webm|mov|m4v|ogv)$/i;
const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
};
// 内置预设壁纸：渲染层用 assets/... 路径引用，主进程只认这几个文件名
const PRESET_RE = /^assets\/(default-wallpaper(?:-day|-light)?\.png)$/;

function isVideoName(name) {
  return typeof name === 'string' && VIDEO_RE.test(name);
}

function root() {
  return path.join(app.getPath('userData'), 'wallpapers');
}

function ensureDir() {
  const dir = root();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 只接受本模块自己生成的文件名，天然挡掉 .. 与路径分隔符 */
function isManaged(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

function exists(name) {
  if (!isManaged(name)) return false;
  try {
    return fs.statSync(path.join(root(), name)).isFile();
  } catch {
    return false;
  }
}

function urlFor(name) {
  return isManaged(name) ? `${SCHEME}://${HOST}/${name}` : '';
}

/** 读前 16 字节判真实类型，防止改扩展名的非图片/视频文件混入 */
function sniff(file, extHint = '') {
  let head;
  try {
    const fd = fs.openSync(file, 'r');
    head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
  } catch {
    return '';
  }
  const ext = String(extHint || path.extname(file) || '').toLowerCase().replace(/^\./, '');
  const ascii = head.toString('ascii', 0, 16);
  if (ext === 'webm') {
    return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3 ? 'webm' : '';
  }
  if (ext === 'ogv') return ascii.slice(0, 4) === 'OggS' ? 'ogv' : '';
  if (ext === 'mp4' || ext === 'mov' || ext === 'm4v') {
    return ascii.slice(4, 8) === 'ftyp' ? 'mp4' : '';
  }
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (ascii.slice(0, 4) === 'RIFF' && ascii.slice(8, 12) === 'WEBP') return 'webp';
  if (ascii.slice(0, 3) === 'GIF') return 'gif';
  if (head[0] === 0x42 && head[1] === 0x4d) return 'bmp';
  if (ascii.slice(4, 8) === 'ftyp') return 'avif';
  return '';
}

/** 删掉除 keep（字符串或数组）之外的历史壁纸，避免 userData 越堆越大 */
function prune(keep) {
  const keepArr = [].concat(keep || []).filter(Boolean);
  let removed = 0;
  let names = [];
  try {
    names = fs.readdirSync(root());
  } catch {
    return 0;
  }
  for (const name of names) {
    if (keepArr.includes(name)) continue;
    if (!/^wall-[0-9]{10,16}\.[a-z]+$/.test(name)) continue;
    try {
      fs.unlinkSync(path.join(root(), name));
      removed += 1;
    } catch {}
  }
  return removed;
}

function importFile(src, keepList) {
  const file = path.resolve(String(src || ''));
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error('文件不存在或无法读取');
  }
  if (!stat.isFile()) throw new Error('请选择图片或视频文件');
  if (stat.size > MAX_BYTES) throw new Error(`文件过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），上限 512 MB`);
  if (stat.size < 128) throw new Error('文件内容异常，可能不是有效的图片或视频');

  const ext = path.extname(file);
  const kind = sniff(file, ext);
  if (!kind) throw new Error('无法识别的文件格式，请使用 PNG / JPG / WebP / GIF / BMP / MP4 / WebM / MOV');

  const dir = ensureDir();
  const name = `wall-${Date.now()}.${kind}`;
  const dest = path.join(dir, name);
  const tmp = `${dest}.part`;
  try {
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw new Error(`复制壁纸失败：${e.message}`);
  }
  const removed = prune([name].concat(keepList || []));
  return { name, url: urlFor(name), size: stat.size, removed, isVideo: isVideoName(name) };
}

async function pick(parent, keepList) {
  const r = await dialog.showOpenDialog(parent, {
    title: '选择背景图片或视频',
    properties: ['openFile'],
    filters: [{ name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'webm', 'mov', 'm4v', 'ogv'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return importFile(r.filePaths[0], keepList);
}

function clearAll() {
  return prune('');
}

// ------------------------------------------------------------------ 取色
/** HSL → HEX，用于生成深/浅两套主题色。 */
function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(hue / 60) % 6;
  const rgb = [
    [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
  ][seg];
  return `#${rgb.map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

function rgbaOf(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function resolveFile(source) {
  const value = String(source || '');
  if (isManaged(value)) return path.join(root(), value);
  const preset = PRESET_RE.exec(value);
  if (!preset) return '';
  // 预设图在 renderer/assets；打包后位于 app.asar 内，fs 可直接读
  return path.join(app.getAppPath(), 'renderer', 'assets', preset[1]);
}

function sample(name) {
  if (isVideoName(name)) return null;
  const file = resolveFile(name);
  if (!file) return null;
  let img;
  try {
    // 导入图保留 createFromPath（对 webp/gif/avif 支持更完整）；
    // 预设图可能位于 app.asar 内，用 buffer 读取更稳。
    img = isManaged(name)
      ? nativeImage.createFromPath(file)
      : nativeImage.createFromBuffer(fs.readFileSync(file));
  } catch {
    return null;
  }
  if (!img || img.isEmpty()) return null;
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  // 96×96 足够做颜色统计；比 48×48 更能保住小主体/边缘。
  const small = img.resize({ width: 96, height: 96, quality: 'good' });
  const dimensions = small.getSize();
  const bmp = small.getBitmap(); // BGRA
  if (!bmp || bmp.length < 4) return null;
  try {
    return palette.analyzeBGRA(bmp, dimensions.width, dimensions.height, {
      seed: 20240601,
    });
  } catch {
    return null;
  }
}

// 主题取色磁盘缓存：启动时直接读结果，避免每次解码壁纸并重跑聚类。
const THEME_CACHE_VERSION = 3;
let themeDiskCache = null;
let themeWriteTimer = null;

function themeCacheFile() {
  return path.join(app.getPath('userData'), 'wallpaper-theme-cache.json');
}

function loadThemeDiskCache() {
  if (themeDiskCache) return themeDiskCache;
  try {
    const data = JSON.parse(fs.readFileSync(themeCacheFile(), 'utf8'));
    themeDiskCache = data && data.v === THEME_CACHE_VERSION && data.items && typeof data.items === 'object'
      ? data
      : { v: THEME_CACHE_VERSION, items: {} };
  } catch {
    themeDiskCache = { v: THEME_CACHE_VERSION, items: {} };
  }
  return themeDiskCache;
}

function fileStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return '';
  }
}

function scheduleThemeCacheWrite() {
  if (themeWriteTimer) clearTimeout(themeWriteTimer);
  themeWriteTimer = setTimeout(() => {
    themeWriteTimer = null;
    try {
      const cache = loadThemeDiskCache();
      const keys = Object.keys(cache.items);
      if (keys.length > 80) {
        for (const key of keys.slice(0, keys.length - 80)) delete cache.items[key];
      }
      fs.promises.mkdir(path.dirname(themeCacheFile()), { recursive: true })
        .then(() => fs.promises.writeFile(themeCacheFile(), JSON.stringify(cache), 'utf8'))
        .catch(() => {});
    } catch {}
  }, 200);
}

/**
 * 把 palette.analyzeBGRA 的结果整理成整套主题：
 * - 用整图多色相色板的主色决定强调色色相，避免前景分析只得到一块暗色；
 * - 自动调节饱和度与明度，浅色主题保证与白底对比，深色主题保持通透；
 * - 返回 palette 供设置页展示壁纸配色。
 */
function buildTheme(analysis, name, extra = {}) {
  const sampled = Boolean(analysis && analysis.sampled && analysis.hue != null);
  const swatches = analysis && Array.isArray(analysis.palette) ? analysis.palette : [];
  const sw = swatches.length ? swatches[0] : null;
  const base = sw || (sampled ? { hsv: [analysis.hue, analysis.sat || 0.5, 0.7] } : null);
  const h = base && Number.isFinite(Number(base.hsv[0])) ? Number(base.hsv[0]) : 214;
  const rawSat = base && Number.isFinite(Number(base.hsv[1])) ? Number(base.hsv[1]) : 0;
  // 柔和壁纸（低饱和）适当提纯，但不过度艳丽；高饱和壁纸收敛到耐看范围。
  const s = base ? Math.min(0.7, Math.max(0.44, 0.34 + rawSat * 0.95)) : 0.68;
  const darkBase = hslToHex(h, s, 0.54);
  const darkBase2 = hslToHex((h + 12) % 360, s, 0.66);
  const lightBase = hslToHex(h, s * 0.94, 0.43);
  const lightBase2 = hslToHex((h + 12) % 360, s * 0.94, 0.54);
  const darkText = base ? hslToHex(h, Math.min(0.55, s), 0.84) : '#dbe8ff';
  const lightText = base ? lightBase : '#0f56bb';
  const lum = analysis && analysis.lum != null ? Math.round(analysis.lum * 100) / 100 : null;
  return {
    sampled: Boolean(base || swatches.length),
    lum,
    hue: Math.round(h * 10) / 10,
    sat: Math.round(s * 100) / 100,
    scene: analysis ? analysis.scene : null,
    confidence: analysis ? analysis.confidence : 0,
    primary: analysis ? analysis.primary : null,
    main_tone: analysis ? analysis.main_tone : null,
    palette: swatches.map((item) => item.hex),
    palette_swatches: swatches,
    theme_source: swatches.length ? 'palette' : (analysis ? analysis.theme_source : null),
    fallback_used: Boolean(analysis && analysis.fallback_used),
    text: { dark: darkText, light: lightText },
    source: String(name || ''),
    dark: { base: darkBase, base2: darkBase2, soft: rgbaOf(darkBase, 0.18) },
    light: { base: lightBase, base2: lightBase2, soft: rgbaOf(lightBase, 0.13) },
    ...extra,
  };
}

/**
 * 生成整套主题色。
 * sampled=false 表示取色失败（含纯灰图），h/s 用校徽蓝的色相。
 */
function theme(name) {
  if (isVideoName(name)) return null;
  const file = resolveFile(name);
  const cacheKey = file ? `${String(name || '')}|${fileStamp(file)}` : '';
  if (cacheKey) {
    const cached = loadThemeDiskCache().items[cacheKey];
    if (cached) return { ...cached, cached: true };
  }
  const analysis = sample(name);
  const result = buildTheme(analysis, name);
  if (cacheKey) {
    loadThemeDiskCache().items[cacheKey] = { ...result, cached: false };
    scheduleThemeCacheWrite();
  }
  return result;
}

/** 从渲染层抽取的视频帧（BGRA）生成主题，供动态壁纸实时跟随取色。 */
function themeForFrame(payload = {}) {
  const width = Math.max(1, Math.min(128, Math.round(Number(payload.width) || 0)));
  const height = Math.max(1, Math.min(128, Math.round(Number(payload.height) || 0)));
  if (!width || !height) return null;
  const raw = payload.data;
  let buf = null;
  try {
    if (Buffer.isBuffer(raw)) buf = raw;
    else if (raw instanceof Uint8Array) buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    else if (raw && raw.type === 'Buffer' && Array.isArray(raw.data)) buf = Buffer.from(raw.data);
    else if (Array.isArray(raw)) buf = Buffer.from(raw);
  } catch {
    return null;
  }
  if (!buf || buf.length < width * height * 4) return null;
  const analysis = palette.analyzeBGRA(buf, width, height, { seed: 20240601 });
  if (!analysis) return null;
  return buildTheme(analysis, String(payload.source || ''), { video: true });
}

// ------------------------------------------------------------------ 协议
function registerScheme() {
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') return;
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: false } },
  ]);
}

function registerHandler() {
  if (!protocol || typeof protocol.handle !== 'function') return;
  protocol.handle(SCHEME, async (req) => {
    try {
      const u = new URL(req.url);
      const name = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      // 白名单：host 必须是 local，文件名必须命中本模块的命名规则
      if (u.host !== HOST || !isManaged(name)) {
        return new Response('forbidden', { status: 403 });
      }
      const file = path.join(root(), name);
      let stat;
      try { stat = fs.statSync(file); } catch { return new Response('not found', { status: 404 }); }
      if (!stat.isFile()) return new Response('not found', { status: 404 });
      const size = stat.size;
      const ext = path.extname(name).slice(1).toLowerCase();
      const headers = {
        'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      };
      const rangeHeader = req.headers && typeof req.headers.get === 'function'
        ? req.headers.get('range')
        : (req.headers && req.headers.range) || '';
      let start = 0;
      let end = size - 1;
      let status = 200;
      if (rangeHeader) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
        if (m) {
          if (m[1] === '' && m[2] !== '') {
            const suffix = Number(m[2]);
            start = Math.max(0, size - suffix);
            end = size - 1;
          } else {
            start = Number(m[1]);
            end = m[2] ? Number(m[2]) : size - 1;
          }
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || end >= size) {
            return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
          }
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
      }
      headers['Content-Length'] = String(Math.max(0, end - start + 1));
      if (req.method === 'HEAD' || size === 0) return new Response(null, { status, headers });
      if (typeof Readable.toWeb === 'function') {
        return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
      }
      const buf = fs.readFileSync(file).subarray(start, end + 1);
      return new Response(buf, { status, headers });
    } catch (e) {
      return new Response(`error: ${e.message}`, { status: 400 });
    }
  });
}

module.exports = { SCHEME, MAX_BYTES, root, ensureDir, isManaged, exists, urlFor, importFile, pick, clearAll, prune, theme, themeForFrame, isVideoName, registerScheme, registerHandler };
