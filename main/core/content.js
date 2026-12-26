'use strict';
/**
 * 资源（模组 / 光影 / 材质包 / 数据包）搜索与安装：Modrinth 为主，
 * CurseForge 为辅（个人域必须由用户在设置里填写自己的 API Key，不内置 Key；站点型域走站点中转）。
 *
 * 安装目标：指定实例。按实例的 MC 版本与加载器过滤，模组放 mods/，
 * 光影 shaderpacks/，材质 resourcepacks/。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { app } = require('electron');

const net = require('./net');
const safe = require('./safe');
const settingsLib = require('./settings');
const versionLib = require('./versions');
const domains = require('./domains');
const log = require('./log');

const MODRINTH = 'https://api.modrinth.com/v2';

/**
 * MC百科 中文译名桥接：中文关键词 → 英文原名候选。
 * 解析 search.mcmod.cn 的结果条目（标题形如「中文名 (English Name)」）。
 * 用于资源搜索：Modrinth/CF 都以英文索引，中文先经此翻译。
 */
const translation = require('./translation');

// 资源搜索/版本列表缓存：内存命中优先，同时落盘，重启后仍能加速。
const SEARCH_TTL = 30 * 60 * 1000;
// 更旧的缓存用于「先展示再后台刷新」和网络失败兜底，避免打开页面先干等。
const SEARCH_STALE_TTL = 24 * 60 * 60 * 1000;
const VERSIONS_TTL = 60 * 60 * 1000;
let searchCache = new Map();
let versionsCache = new Map();
let metaCache = new Map();
let aliasCache = new Map();
let localizeCache = new Map();
let diskCacheLoaded = false;
const persistTimers = new Map();

function defaultCacheDir() {
  return path.join(app.getPath('userData'), 'stmcl-cache');
}

function isSafeCacheDir(dir) {
  try {
    const resolved = path.resolve(String(dir || ''));
    const root = path.parse(resolved).root;
    if (!resolved || resolved === root) return false;
    const lower = resolved.toLowerCase();
    const userData = path.resolve(app.getPath('userData')).toLowerCase();
    const home = path.resolve(require('os').homedir()).toLowerCase();
    let mcDir = '';
    try {
      const d = settingsLib.all().mcDir;
      if (d) mcDir = path.resolve(d).toLowerCase();
    } catch {}
    for (const forbidden of [userData, home, mcDir]) {
      if (!forbidden) continue;
      if (lower === forbidden) return false;
      // 不能选择受保护目录的上级目录（例如启动器目录、磁盘根目录）
      if (forbidden.startsWith(lower + path.sep)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function cacheDir() {
  let custom = '';
  try { custom = String((settingsLib.all() || {}).downloadCacheDir || '').trim(); } catch {}
  const dir = custom ? path.resolve(custom) : defaultCacheDir();
  return isSafeCacheDir(dir) ? dir : defaultCacheDir();
}

function collectDirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        files += 1;
        try { bytes += fs.statSync(p).size; } catch {}
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

function cacheInfo() {
  const dir = cacheDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const st = collectDirStats(dir);
  return { dir, size: st.bytes, files: st.files };
}

function clearCache() {
  for (const timer of persistTimers.values()) {
    try { clearTimeout(timer); } catch {}
  }
  persistTimers.clear();
  searchCache.clear();
  versionsCache.clear();
  metaCache.clear();
  aliasCache.clear();
  localizeCache.clear();
  diskCacheLoaded = true; // 保持空缓存，避免重新读回旧文件
  const dir = cacheDir();
  if (!isSafeCacheDir(dir)) throw new Error('缓存目录不可用或路径不安全，已取消清除');
  let removed = 0;
  let bytes = 0;
  try {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      try {
        if (ent.isDirectory()) {
          const st = collectDirStats(p);
          removed += st.files;
          bytes += st.bytes;
          fs.rmSync(p, { recursive: true, force: true });
        } else if (ent.isFile()) {
          let sz = 0;
          try { sz = fs.statSync(p).size; } catch {}
          fs.rmSync(p, { force: true });
          removed += 1;
          bytes += sz;
        }
      } catch {}
    }
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  } catch {}
  return { ok: true, dir, removed, bytes };
}

function cacheFile(name) {
  return path.join(cacheDir(), name);
}

function loadDiskCache(name, maxAgeMs, maxSize) {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(name), 'utf8'));
    const now = Date.now();
    const entries = Object.entries(raw)
      .filter(([, v]) => v && typeof v.at === 'number' && now - v.at <= maxAgeMs)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, maxSize);
    return new Map(entries);
  } catch {
    return new Map();
  }
}

function ensureDiskCache() {
  if (diskCacheLoaded) return;
  diskCacheLoaded = true;
  try {
    searchCache = loadDiskCache('content-search.json', SEARCH_STALE_TTL, 120);
    versionsCache = loadDiskCache('content-versions.json', 7 * 24 * 60 * 60 * 1000, 30);
    metaCache = loadDiskCache('content-meta.json', 7 * 24 * 60 * 60 * 1000, 60);
    aliasCache = loadDiskCache('content-alias.json', 7 * 24 * 60 * 60 * 1000, 300);
    localizeCache = loadDiskCache('content-localize.json', 7 * 24 * 60 * 60 * 1000, 600);
  } catch {
    // 用户数据目录不可用时退回纯内存缓存
  }
}

function persistCache(name, map) {
  const prev = persistTimers.get(name);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    persistTimers.delete(name);
    try {
      const payload = JSON.stringify(Object.fromEntries(map));
      fsp.mkdir(cacheDir(), { recursive: true })
        .then(() => fsp.writeFile(cacheFile(name), payload, 'utf8'))
        .catch(() => {});
    } catch {}
  }, 800);
  if (timer.unref) timer.unref();
  persistTimers.set(name, timer);
}

function cacheGet(map, key, ttlMs) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMs) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(map, key, value, maxSize = 100, persistName = '') {
  map.set(key, { at: Date.now(), value });
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  if (persistName) persistCache(persistName, map);
}

/** 数据包仅由 Modrinth 提供；CurseForge 没有对应的独立数据包分类。 */
function normalizeQuery(q) {
  const out = { ...(q || {}) };
  if (out.type === 'datapack') out.source = 'modrinth';
  else if (!out.source) out.source = 'modrinth';
  return out;
}

/** 搜索缓存键：按「实际会发给接口的筛选条件」归一化，避免空关键词时不同筛选命中不了同一份缓存。 */
function searchCacheKey(q) {
  const source = q.source || 'modrinth';
  const type = q.type || 'mod';
  const query = String(q.query || '').trim().toLowerCase();
  const limit = Math.min(50, Math.max(5, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);
  const effectiveGv = String(q.gameVersion || '');
  const effectiveLoader = (source !== 'curseforge' && type === 'mod')
    ? String(q.loader || '').toLowerCase() : '';
  return [source, type, query, effectiveGv, effectiveLoader, limit, offset].join('\u0000');
}

function legacySearchCacheKey(q) {
  const limit = Math.min(50, Math.max(5, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);
  return [
    q.source || 'modrinth', q.type || 'mod', String(q.query || '').trim().toLowerCase(),
    q.gameVersion || '', q.loader || '', limit, offset,
  ].join('\u0000');
}

function findSearchCache(q) {
  ensureDiskCache();
  const key = searchCacheKey(q);
  let hit = searchCache.get(key);
  if (!hit) {
    const oldKey = legacySearchCacheKey(q);
    if (oldKey !== key) hit = searchCache.get(oldKey);
  }
  if (!hit) return null;
  const age = Date.now() - hit.at;
  if (age > SEARCH_STALE_TTL) return null;
  return { key, hit, age, stale: age > SEARCH_TTL };
}

const SEARCH_LOCALIZATION_VERSION = 8;

function searchResultNeedsLocalization(value) {
  if (!value || value.locVersion !== SEARCH_LOCALIZATION_VERSION) return true;
  const hits = Array.isArray(value.hits) ? value.hits : [];
  return hits.some((hit) => !hit || !Object.prototype.hasOwnProperty.call(hit, 'localized'));
}

/** 只读缓存（立即返回给界面展示，不等待网络）。 */
function searchCached(q) {
  const found = findSearchCache(normalizeQuery(q || {}));
  if (!found || searchResultNeedsLocalization(found.hit.value)) return null;
  return { ...found.hit.value, __stale: found.stale, __cachedAt: found.hit.at };
}

const MCMOD_SEARCH_BASE = 'https://search.mcmod.cn/s?key=';
const MCMOD_MIRROR_BASE = 'https://mcmod-api.zkitefly.eu.org/s/key=';
const MCMOD_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
let mcmodQueueTail = Promise.resolve();
let mcmodLastAt = 0;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * MC百科搜索页会限流（「搜索太频繁，请稍后再试」），这里串行排队并保留间隔，
 * 遇到限流页自动等待重试，避免并发查询导致整批译名失败。
 */
function mcmodFetchHtml(url, opts = {}) {
  const timeout = Math.max(1000, Number(opts.timeout) || 6000);
  const maxAttempts = Math.max(1, Number(opts.maxAttempts) || 4);
  const run = async () => {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const wait = mcmodLastAt + 180 - Date.now();
      if (wait > 0) await sleepMs(wait);
      mcmodLastAt = Date.now();
      try {
        const html = String(await net.fetchJson(url, {
          raw: true,
          timeout,
          retries: 0,
          headers: {
            'User-Agent': MCMOD_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'zh-CN,zh;q=0.9',
          },
        }));
        if (/搜索太频繁|请稍后再试/.test(html) && !/class\/\d+\.html/.test(html)) {
          mcmodLastAt = Date.now() + 800 + attempt * 400;
          continue;
        }
        return html;
      } catch (e) {
        if (attempt + 1 >= maxAttempts) throw e;
        await sleepMs(500 + attempt * 400);
      }
    }
    return '';
  };
  const pending = mcmodQueueTail.then(run, run);
  mcmodQueueTail = pending.catch(() => {});
  return pending;
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n) || 0));
}

