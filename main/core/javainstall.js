'use strict';
/**
 * Java 运行时下载/安装：
 * - Adoptium（Temurin）JRE/JDK：优先清华镜像，失败回退 Adoptium 官方 API；
 * - Mojang 分发的 Java 运行时：从 Mojang runtime manifest 下载到 runtime/mojang-jre-<major>。
 * 启动时缺少对应版本仍会自动 ensureJava()；设置页的“下载 Java”可手动选择供应商/版本/类型。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');

const net = require('./net');
const settingsLib = require('./settings');
const log = require('./log');
const progressUtil = require('./progress');

const TUNA_DIR = (major, kind = 'jre') => `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${major}/${kind}/x64/windows/`;
const ADOPTIUM_API = (major, kind = 'jre') => `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=x64&image_type=${kind}&os=windows&vendor=eclipse`;
const MOJANG_ALL = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const MOJANG_COMPONENTS = {
  8: 'jre-legacy',
  16: 'java-runtime-alpha',
  17: 'java-runtime-gamma',
  21: 'java-runtime-delta',
  25: 'java-runtime-epsilon',
};

/** 递归找 bin/javaw.exe（深度 3） */
function scanRuntime(root, depth = 0) {
  if (depth > 3) return null;
  let ents = [];
  try {
    ents = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of ents) {
    const full = path.join(root, e.name);
    if (e.isFile() && /javaw\.exe$/i.test(e.name)) return full;
  }
  for (const e of ents) {
    if (e.isDirectory()) {
      const hit = scanRuntime(path.join(root, e.name), depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 清华：列目录取最新 zip 文件名 */
async function tunaLatestName(major, kind = 'jre') {
  const html = await net.fetchJson(TUNA_DIR(major, kind), {
    raw: true,
    timeout: 12000,
    headers: { 'User-Agent': 'Mozilla/5.0 (SWUSTMCL)' },
  });
  const prefix = `OpenJDK${major}U-${kind}_x64_windows_hotspot_`;
  const re = new RegExp(escapeRegExp(prefix) + '[\\w.\\-]+\\.zip', 'g');
  const names = [...new Set(String(html).match(re) || [])];
  if (!names.length) throw new Error('清华镜像目录里没有可用文件');
  names.sort();
  return names[names.length - 1];
}

/** Adoptium 官方 API：返回 GitHub 直链 */
async function adoptiumLink(major, kind = 'jre') {
  const list = await net.fetchJson(ADOPTIUM_API(major, kind), { timeout: 15000 });
  const hit = (Array.isArray(list) ? list : []).find((a) => a.binary && a.binary.package && a.binary.package.link);
  if (!hit) throw new Error('Adoptium API 无可用包');
  return hit.binary.package.link;
}

async function remoteContentLength(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': net.UA } });
    const n = Number(res.headers.get('content-length'));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** 下载 Adoptium 压缩包（清华镜像优先，失败回退官方 API） */
async function downloadAdoptiumZip(major, kind, zipPath, report, signal) {
  const fallbackSize = kind === 'jdk' ? 190 * 1024 * 1024 : 45 * 1024 * 1024;
  const meter = progressUtil.createRateMeter();
  let received = 0;
  const reportBytes = (label, bytes, totalSize) => {
    const total = totalSize || fallbackSize;
    const now = Date.now();
    meter.update(bytes, now);
    report('download', `${label} ${(bytes / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB · ${meter.text()}`, Math.min(90, 5 + Math.round((bytes / total) * 85)));
  };
  let usedMirror = true;
  let lastErr = null;
  try {
    const name = await tunaLatestName(major, kind);
    const url = TUNA_DIR(major, kind) + name;
    const size = await remoteContentLength(url);
    report('download', `下载 ${name}（清华镜像）`, 5);
    await net.download(url, zipPath, {
      retries: 2,
      timeout: 30000,
      signal,
      onBytes: (n) => {
        // onBytes 是本次增量，内部维护已接收字节
        received = Math.max(0, received + (Number(n) || 0));
        reportBytes(`下载 ${name}（清华镜像）`, received, size);
      },
    });
  } catch (e) {
    lastErr = e;
    usedMirror = false;
    log.warn('清华镜像失败，切换 Adoptium 官方：' + e.message);
    report('download', '清华镜像失败，切换 Adoptium 官方源', 5);
    const link = await adoptiumLink(major, kind);
    const size = await remoteContentLength(link);
    received = 0;
    meter.reset(0);
    await net.download(link, zipPath, {
      retries: 1,
      timeout: 60000,
      signal,
      onBytes: (n) => {
        received = Math.max(0, received + (Number(n) || 0));
        reportBytes('下载 Adoptium 官方包', received, size);
      },
    });
  }
  if (lastErr && !usedMirror) log.info('Adoptium 官方源下载成功');
  return { usedMirror };
}

async function installAdoptium(major, kind, report, options = {}) {
  const runtimeDirName = options.legacyJre ? `java-${major}` : `adoptium-${kind}-${major}`;
  const runtimeRoot = path.join(settingsLib.all().mcDir, 'runtime', runtimeDirName);
  const existing = scanRuntime(runtimeRoot);
  if (existing) {
    report('done', `Java ${major} 运行时已存在`, 100);
    return { path: existing, existing: true };
  }
  const runtimeParent = path.dirname(runtimeRoot);
  fs.mkdirSync(runtimeParent, { recursive: true });
  try { fs.rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 }); } catch {}
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const zipPath = path.join(runtimeParent, `adoptium-${kind}-${major}.zip`);
  try {
    try { await fsp.unlink(zipPath); } catch {}
    report('download', `准备下载 Java ${major} ${kind.toUpperCase()}（Adoptium）`, 3);
    const { usedMirror } = await downloadAdoptiumZip(major, kind, zipPath, report, options.signal);
    report('extract', '解压运行时…', 92);
    try {
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(runtimeRoot, true);
    } catch (e) {
      throw new Error('解压失败：' + e.message);
    } finally {
      try { await fsp.unlink(zipPath); } catch {}
    }
    const exe = scanRuntime(runtimeRoot);
    if (!exe) throw new Error('解压后未找到 javaw.exe');
    log.info(`Java ${major} ${kind.toUpperCase()} 安装完成：${exe}${usedMirror ? '（清华镜像）' : '（官方源）'}`);
    report('done', `Java ${major} ${kind.toUpperCase()} 就绪`, 100);
    return { path: exe, existing: false };
  } catch (e) {
    try { await fsp.unlink(zipPath); } catch {}
    throw e;
  }
}

async function installMojang(major, report, options = {}) {
  const runtimeRoot = path.join(settingsLib.all().mcDir, 'runtime', `mojang-jre-${major}`);
  const existing = scanRuntime(runtimeRoot);
  if (existing) {
    report('done', `Java ${major}（Mojang）运行时已存在`, 100);
    return { path: existing, existing: true };
  }
  report('download', `获取 Mojang Java ${major} 运行时清单…`, 2);
  const component = MOJANG_COMPONENTS[major];
  if (!component) {
    const supported = Object.keys(MOJANG_COMPONENTS).map(Number).join(' / ');
    throw new Error(`Mojang 不提供 Java ${major} 运行时（可选 Java ${supported}）`);
  }
  const all = await net.fetchJson(MOJANG_ALL, { timeout: 15000, retries: 1 });
  const platforms = all && (all['windows-x64'] || (all.platforms && all.platforms['windows-x64']));
  const list = platforms && platforms[component];
  const hit = Array.isArray(list) ? list.find((x) => x && x.manifest && x.manifest.url) : null;
  if (!hit) throw new Error(`Mojang runtime 中没有 windows-x64 的 ${component}`);
  const manifest = await net.fetchJson(hit.manifest.url, { timeout: 15000, retries: 1 });
  const files = [];
  let totalBytes = 0;
  for (const [rel, info] of Object.entries((manifest && manifest.files) || {})) {
    if (!info || info.type !== 'file') continue;
    const raw = info.downloads && info.downloads.raw;
    if (!raw || !raw.url) continue;
    files.push({ rel, url: raw.url, size: Number(raw.size) || 0, sha1: String(raw.sha1 || '') });
    totalBytes += Number(raw.size) || 0;
  }
  if (!files.length) throw new Error('Mojang runtime manifest 中没有可下载文件');

  try { fs.rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 }); } catch {}
  fs.mkdirSync(runtimeRoot, { recursive: true });
  let received = 0;
  let lastReport = 0;
  const meter = progressUtil.createRateMeter();
  const reportProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 160 && received < totalBytes) return;
    lastReport = now;
    meter.update(received, now);
    report('download', `下载 Java ${major} 运行时（Mojang）${(received / 1048576).toFixed(1)}/${Math.max(1, totalBytes / 1048576).toFixed(1)} MB · ${meter.text()}`, Math.min(95, 5 + Math.round((received / Math.max(1, totalBytes)) * 88)));
  };
  reportProgress(true);
  const concurrency = net.effectiveDownloadConcurrency({ taskCount: files.length, smallFileRatio: 0.8 });
  await net.pool(files, concurrency, async (file) => {
    if (options.signal && options.signal.aborted) {
      const e = new Error('已取消'); e.aborted = true; throw e;
    }
    const dest = path.join(runtimeRoot, file.rel.split('/').join(path.sep));
    const resolved = path.resolve(dest);
    if (!resolved.startsWith(path.resolve(runtimeRoot) + path.sep)) return;
    await fsp.mkdir(path.dirname(resolved), { recursive: true });
    await net.download(file.url, resolved, {
      expectedSize: file.size,
      expectedSha1: file.sha1,
      retries: 2,
      timeout: 30000,
      signal: options.signal,
      onBytes: (n) => {
        received += n;
        reportProgress();
      },
    });
  });
  report('extract', '校验运行时文件…', 97);
  const exe = scanRuntime(runtimeRoot);
  if (!exe) throw new Error('Mojang 运行时解压后未找到 javaw.exe');
  log.info(`Java ${major}（Mojang）安装完成：${exe}`);
  report('done', `Java ${major}（Mojang）就绪`, 100);
  return { path: exe, existing: false };
}

