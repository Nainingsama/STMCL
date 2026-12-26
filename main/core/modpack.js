'use strict';
/**
 * 整合包导入 / 导出。
 *
 * 支持四种清单格式：
 *   - Modrinth：modrinth.index.json（files[] 带 hashes.size.downloads）
 *   - CurseForge：manifest.json（files[] 带 projectID/fileID，走 CF API 或 cfwidget）
 *   - MCBBS / PCL / HMCL 导出：pack.mcmeta(mcbbs 格式) 或纯目录打包
 *     （根目录直接是 mods/config/saves 等 overrides）
 *   - Prism / MultiMC 实例导出：mmc-pack.json + patches/*.json（含 GTNH 自定义加载器）
 *
 * 导入流程：inspect（预览）→ 同名实例自动改名 → 建版本隔离实例 →
 * 安装底座与加载器 → 解包 overrides → 下载清单文件 → 校验依赖。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');

const safe = require('./safe');
const settingsLib = require('./settings');
const versionLib = require('./versions');
const log = require('./log');
const net = require('./net');
const prismpack = require('./prismpack');
const progressUtil = require('./progress');

const SKIP_TOP = new Set(['launcher_profiles.json', 'launcher_accounts.json', 'logs', 'crash-reports', 'screenshots', '.fabric', 'CACHE', 'usercache.json']);

function readZip(file) {
  const zip = new AdmZip(file);
  return { zip, entries: zip.getEntries() };
}

// ---------------------------------------------------------------- 整合包自定义图标
const PACK_ICON_FILE = 'swustmcl-pack-icon';
const MAX_PACK_ICON_BYTES = 2 * 1024 * 1024;
const ICON_MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon' };
const ICON_EXT_BY_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/x-icon': 'ico' };
const ICON_SKIP_DIRS = new Set([
  'mods', 'config', 'defaultconfigs', 'libraries', 'assets', 'resourcepacks', 'shaderpacks',
  'saves', 'screenshots', 'kubejs', 'scripts', 'ftbquests', 'quests', 'patchouli_books',
  'replays', 'logs', 'crash-reports', 'backups', 'downloads', 'natives',
]);

function normalizeEntryPath(name) {
  return String(name || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

function isJunkZipPath(name) {
  return name === '__MACOSX' || name.startsWith('__MACOSX/')
    || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name);
}

/**
 * 识别整合包根目录：有些 zip（例如 CurseForge 整合包被资源管理器重新压缩）
 * 会把 manifest.json / overrides 全部包在一层同名目录里。
 * 返回 '' 或带结尾斜杠的根前缀。
 */
function detectRootPrefix(entries) {
  const files = [];
  const topDirs = new Set();
  for (const e of entries) {
    if (!e || e.isDirectory) continue;
    const n = normalizeEntryPath(e.entryName).replace(/^\/+/, '');
    if (!n || isJunkZipPath(n)) continue;
    files.push(n);
    const slash = n.indexOf('/');
    if (slash > 0) topDirs.add(n.slice(0, slash));
  }
  const known = ['modrinth.index.json', 'manifest.json', 'mcbbs.packmeta', 'pack.mcmeta'];
  if (files.some((n) => known.includes(n))) return '';
  if (topDirs.size !== 1) return '';
  const prefix = [...topDirs][0] + '/';
  const rels = files
    .filter((n) => n.startsWith(prefix) && n.length > prefix.length)
    .map((n) => n.slice(prefix.length));
  if (!rels.length) return '';
  if (rels.some((n) => known.includes(n))) return prefix;
  const hasPackContent = rels.some((n) =>
    /^(mods|config|saves|resourcepacks|shaderpacks)\//.test(n)
    || /^options(?:of)?\.txt$/.test(n)
    || /^\.minecraft\/(mods|config|saves|resourcepacks|shaderpacks)\//.test(n)
    || /^\.minecraft\/options(?:of)?\.txt$/.test(n));
  return hasPackContent ? prefix : '';
}

function normalizeRootPrefix(value) {
  const raw = normalizeEntryPath(value).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!raw) return '';
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length || parts.some((seg) => seg === '.' || seg === '..')) return '';
  return parts.join('/') + '/';
}

function safeRelativeDir(value, fallback = '') {
  const cleaned = normalizeEntryPath(value).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned) return fallback;
  const safeName = safe.safeEntryName(cleaned);
  return safeName || fallback;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const e = new Error('已取消');
    e.aborted = true;
    throw e;
  }
}

function sniffImageMime(buf) {
  if (!buf || !buf.length) return '';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && (buf[2] === 1 || buf[2] === 2) && buf[3] === 0) return 'image/x-icon';
  return '';
}