function stripHtmlText(text) {
  return decodeHtmlEntities(String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

/** MC百科标题常用「[缩写] 中文名」格式，展示时去掉前置缩写标签，与 PCL 保持一致。 */
function cleanZhModName(text) {
  return String(text || '')
    .replace(/^\s*(?:\[[^\]]{1,24}\]\s*)+/, '')
    // 搜索结果中的高亮标签会把中文词拆成「时装 盔甲」，合并中文之间的多余空格。
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .trim();
}

/** 解析 search.mcmod.cn 结果页：标题形如「中文名 (English Name)」，附带一段简介。 */
function parseMcmodResults(html) {
  const source = String(html || '');
  const anchorRe = /<a[^>]+href="https?:\/\/www\.mcmod\.cn\/class\/(\d+)\.html"[^>]*>([\s\S]*?)<\/a>/g;
  const out = [];
  const seen = new Set();
  let m;
  while ((m = anchorRe.exec(source)) && out.length < 12) {
    const mcmodId = m[1];
    const title = stripHtmlText(m[2]);
    const pair = title.match(/^(.*?)\s*[（(]([^()（）]{2,90})[)）]\s*$/);
    let zh = '';
    let en = '';
    if (pair) {
      zh = cleanZhModName(pair[1]);
      en = pair[2].trim();
      if (!zh || !en || !/[a-zA-Z]{2,}/.test(en)) continue;
    } else {
      // MC百科没有中文名时标题本身就是英文名，保留该条用于判断「已查询到但无中文译名」。
      en = title.trim();
      if (!en || !/[a-zA-Z]{2,}/.test(en)) continue;
    }
    const key = mcmodId + '|' + en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const tail = source.slice(anchorRe.lastIndex, Math.min(source.length, anchorRe.lastIndex + 900));
    const bodyMatch = tail.match(/^[\s\S]{0,80}?<div class="body">([\s\S]*?)<\/div>/);
    let desc = '';
    if (bodyMatch) {
      desc = stripHtmlText(bodyMatch[1])
        .replace(/\[[^\]]{1,40}\]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (desc.length > 120) desc = desc.slice(0, 120) + '…';
    }
    out.push({ mcmodId, zh, en, desc });
  }
  return out;
}

/** 去掉资源标题末尾的别名括号，如「Just Enough Items (JEI)」→「Just Enough Items」。 */
function stripTrailingAlias(text) {
  let s = String(text || '').trim();
  for (let i = 0; i < 2; i += 1) {
    const next = s.replace(/\s*[（(\[][^()\[\]（）]{1,32}[)）\]]\s*$/, '').trim();
    if (!next || next === s) break;
    s = next;
  }
  return s || String(text || '').trim();
}

function normalizeTitleForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[（(][^()（）]{0,40}[)）]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactTitleForMatch(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 按英文原标题在 MC百科结果中找对应项（兼容标题里的缩写括号、空格与分隔符差异）。 */
function matchMcmodByEnglish(results, title) {
  const base = stripTrailingAlias(title);
  const targets = new Set([
    normalizeTitleForMatch(title),
    normalizeTitleForMatch(base),
  ].filter(Boolean));
  const compacts = new Set([
    compactTitleForMatch(title),
    compactTitleForMatch(base),
  ].filter(Boolean));
  if (!targets.size || !compacts.size) return null;
  for (const item of results) {
    const en = String(item.en || '');
    if (targets.has(normalizeTitleForMatch(en)) || compacts.has(compactTitleForMatch(en))) return item;
  }
  return null;
}

const LOCAL_CN_FILE = path.join(__dirname, 'mod-cn.json');
let localCnMaps = null;

function localCnData() {
  if (localCnMaps) return localCnMaps;
  const byNorm = new Map();
  const byCompact = new Map();
  const byZh = new Map();
  try {
    const json = JSON.parse(fs.readFileSync(LOCAL_CN_FILE, 'utf8'));
    for (const [title, entry] of Object.entries((json && json.entries) || {})) {
      if (!entry || (!entry.zh && !entry.mcmodId)) continue;
      const normalized = normalizeTitleForMatch(title);
      const compact = compactTitleForMatch(title);
      if (normalized) byNorm.set(normalized, entry);
      if (compact) byCompact.set(compact, entry);
      if (entry.zh) {
        const zhNorm = normalizeTitleForMatch(entry.zh);
        if (zhNorm && !byZh.has(zhNorm)) {
          byZh.set(zhNorm, {
            zh: entry.zh,
            en: String(entry.en || title).trim(),
            mcmodId: String(entry.mcmodId || ''),
            offline: true,
            explicitEn: Boolean(entry.en),
          });
        }
      }
    }
  } catch {}
  localCnMaps = { byNorm, byCompact, byZh };
  return localCnMaps;
}

/** 用内置 MC百科词典按中文名反查英文名（零网络延迟）。 */
function lookupLocalZhAlias(query) {
  const maps = localCnData();
  const normalized = normalizeTitleForMatch(query);
  if (normalized && maps.byZh.has(normalized)) return maps.byZh.get(normalized);
  const compact = compactTitleForMatch(query);
  if (!compact) return null;
  for (const entry of maps.byZh.values()) {
    if (compactTitleForMatch(entry.zh) === compact) return entry;
  }
  return null;
}

function lookupLocalCn(title) {
  const maps = localCnData();
  const base = stripTrailingAlias(title);
  for (const value of [title, base]) {
    const normalized = normalizeTitleForMatch(value);
    if (normalized && maps.byNorm.has(normalized)) return maps.byNorm.get(normalized);
  }
  for (const value of [title, base]) {
    const compact = compactTitleForMatch(value);
    if (compact && maps.byCompact.has(compact)) return maps.byCompact.get(compact);
  }
  return null;
}

const HAS_HAN_RE = /\p{Script=Han}/u;

function normalizeMcmodField(value) {
  return String(value || '').replace(/[🔍\s]+$/u, '').trim();
}

/** 解析 MC百科镜像 API 返回的条目（带 mcmod_id / chinese_name / sub_name / 简介）。 */
function parseMirrorMcmodHit(json, title) {
  const list = Array.isArray(json) ? json : (json && Array.isArray(json.data) ? json.data : null);
  if (!list) return null;
  const base = stripTrailingAlias(title);
  const targets = new Set([
    normalizeTitleForMatch(title),
    normalizeTitleForMatch(base),
  ].filter(Boolean));
  const compacts = new Set([
    compactTitleForMatch(title),
    compactTitleForMatch(base),
  ].filter(Boolean));
  if (!targets.size || !compacts.size) return null;
  for (const entry of list) {
    const data = (entry && entry.data) || entry || {};
    const names = [data.sub_name, data.chinese_name, data.abbr]
      .map(normalizeMcmodField)
      .filter(Boolean);
    const matched = names.some((name) =>
      targets.has(normalizeTitleForMatch(name)) || compacts.has(compactTitleForMatch(name)));
    if (!matched) continue;
    const address = String((entry && entry.address) || '');
    const mcmodId = String(data.mcmod_id || (address.match(/class\/(\d+)\.html/) || [])[1] || '').trim();
    if (!mcmodId) continue;
    const cn = cleanZhModName(normalizeMcmodField(data.chinese_name || ''));
    const en = normalizeMcmodField(data.sub_name || '') || cn;
    const zh = HAS_HAN_RE.test(cn) && compactTitleForMatch(cn) !== compactTitleForMatch(en) ? cn : '';
    let desc = String((entry && entry.description) || '')
      .replace(/\[[^\]]{1,80}\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (desc.length > 120) desc = desc.slice(0, 120) + '…';
    return { mcmodId, zh, en, desc };
  }
  return null;
}

/** 为驼峰/数字连接的标题生成 MC百科搜索变体，例如 I18nUpdateMod → i18n。 */
function mcmodQueryVariants(title) {
  const base = (stripTrailingAlias(title) || String(title || '')).trim();
  if (!base) return [];
  const out = [base];
  if (/\s/.test(base)) return out;
  const spaced = base
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced || spaced === base) return out;
  const tokens = spaced.split(/\s+/).filter(Boolean);
  const first = String(tokens[0] || '').toLowerCase();
  if (first.length >= 4 && /[\p{L}\p{N}]+/u.test(first) && !/[^\p{L}\p{N}]/u.test(first)) {
    if (!out.some((x) => x.toLowerCase() === first)) out.push(first);
  }
  return out.slice(0, 2);
}

/**
 * 查询 MC百科条目：优先走 JSON 镜像（并发快），镜像不可用时回退搜索页抓取。
 * 返回 { mcmodId, zh, en, desc }；{ miss: true } 表示已查询但无对应条目；null 表示网络失败。
 * fast 模式用于搜索结果列表：单次短超时、不阻塞逐一抓官方搜索页，未命中只做短期软缓存。
 */
async function resolveMcmodHit(title, opts = {}) {
  const fast = Boolean(opts && opts.fast);
  const variants = mcmodQueryVariants(title);
  let hadResponse = false;
  let hadError = false;
  const queryMirror = async (query, attempts) => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const data = await net.fetchJson(MCMOD_MIRROR_BASE + encodeURIComponent(query), {
          timeout: fast ? 1700 : 5500,
          retries: 0,
          headers: { Accept: 'application/json' },
        });
        const list = Array.isArray(data) ? data
          : (data && Array.isArray(data.data) ? data.data : null);
        if (list) {
          hadResponse = true;
          if (list.length) {
            const hit = parseMirrorMcmodHit(list, title);
            if (hit) return hit;
          }
        }
      } catch {
        hadError = true;
      }
      if (attempt + 1 < attempts) await sleepMs(fast ? 120 : 250);
    }
    return null;
  };
  for (let i = 0; i < variants.length; i += 1) {
    if (i > 0 && !hadResponse && hadError) break;
    const attempts = fast ? 1 : (i === 0 ? 2 : 1);
    const hit = await queryMirror(variants[i], attempts);
    if (hit) return hit;
    if (fast && !hadResponse && hadError) return null;
  }
  if (fast) {
    if (hadResponse) return { miss: true, soft: true };
    return hadError ? null : { miss: true, soft: true };
  }
  const queryTitle = stripTrailingAlias(title) || title;
  try {
    const html = await mcmodFetchHtml(MCMOD_SEARCH_BASE + encodeURIComponent(queryTitle));
    if (html && !/搜索太频繁|请稍后再试/.test(html)) {
      const raw = matchMcmodByEnglish(parseMcmodResults(html), title);
      if (!raw) return { miss: true };
      const zh = raw.zh && HAS_HAN_RE.test(raw.zh)
        && compactTitleForMatch(raw.zh) !== compactTitleForMatch(raw.en || '')
        ? raw.zh : '';
      return { mcmodId: raw.mcmodId, zh, en: raw.en, desc: raw.desc || '' };
    }
  } catch {}
  return hadResponse ? { miss: true, soft: true } : null;
}

function aliasMatchesQuery(query, zh) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_:：·・()（）\[\]]/g, '');
  const q = norm(query);
  const z = norm(zh);
  return Boolean(q && z && (z === q || z.includes(q) || q.includes(z)));
}

function parseMirrorAliasEntries(json, query) {
  const list = Array.isArray(json) ? json : (json && Array.isArray(json.data) ? json.data : null);
  if (!list) return [];
  const out = [];
  const seenEn = new Set();
  for (const entry of list) {
    const data = (entry && entry.data) || entry || {};
    const address = String((entry && entry.address) || '');
    const mcmodId = String(data.mcmod_id || (address.match(/class\/(\d+)\.html/) || [])[1] || '').trim();
    const zh = cleanZhModName(normalizeMcmodField(data.chinese_name || ''));
    const en = normalizeMcmodField(data.sub_name || '');
    if (!mcmodId || !zh || !en || !HAS_HAN_RE.test(zh)) continue;
    if (compactTitleForMatch(zh) === compactTitleForMatch(en)) continue;
    if (!aliasMatchesQuery(query, zh)) continue;
    const key = en.toLowerCase();
    if (seenEn.has(key)) continue;
    seenEn.add(key);
    out.push({ mcmodId, zh, en });
    if (out.length >= 5) break;
  }
  return out;
}

