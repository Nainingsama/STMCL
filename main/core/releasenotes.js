'use strict';
/**
 * 更新日志读取：解析 CHANGELOG.md，优先取当前版本的一段，供首页公告卡片使用。
 * 打包后 CHANGELOG.md 位于 resources/app/CHANGELOG.md。
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function candidates() {
  const list = [];
  try { list.push(path.join(__dirname, '..', '..', 'CHANGELOG.md')); } catch {}
  try {
    if (process.resourcesPath) list.push(path.join(process.resourcesPath, 'app', 'CHANGELOG.md'));
  } catch {}
  return list;
}

function parse(md) {
  const all = [];
  const parts = md.split(/^## \[/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const head = (nl >= 0 ? part.slice(0, nl) : part).trim();
    const body = nl >= 0 ? part.slice(nl + 1) : '';
    const hm = head.match(/^([^\]]+)\](?:\s*-\s*(.*))?$/);
    if (!hm) continue;
    const version = String(hm[1] || '').trim();
    if (!version || /^unreleased$/i.test(version)) continue;
    const lines = body
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^[-*]\s+/.test(x));
    all.push({
      version,
      date: String(hm[2] || '').trim(),
      items: lines.slice(0, 30).map((x) => x.replace(/^[-*]\s+/, '').replace(/\*\*/g, '')),
    });
  }
  return all;
}


function latest() {
  // 公告是“当前版本更新了什么”，不能跨版本阶段按语义版本取最大：
  // 旧 1.2.38 的版本号永远大于 0.1.x，会导致 0.x 公告一直显示 1.2.38。
  let current = '';
  try { current = String(app.getVersion() || '').replace(/^v/, ''); } catch {}
  for (const file of candidates()) {
    try {
      const all = parse(fs.readFileSync(file, 'utf8'));
      if (!all.length) continue;
      const top = all.find((item) => item.version === current) || all[0];
      return { ok: true, version: top.version, date: top.date, items: top.items };
    } catch {}
  }
  return { ok: false, version: '', date: '', items: [] };
}

function all() {
  for (const file of candidates()) {
    try {
      const entries = parse(fs.readFileSync(file, 'utf8'));
      if (entries.length) return { ok: true, entries };
    } catch {}
  }
  return { ok: false, entries: [] };
}

module.exports = { latest, all, parse };
