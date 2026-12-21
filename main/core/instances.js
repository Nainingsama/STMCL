'use strict';
/**
 * 实例级管理：独立设置（Java/内存/JVM/显示名）、改名、Mod 管理。
 *
 * - 实例设置存 <实例目录>/swustmcl-instance.json（随实例走，拷目录即带设置）；
 * - 启动时在 launch.build 里合并：实例覆盖 > 全局；
 * - Mod 更新走 Modrinth「按文件 sha1 反查」接口，无需 project id。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');

const safe = require('./safe');
const net = require('./net');
const log = require('./log');
const { sha1FileSync } = require('./fsutil');

const MODRINTH = 'https://api.modrinth.com/v2';
const SETTINGS_FILE = 'swustmcl-instance.json';

// ------------------------------------------------------------ 实例设置
function settingsFile(instanceDir) {
  return path.join(instanceDir, SETTINGS_FILE);
}

function getSettings(instanceDir) {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(instanceDir), 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveSettings(instanceDir, patch = {}) {
  const out = { ...getSettings(instanceDir) };
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case 'displayName': {
        const s = String(v || '').trim();
        if (s.length > 48) throw new Error('显示名过长（≤48 字符）');
        out.displayName = s || '';
        break;
      }
      case 'javaPath': {
        const p = String(v || '').trim();
        if (p && !/javaw?(\.exe)?$/i.test(path.basename(p))) throw new Error('Java 路径必须是 java.exe / javaw.exe');
        if (p && !fs.existsSync(p)) throw new Error('Java 路径不存在');
        out.javaPath = p;
        break;
      }
      case 'memoryMode': {
        out.memoryMode = ['global', 'auto', 'custom'].includes(v) ? v : 'global';
        break;
      }
      case 'memoryOptimize': {
        out.memoryOptimize = ['global', 'on', 'off'].includes(v) ? v : 'global';
        break;
      }
      case 'memory': {
        // 自定义内存值（MB）；0 表示未设置，由启动时的内存模式决定是否使用
        if (v === null || v === '' || v === undefined) { out.memory = 0; break; }
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new Error('内存无效：留空跟随全局，或填 256 以上');
        if (n === 0) { out.memory = 0; break; }
        const totalMB = Math.floor(require('os').totalmem() / 1048576);
        const cap = Math.max(2048, Math.min(65536, Math.floor((totalMB * 0.9) / 512) * 512));
        if (n < 256 || n > cap) {
          throw new Error('内存无效：请填 256~' + cap + ' MB（本机物理内存约 ' + Math.round(totalMB / 1024) + ' GB），留空跟随全局');
        }
        out.memory = Math.round(n);
        break;
      }
      case 'isolate': {
        // true=隔离 / false=共享 / 'auto'=跟随全局
        out.isolate = v === 'auto' ? 'auto' : Boolean(v);
        break;
      }
      case 'category': {
        const allowed = new Set(['auto', 'normal', 'modded', 'rare', 'fool']);
        const c = String(v || 'auto');
        if (!allowed.has(c)) throw new Error('不支持的版本分类');
        out.category = c;
        break;
      }
      case 'jvmArgs': {
        const s = String(v || '');
        if (s.length > 2000) throw new Error('JVM 参数过长');
        if (/-javaagent:|-agentlib:/i.test(s)) throw new Error('JVM 参数包含不允许的代理注入');
        out.jvmArgs = s;
        break;
      }
      default:
        throw new Error(`不支持的实例设置项: ${k}`);
    }
  }
  fs.writeFileSync(settingsFile(instanceDir), JSON.stringify(out, null, 2), 'utf8');
  return out;
}

/** 启动合并：实例设置覆盖全局 */
function mergedLaunchOptions(instanceDir, globalOpts) {
  const s = getSettings(instanceDir);
  const merged = { ...globalOpts };
  if (s.javaPath) merged.javaPath = s.javaPath;
  const memoryMode = ['global', 'auto', 'custom'].includes(s.memoryMode)
    ? s.memoryMode
    : (Number(s.memory) > 0 ? 'custom' : 'global');
  if (memoryMode === 'custom' && Number(s.memory) > 0) merged.memory = Number(s.memory);
  if (s.jvmArgs) merged.jvmArgs = s.jvmArgs;
  merged.displayName = s.displayName || '';
  merged.isolate = s.isolate === undefined ? 'auto' : s.isolate;
  merged.memoryMode = memoryMode;
  merged.memoryOptimize = ['on', 'off'].includes(s.memoryOptimize) ? s.memoryOptimize : 'global';
  return merged;
}