async function chineseAlias(query, opts = {}) {
  ensureDiskCache();
  const q = String(query || '').trim();
  if (!q) return [];
  const fast = Boolean(opts && opts.fast);
  // 离线译名库 / 内置 MC百科词典：命中直接返回（零延迟）
  const local = translation.lookup(q);
  if (local) {
    return [{ mcmodId: '', zh: q, en: local, offline: true }];
  }
  const localZh = lookupLocalZhAlias(q);
  if (localZh) return [localZh];
  const cached = cacheGet(aliasCache, q, 7 * 24 * 60 * 60 * 1000);
  if (cached && cached.length) return cached;
  const directPromise = mcmodFetchHtml(MCMOD_SEARCH_BASE + encodeURIComponent(q), {
    timeout: fast ? 1800 : 6000,
    maxAttempts: fast ? 1 : 4,
  }).then((html) => {
    if (!html || /搜索太频繁|请稍后再试/.test(html)) return [];
    const items = [];
    for (const item of parseMcmodResults(html)) {
      if (!item.en || !item.zh) continue;
      if (!aliasMatchesQuery(q, item.zh)) continue;
      items.push({ mcmodId: item.mcmodId, zh: item.zh, en: item.en });
      if (items.length >= 5) break;
    }
    return items;
  }).catch(() => []);
  const mirrorPromise = net.fetchJson(MCMOD_MIRROR_BASE + encodeURIComponent(q), {
    timeout: fast ? 2000 : 5500,
    retries: 0,
    headers: { Accept: 'application/json' },
  }).then((data) => parseMirrorAliasEntries(data, q)).catch(() => []);
  const [directItems, mirrorItems] = await Promise.all([directPromise, mirrorPromise]);
  const out = [];
  const seenEn = new Set();
  for (const item of [...directItems, ...mirrorItems]) {
    if (!item || !item.en || !item.zh) continue;
    const key = String(item.en).toLowerCase();
    if (seenEn.has(key)) continue;
    seenEn.add(key);
    out.push(item);
    if (out.length >= 5) break;
  }
  if (out.length) cacheSet(aliasCache, q, out, 300, 'content-alias.json');
  return out;
}

/** 后台译名完成后，把已缓存搜索结果里的对应条目同步补齐，避免再次翻回旧页时闪英文。 */
function syncSearchCacheLocalization(locs) {
  if (!locs || typeof locs !== 'object') return;
  const keys = Object.keys(locs);
  if (!keys.length) return;
  let changed = false;
  for (const entry of searchCache.values()) {
    const value = entry && entry.value;
    if (!value || !Array.isArray(value.hits)) continue;
    for (const hit of value.hits) {
      if (!hit || !hit.title || !Object.prototype.hasOwnProperty.call(locs, hit.title)) continue;
      const loc = locs[hit.title] || {};
      const next = {
        titleZh: loc.zh || '',
        descriptionZh: loc.desc || '',
        mcmodId: String(loc.mcmodId || ''),
      };
      if (hit.localized === true
        && (hit.titleZh || '') === next.titleZh
        && (hit.descriptionZh || '') === next.descriptionZh
        && String(hit.mcmodId || '') === next.mcmodId) continue;
      hit.titleZh = next.titleZh;
      hit.descriptionZh = next.descriptionZh;
      hit.mcmodId = next.mcmodId;
      hit.localized = true;
      changed = true;
    }
  }
  if (changed) persistCache('content-search.json', searchCache);
}

/**
 * 为英文资源标题/简介补充中文展示：以 MC百科 为准，未命中时再回退离线译名库。
 * 仅作为界面显示层缓存，不修改搜索结果本身。
 */
async function localizeProjects(payload, opts = {}) {
  ensureDiskCache();
  const titles = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.titles) ? payload.titles : []);
  const fast = Boolean((payload && payload.fast) || (opts && opts.fast));
  const localOnly = Boolean((payload && payload.localOnly) || (opts && opts.localOnly));
  const list = [];
  const seen = new Set();
  for (const raw of titles) {
    const title = String(raw || '').trim();
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    list.push(title);
    if (list.length >= 24) break;
  }
  const result = {};
  const queue = list.slice();
  const cachePrefix = `v${SEARCH_LOCALIZATION_VERSION}:`;
  const softMissPrefix = `v${SEARCH_LOCALIZATION_VERSION}m:`;
  const softMissTtl = 2 * 60 * 60 * 1000;
  const worker = async () => {
    while (queue.length) {
      const title = queue.shift();
      const key = title.toLowerCase();
      const cacheKey = cachePrefix + key;
      const local = lookupLocalCn(title);
      const hasLocal = Boolean(local && (local.zh || local.mcmodId));
      const exact = cacheGet(localizeCache, cacheKey, 7 * 24 * 60 * 60 * 1000);
      if (exact && exact.source === 'miss' && !hasLocal) {
        result[title] = { zh: '', desc: '', source: 'miss', mcmodId: '' };
        continue;
      }
      let best = exact && exact.source !== 'none' && exact.source !== 'soft-miss' ? exact : null;
      if (!best) {
        for (const prefix of ['v7:', 'v6:', 'v5:', 'v4:', 'v3:', 'v2:']) {
          const cand = cacheGet(localizeCache, prefix + key, 7 * 24 * 60 * 60 * 1000);
          if (!cand || cand.source === 'none' || cand.source === 'miss' || cand.source === 'soft-miss') continue;
          if (!best) best = cand;
          else if ((!best.zh && cand.zh) || (!best.mcmodId && cand.mcmodId)) best = cand;
          if (best.zh && best.mcmodId) break;
        }
      }
      if (best && local) {
        best = {
          ...best,
          zh: best.zh || local.zh || '',
          desc: best.desc || local.desc || '',
          mcmodId: String(best.mcmodId || local.mcmodId || ''),
        };
      }
      if (!best && hasLocal) {
        best = {
          zh: local.zh || '',
          desc: local.desc || '',
          source: 'mcmod',
          mcmodId: String(local.mcmodId || ''),
        };
      }
      if (best && (best.zh || best.mcmodId)) {
        const value = {
          zh: best.zh || '',
          desc: best.desc || '',
          source: best.source || 'mcmod',
          mcmodId: String(best.mcmodId || ''),
        };
        cacheSet(localizeCache, cacheKey, value, 600, 'content-localize.json');
        result[title] = value;
        continue;
      }
      if (cacheGet(localizeCache, softMissPrefix + key, softMissTtl)) {
        result[title] = { zh: '', desc: '', source: 'miss', mcmodId: '' };
        continue;
      }
      // 列表搜索只做本地/缓存命中，未命中的标题立即返回，由渲染层后台补齐译名。
      if (localOnly) continue;
      const resolved = await resolveMcmodHit(title, { fast });
      if (resolved && !resolved.miss) {
        const value = {
          zh: resolved.zh || '',
          desc: resolved.desc || '',
          source: 'mcmod',
          mcmodId: String(resolved.mcmodId || ''),
        };
        if (value.zh) {
          const learnEn = title && compactTitleForMatch(resolved.en || '') === compactTitleForMatch(title)
            ? title : (resolved.en || title);
          translation.learn(value.zh, learnEn);
        }
        cacheSet(localizeCache, cacheKey, value, 600, 'content-localize.json');
        result[title] = value;
      } else if (resolved && resolved.miss) {
        if (resolved.soft) {
          cacheSet(localizeCache, softMissPrefix + key, { source: 'soft-miss' }, 600, 'content-localize.json');
        } else {
          cacheSet(localizeCache, cacheKey, { zh: '', desc: '', source: 'miss', mcmodId: '' }, 600, 'content-localize.json');
        }
        result[title] = { zh: '', desc: '', source: 'miss', mcmodId: '' };
      }
    }
  };
  const workers = fast ? 10 : 6;
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, () => worker()));
  if (!localOnly) syncSearchCacheLocalization(result);
  return result;
}

// projectId → 标题缓存（前置依赖显示用，避免重复请求）
const depTitleCache = new Map();
async function depTitle(projectId) {
  if (!projectId) return '';
  if (depTitleCache.has(projectId)) return depTitleCache.get(projectId);
  let t = '';
  try {
    const j = await net.fetchJson(`${MODRINTH}/project/${encodeURIComponent(projectId)}`, { timeout: 10000 });
    t = (j && j.title) || '';
  } catch {}
  depTitleCache.set(projectId, t);
  return t;
}
const CURSEFORGE = 'https://api.curseforge.com/v1';

const PROJECT_TYPES = {
  mod: { modrinth: 'mod', cf: 6, dir: 'mods' },
  shader: { modrinth: 'shader', cf: 6552, dir: 'shaderpacks' },
  resourcepack: { modrinth: 'resourcepack', cf: 12, dir: 'resourcepacks' },
  datapack: { modrinth: 'datapack', cf: 6, dir: 'datapacks' },
  modpack: { modrinth: 'modpack', cf: 4471, dir: '' },
};

/**
 * 站点型域提供的 CurseForge 中转。域内不向玩家下发站点 Key，
 * 所有搜索/文件查询都经皮肤站转发。
 */
function domainCurseforge() {
  try {
    const domain = domains.active();
    if (!domain || domain.personal) return null;
    const cf = domain.manifest && domain.manifest.curseforge;
    if (!cf || !cf.relayUrl) return null;
    let relayUrl = String(cf.relayUrl);
    while (relayUrl.endsWith('/')) relayUrl = relayUrl.slice(0, -1);
    return {
      relayUrl,
      configured: Boolean(cf.configured),
      domain,
    };
  } catch {
    return null;
  }
}

/**
 * 个人域免 Key 直连方案：使用公开 CurseForge 元数据镜像，不经过皮肤站中转。
 * 元数据（搜索 / 项目 / 文件 / 前置）走镜像，文件下载仍直连 CurseForge 官方 CDN。
 */
const PUBLIC_CF_MIRROR = 'https://mod.mcimirror.top/curseforge/v1';

function publicCurseforge() {
  return { kind: 'mirror', baseUrl: PUBLIC_CF_MIRROR, configured: true, mirror: true };
}

/**
 * 当前 CurseForge 请求目标：
 *   1) 站点型域已配置中转 → 使用当前域中转
 *   2) 本机填写了个人 API Key → 直连 CurseForge 官方接口
 *   3) 个人域 / 未填写 Key → 直连公开元数据镜像（免 Key，不走皮肤站中转）
 */
function curseforgeTarget() {
  const domainRelay = domainCurseforge();
  if (domainRelay) return { kind: 'domain', ...domainRelay };
  const key = String(settingsLib.all().cfApiKey || '').trim();
  if (key) return { kind: 'direct', key, baseUrl: CURSEFORGE, configured: true };
  return publicCurseforge();
}

function hasCfKey() {
  return Boolean(curseforgeTarget().configured);
}

function cfHeaders(target) {
  const t = target || curseforgeTarget();
  if (t.kind !== 'direct') return { Accept: 'application/json' };
  return { 'x-api-key': t.key, Accept: 'application/json' };
}

function cfUrl(pathname, params, target) {
  const t = target || curseforgeTarget();
  const query = new URLSearchParams(params || {});
  if (t.kind === 'domain') {
    query.set('path', pathname);
    return `${t.relayUrl}?${query.toString()}`;
  }
  const base = t.kind === 'direct' ? CURSEFORGE : t.baseUrl;
  const encoded = query.toString();
  return `${base}${pathname}${encoded ? '?' + encoded : ''}`;
}