function readIconEntry(zip, entry) {
  if (!entry || entry.isDirectory) return null;
  try {
    const declared = Number(entry.header && entry.header.size) || 0;
    if (declared > MAX_PACK_ICON_BYTES) return null;
    const buf = entry.getData();
    if (!buf || !buf.length || buf.length > MAX_PACK_ICON_BYTES) return null;
    const mime = sniffImageMime(buf);
    if (!mime) return null;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * 从整合包条目中寻找自定义图标。
 * 支持清单显式字段（icon/logo/packIcon）、Prism iconKey，以及常见的 icon/pack/logo 图片命名。
 */
function findPackIcon(zip, entries, hints = {}) {
  const map = new Map();
  for (const e of entries) {
    if (e.isDirectory) continue;
    const n = normalizeEntryPath(e.entryName);
    if (!n) continue;
    map.set(n.toLowerCase(), { e, n });
  }
  const roots = [...new Set((hints.roots || ['']).map((r) => normalizeEntryPath(r).replace(/\/+$/, '')))];
  const tryEntry = (hit) => {
    if (!hit) return null;
    const dataUrl = readIconEntry(zip, hit.e);
    return dataUrl ? { dataUrl, path: hit.n } : null;
  };

  for (const raw of (hints.explicit || [])) {
    const value = String(raw || '').trim();
    if (!value) continue;
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) {
      const m = value.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!m) continue;
      const buf = Buffer.from(m[2], 'base64');
      const mime = sniffImageMime(buf);
      if (mime && buf.length <= MAX_PACK_ICON_BYTES) return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, path: '' };
      continue;
    }
    if (/^https?:\/\//i.test(value)) continue;
    const clean = normalizeEntryPath(value.split(/[?#]/)[0]);
    if (!clean) continue;
    const refs = [clean.toLowerCase()];
    if (!/\.[a-z0-9]+$/i.test(clean)) refs.push((clean + '.png').toLowerCase());
    for (const ref of refs) {
      for (const root of roots) {
        const hit = map.get(root ? `${root.toLowerCase()}/${ref}` : ref);
        const found = tryEntry(hit);
        if (found) return found;
      }
    }
  }

  const iconKey = normalizeEntryPath(hints.iconKey || '').replace(/^icons?\//i, '');
  if (iconKey && !/^default$/i.test(iconKey) && !iconKey.split('/').includes('..')) {
    const stem = iconKey.replace(/\.[a-z0-9]+$/i, '');
    for (const root of roots) {
      for (const ext of Object.keys(ICON_MIME_BY_EXT)) {
        for (const rel of [`icons/${stem}.${ext}`, `${stem}.${ext}`, `icon.${ext}`]) {
          const hit = map.get((root ? `${root.toLowerCase()}/${rel}` : rel).toLowerCase());
          const found = tryEntry(hit);
          if (found) return found;
        }
      }
    }
  }

  let best = null;
  for (const hit of map.values()) {
    const parts = hit.n.toLowerCase().split('/');
    const base = parts[parts.length - 1];
    const ext = (base.match(/\.([a-z0-9]+)$/) || [])[1] || '';
    if (!ICON_MIME_BY_EXT[ext]) continue;
    const stem = base.slice(0, -(ext.length + 1));
    const known = ['icon', 'pack', 'logo', 'modpack', 'pack_icon', 'pack-icon', 'packicon'].includes(stem)
      || /^(icon|pack|logo|modpack)[-_]/.test(stem)
      || stem.endsWith('-icon') || stem.endsWith('_icon');
    if (!known) continue;
    if (parts.length > 5) continue;
    const dirs = parts.slice(0, -1);
    if (dirs.some((seg) => ICON_SKIP_DIRS.has(seg))) continue;
    const parent = dirs.join('/');
    let score = -dirs.length * 8;
    if (roots.some((r) => parent === (r ? r.toLowerCase() : ''))) score += 60;
    if (parent === '' || parent === 'overrides' || parent === '.minecraft' || parent === 'minecraft') score += 90;
    else if (parts.length <= 3) score += 30;
    if (stem === 'icon' || stem === 'pack') score += 40;
    if (stem === 'icon' && ext === 'png') score += 25;
    if (stem === 'pack' && ext === 'png') score += 20;
    if (!best || score > best.score) best = { hit, score };
  }
  return best ? tryEntry(best.hit) : null;
}

function attachPackIcon(info, zip, entries, hints) {
  try {
    const icon = findPackIcon(zip, entries, hints || {});
    if (icon) info.icon = icon.dataUrl;
  } catch {}
  return info;
}

function decodePackIcon(dataUrl) {
  const m = String(dataUrl || '').match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!m) return null;
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  if (!buf || !buf.length || buf.length > MAX_PACK_ICON_BYTES) return null;
  const mime = sniffImageMime(buf);
  if (!mime) return null;
  const ext = ICON_EXT_BY_MIME[mime] || ICON_MIME_BY_EXT[(m[1].split('/')[1] || '').replace('jpeg', 'jpg')];
  if (!ext) return null;
  return { buf, ext };
}

/** 保存整合包图标与实例元数据（保留已有字段） */
async function persistInstancePackMeta(instanceDir, info) {
  const metaFile = path.join(instanceDir, 'swustmcl-instance.json');
  let meta = {};
  try { meta = JSON.parse(await fsp.readFile(metaFile, 'utf8')) || {}; } catch {}
  let changed = false;
  const decoded = decodePackIcon(info && info.icon);
  if (decoded) {
    const filename = `${PACK_ICON_FILE}.${decoded.ext}`;
    await fsp.writeFile(path.join(instanceDir, filename), decoded.buf);
    for (const ext of new Set(Object.values(ICON_EXT_BY_MIME))) {
      if (ext === decoded.ext) continue;
      try { await fsp.unlink(path.join(instanceDir, `${PACK_ICON_FILE}.${ext}`)); } catch {}
    }
    meta.packIcon = filename;
    changed = true;
  }
  if (changed) {
    try { await fsp.writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8'); } catch {}
  }
  return meta;
}


/**
 * 解析整合包结构，返回预览信息（不动磁盘）。
 * @returns {null | {format, name, mcVersion, loader, loaderVersion, modCount, files:[{path,size,downloads,hashes,projectID,fileID}], overridesDir}}
 */
function inspect(file) {
  let zip, entries;
  try {
    ({ zip, entries } = readZip(file));
  } catch {
    throw new Error('无法读取整合包文件（需要 .mrpack 或 .zip）');
  }

  const rootPrefix = detectRootPrefix(entries);
  const findEntry = (name) => entries.find((e) => !e.isDirectory
    && normalizeEntryPath(e.entryName) === rootPrefix + normalizeEntryPath(name));
  let manifest = null;
  let format = '';
  let overridesDir = 'overrides';

  const mrEntry = findEntry('modrinth.index.json');
  const cfEntry = findEntry('manifest.json');
  const mcbbsEntry = findEntry('mcbbs.packmeta') || findEntry('pack.mcmeta');

  if (mrEntry) {
    manifest = JSON.parse(zip.readAsText(mrEntry));
    format = 'modrinth';
  } else if (cfEntry) {
    manifest = JSON.parse(zip.readAsText(cfEntry));
    if (manifest && manifest.minecraft) format = 'curseforge';
  } else if (mcbbsEntry) {
    manifest = JSON.parse(zip.readAsText(mcbbsEntry));
    if (manifest && (manifest.files || manifest.launcherMeta)) format = 'mcbbs';
  }

  if (!manifest) {
    const prism = prismpack.detect(zip, entries);
    if (prism) {
      const prefix = String(prism.info.prismRoot || '');
      prism.info.rootPrefix = prefix;
      return attachPackIcon(prism.info, zip, entries, {
        roots: [prefix, prefix + String(prism.info.gameDirPrefix || '.minecraft/'), ''],
        iconKey: prism.info.iconKey || '',
      });
    }
    // PCL / HMCL 导出的裸目录包：根目录直接是 mods/ config/ 等（也支持被一层目录包裹）
    const relativeName = (e) => {
      const n = normalizeEntryPath(e.entryName);
      if (!rootPrefix) return n;
      return n.startsWith(rootPrefix) ? n.slice(rootPrefix.length) : '';
    };
    const hasOverrides = entries.some((e) => {
      if (e.isDirectory) return false;
      const n = relativeName(e);
      return /^mods\//.test(n) || /^config\//.test(n) || /^saves\//.test(n) || /^options\.txt$/.test(n)
        || /^\.minecraft\/(mods|config|saves)\//.test(n) || /^\.minecraft\/options\.txt$/.test(n);
    });
    if (!hasOverrides) throw new Error('无法识别的整合包格式（缺少 modrinth.index.json / manifest.json / mmc-pack.json / mods 目录）');
    format = 'raw';
    const modCount = entries.filter((e) => {
      if (e.isDirectory) return false;
      const n = relativeName(e);
      return /^mods\/[^/]+\.jar$/i.test(n) || /^\.minecraft\/mods\/[^/]+\.jar$/i.test(n);
    }).length;
    let mcVersion = '', loader = '', loaderVersion = '', packName = '';
    let packMeta = {};
    try {
      const metaEntry = findEntry('stmcl-pack.json')
        || (rootPrefix ? entries.find((e) => !e.isDirectory && normalizeEntryPath(e.entryName) === 'stmcl-pack.json') : null);
      if (metaEntry) {
        packMeta = JSON.parse(zip.readAsText(metaEntry)) || {};
        mcVersion = packMeta.minecraft || '';
        loader = packMeta.loader || '';
        loaderVersion = packMeta.loaderVersion || '';
        packName = packMeta.name || '';
      }
    } catch {}
    const rawInfo = { format, rootPrefix, name: packName || path.basename(file).replace(/\.(zip|mrpack)$/i, ''), mcVersion, loader, loaderVersion, modCount, files: [], overridesDir: '' };
    return attachPackIcon(rawInfo, zip, entries, {
      roots: [rootPrefix, rootPrefix + '.minecraft', rootPrefix + 'minecraft', rootPrefix + 'PCL', '', '.minecraft', 'minecraft', 'PCL'],
      explicit: [packMeta.icon, packMeta.logo, packMeta.packIcon],
    });
  }

  let mcVersion = '', loader = '', loaderVersion = '';
  const files = [];

  if (format === 'modrinth') {
    mcVersion = ((manifest.dependencies && manifest.dependencies.minecraft) || '').replace(/^.*?(\d+\.\d+.*)$/, '$1');
    for (const [k, v] of Object.entries(manifest.dependencies || {})) {
      if (k === 'fabric-loader') { loader = 'Fabric'; loaderVersion = v; }
      if (k === 'quilt-loader') { loader = 'Quilt'; loaderVersion = v; }
      if (k === 'forge') { loader = 'Forge'; loaderVersion = v; }
      if (k === 'neoforge') { loader = 'NeoForge'; loaderVersion = v; }
    }
    for (const f of manifest.files || []) {
      if (!f || f.path !== safe.safeEntryName(f.path)) continue; // 穿越路径直接丢弃
      files.push({
        path: f.path,
        size: (f.sizes && f.sizes.file) || f.fileSize || f.size || 0,
        hashes: f.hashes || {},
        downloads: f.downloads || [],
        env: f.env || null,
      });
    }
  } else if (format === 'curseforge') {
    mcVersion = (manifest.minecraft && manifest.minecraft.version) || '';
    for (const m of (manifest.minecraft && manifest.minecraft.modLoaders) || []) {
      const mm = String(m.id || '').match(/^(forge|neoforge|fabric|quilt)-(.+)$/);
      if (mm) {
        loader = mm[1] === 'forge' ? 'Forge' : mm[1] === 'neoforge' ? 'NeoForge' : mm[1] === 'fabric' ? 'Fabric' : 'Quilt';
        loaderVersion = mm[2];
      }
    }
    overridesDir = safeRelativeDir(manifest.overrides || 'overrides', 'overrides');
    for (const f of manifest.files || []) {
      files.push({ path: '', projectID: f.projectID, fileID: f.fileID, required: f.required !== false });
    }
  } else if (format === 'mcbbs') {
    const v = manifest.launcherMeta || {};
    mcVersion = (manifest.launcherVersion || v.version || '') && (manifest.version || '');
    loader = (v.loader && v.loader.type) ? v.loader.type : '';
    loaderVersion = (v.loader && v.loader.version) || '';
    for (const f of manifest.files || []) {
      if (f.path !== safe.safeEntryName(f.path)) continue;
      files.push({
        path: f.path,
        size: (f.size || 0),
        hashes: (f.hashes && typeof f.hashes === 'object') ? { sha1: f.hashes.sha1 } : {},
        downloads: Array.isArray(f.downloads) ? f.downloads.filter((u) => typeof u === 'string') : [],
        force: Boolean(f.force),
      });
    }
  }

  // overrides 里的 mod 数量
  const ovPrefix = `${rootPrefix}${overridesDir.replace(/\/+$/, '')}/`;
  const modCount =
    files.filter((f) => /\.jar$/i.test(f.path || '')).length +
    entries.filter((e) => {
      const n = normalizeEntryPath(e.entryName);
      return n.startsWith(`${ovPrefix}mods/`) && /\.jar$/i.test(n);
    }).length;

  const result = {
    format,
    rootPrefix,
    name: manifest.name || path.basename(file).replace(/\.(zip|mrpack)$/i, ''),
    version: manifest.version || '',
    author: manifest.author || (manifest.authors || []).map((a) => a.name).join(', '),
    description: manifest.summary || manifest.description || '',
    mcVersion,
    loader,
    loaderVersion,
    modCount,
    files,
    overridesDir,
    entryCount: entries.length,
  };
  return attachPackIcon(result, zip, entries, {
    roots: [
      rootPrefix,
      rootPrefix + overridesDir,
      rootPrefix + '.minecraft',
      rootPrefix + 'minecraft',
      '', overridesDir, '.minecraft', 'minecraft',
    ],
    explicit: [
      manifest.icon, manifest.logo, manifest.packIcon,
      manifest.launcherMeta && manifest.launcherMeta.icon,
    ],
  });
}

/**
 * 导入整合包。返回 { id, warnings }。
 * @param {string} file zip 路径
 * @param {object} info inspect 的返回
 * @param {object} hooks { onProgress, installVanilla, installLoader }
 */
async function importPack(file, info, hooks = {}) {
  const report = (p) => hooks.onProgress && hooks.onProgress(p);
  const warnings = [];
  const mcDir = settingsLib.ensureGameDir();
  const { zip, entries } = readZip(file);
  const signal = hooks.signal || null;
  const rootPrefix = normalizeRootPrefix(info.rootPrefix);

  const baseName = (info.name || path.basename(file).replace(/\.(zip|mrpack)$/i, '')).replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 48) || '整合包实例';
  // 同名目录若还带导入标记（上次取消/中断），直接复用，已下载的 .part 可以续传
  let instanceId = baseName;
  const resumeDir = safe.safeJoin(path.join(mcDir, 'versions'), instanceId);
  let resuming = false;
  try {
    if (fs.existsSync(path.join(resumeDir, '.swustmcl-importing'))) resuming = true;
    else {
      // 旧版合并 bug 留下的实例（没有 inheritsFrom 也丢了 classpath）按损坏处理，同名导入直接覆盖修复
      const jp = path.join(resumeDir, instanceId + '.json');
      if (fs.existsSync(jp)) {
        const j = JSON.parse(fs.readFileSync(jp, 'utf8'));
        const jvm = JSON.stringify((j.arguments && j.arguments.jvm) || '');
        if (!j.inheritsFrom && !jvm.includes('classpath') && !j.minecraftArguments) resuming = true;
      }
    }
  } catch {}
  if (!resuming) instanceId = versionLib.uniqueInstanceId(mcDir, baseName);
  safe.assertVersionId(instanceId);
  const instanceDir = safe.safeJoin(path.join(mcDir, 'versions'), instanceId);
  const instanceExisted = fs.existsSync(instanceDir);
  const hadImportingMarker = fs.existsSync(path.join(instanceDir, '.swustmcl-importing'));
  await fsp.mkdir(instanceDir, { recursive: true });
  if (hooks.onInstance) hooks.onInstance(instanceId, instanceDir);
  const importingMarker = path.join(instanceDir, '.swustmcl-importing');
  try { fs.writeFileSync(importingMarker, new Date().toISOString(), 'utf8'); } catch {}

  // 取消/失败时回滚这次导入：删除未完成实例目录、本次安装的临时原版底座和部分文件。
  const temporaryBaseIds = new Set();
  const rollbackIncompleteImport = () => {
    try {
      if (!instanceExisted || hadImportingMarker) {
        fs.rmSync(instanceDir, { recursive: true, force: true });
        log.info('已清理未完成的导入实例：' + instanceDir);
      } else {
        try { fs.unlinkSync(importingMarker); } catch {}
      }
    } catch (e) { log.warn('清理未完成导入实例失败：' + e.message); }
    for (const baseId of temporaryBaseIds) {
      try {
        if (!baseId || path.basename(baseId) !== baseId) continue;
        const baseDir = path.join(mcDir, 'versions', baseId);
        if (!fs.existsSync(baseDir)) continue;
        const hasMarker = fs.existsSync(path.join(baseDir, '.swustmcl-import-base'))
          || fs.existsSync(path.join(baseDir, '.swustmcl-prism-base'));
        if (!hasMarker) continue;
        let usedByOthers = false;
        try {
          for (const d of fs.readdirSync(path.join(mcDir, 'versions'))) {
            if (d === baseId || d === instanceId) continue;
            try {
              const j = JSON.parse(fs.readFileSync(path.join(mcDir, 'versions', d, `${d}.json`), 'utf8'));
              if (j.inheritsFrom === baseId) { usedByOthers = true; break; }
            } catch {}
          }
        } catch {}
        if (!usedByOthers) {
          fs.rmSync(baseDir, { recursive: true, force: true });
          log.info('已清理导入临时底座：' + baseId);
        }
      } catch (e) { log.warn('清理导入临时底座失败：' + e.message); }
    }
  };

  try {
  throwIfAborted(signal);

  // ---------- Prism / MultiMC 实例导出（例如 GTNH 官方导入包） ----------
  if (info.format === 'prism') {
    const found = prismpack.detect(zip, entries);
    if (!found) throw new Error('无法解析 Prism/MultiMC 实例元数据（mmc-pack.json / patches）');
    const pkg = found.pkg;
    if (!pkg.mcVersion) throw new Error('Prism/MultiMC 实例包缺少 Minecraft 版本信息');
    const baseDir = path.join(mcDir, 'versions', pkg.mcVersion);
    const baseMarker = path.join(baseDir, '.swustmcl-prism-base');
    let baseManaged = fs.existsSync(baseMarker);
    let needBase = false;
    try {
      const existingBase = versionLib.loadVersionJson(mcDir, pkg.mcVersion);
      if (!fs.existsSync(versionLib.clientJarPath(mcDir, pkg.mcVersion, existingBase))) needBase = true;
    } catch {
      needBase = true;
    }
    if (needBase) {
      temporaryBaseIds.add(pkg.mcVersion);
      // 首次导入时标记临时原版底座；即使安装中断，下次重试完成导入后也能清理掉它。
      if (!baseManaged && !fs.existsSync(baseDir)) {
        try {
          fs.mkdirSync(baseDir, { recursive: true });
          fs.writeFileSync(baseMarker, new Date().toISOString(), 'utf8');
          baseManaged = true;
        } catch {}
      }
      report({ stage: 'base', message: `安装原版 ${pkg.mcVersion}`, percent: 2 });
      if (!hooks.installVanilla) throw new Error('缺少原版安装器，无法安装 Prism/MultiMC 实例');
      const r = await hooks.installVanilla(pkg.mcVersion, (p) => report({ ...p, stage: 'base', percent: Math.min(45, Math.round((p.percent || 0) * 0.45)) }));
      if (!r.ok) throw new Error(`原版底座安装失败：${r.error}`);
      throwIfAborted(signal);
    } else {
      log.info(`底座 ${pkg.mcVersion} 已存在，跳过`);
    }
    const baseMeta = versionLib.loadVersionJson(mcDir, pkg.mcVersion);
    if (!fs.existsSync(versionLib.clientJarPath(mcDir, pkg.mcVersion, baseMeta))) {
      throw new Error(`原版 ${pkg.mcVersion} 客户端 jar 不存在，无法导入 Prism/MultiMC 实例`);
    }
    const src = settingsLib.all().downloadSource === 'mojang' ? 'mojang' : 'bmcl';
    await prismpack.install({
      zip,
      entries,
      pkg,
      instanceId,
      instanceDir,
      mcDir,
      baseMeta,
      downloadSource: src,
      report,
      signal: hooks.signal,
      warnings,
    });
    if (baseManaged) {
      try {
        const vroot = path.join(mcDir, 'versions');
        let usedByOthers = false;
        for (const d of fs.readdirSync(vroot)) {
          if (d === pkg.mcVersion || d === instanceId) continue;
          try {
            const j = JSON.parse(fs.readFileSync(path.join(vroot, d, `${d}.json`), 'utf8'));
            if (j.inheritsFrom === pkg.mcVersion) { usedByOthers = true; break; }
          } catch {}
        }
        if (!usedByOthers) fs.rmSync(baseDir, { recursive: true, force: true });
      } catch {}
    }
    await persistInstancePackMeta(instanceDir, info);
    try { fs.unlinkSync(importingMarker); } catch {}
    report({ stage: 'verify', message: '整合包文件导入完成，正在校验依赖…', percent: 97 });
    log.info(`Prism/MultiMC 实例导入完成：${instanceId}${warnings.length ? `（${warnings.length} 个警告）` : ''}`);
    return { id: instanceId, dir: instanceDir, warnings };
  }

  // ---------- 1. 底座与加载器 ----------
  let needBase = false;
  if (info.mcVersion) {
    needBase = (() => {
      try { versionLib.loadVersionJson(mcDir, info.mcVersion); return false; } catch { return true; }
    })();
    const baseDir = path.join(mcDir, 'versions', info.mcVersion);
    const baseMarker = path.join(baseDir, '.swustmcl-import-base');
    if (needBase) {
      temporaryBaseIds.add(info.mcVersion);
      report({ stage: 'base', message: `安装原版 ${info.mcVersion}`, percent: 2 });
      try {
        fs.mkdirSync(baseDir, { recursive: true });
        fs.writeFileSync(baseMarker, new Date().toISOString(), 'utf8');
      } catch {}
      if (hooks.installVanilla) {
        const r = await hooks.installVanilla(info.mcVersion, (p) => report({ ...p, stage: 'base', percent: Math.min(45, Math.round((p.percent || 0) * 0.45)) }));
        if (!r.ok) throw new Error(`原版底座安装失败：${r.error}`);
      }
      throwIfAborted(signal);
    } else {
      log.info(`底座 ${info.mcVersion} 已存在，跳过`);
    }
    if (info.loader && hooks.installLoader) {
      report({ stage: 'loader', message: `安装 ${info.loader} ${info.loaderVersion}`, percent: 46 });
      await hooks.installLoader(
        info.loader.toLowerCase(), info.mcVersion, info.loaderVersion || 'latest',
        instanceId,
        (p) => report({ ...p, stage: 'loader', percent: 46 + Math.min(24, Math.round((p.percent || 0) * 0.24)) })
      );
      throwIfAborted(signal);
    }
  }
  throwIfAborted(signal);

  // ---------- 1.5 合并底座：一个整合包实例只占一个 versions 目录 ----------
  if (info.mcVersion) {
    try {
      const instJsonPath = path.join(instanceDir, `${instanceId}.json`);
      if (!fs.existsSync(instJsonPath)) {
        throw new Error('加载器安装没有生成实例配置（' + instanceId + '.json），已中止导入');
      }
      const instJson = JSON.parse(fs.readFileSync(instJsonPath, 'utf8'));
      const parentId = instJson.inheritsFrom;
      if (parentId) {
        const merged = versionLib.loadVersionJson(mcDir, parentId); // 已沿继承链合并
        const libKey = (lib) => {
          const parts = String((lib && lib.name) || '').split(':');
          return parts.length >= 2 ? parts[0] + ':' + parts[1] + ':' + (parts[3] || '') : String((lib && lib.name) || '');
        };
        const libs = [];
        const seen = new Set();
        for (const l of [...(merged.libraries || []), ...(instJson.libraries || [])]) {
          const k = libKey(l);
          if (seen.has(k)) {
            const i = libs.findIndex((x) => libKey(x) === k);
            if (i >= 0) libs[i] = l; // 子版本覆盖同坐标库
          } else { seen.add(k); libs.push(l); }
        }
        const args = {
          game: [...((merged.arguments && merged.arguments.game) || []), ...((instJson.arguments && instJson.arguments.game) || [])],
          jvm: [...((merged.arguments && merged.arguments.jvm) || []), ...((instJson.arguments && instJson.arguments.jvm) || [])],
        };
        const out = {
          ...merged,
          ...instJson,
          id: instanceId,
          libraries: libs,
          arguments: args,
        };
        if (!out.minecraftArguments && merged.minecraftArguments) out.minecraftArguments = merged.minecraftArguments;
        delete out.inheritsFrom;
        const instJar = path.join(instanceDir, `${instanceId}.jar`);
        if (!fs.existsSync(instJar)) {
          const parentJar = path.join(mcDir, 'versions', parentId, `${parentId}.jar`);
          if (fs.existsSync(parentJar)) fs.copyFileSync(parentJar, instJar);
        }
        // 父版本是否还被别的实例继承
        let usedByOthers = false;
        try {
          const vroot = path.join(mcDir, 'versions');
          for (const d of fs.readdirSync(vroot)) {
            if (d === parentId || d === instanceId) continue;
            try {
              const j = JSON.parse(fs.readFileSync(path.join(vroot, d, `${d}.json`), 'utf8'));
              if (j.inheritsFrom === parentId) { usedByOthers = true; break; }
            } catch {}
          }
        } catch {}
        fs.writeFileSync(instJsonPath, JSON.stringify(out, null, 2), 'utf8');
        try {
          const metaFile = path.join(instanceDir, 'swustmcl-instance.json');
          const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
          meta.mergedFrom = parentId;
          fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf8');
        } catch {}
        log.info(`已合并底座 ${parentId} → ${instanceId}${usedByOthers ? '（保留底座）' : ''}`);
        // 合并后导入实例已自带完整 JSON/依赖，若底座只是纯原版骨架（仅 json + jar，或旧导入残留）
        // 且没有其它实例继承，则清理掉，避免 versions 下残留一堆依赖目录。
        const parentDir = path.join(mcDir, 'versions', parentId);
        let pureBase = false;
        try {
          const names = fs.readdirSync(parentDir);
          const allowed = new Set([`${parentId}.json`, `${parentId}.jar`, '.swustmcl-import-base', '.swustmcl-prism-base']);
          pureBase = names.length > 0 && names.every((n) => allowed.has(n) || n === 'natives');
        } catch {}
        if (!usedByOthers && pureBase) {
          try {
            fs.rmSync(parentDir, { recursive: true, force: true });
            log.info(`已移除导入临时底座目录：${parentId}`);
          } catch (e) { log.warn('移除底座目录失败：' + e.message); }
        }
      }
    } catch (e) {
      if (/已中止导入/.test(e.message)) throw e;
      log.warn('合并底座失败（不影响启动）：' + e.message);
    }
  }

  // ---------- 2. 解析清单 + 解包 overrides ----------
  const dl = info.files || [];
  const todo = dl.filter((f) => (f.downloads && f.downloads.length) || (hooks.resolveCurseforgeFile && f.projectID));
  let cfResolved = null;
  if (hooks.resolveCurseforgeFiles) {
    const cfItems = todo.filter((f) => f && f.projectID && f.fileID);
    if (cfItems.length) {
      report({ stage: 'resolve', message: `解析 CurseForge 文件信息 0/${cfItems.length} · 0%`, percent: 70, done: 0, total: cfItems.length });
      try {
        cfResolved = await hooks.resolveCurseforgeFiles(cfItems, {
          signal,
          onProgress: (p) => {
            const doneCount = Math.min(cfItems.length, Number(p && p.done) || 0);
            const totalCount = Number(p && p.total) || cfItems.length;
            const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
            report({
              stage: 'resolve',
              message: `解析 CurseForge 文件信息 ${doneCount}/${totalCount} · ${pct}%`,
              percent: 70 + Math.round((doneCount / Math.max(1, totalCount)) * 2),
              done: doneCount,
              total: totalCount,
            });
          },
        });
      } catch (e) {
        if (e && e.aborted) throw e;
        log.warn('CurseForge 批量解析不可用，回退逐文件解析：' + ((e && e.message) || e));
      }
    }
  }
  throwIfAborted(signal);

  const ov = info.overridesDir || (info.format === 'modrinth' ? 'overrides' : info.format === 'curseforge' ? (info.overridesDir || 'overrides') : '');
  const ovDir = safeRelativeDir(ov, '');
  const extractItems = [];
  if (ovDir) {
    const prefix = `${rootPrefix}${ovDir}/`;
    for (const e of entries) {
      if (!e || e.isDirectory) continue;
      const n = normalizeEntryPath(e.entryName);
      if (!n.startsWith(prefix)) continue;
      const rel = n.slice(prefix.length);
      const safeRel = safe.safeEntryName(rel);
      if (!safeRel) continue;
      if (SKIP_TOP.has(safeRel.split('/')[0])) continue; // 启动器数据 / 日志不覆盖
      extractItems.push({ e, safeRel, size: Number(e.header && e.header.size) || 0 });
    }
  } else {
    // raw 格式：根目录即 .minecraft 内容，直接解到实例目录
    for (const e of entries) {
      if (!e || e.isDirectory) continue;
      const n = normalizeEntryPath(e.entryName);
      if (rootPrefix && !n.startsWith(rootPrefix)) continue;
      const rel = rootPrefix ? n.slice(rootPrefix.length) : n;
      if (!rel) continue;
      const safeRel = safe.safeEntryName(rel);
      if (!safeRel) continue;
      if (SKIP_TOP.has(safeRel.split('/')[0])) continue;
      extractItems.push({ e, safeRel, size: Number(e.header && e.header.size) || 0 });
    }
  }
  report({ stage: 'overrides', message: `解包实例文件 0/${extractItems.length} · 0%`, percent: 72, done: 0, total: extractItems.length });
  if (extractItems.length) {
    const totalExtractBytes = extractItems.reduce((sum, item) => sum + item.size, 0);
    const extractMeter = progressUtil.createRateMeter();
    const ensuredDirs = new Map();
    const ensureDir = (dir) => {
      let task = ensuredDirs.get(dir);
      if (!task) {
        task = fsp.mkdir(dir, { recursive: true });
        ensuredDirs.set(dir, task);
        task.catch(() => ensuredDirs.delete(dir));
      }
      return task;
    };
    const extractThreads = Math.max(4, Math.min(16, ((os.cpus() || []).length || 4) * 2));
    let extracted = 0;
    let extractedBytes = 0;
    let lastExtractEmit = 0;
    const emitExtract = (force = false) => {
      const now = Date.now();
      extractMeter.update(extractedBytes, now, force);
      if (!force && now - lastExtractEmit < 120) return;
      lastExtractEmit = now;
      const pct = extractItems.length ? Math.round((extracted / extractItems.length) * 100) : 100;
      report({
        stage: 'overrides',
        message: `解包实例文件 ${extracted}/${extractItems.length} · ${pct}% · ${extractMeter.text()}`,
        percent: 72 + Math.round((extracted / Math.max(1, extractItems.length)) * 6),
        done: extracted,
        total: extractItems.length,
        bytes: extractedBytes,
        totalBytes: totalExtractBytes,
        speed: extractMeter.speed,
        speedText: extractMeter.text(),
      });
    };
    emitExtract(true);
    await net.pool(extractItems, Math.min(extractThreads, extractItems.length), async (item) => {
      throwIfAborted(signal);
      const dest = safe.safeJoin(instanceDir, item.safeRel);
      await ensureDir(path.dirname(dest));
      await fsp.writeFile(dest, item.e.getData());
      extracted += 1;
      extractedBytes += item.size;
      emitExtract();
    });
    emitExtract(true);
    if (ovDir) log.info(`整合包 overrides 解包 ${extracted} 个文件 → ${instanceId}`);
    else log.info(`裸目录整合包解包 ${extracted} 个文件 → ${instanceId}`);
  } else if (ovDir) {
    log.info(`整合包 overrides 解包 0 个文件 → ${instanceId}`);
  }

  // ---------- 3. 下载清单文件（Modrinth / MCBBS 直链；CF 由 hooks 提供） ----------
  const totalFiles = todo.length;
  let done = 0;
  let loadedBytes = 0;
  let lastEmit = 0;
  const fileProgress = new Map(); // rel -> 0..1
  const downloadMeter = progressUtil.createRateMeter();
  const emitProgress = (force = false) => {
    const now = Date.now();
    downloadMeter.update(loadedBytes, now, force);
    if (!force && now - lastEmit < 160) return;
    lastEmit = now;
    let sum = 0;
    for (const v of fileProgress.values()) sum += Math.min(1, v || 0);
    const fraction = totalFiles ? sum / totalFiles : 1;
    const stagePct = totalFiles ? Math.round(fraction * 100) : 100;
    report({
      stage: 'files',
      message: `下载清单文件 ${done}/${totalFiles} · ${stagePct}% · ${downloadMeter.text()} · ${progressUtil.formatBytes(loadedBytes)}`,
      percent: Math.min(97, 78 + Math.round(fraction * 18)),
      done,
      total: totalFiles,
      bytes: loadedBytes,
      speed: downloadMeter.speed,
      speedText: downloadMeter.text(),
    });
  };
  if (totalFiles) {
    emitProgress(true);
    const smallCount = todo.filter((f) => {
      const size = Number(f.size) || 0;
      return !size || size <= 512 * 1024;
    }).length;
    const threads = net.effectiveDownloadConcurrency({
      taskCount: totalFiles,
      smallFileRatio: Math.max(0.7, smallCount / totalFiles),
    });
    await net.pool(todo, threads, async (f) => {
      throwIfAborted(signal);
      let rel = safe.safeEntryName(f.path);
      let cf = null;
      // CurseForge manifest 只有 projectID/fileID，没有文件名：先解析出真实文件名与目标目录
      if (!rel && f.projectID && hooks.resolveCurseforgeFile) {
        const cfKey = `${f.projectID}/${f.fileID}`;
        if (cfResolved) cf = typeof cfResolved.get === 'function' ? cfResolved.get(cfKey) : cfResolved[cfKey];
        if (!cf) {
          try {
            cf = await hooks.resolveCurseforgeFile(f.projectID, f.fileID);
          } catch (e) {
            if (e && e.aborted) throw e;
            warnings.push(`CurseForge ${f.projectID}/${f.fileID}：${e.message}`);
            fileProgress.set(`${f.projectID}/${f.fileID}`, 1);
            emitProgress();
            return;
          }
        }
        const sub = (cf && (cf.dir === 'shaderpacks' || cf.dir === 'resourcepacks')) ? cf.dir : 'mods';
        rel = cf && cf.fileName ? sub + '/' + cf.fileName : '';
      }
      if (!rel) {
        fileProgress.set(`missing:${f.projectID || ''}/${f.fileID || ''}`, 1);
        emitProgress();
        return;
      }
      const dest = safe.safeJoin(instanceDir, rel);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const size = Number((cf && cf.size) || f.size) || 0;
      let got = 0;
      const onBytes = (n) => {
        const prev = got;
        if (n > 0) got += n;
        else got = Math.max(0, got + n);
        if (size > 0) got = Math.min(size, got);
        loadedBytes += Math.max(0, got - prev);
        if (size > 0) fileProgress.set(rel, Math.min(1, got / size));
        else if (n > 0) fileProgress.set(rel, Math.min(0.95, (fileProgress.get(rel) || 0) + 0.05));
        emitProgress();
      };
      try {
        if (cf) {
          await netDownloadFirst(cf.urls || [], dest, cf.hashes || {}, cf.size || 0, signal, onBytes);
        } else if (f.downloads && f.downloads.length) {
          await netDownloadFirst(f.downloads || [], dest, f.hashes || {}, f.size || 0, signal, onBytes);
        }
      } catch (e) {
        if (e && e.aborted) throw e;
        warnings.push(`${path.basename(rel)}：${e.message}`);
        fileProgress.set(rel, 1);
        emitProgress();
        return;
      }
      if (size > 0 && got < size) loadedBytes += size - got;
      done += 1;
      fileProgress.set(rel, 1);
      emitProgress();
    });
    emitProgress(true);
  }

  throwIfAborted(signal);
  try { fs.unlinkSync(importingMarker); } catch {}
  report({ stage: 'verify', message: '整合包文件导入完成，正在校验依赖…', percent: 97 });
  await persistInstancePackMeta(instanceDir, info);
  log.info(`整合包导入完成：${instanceId}${warnings.length ? `（${warnings.length} 个警告）` : ''}`);
  return { id: instanceId, dir: instanceDir, warnings };
  } catch (e) {
    rollbackIncompleteImport();
    throw e;
  }
}

/** 依次尝试多个下载地址（镜像竞速在上层已由 net.download 处理） */
async function netDownloadFirst(urls, dest, hashes, size, signal, onBytes) {
  const errors = [];
  for (const url of urls) {
    try {
      if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
      const big = (size || 0) > 4 * 1024 * 1024;
      await require('./net')[big ? 'downloadLarge' : 'download'](url, dest, {
        expectedSize: size || 0,
        expectedSha1: (hashes && hashes.sha1) || '',
        expectedSha256: (hashes && hashes.sha256) || '',
        expectZip: /\.jar$/i.test(dest),
        retries: 1,
        timeout: 12000,
        idleTimeout: 8000,
        signal,
        onBytes,
      });
      return;
    } catch (e) {
      if (e && e.aborted) throw e;
      errors.push(e.message);
    }
  }
  throw new Error(errors.join('；') || '无可用下载地址');
}

// ---------------------------------------------------------------- 导出
const EXPORT_CATEGORIES = {
  mods: { paths: ['mods'], default: true },
  modConfig: {
    paths: ['config', 'defaultconfigs', 'kubejs', 'scripts', 'patchouli_books', 'local', 'ftbquests', 'quests', 'betterquesting', 'openloader', 'global_packs', 'datapacks'],
    default: true,
  },
  bodySettings: { paths: ['options.txt'], default: true },
  personal: { paths: ['command_history.txt', 'usercache.json', 'hotbar.nbt'], default: false },
  maps: { paths: ['XaeroWorldMap', 'journeymap', 'mapping', 'xaero'], default: false },
  screenshots: { paths: ['screenshots'], default: false },
  servers: { paths: ['servers.dat'], default: false },
  resources: { paths: ['resourcepacks', 'shaderpacks'], default: false },
};

function exportPaths(options = {}) {
  const out = [];
  for (const [key, def] of Object.entries(EXPORT_CATEGORIES)) {
    const on = options[key] === undefined ? def.default : Boolean(options[key]);
    if (on) out.push(...def.paths);
  }
  // 去重并保持顺序
  return [...new Set(out)];
}

/** 解析 PCL 导出配置（export_config_*.txt）：路径清单 + ! 排除规则 */
function parseExportConfig(text) {
  const meta = {};
  const includes = [];
  const excludes = [];
  let inList = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^=+$/.test(line)) { inList = true; continue; }
    if (!inList) {
      const i = line.indexOf(':');
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      continue;
    }
    if (line.startsWith('!')) excludes.push(line.slice(1).trim());
    else includes.push(line.trim());
  }
  return { meta, includes, excludes };
}

function normExportPattern(p) {
  const bs = String.fromCharCode(92);
  return String(p || '').split(bs).join('/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function globToRe(glob) {
  const bs = String.fromCharCode(92);
  return glob.split('*').map((part) => {
    return part.split('').map((ch) => {
      if (ch === '?') return '.';
      if ('^$+()[]{}|.'.includes(ch)) return bs + ch;
      return ch;
    }).join('');
  }).join('[^/]*');
}

function includeMatches(file, pattern) {
  const p = normExportPattern(pattern);
  if (!p) return false;
  if (p.includes('*')) {
    try { return new RegExp('^' + globToRe(p) + '($|/)').test(file); } catch { return false; }
  }
  return file === p || file.startsWith(p + '/');
}

function excludeMatches(file, pattern) {
  const raw = String(pattern || '').trim();
  const dir = /\/$/.test(raw);
  const p = normExportPattern(raw);
  if (!p) return false;
  if (p.includes('*')) {
    try { return new RegExp('^' + globToRe(p) + (dir ? '($|/)' : '$')).test(file); } catch { return false; }
  }
  return file === p || (dir && file.startsWith(p + '/'));
}

function collectAllFiles(dir) {
  const out = [];
  const walk = (d, rel, depth) => {
    if (depth > 12) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, r, depth + 1);
      else if (e.isFile()) {
        try { out.push({ path: r, size: fs.statSync(abs).size }); } catch {}
      }
    }
  };
  walk(dir, '', 0);
  return out;
}


