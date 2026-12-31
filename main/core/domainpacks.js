'use strict';
/**
 * 站点型域整合包：扫描隔离实例、清单差异、分片上传、安装/更新。
 *
 * 站点只保存按 SHA-256 去重的文件块（blob）；每次发布保存完整文件清单。
 * 同一实例再次发布时，启动器与服务端清单比对，只上传缺失的文件块；
 * 移动文件复用已有 blob，删除文件只改清单。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const net = require('./net');
const safe = require('./safe');
const settingsLib = require('./settings');
const versions = require('./versions');
const dirs = require('./dirs');
const domains = require('./domains');
const installLib = require('./install');
const loaders = require('./loaders');
const modpack = require('./modpack');
const log = require('./log');
const progressUtil = require('./progress');

const API_PREFIX = '/api/plugins/launcher-domain';
const MARKER = '.swustmcl-pack.json';
const CHUNK = 8 * 1024 * 1024;
const MAX_FILES = 50_000;
const MAX_FILE = 2 * 1024 * 1024 * 1024;
const MAX_TOTAL = 20 * 1024 * 1024 * 1024;
const BATCH_BLOB_MAX_BYTES = 4 * 1024 * 1024;
const BATCH_BLOB_MAX_FILES = 300;
const BATCH_BLOB_MAX_FILE_SIZE = 512 * 1024;

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return Math.round(bytes) + ' B';
}

const SKIP_DIRS = new Set([
  'logs', 'crash-reports', 'saves', 'screenshots', 'backups', 'downloads',
  'natives', '.git', '.mixin.out', 'pcl', '.cache', 'cache', 'debug', 'dumps', 'processedmods',
]);
const SKIP_FILES = new Set([
  'options.txt', 'optionsof.txt', 'optionsshaders.txt', 'usercache.json', 'launcher_profiles.json',
  'swustmcl-instance.json', MARKER,
]);

// MineKUmusic 会把网易云/QQ 音乐的登录凭据写进实例目录；这类文件绝不能进入整合包。
// 除已知文件名外，再按关键词拦截未来可能新增的 cookie/session/token 文件。
const PRIVATE_PACK_PATTERNS = [
  /^config\/dangomusic\/(?:qq_session\.json|netease_cookie\.txt)$/i,
  /^config\/dangomusic\/[^/]*(?:cookie|session|token|account|login)[^/]*\.(?:json|txt|properties|ya?ml)$/i,
];

function isPrivatePackFile(rel) {
  const value = String(rel || '').replace(/\\/g, '/');
  return PRIVATE_PACK_PATTERNS.some((pattern) => pattern.test(value));
}

function domainById(id) {
  if (!id) return domains.active();
  return domains.find(String(id));
}

function requireSiteDomain(domain) {
  if (!domain || domain.personal) throw new Error('请先切换到站点型域');
  if (!domain.url) throw new Error('域地址为空，请刷新域清单');
  return domain;
}

function apiBase(domain) {
  return `${String(domain.url).replace(/\/+$/, '')}${API_PREFIX}`;
}

function tokenMap() {
  try {
    const value = settingsLib.getSecret('domainPublishTokens');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function publishToken(domainId) {
  return String(tokenMap()[domainId] || '');
}

function setPublishToken(domainId, token) {
  const all = { ...tokenMap() };
  const value = String(token || '').trim();
  if (value) all[domainId] = value;
  else delete all[domainId];
  settingsLib.setSecret('domainPublishTokens', all);
  return Boolean(value);
}

function abortedUpload() {
  const error = new Error('已取消上传');
  error.aborted = true;
  error.noRetry = true;
  return error;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortedUpload();
}

function abortableDelay(ms, signal) {
  if (!signal) return net.sleep(ms);
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortedUpload());
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(abortedUpload());
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function signalWithTimeout(timeout, signal) {
  const timeoutSignal = AbortSignal.timeout(timeout);
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeoutSignal, signal]);
  const controller = new AbortController();
  const abort = (source) => {
    if (!controller.signal.aborted) controller.abort(source && source.reason);
  };
  if (signal.aborted) abort(signal);
  else signal.addEventListener('abort', () => abort(signal), { once: true });
  timeoutSignal.addEventListener('abort', () => abort(timeoutSignal), { once: true });
  return controller.signal;
}

async function siteFetch(domain, pathname, { method = 'GET', token = '', body, timeout = 60000, signal } = {}) {
  throwIfAborted(signal);
  const headers = { Accept: 'application/json' };
  if (token) headers['X-SWUSTMCL-Publish-Token'] = token;
  let payload;
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      headers['Content-Type'] = 'application/octet-stream';
      payload = body;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  let response;
  try {
    response = await fetch(`${apiBase(domain)}${pathname}`, {
      method,
      headers,
      body: payload,
      signal: signalWithTimeout(timeout, signal),
    });
  } catch (e) {
    if (signal && signal.aborted) throw abortedUpload();
    throw new Error(`连接皮肤站失败：${e.message}`);
  }
  throwIfAborted(signal);
  let text;
  try {
    text = await response.text();
  } catch (e) {
    if (signal && signal.aborted) throw abortedUpload();
    throw new Error(`读取皮肤站响应失败：${e.message}`);
  }
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!response.ok) {
    const message = data && data.error && data.error.message;
    throw new Error(message || `皮肤站返回 HTTP ${response.status}`);
  }
  if (data && data.ok === true && Object.prototype.hasOwnProperty.call(data, 'data')) return data.data;
  return data;
}

function loaderVersionOf(meta) {
  const names = ((meta && meta.libraries) || []).map((lib) => String((lib && lib.name) || ''));
  const pick = (prefix) => {
    const hit = names.find((name) => name.startsWith(prefix));
    return hit ? hit.slice(prefix.length).split(':')[0] : '';
  };
  return pick('net.neoforged:neoforge:')
    || pick('net.minecraftforge:forge:')
    || pick('net.fabricmc:fabric-loader:')
    || pick('org.quiltmc:quilt-loader:')
    || '';
}

async function collectFiles(instanceDir, instanceId, extraFiles = []) {
  const files = [];
  let total = 0;

  async function walk(current, relBase) {
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
        if (SKIP_DIRS.has(lowerName) || lowerName.includes('natives')) continue;
        await walk(path.join(current, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SKIP_FILES.has(entry.name)
        || isPrivatePackFile(rel)
        || /\.(log(\.\d+)?|lck|tmp)$/i.test(entry.name)
        || /\.swustmcl-download(?:\.part)?$/i.test(entry.name)
        || /^(hs_err_pid|replay_pid)/i.test(entry.name)) continue;
      if (!relBase && (entry.name === `${instanceId}.json` || entry.name === `${instanceId}.jar`)) continue;
      const full = path.join(current, entry.name);
      let stat;
      try { stat = await fsp.stat(full); } catch { continue; }
      if (stat.size > MAX_FILE) throw new Error(`文件过大：${rel}`);
      total += stat.size;
      if (total > MAX_TOTAL) throw new Error('实例体积超过 20 GB 上限');
      files.push({ path: rel, file: full, size: stat.size });
      if (files.length > MAX_FILES) throw new Error('文件数量超过 50000 上限');
    }
  }

  await walk(instanceDir, '');
  // Prism 的 MMC-hint: local / 无下载地址的依赖库保存在共享 libraries 目录，
  // 不在实例目录内；发布时必须一并收入整合包，否则其他玩家无法补全该文件。
  const seenPaths = new Set(files.map((item) => item.path));
  for (const extra of Array.isArray(extraFiles) ? extraFiles : []) {
    if (!extra || !extra.path || !extra.file || seenPaths.has(extra.path)) continue;
    let stat;
    try { stat = await fsp.stat(extra.file); } catch { continue; }
    if (!stat.isFile() || stat.size > MAX_FILE) continue;
    total += stat.size;
    if (total > MAX_TOTAL) throw new Error('实例体积超过 20 GB 上限');
    seenPaths.add(extra.path);
    files.push({ path: extra.path, file: extra.file, size: stat.size });
    if (files.length > MAX_FILES) throw new Error('文件数量超过 50000 上限');
  }
  const out = new Array(files.length);
  let cursor = 0;
  const workers = new Array(Math.min(16, files.length || 1)).fill(0).map(async () => {
    for (;;) {
      const index = cursor++;
      const item = files[index];
      if (!item) return;
      out[index] = { path: item.path, hash: await net.sha256File(item.file), size: item.size, file: item.file };
    }
  });
  await Promise.all(workers);
  out.sort((a, b) => a.path.localeCompare(b.path));
  return { files: out, totalSize: total };
}

/** 旧格式（PCL / Fabric）library 没有 downloads.artifact，只能按 Maven 坐标推导共享 libraries 路径。 */
function mavenRelFromName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const [coord, extRaw] = raw.split('@');
  const parts = coord.split(':');
  if (parts.length < 3) return '';
  const [group, artifact, version, ...rest] = parts;
  if (!group || !artifact || !version) return '';
  const classifier = rest.filter(Boolean).join('-');
  const ext = String(extRaw || 'jar').replace(/[^a-z0-9]/gi, '') || 'jar';
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  const rel = `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
  if (!rel.split('/').every((part) => part && part !== '.' && part !== '..')) return '';
  return rel;
}

function collectLocalLibraryFiles(mcDir, meta) {
  const libRoot = path.join(versions.resourceDirOf(mcDir), 'libraries');
  const out = [];
  const seen = new Set();
  for (const lib of (meta && Array.isArray(meta.libraries) ? meta.libraries : [])) {
    const hint = String((lib && lib['MMC-hint']) || '').toLowerCase();
    const art = lib && lib.downloads && lib.downloads.artifact;
    let rel = '';
    let local = false;
    if (art && art.path) {
      rel = String(art.path).replace(/\\/g, '/').replace(/^\/+/, '');
      local = hint === 'local' || !art.url;
    } else if (lib && lib.name) {
      // PCL / Fabric 旧格式只记录 name：共享 libraries 中已经存在该依赖时也纳入可发布文件。
      rel = mavenRelFromName(lib.name);
      local = Boolean(rel);
    }
    if (!local || !rel) continue;
    if (rel.split('/').some((part) => !part || part === '..' || part === '.')) continue;
    const packPath = `libraries/${rel}`;
    if (seen.has(packPath)) continue;
    let full;
    try { full = safe.safeJoin(libRoot, rel); } catch { continue; }
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    seen.add(packPath);
    out.push({ path: packPath, file: full, size: stat.size });
  }
  // NeoForge 的 client / universal / srg / extra 是安装器生成、FML 从 libraries 目录直接读取的本地库，
  // 版本 JSON 不会列出来；发布时必须一起收集，否则别人下载整合包后 FML 找不到 neoforge/minecraft 本体。
  for (const extra of versions.neoForgeLocalLibraries(meta)) {
    const packPath = `libraries/${extra.rel}`;
    if (seen.has(packPath)) continue;
    let full;
    try { full = safe.safeJoin(libRoot, extra.rel); } catch { continue; }
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile() || !stat.size) continue;
    seen.add(packPath);
    out.push({ path: packPath, file: full, size: stat.size });
  }
  return out;
}

/** 将整合包内携带的本地依赖库从实例目录复制到共享 libraries，供体检与启动使用。 */
async function materializeLocalLibraries(mcDir, instanceDir, versionJson) {
  const libRoot = path.join(versions.resourceDirOf(mcDir), 'libraries');
  let copied = 0;
  for (const lib of (versionJson && Array.isArray(versionJson.libraries) ? versionJson.libraries : [])) {
    const art = lib && lib.downloads && lib.downloads.artifact;
    if (!art || !art.path) continue;
    const local = String(lib['MMC-hint'] || '').toLowerCase() === 'local' || !art.url;
    if (!local) continue;
    const rel = String(art.path).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.split('/').some((part) => !part || part === '..' || part === '.')) continue;
    let src;
    let dest;
    try {
      src = safe.safeJoin(instanceDir, 'libraries', rel);
      dest = safe.safeJoin(libRoot, rel);
    } catch {
      continue;
    }
    let srcStat;
    try { srcStat = await fsp.stat(src); } catch { continue; }
    if (!srcStat.isFile()) continue;
    let need = true;
    try {
      const destStat = await fsp.stat(dest);
      need = destStat.size !== srcStat.size;
    } catch {
      need = true;
    }
    if (!need) continue;
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(src, dest);
    copied += 1;
  }
  // NeoForge 本地生成库（client / universal / srg / extra）不写在 versionJson.libraries 里，
  // 但 FML 会从共享 libraries 按固定 Maven 路径直接读取；整合包内携带时复制过去。
  for (const extra of versions.neoForgeLocalLibraries(versionJson)) {
    const rel = extra.rel;
    let src;
    let dest;
    try {
      src = safe.safeJoin(instanceDir, 'libraries', rel);
      dest = safe.safeJoin(libRoot, rel);
    } catch {
      continue;
    }
    let srcStat;
    try { srcStat = await fsp.stat(src); } catch { continue; }
    if (!srcStat.isFile() || !srcStat.size) continue;
    let need = true;
    try {
      const destStat = await fsp.stat(dest);
      need = destStat.size !== srcStat.size;
    } catch {
      need = true;
    }
    if (!need) continue;
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(src, dest);
    copied += 1;
  }
  return copied;
}

async function scanInstance(dir, instanceId) {
  const mcDir = String(dir || '');
  const id = safe.assertVersionId(String(instanceId || ''), '实例名');
  const instanceDir = versions.instanceDir(mcDir, id);
  if (!fs.existsSync(instanceDir)) throw new Error('实例目录不存在');
  if (!dirs.isIsolatedInstance(instanceDir)) {
    throw new Error('只允许发布版本隔离实例：请先在实例设置中开启版本隔离，或复制为隔离实例');
  }
  const meta = versions.loadVersionJson(mcDir, id);
  const merged = JSON.parse(JSON.stringify(meta));
  merged.id = id;
  delete merged.inheritsFrom;
  const { files, totalSize } = await collectFiles(instanceDir, id, collectLocalLibraryFiles(mcDir, meta));
  let originalId = id;
  try {
    const rawJson = versions.readJson(path.join(instanceDir, `${id}.json`));
    if (rawJson && rawJson.id) originalId = rawJson.id;
  } catch {}
  let instanceMeta = {};
  try { instanceMeta = JSON.parse(fs.readFileSync(path.join(instanceDir, 'swustmcl-instance.json'), 'utf8')) || {}; } catch {}
  const displayName = instanceMeta.displayName || '';
  const icon = versions.packIconDataUrl(instanceDir, instanceMeta) || '';
  return {
    files,
    totalSize,
    instance: {
      id,
      name: displayName || id,
      mcVersion: versions.guessMcVersion(originalId, meta) || versions.guessMcVersion(id, meta) || '',
      loader: versions.loaderOf(id, meta),
      loaderVersion: loaderVersionOf(meta),
      javaMajor: (meta.javaVersion && meta.javaVersion.majorVersion) || 8,
      icon,
      versionJson: merged,
    },
  };
}

function normalizeMarker(raw) {
  const marker = raw && typeof raw === 'object' ? { ...raw } : {};
  const packs = [];
  if (Array.isArray(marker.packs)) {
    for (const entry of marker.packs) {
      if (!entry || !entry.packId || !entry.serverId) continue;
      packs.push({
        packId: String(entry.packId),
        packName: String(entry.packName || ''),
        domainId: String(entry.domainId || marker.domainId || ''),
        serverId: String(entry.serverId),
        version: Number(entry.version) || 0,
        policy: entry.policy === 'required' ? 'required' : 'optional',
        minJava: Number(entry.minJava) || 0,
        origin: entry.origin === 'publish' ? 'publish' : 'install',
      });
    }
  }
  // 旧格式：一个实例只记录一个 pack
  if (marker.packId && marker.serverId && !packs.some((entry) => entry.packId === marker.packId)) {
    packs.push({
      packId: String(marker.packId),
      packName: String(marker.packName || ''),
      domainId: String(marker.domainId || ''),
      serverId: String(marker.serverId),
      version: Number(marker.version) || 0,
      policy: marker.policy === 'required' ? 'required' : 'optional',
      minJava: Number(marker.minJava) || 0,
      // 旧标记没有 origin：按已安装处理，避免老用户重新下载整包。
      origin: marker.origin === 'publish' ? 'publish' : 'install',
    });
  }
  marker.packs = packs;
  marker.activePackId = String(marker.activePackId || marker.packId || '');
  marker.activeVersion = Number(marker.activeVersion || marker.version) || 0;
  return marker;
}

function markerPacks(marker) {
  return normalizeMarker(marker).packs;
}

function markerPack(marker, domainId, serverId) {
  return markerPacks(marker).find(
    (entry) => entry.domainId === String(domainId || '') && entry.serverId === String(serverId || '')
  ) || null;
}

function markerActive(marker) {
  const normalized = normalizeMarker(marker);
  return {
    packId: normalized.activePackId,
    version: normalized.activeVersion,
  };
}

function readMarker(instanceDir) {
  try {
    return normalizeMarker(JSON.parse(fs.readFileSync(path.join(instanceDir, MARKER), 'utf8')));
  } catch {
    return normalizeMarker({});
  }
}

function writeMarker(instanceDir, marker) {
  const normalized = normalizeMarker(marker);
  delete normalized.packId;
  delete normalized.serverId;
  delete normalized.version;
  delete normalized.policy;
  delete normalized.minJava;
  fs.writeFileSync(path.join(instanceDir, MARKER), JSON.stringify(normalized, null, 2), 'utf8');
}

async function uploadBlob(domain, token, hash, file, size, onBytes, signal) {
  throwIfAborted(signal);
  const handle = await fsp.open(file, 'r');
  let offset = 0;
  let resets = 0;
  try {
    while (offset < size) {
      throwIfAborted(signal);
      const length = Math.min(CHUNK, size - offset);
      const buffer = Buffer.allocUnsafe(length);
      const read = await handle.read(buffer, 0, length, offset);
      if (read.bytesRead !== length) throw new Error('读取本地文件失败');
      let advance = false;
      let reset = false;
      for (let attempt = 0; attempt < 3 && !advance; attempt += 1) {
        throwIfAborted(signal);
        try {
          const result = await siteFetch(
            domain,
            `/admin/pack/blob?hash=${hash}&offset=${offset}&total=${size}`,
            { method: 'PUT', token, body: buffer, timeout: 120000, signal }
          );
          if (result && result.done) {
            if (onBytes) onBytes(Math.max(0, size - offset));
            return;
          }
          offset += length;
          if (onBytes) onBytes(length);
          advance = true;
        } catch (e) {
          if ((signal && signal.aborted) || (e && e.aborted)) throw abortedUpload();
          if (attempt >= 2) throw e;
          if (/不连续|重新上传|校验失败/.test(String((e && e.message) || e))) {
            // 不能把当前分片直接按 offset=0 重发（内容与位置会错位）；
            // 跳出内层重试，回到外层从文件头重新读取正确分片。
            reset = true;
            break;
          }
          await abortableDelay(500 * (attempt + 1), signal);
        }
      }
      throwIfAborted(signal);
      if (reset) {
        resets += 1;
        if (resets > 6) throw new Error('上传分片多次不连续，请稍后重试');
        offset = 0;
        continue;
      }
      if (!advance) throw new Error('上传分片失败，请重试');
    }
  } finally {
    await handle.close();
  }
}

/**
 * 批量上传小文件块：一次 HTTP 请求携带多个文件，格式：
 *   "SMBL" + uint32(count) + 重复 [64 字节 SHA-256 十六进制 + uint32(size) + 文件内容]
 * 旧版皮肤站插件没有该接口时由上层回退逐文件上传。
 */
async function uploadBlobBatch(domain, token, items, signal) {
  if (!items.length) return;
  throwIfAborted(signal);
  const header = Buffer.alloc(8);
  header.write('SMBL', 0, 'ascii');
  header.writeUInt32BE(items.length, 4);
  const parts = [header];
  for (const item of items) {
    throwIfAborted(signal);
    if (!/^[0-9a-f]{64}$/.test(item.hash)) throw new Error('批量上传哈希不合法');
    const data = await fsp.readFile(item.file);
    if (data.length !== Number(item.size)) throw new Error(`文件已变化，请重新发布：${item.path || item.hash}`);
    const meta = Buffer.alloc(68);
    meta.write(item.hash, 0, 64, 'ascii');
    meta.writeUInt32BE(data.length, 64);
    parts.push(meta, data);
  }
  const result = await siteFetch(domain, '/admin/pack/blob-batch', {
    method: 'PUT',
    token,
    body: Buffer.concat(parts),
    timeout: 300000,
    signal,
  });
  if (!result || result.done !== true) throw new Error('服务器未确认批量上传完成');
}

function planBlobBatches(items) {
  const batches = [];
  let current = [];
  let bytes = 0;
  const flush = () => {
    if (!current.length) return;
    batches.push(current);
    current = [];
    bytes = 0;
  };
  for (const item of items) {
    if (current.length && (current.length >= BATCH_BLOB_MAX_FILES || bytes + item.size > BATCH_BLOB_MAX_BYTES)) flush();
    current.push(item);
    bytes += item.size;
  }
  flush();
  return batches;
}

function normalizeManifestFiles(manifestFiles, scan) {
  const scannedByPath = new Map(scan.files.map((file) => [file.path, file]));
  const out = [];
  const seen = new Set();
  for (const raw of manifestFiles) {
    if (!raw || typeof raw !== 'object') continue;
    const rel = safe.safeEntryName(String(raw.path || ''));
    if (!rel) throw new Error('发布清单包含不安全的路径');
    if (seen.has(rel)) continue;
    const hash = String(raw.hash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`发布清单文件哈希不合法：${rel}`);
    const size = Number(raw.size);
    if (!Number.isFinite(size) || size < 0) throw new Error(`发布清单文件大小不合法：${rel}`);
    const local = scannedByPath.get(rel);
    seen.add(rel);
    if (local && String(local.hash || '').toLowerCase() === hash) {
      out.push(local);
      continue;
    }
    // 旧版本保留项（含未勾选的修改文件）：按清单中的旧哈希保留，不重新读取本地内容。
    out.push({ path: rel, hash, size, file: '' });
  }
  return out;
}

const activePublishLocks = new Set();

async function publish(options) {
  const domain = requireSiteDomain(domainById(options && options.domainId));
  const serverId = String((options && options.serverId) || '');
  const key = `${domain.id}|${serverId}`;
  if (activePublishLocks.has(key)) {
    throw new Error('该服务器已有一个整合包正在发布上传，请等待当前发布完成后再试');
  }
  activePublishLocks.add(key);
  try {
    return await publishLocked(options);
  } finally {
    activePublishLocks.delete(key);
  }
}

async function publishLocked({
  domainId, dir, instanceId, serverId, policy, minJava, notes, name, description,
  selectedFiles, manifestFiles, packId: packIdOverride, includeSettings, onProgress, signal,
}) {
  throwIfAborted(signal);
  const domain = requireSiteDomain(domainById(domainId));
  const token = publishToken(domain.id);
  if (!token) throw new Error('尚未配置发布令牌，请先在域管理生成令牌');
  const scan = await scanInstance(dir, instanceId);
  throwIfAborted(signal);
  const hasSelection = Array.isArray(selectedFiles);
  const selected = hasSelection ? new Set(selectedFiles.map((item) => String(item))) : null;
  const instanceDir = versions.instanceDir(dir, instanceId);
  const publishFiles = Array.isArray(manifestFiles)
    ? normalizeManifestFiles(manifestFiles, scan)
    : (hasSelection
      ? scan.files.filter((file) => selected.has(file.path))
      : scan.files);
  // 发布者可选择把 options.txt 等本机设置一起打包，下载后打开就是同一套设置。
  if (includeSettings) {
    for (const fileName of ['options.txt', 'optionsof.txt', 'optionsshaders.txt']) {
      const full = path.join(instanceDir, fileName);
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      if (!stat.isFile() || stat.size > MAX_FILE) continue;
      if (publishFiles.some((file) => file.path === fileName)) continue;
      publishFiles.push({ path: fileName, hash: await net.sha256File(full), size: stat.size, file: full });
    }
  }
  if (!publishFiles.length) throw new Error('请至少勾选一个要上传的文件或文件夹');
  const publishSize = publishFiles.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  const marker = readMarker(instanceDir);
  const existing = markerPack(marker, domain.id, serverId);
  // 从“已下载安装”的实例更新发布同一服务器整合包时，保留 install 来源：
  // 否则服务器列表会把发布者自己的客户端误判为“未安装整合包”，只显示下载按钮。
  const keepInstallOrigin = Boolean(existing && existing.origin === 'install');
  let targetPackId = String(packIdOverride || (existing ? existing.packId : ''));
  const payload = {
    packId: targetPackId,
    name: String(name || (existing && existing.packName) || marker.packName || scan.instance.name).trim(),
    description: String(description || '').trim(),
    serverId: String(serverId || ''),
    policy: String(policy || 'optional'),
    minJava: Number(minJava) || 0,
    notes: String(notes || '').trim(),
    instance: scan.instance,
    files: publishFiles.map((file) => ({ path: file.path, hash: file.hash, size: file.size })),
  };
  if (onProgress) onProgress({ stage: 'prepare', message: '正在比对站点版本…', percent: 1 });
  let prepared;
  try {
    prepared = await siteFetch(domain, '/admin/pack/prepare', {
      method: 'POST', token, body: payload, timeout: 120000, signal,
    });
  } catch (error) {
    if ((signal && signal.aborted) || (error && error.aborted)) throw abortedUpload();
    // 站点已删除旧整合包、但本地/清单还缓存着旧 packId 时，自动改成新建包重试。
    if (targetPackId && /不存在|not found|HTTP 404/i.test(String((error && error.message) || error))) {
      targetPackId = '';
      payload.packId = '';
      prepared = await siteFetch(domain, '/admin/pack/prepare', {
        method: 'POST', token, body: payload, timeout: 120000, signal,
      });
    } else {
      throw error;
    }
  }
  throwIfAborted(signal);
  const packId = prepared.packId;
  const diff = prepared.diff || {};
  const missing = Array.isArray(diff.missing) ? diff.missing : [];
  if (onProgress) onProgress({
    stage: 'diff',
    message: `新增 ${diff.added || 0} · 修改 ${diff.modified || 0} · 移动 ${diff.moved || 0} · 删除 ${diff.deleted || 0}`,
    percent: 2,
    diff,
  });

  const byHash = new Map();
  for (const file of publishFiles) {
    if (!file.file) continue; // 旧版本保留项没有本地文件；服务端已有 blob
    if (!byHash.has(file.hash)) byHash.set(file.hash, file);
  }
  const noLocal = missing.find((hash) => !byHash.has(hash));
  if (noLocal) {
    const entry = publishFiles.find((file) => file.hash === noLocal);
    throw new Error(`服务器缺少文件且本地已不存在，无法上传：${(entry && entry.path) || noLocal}`);
  }
  const uploadTotal = missing.reduce((sum, hash) => sum + ((byHash.get(hash) || {}).size || 0), 0);
  const uploadItems = missing
    .map((hash) => {
      const file = byHash.get(hash);
      return file ? { ...file, hash } : null;
    })
    .filter(Boolean);
  let uploaded = 0;
  let completed = 0;
  let lastUploadEmit = 0;
  const uploadMeter = progressUtil.createRateMeter();
  const emitUpload = (force = false) => {
    if (!uploadItems.length) return;
    const now = Date.now();
    uploadMeter.update(uploaded, now, force);
    if (!force && now - lastUploadEmit < 140) return;
    lastUploadEmit = now;
    const pct = uploadTotal > 0
      ? Math.min(100, Math.floor((uploaded / uploadTotal) * 100))
      : Math.round((completed / uploadItems.length) * 100);
    if (onProgress) onProgress({
      stage: 'upload',
      message: `上传新文件 ${completed}/${uploadItems.length} · ${pct}% · ${uploadMeter.text()} · ${formatBytes(uploaded)}/${formatBytes(uploadTotal)}`,
      uploaded,
      total: uploadTotal,
      percent: pct,
      speed: uploadMeter.speed,
      speedText: uploadMeter.text(),
      done: completed,
      totalFiles: uploadItems.length,
    });
  };
  if (uploadItems.length) {
    emitUpload(true);
    const uploadSingle = async (item) => {
      throwIfAborted(signal);
      await uploadBlob(domain, token, item.hash, item.file, item.size, (bytes) => {
        uploaded += Math.max(0, Number(bytes) || 0);
        emitUpload();
      }, signal);
      completed += 1;
      emitUpload();
    };
    const uploadSingles = async (list) => {
      if (!list.length) return;
      throwIfAborted(signal);
      const small = list.filter((item) => Number(item.size) <= BATCH_BLOB_MAX_FILE_SIZE).length;
      const limit = Math.max(
        4,
        Math.min(24, net.effectiveDownloadConcurrency({
          taskCount: list.length,
          smallFileRatio: Math.max(0.5, small / list.length),
        }))
      );
      await net.pool(list, limit, uploadSingle);
    };
    const uploadBatch = async (batch) => {
      throwIfAborted(signal);
      await uploadBlobBatch(domain, token, batch, signal);
      for (const item of batch) {
        uploaded += Math.max(0, Number(item.size) || 0);
        completed += 1;
      }
      emitUpload();
    };
    const smallItems = uploadItems.filter((item) => Number(item.size) <= BATCH_BLOB_MAX_FILE_SIZE);
    const largeItems = uploadItems.filter((item) => Number(item.size) > BATCH_BLOB_MAX_FILE_SIZE);
    const batches = planBlobBatches(smallItems);
    let batchUsable = batches.length > 0;
    if (batchUsable) {
      const first = batches.shift();
      try {
        await uploadBatch(first);
      } catch (e) {
        if ((signal && signal.aborted) || (e && e.aborted)) throw abortedUpload();
        const msg = String((e && e.message) || e);
        const unsupported = /HTTP\s*(404|405|501)|接口不存在|not\s*found|不支持|not implemented/i.test(msg);
        let recovered = false;
        if (!unsupported) {
          try {
            await uploadBatch(first);
            recovered = true;
          } catch (e2) {
            if ((signal && signal.aborted) || (e2 && e2.aborted)) throw abortedUpload();
            log.warn('批量上传失败，回退逐文件上传：' + ((e2 && e2.message) || e2));
          }
        } else {
          log.warn('站点插件不支持批量上传，已回退逐文件上传：' + msg);
        }
        if (!recovered) {
          batchUsable = false;
          batches.unshift(first);
        }
      }
    }
    if (batchUsable && batches.length) {
      const uploadBatchSafe = async (batch) => {
        try {
          await uploadBatch(batch);
        } catch (e) {
          if ((signal && signal.aborted) || (e && e.aborted)) throw abortedUpload();
          log.warn('批量上传中断，回退逐文件上传：' + ((e && e.message) || e));
          for (const item of batch) await uploadSingle(item);
        }
      };
      await Promise.all([
        net.pool(batches, 3, uploadBatchSafe),
        largeItems.length ? net.pool(largeItems, 3, uploadSingle) : Promise.resolve(),
      ]);
    } else {
      const remaining = [...batches.flat(), ...largeItems];
      if (remaining.length) await uploadSingles(remaining);
    }
    throwIfAborted(signal);
    emitUpload(true);
  }

  throwIfAborted(signal);
  if (onProgress) onProgress({ stage: 'commit', message: '正在提交新版本…', percent: 99 });
  const result = await siteFetch(domain, '/admin/pack/commit', {
    method: 'POST', token, body: { ...payload, packId }, timeout: 120000, signal,
  });
  const packs = markerPacks(marker).filter(
    (entry) => !(entry.domainId === domain.id && entry.serverId === payload.serverId)
  );
  packs.push({
    domainId: domain.id,
    serverId: payload.serverId,
    packId,
    packName: payload.name,
    version: Number(result.latestVersion) || 0,
    policy: payload.policy,
    minJava: payload.minJava,
    origin: keepInstallOrigin ? 'install' : 'publish',
  });
  writeMarker(instanceDir, {
    domainId: domain.id,
    instanceId,
    packs,
    activePackId: packId,
    activeVersion: Number(result.latestVersion) || 0,
    publishedAt: new Date().toISOString(),
    files: publishFiles.map((file) => ({ path: file.path, hash: file.hash, size: file.size })),
  });
  log.info(`整合包已发布：${payload.name} v${result.latestVersion}（${publishFiles.length} 个文件）`);
  return { packId, pack: result, diff, fileCount: publishFiles.length, totalSize: publishSize };
}

async function fetchPack(domain, { packId, serverId }) {
  const query = packId ? `id=${encodeURIComponent(packId)}` : `server=${encodeURIComponent(serverId)}`;
  return siteFetch(domain, `/pack?${query}`, { timeout: 120000 });
}

/** 获取站点上已发布整合包的最新清单，用于发布前本地对比。 */
async function publishedPack(domainId, { packId, serverId } = {}) {
  const domain = requireSiteDomain(domainById(domainId));
  if (!packId && !serverId) throw new Error('缺少整合包或服务器标识');
  return fetchPack(domain, { packId: String(packId || ''), serverId: String(serverId || '') });
}

/** 已发布版本列表（发布令牌鉴权）。 */
async function packVersions(domainId, packId) {
  const domain = requireSiteDomain(domainById(domainId));
  const token = publishToken(domain.id);
  if (!token) throw new Error('尚未配置发布令牌，请先在域管理生成令牌');
  const data = await siteFetch(domain, `/publish/pack/versions?id=${encodeURIComponent(String(packId || ''))}`, {
    token, timeout: 60000,
  });
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.versions) ? data.versions : []);
  return list.map((item) => ({
    version: Number(item.version ?? item.version_no) || 0,
    fileCount: Number(item.fileCount ?? item.file_count) || 0,
    totalSize: Number(item.totalSize ?? item.total_size) || 0,
    notes: String(item.notes || ''),
    createdAt: String(item.createdAt ?? item.created_at ?? ''),
    createdBy: String(item.createdBy ?? item.created_by ?? ''),
    latest: Boolean(item.latest ?? item.isLatest),
  })).filter((item) => item.version > 0);
}

/** 撤回某个已发布版本；若为最新版，客户端之后不再把它当作更新目标。 */
async function withdrawPackVersion({ domainId, packId, version }) {
  const domain = requireSiteDomain(domainById(domainId));
  const token = publishToken(domain.id);
  if (!token) throw new Error('尚未配置发布令牌，请先在域管理生成令牌');
  return siteFetch(domain, '/publish/pack/withdraw', {
    method: 'POST',
    token,
    body: { packId: String(packId || ''), version: Number(version) || 0 },
    timeout: 60000,
  });
}

const EAE17_JAR = 'mods/extendedae-1.20-1.4.17-forge.jar';
const EAE_CONFIG = 'config/expatternprovider-common.toml';
const EAE_COMPAT_MARK = 'swustmcl-compat: ExtendedAE 1.4.17';

/** 修复 ExtendedAE 1.4.17 在 assembler_matrix_max_size=16 时的配置加载崩溃。 */
async function applyExtendedAeCompat(instanceDir, files) {
  const list = Array.isArray(files) ? files : [];
  const hasJar = list.some((f) => String(f.path || '').toLowerCase() === EAE17_JAR);
  if (!hasJar) return false;
  const configPath = path.join(instanceDir, EAE_CONFIG);
  let text;
  try {
    text = await fsp.readFile(configPath, 'utf8');
  } catch {
    return false;
  }
  const capped = text.replace(/assembler_matrix_max_size\s*=\s*16/g, 'assembler_matrix_max_size = 15');
  if (capped === text && text.includes(EAE_COMPAT_MARK)) return false;
  const next = capped.includes(EAE_COMPAT_MARK)
    ? capped
    : `# ${EAE_COMPAT_MARK} caps assembler_matrix_max_size from 16 to 15 to avoid config-load crash.