/** CurseForge 查询统一入口：域内走站点中转；个人域走自有 Key 直连或公开镜像。 */
let cfRelayTail = Promise.resolve();
let cfRelayLastAt = 0;

/** 站点中转有频率限制：串行排队并留出间隔，避免一次导入几十个模组瞬间触发 429。 */
function cfRelayRequest(url, timeout) {
  const run = async () => {
    const wait = cfRelayLastAt + 220 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    cfRelayLastAt = Date.now();
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'SWUSTMCL' },
      signal: AbortSignal.timeout(timeout),
    });
    const body = await response.text();
    return { response, body };
  };
  const next = cfRelayTail.then(run, run);
  cfRelayTail = next.catch(() => {});
  return next;
}

async function cfFetch(pathname, params, { timeout: timeoutOption = 20000, retries: retryOption = 2 } = {}) {
  const target = curseforgeTarget();
  if (target.kind === 'domain' && !target.configured) {
    throw new Error('当前域尚未配置 CurseForge API Key，请联系域管理员');
  }
  const timeout = Math.max(3000, Number(timeoutOption) || 20000);
  const retries = Math.max(0, Number(retryOption) || 0);
  const url = cfUrl(pathname, params, target);
  if (target.kind !== 'domain') {
    return net.fetchJson(url, { headers: cfHeaders(target), timeout, retries });
  }
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const { response, body } = await cfRelayRequest(url, timeout);
      let payload = null;
      try { payload = body ? JSON.parse(body) : null; } catch {}
      if (!response.ok) {
        const message = payload && ((payload.error && payload.error.message) || payload.message);
        const error = new Error(message || `CurseForge 中转返回 HTTP ${response.status}`);
        const retryable = response.status === 429 || response.status === 408 || response.status >= 500;
        error.status = response.status;
        error.noRetry = !retryable;
        const retryAfter = Number(response.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterMs = Math.min(20000, retryAfter * 1000);
        throw error;
      }
      if (payload && payload.ok === false) {
        const message = (payload.error && payload.error.message) || payload.message || 'CurseForge 中转返回失败';
        const error = new Error(message);
        error.noRetry = true;
        throw error;
      }
      if (payload && payload.ok === true && Object.prototype.hasOwnProperty.call(payload, 'data')) {
        return payload.data;
      }
      return payload;
    } catch (error) {
      lastError = error;
      if (error.noRetry) throw error;
      if (attempt < retries) {
        const base = Math.min(12000, 800 * Math.pow(2, attempt));
        const delay = Math.min(20000, Math.max(base, Number(error.retryAfterMs) || 0));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  let timedOut = false;
  try { timedOut = Boolean(lastError && (lastError.name === 'TimeoutError' || /timeout|aborted/i.test(String(lastError.message || '')))); } catch {}
  if (timedOut) throw new Error('CurseForge 中转请求超时，请稍后重试');
  throw new Error('CurseForge 中转请求失败：' + ((lastError && lastError.message) || '网络错误'));
}

/**
 * 搜索
 * @param {object} q { source:'all'|'modrinth'|'curseforge', type:'mod'|'shader'|'resourcepack'|'modpack', query, gameVersion, loader, offset, limit }
 */
const inflightSearch = new Map();

/** 单次接口请求（不含缓存/别名合并）。 */
async function fetchSearchSource(q) {
  q = normalizeQuery(q);
  const type = PROJECT_TYPES[q.type] || PROJECT_TYPES.mod;
  const limit = Math.min(50, Math.max(5, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);
  if (q.source !== 'curseforge') {
    const facets = [
      [`project_type:${type.modrinth}`],
    ];
    if (q.gameVersion) facets.push([`versions:${q.gameVersion}`]);
    if (q.loader && q.type === 'mod') facets.push([`categories:${q.loader.toLowerCase()}`]);
    const params = new URLSearchParams({
      query: q.query || '',
      limit: String(limit),
      offset: String(offset),
      index: 'downloads',
      facets: JSON.stringify(facets),
    });
    const data = await net.fetchJson(`${MODRINTH}/search?${params}`, { timeout: 15000 });
    return {
      source: 'modrinth',
      total: data.total_hits || 0,
      hits: (data.hits || []).map((h) => ({
        id: h.project_id,
        slug: h.slug,
        title: h.title,
        description: h.description,
        author: h.author,
        downloads: h.downloads,
        follows: h.follows,
        iconUrl: h.icon_url || '',
        dateModified: h.date_modified,
        versions: (h.versions || []).slice(-3),
        categories: (h.categories || []).slice(0, 4),
        source: 'modrinth',
      })),
    };
  }

  // CurseForge
  const params = new URLSearchParams({
    gameId: '432', // Minecraft
    classId: String(type.cf),
    searchFilter: q.query || '',
    gameVersion: q.gameVersion || '',
    sortField: '6', // TotalDownloads
    sortOrder: 'desc',
    pageSize: String(limit),
    index: String(offset),
  });
  const data = await cfFetch('/mods/search', params, { timeout: 25000, retries: 1 });
  return {
    source: 'curseforge',
    // CurseForge 的总数在 pagination 里；data.data.length 只是当前页数量
    total: Number(data.pagination && data.pagination.totalCount) || (data.data && data.data.length) || 0,
    hits: (data.data || []).map((m) => ({
      id: String(m.id),
      slug: m.slug,
      title: m.name,
      description: m.summary || '',
      author: (m.authors && m.authors[0] && m.authors[0].name) || '',
      downloads: m.downloadCount,
      follows: m.thumbsUpCount || 0,
      iconUrl: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || '',
      dateModified: m.dateModified,
      versions: (m.latestFilesIndexes || []).slice(0, 3).map((f) => f.gameVersion),
      categories: (m.categories || []).slice(0, 4).map((c) => c.name),
      source: 'curseforge',
    })),
  };
}

async function runSearch(q, cacheKey, stale, opts = {}) {
  q = normalizeQuery(q);
  const limit = Math.min(50, Math.max(5, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);
  const rawQuery = String(q.query || '').trim();
  try {
    let result;
    // 中文关键词：保留原词搜索，同时并行查询离线译名/MC百科候选；
    // 即使原词有少量无关结果，也合并英文原名对应的真实模组结果。
    if (!rawQuery || !/[\u4e00-\u9fa5]/.test(rawQuery)) {
      result = await fetchSearchSource(q);
    } else {
      const span = Math.min(50, offset + limit);
      const localCandidates = [];
      const enCompact = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const addLocalCandidate = (cand) => {
        if (!cand || !cand.en) return;
        const key = enCompact(cand.en);
        if (!key) return;
        const index = localCandidates.findIndex((x) => enCompact(x.en) === key);
        if (index === -1) localCandidates.push(cand);
        else if (cand.explicitEn && !localCandidates[index].explicitEn) localCandidates[index] = cand;
      };
      const localEn = translation.lookup(rawQuery);
      if (localEn) addLocalCandidate({ zh: rawQuery, en: localEn, sourceName: '离线译名库' });
      const localZh = lookupLocalZhAlias(rawQuery);
      if (localZh && localZh.en) {
        addLocalCandidate({ zh: localZh.zh || rawQuery, en: localZh.en, sourceName: 'MC百科', explicitEn: localZh.explicitEn });
      }
      const altFor = (cand) => {
        const en = String(cand && cand.en || '').trim();
        if (!en || en.toLowerCase() === rawQuery.toLowerCase()) return Promise.resolve(null);
        return fetchSearchSource({ ...q, query: en, offset: 0, limit: span }).catch(() => null);
      };
      const aliasPromise = localCandidates.length
        ? Promise.resolve([])
        : chineseAlias(rawQuery, { fast: true }).catch(() => []);
      const basePromise = fetchSearchSource({ ...q, offset: 0, limit: span });
      // 本地内置词典已知英文名时，原词搜索与英文译名搜索并行发起，少等一轮网络。
      const localAltPromise = localCandidates.length
        ? Promise.all(localCandidates.slice(0, 2).map(altFor))
        : null;
      const [base, online] = await Promise.all([basePromise, aliasPromise]);
      const candidates = localCandidates.slice(0, 2);
      for (const item of online) {
        if (!item || !item.en) continue;
        if (!aliasMatchesQuery(rawQuery, item.zh)) continue;
        if (candidates.some((x) => String(x.en).toLowerCase() === String(item.en).toLowerCase())) continue;
        candidates.push({ zh: item.zh, en: item.en, sourceName: 'MC百科' });
        if (candidates.length >= 2) break;
      }
      if (!candidates.length) {
        result = { ...base, hits: base.hits.slice(offset, offset + limit) };
      } else {
        const seen = new Set(base.hits.map((h) => String(h.id)));
        const aliasHits = [];
        const used = [];
        let total = Number(base.total) || 0;
        const altResults = await (localAltPromise || Promise.all(candidates.map(altFor)));
        candidates.forEach((cand, index) => {
          const alt = altResults[index];
          if (!alt) return;
          const en = String(cand.en || '').trim();
          for (const h of alt.hits || []) {
            const id = String(h.id);
            if (seen.has(id)) continue;
            seen.add(id);
            aliasHits.push(h);
          }
          if ((alt.hits || []).length || alt.total) {
            used.push(`${cand.zh} → ${en}`);
            total = Math.max(total, Number(alt.total) || 0);
          }
        });
        if (used.length) {
          const combined = aliasHits.concat(base.hits);
          // 合并后总条数以当前可合并范围为准，避免分页栏出现无法翻到的页。
          result = {
            source: base.source,
            total: Math.min(Math.max(total, combined.length), Math.max(combined.length, span)),
            hits: combined.slice(offset, offset + limit),
            alias: { from: rawQuery, to: used.join('；') },
            aliasNote: `已同时按译名搜索：${used.join('；')}（原文=${base.source === 'curseforge' ? 'CurseForge' : 'Modrinth'}）`,
          };
        } else {
          result = { ...base, hits: base.hits.slice(offset, offset + limit) };
        }
      }
    }
    // 当前页结果返回前，后台并行预取并翻译下一页；用户翻页时直接命中缓存。
    if (opts && opts.autoPrefetch && result && Number(result.total) > offset + limit) {
      const nextQ = { ...q, offset: offset + limit };
      const timer = setTimeout(() => {
        search(nextQ, { autoPrefetch: false }).catch(() => {});
      }, 0);
      if (timer.unref) timer.unref();
    }
    // 译名随当前页一起返回；列表并发短超时，已经在后台预取的下一页无需再次等待。
    try {
      const hits = result.hits || [];
      const titles = [...new Set(hits.map((hit) => hit && hit.title).filter(Boolean))];
      if (titles.length) {
        const locs = await localizeProjects({ titles, fast: true });
        for (const hit of hits) {
          if (!hit) continue;
          const loc = locs[hit.title];
          if (loc) {
            hit.titleZh = loc.zh || '';
            hit.descriptionZh = loc.desc || '';
            hit.mcmodId = loc.mcmodId || '';
            hit.localized = true;
          } else {
            hit.titleZh = '';
            hit.descriptionZh = '';
            hit.mcmodId = '';
            hit.localized = false;
          }
        }
      }
    } catch {}
    result.locVersion = SEARCH_LOCALIZATION_VERSION;
    cacheSet(searchCache, cacheKey, result, 120, 'content-search.json');
    return result;
  } catch (error) {
    if (stale) return stale;
    throw error;
  }
}

/**
 * 全部来源搜索：同时搜索 Modrinth 与 CurseForge，并按各自排名交替合并。
 * 分页时按交替序列反推两个来源各自需要的区间，只请求当前页用到的部分。
 */
async function runSearchAll(q, cacheKey, stale, opts = {}) {
  const limit = Math.min(50, Math.max(5, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);
  const rawQuery = String(q.query || '').trim();
  const base = { ...q };
  delete base.source;
  const bySource = {
    modrinth: { ok: false, total: 0, hits: new Map(), error: null },
    curseforge: { ok: false, total: 0, hits: new Map(), error: null },
  };
  const aliases = new Set();
  const collectAlias = (result) => {
    const alias = result && result.alias;
    if (!alias || !alias.to) return;
    String(alias.to).split('；').forEach((part) => {
      const value = part.trim();
      if (value) aliases.add(value);
    });
  };
  const loadRange = async (source, off, lim) => {
    try {
      const result = await search({ ...base, source, offset: off, limit: lim }, { autoPrefetch: false });
      const st = bySource[source];
      st.ok = true;
      st.total = Math.max(0, Number(result && result.total) || 0);
      st.error = null;
      collectAlias(result);
      const hits = Array.isArray(result && result.hits) ? result.hits : [];
      hits.forEach((hit, index) => {
        if (hit && !st.hits.has(off + index)) st.hits.set(off + index, hit);
      });
      return result;
    } catch (error) {
      if (!bySource[source].ok) bySource[source].error = error;
      return null;
    }
  };
  try {
    // 先按「两边数量都充足」时交替顺序下的区间取第一段；拿到 total 后再补齐尾部或单边耗尽的情况。
    const mStart = Math.ceil(offset / 2);
    const mEnd = Math.ceil((offset + limit) / 2);
    const cStart = Math.max(0, Math.ceil((offset - 1) / 2));
    const cEnd = Math.ceil((offset + limit - 1) / 2);
    await Promise.all([
      loadRange('modrinth', mStart, Math.max(5, mEnd - mStart)),
      loadRange('curseforge', cStart, Math.max(5, cEnd - cStart)),
    ]);
    const okSources = ['modrinth', 'curseforge'].filter((source) => bySource[source].ok);
    if (!okSources.length) {
      const mErr = String((bySource.modrinth.error && bySource.modrinth.error.message) || bySource.modrinth.error || '不可用');
      const cErr = String((bySource.curseforge.error && bySource.curseforge.error.message) || bySource.curseforge.error || '不可用');
      throw new Error(`资源搜索失败：Modrinth：${mErr}；CurseForge：${cErr}`);
    }
    const totals = {
      modrinth: bySource.modrinth.ok ? bySource.modrinth.total : 0,
      curseforge: bySource.curseforge.ok ? bySource.curseforge.total : 0,
    };
    const total = totals.modrinth + totals.curseforge;
    const start = Math.min(offset, total);
    const end = Math.min(offset + limit, total);
    const minTotal = Math.min(totals.modrinth, totals.curseforge);
    const prefixEnd = minTotal * 2;
    const ranges = { modrinth: null, curseforge: null };
    const addRange = (source, a, b) => {
      if (b <= a) return;
      const cur = ranges[source];
      ranges[source] = cur ? [Math.min(cur[0], a), Math.max(cur[1], b)] : [a, b];
    };
    const prefixPageEnd = Math.min(end, prefixEnd);
    if (prefixPageEnd > start) {
      addRange('modrinth', Math.ceil(start / 2), Math.ceil(prefixPageEnd / 2));
      addRange('curseforge', Math.max(0, Math.ceil((start - 1) / 2)), Math.ceil((prefixPageEnd - 1) / 2));
    }
    if (end > prefixEnd) {
      const tailStart = Math.max(start, prefixEnd);
      const tailSource = totals.modrinth > totals.curseforge ? 'modrinth'
        : (totals.curseforge > totals.modrinth ? 'curseforge' : '');
      if (tailSource) {
        addRange(tailSource, minTotal + (tailStart - prefixEnd), minTotal + (end - prefixEnd));
      }
    }
    for (const source of ['modrinth', 'curseforge']) {
      const range = ranges[source];
      const st = bySource[source];
      if (!range || !st.ok) continue;
      const [a, b] = range;
      let missing = false;
      for (let i = a; i < b; i += 1) {
        if (!st.hits.has(i)) { missing = true; break; }
      }
      if (missing) await loadRange(source, a, Math.max(5, b - a));
    }
    const pageHits = [];
    for (let pos = start; pos < end; pos += 1) {
      let source;
      let index;
      if (pos < prefixEnd) {
        if (pos % 2 === 0) {
          source = 'modrinth';
          index = pos / 2;
        } else {
          source = 'curseforge';
          index = (pos - 1) / 2;
        }
      } else {
        source = totals.modrinth > totals.curseforge ? 'modrinth' : 'curseforge';
        index = minTotal + (pos - prefixEnd);
      }
      const st = bySource[source];
      const hit = st && st.ok ? st.hits.get(index) : null;
      if (hit) pageHits.push({ ...hit, source });
    }
    let resultSources = okSources.filter((source) => bySource[source].total > 0 || bySource[source].hits.size > 0);
    if (!resultSources.length) resultSources = okSources.slice();
    const result = { source: 'all', sources: resultSources, total, hits: pageHits };
    const usedAliases = [...aliases];
    if (usedAliases.length) {
      const names = okSources.map((source) => source === 'curseforge' ? 'CurseForge' : 'Modrinth').join(' + ');
      result.alias = { from: rawQuery, to: usedAliases.join('；') };
      result.aliasNote = `已同时按译名搜索：${usedAliases.join('；')}（原文=${names}）`;
    }
    if (opts && opts.autoPrefetch && total > offset + limit) {
      const timer = setTimeout(() => {
        search({ ...q, offset: offset + limit }, { autoPrefetch: false }).catch(() => {});
      }, 0);
      if (timer.unref) timer.unref();
    }
    result.locVersion = SEARCH_LOCALIZATION_VERSION;
    cacheSet(searchCache, cacheKey, result, 120, 'content-search.json');
    return result;
  } catch (error) {
    if (stale) return stale;
    throw error;
  }
}

async function search(q, opts = {}) {
  ensureDiskCache();
  q = normalizeQuery(q);
  const found = findSearchCache(q);
  const cacheKey = searchCacheKey(q);
  if (found && !found.stale && !searchResultNeedsLocalization(found.hit.value)) {
    // 旧格式缓存键命中后顺手迁移到新键，后续筛选切换也能复用。
    if (found.key !== cacheKey) cacheSet(searchCache, cacheKey, found.hit.value, 120, 'content-search.json');
    return found.hit.value;
  }
  if (inflightSearch.has(cacheKey)) return inflightSearch.get(cacheKey);
  const runner = q.source === 'all' ? runSearchAll : runSearch;
  const pending = runner(q, cacheKey, found ? found.hit.value : null, opts)
    .finally(() => inflightSearch.delete(cacheKey));
  inflightSearch.set(cacheKey, pending);
  return pending;
}

/** 启动后在后台预热默认热门搜索（Modrinth / 当前域 CurseForge 中转）。 */
async function prefetchDefaultSearch() {
  ensureDiskCache();
  const base = { type: 'mod', query: '', gameVersion: '', loader: '', limit: 24, offset: 0 };
  const jobs = [];
  for (const source of ['modrinth', 'curseforge']) {
    if (source === 'curseforge' && (!hasCfKey() || curseforgeTarget().kind === 'mirror')) continue;
    const q = { ...base, source };
    const found = findSearchCache(q);
    if (found && !found.stale && !searchResultNeedsLocalization(found.hit.value)) continue;
    jobs.push(search(q).catch(() => null));
  }
  if (!jobs.length) return { warmed: 0 };
  await Promise.all(jobs);
  return { warmed: jobs.length };
}

/** 项目下的可选文件版本（支持 offset/limit，CurseForge 自动按 50 条分页拉取）。 */
async function versions(source, projectId, q = {}) {
  ensureDiskCache();
  const offset = Math.max(0, Number(q.offset) || 0);
  const limit = Math.min(500, Math.max(1, Number(q.limit) || 200));
  const cacheKey = [
    source || 'modrinth', projectId, q.gameVersion || '', q.loader || '', q.type || 'mod', offset, limit,
  ].join('\u0000');
  const cached = cacheGet(versionsCache, cacheKey, VERSIONS_TTL);
  if (cached) return cached;

  if (source !== 'curseforge') {
    const data = await net.fetchJson(`${MODRINTH}/project/${encodeURIComponent(projectId)}/version`, { timeout: 15000 });
    let list = data || [];
    // 按发布时间倒序（新版在前）
    list = list.slice().sort((a, b) => (Date.parse(b.date_published) || 0) - (Date.parse(a.date_published) || 0));
    if (q.gameVersion) list = list.filter((v) => (v.game_versions || []).includes(q.gameVersion));
    if (q.loader && q.type === 'mod') list = list.filter((v) => (v.loaders || []).map((x) => x.toLowerCase()).includes(q.loader.toLowerCase()));
    const picked = list.slice(offset, offset + limit);
    // 只为最近 40 个版本补前置标题，旧版本用 projectId，避免一次打开弹出上百个请求
    const detailed = new Set(picked.slice(0, 40).map((v) => v.id));
    const result = await Promise.all(picked.map(async (v) => ({
      id: v.id,
      name: v.name,
      versionNumber: v.version_number,
      date: v.date_published,
      gameVersions: (v.game_versions || []).slice(0, 5),
      loaders: v.loaders || [],
      versionType: v.version_type || 'release',
      files: (v.files || []).map((f) => ({
        url: f.url,
        filename: f.filename,
        size: f.size,
        hashSha1: (f.hashes && f.hashes.sha1) || '',
        primary: Boolean(f.primary),
      })),
      dependencies: (await Promise.all((v.dependencies || []).map(async (d) => {
        if (String(d.project_id || '') === 'P7dR8mSH') return null;
        return {
          projectId: d.project_id,
          title: d.dependency_type === 'required' && d.project_id
            ? (detailed.has(v.id) ? await depTitle(d.project_id) : d.project_id)
            : '',
          type: d.dependency_type, // required / optional / embedded
        };
      }))).filter(Boolean),
    })));
    cacheSet(versionsCache, cacheKey, result, 30, 'content-versions.json');
    return result;
  }

  const parseLoaders = (gvs) => {
    const out = [];
    for (const g of gvs || []) {
      const k = String(g).toLowerCase();
      if (/^(fabric|forge|neoforge|quilt)$/.test(k) && !out.includes(k)) out.push(k);
    }
    return out;
  };
  // CurseForge /files 单页最多 50 条，按 offset/limit 并行拉取需要的页
  const pageSize = 50;
  const indexes = [];
  for (let i = 0; i < limit; i += pageSize) indexes.push(offset + i);
  const CF_LOADER = { forge: '1', fabric: '4', quilt: '5', neoforge: '6' };
  const cfLoader = q.loader && (q.type || 'mod') === 'mod'
    ? CF_LOADER[String(q.loader).toLowerCase()] : '';
  const pages = await Promise.all(indexes.map((index) => {
    const params = { index: String(index), pageSize: String(pageSize) };
    if (q.gameVersion) params.gameVersion = String(q.gameVersion);
    if (cfLoader) params.modLoaderType = cfLoader;
    return cfFetch(
      `/mods/${encodeURIComponent(projectId)}/files`,
      params,
      { timeout: 15000, retries: 1 },
    );
  }));
  const seen = new Set();
  let list = [];
  for (const page of pages) {
    for (const f of page.data || []) {
      const id = String(f.id);
      if (seen.has(id)) continue;
      seen.add(id);
      list.push({
        id,
        name: f.displayName || f.fileName,
        versionNumber: f.displayName || f.fileName,
        date: f.fileDate,
        gameVersions: f.gameVersions || [],
        loaders: parseLoaders(f.gameVersions),
        versionType: f.releaseType === 2 ? 'beta' : (f.releaseType === 3 ? 'alpha' : 'release'),
        files: [{
          url: f.downloadUrl || '',
          filename: f.fileName,
          size: f.fileLength || 0,
          hashSha1: '',
          primary: true,
        }],
        dependencies: (f.dependencies || [])
          .filter((dep) => dep && Number(dep.relationType) === 3 && dep.modId && String(dep.modId) !== '306612')
          .map((dep) => ({ projectId: String(dep.modId), title: '', type: 'required' })),
      });
    }
  }
  list = list.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  if (q.gameVersion) list = list.filter((v) => v.gameVersions.includes(q.gameVersion));
  if (q.loader && (q.type || 'mod') === 'mod') {
    const want = String(q.loader).toLowerCase();
    // 没有加载器信息的旧文件保留，避免整页被清空
    list = list.filter((v) => !v.loaders.length || v.loaders.includes(want));
  }
  const result = list.slice(0, limit);
  cacheSet(versionsCache, cacheKey, result, 30, 'content-versions.json');
  return result;
}

/** 项目信息：支持完整展示（前置资源卡片）以及项目支持的游戏版本/加载器。 */
async function projectMeta(source, projectId) {
  ensureDiskCache();
  const cacheKey = ['meta', source || 'modrinth', projectId].join('\u0000');
  const cached = cacheGet(metaCache, cacheKey, VERSIONS_TTL);
  if (cached && cached.title && cached.locVersion === SEARCH_LOCALIZATION_VERSION
    && (source !== 'curseforge' || Array.isArray(cached.fileGroups))) return cached;

  let result;
  if (source !== 'curseforge') {
    const data = await net.fetchJson(`${MODRINTH}/project/${encodeURIComponent(projectId)}`, { timeout: 15000 });
    result = {
      id: String(data.id || projectId),
      slug: data.slug || '',
      title: data.title || String(projectId),
      description: data.description || '',
      author: '',
      downloads: Number(data.downloads) || 0,
      follows: Number(data.followers) || 0,
      iconUrl: data.icon_url || '',
      dateModified: data.updated || data.date_modified || '',
      categories: data.categories || [],
      gameVersions: (data.game_versions || []).filter((g) => /^\d/.test(String(g))),
      loaders: data.loaders || [],
      source: 'modrinth',
    };
  } else {
    const data = await cfFetch(`/mods/${encodeURIComponent(projectId)}`, undefined, { timeout: 15000, retries: 1 });
    const mod = data.data || data || {};
    const gvs = new Set();
    const fileGroups = [];
    const seenFileGroups = new Set();
    const loaderKeys = { 1: 'forge', 4: 'fabric', 5: 'quilt', 6: 'neoforge' };
    for (const f of mod.latestFilesIndexes || []) {
      const gv = String(f.gameVersion || '');
      if (!/^\d/.test(gv)) continue;
      gvs.add(gv);
      const loader = loaderKeys[Number(f.modLoader)] || '';
      const groupKey = `${loader || 'vanilla'}|${gv}`;
      if (seenFileGroups.has(groupKey)) continue;
      seenFileGroups.add(groupKey);
      fileGroups.push({ gameVersion: gv, loader });
    }
    result = {
      id: String(mod.id || projectId),
      slug: mod.slug || '',
      title: mod.name || String(projectId),
      description: mod.summary || '',
      author: (mod.authors && mod.authors[0] && mod.authors[0].name) || '',
      downloads: Number(mod.downloadCount) || 0,
      follows: Number(mod.thumbsUpCount) || 0,
      iconUrl: (mod.logo && (mod.logo.thumbnailUrl || mod.logo.url)) || '',
      dateModified: mod.dateModified || '',
      categories: (mod.categories || []).slice(0, 6).map((c) => c.name).filter(Boolean),
      gameVersions: [...gvs].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })).reverse(),
      fileGroups,
      loaders: [],
      source: 'curseforge',
    };
  }
  try {
    const locs = await localizeProjects({ titles: [result.title], fast: true, localOnly: true });
    const loc = locs[result.title];
    if (loc) {
      result.titleZh = loc.zh || '';
      result.descriptionZh = loc.desc || '';
      result.mcmodId = loc.mcmodId || '';
      result.localized = true;
    } else {
      result.titleZh = '';
      result.descriptionZh = '';
      result.mcmodId = '';
      result.localized = false;
    }
  } catch {}
  result.locVersion = SEARCH_LOCALIZATION_VERSION;
  cacheSet(metaCache, cacheKey, result, 60, 'content-meta.json');
  return result;
}

/** Fabric API 属于几乎所有 Fabric 模组的通用前置，默认直接带上且不弹选择提示。 */
function isFabricApiProject(title, slug, projectId) {
  const s = String(slug || '').trim().toLowerCase();
  const t = String(title || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const id = String(projectId || '');
  return id === 'P7dR8mSH' || id === '306612' || s === 'fabric-api' || t === 'fabric api';
}

function parseCfFileHashes(file) {
  let sha1 = '';
  for (const h of (file && file.hashes) || []) {
    if (!h || !h.value) continue;
    if (h.algo === 1 || String(h.algo).toLowerCase() === 'sha1') { sha1 = String(h.value).toLowerCase(); break; }
  }
  return sha1;
}

/**
 * 计算安装清单：主文件 + 可选必需前置（已装则跳过，Fabric API 自动归类）。
 * @returns {{main:object, items:object[], dependencies:object[], autoDependencies:object[], missingDeps:object[], gameVersion:string, installedAlready:boolean}}
 */
async function planInstall(payload) {
  const { source, projectId, versionId, instance, dir: mcDirIn, type = 'mod' } = payload;
  const kind = PROJECT_TYPES[type] || PROJECT_TYPES.mod;
  const skipDependencies = payload && payload.skipDependencies === true;

  // 自定义安装位置：直接把所选文件放进用户选择的目录，不自动补前置。
  const customDir = String(payload.customDir || '').trim();
  if (customDir) {
    const targetDir = path.resolve(customDir);
    await fsp.mkdir(targetDir, { recursive: true });
    if (source !== 'curseforge') {
      const ver = await net.fetchJson(`${MODRINTH}/version/${encodeURIComponent(versionId)}`, { timeout: 15000 });
      const file = (ver.files || []).find((f) => f.primary) || (ver.files || [])[0];
      if (!file) throw new Error('该版本没有可用文件');
      const main = {
        url: file.url, filename: file.filename, size: file.size, sha1: (file.hashes && file.hashes.sha1) || '',
        dir: targetDir, dep: false, key: `main:${String(file.filename).toLowerCase()}`, projectId: String(projectId || ''), versionId: String(versionId || ''),
      };
      return {
        main, items: [main], dependencies: [], autoDependencies: [], missingDeps: [],
        gameVersion: '', installedAlready: false, customDir: targetDir,
      };
    }
    const f = await cfFetch(`/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(versionId)}`);
    const file = f.data || {};
    if (!file.downloadUrl) throw new Error('该文件没有直链（CF 限制），请改用 Modrinth 源');
    const main = {
      url: file.downloadUrl, filename: file.fileName, size: file.fileLength || 0, sha1: '',
      dir: targetDir, dep: false, key: `main:${String(file.fileName).toLowerCase()}`, projectId: String(projectId || ''), versionId: String(versionId || ''),
    };
    return {
      main, items: [main], dependencies: [], autoDependencies: [], missingDeps: [],
      gameVersion: '', installedAlready: false, customDir: targetDir,
    };
  }

  // 目录兜底：前端传来的目录可能不含该实例（跨目录同名实例 / 旧缓存），
  // 在全部已配置游戏目录里找第一个真正存在版本 JSON 的
  const candidates = [];
  const pushDir = (p) => { if (p && !candidates.includes(path.resolve(p))) candidates.push(path.resolve(p)); };
  pushDir(mcDirIn);
  pushDir(settingsLib.all().mcDir);
  try {
    for (const d of require('./dirs').all(settingsLib.all())) pushDir(d.path);
  } catch {}

  let mcDir = candidates[0] || settingsLib.all().mcDir;
  let meta = null;
  const tried = [];
  for (const d of candidates) {
    try {
      meta = versionLib.loadVersionJson(d, instance);
      mcDir = d;
      break;
    } catch (e) {
      tried.push(d);
    }
  }
  if (!meta) {
    throw new Error('实例「' + instance + '」的版本 JSON 缺失（已查找：' + tried.join('、') + '），请先在「版本管理」体检补全，或确认该实例目录');
  }

  const instDir = versionLib.instanceDir(mcDir, instance);
  const targetDir = kind.dir ? path.join(instDir, kind.dir) : instDir;

  const installed = new Set();
  try {
    for (const f of await fsp.readdir(targetDir)) {
      if (f.endsWith('.jar') || f.endsWith('.zip')) installed.add(f.toLowerCase());
    }
  } catch {}

  const gameVersion = versionLib.guessMcVersion(instance, meta);
  const dependencies = [];
  const autoDependencies = [];
  const missingDeps = [];
  let main = null;

  const pushDependency = (entry, auto) => {
    if (!entry) return;
    if (main && String(entry.filename).toLowerCase() === String(main.filename).toLowerCase()) return;
    const key = String(entry.key || `${entry.source || source}:${entry.projectId || ''}:${entry.filename}`).toLowerCase();
    const exists = [...autoDependencies, ...dependencies].some((x) =>
      String(x.key).toLowerCase() === key
      || String(x.filename).toLowerCase() === String(entry.filename).toLowerCase());
    if (exists) return;
    const item = { ...entry, dep: true, key, auto: Boolean(auto) };
    if (auto) autoDependencies.push(item);
    else dependencies.push(item);
  };

  if (source !== 'curseforge') {
    const ver = (await net.fetchJson(`${MODRINTH}/version/${encodeURIComponent(versionId)}`, { timeout: 15000 }));
    const file = (ver.files || []).find((f) => f.primary) || (ver.files || [])[0];
    if (!file) throw new Error('该版本没有可用文件');
    main = {
      url: file.url, filename: file.filename, size: file.size, sha1: (file.hashes && file.hashes.sha1) || '',
      dir: targetDir, dep: false, key: `main:${String(file.filename).toLowerCase()}`, projectId: String(projectId || ''), versionId: String(versionId || ''),
      source: 'modrinth',
    };
    const depsList = skipDependencies ? [] : (ver.dependencies || []);
    for (const d of depsList) {
      if (d.dependency_type !== 'required' || !d.project_id) continue;
      const depMeta = await net.fetchJson(`${MODRINTH}/project/${d.project_id}`, { timeout: 15000 }).catch(() => null);
      if (!depMeta) continue;
      if (isFabricApiProject(depMeta.title, depMeta.slug, d.project_id)) continue;
      // 注意：facets 必须 URL 编码，裸 ["26.3"] 会被 Modrinth 拒绝返回空（前置就一直下不上）
      const gvFacet = encodeURIComponent(JSON.stringify([gameVersion]));
      const ldFacet = encodeURIComponent(JSON.stringify([(ver.loaders || ['fabric'])[0]]));
      let depVers = await net.fetchJson(`${MODRINTH}/project/${d.project_id}/version?game_versions=${gvFacet}&loaders=${ldFacet}`, { timeout: 15000 }).catch(() => []);
      if (!Array.isArray(depVers) || !depVers.length) {
        // 精确版本没有：放宽到仅按游戏版本找（前置版本号常滞后）
        depVers = await net.fetchJson(`${MODRINTH}/project/${d.project_id}/version?game_versions=${gvFacet}`, { timeout: 15000 }).catch(() => []);
      }
      const dv = Array.isArray(depVers) ? depVers[0] : null;
      const depFile = dv && ((dv.files || []).find((f) => f.primary) || (dv.files || [])[0]);
      if (!depFile) {
        log.warn(`前置 ${depMeta.title || d.project_id} 没有适配 ${gameVersion} 的版本，跳过自动安装`);
        missingDeps.push({ projectId: d.project_id, title: depMeta.title || d.project_id, reason: `没有适配 ${gameVersion || '当前版本'} 的文件` });
        continue;
      }
      if (installed.has(String(depFile.filename).toLowerCase())) continue;
      pushDependency({
        url: depFile.url,
        filename: depFile.filename,
        size: depFile.size,
        sha1: (depFile.hashes && depFile.hashes.sha1) || '',
        dir: targetDir,
        projectId: String(d.project_id),
        title: depMeta.title || String(d.project_id),
        slug: depMeta.slug || '',
        versionId: String(dv.id || ''),
        versionNumber: String(dv.version_number || dv.name || ''),
        source: 'modrinth',
      }, false);
    }
  } else {
    const f = await cfFetch(`/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(versionId)}`);
    const file = f.data || {};
    if (!file.downloadUrl) throw new Error('该文件没有直链（CF 限制），请改用 Modrinth 源');
    main = {
      url: file.downloadUrl, filename: file.fileName, size: file.fileLength || 0, sha1: parseCfFileHashes(file),
      dir: targetDir, dep: false, key: `main:${String(file.fileName).toLowerCase()}`, projectId: String(projectId || ''), versionId: String(versionId || ''),
      source: 'curseforge',
    };
    const CF_LOADER = { forge: '1', fabric: '4', quilt: '5', neoforge: '6' };
    const mainLoaders = (file.gameVersions || []).filter((g) => /^(forge|fabric|quilt|neoforge)$/i.test(String(g)));
    const cfLoader = mainLoaders.length ? CF_LOADER[String(mainLoaders[0]).toLowerCase()] : '';
    const depGv = gameVersion || ((file.gameVersions || []).find((g) => /^\d/.test(String(g))) || '');
    const required = skipDependencies ? [] : (file.dependencies || []).filter((d) => Number(d.relationType) === 3 && d.modId).slice(0, 12);
    for (const d of required) {
      const depId = String(d.modId);
      try {
        const depModRes = await cfFetch(`/mods/${encodeURIComponent(depId)}`, undefined, { timeout: 12000, retries: 1 }).catch(() => null);
        const depMod = (depModRes && depModRes.data) || depModRes || {};
        const depTitle = depMod.name || depId;
        const slug = depMod.slug || '';
        if (isFabricApiProject(depTitle, slug, depId)) continue;
        const params = { index: '0', pageSize: '50' };
        if (depGv) params.gameVersion = String(depGv);
        if (cfLoader && String(type) === 'mod') params.modLoaderType = cfLoader;
        const depFilesRes = await cfFetch(`/mods/${encodeURIComponent(depId)}/files`, params, { timeout: 12000, retries: 1 }).catch(() => null);
        const depFiles = (depFilesRes && depFilesRes.data) || [];
        const depFile = depFiles
          .filter((x) => x && x.fileName && (x.downloadUrl || cfFileCdnUrl(x.id, x.fileName)))
          .sort((a, b) => (Date.parse(b.fileDate) || 0) - (Date.parse(a.fileDate) || 0))[0];
        if (!depFile) {
          missingDeps.push({ projectId: depId, title: depTitle, reason: `没有适配 ${depGv || '当前版本'} 的文件` });
          continue;
        }
        if (installed.has(String(depFile.fileName).toLowerCase())) continue;
        pushDependency({
          url: depFile.downloadUrl || cfFileCdnUrl(depFile.id, depFile.fileName),
          filename: depFile.fileName,
          size: depFile.fileLength || 0,
          sha1: parseCfFileHashes(depFile),
          dir: targetDir,
          projectId: depId,
          title: depTitle,
          slug,
          versionId: String(depFile.id || ''),
          versionNumber: String(depFile.displayName || depFile.fileName || ''),
          source: 'curseforge',
        }, false);
      } catch (e) {
        log.warn(`解析 CurseForge 前置 ${depId} 失败：${e.message}`);
        missingDeps.push({ projectId: depId, title: depId, reason: String(e.message || e) });
      }
    }
  }

  const allDeps = [...autoDependencies, ...dependencies];
  const items = [main, ...allDeps].filter(Boolean);
  return {
    main,
    items,
    dependencies,
    autoDependencies,
    missingDeps,
    gameVersion,
    installedAlready: items.every((i) => installed.has(String(i.filename).toLowerCase())),
  };
}

/** 执行安装（下载到实例目录），onProgress 汇报；整合包走下载到缓存待导入 */
async function install(payload, onProgress, opts = {}) {
  if (payload && payload.type === 'modpack') return installModpack(payload, onProgress, opts);
  const hasSelection = Boolean(payload && Array.isArray(payload.selectedDependencies));
  const plan = await planInstall(hasSelection ? payload : { ...payload, skipDependencies: true });
  const selected = hasSelection
    ? new Set(payload.selectedDependencies.map((x) => String(x).toLowerCase()))
    : null;
  const chosenDeps = selected
    ? (plan.dependencies || []).filter((d) => selected.has(String(d.key).toLowerCase()))
    : [];
  const items = [plan.main, ...(selected ? (plan.autoDependencies || []) : []), ...chosenDeps].filter(Boolean);
  const report = (p) => onProgress && onProgress(p);
  const results = [];
  for (const [i, item] of items.entries()) {
    report({ stage: 'download', message: `下载 ${item.filename}（${i + 1}/${items.length}）`, percent: Math.round((i / Math.max(1, items.length)) * 100) });
    const dest = safe.safeJoin(item.dir, item.filename);
    if (opts.signal && opts.signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    await net.download(item.url, dest, {
      expectedSize: item.size || 0,
      expectedSha1: item.sha1 || '',
      expectZip: /\.(jar|zip)$/i.test(dest),
      retries: 2,
      signal: opts.signal,
    });
    results.push({ filename: item.filename, dep: Boolean(item.dep), path: dest });
  }
  report({ stage: 'done', message: '安装完成', percent: 100 });
  log.info(`资源安装完成：${results.map((r) => r.filename).join('、')}`);
  return { ok: true, files: results };
}

/** 解析在线整合包版本的下载文件信息（Modrinth .mrpack / CurseForge .zip）。 */
async function resolveContentFile(payload) {
  const { source, projectId, versionId } = payload || {};
  if (source !== 'curseforge') {
    const ver = await net.fetchJson(`${MODRINTH}/version/${encodeURIComponent(versionId)}`, { timeout: 15000 });
    const file = (ver.files || []).find((f) => f.primary) || (ver.files || [])[0];
    if (!file || !file.url) throw new Error('该版本没有可用文件');
    return {
      source: 'modrinth',
      filename: safe.safeEntryName(String(file.filename || `modpack-${versionId}.mrpack`)),
      urls: [file.url],
      size: Number(file.size) || 0,
      sha1: String((file.hashes && file.hashes.sha1) || ''),
    };
  }
  const resolved = await resolveCurseforgeFile(projectId, versionId);
  const urls = (resolved.urls || []).filter(Boolean);
  if (!urls.length) throw new Error('该整合包文件没有可用下载地址');
  return {
    source: 'curseforge',
    filename: resolved.fileName,
    urls,
    size: Number(resolved.size) || 0,
    sha1: String((resolved.hashes && resolved.hashes.sha1) || ''),
  };
}

/** 下载在线整合包到缓存目录，返回本地文件路径交给 modpack:install 导入。 */
async function installModpack(payload, onProgress, opts = {}) {
  const report = (p) => onProgress && onProgress(p);
  const info = await resolveContentFile(payload);
  let filename = String(info.filename || '').trim() || 'modpack.mrpack';
  if (!/\.(zip|mrpack)$/i.test(filename)) filename += info.source === 'curseforge' ? '.zip' : '.mrpack';
  filename = safe.safeEntryName(filename);
  const destDir = path.join(cacheDir(), 'modpacks');
  const dest = safe.safeJoin(destDir, filename);
  await fsp.mkdir(destDir, { recursive: true });

  let lastErr = null;
  for (const url of info.urls) {
    if (opts.signal && opts.signal.aborted) {
      const e = new Error('已取消');
      e.aborted = true;
      throw e;
    }
    let bytes = 0;
    let lastEmit = 0;
    let lastPct = -1;
    const push = (force) => {
      const now = Date.now();
      if (!force && now - lastEmit < 180) return;
      lastEmit = now;
      const pct = info.size ? Math.min(99, Math.floor((bytes / info.size) * 100)) : 50;
      if (!force && pct === lastPct) return;
      lastPct = pct;
      const sizeText = info.size
        ? `${(bytes / 1048576).toFixed(1)} / ${(info.size / 1048576).toFixed(1)} MB`
        : `${(bytes / 1048576).toFixed(1)} MB`;
      report({ stage: 'download', message: `下载整合包 ${filename} · ${sizeText}`, percent: pct });
    };
    try {
      report({ stage: 'download', message: `开始下载整合包 ${filename}`, percent: 0 });
      const r = await net.download(url, dest, {
        expectedSize: info.size || 0,
        expectedSha1: info.sha1 || '',
        expectZip: true,
        retries: 2,
        signal: opts.signal,
        onBytes: (n) => {
          bytes += Number(n) || 0;
          push(false);
        },
      });
      push(true);
      log.info(`在线整合包已下载：${filename}`);
      return { ok: true, file: dest, filename, skipped: Boolean(r && r.skipped), size: (r && r.size) || bytes };
    } catch (e) {
      if (e && e.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('整合包下载失败');
}


/**
 * 解析 CurseForge 清单里的 projectID/fileID：返回文件名、下载地址、大小与 SHA-1。
 * 整合包 manifest 只有数字 ID，没有文件名，必须先查文件接口。
 */
const cfProjectDirCache = new Map();
async function cfProjectDir(projectId) {
  const key = String(projectId);
  if (cfProjectDirCache.has(key)) return cfProjectDirCache.get(key);
  let dir = 'mods';
  try {
    const r = await cfFetch(`/mods/${encodeURIComponent(projectId)}`, undefined, { timeout: 15000, retries: 3 });
    const p = (r && r.data) ? r.data : r;
    const cls = Number(p && p.classId);
    if (cls === 6552) dir = 'shaderpacks';
    else if (cls === 12) dir = 'resourcepacks';
  } catch {}
  cfProjectDirCache.set(key, dir);
  return dir;
}

function cfFileCdnUrl(fileId, fileName) {
  const n = String(Number(fileId) || fileId || '');
  if (!n || !fileName) return '';
  const prefix = n.slice(0, Math.max(1, n.length - 3));
  const suffix = n.slice(-3);
  return `https://edge.forgecdn.net/files/${prefix}/${suffix}/${encodeURIComponent(fileName)}`;
}

let cfWidgetTail = Promise.resolve();
let cfWidgetLastAt = 0;

/** 备用 cfwidget 查询也排一下队，避免主中转限流后备用源又被并发打满。 */
function cfWidgetProject(projectId) {
  const run = async () => {
    const wait = cfWidgetLastAt + 180 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    cfWidgetLastAt = Date.now();
    return net.fetchJson(`https://api.cfwidget.com/${encodeURIComponent(projectId)}`, {
      timeout: 15000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
  };
  const next = cfWidgetTail.then(run, run);
  cfWidgetTail = next.catch(() => {});
  return next;
}

/** 中转持续限流时的备用解析：cfwidget 公开项目信息含文件名，可按 CF CDN 规则拼出下载地址。 */
async function resolveCurseforgeViaWidget(projectId, fileId) {
  const list = await cfWidgetProject(projectId);
  const files = Array.isArray(list && list.files) ? list.files : [];
  const hit = files.find((x) => x && String(x.id) === String(fileId));
  if (!hit || !hit.name) throw new Error('备用信息源中找不到该文件');
  const fileName = safe.safeEntryName(String(hit.name));
  const url = cfFileCdnUrl(hit.id || fileId, fileName);
  if (!url) throw new Error('备用信息源文件名为空');
  return {
    fileName,
    dir: 'mods',
    urls: [url],
    hashes: {},
    size: Number(hit.filesize) || 0,
  };
}

const cfResolveCache = new Map();
const cfResolveInflight = new Map();

async function normalizeCurseforgeFile(file, fileId, projectId) {
  if (!file || !file.fileName) throw new Error('CurseForge 文件信息不完整');
  const fileName = safe.safeEntryName(String(file.fileName));
  if (!fileName) throw new Error('CurseForge 文件名不合法');
  const urls = [];
  if (file.downloadUrl) urls.push(String(file.downloadUrl));
  // 作者关闭第三方下载时 API 不返直链；按 CF 文件 CDN 规则补一个（与 PCL 相同）
  const fallback = cfFileCdnUrl(file.id || fileId, file.fileName);
  if (fallback && !urls.includes(fallback)) urls.push(fallback);
  const hashes = {};
  for (const h of file.hashes || []) {
    if (!h || !h.value) continue;
    if (h.algo === 1 || String(h.algo).toLowerCase() === 'sha1') hashes.sha1 = String(h.value).toLowerCase();
    if (h.algo === 2 || String(h.algo).toLowerCase() === 'md5') hashes.md5 = String(h.value).toLowerCase();
  }
  // 模组 jar 直接放 mods，省掉每个模组额外一次项目信息查询，降低中转触发限流的概率
  const dir = /\.jar$/i.test(fileName) ? 'mods' : await cfProjectDir(file.modId || projectId);
  return {
    fileName,
    dir,
    urls,
    hashes,
    size: Number(file.fileLength) || 0,
  };
}

/** 执行一次批量文件查询请求（含一次重试与超时/取消处理）。 */
async function postCurseforgeBatch(url, headers, ids, signal) {
  let lastErr = null;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    if (signal && signal.aborted) {
      const e = new Error('已取消');
      e.aborted = true;
      throw e;
    }
    let response;
    try {
      const timeout = AbortSignal.timeout(30000);
      const requestSignal = signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeout])
        : timeout;
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fileIds: ids }),
        signal: requestSignal,
      });
    } catch (e) {
      if (signal && signal.aborted) {
        const aborted = new Error('已取消');
        aborted.aborted = true;
        throw aborted;
      }
      lastErr = new Error(`CurseForge 批量查询失败：${e.message}`);
      if (attempt < 1) await new Promise((r) => setTimeout(r, 700));
      continue;
    }
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const message = payload && ((payload.error && payload.error.message) || payload.message);
      const error = new Error(message || `CurseForge 批量查询返回 HTTP ${response.status}`);
      error.status = response.status;
      lastErr = error;
      if (response.status >= 400 && response.status < 500
        && response.status !== 408 && response.status !== 429) break;
      if (attempt < 1) await new Promise((r) => setTimeout(r, 800));
      continue;
    }
    if (payload && payload.ok === true && Object.prototype.hasOwnProperty.call(payload, 'data')) {
      payload = payload.data;
    }
    const list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.data) ? payload.data : null);
    if (!list) throw new Error('CurseForge 批量查询返回格式异常');
    return list;
  }
  throw lastErr || new Error('CurseForge 批量查询失败');
}

