'use strict';
/**
 * 启动器在线更新（从皮肤站更新）。
 *
 * 流程：请求皮肤站签名 manifest → 校验 Ed25519 签名与版本 → 下载 app-<version>.zip
 * （体积 + SHA-256 + zip 结构校验）→ 解压到临时目录 → 生成换装脚本，等本进程
 * 退出后由脚本完成替换 → 重启后弹出更新日志。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const AdmZip = require('adm-zip');

const net = require('./net');
const settingsLib = require('./settings');
const log = require('./log');

const UPDATE_CONFIG = require('../update-config.json');
const TIMEOUT = 15000;

function resolveBase() {
  const configured = (!app.isPackaged && process.env.STMCL_UPDATE_BASE)
    || UPDATE_CONFIG.baseUrl
    || 'https://www.swustmc.com';
  let url;
  try {
    url = new URL(String(configured).trim());
  } catch {
    throw new Error('更新服务器地址格式不正确');
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('更新服务器地址必须是 HTTPS（本地开发除外）');
  }
  return url.toString().replace(/\/+$/, '');
}

const UPDATE_BASE = resolveBase();
const PUBLIC_KEY = String(UPDATE_CONFIG.publicKey || '').trim();

/** 已下载/解压好、等待用户确认重启的更新包 */
let prepared = null;

function updatesDir() {
  return path.join(app.getPath('userData'), 'updates');
}

function preparedFile() {
  return path.join(updatesDir(), 'prepared.json');
}

function readPreparedCache() {
  try {
    const j = JSON.parse(fs.readFileSync(preparedFile(), 'utf8'));
    if (!j || typeof j !== 'object' || !j.stagedDir || !j.version) return null;
    if (!fs.existsSync(j.stagedDir)) return null;
    let marker = '';
    try { marker = fs.readFileSync(path.join(j.stagedDir, '.ready'), 'utf8').trim(); } catch {}
    if (j.sha256 ? marker !== j.sha256 : !marker) return null;
    return j;
  } catch {
    return null;
  }
}

/** 启动时读取已经下载完成的更新包（只返回比当前版本新的）。 */
function cachedPrepared() {
  const cached = readPreparedCache();
  if (!cached) return null;
  if (!isNewerVersion(cached.version, currentVersion(), cached.publishedAt || cached.preparedAt)) return null;
  const desired = settingsLib.all().updateChannel === 'beta' ? 'beta' : 'stable';
  if (cached.channel && cached.channel !== desired) return null;
  return {
    version: cached.version,
    name: cached.name || '',
    size: Number(cached.size) || 0,
    sha256: cached.sha256 || '',
    notes: cached.notes || '',
    channel: cached.channel || desired,
    publishedAt: cached.publishedAt || '',
    preparedAt: cached.preparedAt || '',
  };
}

function currentVersion() {
  return app.getVersion();
}

// 0.1.0 测试版发布时间：此后的 1.x 视为正式版阶段，此前的 1.x 视为旧的测试阶段。
const SCHEME_CUTOFF = Date.parse('2026-12-14T02:24:55Z');

/** 版本阶段：0 = 旧 1.x 测试，1 = 0.x 测试版，2 = 正式版阶段（含 1.0.x/1.1.x beta）。 */
function releaseStage(version, publishedAt = '') {
  const v = String(version || '').replace(/^v/, '');
  if (/^0\./.test(v)) return 1;
  if (/^1\./.test(v)) {
    // 1.0.x / 1.1.x 起正式版与 beta 共用正式版阶段，由语义化版本区分先后。
    if (/^1\.[01](?:\.|$)/.test(v)) return 2;
    const at = Date.parse(publishedAt || '') || 0;
    return at > SCHEME_CUTOFF ? 2 : 0;
  }
  return 2;
}