/**
 * 生成导出计划：列出会被打包的文件与体积，让用户确认。
 * @returns {{files:[{path,size}], totalBytes, loader, loaderVersion, mcVersion}}
 */
function exportPlan(mcDir, instanceId, dirOverride, options = {}) {
  safe.assertVersionId(instanceId);
  // dirOverride：跨目录实例（PCL/HMCL 隔离实例不在主 mcDir 下），同样在 versions/ 层
  const dir = dirOverride
    ? safe.safeJoin(path.join(String(dirOverride), 'versions'), instanceId)
    : safe.safeJoin(path.join(mcDir, 'versions'), instanceId);
  const files = [];
  let meta = null;
  try {
    meta = versionLib.loadVersionJson(mcDir, instanceId);
  } catch {}

  const add = (rel, abs) => {
    try {
      const st = fs.statSync(abs);
      if (st.isFile()) files.push({ path: rel, size: st.size });
    } catch {}
  };

  const custom = options.config && Array.isArray(options.config.includes) && options.config.includes.length ? options.config : null;
  if (custom) {
    const inc = custom.includes.map(normExportPattern).filter(Boolean);
    const exc = (custom.excludes || []).map(normExportPattern).filter(Boolean);
    for (const f of collectAllFiles(dir)) {
      if (!inc.some((p) => includeMatches(f.path, p))) continue;
      if (exc.some((p) => excludeMatches(f.path, p))) continue;
      files.push(f);
    }
  } else {
    for (const name of exportPaths(options)) {
      const abs = path.join(dir, name);
      if (!fs.existsSync(abs)) continue;
      const st = fs.statSync(abs);
      if (st.isFile()) add(name, abs);
      else walkCollect(abs, name, files, add, 0);
    }
  }

  let loader = '', loaderVersion = '', mcVersion = '';
  if (meta) {
    mcVersion = versionLib.guessMcVersion(instanceId, meta);
    if (!mcVersion) {
      try { mcVersion = JSON.parse(fs.readFileSync(path.join(dir, 'swustmcl-instance.json'), 'utf8')).mergedFrom || ''; } catch {}
    }
    // PCL / HMCL 隔离实例：版本号在 PCL/Setup.ini 的 VersionVanillaName
    if (!mcVersion) mcVersion = versionLib.pclMcVersion(dir);
    const l = versionLib.loaderOf(instanceId, meta);
    if (l !== '原版') {
      loader = l.toLowerCase();
      const m = String(instanceId).match(/-([\d][^-]*?)(?:-1\.\d+)?$/) || String(instanceId).match(new RegExp(`${escapeRe(mcVersion)}$`));
      loaderVersion = m ? m[1] : '';
      if (loader === 'fabric' || loader === 'quilt') {
        const lm = String(instanceId).match(/^(?:fabric|quilt)-loader-([\d.]+)-/i);
        if (lm) loaderVersion = lm[1];
        if (!loaderVersion) {
          for (const lib of meta.libraries || []) {
            const parts = String((lib && lib.name) || '').split(':');
            if (parts.length >= 3 && /^(?:net\.fabricmc|org\.quiltmc)$/i.test(parts[0]) && /^(?:fabric|quilt)-loader$/i.test(parts[1])) {
              loaderVersion = parts[2];
              break;
            }
          }
        }
      }
      // Forge/NeoForge 的版本通常在库坐标里：net.minecraftforge:forge:1.20.1-47.3.0
      if (!loaderVersion && (loader === 'forge' || loader === 'neoforge')) {
        for (const lib of meta.libraries || []) {
          const parts = String((lib && lib.name) || '').split(':');
          if (parts.length < 3) continue;
          const group = parts[0];
          const ver = parts[2];
          if (!/^(?:net\.minecraftforge|net\.neoforged)$/i.test(group)) continue;
          if (!/-/.test(ver)) {
            if (loader === 'neoforge') { loaderVersion = ver; break; }
            continue;
          }
          if (mcVersion && !ver.startsWith(mcVersion + '-') && loader !== 'neoforge') continue;
          loaderVersion = ver.slice(ver.indexOf('-') + 1);
          break;
        }
      }
    }
  }

  const questFiles = files.filter((f) => /(^|\/)(config|defaultconfigs)\/ftbquests\/|(^|\/)(ftbquests|quests|betterquesting)\/|(^|\/)patchouli_books\//i.test(f.path)).length;
  return {
    id: instanceId,
    dir, // 实例实际所在目录（跨目录实例也正确）
    packName: String(options.packName || (custom && custom.meta && custom.meta.Name) || instanceId),
    packVersion: String(options.packVersion || (custom && custom.meta && custom.meta.Version) || '1.0.0'),
    options,
    questFiles,
    files,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    loader,
    loaderVersion,
    mcVersion,
  };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function walkCollect(dir, rel, files, add, depth) {
  if (depth > 8) return;
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) walkCollect(path.join(dir, e.name), r, files, add, depth + 1);
    else add(r, path.join(dir, e.name));
  }
}

