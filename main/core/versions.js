'use strict';
/**
 * 版本元数据：远端清单（双源竞速）、本地已安装扫描、版本 JSON 读取与继承合并。
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { fetchJson } = require('./net');
const mirror = require('./mirror');
const safe = require('./safe');
const dirsLib = require('./dirs');
const { dirSize } = require('./fsutil');

let manifestCache = { time: 0, data: null };
const TTL = 10 * 60 * 1000;

function manifestCachePath() {
  return path.join(app.getPath('userData'), 'version_manifest_cache.json');
}

function readDiskCache() {
  try {
    const p = manifestCachePath();
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function writeDiskCache(payload) {
  try {
    fs.writeFileSync(manifestCachePath(), JSON.stringify(payload), 'utf8');
  } catch {}
}

/**
 * 双源竞速拉取清单：Promise.any 同时请求 BMCLAPI 与官方源，谁先成功用谁。
 * 两边都失败时退回磁盘缓存（断网仍能展示上次的列表）。
 * @param {{force?:boolean}} opts
 */
async function getManifest(opts = {}) {
  const now = Date.now();
  if (!opts.force && manifestCache.data && now - manifestCache.time < TTL) {
    return manifestCache.data;
  }

  const disk = readDiskCache();
  if (!opts.force && disk && disk.data && now - disk.time < 6 * 60 * 60 * 1000) {
    // 磁盘缓存兜底仅当在线拉取失败时使用；这里先试着刷新
  }

  try {
    const tasks = [
      fetchJson(mirror.MANIFEST.bmcl, { retries: 0, timeout: 9000 }),
      fetchJson(mirror.MANIFEST.mojang, { retries: 0, timeout: 9000 }),
    ];
    const data = await Promise.any(tasks);
    if (!data || !Array.isArray(data.versions)) throw new Error('返回结构异常');
    data.__source = 'race';
    manifestCache = { time: now, data };
    writeDiskCache({ time: now, data });
    return data;
  } catch (e) {
    if (disk && disk.data) {
      manifestCache = { time: disk.time, data: disk.data };
      disk.data.__source = 'cache';
      return disk.data;
    }
    throw new Error(`版本清单获取失败（双源均不可达）— ${e.message}`);
  }
}

/** 取单个版本的元数据（含下载地址） */
async function getVersionMeta(entry, source) {
  if (entry && entry.json && entry.json.libraries) return entry.json;
  // 单文件走主源 + 失败换源
  const url = mirror.rewrite(entry.url, source);
  let json;
  try {
    json = await fetchJson(url, { timeout: 30000, retries: 1 });
  } catch {
    const alt = source === 'bmcl' ? 'mojang' : 'bmcl';
    json = await fetchJson(mirror.rewrite(entry.url, alt), { timeout: 30000, retries: 1 });
  }
  entry.json = json;
  return json;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 判断加载器类型（用于 UI 标签） */
function loaderOf(id = '', jsonOrMain = '') {
  const mainClass = typeof jsonOrMain === 'string' ? jsonOrMain : (jsonOrMain && jsonOrMain.mainClass) || '';
  let s = `${id} ${mainClass}`.toLowerCase();
  // 新版 Forge / NeoForge 共用 BootstrapLauncher，必须再看依赖与参数里的包名
  if (jsonOrMain && typeof jsonOrMain === 'object') {
    try {
      const libs = (jsonOrMain.libraries || []).map((l) => String((l && l.name) || '')).join(' ');
      const args = JSON.stringify(jsonOrMain.arguments || '');
      const inherits = String(jsonOrMain.inheritsFrom || '');
      s += ' ' + libs.toLowerCase() + ' ' + args.toLowerCase() + ' ' + inherits.toLowerCase();
    } catch {}
  }
  // neoforge 必须在 forge 之前判断。注意：Forge 1.17+ 的 mainClass 也是
  // cpw.mods.bootstraplauncher.BootstrapLauncher，不能单凭 bootstraplauncher 判 NeoForge
  if (s.includes('neoforge') || s.includes('neoforged')) return 'NeoForge';
  // Forge 1.17+ 的 mainClass 是 cpw.mods.bootstraplauncher.BootstrapLauncher（不含 neoforged 才是 Forge）
  if (s.includes('bootstraplauncher')) return 'Forge';
  if (s.includes('fabric')) return 'Fabric';
  if (s.includes('quilt')) return 'Quilt';
  if (s.includes('optifine')) return 'OptiFine';
  if (s.includes('liteloader')) return 'LiteLoader';
  if (s.includes('forge') || s.includes('launchwrapper') || s.includes('fml')) return 'Forge';
  return '原版';
}

function countEntries(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => !n.endsWith('.disabled')).length;
  } catch {
    return 0;
  }
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 美西螈（YMCL）布局：实例在 resources/profiles/<实例名>，
 * 版本 JSON / 库 / 资源在共享的 resources/meta 下。
 * 也兼容直接把 profiles 目录添加为游戏目录的情况。
 */