function currentStage(current = currentVersion()) {
  const cur = String(current || '').replace(/^v/, '');
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'update-stage.json'), 'utf8'));
    if (meta && meta.version === cur && Number.isFinite(Number(meta.stage))) return Number(meta.stage);
  } catch {}
  const m = String(cur).match(/^1\.(\d+)/);
  // 1.2.x 是旧的测试版本；1.0/1.1 等从正式版开始。
  if (m) return Number(m[1]) >= 2 ? 0 : 2;
  return /^0\./.test(cur) ? 1 : 2;
}

/** 比较两个版本所处阶段；同一阶段再按语义版本比较。 */
function isNewerVersion(version, current = currentVersion(), publishedAt = '') {
  const a = String(version || '').replace(/^v/, '');
  const b = String(current || '').replace(/^v/, '');
  const ca = releaseStage(a, publishedAt);
  const cb = currentStage(b);
  if (ca !== cb) return ca > cb;
  return compareVersion(a, b) > 0;
}

/** 解析语义化版本：主版本号 + 可选预发布标识（beta.1 等）。 */
function parseVersion(version) {
  const raw = String(version || '').replace(/^v/, '').trim();
  const m = raw.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (m) {
    return {
      nums: [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0, Number(m[4]) || 0],
      pre: m[5] ? m[5].split('.').filter(Boolean) : [],
    };
  }
  return {
    nums: raw.split(/[.+-]/).map((x) => parseInt(x, 10) || 0).slice(0, 4),
    pre: [],
  };
}

/**
 * 语义化版本比较：>0 表示 a 更新。
 * 同一主版本下正式版 > 对应 beta 预发布版，beta.10 > beta.2。
 */
function compareVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 4; i++) {
    const d = (pa.nums[i] || 0) - (pb.nums[i] || 0);
    if (d) return d;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const xa = pa.pre[i];
    const xb = pb.pre[i];
    if (xa === undefined) return -1;
    if (xb === undefined) return 1;
    const na = /^\d+$/.test(xa);
    const nb = /^\d+$/.test(xb);
    if (na && nb) {
      const d = Number(xa) - Number(xb);
      if (d) return d > 0 ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (xa !== xb) {
      return xa > xb ? 1 : -1;
    }
  }
  return 0;
}

/** 只允许从配置的皮肤站域名下载，避免 manifest 被改成任意地址。 */
function isAllowedUpdateUrl(value) {
  try {
    const url = new URL(String(value || ''));
    const base = new URL(UPDATE_BASE);
    return url.host === base.host
      && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname)));
  } catch {
    return false;
  }
}

function resolveAssetUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''), UPDATE_BASE + '/');
  } catch {
    throw new Error('更新包地址格式不正确');
  }
  if (!isAllowedUpdateUrl(url.toString())) throw new Error('更新包地址不在允许的皮肤站范围内');
  return url.toString();
}

function verifyPayload(payload, signature) {
  if (!PUBLIC_KEY) throw new Error('启动器更新公钥未配置');
  let key;
  try {
    key = crypto.createPublicKey(PUBLIC_KEY);
  } catch {
    throw new Error('启动器更新公钥格式不正确');
  }
  let sig;
  try {
    sig = Buffer.from(String(signature || ''), 'base64');
  } catch {
    return false;
  }
  try {
    return crypto.verify(null, Buffer.from(String(payload), 'utf8'), key, sig);
  } catch {
    return false;
  }
}