/** 导出为 Modrinth 格式 zip（modrinth.index.json + overrides/） */
async function exportPack(mcDir, instanceId, destZip, onProgress, dirOverride, format = 'mrpack', options = {}) {
  const plan = exportPlan(mcDir, instanceId, dirOverride, options);
  const zip = new AdmZip();

  if (format === 'pcl') {
    // PCL / HMCL / YMCL 都能识别的 CurseForge 结构：
    // manifest.json 提供 MC 与加载器版本，内容全部放在 overrides/，不包含启动器程序
    const loaderId = plan.loader && plan.loaderVersion ? `${plan.loader}-${plan.loaderVersion}` : '';
    const manifest = {
      manifestType: 'minecraftModpack',
      manifestVersion: 1,
      name: plan.packName,
      version: plan.packVersion,
      author: 'STMCL',
      description: `由 STMCL 导出${plan.questFiles ? `，含 ${plan.questFiles} 个任务书文件` : ''}`,
      minecraft: {
        version: plan.mcVersion || '',
        modLoaders: loaderId ? [{ id: loaderId, primary: true }] : [],
      },
      files: [],
      overrides: 'overrides',
    };
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
    zip.addFile('stmcl-pack.json', Buffer.from(JSON.stringify({
      format: 'stmcl-pcl',
      name: plan.packName,
      packVersion: plan.packVersion,
      minecraft: plan.mcVersion || '',
      loader: plan.loader || '',
      loaderVersion: plan.loaderVersion || '',
      questFiles: plan.questFiles,
      createdAt: new Date().toISOString(),
    }, null, 2), 'utf8'));
    if (plan.mcVersion) {
      const loaderKey = plan.loader === 'fabric' ? 'VersionFabric'
        : plan.loader === 'quilt' ? 'VersionQuilt'
          : plan.loader === 'forge' ? 'VersionForge'
            : plan.loader === 'neoforge' ? 'VersionNeoForge' : '';
      const lines = [
        'VersionVanillaName:' + plan.mcVersion,
        plan.loaderVersion && loaderKey ? `${loaderKey}:${plan.loaderVersion}` : '',
        `Info:正式版 ${plan.mcVersion}${plan.loader ? ', ' + plan.loader + ' ' + (plan.loaderVersion || '') : ''}`,
        'VersionArgumentIndieV2:True',
        'VersionArgumentIndie:1',
      ].filter(Boolean);
      zip.addFile('overrides/PCL/Setup.ini', Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'));
    }
    const total = plan.files.length;
    let done = 0;
    for (const f of plan.files) {
      const abs = path.join(plan.dir || path.join(mcDir, 'versions', instanceId), f.path);
      const relDir = path.dirname(f.path);
      try { zip.addLocalFile(abs, relDir === '.' ? 'overrides' : 'overrides/' + relDir, path.basename(f.path)); } catch {}
      done += 1;
      if (onProgress && (done % 20 === 0 || done === total)) {
        onProgress({ done, total, percent: Math.round((done / Math.max(1, total)) * 100) });
      }
    }
    await fsp.writeFile(destZip, zip.toBuffer());
    return { file: destZip, count: total, bytes: plan.totalBytes, format };
  }

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: plan.packVersion || instanceId,
    name: plan.packName,
    summary: `由 STMCL 导出${plan.questFiles ? ` · 含 ${plan.questFiles} 个任务书文件` : ''}`,
    // 所有选中内容都放在 overrides/ 里；files 留空避免第三方启动器去请求空 downloads
    files: [],
    dependencies: {
      ...(plan.mcVersion ? { minecraft: plan.mcVersion } : {}),
      ...(plan.loader === 'fabric' ? { 'fabric-loader': plan.loaderVersion || 'latest' } : {}),
      ...(plan.loader === 'quilt' ? { 'quilt-loader': plan.loaderVersion || 'latest' } : {}),
      ...(plan.loader === 'forge' ? { forge: plan.loaderVersion || '' } : {}),
      ...(plan.loader === 'neoforge' ? { neoforge: plan.loaderVersion || '' } : {}),
    },
  };
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf8'));

  const total = plan.files.length;
  let done = 0;
  for (const f of plan.files) {
    const abs = path.join(plan.dir || path.join(mcDir, 'versions', instanceId), f.path);
    try {
      zip.addLocalFile(abs, `overrides/${path.dirname(f.path)}`.replace(/\/+$/, ''), path.basename(f.path));
    } catch {}
    done += 1;
    if (onProgress && (done % 20 === 0 || done === total)) {
      onProgress({ done, total, percent: Math.round((done / Math.max(1, total)) * 100) });
    }
  }

  await fsp.writeFile(destZip, zip.toBuffer());
  return { file: destZip, count: total, bytes: plan.totalBytes };
}

module.exports = { inspect, importPack, exportPlan, exportPack, parseExportConfig, persistInstancePackMeta };