function ymclLayout(gameDir) {
  const root = String(gameDir || '');
  if (!root) return null;
  const candidates = [];
  if (path.basename(root).toLowerCase() === 'profiles') {
    candidates.push({ profiles: root, resource: path.join(path.dirname(root), 'meta') });
  }
  candidates.push(
    { profiles: path.join(root, 'profiles'), resource: path.join(root, 'meta') },
    { profiles: path.join(root, 'resources', 'profiles'), resource: path.join(root, 'resources', 'meta') },
  );
  for (const item of candidates) {
    if (isDirectory(item.profiles) && isDirectory(path.join(item.resource, 'versions'))) return item;
  }
  return null;
}

/** 实际存放 libraries/asset/versions 的目录；普通 .minecraft 就是自身 */
function resourceDirOf(gameDir) {
  const layout = ymclLayout(gameDir);
  return layout ? layout.resource : String(gameDir || '');
}

/** log4j 配置位置：YMCL 单独放在 meta/log_configs，普通布局在 assets/log_configs */
function logConfigDirOf(gameDir) {
  const layout = ymclLayout(gameDir);
  return layout ? path.join(layout.resource, 'log_configs') : path.join(String(gameDir || ''), 'assets', 'log_configs');
}

function ymclVersionId(cfg, resourceDir) {
  const content = (cfg && cfg.content_set) || {};
  const gv = String(content.game_version || '').trim();
  const loader = String(content.loader || '').toLowerCase();
  const lv = String(content.loader_version || '').trim();
  if (!gv) return '';
  const ids = [];
  if (loader && loader !== 'vanilla' && lv) ids.push(`${gv}-${lv}`, `${gv}-${loader}-${lv}`);
  ids.push(gv);
  for (const id of [...new Set(ids)]) {
    if (fs.existsSync(path.join(resourceDir, 'versions', id, `${id}.json`))) return id;
  }
  // YMCL 目录名变化时按 JSON 里的游戏版本兜底匹配
  try {
    for (const ent of fs.readdirSync(path.join(resourceDir, 'versions'), { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const json = readJson(path.join(resourceDir, 'versions', ent.name, `${ent.name}.json`));
      if (!json) continue;
      const shown = String(json.clientVersion || json.id || '');
      if (shown !== gv && !shown.startsWith(gv + '-')) continue;
      if (!lv || String(json.id || '').includes(lv)) return ent.name;
    }
  } catch {}
  return '';
}

/** 解析一个 YMCL 实例：优先实例自带的版本 JSON，否则按 axolotl_config 映射到共享 meta */
function ymclProfile(gameDir, id) {
  const layout = ymclLayout(gameDir);
  if (!layout) return null;
  const profileDir = path.join(layout.profiles, id);
  if (!isDirectory(profileDir)) return null;
  const rawCfg = readJson(path.join(profileDir, 'axolotl_config.json'));
  const cfg = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const localPath = path.join(profileDir, `${id}.json`);
  let json = readJson(localPath);
  let jsonPath = localPath;
  let versionId = json && json.id ? String(json.id) : id;
  if (!json) {
    versionId = ymclVersionId(cfg, layout.resource);
    if (!versionId) return null;
    jsonPath = path.join(layout.resource, 'versions', versionId, `${versionId}.json`);
    json = readJson(jsonPath);
  }
  if (!json) return null;
  const gameVersion = String((cfg.content_set && cfg.content_set.game_version) || '').trim();
  if (!json.clientVersion && gameVersion) json.clientVersion = gameVersion;
  return { layout, profileDir, cfg, json, jsonPath, versionId };
}

function clientJarPath(mcDir, id, meta) {
  const inst = instanceDir(mcDir, id);
  const own = path.join(inst, `${id}.jar`);
  if (fs.existsSync(own)) return own;
  const layout = ymclLayout(mcDir);
  if (layout) {
    const versionId = String((meta && meta.id) || id);
    return path.join(layout.resource, 'versions', versionId, `${versionId}.jar`);
  }
  return own;
}

/**
 * 推断实例对应的原版版本。优先级：
 * --fml.mcVersion → 加载器主库坐标 → 实例名里的版本号（Fabric 靠这个）
 */
function guessMcVersion(id, json) {
  // 发布到域的整合包会在 version.json 写入 clientVersion（如 26.3），优先使用它。
  const clientVersion = String((json && json.clientVersion) || '').trim();
  if (/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(clientVersion)) return clientVersion;
  const args = (json && json.arguments && json.arguments.game) || [];
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--fml.mcVersion' && typeof args[i + 1] === 'string' && /^[\d.]{2,10}$/.test(args[i + 1])) {
      return args[i + 1];
    }
  }
  const names = ((json && json.libraries) || []).map((l) => String((l && l.name) || ''));
  for (const n of names) {
    const neo = n.match(/^net\.neoforged:neoforge:([\d.]+)/);
    if (neo) {
      const [a, b] = neo[1].split('.');
      if (a && b) return Number(a) >= 26 ? `${a}.${b}` : `1.${a}.${b}`;
    }
    const forge = n.match(/^net\.minecraftforge:forge:(1\.[\d.]+)-/);
    if (forge) return forge[1];
  }
  // fabric-loader-0.20.1-26.3 / quilt-loader-x-y-z-1.21.4：MC 版本在加载器版本之后
  const fl = String(id || '').match(/^(?:fabric|quilt)-loader-[\d.]+-(.+)$/);
  if (fl) {
    const mcPart = fl[1].match(/^(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)/);
    if (mcPart) return mcPart[1];
  }
  // 经典命名：1.21.10 / fabric-loader-0.16.9-1.21.1
  const m = String(id || '').match(/\b(1\.\d{1,2}(?:\.\d{1,2})?)\b/);
  if (m) return m[1];
  // 新时代命名：MC 26 起不再以 1. 开头（26.3 / 26.1.2）
  const m2 = String(id || '').match(/\b((?:2[6-9]|[3-9]\d)\.\d{1,2}(?:\.\d{1,2})?)\b/);
  if (m2) return m2[1];
  // 纯版本号目录名的原版实例（如 26.3）：json.id 即 MC 版本
  const m3 = String((json && json.id) || '').match(/^(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)$/);
  return m3 ? m3[1] : '';
}