async function fetchManifest(channel) {
  const url = `${UPDATE_BASE}/api/plugins/launcher-update/manifest?channel=${encodeURIComponent(channel)}&current=${encodeURIComponent(currentVersion())}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'SWUSTMCL-Updater' },
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (e) {
    throw new Error('无法连接皮肤站更新服务器：' + (e && e.message ? e.message : '网络错误'));
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(channel === 'beta' ? '测试版通道暂未发布启动器版本' : '稳定版通道暂未发布启动器版本');
    }
    throw new Error(`皮肤站更新接口返回 HTTP ${response.status}`);
  }
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error('皮肤站更新接口返回的不是有效 JSON');
  }
  const wrapped = json && json.ok === true && json.data ? json.data : json;
  const payload = wrapped && typeof wrapped.payload === 'string' ? wrapped.payload : '';
  const signature = wrapped && wrapped.signature ? String(wrapped.signature) : '';
  if (!payload || !signature) throw new Error('皮肤站更新清单缺少签名');
  if (!verifyPayload(payload, signature)) throw new Error('皮肤站更新清单签名校验失败');
  let manifest;
  try {
    manifest = JSON.parse(payload);
  } catch {
    throw new Error('皮肤站更新清单内容损坏');
  }
  if (!manifest || manifest.schema !== 1 || !manifest.version) {
    throw new Error('皮肤站更新清单格式不受支持');
  }
  log.info('更新检查走皮肤站：' + UPDATE_BASE);
  return manifest;
}

/** 从多份清单中取版本较新的一份；同版本优先测试版，保持测试通道语义。 */
function selectNewestManifest(manifests) {
  const list = (manifests || []).filter(Boolean);
  return list.slice().sort((a, b) => {
    const stage = releaseStage(b.version, b.publishedAt) - releaseStage(a.version, a.publishedAt);
    if (stage) return stage;
    const byVersion = compareVersion(b.version, a.version);
    if (byVersion) return byVersion;
    return (b.channel === 'beta' ? 1 : 0) - (a.channel === 'beta' ? 1 : 0);
  })[0] || null;
}

/**
 * 测试版通道同时包含正式版：并行拉取 beta/stable，取版本较高者。
 * 任一通道暂未发布或获取失败时，仍可使用另一个通道。
 */
async function fetchPreferredManifest(channel, loader = fetchManifest) {
  if (channel !== 'beta') return loader('stable');
  const results = await Promise.allSettled([loader('beta'), loader('stable')]);
  const names = ['测试版', '正式版'];
  const manifests = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value) {
      manifests.push(result.value);
    } else if (result.status === 'rejected') {
      const reason = result.reason && result.reason.message ? result.reason.message : result.reason;
      log.warn(`${names[index]}更新清单获取失败：` + reason);
    }
  });
  const manifest = selectNewestManifest(manifests);
  if (!manifest) {
    const failure = results.find((result) => result.status === 'rejected');
    throw (failure && failure.reason) || new Error('无法获取启动器更新清单');
  }
  return manifest;
}

let latestChannelsCache = { at: 0, data: null };

/**
 * 读取皮肤站正式版 / 测试版两个通道各自的最新版本号（设置页更新通道卡片展示用）。
 * 单通道未发布或失败不影响另一个通道；离线时返回空串，由渲染层回退本地更新日志。
 */
async function latestChannels(opts = {}) {
  const loader = typeof opts.loader === 'function' ? opts.loader : fetchManifest;
  const cached = latestChannelsCache.data;
  if (loader === fetchManifest && !opts.force && cached && Date.now() - latestChannelsCache.at < 60 * 1000) return cached;
  const results = await Promise.allSettled([loader('stable'), loader('beta')]);
  const versionOf = (result) => {
    if (result.status !== 'fulfilled' || !result.value) return '';
    return String(result.value.version || '').replace(/^v/, '');
  };
  const data = { stable: versionOf(results[0]), beta: versionOf(results[1]) };
  if (loader === fetchManifest && (data.stable || data.beta)) latestChannelsCache = { at: Date.now(), data };
  return data;
}

/**
 * 检查更新
 * @returns {{available:boolean, version:string, notes:string, asset:object|null, manual:object[], url:string}}
 */
async function check(opts = {}) {
  const channel = opts.channel === 'beta' ? 'beta' : 'stable';
  const manifest = await fetchPreferredManifest(channel);
  const version = String(manifest.version || '').replace(/^v/, '');
  if (!version) throw new Error('皮肤站更新清单缺少版本号');
  const newer = isNewerVersion(version, currentVersion(), manifest.publishedAt || '');
  const list = Array.isArray(manifest.assets) ? manifest.assets : [];
  const appAsset = list.find((a) => a && a.kind === 'app')
    || list.find((a) => a && /^app-.*\.zip$/i.test(String(a.name || '')));
  const manual = list
    .filter((a) => a && (a.kind === 'setup' || a.kind === 'portable'))
    .map((a) => ({
      kind: a.kind,
      name: String(a.name || ''),
      size: Number(a.size) || 0,
      sha256: String(a.sha256 || '').toLowerCase(),
      url: resolveAssetUrl(a.url),
    }));
  let asset = null;
  if (newer && appAsset) {
    const sha256 = String(appAsset.sha256 || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('皮肤站更新包缺少有效的 SHA-256');
    asset = {
      kind: 'app',
      name: String(appAsset.name || 'app-update.zip'),
      size: Number(appAsset.size) || 0,
      sha256,
      url: resolveAssetUrl(appAsset.url),
      notes: String(manifest.notes || ''),
      publishedAt: manifest.publishedAt || '',
      channel,
    };
  }
  return {
    available: Boolean(newer && asset),
    version,
    current: currentVersion(),
    notes: String(manifest.notes || ''),
    name: `v${version}`,
    publishedAt: manifest.publishedAt || '',
    mandatory: Boolean(manifest.mandatory),
    minVersion: String(manifest.minVersion || ''),
    channel,
    asset,
    manual,
    htmlUrl: `${UPDATE_BASE}/launcher.html`,
    source: UPDATE_BASE,
  };
}

/** 校验 zip 结构：必须包含主程序 exe 与 resources，防止残缺包覆盖安装 */
function explain(zipPath) {
  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch {
    throw new Error('zip 无法解析');
  }
  const names = zip.getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
  const hasExe = names.some((n) => /(^|\/)(?:SWUSTMCL|STMCL)\.exe$/i.test(n));
  const hasResources = names.some((n) => /(^|\/)resources\//i.test(n));
  if (!hasExe || !hasResources) {
    throw new Error('更新包结构不完整（缺少主程序或资源目录）');
  }
  // 若 zip 套了一层目录，返回那层前缀
  const first = names[0].split('/')[0];
  const nested = names.every((n) => n.startsWith(`${first}/`)) ? `${first}/` : '';
  return { names, nested, hasExe, hasResources };
}

/**
 * 后台预下载更新包：下载 → 体积/SHA-256/zip 结构校验 → 解压到 staged。
 * 不替换任何程序文件，等用户确认后再调用 apply()。
 * @param {object} asset check() 返回的 asset
 * @param {(p:object)=>void} [onProgress]
 */
async function prepare(asset, onProgress, signal) {
  const report = (p) => onProgress && onProgress(p);
  if (signal && signal.aborted) throw Object.assign(new Error('已取消更新下载'), { aborted: true });
  if (!app.isPackaged) throw new Error('开发模式下不支持自更新');
  if (!asset || !isAllowedUpdateUrl(asset.url)) throw new Error('更新包地址不在允许的皮肤站范围内');
  const sha256 = String(asset.sha256 || '').toLowerCase();
  const name = String(asset.name || 'app-update.zip');
  const version = (name.match(/app-(.+)\.zip/i) || [])[1] || '';
  const tmpDir = updatesDir();
  // 每个版本独立目录：避免更新时递归删除上一版 staged 被 Windows/杀毒软件锁住，
  // 报 ENOTEMPTY 或 EBUSY。
  const dirVersion = (version || 'latest').replace(/[^0-9A-Za-z._-]/g, '_');
  const updateDir = path.join(tmpDir, 'staged-' + dirVersion);
  await fsp.mkdir(tmpDir, { recursive: true });

  // 已经下载过同一个包：直接复用（应用重启后也能从 prepared.json 恢复）
  for (const cached of [prepared, readPreparedCache()]) {
    if (!cached) continue;
    if (cached.sha256 && sha256 && cached.sha256 !== sha256) continue;
    if (cached.version && version && cached.version !== version) continue;
    if (!fs.existsSync(cached.stagedDir)) continue;
    // 必须看到完整解压标记，避免复用上次中断留下的半成品
    let marker = '';
    try { marker = fs.readFileSync(path.join(cached.stagedDir, '.ready'), 'utf8').trim(); } catch {}
    if (sha256 ? marker !== sha256 : !marker) continue;
    prepared = {
      ...cached,
      stagedDir: cached.stagedDir || updateDir,
      channel: asset.channel === 'beta' ? 'beta' : 'stable',
    };
    report({ stage: 'ready', message: '更新包已下载', percent: 100 });
    return prepared;
  }

  const zipPath = path.join(tmpDir, name);

  // ---------- 下载 ----------
  report({ stage: 'download', message: '下载更新包', percent: 3 });
  if (!isAllowedUpdateUrl(asset.url)) throw new Error('更新包地址不在允许的皮肤站范围内');
  let received = 0;
  const onBytes = (n) => {
    received += n;
    if (asset.size) {
      const percent = Math.min(90, Math.round((received / asset.size) * 88) + 3);
      report({ stage: 'download', message: `下载中 ${(received / 1048576).toFixed(1)}/${(asset.size / 1048576).toFixed(1)} MB`, percent });
    }
  };

  async function fetchWithWatchdog(url, dest, { stallMs = 15000, totalMs = 45 * 60 * 1000 } = {}) {
    const ac = new AbortController();
    const onAbort = () => { try { ac.abort(); } catch {} };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    let lastTick = Date.now();
    const killer = setTimeout(() => ac.abort(), totalMs);
    const watch = setInterval(() => {
      if (Date.now() - lastTick > stallMs) ac.abort();
    }, 1500);
    const file = fs.createWriteStream(dest);
    try {
      const res = await fetch(url, { signal: ac.signal, redirect: 'follow' });
      if (!isAllowedUpdateUrl(res.url || url)) throw new Error('更新包被重定向到非皮肤站地址');
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        lastTick = Date.now();
        if (!file.write(Buffer.from(value))) await new Promise((r) => file.once('drain', r));
        onBytes(value.length);
      }
      await new Promise((resolve, reject) => file.end((err) => (err ? reject(err) : resolve())));
    } catch (e) {
      try { file.destroy(); } catch {}
      throw e;
    } finally {
      clearInterval(watch);
      clearTimeout(killer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  try {
    await fetchWithWatchdog(asset.url, zipPath);
  } catch (e) {
    await fsp.unlink(zipPath).catch(() => {});
    if (signal && signal.aborted) throw Object.assign(new Error('已取消更新下载'), { aborted: true });
    log.warn('皮肤站更新包下载失败：' + (e && e.message));
    throw new Error('皮肤站更新包下载失败：' + ((e && e.message) || '网络错误'));
  }

  if (signal && signal.aborted) throw Object.assign(new Error('已取消更新下载'), { aborted: true });
  // ---------- 校验：体积 → SHA-256 → zip 结构 ----------
  report({ stage: 'verify', message: '校验更新包', percent: 92 });
  const size = fs.statSync(zipPath).size;
  if (asset.size && size !== asset.size) {
    await fsp.unlink(zipPath).catch(() => {});
    throw new Error(`体积与发布记录不一致（${size} ≠ ${asset.size}）`);
  }
  if (asset.sha256) {
    const sum = await net.sha256File(zipPath);
    if (sum !== asset.sha256) {
      await fsp.unlink(zipPath).catch(() => {});
      throw new Error('SHA-256 摘要与发布记录不一致，已放弃安装');
    }
  }
  const structure = explain(zipPath);

  if (signal && signal.aborted) throw Object.assign(new Error('已取消更新下载'), { aborted: true });
  // ---------- 解压 ----------
  report({ stage: 'extract', message: '解压更新包', percent: 95 });
  // Windows 上杀毒/索引器可能在解压后短暂占用文件，给删除操作重试机会
  await fsp.rm(updateDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  // 顺手清理其他版本的旧暂存目录；失败不影响本次更新
  try {
    for (const entry of await fsp.readdir(tmpDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^staged(?:-|$)/.test(entry.name)) continue;
      const stale = path.join(tmpDir, entry.name);
      if (path.resolve(stale) === path.resolve(updateDir)) continue;
      await fsp.rm(stale, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  } catch {}
  await fsp.mkdir(updateDir, { recursive: true });
  const zip = new AdmZip(zipPath);
  for (const entry of zip.getEntries()) {
    if (signal && signal.aborted) throw Object.assign(new Error('已取消更新下载'), { aborted: true });
    if (entry.isDirectory) continue;
    let rel = entry.entryName.split(String.fromCharCode(92)).join('/').replace(/^\.\/+/, '');
    if (structure.nested && rel.startsWith(structure.nested)) rel = rel.slice(structure.nested.length);
    if (!rel || rel.includes('..')) continue;
    const dest = path.join(updateDir, rel);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, entry.getData());
  }
  // 完整解压标记：下次只复用带正确标记的目录
  try { await fsp.writeFile(path.join(updateDir, '.ready'), sha256 || 'ok', 'utf8'); } catch {}

  // ---------- 记录预下载结果，等用户确认后再换装 ----------
  report({ stage: 'ready', message: '更新包已下载', percent: 100 });
  const info = {
    version,
    name,
    size,
    sha256,
    notes: String(asset.notes || ''),
    channel: asset.channel === 'beta' ? 'beta' : 'stable',
    publishedAt: String(asset.publishedAt || ''),
    stagedDir: updateDir,
    preparedAt: new Date().toISOString(),
  };
  prepared = info;
  try {
    await fsp.writeFile(preparedFile(), JSON.stringify(info, null, 2), 'utf8');
  } catch {}
  // 已解压成 staged 目录，原始 zip 不再需要，立即删除避免长期占用数 GB 空间
  try { await fsp.unlink(zipPath); } catch {}
  log.info('更新包已下载并校验：v' + (version || name));
  return info;
}

/** 用户确认后执行换装；不重新下载。 */
async function apply() {
  if (!app.isPackaged) throw new Error('开发模式下不支持自更新');
  if (!prepared) prepared = readPreparedCache();
  if (!prepared || !prepared.stagedDir || !fs.existsSync(prepared.stagedDir)) {
    throw new Error('更新包尚未下载完成，请重新检查更新');
  }
  // 持久化本次安装的阶段，下次启动据此判断 1.x 是正式还是旧测试。
  try {
    const stage = releaseStage(prepared.version, prepared.publishedAt || prepared.preparedAt);
    await fsp.writeFile(path.join(app.getPath('userData'), 'update-stage.json'), JSON.stringify({ version: prepared.version, stage, publishedAt: prepared.publishedAt || '', installedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch {}
  const tmpDir = updatesDir();
  const updateDir = prepared.stagedDir;
  const appDir = path.dirname(app.getPath('exe'));
  const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const ps1Path = path.join(tmpDir, 'swap.ps1');
  const ps1 = [
    "$ErrorActionPreference = 'Stop'",
    `$app = ${psQuote(appDir)}`,
    `$staged = ${psQuote(updateDir)}`,
    "$backup = Join-Path $app '.update-backup'",
    "$log = Join-Path $env:TEMP 'STMCL-update.log'",
    'function Write-Log([string]$m) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $m) -Encoding UTF8 } catch {} }',
    'function Restore-Backup {',
    "  foreach ($name in @('resources','locales','resources.pak','STMCL.exe')) {",
    '    $cur = Join-Path $app $name',
    '    $bak = Join-Path $backup $name',
    '    if (Test-Path -LiteralPath $cur) { Remove-Item -LiteralPath $cur -Recurse -Force }',
    '    if (Test-Path -LiteralPath $bak) { Move-Item -LiteralPath $bak -Destination $cur -Force }',
    '  }',
    '}',
    "Write-Log '更新脚本启动，等待旧进程退出'",
    `$deadline = (Get-Date).AddSeconds(90)`,
    `while ((Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 400 }`,
    `if (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Write-Log '等待旧进程退出超时，已取消更新'; exit 1 }`,
    'Start-Sleep -Milliseconds 700',
    'try {',
    '  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }',
    '  New-Item -ItemType Directory -Path $backup -Force | Out-Null',
    "  foreach ($name in @('resources','locales','resources.pak','STMCL.exe')) {",
    '    $src = Join-Path $app $name',
    '    if (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination (Join-Path $backup $name) -Force }',
    '  }',
    "  Copy-Item -Path (Join-Path $staged '*') -Destination $app -Recurse -Force",
    "  if (-not (Test-Path -LiteralPath (Join-Path $app 'STMCL.exe'))) { throw '新版本缺少 STMCL.exe' }",
    // 清理历史版本遗留的 icon-<version>.ico，只保留当前版本图标与 icon.ico
    `  $keepIcon = ${psQuote(`icon-${prepared.version}.ico`)}`,
    "  Get-ChildItem -LiteralPath $app -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'icon-*.ico' -and $_.Name -ne $keepIcon } | Remove-Item -Force -ErrorAction SilentlyContinue",
    // 清理自更新包自带的辅助文件，避免安装目录里残留重复 exe 和标记文件
    "  Remove-Item -LiteralPath (Join-Path $app '.ready') -Force -ErrorAction SilentlyContinue",
    "  Remove-Item -LiteralPath (Join-Path $app 'SWUSTMCL.exe') -Force -ErrorAction SilentlyContinue",
    '  Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue',
    '  Remove-Item -LiteralPath $staged -Recurse -Force -ErrorAction SilentlyContinue',
    "  Remove-Item -LiteralPath (Join-Path (Split-Path $staged -Parent) 'prepared.json') -Force -ErrorAction SilentlyContinue",
    "  Write-Log '更新完成，启动新版本'",
    "  Start-Process -FilePath (Join-Path $app 'STMCL.exe') -WorkingDirectory $app",
    '  exit 0',
    '} catch {',
    "  Write-Log ('更新失败：' + $_.Exception.Message + '，开始回滚')",
    "  try { Restore-Backup } catch { Write-Log ('回滚失败：' + $_.Exception.Message) }",
    '  exit 1',
    '}',
  ].join('\r\n');
  // PowerShell 5.1 只有带 BOM 的 UTF-8 才能正确识别中文路径
  await fsp.writeFile(ps1Path, Buffer.from('\ufeff' + ps1, 'utf8'));

  // 用 wscript 的隐藏窗口运行 PowerShell，避免更新时弹出并卡住一个终端
  const vbsPath = path.join(tmpDir, 'run-update.vbs');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const vbs = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run "${powershell.replace(/"/g, '""')} -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ""${ps1Path.replace(/"/g, '""')}""", 0, False`,
  ].join('\r\n');
  await fsp.writeFile(vbsPath, Buffer.from('\ufeff' + vbs, 'utf16le'));

  // 备份目录
  await fsp.mkdir(path.join(tmpDir, 'previous'), { recursive: true });

  const { spawn } = require('child_process');
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  const child = fs.existsSync(wscript)
    ? spawn(wscript, ['//B', '//Nologo', vbsPath], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1Path],
      { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();

  // 记录更新日志待弹出
  settingsLib.save({ lastSeenVersion: currentVersion() });
  const notes = path.join(tmpDir, 'changelog.md');
  await fsp.writeFile(notes, prepared.notes || '', 'utf8').catch(() => {});

  log.info('更新包已就绪，即将重启完成换装');
  return { ok: true, restarting: true };
}

/** 清理安装目录里历史版本遗留的 icon-<version>.ico，仅保留当前版本图标与 icon.ico。 */
function cleanupLegacyIcons(dir, version) {
  const root = path.resolve(String(dir || ''));
  const keep = `icon-${String(version || '').trim()}.ico`.toLowerCase();
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !/^icon-.*\.ico$/i.test(entry.name)) continue;
      if (entry.name.toLowerCase() === keep) continue;
      try {
        fs.unlinkSync(path.join(root, entry.name));
        removed += 1;
      } catch {}
    }
  } catch {}
  return { removed };
}