/**
 * CurseForge 批量查询文件信息：POST /mods/files。
 * 站点中转走新增的 /files 接口；旧版插件返回 404 时回退公共元数据镜像，
 * 仍失败则由调用方回退逐文件查询。
 */
async function cfFetchBatch(fileIds, signal) {
  const target = curseforgeTarget();
  if (target.kind === 'domain' && !target.configured) {
    throw new Error('当前域尚未配置 CurseForge API Key，请联系域管理员');
  }
  const ids = [...new Set(fileIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  if (target.kind === 'domain') {
    const relay = String(target.relayUrl || '').replace(/\/+$/, '');
    const proxyHeaders = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'SWUSTMCL',
    };
    try {
      return await postCurseforgeBatch(`${relay}/files`, proxyHeaders, ids, signal);
    } catch (e) {
      if (e && e.aborted) throw e;
      const unsupported = e && (e.status === 404 || e.status === 405 || e.status === 501
        || /HTTP\s*(404|405|501)|接口不存在|not\s*found|不支持|not implemented/i.test(String(e.message || '')));
      if (!unsupported) throw e;
      log.warn('站点插件不支持 CurseForge 批量查询，已回退公共元数据镜像');
    }
  }
  const base = target.kind === 'direct' ? CURSEFORGE : PUBLIC_CF_MIRROR;
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'SWUSTMCL',
    ...(target.kind === 'direct' ? { 'x-api-key': target.key } : {}),
  };
  return postCurseforgeBatch(`${base}/mods/files`, headers, ids, signal);
}