/** PCL 版本隔离实例：PCL/Setup.ini 里有权威的原版版本字段（VersionVanillaName/VersionVanilla） */
function pclMcVersion(instDir) {
  try {
    const ini = fs.readFileSync(path.join(instDir, 'PCL', 'Setup.ini'), 'utf8');
    const name = (ini.match(/^VersionVanillaName:(.+)$/m) || [])[1];
    const raw = (name && name.trim()) || ((ini.match(/^VersionVanilla:([\d.]+)$/m) || [])[1] || '');
    const mm = String(raw).match(/^(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)/);
    if (!mm) return '';
    return mm[1].replace(/\.0$/, ''); // 26.3.0 → 26.3
  } catch {
    return '';
  }
}

const PACK_ICON_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon' };
const packIconCache = new Map();

/** PCL 自定义图标：版本目录/PCL/Setup.ini 的 Logo 字段（通常是 PCL\Logo.png） */
function pclLogoRel(instDir) {
  try {
    const ini = fs.readFileSync(path.join(instDir, 'PCL', 'Setup.ini'), 'utf8');
    const custom = (ini.match(/^LogoCustom\s*:\s*(.+)$/mi) || [])[1];
    if (custom && /^false$/i.test(custom.trim())) return '';
    const raw = (ini.match(/^Logo\s*:\s*(.+)$/mi) || [])[1];
    if (!raw) return '';
    const root = path.resolve(instDir);
    const resolved = path.resolve(root, raw.trim().replace(/\\/g, '/'));
    const rootPrefix = (root.endsWith(path.sep) ? root : root + path.sep).toLowerCase();
    if (resolved.toLowerCase() !== root.toLowerCase() && !resolved.toLowerCase().startsWith(rootPrefix)) return '';
    return path.relative(root, resolved);
  } catch {
    return '';
  }
}