/** 清理旧版本更新缓存：删除所有 app-*.zip 与不再需要的 staged 目录，保留比当前版本新的待安装包。 */
async function cleanupStaleUpdates() {
  const dir = updatesDir();
  if (!fs.existsSync(dir)) return { removed: 0 };
  let pendingStaged = '';
  try {
    const cached = readPreparedCache();
    if (cached && isNewerVersion(cached.version, currentVersion(), cached.publishedAt || cached.preparedAt)) {
      pendingStaged = path.resolve(cached.stagedDir);
    }
  } catch {}
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return { removed: 0 }; }
  let removed = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory() && /^staged(?:-|$)/.test(entry.name)) {
        if (pendingStaged && path.resolve(full) === pendingStaged) continue;
        await fsp.rm(full, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
        removed += 1;
      } else if (entry.isFile() && /^app-.*\.zip$/i.test(entry.name)) {
        await fsp.unlink(full);
        removed += 1;
      }
    } catch {}
  }
  if (!pendingStaged) {
    try { await fsp.unlink(preparedFile()); removed += 1; } catch {}
  }
  if (removed) log.info('已清理旧更新缓存 ' + removed + ' 项');
  return { removed };
}

async function dirStats(dir) {
  let bytes = 0;
  let files = 0;
  const walk = async (d) => {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      try {
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          const st = await fsp.stat(full);
          bytes += st.size;
          files += 1;
        }
      } catch {}
    }
  };
  await walk(dir);
  return { bytes, files };
}