/** 改实例名：目录整体移动 + json/jar 同步改名 + json.id 更新 */
async function renameInstance(mcDir, oldId, newId) {
  safe.assertVersionId(oldId, '原实例名');
  safe.assertVersionId(newId, '新实例名');
  if (oldId === newId) return { id: newId };
  if (require('./versions').ymclLayout(mcDir)) {
    throw new Error('美西螈实例请在美西螈启动器内改名');
  }
  const oldDir = safe.safeJoin(path.join(mcDir, 'versions'), oldId);
  const newDir = safe.safeJoin(path.join(mcDir, 'versions'), newId);
  if (!fs.existsSync(oldDir)) throw new Error('原实例不存在');
  if (fs.existsSync(newDir)) throw new Error('已存在同名实例');
  await fsp.rename(oldDir, newDir);
  // json / jar / natives 目录改名
  for (const ext of ['.json', '.jar']) {
    const from = path.join(newDir, oldId + ext);
    const to = path.join(newDir, newId + ext);
    if (fs.existsSync(from)) await fsp.rename(from, to).catch(() => {});
  }
  const nativesOld = path.join(newDir, 'natives');
  if (fs.existsSync(nativesOld)) { /* natives 是平铺目录，不需要改名 */ }
  // json 内容里的 id 字段
  const jsonPath = path.join(newDir, `${newId}.json`);
  try {
    const json = JSON.parse(await fsp.readFile(jsonPath, 'utf8'));
    json.id = newId;
    await fsp.writeFile(jsonPath, JSON.stringify(json, null, 2), 'utf8');
  } catch {}
  log.info(`实例已改名：${oldId} → ${newId}`);
  return { id: newId };
}

// ------------------------------------------------------------ Mod 管理
// 模组元数据缓存：按「规范化路径 + 体积 + 修改时间」命中；只有 jar 变化才重新解包读取，
// 并落盘到 userData，避免重启后再次扫描上百个 jar 卡住主进程。
const MOD_CACHE_VERSION = 1;
let modMetaCache = null; // Map<key, { t, meta }>
let modCacheLoaded = false;
let modCacheDirty = false;

function modCacheFile() {
  try {
    const { app } = require('electron');
    return path.join(app.getPath('userData'), 'mod-meta-cache.json');
  } catch {
    return '';
  }
}

function loadModMetaCache() {
  if (modCacheLoaded && modMetaCache) return modMetaCache;
  modCacheLoaded = true;
  modMetaCache = new Map();
  const file = modCacheFile();
  if (!file) return modMetaCache;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.version === MOD_CACHE_VERSION && j.entries && typeof j.entries === 'object') {
      const keys = Object.keys(j.entries);
      for (const k of keys.slice(-4000)) {
        const v = j.entries[k];
        if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'meta')) {
          modMetaCache.set(k, { t: Number(v.t) || 0, meta: v.meta && typeof v.meta === 'object' ? v.meta : null });
        }
      }
    }
  } catch {}
  return modMetaCache;
}

function saveModMetaCache() {
  if (!modCacheDirty) return;
  const cache = loadModMetaCache();
  const file = modCacheFile();
  if (!file) { modCacheDirty = false; return; }
  try {
    if (cache.size > 4000) {
      const sorted = [...cache.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
      for (const [k] of sorted.slice(0, sorted.length - 3000)) cache.delete(k);
    }
    const entries = {};
    for (const [k, v] of cache) entries[k] = v;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: MOD_CACHE_VERSION, entries }), 'utf8');
    modCacheDirty = false;
  } catch {}
}

function modCacheKey(file, size, mtime) {
  const norm = path.resolve(file).replace(/\.disabled$/i, '').toLowerCase();
  return `${norm}|${size}|${Math.round(mtime)}`;
}

/**
 * 列出 mods 目录，并从 jar 内读取 mod 元数据（fabric.mod.json / mods.toml）。
 * 元数据按文件 size+mtime 缓存；目录/文件未变时直接复用缓存，不重新解压。
 * @returns 数组：{file,name,fileName,enabled,size,mtime, modName, version, authors, icon(dataUrl|null), description}
 */