async function resolveCurseforgeFiles(items, options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const signal = options.signal || null;
  const pairs = [];
  const seen = new Set();
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw) continue;
    const projectId = String(raw.projectID != null ? raw.projectID : (raw.projectId || '')).trim();
    const fileId = String(raw.fileID != null ? raw.fileID : (raw.fileId || '')).trim();
    if (!/^\d+$/.test(projectId) || !/^\d+$/.test(fileId)) continue;
    const key = `${projectId}/${fileId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ projectId, fileId, key });
  }
  const result = new Map();
  const pending = [];
  for (const pair of pairs) {
    const cached = cfResolveCache.get(pair.key);
    if (cached) result.set(pair.key, cached);
    else if (!cfResolveInflight.has(pair.key)) pending.push(pair);
  }
  const total = pairs.length;
  let processed = total - pending.length;
  const emit = () => {
    if (onProgress) onProgress({ done: processed, total, percent: total ? Math.round((processed / total) * 100) : 100 });
  };
  emit();
  const CHUNK_IDS = 100;
  for (let i = 0; i < pending.length; i += CHUNK_IDS) {
    if (signal && signal.aborted) {
      const e = new Error('已取消');
      e.aborted = true;
      throw e;
    }
    const chunk = pending.slice(i, i + CHUNK_IDS);
    const byFileId = new Map();
    for (const pair of chunk) {
      if (!byFileId.has(pair.fileId)) byFileId.set(pair.fileId, []);
      byFileId.get(pair.fileId).push(pair);
    }
    const list = await cfFetchBatch([...byFileId.keys()], signal);
    for (const file of list) {
      if (!file || file.id == null) continue;
      const targets = byFileId.get(String(file.id));
      if (!targets) continue;
      for (const pair of targets) {
        try {
          const normalized = await normalizeCurseforgeFile(file, pair.fileId, pair.projectId);
          if (cfResolveCache.size >= 5000) cfResolveCache.delete(cfResolveCache.keys().next().value);
          cfResolveCache.set(pair.key, normalized);
          result.set(pair.key, normalized);
        } catch {}
      }
    }
    processed = Math.min(total, processed + chunk.length);
    emit();
  }
  return result;
}

async function doResolveCurseforgeFile(projectId, fileId) {
  let f;
  try {
    f = await cfFetch(`/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, undefined, {
      timeout: 15000,
      retries: 3,
    });
  } catch (e) {
    try {
      const viaWidget = await resolveCurseforgeViaWidget(projectId, fileId);
      log.warn(`CurseForge 文件解析失败，已切换备用源：${projectId}/${fileId}`);
      return viaWidget;
    } catch {
      throw e;
    }
  }
  const file = (f && f.data) ? f.data : f;
  return normalizeCurseforgeFile(file, fileId, projectId);
}

async function resolveCurseforgeFile(projectId, fileId) {
  const key = `${projectId}/${fileId}`;
  if (cfResolveCache.has(key)) return cfResolveCache.get(key);
  if (cfResolveInflight.has(key)) return cfResolveInflight.get(key);
  const p = (async () => {
    const result = await doResolveCurseforgeFile(projectId, fileId);
    if (cfResolveCache.size >= 5000) cfResolveCache.delete(cfResolveCache.keys().next().value);
    cfResolveCache.set(key, result);
    return result;
  })();
  cfResolveInflight.set(key, p);
  try {
    return await p;
  } finally {
    cfResolveInflight.delete(key);
  }
}

module.exports = { search, searchCached, prefetchDefaultSearch, versions, projectMeta, planInstall, install, chineseAlias, localizeProjects, hasCfKey, resolveCurseforgeFile, resolveCurseforgeFiles, cacheDir, cacheInfo, clearCache, isSafeCacheDir };
