'use strict';
/**
 * 启动器「域」：添加站点型域、缓存 manifest、下载域内资源。
 * 域清单协议 v1：站点部署 launcher-domain 插件后提供
 * GET <base>/api/plugins/launcher-domain/manifest
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const net = require('./net');
const safe = require('./safe');

const MANIFEST_PATH = '/api/plugins/launcher-domain/manifest';
const STORE_VERSION = 1;

function storePath() {
  return path.join(app.getPath('userData'), 'domains.json');
}

function readStore() {
  try {
    const value = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    if (value && value.version === STORE_VERSION && Array.isArray(value.items)) {
      return { version: STORE_VERSION, activeId: value.activeId || 'personal', items: value.items };
    }
  } catch {}
  return { version: STORE_VERSION, activeId: 'personal', items: [] };
}

function writeStore(store) {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf8');
}

/** 从 Windows 启动参数里找域邀请 URI（协议点击 / 第二实例）。 */
function inviteFromArgs(argv) {
  const pattern = /^(?:swustmcl:\/\/(?:add-domain|domain)(?:[/?#]|$)|swustmcl:domain:|ymcl:site:)/i;
  return (argv || []).find((arg) => pattern.test(String(arg || ''))) || '';
}

function decodeInvite(input) {
  let value = String(input || '').trim();
  if (!value) throw new Error('请填写域地址或邀请内容');
  if (/^swustmcl:domain:/i.test(value)) {
    try { value = decodeURIComponent(value.slice('swustmcl:domain:'.length)); } catch { throw new Error('启动器邀请编码不正确'); }
  } else if (/^ymcl:site:/i.test(value)) {
    try { value = decodeURIComponent(value.slice('ymcl:site:'.length)); } catch { throw new Error('启动器邀请编码不正确'); }
  } else if (/^swustmcl:\/\/(?:add-domain|domain)(?:[/?#]|$)/i.test(value)) {
    let url;
    try { url = new URL(value); } catch { throw new Error('启动器邀请格式不正确'); }
    value = url.searchParams.get('url') || '';
  } else if (/^swustmcl:\/\//i.test(value)) {
    throw new Error('不支持的启动器邀请');
  }
  return value.trim();
}

function normalizeBase(input) {
  let value = decodeInvite(input);
  if (!value) throw new Error('邀请中没有域地址');
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  let url;
  try { url = new URL(value); } catch { throw new Error('域地址格式不正确'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('域地址只支持 http/https');
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith(MANIFEST_PATH)) pathname = pathname.slice(0, -MANIFEST_PATH.length);
  return `${url.origin}${pathname}`;
}

function manifestUrl(base) {
  return `${base}${MANIFEST_PATH}`;
}

function resolveUrl(value, base) {
  if (!value) return '';
  try { return new URL(String(value), base.endsWith('/') ? base : `${base}/`).toString(); } catch { return ''; }
}

function normalizePack(raw, base) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const instance = raw.instance && typeof raw.instance === 'object' ? raw.instance : {};
  return {
    id: String(raw.id),
    name: String(raw.name || '未命名整合包').slice(0, 80),
    description: String(raw.description || '').slice(0, 300),
    icon: resolveUrl(raw.icon, base),
    serverId: String(raw.serverId || ''),
    policy: raw.policy === 'required' ? 'required' : 'optional',
    minJava: Number(raw.minJava) || 0,
    latestVersion: Number(raw.latestVersion) || 0,
    fileCount: Number(raw.fileCount) || 0,
    totalSize: Number(raw.totalSize) || 0,
    updatedAt: raw.updatedAt || null,
    instance: {
      mcVersion: String(instance.mcVersion || ''),
      loader: String(instance.loader || ''),
      loaderVersion: String(instance.loaderVersion || ''),
      javaMajor: Number(instance.javaMajor) || 0,
    },
  };
}

function normalizeHomeLayout(raw) {
  if (!raw || typeof raw !== 'object' || !raw.cards || typeof raw.cards !== 'object') return null;
  const ids = ['launch', 'servers', 'calendar', 'announce', 'clock', 'pinned', 'news', 'recent', 'activity'];
  const round4 = (value) => Math.round(value * 10000) / 10000;
  const hasFreeform = Number(raw.version) >= 2 || Object.values(raw.cards).some((card) =>
    card && typeof card === 'object' && Number.isFinite(Number(card.x)) && Number.isFinite(Number(card.w))
  );
  const cards = {};
  if (hasFreeform) {
    for (const id of ids) {
      const card = raw.cards[id];
      if (!card || typeof card !== 'object') continue;
      const x = Number(card.x), w = Number(card.w), y = Number(card.y), h = Number(card.h);
      if (![x, w, y, h].every(Number.isFinite)) continue;
      const dock = ['left', 'right', 'top'].includes(card.dock) ? card.dock : '';
      let nx = round4(Math.max(0, Math.min(1, x)));
      let nw = round4(Math.max(0.1, Math.min(1, w)));
      let ny = Math.max(0, Math.min(5000, Math.round(y)));
      const nh = Math.max(100, Math.min(2000, Math.round(h)));
      if (nx + nw > 1) nx = round4(Math.max(0, 1 - nw));
      if (dock === 'left') nx = 0;
      else if (dock === 'right') nx = round4(Math.max(0, 1 - nw));
      else if (dock === 'top') ny = 0;
      const out = { x: nx, w: nw, y: ny, h: nh, visible: card.visible !== false };
      if (dock) out.dock = dock;
      cards[id] = out;
    }
    if (!Object.keys(cards).length) return null;
    return { version: 2, referenceWidth: 1164, cards };
  }
  for (const id of ids) {
    const card = raw.cards[id];
    if (!card || typeof card !== 'object') continue;
    cards[id] = {
      visible: card.visible !== false,
      col: Math.max(1, Math.min(12, Number(card.col) || 1)),
      width: Math.max(1, Math.min(12, Number(card.width) || 1)),
      row: Math.max(1, Math.min(200, Number(card.row) || 1)),
      height: Math.max(1, Math.min(30, Number(card.height) || 1)),
    };
  }
  if (!Object.keys(cards).length) return null;
  return { version: 1, columns: 12, rowHeight: 40, gap: 16, cards };
}

/** 从代理/服务端描述里提取真正的 Minecraft 版本，如 Velocity 1.7.2-26.3 → 26.3。 */
function guessMcVersion(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const match = text.match(/(\d+\.\d+(?:\.\d+)?)\s*$/);
  return match ? match[1] : '';
}

function normalizeServer(raw, base) {
  if (!raw || typeof raw !== 'object') return null;
  const host = String(raw.host || '').trim();
  const port = Math.min(65535, Math.max(1, Number(raw.port) || 25565));
  if (!host) return null;
  const pack = normalizePack(raw.pack, base);
  return {
    id: String(raw.id || `${host}:${port}`),
    name: String(raw.name || host).slice(0, 60),
    host,
    port,
    note: String(raw.note || '').slice(0, 200),
    altHosts: Array.isArray(raw.altHosts)
      ? raw.altHosts.map((host) => String(host || '').trim()).filter(Boolean).slice(0, 16)
      : [],
    icon: resolveUrl(raw.icon, base),
    sortOrder: Number(raw.sortOrder) || 0,
    online: Boolean(raw.online),
    onlineCount: Number(raw.onlineCount) || 0,
    maxPlayers: Number(raw.maxPlayers) || 0,
    version: String(raw.version || ''),
    // version 可能是代理核心版本（Velocity 1.7.2-26.3），不能直接和实例 mcVersion 比较。
    mcVersion: String(raw.mcVersion || (pack && pack.instance && pack.instance.mcVersion)
      || guessMcVersion(raw.version) || ''),
    lastSeenAt: raw.lastSeenAt || null,
    pack,
  };
}

function normalizeResource(raw, base) {
  if (!raw || typeof raw !== 'object') return null;
  const url = resolveUrl(raw.url, base);
  if (!url || !safe.isHttpUrl(url)) return null;
  const type = ['modpack', 'resourcepack', 'shaderpack', 'other'].includes(raw.type) ? raw.type : 'other';
  return {
    id: String(raw.id || url),
    name: String(raw.name || '未命名资源').slice(0, 80),
    description: String(raw.description || '').slice(0, 500),
    type,
    url,
    sha256: /^[0-9a-f]{64}$/i.test(String(raw.sha256 || '')) ? String(raw.sha256).toLowerCase() : '',
    size: Math.max(0, Number(raw.size) || 0),
    version: String(raw.version || '').slice(0, 40),
    icon: resolveUrl(raw.icon, base),
  };
}

function normalizeManifest(raw, base) {
  if (!raw || typeof raw !== 'object') throw new Error('域清单不是有效的 JSON 对象');
  if (Number(raw.version) !== 1) throw new Error('域清单协议版本不受支持');
  const servers = (Array.isArray(raw.servers) ? raw.servers : []).map((s) => normalizeServer(s, base)).filter(Boolean);
  const resources = (Array.isArray(raw.resources) ? raw.resources : []).map((r) => normalizeResource(r, base)).filter(Boolean);
  const packs = (Array.isArray(raw.packs) ? raw.packs : []).map((p) => normalizePack(p, base)).filter(Boolean);
  // 兼容站点把整合包放在顶层 packs、用 serverId 关联服务器（而不是内嵌 servers[].pack）的写法
  for (const server of servers) {
    if (server.pack) continue;
    const bound = packs.find((p) => p.serverId && p.serverId === server.id);
    if (bound) server.pack = bound;
  }
  const auth = raw.auth && typeof raw.auth === 'object' ? raw.auth : {};
  return {
    version: 1,
    id: String(raw.id || 'domain').slice(0, 80),
    name: String(raw.name || '社团域').slice(0, 60),
    description: String(raw.description || '').slice(0, 300),
    icon: resolveUrl(raw.icon, base),
    siteUrl: resolveUrl(raw.siteUrl, base) || base,
    yggdrasilUrl: resolveUrl(raw.yggdrasilUrl || auth.yggdrasilUrl, base),
    announcement: {
      text: String((raw.announcement && raw.announcement.text) || '').slice(0, 2000),
      updatedAt: (raw.announcement && raw.announcement.updatedAt) || null,
    },
    auth: {
      yggdrasilUrl: resolveUrl(auth.yggdrasilUrl || raw.yggdrasilUrl, base),
      loginUrl: String(auth.loginUrl || ''),
      playersUrl: String(auth.playersUrl || ''),
      browserLogin: auth.browserLogin === true,
    },
    curseforge: {
      relayUrl: resolveUrl((raw.curseforge && raw.curseforge.relayUrl) || '', base),
      configured: Boolean(raw.curseforge && raw.curseforge.configured),
    },
    servers,
    resources,
    packs,
    homeLayout: normalizeHomeLayout(raw.homeLayout),
    updatedAt: raw.updatedAt || null,
  };
}

async function fetchManifest(base) {
  const response = await net.fetchJson(manifestUrl(base), { timeout: 15000, retries: 1 });
  const raw = response && response.data && typeof response.data === 'object' ? response.data : response;
  return normalizeManifest(raw, base);
}

function personalDomain() {
  return {
    id: 'personal',
    personal: true,
    url: '',
    name: '个人域',
    icon: '',
    manifest: {
      version: 1,
      name: '个人域',
      description: '本机个人环境，使用启动器本地账户与服务器。',
      icon: '',
      siteUrl: '',
      announcement: { text: '', updatedAt: null },
      servers: [],
      resources: [],
      packs: [],
      homeLayout: null,
      auth: null,
      curseforge: null,
    },
    fetchedAt: null,
    error: '',
  };
}

function state() {
  const store = readStore();
  const items = [personalDomain(), ...store.items];
  const activeId = items.some((item) => item.id === store.activeId) ? store.activeId : 'personal';
  return { version: STORE_VERSION, activeId, items };
}

function list() {
  return readStore().items;
}

function find(id) {
  if (id === 'personal') return personalDomain();
  return readStore().items.find((item) => item.id === id) || null;
}

function active() {
  const current = state();
  return current.items.find((item) => item.id === current.activeId) || personalDomain();
}

function setActive(id) {
  const store = readStore();
  if (id !== 'personal' && !store.items.some((item) => item.id === id)) throw new Error('域不存在');
  if (store.activeId !== id) {
    store.activeId = id;
    writeStore(store);
  }
  return state();
}

async function add(input) {
  const base = normalizeBase(input);
  const store = readStore();
  const existing = store.items.find((item) => item.url === base);
  if (existing) return refresh(existing.id);
  const manifest = await fetchManifest(base);
  const item = {
    id: base,
    url: base,
    name: manifest.name,
    icon: manifest.icon,
    manifest,
    fetchedAt: new Date().toISOString(),
    error: '',
  };
  store.items.push(item);
  store.activeId = item.id;
  writeStore(store);
  return item;
}

async function refresh(id) {
  const store = readStore();
  const item = store.items.find((entry) => entry.id === id);
  if (!item) throw new Error('域不存在');
  try {
    item.manifest = await fetchManifest(item.url);
    item.name = item.manifest.name;
    item.icon = item.manifest.icon;
    item.fetchedAt = new Date().toISOString();
    item.error = '';
    writeStore(store);
    return item;
  } catch (error) {
    item.error = error.message || '刷新失败';
    writeStore(store);
    throw error;
  }
}

function remove(id) {
  if (id === 'personal') throw new Error('个人域不能移除');
  const store = readStore();
  const before = store.items.length;
  store.items = store.items.filter((item) => item.id !== id);
  if (store.items.length === before) throw new Error('域不存在');
  if (store.activeId === id) store.activeId = 'personal';
  writeStore(store);
  return true;
}

function safeFileName(value, fallback) {
  const name = path.basename(String(value || '')).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return name || fallback;
}

function resourceFile(domainId, resource) {
  const dir = path.join(app.getPath('userData'), 'domain-resources', safeFileName(domainId, 'domain'));
  let name = '';
  try { name = decodeURIComponent(new URL(resource.url).pathname.split('/').pop() || ''); } catch {}
  return path.join(dir, safeFileName(name, `${safeFileName(resource.name, 'resource')}.bin`));
}

async function downloadResource(domainId, resourceId, onProgress) {
  const domain = find(domainId);
  if (!domain) throw new Error('域不存在');
  const resource = (domain.manifest.resources || []).find((item) => item.id === resourceId);
  if (!resource) throw new Error('资源不存在');
  if (!safe.isHttpUrl(resource.url)) throw new Error('资源地址不安全');
  const dest = resourceFile(domainId, resource);
  const result = await net.downloadLarge(resource.url, dest, {
    expectedSize: resource.size || 0,
    expectedSha256: resource.sha256 || '',
    retries: 2,
    onBytes: onProgress ? (received) => onProgress(received, resource.size || 0) : null,
  });
  return { path: dest, name: path.basename(dest), type: resource.type, size: result.size || resource.size || 0 };
}

async function installResource(domainId, resourceId, instanceDir, onProgress) {
  const resource = (find(domainId)?.manifest.resources || []).find((item) => item.id === resourceId);
  if (!resource) throw new Error('资源不存在');
  const dir = path.resolve(String(instanceDir || ''));
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('实例目录不存在');
  const file = await downloadResource(domainId, resourceId, onProgress);
  if (resource.type === 'modpack') return file;
  if (resource.type !== 'resourcepack' && resource.type !== 'shaderpack') {
    throw new Error('该资源不支持自动安装，请使用下载');
  }
  const sub = resource.type === 'shaderpack' ? 'shaderpacks' : 'resourcepacks';
  const targetDir = path.join(dir, sub);
  fs.mkdirSync(targetDir, { recursive: true });
  const target = path.join(targetDir, path.basename(file.path));
  fs.copyFileSync(file.path, target);
  return { ...file, path: target, installed: true };
}

module.exports = { list, state, active, find, add, refresh, remove, setActive, downloadResource, installResource, normalizeBase, inviteFromArgs, manifestUrl, normalizeHomeLayout };