/**
 * 手动安装 Java：vendor = adoptium | mojang; kind = jre | jdk（Mojang 仅 JRE）。
 */
async function installJava({ vendor = 'adoptium', major = 21, kind = 'jre', onProgress, signal } = {}) {
  const v = vendor === 'mojang' ? 'mojang' : 'adoptium';
  const m = Math.max(8, Math.min(30, Math.round(Number(major) || 21)));
  const k = v === 'mojang' ? 'jre' : (kind === 'jdk' ? 'jdk' : 'jre');
  const report = (stage, message, percent) => {
    if (onProgress) onProgress({ stage, message, percent, major: m, vendor: v, kind: k });
  };
  const res = v === 'mojang'
    ? await installMojang(m, report, { signal })
    : await installAdoptium(m, k, report, { signal });
  return { ...res, vendor: v, major: m, kind: k };
}

/**
 * 确保指定 major 的 Java 可用；没有则自动下载（Adoptium JRE，保持旧目录 runtime/java-<major>）。
 * @returns {Promise<string|null>} javaw.exe 绝对路径
 */
async function ensureJava(major, onProgress, options = {}) {
  major = Number(major) || 21;
  const report = (stage, message, percent) => onProgress && onProgress({ stage, message, percent, major });
  const res = await installAdoptium(major, 'jre', report, { legacyJre: true, signal: options.signal });
  return res.path || null;
}

module.exports = { installJava, ensureJava, scanRuntime, MOJANG_COMPONENTS };