/** 读取实例自带的整合包图标（dataURL）；文件缺失或失效时返回 '' */
function packIconDataUrl(instDir, meta) {
  const names = [];
  if (meta && meta.packIcon) names.push(path.basename(String(meta.packIcon)));
  const pclLogo = pclLogoRel(instDir);
  if (pclLogo) names.push(pclLogo);
  for (const n of ['swustmcl-pack-icon.png', 'swustmcl-pack-icon.jpg', 'swustmcl-pack-icon.jpeg', 'swustmcl-pack-icon.webp', 'icon.png', 'icon.ico', 'pack.png']) {
    if (!names.includes(n)) names.push(n);
  }
  for (const rel of names) {
    const file = path.join(instDir, rel);
    const mime = PACK_ICON_MIME[path.extname(file).toLowerCase()];
    if (!mime) continue;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
      const key = `${file}|${st.size}|${st.mtimeMs}`;
      if (packIconCache.has(key)) return packIconCache.get(key);
      const url = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      if (packIconCache.size > 120) packIconCache.clear();
      packIconCache.set(key, url);
      return url;
    } catch {}
  }
  return '';
}

/**
 * 扫描多个游戏目录下的实例（跨目录汇总）
 * @param {Array<{path:string,name:string,kind:string}>} gameDirs
 */
