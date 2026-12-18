'use strict';
/**
 * Minecraft.net 新闻聚合：
 * - v2/news.json：官网新闻条目
 * - v2/javaPatchNotes.json：Java 版更新日志条目
 * 合并后按日期倒序，带 10 分钟内存缓存，网络失败时回退到上次缓存。
 */
const net = require('./net');

const BASE = 'https://launchercontent.mojang.com';
const TTL = 10 * 60 * 1000;
const MAX_ITEMS = 60;
let cache = { at: 0, items: null };
let inflight = null;

function fullUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return BASE + (s.startsWith('/') ? s : '/' + s);
}

function patchLink(entry) {
  const id = String((entry && entry.id) || '').toLowerCase();
  const version = String((entry && entry.version) || (entry && entry.title) || '').toLowerCase()
    .replace(/^minecraft:\s*java edition\s*/i, '')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const slug = id || version;
  if (!slug) return 'https://www.minecraft.net/en-us/download';
  if (/release candidate|snapshot|pre-release|\brc\b/i.test(String((entry && entry.title) || ''))) {
    return 'https://www.minecraft.net/en-us/download';
  }
  return 'https://www.minecraft.net/en-us/article/minecraft-java-edition-' + slug;
}

function normalizeNews(entries) {
  return (Array.isArray(entries) ? entries : []).map((e) => ({
    title: String((e && e.title) || '').trim(),
    date: String((e && e.date) || ''),
    image: fullUrl(e && (
      (e.playPageImage && e.playPageImage.url)
      || (e.newsPageImage && e.newsPageImage.url)
      || (e.image && e.image.url)
    )),
    url: /^https?:\/\//i.test(String((e && e.readMoreLink) || '')) ? String(e.readMoreLink) : '',
    category: String((e && e.category) || ''),
    source: 'news',
  })).filter((e) => e.title);
}

function normalizePatch(entries) {
  return (Array.isArray(entries) ? entries : []).map((e) => ({
    title: String((e && e.title) || '').trim(),
    date: String((e && e.date) || ''),
    image: fullUrl(e && e.image && e.image.url),
    url: patchLink(e),
    category: 'Minecraft: Java Edition',
    source: 'patch',
  })).filter((e) => e.title);
}

function sortKey(item) {
  const raw = String(item.date || '');
  const t = Date.parse(raw);
  if (Number.isFinite(t)) return t;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : 0;
}

async function fetchFeed(path) {
  const data = await net.fetchJson(BASE + path, {
    timeout: 12000,
    retries: 1,
    headers: { Accept: 'application/json' },
  });
  return data && Array.isArray(data.entries) ? data.entries : (Array.isArray(data) ? data : []);
}

async function load() {
  const [newsRes, patchRes] = await Promise.allSettled([
    fetchFeed('/v2/news.json'),
    fetchFeed('/v2/javaPatchNotes.json'),
  ]);
  const items = [];
  if (newsRes.status === 'fulfilled') items.push(...normalizeNews(newsRes.value));
  if (patchRes.status === 'fulfilled') items.push(...normalizePatch(patchRes.value));
  if (!items.length) throw new Error('无法获取 Minecraft.net 新闻信息');
  const seen = new Set();
  const merged = items
    .sort((a, b) => sortKey(b) - sortKey(a))
    .filter((it) => {
      const k = it.title + '|' + it.date;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, MAX_ITEMS);
  return merged;
}

async function list(force = false) {
  if (!force && cache.items && Date.now() - cache.at < TTL) return cache.items;
  if (inflight) return inflight;
  inflight = load()
    .then((items) => {
      cache = { at: Date.now(), items };
      inflight = null;
      return items;
    })
    .catch((err) => {
      inflight = null;
      if (cache.items) return cache.items;
      throw err;
    });
  return inflight;
}

module.exports = { list, _internal: { normalizeNews, normalizePatch, sortKey, patchLink } };
