'use strict';
/**
 * 每实例独立日志：userData/logs/instances/<实例目录名>-<目录哈希>.log
 * 以「实例目录绝对路径」区分实例：不同游戏目录下同名实例不会共用日志，
 * 改名后同步迁移日志文件。单文件超过 2MB 自动截断保留后半。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AGE_DAYS = 30;

function dir() {
  return path.join(app.getPath('userData'), 'logs', 'instances');
}

function safeText(value) {
  return String(value || 'unknown').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 48) || 'instance';
}

function keyOf(instanceDir) {
  const resolved = path.resolve(String(instanceDir || 'unknown'));
  const hash = crypto.createHash('sha1').update(resolved.toLowerCase()).digest('hex').slice(0, 12);
  return `${safeText(path.basename(resolved))}-${hash}`;
}

function fileOf(instanceDir) {
  const hashed = path.join(dir(), keyOf(instanceDir) + '.log');
  // 兼容旧版按实例名保存的日志文件（如 SWUSTMC-特供包.log）
  try {
    const legacy = path.join(dir(), `${safeText(path.basename(path.resolve(String(instanceDir || 'unknown'))))}.log`);
    if (!fs.existsSync(hashed) && legacy !== hashed && fs.existsSync(legacy)) return legacy;
  } catch {}
  return hashed;
}

function append(instanceDir, line) {
  if (!instanceDir) return;
  const text = String(line || '').replace(/\s+$/, '');
  if (!text) return;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const f = fileOf(instanceDir);
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    fs.appendFileSync(f, `[${t}] ${text}\n`, 'utf8');
    let size = 0;
    try { size = fs.statSync(f).size; } catch {}
    if (size > MAX_BYTES) {
      const tail = fs.readFileSync(f, 'utf8').slice(-Math.floor(MAX_BYTES / 2));
      fs.writeFileSync(f, tail, 'utf8');
    }
  } catch {}
}

/** 读取某实例日志尾部（默认最后 500 行），返回行号起点供界面显示 */
function tail(instanceDir, lines = 500) {
  const f = fileOf(instanceDir);
  const limit = Math.max(1, Math.min(10000, Math.round(Number(lines) || 500)));
  try {
    const raw = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    const all = raw.split('\n');
    if (all.length && all[all.length - 1] === '') all.pop();
    const slice = all.slice(-limit);
    return {
      file: f,
      lines: slice,
      exists: true,
      total: all.length,
      start: Math.max(1, all.length - slice.length + 1),
    };
  } catch {
    return { file: f, lines: [], exists: false, total: 0, start: 1 };
  }
}

function clear(instanceDir) {
  let removed = false;
  const base = path.resolve(String(instanceDir || 'unknown'));
  const candidates = [
    path.join(dir(), keyOf(instanceDir) + '.log'),
    path.join(dir(), `${safeText(path.basename(base))}.log`),
  ];
  for (const f of new Set(candidates)) {
    try {
      fs.unlinkSync(f);
      removed = true;
    } catch {}
  }
  return removed;
}

/** 实例改名后迁移日志文件（按实例目录区分，新旧目录不同） */
function rename(oldDir, newDir) {
  try {
    const from = fileOf(oldDir);
    const to = fileOf(newDir);
    if (!fs.existsSync(from) || from === to) return false;
    fs.mkdirSync(dir(), { recursive: true });
    if (!fs.existsSync(to)) {
      fs.renameSync(from, to);
    } else {
      fs.appendFileSync(to, fs.readFileSync(from));
      try { fs.unlinkSync(from); } catch {}
    }
    return true;
  } catch {
    return false;
  }
}

/** 自动清除超过 30 天的日志文件（覆盖 userData/logs 下全部 .log） */
async function cleanupOldLogs(options = {}) {
  const days = Math.max(1, Number(options.days) || MAX_AGE_DAYS);
  const root = path.join(app.getPath('userData'), 'logs');
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  let removed = 0;
  let bytes = 0;
  const walk = async (folder) => {
    let ents = [];
    try { ents = await fsp.readdir(folder, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const full = path.join(folder, ent.name);
      try {
        if (ent.isDirectory()) {
          await walk(full);
        } else if (ent.isFile() && /\.log$/i.test(ent.name)) {
          const st = await fsp.stat(full);
          if (st.mtimeMs < cutoff) {
            await fsp.unlink(full);
            removed += 1;
            bytes += st.size;
          }
        }
      } catch {}
    }
  };
  await walk(root);
  return { removed, bytes };
}

module.exports = { append, tail, clear, rename, fileOf, keyOf, cleanupOldLogs, dir, MAX_AGE_DAYS };
