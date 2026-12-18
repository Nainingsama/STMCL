'use strict';
/**
 * 实例资源浏览：资源包 / 光影 / 截图。
 * 隔离实例读 versions/<id>/<folder>，共享实例读游戏根目录。
 * 截图用 nativeImage 生成 320px 缩略图（dataURL），避免渲染层直读本地文件。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { nativeImage } = require('electron');
const AdmZip = require('adm-zip');

const safe = require('./safe');
const dirs = require('./dirs');
const versionLib = require('./versions');

const KINDS = {
  resourcepacks: { folder: 'resourcepacks', exts: ['.zip'] },
  shaderpacks: { folder: 'shaderpacks', exts: ['.zip'] },
  screenshots: { folder: 'screenshots', exts: ['.png', '.jpg', '.jpeg'] },
};

function gameDirOf(dir, id) {
  const inst = versionLib.instanceDir(dir, id);
  if (versionLib.ymclLayout(dir)) return inst;
  return dirs.isIsolatedInstance(inst) ? inst : dir;
}

/**
 * @param {string} dir 游戏根目录
 * @param {string} id 实例名
 * @param {string} kind resourcepacks|shaderpacks|screenshots
 * @param {boolean} withThumbs 是否生成截图缩略图
 */
const thumbCache = new Map(); // key -> dataURL
const packThumbCache = new Map(); // 资源包 / 光影包内置图标
const countCache = new Map(); // folder|kind -> {t,count}
const PACK_ICONS = {
  resourcepacks: ['pack.png', 'icon.png', 'logo.png', 'pack.jpg', 'icon.jpg'],
  shaderpacks: ['shaders/pack.png', 'pack.png', 'icon.png', 'logo.png', 'shaders/icon.png'],
};

function imageThumb(buf, maxW = 160) {
  if (!buf || !buf.length || buf.length > 2 * 1024 * 1024) return '';
  try {
    const img = nativeImage.createFromBuffer(buf);
    if (!img || img.isEmpty()) return '';
    const s0 = img.getSize();
    if (!s0.width || !s0.height) return '';
    const w = Math.min(maxW, s0.width);
    const h = Math.max(1, Math.round(s0.height * (w / s0.width)));
    return img.resize({ width: w, height: h, quality: 'good' }).toDataURL();
  } catch {
    return '';
  }
}

function packThumbOf(fp, st, kind, isDir) {
  const candidates = PACK_ICONS[kind];
  if (!candidates) return '';
  const key = `${fp}|${st.size}|${st.mtimeMs}`;
  if (packThumbCache.has(key)) return packThumbCache.get(key);
  let out = '';
  try {
    if (isDir) {
      for (const rel of candidates) {
        const file = path.join(fp, ...rel.split('/'));
        try {
          const s = fs.statSync(file);
          if (!s.isFile() || s.size > 2 * 1024 * 1024) continue;
          out = imageThumb(fs.readFileSync(file));
          if (out) break;
        } catch {}
      }
    } else if (/\.zip$/i.test(fp) && st.size <= 100 * 1024 * 1024) {
      const zip = new AdmZip(fp);
      const entries = zip.getEntries();
      for (const rel of candidates) {
        const ent = entries.find((e) => String(e.entryName || '').replace(/\\/g, '/').toLowerCase() === rel);
        if (!ent) continue;
        const size = Number((ent.header && ent.header.size) || 0);
        if (size > 2 * 1024 * 1024) continue;
        const buf = ent.getData();
        if (buf && buf.length <= 2 * 1024 * 1024) out = imageThumb(buf);
        if (out) break;
      }
    }
  } catch {
    out = '';
  }
  if (packThumbCache.size > 300) packThumbCache.clear();
  packThumbCache.set(key, out);
  return out;
}