/** 更新缓存目录信息（旧更新包与暂存目录占用）。 */
async function updateCacheInfo() {
  const dir = updatesDir();
  if (!fs.existsSync(dir)) return { dir, size: 0, files: 0 };
  const st = await dirStats(dir);
  return { dir, size: st.bytes, files: st.files };
}

/** 清除更新缓存：删除 updates 目录下的旧包、暂存目录与待安装包。 */
async function clearUpdateCache() {
  const dir = updatesDir();
  const before = fs.existsSync(dir) ? await dirStats(dir) : { bytes: 0, files: 0 };
  prepared = null;
  await fsp.mkdir(dir, { recursive: true });
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await fsp.rm(full, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    else await fsp.unlink(full);
  }
  return { ok: true, dir, removed: before.files, bytes: before.bytes };
}

/** 兼容旧调用：下载 + 立即换装。 */
async function install(asset, onProgress) {
  await prepare(asset, onProgress);
  return apply();
}

/** 启动后调用：若上次完成了更新（版本变化），弹出更新日志 */
async function showChangelogIfUpdated(mainWindow, checkResult) {
  const s = settingsLib.all();
  if (!checkResult || !checkResult.updated) return;
  const file = path.join(app.getPath('userData'), 'updates', 'changelog.md');
  const notes = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (mainWindow && notes) {
    mainWindow.webContents.send('update:changelog', { version: s.lastSeenVersion, notes });
  }
}

module.exports = { check, latestChannels, prepare, apply, cachedPrepared, install, cleanupStaleUpdates, cleanupLegacyIcons, updateCacheInfo, clearUpdateCache, compareVersion, releaseStage, isNewerVersion, selectNewestManifest, fetchPreferredManifest, explain, isAllowedUpdateUrl, UPDATE_BASE };