function listInstalled(gameDirs) {
  const dirs = Array.isArray(gameDirs) ? gameDirs : [{ path: gameDirs, name: '主目录', kind: 'primary' }];
  const out = [];
  const seen = new Set();

  for (const d of dirs) {
    // 常规 .minecraft/versions；美西螈（YMCL）的实例在 profiles/，共享库在 meta/
    const layout = ymclLayout(d.path);
    let root = layout ? layout.profiles : path.join(d.path, 'versions');
    if (!layout) {
      try {
        if (!fs.statSync(root).isDirectory()) root = d.path;
      } catch {
        root = d.path;
      }
    }
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const id = ent.name;
      let instDir;
      let jsonPath;
      let json;
      let ymcl = null;
      if (layout) {
        ymcl = ymclProfile(d.path, id);
        if (!ymcl) continue;
        instDir = ymcl.profileDir;
        jsonPath = ymcl.jsonPath;
        json = ymcl.json;
      } else {
        instDir = path.join(root, id);
        if (fs.existsSync(path.join(instDir, '.swustmcl-importing'))) continue; // 未完成导入，续传中
        jsonPath = path.join(instDir, `${id}.json`);
        if (!fs.existsSync(jsonPath)) continue;
        json = readJson(jsonPath);
        if (!json) continue;
      }
      if (fs.existsSync(path.join(instDir, '.swustmcl-importing'))) continue;

      const key = `${d.path}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let updatedAt = Date.now();
      try {
        updatedAt = fs.statSync(jsonPath).mtimeMs;
      } catch {}

      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(path.join(instDir, 'swustmcl-instance.json'), 'utf8')) || {}; } catch {}

      const content = (ymcl && ymcl.cfg && ymcl.cfg.content_set) || {};
      const ymclGameVersion = String(content.game_version || '').trim();
      out.push({
        id,
        dir: d.path,
        instDir,
        dirName: d.name,
        kind: d.kind,
        type: json.type || 'release',
        mainClass: json.mainClass || '',
        javaMajor: (json.javaVersion && json.javaVersion.majorVersion) || 8,
        mcVersion: (layout && ymclGameVersion)
          || guessMcVersion(id, json)
          || guessMcVersion(json.inheritsFrom, null)
          || pclMcVersion(instDir),
        inheritsFrom: json.inheritsFrom || '',
        loader: layout ? loaderOf(ymcl.versionId, json) : loaderOf(id, json),
        hasJar: fs.existsSync(clientJarPath(d.path, id, json)),
        isolated: layout ? true : dirsLib.isIsolatedInstance(instDir),
        displayName: meta.displayName || (layout && String(ymcl.cfg.name || '')) || '',
        icon: packIconDataUrl(instDir, meta),
        category: String(meta.category || 'auto'),
        mergedFrom: meta.mergedFrom || '',
        versionId: layout ? ymcl.versionId : '',
        mods: countEntries(path.join(instDir, 'mods')),
        size: null, // 体积由后台异步补齐
        updatedAt,
      });
    }
  }

  // 标记底座版本：
  // 1) 被其它实例 inheritsFrom / 导入合并（mergedFrom）引用；
  // 2) 纯原版骨架（无加载器、未隔离、无模组）：通常是安装加载器时留下的原版。
  for (const v of out) {
    v.inheritsCount = out.filter((o) => o !== v && o.dir === v.dir && (o.inheritsFrom === v.id || o.mergedFrom === v.id)).length;
    v.isBase = v.inheritsCount > 0 || (v.loader === '原版' && !v.isolated && !v.mods && v.hasJar);
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

/** 实例目录：常规 versions/<id>，也兼容第三方启动器的 profiles/<id> 布局 */
function instanceDir(mcDir, id) {
  const layout = ymclLayout(mcDir);
  if (layout) {
    const profile = path.join(layout.profiles, id);
    if (isDirectory(profile)) return profile;
    const shared = path.join(layout.resource, 'versions', id);
    if (isDirectory(shared)) return shared;
    return profile;
  }
  const normal = path.join(mcDir, 'versions', id);
  try {
    if (fs.existsSync(path.join(normal, id + '.json'))) return normal;
  } catch {}
  const direct = path.join(mcDir, id);
  try {
    if (fs.existsSync(path.join(direct, id + '.json'))) return direct;
  } catch {}
  return normal;
}

function loadVersionJson(mcDir, id, depth = 0) {
  if (depth > 5) throw new Error('版本继承层级过深');
  safe.assertVersionId(id);
  const inst = instanceDir(mcDir, id);
  const file = safe.safeJoin(inst, `${id}.json`);
  let json = readJson(file);
  let effectiveId = id;
  if (!json) {
    const ymcl = ymclProfile(mcDir, id);
    if (ymcl) {
      json = ymcl.json;
      effectiveId = ymcl.versionId;
    } else {
      // 继承链里的父版本（例如 YMCL 的共享 meta/versions/<id>）没有对应 profile
      const layout = ymclLayout(mcDir);
      if (layout) {
        const shared = path.join(layout.resource, 'versions', id, `${id}.json`);
        json = readJson(shared);
        if (json) effectiveId = id;
      }
    }
  }
  if (!json) throw new Error(`未找到版本 ${id} 的 JSON（${inst}），可能尚未安装或目录不正确`);
  if (!json.inheritsFrom) {
    const out = { ...json, id: effectiveId };
    if (Array.isArray(json.libraries)) out.libraries = dedupeLibraries(json.libraries);
    return out;
  }
  const parent = loadVersionJson(mcDir, json.inheritsFrom, depth + 1);
  return mergeVersion(parent, { ...json, id: effectiveId });
}

/**
 * Maven 坐标匹配键 group:artifact[:classifier]——不比版本号，子版本优先。
 * 缺了这层去重，三层继承会把同一个 jar 塞进 classpath 两次，
 * Forge 的 BootstrapLauncher 直接抛 Duplicate key。
 */
function libraryKey(lib) {
  const name = String((lib && lib.name) || '');
  const parts = name.split(':');
  if (parts.length < 2) return name;
  const classifier = parts[3] || '';
  return `${parts[0]}:${parts[1]}${classifier ? ':' + classifier : ''}`;
}

function compareLibraryVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[^0-9A-Za-z]+/).filter(Boolean);
  const pb = String(b || '').replace(/^v/i, '').split(/[^0-9A-Za-z]+/).filter(Boolean);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] === undefined ? '0' : pa[i];
    const y = pb[i] === undefined ? '0' : pb[i];
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else {
      const d = x.localeCompare(y);
      if (d) return d;
    }
  }
  return 0;
}

/**
 * 同一份版本 JSON 内相同坐标只保留最高版本：PCL 导出的整合/实例 JSON 会同时带
 * 原版 ASM 9.6 与 Fabric 的 ASM 9.9/9.10.1，发布到域前必须先清理，否则玩家一启动就报重复类。
 */
function dedupeLibraries(libraries) {
  const list = Array.isArray(libraries) ? libraries : [];
  const order = [];
  const byKey = new Map();
  for (const lib of list) {
    if (!lib || typeof lib !== 'object') continue;
    const key = libraryKey(lib).toLowerCase();
    const prev = byKey.get(key);
    if (!prev) {
      const entry = { lib, version: libraryVersionOf(lib) };
      byKey.set(key, entry);
      order.push(entry);
      continue;
    }
    const version = libraryVersionOf(lib);
    if (compareLibraryVersions(version, prev.version) > 0) {
      prev.lib = lib;
      prev.version = version;
    }
  }
  return order.map((entry) => entry.lib);
}

function libraryVersionOf(lib) {
  const parts = String((lib && lib.name) || '').split(':');
  return parts.length >= 3 ? parts[2] : '';
}

function mergeLibraries(parent = [], child = []) {
  const order = new Map();
  let seq = 0;
  for (const lib of parent) {
    const k = libraryKey(lib);
    if (!order.has(k)) order.set(k, { lib, seq: seq++ });
  }
  for (const lib of child) {
    const k = libraryKey(lib);
    const prev = order.get(k);
    order.set(k, { lib, seq: prev ? prev.seq : seq++ });
  }
  return [...order.values()].sort((a, b) => a.seq - b.seq).map((x) => x.lib);
}

function mergeVersion(parent, child) {
  const merged = { ...parent, ...child };
  merged.id = child.id;
  merged.inheritsFrom = child.inheritsFrom;
  merged.libraries = mergeLibraries(dedupeLibraries(parent.libraries), dedupeLibraries(child.libraries));
  merged.assetIndex = child.assetIndex || parent.assetIndex;
  merged.assets = child.assets || parent.assets;
  merged.downloads = { ...(parent.downloads || {}), ...(child.downloads || {}) };
  merged.mainClass = child.mainClass || parent.mainClass;
  if (child.arguments) {
    merged.arguments = {
      game: [...((parent.arguments && parent.arguments.game) || []), ...(child.arguments.game || [])],
      jvm: [...((parent.arguments && parent.arguments.jvm) || []), ...(child.arguments.jvm || [])],
    };
  }
  return merged;
}

/**
 * 生成不冲突的实例名。
 * style='dash' → 名称-2；style='space' → 名称 (2)。
 * sanitize 仅域整合包使用：去掉文件名非法字符、首尾点/空格并限制 60 字符。
 */
function uniqueInstanceId(mcDir, base, options = {}) {
  const { style = 'space', sanitize = false, fallback = 'Instance' } = options;
  const root = path.join(mcDir, 'versions');
  let name = String(base || fallback);
  if (sanitize) {
    name = name.replace(/[\\/:*?"<>|]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '');
    if (!name) name = fallback;
    if (name.length > 60) name = name.slice(0, 60);
  }
  if (!name) name = fallback;
  if (!fs.existsSync(path.join(root, name))) return name;
  for (let i = 2; i < 500; i += 1) {
    const candidate = style === 'dash' ? `${name}-${i}` : `${name} (${i})`;
    if (!fs.existsSync(path.join(root, candidate))) return candidate;
  }
  return `${name}-${Date.now()}`;
}

/**
 * NeoForge 运行所需的本地生成库：安装器生成这些 jar 后，FML 会按
 * `-DlibraryDirectory` 与 `--fml.neoForgeVersion` / `--fml.neoFormVersion`
 * 从 libraries 目录直接查找，不会把它们写进版本 JSON 的 libraries 列表。
 * 发布整合包时必须一并打包，否则其他玩家启动会报 neoforge/minecraft MISSING。
 */
function neoForgeLocalLibraries(meta) {
  const args = (meta && meta.arguments && meta.arguments.game) || [];
  const arg = (key) => {
    for (let i = 0; i < args.length - 1; i += 1) {
      if (args[i] === key && typeof args[i + 1] === 'string') return args[i + 1];
    }
    return '';
  };
  const clean = (value) => (/^[0-9A-Za-z._-]+$/.test(String(value || '')) ? String(value) : '');
  const mc = clean(arg('--fml.mcVersion'));
  const neoform = clean(arg('--fml.neoFormVersion'));
  let loaderVersion = clean(arg('--fml.neoForgeVersion'));
  if (!loaderVersion) {
    const hit = ((meta && meta.libraries) || [])
      .map((lib) => String((lib && lib.name) || ''))
      .find((name) => name.startsWith('net.neoforged:neoforge:'));
    if (hit) loaderVersion = clean(hit.split(':')[2] || '');
  }
  if (!mc || !neoform || !loaderVersion) return [];
  const client = `${mc}-${neoform}`;
  return [
    { kind: 'client', rel: `net/neoforged/neoforge/${loaderVersion}/neoforge-${loaderVersion}-client.jar` },
    { kind: 'universal', rel: `net/neoforged/neoforge/${loaderVersion}/neoforge-${loaderVersion}-universal.jar` },
    { kind: 'srg', rel: `net/minecraft/client/${client}/client-${client}-srg.jar` },
    { kind: 'extra', rel: `net/minecraft/client/${client}/client-${client}-extra.jar` },
  ];
}

module.exports = {
  getManifest, guessMcVersion, pclMcVersion, getVersionMeta, listInstalled, loadVersionJson,
  instanceDir, readJson, loaderOf, dirSize, uniqueInstanceId, packIconDataUrl, dedupeLibraries,
  ymclLayout, resourceDirOf, logConfigDirOf, clientJarPath, neoForgeLocalLibraries,
};
