'use strict';
/**
 * 主进程文件系统小工具。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

/**
 * 异步统计目录体积。
 * 关键：逐项 await 让出事件循环 —— 同步递归遍历几万文件会把主进程堵死，
 * 期间所有 IPC（下拉/点击/列表）都会无响应。
 */
async function dirSize(dir, options = {}) {
  const { depth = 0, maxDepth = 4, filesOnly = false } = options;
  if (depth > maxDepth) return 0;
  let total = 0;
  let ents = [];
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += await dirSize(full, { depth: depth + 1, maxDepth, filesOnly });
      else if (!filesOnly || e.isFile()) total += (await fsp.stat(full)).size;
    } catch {}
  }
  return total;
}

/** 同步计算文件 SHA-1；调用方自行处理读取失败。 */
function sha1FileSync(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

module.exports = { dirSize, sha1FileSync };
