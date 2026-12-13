'use strict';
/**
 * 多账户存储层。
 * 结构（safeStorage 加密）：settings.getSecret('accounts') = { list: [entry], activeId }
 * entry = { uid, type: 'offline'|'msa'|'authlib', name, uuid, payload }
 *   - msa.payload：{ accessToken, refreshToken, expiresAt, skins, xuid, clientId, mode }
 *   - authlib.payload：{ root, accessToken, clientToken, profiles, selected }
 * 兼容：切换账户时把对应 payload 写回旧的 'msa' / 'authlib' secret（启动流程无感知）。
 */
const settingsLib = require('./settings');

function normalizeRoot(value) {
  return String(value || '').replace(/\/+$/, '');
}

/** 同一皮肤站 + 同一角色只保留一条账户记录。 */
function identityKey(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.type === 'authlib') {
    const payload = entry.payload || {};
    const root = normalizeRoot(payload.root);
    const uuid = String(entry.uuid || (payload.selected && payload.selected.id) || '').toLowerCase();
    if (root && uuid) return 'authlib|' + root + '|' + uuid;
  } else if (entry.type === 'msa') {
    const uuid = String(entry.uuid || '').toLowerCase();
    if (uuid) return 'msa|' + uuid;
  } else if (entry.type === 'offline') {
    const name = String(entry.name || '').toLowerCase();
    if (name) return 'offline|' + name;
  }
  return '';
}

function dedupe(store) {
  const out = [];
  const byKey = new Map();
  const remap = new Map();
  let changed = false;
  for (const entry of store.list || []) {
    if (!entry || typeof entry !== 'object') continue;
    const key = identityKey(entry);
    if (!key) {
      out.push(entry);
      continue;
    }
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, entry);
      out.push(entry);
      continue;
    }
    changed = true;
    // 保留先出现的 uid；把后出现记录的名称/令牌/角色资料合并进去。
    existing.name = entry.name || existing.name;
    existing.uuid = entry.uuid || existing.uuid;
    existing.payload = { ...(existing.payload || {}), ...(entry.payload || {}) };
    if (entry.uid) remap.set(entry.uid, existing.uid);
  }
  let activeId = store.activeId || '';
  if (activeId && remap.has(activeId)) activeId = remap.get(activeId);
  return { ...store, list: out, activeId, changed };
}

function read() {
  const j = settingsLib.getSecret('accounts');
  if (!j || !Array.isArray(j.list)) return { list: [], activeId: '' };
  const normalized = dedupe(j);
  const changed = normalized.changed;
  delete normalized.changed;
  if (changed) write(normalized);
  return normalized;
}

function write(store) {
  settingsLib.setSecret('accounts', store);
}

function list() {
  return read().list;
}

function activeId() {
  return read().activeId;
}

function active() {
  const s = read();
  return s.list.find((a) => a.uid === s.activeId) || null;
}

function upsert(entry) {
  const s = read();
  const proposedUid = entry.uid || (entry.type + '-' + (entry.uuid || entry.name) + '-' + Date.now());
  const key = identityKey(entry);
  const existing = s.list.findIndex((a) => a.uid === proposedUid
    || (key && identityKey(a) === key));
  if (existing >= 0) {
    const uid = s.list[existing].uid;
    s.list[existing] = { ...s.list[existing], ...entry, uid };
    write(s);
    return uid;
  }
  s.list.push({ ...entry, uid: proposedUid });
  write(s);
  return proposedUid;
}

function remove(uid) {
  const s = read();
  s.list = s.list.filter((a) => a.uid !== uid);
  if (s.activeId === uid) s.activeId = s.list.length ? s.list[0].uid : '';
  write(s);
  return s.activeId || null;
}

function setActive(uid) {
  const s = read();
  if (!uid) {
    s.activeId = '';
    write(s);
    return null;
  }
  if (!s.list.some((a) => a.uid === uid)) return null;
  // 已是当前账户时不再重写整个加密账户库（setSecret 内部也会跳过未变化的值）。
  if (s.activeId !== uid) {
    s.activeId = uid;
    write(s);
  }
  const a = s.list.find((x) => x.uid === uid);
  // 兼容旧启动链路：把激活账户写回对应类型的 secret
  if (a.type === 'msa') settingsLib.setSecret('msa', a.payload);
  if (a.type === 'authlib') settingsLib.setSecret('authlib', a.payload);
  return a;
}

module.exports = { read, list, activeId, active, upsert, remove, setActive };