async function list(dir, id, kind, withThumbs = true) {
  const spec = KINDS[kind];
  if (!spec) throw new Error('未知资源类型');
  const root = gameDirOf(dir, id);
  const folder = path.join(root, spec.folder);
  let names = [];
  try { names = await fsp.readdir(folder); } catch { return { folder, items: [], root }; }

  const items = [];
  let processed = 0;
  for (const n of names) {
    const fp = path.join(folder, n);
    let st;
    try { st = await fsp.stat(fp); } catch { continue; }
    processed += 1;
    if (processed % 8 === 0) await new Promise((r) => setImmediate(r)); // 让出主进程，避免大截图目录卡死
    if (st.isDirectory()) {
      const item = { name: n, path: fp, size: 0, mtime: st.mtimeMs, dir: true };
      if (PACK_ICONS[kind]) {
        const t = packThumbOf(fp, st, kind, true);
        if (t) item.thumb = t;
      }
      items.push(item);
      continue;
    }
    const ext = path.extname(n).toLowerCase();
    if (spec.exts.length && !spec.exts.includes(ext)) continue;
    const it = { name: n, path: fp, size: st.size, mtime: st.mtimeMs, dir: false };
    if (PACK_ICONS[kind]) {
      const t = packThumbOf(fp, st, kind, false);
      if (t) it.thumb = t;
    }
    if (kind === 'screenshots' && withThumbs) {
      const key = `${fp}|${st.size}|${st.mtimeMs}`;
      if (thumbCache.has(key)) {
        it.thumb = thumbCache.get(key);
      } else {
        try {
          const img = nativeImage.createFromPath(fp);
          if (img && !img.isEmpty()) {
            const s0 = img.getSize();
            if (s0.width > 0) {
              const w = 320;
              const h = Math.max(1, Math.round(s0.height * (w / s0.width)));
              it.thumb = img.resize({ width: w, height: h, quality: 'good' }).toDataURL();
              thumbCache.set(key, it.thumb);
              if (thumbCache.size > 240) thumbCache.delete(thumbCache.keys().next().value);
            }
          }
        } catch {}
      }
    }
    items.push(it);
  }
  return { folder, items, root };
}

/** 只统计数量，不生成缩略图/不做 stat，供概览页异步读取 */
async function count(dir, id, kind) {
  const spec = KINDS[kind];
  if (!spec) throw new Error('未知资源类型');
  const root = gameDirOf(dir, id);
  const folder = path.join(root, spec.folder);
  const key = `${folder}|${kind}`;
  const hit = countCache.get(key);
  if (hit && Date.now() - hit.t < 4000) return { folder, root, count: hit.count };
  let count = 0;
  try {
    const ents = await fsp.readdir(folder, { withFileTypes: true });
    for (const e of ents) {
      if (e.isDirectory()) { count += 1; continue; }
      const ext = path.extname(e.name).toLowerCase();
      if (!spec.exts.length || spec.exts.includes(ext)) count += 1;
    }
  } catch {}
  countCache.set(key, { t: Date.now(), count });
  return { folder, root, count };
}

const TRASHABLE = ['resourcepacks', 'shaderpacks', 'screenshots'];
const PREVIEW_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

/** 校验待删除文件确实位于某个资源目录内，避免误删 */
function assertTrashable(file) {
  const p = path.resolve(String(file || ''));
  const parts = p.split(path.sep).map((x) => x.toLowerCase());
  if (!TRASHABLE.some((d) => parts.includes(d))) throw new Error('该文件不在资源目录内，拒绝删除');
  return p;
}

/** 读取原尺寸截图 dataURL，供详情页双击查看大图 */
async function preview(file) {
  const p = path.resolve(String(file || ''));
  const parts = p.split(path.sep).map((x) => x.toLowerCase());
  if (!parts.includes('screenshots')) throw new Error('该文件不在截图目录内');
  const ext = path.extname(p).toLowerCase();
  const mime = PREVIEW_MIME[ext];
  if (!mime) throw new Error('仅支持查看 PNG / JPG 截图');
  let st;
  try { st = await fsp.stat(p); } catch { throw new Error('截图文件不存在'); }
  if (!st.isFile()) throw new Error('截图文件不存在');
  if (st.size > 64 * 1024 * 1024) throw new Error('截图文件过大，无法预览');
  const buf = await fsp.readFile(p);
  return {
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    size: st.size,
    mtime: st.mtimeMs,
  };
}

module.exports = { list, count, preview, assertTrashable, KINDS };