async function listMods(instanceDir, options = {}) {
  const force = Boolean(options && options.force);
  const modsDir = path.join(instanceDir, 'mods');
  const cache = loadModMetaCache();
  const out = [];
  let ents = [];
  try {
    ents = await fsp.readdir(modsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  const files = [];
  for (const e of ents) {
    if (!e.isFile()) continue;
    if (!/\.(jar|disabled)$/i.test(e.name)) continue;
    const full = path.join(modsDir, e.name);
    try {
      const st = await fsp.stat(full);
      const item = {
        file: full,
        name: e.name.replace(/\.disabled$/i, ''),
        fileName: e.name,
        enabled: !/\.disabled$/i.test(e.name),
        size: st.size,
        mtime: st.mtimeMs,
      };
      item.__key = modCacheKey(full, st.size, st.mtimeMs);
      files.push(item);
    } catch {}
  }

  const pending = [];
  for (const item of files) {
    const hit = !force ? cache.get(item.__key) : null;
    if (hit) {
      hit.t = Date.now();
      const meta = hit.meta || {};
      if (meta && typeof meta === 'object') Object.assign(item, meta);
      delete item.__key;
      out.push(item);
    } else {
      pending.push(item);
    }
  }

  if (pending.length) {
    let cursor = 0;
    const workers = new Array(Math.min(4, pending.length)).fill(0).map(async () => {
      for (;;) {
        const item = pending[cursor++];
        if (!item) return;
        const key = item.__key;
        // 每个 jar 解析前让出事件循环：首次扫描也保持界面/IPC 响应，不把主进程堵死
        await new Promise((r) => setImmediate(r));
        let meta = null;
        try { meta = await readJarMeta(item.file); } catch {}
        cache.set(key, { t: Date.now(), meta: meta || null });
        modCacheDirty = true;
        if (meta && typeof meta === 'object') Object.assign(item, meta);
        delete item.__key;
        out.push(item);
      }
    });
    await Promise.all(workers);
    saveModMetaCache();
  }

  out.sort((a, b) => (a.modName || a.name).localeCompare(b.modName || b.name));
  return out;
}

/** 从 jar 读 mod 元数据（fabric.mod.json 优先，其次 mods.toml / mcmod.info） */
async function readJarMeta(jarFile) {
  let zip;
  try {
    zip = new AdmZip(jarFile);
  } catch {
    return null;
  }
  const readEntry = (name) => {
    const e = zip.getEntry(name);
    return e ? zip.readAsText(e) : null;
  };

  // ---- fabric.mod.json ----
  const fabricRaw = readEntry('fabric.mod.json');
  if (fabricRaw) {
    try {
      const j = JSON.parse(fabricRaw);
      return {
        modName: j.name || '',
        version: j.version || '',
        authors: Array.isArray(j.authors) ? j.authors.map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(', ') : '',
        description: j.description || '',
        icon: await iconDataUrl(zip, j.icon),
      };
    } catch {}
  }

  // ---- mods.toml（Forge/NeoForge 1.13+）----
  const tomlRaw = readEntry('META-INF/mods.toml') || readEntry('META-INF/neoforge.mods.toml');
  if (tomlRaw) {
    const parsed = parseTomlMods(tomlRaw);
    if (parsed) return { ...parsed, icon: await iconDataUrl(zip, parsed.iconPath) };
  }

  // ---- mcmod.info（旧版 Forge）----
  const infoRaw = readEntry('mcmod.info');
  if (infoRaw) {
    try {
      const j = JSON.parse(infoRaw);
      const first = Array.isArray(j) ? j[0] : (j.modList || [])[0];
      if (first) {
        return {
          modName: first.name || '',
          version: first.version || '',
          authors: (first.authorList || []).join(', '),
          description: first.description || '',
          icon: null,
        };
      }
    } catch {}
  }
  return null;
}

/** 极简 TOML 提取：只要 [[mods]] 段的 modId/name/version/authors/icon/displayTest 附近字段 */
function parseTomlMods(raw) {
  try {
    // 取 [[mods]] 到下一个 [[ 段之间
    const m = raw.match(/\[\[mods\]\]([\s\S]*?)(\n\[\[|$)/i);
    if (!m) return null;
    const body = m[1];
    const pick = (key) => {
      const r = body.match(new RegExp(`^\\s*${key}\\s*=\\s*['"]([^'"]*)['"]`, 'm'));
      return r ? r[1] : '';
    };
    const authorsR = body.match(/^\s*authors\s*=\s*\[([^\]]*)\]/m);
    const authors = authorsR
      ? authorsR[1].split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean).join(', ')
      : pick('authors');
    return {
      modName: pick('displayName') || pick('modId'),
      version: pick('version') === '${file.jarVersion}' ? '' : pick('version'),
      authors,
      description: pick('description'),
      iconPath: pick('logoFile'),
    };
  } catch {
    return null;
  }
}

/** 从 jar 提取图标文件转 dataUrl（限制大小） */
async function iconDataUrl(zip, iconPath) {
  if (!iconPath) return null;
  try {
    const e = zip.getEntry(String(iconPath).replace(/\\/g, '/'));
    if (!e || e.isDirectory) return null;
    if (e.header.size > 256 * 1024) return null;
    const buf = e.getData();
    if (buf.length < 8 || buf[0] !== 0x89) return null; // 只收 PNG
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function setModEnabled(file, enabled) {
  safe.assertWithin(path.dirname(file), file, 'Mod 文件');
  const cur = file;
  const target = enabled ? file.replace(/\.disabled$/i, '') : file.replace(/\.jar$/i, '') + '.disabled';
  if (fs.existsSync(cur)) await fsp.rename(cur, target);
  return { file: target, enabled };
}

async function deleteMod(file) {
  const { shell } = require('electron');
  safe.assertWithin(path.dirname(file), file, 'Mod 文件');
  try {
    // Electron 的 shell.trashItem 成功时 resolve(undefined)，失败才会抛异常
    await shell.trashItem(file);
  } catch {
    throw new Error('移入回收站失败——文件可能被占用，请关闭相关程序后重试');
  }
  return { ok: true };
}

// ------------------------------------------------------------ Mod 更新（Modrinth 按 sha1 反查）
/**
 * 查询单个 mod 的可用更新。
 * @returns {{known:boolean, current?:object, latest?:{versionNumber:string, url:string, filename:string, date:string}}}
 */
async function checkModUpdate(file, gameVersion) {
  const sha1 = sha1FileSync(file);
  // 1) 按 sha1 反查当前版本
  const cur = await net.fetchJson(`${MODRINTH}/version_file/${sha1}?algorithm=sha1`, { timeout: 15000 }).catch(() => null);
  if (!cur || !cur.project_id) return { known: false };
  // 2) 查该项目的最新适配版本
  const gv = gameVersion ? encodeURIComponent(JSON.stringify([gameVersion])) : '';
  const loaders = ''; // 不按 loader 过滤，容忍边缘打包差异
  const versions = await net.fetchJson(`${MODRINTH}/project/${cur.project_id}/version${gv ? `?game_versions=${gv}` : ''}`, { timeout: 15000 }).catch(() => []);
  const list = Array.isArray(versions) ? versions : [];
  const latest = list[0];
  if (!latest) return { known: true, current: { versionNumber: cur.version_number }, latest: null };
  const file2 = (latest.files || []).find((f) => f.primary) || (latest.files || [])[0];
  const newer = latest.date_published && cur.date_published
    ? new Date(latest.date_published) > new Date(cur.date_published)
    : latest.id !== cur.id;
  return {
    known: true,
    current: { versionNumber: cur.version_number, date: cur.date_published },
    latest: newer && file2
      ? {
          versionNumber: latest.version_number,
          url: file2.url,
          filename: file2.filename,
          size: file2.size || 0,
          date: latest.date_published,
        }
      : null,
  };
}

/** 下载新版本到 mods/ 并把旧文件禁用 */
async function applyModUpdate(file, url, filename) {
  const modsDir = path.dirname(file);
  const dest = safe.safeJoin(modsDir, safe.safeEntryName(filename) || ('update-' + Date.now() + '.jar'));
  await net.download(url, dest, {
    expectZip: /\.jar$/i.test(dest),
    retries: 2,
    onBytes: null,
  });
  // 旧文件禁用
  if (/\.jar$/i.test(file)) {
    await fsp.rename(file, file.replace(/\.jar$/i, '') + '.disabled').catch(() => {});
  }
  log.info(`Mod 已更新：${path.basename(file)} → ${path.basename(dest)}`);
  return { file: dest, filename: path.basename(dest) };
}

module.exports = {
  getSettings, saveSettings, mergedLaunchOptions, renameInstance,
  listMods, setModEnabled, deleteMod, checkModUpdate, applyModUpdate,
};
