'use strict';
/**
 * 存储总览：统计游戏实例、共享资源、缓存与启动器数据占用，
 * 供设置页的存储可视化面板使用。结果落盘缓存，进入页面直接展示上次结果，
 * 只有用户点击「更新」才会重新全盘统计。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { app } = require('electron');

const settingsLib = require('./settings');
const dirsLib = require('./dirs');
const versions = require('./versions');
const content = require('./content');

const CACHE_VERSION = 3;
let memoryCache = null;
let memoryLoaded = false;
let running = null;

function cacheFilePath() {
  try { return path.join(app.getPath('userData'), 'storage-overview.json'); } catch { return ''; }
}

function readDiskCache() {
  if (memoryLoaded) return memoryCache;
  memoryLoaded = true;
  const file = cacheFilePath();
  if (!file) return null;
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (obj && obj.version === CACHE_VERSION && obj.data && Array.isArray(obj.data.categories) && Array.isArray(obj.data.instances)) {
      memoryCache = obj.data;
      return memoryCache;
    }
  } catch {}
  memoryCache = null;
  return null;
}

function writeDiskCache(data) {
  memoryCache = data;
  memoryLoaded = true;
  const file = cacheFilePath();
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: CACHE_VERSION, data }), 'utf8');
  } catch {}
}

function inside(child, parent) {
  try {
    const c = path.resolve(child);
    const p = path.resolve(parent);
    const lowC = c.toLowerCase();
    const lowP = p.toLowerCase();
    return lowC === lowP || lowC.startsWith(lowP + path.sep);
  } catch {
    return false;
  }
}

async function walkStats(root, options = {}) {
  const { maxDepth = 6, skip = [] } = options;
  const skipList = (skip || []).filter(Boolean).map((p) => path.resolve(p).toLowerCase());
  let bytes = 0;
  let files = 0;
  const walk = async (dir, depth) => {
    if (depth > maxDepth) return;
    let ents;
    try {
      ents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const full = path.join(dir, ent.name);
      const low = path.resolve(full).toLowerCase();
      if (skipList.some((s) => low === s || low.startsWith(s + path.sep))) continue;
      try {
        if (ent.isDirectory()) {
          await walk(full, depth + 1);
        } else if (ent.isFile()) {
          const st = await fsp.stat(full);
          bytes += st.size;
          files += 1;
        }
      } catch {}
    }
  };
  if (skipList.includes(path.resolve(root).toLowerCase())) return { bytes: 0, files: 0 };
  await walk(path.resolve(root), 0);
  return { bytes, files };
}

async function computeOverview() {
  const settings = settingsLib.all();
  const gameDirs = dirsLib.all(settings);
  const primaryDir = gameDirs.length ? gameDirs[0].path : (settings.mcDir || '');

  // 只统计当前「游戏存储位置」（主目录），避免把其它启动器目录的 libraries/assets 混进来
  const list = primaryDir
    ? versions.listInstalled([{ path: primaryDir, name: '主目录', kind: 'primary' }])
    : [];
  const instances = [];
  let index = 0;
  const worker = async () => {
    while (index < list.length) {
      const v = list[index++];
      let size = 0;
      try {
        size = (await walkStats(v.instDir || path.join(v.dir, 'versions', v.id), { maxDepth: 12 })).bytes;
      } catch {}
      instances.push({
        id: v.id,
        name: v.displayName || v.id,
        dir: v.dir,
        instDir: v.instDir || '',
        dirName: v.dirName || '',
        mcVersion: v.mcVersion || '',
        loader: v.loader || '',
        size,
      });
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  instances.sort((a, b) => b.size - a.size);

  const versionsDir = primaryDir ? path.join(primaryDir, 'versions') : '';
  const instancesOpenPath = versionsDir && fs.existsSync(versionsDir) ? versionsDir : primaryDir;
  const librariesDir = primaryDir ? path.join(primaryDir, 'libraries') : '';
  const assetsDir = primaryDir ? path.join(primaryDir, 'assets') : '';
  const runtimeDir = primaryDir ? path.join(primaryDir, 'runtime') : '';
  let librariesBytes = 0;
  let assetsBytes = 0;
  if (librariesDir) {
    try { librariesBytes = (await walkStats(librariesDir, { maxDepth: 12 })).bytes; } catch {}
  }
  if (runtimeDir && fs.existsSync(runtimeDir)) {
    try { librariesBytes += (await walkStats(runtimeDir, { maxDepth: 12 })).bytes; } catch {}
  }
  if (assetsDir) {
    try { assetsBytes = (await walkStats(assetsDir, { maxDepth: 12 })).bytes; } catch {}
  }

  let cacheBytes = 0;
  let cachePath = '';
  try {
    const info = content.cacheInfo();
    cacheBytes = Number(info && info.size) || 0;
    cachePath = (info && info.dir) || '';
  } catch {}

  let userData = '';
  try { userData = app.getPath('userData'); } catch {}
  const logsDir = userData ? path.join(userData, 'logs') : '';
  const updatesDir = userData ? path.join(userData, 'updates') : '';
  let logsBytes = 0;
  let updatesBytes = 0;
  let launcherBytes = 0;
  if (userData) {
    logsBytes = (await walkStats(logsDir, { maxDepth: 8 })).bytes;
    updatesBytes = updatesDir && fs.existsSync(updatesDir) ? (await walkStats(updatesDir, { maxDepth: 10 })).bytes : 0;
    const skip = [logsDir, updatesDir];
    if (cachePath && inside(cachePath, userData)) skip.push(cachePath);
    launcherBytes = (await walkStats(userData, { maxDepth: 8, skip })).bytes;
  }

  const instanceBytes = instances.reduce((sum, x) => sum + (Number(x.size) || 0), 0);
  const logsOpenPath = logsDir && fs.existsSync(logsDir) ? logsDir : userData;
  const updatesOpenPath = updatesDir && fs.existsSync(updatesDir) ? updatesDir : userData;
  let cacheOpenPath = cachePath;
  if (!cacheOpenPath) {
    try { cacheOpenPath = content.cacheDir(); } catch {}
  }

  const categories = [
    { id: 'instances', label: '实例数据', bytes: instanceBytes, path: instancesOpenPath },
    { id: 'libraries', label: '运行库', bytes: librariesBytes, path: librariesDir || primaryDir },
    { id: 'assets', label: '游戏资源', bytes: assetsBytes, path: assetsDir || primaryDir },
    { id: 'cache', label: '下载缓存', bytes: cacheBytes, path: cacheOpenPath },
    { id: 'launcher', label: '启动器数据', bytes: launcherBytes, path: userData },
    { id: 'logs', label: '日志记录', bytes: logsBytes, path: logsOpenPath },
    { id: 'updates', label: '更新缓存', bytes: updatesBytes, path: updatesOpenPath },
  ];
  const total = categories.reduce((sum, c) => sum + c.bytes, 0);
  return { total, updatedAt: Date.now(), categories, instances };
}

async function overview(options = {}) {
  const force = Boolean(options && options.force);
  if (running) return running;
  if (!force) {
    const cached = readDiskCache();
    if (cached) return cached;
  }
  running = computeOverview()
    .then((data) => {
      writeDiskCache(data);
      return data;
    })
    .finally(() => { running = null; });
  return running;
}

function invalidate() {
  memoryCache = null;
  memoryLoaded = false;
  const file = cacheFilePath();
  if (file) {
    try { fs.unlinkSync(file); } catch {}
  }
}

module.exports = { overview, invalidate, walkStats };