` + capped;
  try {
    await fsp.writeFile(configPath, next, 'utf8');
    log.info('已应用 ExtendedAE 1.4.17 配置兼容修复：assembler_matrix_max_size → 15');
    return true;
  } catch (e) {
    log.warn('应用 ExtendedAE 配置兼容修复失败：' + e.message);
    return false;
  }
}

/** 玩家本地/个人数据目录：整合包更新时保留已有文件，不覆盖也不删除（全新安装仍按包内容写入）。 */
const PRESERVED_UPDATE_DIRS = [
  'saves', 'screenshots', 'backups', 'shaderpacks', 'resourcepacks',
  'schematics', 'litematica', 'xaero', 'xaerominimap', 'xaeroworldmap', 'xaerowaypoints',
  'journeymap', 'voxelmap', 'confluxmap', '.voxy', 'replay_recordings', 'replays',
  'logs', 'crash-reports', 'downloads',
  'config/dangomusic', 'config/confluxmap',
  'config/xaerominimap', 'config/xaeroworldmap', 'config/xaero',
  'config/journeymap', 'config/litematica', 'config/schematica',
  'config/malilib', 'config/minihud',
];
const PRESERVED_UPDATE_FILES = new Set([
  'options.txt', 'optionsof.txt', 'optionsshaders.txt',
  'servers.dat', 'servers.dat_old', 'command_history.txt', 'hotbar.nbt',
  'usercache.json', 'launcher_profiles.json',
  'config/iris.properties', 'config/oculus.properties',
  'config/malilib.json', 'config/minihud.json',
]);
const PRESERVED_UPDATE_PREFIXES = [
  'config/xaerominimap-', 'config/xaeroworldmap-', 'config/journeymap-',
  'config/litematica-', 'config/schematica-', 'config/malilib-', 'config/minihud-',
];

function normalizeRelPath(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').toLowerCase();
}

function isPreservedPlayerPath(rel) {
  const value = normalizeRelPath(rel);
  if (!value) return false;
  if (PRESERVED_UPDATE_FILES.has(value)) return true;
  if (PRESERVED_UPDATE_PREFIXES.some((prefix) => value.startsWith(prefix))) return true;
  return PRESERVED_UPDATE_DIRS.some((dir) => value === dir || value.startsWith(dir + '/'));
}

function isModFilePath(rel) {
  return normalizeRelPath(rel).startsWith('mods/');
}

async function syncPackFiles(domain, pack, instanceDir, oldMarker, onProgress) {
  const files = Array.isArray(pack.files) ? pack.files : [];
  const oldFiles = oldMarker && Array.isArray(oldMarker.files) ? oldMarker.files : [];
  const isUpdate = Boolean(oldMarker && (oldFiles.length > 0 || oldMarker.activePackId || oldMarker.packId || (Array.isArray(oldMarker.packs) && oldMarker.packs.length)));
  const oldByPath = new Map();
  for (const old of oldFiles) {
    if (!old || !old.path) continue;
    oldByPath.set(String(old.path), {
      hash: String(old.hash || '').toLowerCase(),
      size: Number(old.size) || 0,
    });
  }
  const hasEae17 = files.some((f) => String(f.path || '').toLowerCase() === EAE17_JAR);
  const totalBytes = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
  let done = 0;
  let doneBytes = 0;
  const partial = new Map();
  const loaded = () => Math.min(totalBytes, doneBytes + [...partial.values()].reduce((a, b) => a + b, 0));
  let preservedLocal = 0;
  let skippedProtected = 0;
  let lastEmit = 0;
  const meter = progressUtil.createRateMeter();
  const report = (force = false) => {
    const now = Date.now();
    const bytes = loaded();
    meter.update(bytes, now, force);
    if (!force && now - lastEmit < 140) return;
    lastEmit = now;
    const pct = totalBytes > 0
      ? Math.min(100, Math.round((bytes / totalBytes) * 100))
      : (files.length ? Math.round((done / files.length) * 100) : 100);
    if (onProgress) onProgress({
      stage: 'files',
      message: `同步整合包文件 ${done}/${files.length} · ${pct}% · ${meter.text()} · ${formatBytes(bytes)}/${formatBytes(totalBytes)}`,
      done,
      total: files.length,
      bytes,
      totalBytes,
      percent: pct,
      speed: meter.speed,
      speedText: meter.text(),
    });
  };
  report(true);
  const smallCount = files.filter((file) => (Number(file.size) || 0) <= 512 * 1024).length;
  const threads = net.effectiveDownloadConcurrency({
    taskCount: files.length,
    smallFileRatio: files.length ? smallCount / files.length : 0.5,
  });
  await net.pool(files, threads, async (entry) => {
    const relative = String(entry.path || '');
    const dest = safe.safeJoin(instanceDir, relative);
    const hash = String(entry.hash || '').toLowerCase();
    const size = Number(entry.size) || 0;
    // 已打过兼容补丁的 ExtendedAE 配置不再被服务端旧 hash 覆盖。
    if (hasEae17 && relative === EAE_CONFIG) {
      const current = await fsp.readFile(dest, 'utf8').catch(() => '');
      if (current.includes(EAE_COMPAT_MARK)) {
        doneBytes += size;
        done += 1;
        report();
        return;
      }
    }
    let need = true;
    if (isUpdate) {
      let stat = null;
      try { stat = await fsp.stat(dest); } catch { stat = null; }
      // 玩家本地目录（光影 / 地图 / 投影 / 资源包 / 设置等）：
      // 已有文件一律保留；只有本地缺失时才补入包内文件，绝不覆盖或删除玩家文件。
      if (isPreservedPlayerPath(relative)) {
        if (stat) {
          skippedProtected += 1;
          doneBytes += size;
          done += 1;
          report();
          return;
        }
        need = true;
      } else {
        const oldEntry = oldByPath.get(relative);
        let localHash = '';
        if (stat && (stat.size === size || (oldEntry && stat.size === oldEntry.size))) {
          localHash = (await net.sha256File(dest).catch(() => '')).toLowerCase();
        }
        if (!stat) {
          need = true;
        } else if (stat.size === size && localHash && localHash === hash) {
          need = false;
        } else if (isModFilePath(relative)) {
          // 模组由整合包管理：版本变化、新增与替换一律以整合包为准。
          need = true;
        } else if (oldEntry && stat.size === oldEntry.size && localHash && localHash === oldEntry.hash) {
          // 本地仍是上一版未修改的文件 → 随整合包更新为新版本。
          need = true;
        } else {
          // 玩家本地修改过，或是玩家自己新增的同名文件 → 保留本地版本。
          need = false;
          preservedLocal += 1;
        }
      }
    } else {
      try {
        const stat = await fsp.stat(dest);
        if (stat.size === size) need = (await net.sha256File(dest)) !== hash;
      } catch {
        need = true;
      }
    }
    if (need) {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const url = `${apiBase(domain)}/blob?hash=${encodeURIComponent(hash)}`;
      // 先下载到临时文件并校验，再原子替换目标：
      // 同名冲突以域发布的版本为准，同时下载失败也不会提前删掉玩家本地文件。
      const stage = `${dest}.swustmcl-download`;
      await fsp.unlink(stage).catch(() => {});
      await fsp.unlink(`${stage}.part`).catch(() => {});
      try {
        await net.download(url, stage, {
          expectedSize: size,
          expectedSha256: hash,
          retries: 3,
          timeout: 20000,
          idleTimeout: 10000,
          onBytes: (n) => {
            const next = Math.max(0, Math.min(size, (partial.get(relative) || 0) + n));
            partial.set(relative, next);
            report();
          },
        });
        try {
          await fsp.rename(stage, dest);
        } catch {
          await fsp.unlink(dest).catch(() => {});
          await fsp.rename(stage, dest);
        }
      } catch (error) {
        await fsp.unlink(stage).catch(() => {});
        await fsp.unlink(`${stage}.part`).catch(() => {});
        throw error;
      }
    }
    partial.delete(relative);
    doneBytes += size;
    done += 1;
    report();
  });
  report(true);
  let removedOld = 0;
  let preservedRemoved = 0;
  if (isUpdate) {
    const nextPaths = new Set(files.map((file) => String(file.path || '')));
    for (const old of oldFiles) {
      const relative = String((old && old.path) || '');
      if (!relative || nextPaths.has(relative)) continue;
      const target = safe.safeJoin(instanceDir, relative);
      let stat = null;
      try { stat = await fsp.stat(target); } catch { continue; } // 文件本来就不存在
      // 玩家目录（光影 / 地图 / 投影等）即使不再出现在新包中也不删除。
      if (isPreservedPlayerPath(relative)) {
        preservedRemoved += 1;
        continue;
      }
      const oldHash = String((old && old.hash) || '').toLowerCase();
      // 模组被整合包移除时必须删除；其他旧文件只有本地未被修改时才随包移除。
      const isMod = isModFilePath(relative);
      let keep = false;
      if (!isMod) {
        if (/^[0-9a-f]{64}$/.test(oldHash)) {
          keep = stat.size !== Number(old.size || 0) || (await net.sha256File(target).catch(() => '')).toLowerCase() !== oldHash;
        }
      }
      if (keep) {
        preservedRemoved += 1;
        continue;
      }
      await fsp.unlink(target).catch(() => {});
      removedOld += 1;
    }
  }
  log.info(`整合包文件合并完成：${done} 个域文件，移除旧文件 ${removedOld} 个，保留玩家本地文件 ${preservedLocal + skippedProtected + preservedRemoved} 个（其中玩家目录 ${skippedProtected} 个、额外文件保持不变）`);
}

async function installPack({ domainId, packId, serverId, mcDir, instanceId, onProgress }) {
  const domain = requireSiteDomain(domainById(domainId));
  const pack = await fetchPack(domain, { packId, serverId });
  const targetMcDir = String(mcDir || '').trim() || settingsLib.ensureGameDir();
  const existingId = String(instanceId || '').trim();
  const id = existingId || versions.uniqueInstanceId(targetMcDir, pack.name, { style: 'dash', sanitize: true, fallback: 'DomainPack' });
  safe.assertVersionId(id, '实例名');
  const instanceDir = safe.safeJoin(path.join(targetMcDir, 'versions'), id);
  const oldMarker = readMarker(instanceDir);
  const versionJson = pack.instance && pack.instance.versionJson;
  if (!versionJson || typeof versionJson !== 'object') throw new Error('整合包缺少版本配置，无法安装');
  // 兼容旧版本已上传的重复依赖清单（如原版 ASM 9.6 + Fabric ASM 9.9）：安装时同坐标只保留最高版本。
  if (Array.isArray(versionJson.libraries)) {
    versionJson.libraries = versions.dedupeLibraries(versionJson.libraries);
  }
  const source = settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang';
  // 服务端导出的 Forge 整合包往往缺少安装器本地生成的 client srg/extra/forge-client，
  // 直接启动会报 “contained no existing paths”，安装时先补齐。
  try {
    const forgeMiss = loaders.missingForgeClient(targetMcDir, versionJson);
    if (forgeMiss) {
      if (onProgress) onProgress({ stage: 'loader', message: `正在生成 Forge ${forgeMiss.loaderVersion} 客户端库…`, percent: 1 });
      await loaders.ensureForgeClient(versionJson, targetMcDir, source, (p) => {
        if (onProgress) onProgress({ stage: 'loader', message: p.message || '正在生成 Forge 客户端库…', percent: p.percent || 0 });
      });
    }
  } catch (e) {
    throw new Error('整合包缺少 Forge 客户端库，自动补全失败：' + ((e && e.message) || e));
  }
  if (onProgress) onProgress({ stage: 'base', message: '正在准备基础版本与依赖…', percent: 1 });
  await installLib.install(id, { meta: { ...versionJson }, mcDir: targetMcDir }, source, (p) => {
    if (onProgress) onProgress({ stage: 'base', message: p.message || '正在安装基础版本…', percent: p.percent || 0 });
  });
  await fsp.mkdir(instanceDir, { recursive: true });
  if (onProgress) onProgress({ stage: 'files', message: '正在同步整合包文件…', done: 0, total: (pack.files || []).length });
  await syncPackFiles(domain, pack, instanceDir, oldMarker, onProgress);
  const localLibs = await materializeLocalLibraries(targetMcDir, instanceDir, versionJson);
  if (localLibs) log.info(`已恢复 ${localLibs} 个整合包自带依赖库到 libraries`);
  // 发布时把实例图标作为实例元数据随包保存；下载安装后写回实例目录，列表才会显示整合包图标。
  const packInstance = pack.instance && typeof pack.instance === 'object' ? pack.instance : {};
  if (typeof packInstance.icon === 'string' && packInstance.icon) {
    try {
      await modpack.persistInstancePackMeta(instanceDir, { icon: packInstance.icon });
    } catch (e) {
      log.warn('恢复整合包图标失败：' + ((e && e.message) || e));
    }
  }
  await applyExtendedAeCompat(instanceDir, pack.files);
  const installedVersion = Number(pack.version && pack.version.version) || Number(pack.latestVersion) || 0;
  const packs = markerPacks(oldMarker).filter(
    (entry) => !(entry.domainId === domain.id && entry.serverId === (pack.serverId || serverId))
  );
  packs.push({
    domainId: domain.id,
    serverId: pack.serverId || serverId,
    packId: pack.id,
    packName: pack.name,
    version: installedVersion,
    policy: pack.policy,
    minJava: Number(pack.minJava) || 0,
    origin: 'install',
  });
  writeMarker(instanceDir, {
    domainId: domain.id,
    instanceId: id,
    packs,
    activePackId: pack.id,
    activeVersion: installedVersion,
    publishedAt: new Date().toISOString(),
    files: (pack.files || []).map((file) => ({ path: file.path, hash: file.hash, size: file.size })),
  });
  log.info(`整合包已安装：${pack.name} v${installedVersion} → ${id}`);
  return {
    instanceId: id,
    dir: targetMcDir,
    version: installedVersion,
    packId: pack.id,
    minJava: Number(pack.minJava) || 0,
  };
}

async function installVanilla({ mcVersion, onProgress }) {
  const mc = String(mcVersion || '').trim();
  if (!mc) throw new Error('整合包未记录 MC 版本，无法安装纯净原版');
  const manifest = await versions.getManifest();
  const entry = (manifest.versions || []).find((version) => version.id === mc);
  if (!entry) throw new Error(`版本清单里找不到 ${mc}`);
  const dir = settingsLib.ensureGameDir();
  const source = settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang';
  await installLib.install(mc, entry, source, (p) => {
    if (onProgress) onProgress({ stage: 'vanilla', message: p.message || '正在安装原版…', percent: p.percent || 0 });
  });
  return { instanceId: mc, dir };
}


/** 供启动前调用：从实例 marker 判断是否需要应用 ExtendedAE 兼容修复。 */
async function applyPackCompat(instanceDir) {
  const marker = readMarker(instanceDir);
  return applyExtendedAeCompat(instanceDir, marker && marker.files);
}

module.exports = {
  scanInstance,
  materializeLocalLibraries,
  publish,
  installPack,
  installVanilla,
  applyPackCompat,
  syncPackFiles,
  isPreservedPlayerPath,
  fetchPack,
  publishedPack,
  packVersions,
  withdrawPackVersion,
  publishToken,
  setPublishToken,
  readMarker,
  markerPacks,
  markerPack,
  markerActive,
  apiBase,
  domainById,
  _internal: { uploadBlob, uploadBlobBatch, planBlobBatches, activePublishLocks },
};
