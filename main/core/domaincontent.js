'use strict';
/**
 * 域内容：站点活动、个人信息绑定状态、玩家衣柜。
 *
 * 设计约束：
 *   - 只读当前站点型域；个人域不提供域内容。
 *   - 个人信息仅根据站点活动接口计算「已绑定 / 未绑定 / 非本校/已毕业」状态，
 *     绝不把真名、学号、班级等字段返回给渲染层。
 *   - 站点活动/衣柜接口优先使用当前域账号的 Yggdrasil accessToken；
 *     若皮肤站尚未开放启动器侧权限，向上返回明确错误由页面降级提示。
 */
const domains = require('./domains');
const settingsLib = require('./settings');
const account = require('./account');
const accountstore = require('./accountstore');

function normalizeRoot(value) {
  return String(value || '').replace(/\/+$/, '');
}

function resolveUrl(value, base) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw, String(base || '').endsWith('/') ? base : `${base}/`).toString();
  } catch {
    return '';
  }
}

function trimBase(value) {
  return String(value || '').replace(/\/+$/, '');
}

function resolveDomain(domainId) {
  const id = String(domainId || '').trim();
  const domain = id ? domains.find(id) : domains.active();
  if (!domain) throw new Error('域不存在');
  if (domain.personal || !domain.url) throw new Error('请先切换到站点型域');
  return domain;
}

function contentConfig(domain) {
  const manifest = domain.manifest || {};
  const raw = manifest.launcherContent || manifest.domainContent || manifest.content || {};
  const manifestBase = trimBase(domain.url);
  const site = trimBase(manifest.siteUrl || manifestBase);
  const origin = (() => {
    try { return new URL(site).origin; } catch { return site; }
  })();
  const apiRoot = `${origin}/api`;
  return {
    site,
    apiRoot,
    homeUrl: resolveUrl(raw.homeUrl, site + '/') || `${site}/`,
    // 皮肤站 /profile?welcome=1 会自动打开「编辑资料」弹窗
    bindUrl: resolveUrl(raw.bindUrl || raw.profileUrl, site + '/') || `${site}/#/profile?welcome=1`,
    wardrobeUrl: resolveUrl(raw.wardrobeUrl, site + '/') || `${site}/#/closet`,
    libraryUrl: resolveUrl(raw.libraryUrl, site + '/') || `${site}/#/library`,
    uploadUrl: resolveUrl(raw.uploadUrl, site + '/') || `${site}/#/upload`,
    activityUrl: resolveUrl(raw.activityUrl, site + '/') || `${site}/#/plugin/activity`,
    activityBase: trimBase(resolveUrl(raw.activityBase || raw.activityApi || '/api/plugins/activity', origin)),
    closetUrl: resolveUrl(raw.closetUrl || raw.wardrobeListUrl || '', origin) || `${apiRoot}/closet`,
    playersUrl: resolveUrl(raw.playersUrl || '', origin) || `${apiRoot}/players`,
    equipUrl: resolveUrl(raw.equipUrl || '', origin),
    texturesUrl: resolveUrl(raw.texturesUrl || '', origin) || `${apiRoot}/textures`,
  };
}

function authFor(domain) {
  const authlib = settingsLib.getSecret('authlib');
  if (!authlib || !authlib.accessToken) return { loggedIn: false, token: '', playerName: '', playerUuid: '' };
  const manifest = domain.manifest || {};
  const expected = normalizeRoot((manifest.auth && manifest.auth.yggdrasilUrl) || manifest.yggdrasilUrl || '');
  const actual = normalizeRoot(authlib.root);
  if (expected && actual !== expected) return { loggedIn: false, token: '', playerName: '', playerUuid: '' };
  const selected = authlib.selected || {};
  return {
    loggedIn: true,
    token: String(authlib.accessToken || ''),
    playerName: String(selected.name || ''),
    playerUuid: String(selected.id || ''),
  };
}

async function requestJson(url, { method = 'GET', token = '', body, timeout = 8000 } = {}) {
  if (!url) throw new Error('皮肤站接口地址未配置');
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const err = new Error(/timeout|aborted/i.test(String(e && e.message)) ? '请求超时，请检查网络' : '无法连接皮肤站，请检查网络');
    err.status = 0;
    err.network = true;
    throw err;
  }
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  if (!response.ok) {
    const message = (json && json.error && json.error.message)
      || (json && json.message)
      || `皮肤站返回 HTTP ${response.status}`;
    const err = new Error(message);
    err.status = response.status;
    err.code = (json && json.error && json.error.code) || '';
    throw err;
  }
  let data = json;
  if (json && typeof json === 'object') {
    if (json.ok === false) {
      const message = (json.error && json.error.message) || json.message || '请求失败';
      const err = new Error(message);
      err.code = (json.error && json.error.code) || '';
      throw err;
    }
    if (json.ok === true && Object.prototype.hasOwnProperty.call(json, 'data')) data = json.data;
    else if (Object.prototype.hasOwnProperty.call(json, 'data') && json.ok === true) data = json.data;
  }
  return data;
}

function listFrom(data, ...keys) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const key of keys) {
    if (Array.isArray(data[key])) return data[key];
  }
  for (const key of ['items', 'activities']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

function parseTime(value) {
  if (!value) return 0;
  const time = Date.parse(String(value));
  return Number.isFinite(time) ? time : 0;
}

function sanitizeText(value, max = 200) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function activityEnded(raw, now = Date.now()) {
  const end = parseTime(raw && raw.endTime);
  if (end && end < now) return true;
  return String((raw && raw.status) || '').toUpperCase() === 'CLOSED';
}

function normalizeActivity(raw, site, extra = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const idValue = raw.id;
  if (idValue === undefined || idValue === null || String(idValue) === '') return null;
  const mineRaw = raw.mine && typeof raw.mine === 'object' ? raw.mine : extra.mine;
  const statsRaw = extra.stats && typeof extra.stats === 'object' ? extra.stats : (raw.stats && typeof raw.stats === 'object' ? raw.stats : null);
  const mine = mineRaw && typeof mineRaw === 'object'
    ? { status: sanitizeText(mineRaw.status, 24), verify: sanitizeText(mineRaw.verify, 24) }
    : null;
  const stats = statsRaw && typeof statsRaw === 'object'
    ? {
        joined: Number(statsRaw.joined) || 0,
        passed: Number(statsRaw.passed) || 0,
      }
    : null;
  const joinedCount = Number(raw.joinedCount ?? (stats && stats.joined)) || 0;
  const passedCount = Number(raw.passedCount ?? (stats && stats.passed)) || 0;
  const capacity = Math.max(0, Number(raw.capacity) || 0);
  const spotsRaw = Number(raw.spotsLeft);
  const spotsLeft = capacity > 0
    ? (raw.spotsLeft !== undefined && raw.spotsLeft !== null && Number.isFinite(spotsRaw)
      ? Math.max(0, spotsRaw)
      : Math.max(0, capacity - joinedCount))
    : null;
  const end = parseTime(raw.endTime);
  const ended = activityEnded(raw, Date.now()) || Boolean(end && end < Date.now());
  const signupEndMs = parseTime(raw.signupEnd);
  const cancelFlags = [raw.cancelOpen, mineRaw && mineRaw.cancelOpen].filter((v) => typeof v === 'boolean');
  const cancelOpen = cancelFlags.length
    ? cancelFlags.every(Boolean)
    : (!ended && !(signupEndMs && Date.now() > signupEndMs));
  const cover = resolveUrl(raw.cover || raw.coverUrl || raw.image || raw.banner || '', site + '/');
  return {
    id: String(idValue),
    status: sanitizeText(raw.status, 24),
    title: sanitizeText(raw.title || '未命名活动', 160),
    summary: sanitizeText(raw.summary || '', 1200),
    description: String(raw.description == null ? '' : raw.description).slice(0, 12000),
    startTime: raw.startTime || null,
    endTime: raw.endTime || null,
    signupEnd: raw.signupEnd || null,
    location: sanitizeText(raw.location || '', 160),
    capacity,
    minPlaytimeMinutes: Number(raw.minPlaytimeMinutes) || 0,
    joinedCount,
    passedCount,
    spotsLeft,
    signupOpen: raw.signupOpen === true && !activityEnded(raw),
    cancelOpen,
    ended,
    cover: cover || '',
    mine,
    joined: Boolean(mine && mine.status === 'JOINED'),
    stats,
  };
}

function context(domainId) {
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  return {
    ok: true,
    domainId: domain.id,
    domainName: domain.name || '',
    siteUrl: cfg.site,
    homeUrl: cfg.homeUrl,
    bindUrl: cfg.bindUrl,
    wardrobeUrl: cfg.wardrobeUrl,
    libraryUrl: cfg.libraryUrl,
    uploadUrl: cfg.uploadUrl,
    activityUrl: cfg.activityUrl,
    loggedIn: auth.loggedIn,
    playerName: auth.playerName,
  };
}

async function activities(domainId) {
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  const data = await requestJson(`${cfg.activityBase}/activities`, {
    token: auth.token,
    timeout: 8000,
  });
  const items = listFrom(data, 'items', 'activities')
    .map((item) => normalizeActivity(item, cfg.site))
    .filter(Boolean);
  return { ok: true, items };
}

async function activity(domainId, activityId) {
  const id = sanitizeText(activityId, 80);
  if (!id) throw new Error('缺少活动编号');
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  const data = await requestJson(`${cfg.activityBase}/activity?id=${encodeURIComponent(id)}`, {
    token: auth.token,
    timeout: 8000,
  });
  const raw = data && data.activity && typeof data.activity === 'object' ? data.activity : data;
  if (!raw || typeof raw !== 'object') throw new Error('活动不存在');
  const normalized = normalizeActivity(raw, cfg.site, {
    mine: data && data.mine,
    stats: data && data.stats,
  });
  if (!normalized) throw new Error('活动不存在');
  return {
    ok: true,
    activity: normalized,
    stats: normalized.stats || { joined: normalized.joinedCount, passed: 0 },
    playtimeServerNames: Array.isArray(data && data.playtimeServerNames)
      ? data.playtimeServerNames
          .filter((name) => typeof name === 'string')
          .map((name) => sanitizeText(name, 60))
          .filter(Boolean)
          .slice(0, 20)
      : [],
  };
}

/**
 * 只返回绑定布尔值；身份字段不离开主进程。
 * 与站点活动插件保持一致：真名 + 51 开头 9 位学号 + 班级齐全视为已绑定；
 * 个人资料选择「非本校学生 / 已毕业学生」时（班级字段标记为「非本校/已毕业」），返回 nonStudent=true。
 */
async function binding(domainId) {
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  if (!auth.loggedIn) return { ok: true, bound: false, loggedIn: false, nonStudent: false };
  const data = await requestJson(`${cfg.activityBase}/me`, {
    token: auth.token,
    timeout: 7000,
  });
  const identity = data && data.identity && typeof data.identity === 'object' ? data.identity : null;
  const className = identity ? String(identity.className || '').trim() : '';
  // 站点资料把班级字段写成固定标记；同时兼容展示文案，避免站点文案微调导致启动器识别失败
  const nonStudent = className === '非本校/已毕业' || className === '非本校学生 / 已毕业学生';
  const bound = Boolean(
    identity
    && !nonStudent
    && String(identity.realName || '').trim()
    && /^51\d{8}$/.test(String(identity.studentNo || '').trim())
    && String(identity.className || '').trim()
  );
  return { ok: true, bound, loggedIn: true, nonStudent };
}

async function activityAction(domainId, activityId, action) {
  const id = sanitizeText(activityId, 80);
  if (!id) throw new Error('缺少活动编号');
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  if (!auth.loggedIn) throw new Error('请先登录当前域账号');
  await requestJson(`${cfg.activityBase}/${action}`, {
    method: 'POST',
    token: auth.token,
    body: { activityId: id },
    timeout: 9000,
  });
  return { ok: true };
}

function signup(domainId, activityId) {
  return activityAction(domainId, activityId, 'signup');
}

function cancel(domainId, activityId) {
  return activityAction(domainId, activityId, 'cancel');
}

function normalizeModel(rawModel, type) {
  if (type === 'cape') return 'classic';
  if (rawModel === 'slim') return 'slim';
  if (rawModel === 'classic') return 'classic';
  return 'auto';
}

function normalizeTexture(raw, site, fallbackType = 'skin') {
  if (!raw || typeof raw !== 'object') return null;
  const idValue = raw.id;
  if (idValue === undefined || idValue === null || String(idValue) === '') return null;
  const type = raw.type === 'cape' ? 'cape' : raw.type === 'skin' ? 'skin' : fallbackType;
  const url = resolveUrl(raw.url || raw.contentUrl || raw.downloadUrl || '', site + '/');
  if (!url) return null;
  const closetName = sanitizeText(raw.closetName || '', 80);
  const rawName = sanitizeText(raw.name || '', 80);
  const isHashName = /^[0-9a-f]{24,}$/i.test(rawName);
  const defaultLabel = `未命名${type === 'cape' ? '披风' : '皮肤'} #${idValue}`;
  const name = closetName || (!rawName || isHashName ? defaultLabel : rawName);
  const uploaderRaw = raw.uploader && typeof raw.uploader === 'object' ? raw.uploader : null;
  const uploader = uploaderRaw ? sanitizeText(uploaderRaw.nickname || uploaderRaw.username || '', 40) : '';
  return {
    id: String(idValue),
    type,
    model: normalizeModel(raw.model, type),
    name,
    url,
    downloads: Number(raw.downloads) || 0,
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    isPublic: raw.isPublic === true,
    isMine: raw.isMine === true,
    inCloset: raw.inCloset === true,
    closetName: closetName || '',
    originalName: rawName,
    uploader,
    createdAt: raw.createdAt || null,
    collectedAt: raw.collectedAt || null,
  };
}

function textureItems(data, site, fallbackType) {
  return listFrom(data, 'items')
    .map((item) => normalizeTexture(item, site, fallbackType))
    .filter(Boolean);
}

const currentProfileCache = new Map();

/** 当前域账号对应的角色 UUID / 显示名（不包含任何真实身份字段）。 */
function currentAccountIdentity(domain) {
  const domainRoot = normalizeRoot(authlibRoot(domain));
  let uuid = '';
  let name = '';
  let skinUrl = '';
  try {
    const state = account.accountState();
    if (state && state.mode === 'authlib' && normalizeRoot(state.root) === domainRoot) {
      uuid = String(state.uuid || '');
      name = String(state.name || '');
      skinUrl = String(state.skinUrl || '');
    }
  } catch {}
  try {
    const active = accountstore.active();
    if (active && active.type === 'authlib') {
      const payload = active.payload || {};
      if (normalizeRoot(payload.root) === domainRoot) {
        const selected = payload.selected || {};
        uuid = String(selected.id || active.uuid || uuid);
        name = String(selected.name || active.name || name);
        skinUrl = String(selected.skinUrl || payload.skinUrl || skinUrl || '');
      }
    }
  } catch {}
  try {
    const secret = settingsLib.getSecret('authlib');
    if (secret && normalizeRoot(secret.root) === domainRoot) {
      const selected = secret.selected || {};
      uuid = String(selected.id || uuid);
      name = String(selected.name || name);
      skinUrl = String(selected.skinUrl || secret.skinUrl || skinUrl || '');
    }
  } catch {}
  return { uuid, name, skinUrl, root: domainRoot };
}

/**
 * 读取当前角色公开资料（sessionserver）：当前皮肤直链、slim/classic 模型、已装备披风。
 * 域账号登录响应里通常没有 skinUrl/model，这里与皮肤站玩家预览保持一致。
 */
async function fetchCurrentProfile(domain, cfg) {
  const identity = currentAccountIdentity(domain);
  let uuid = identity.uuid;
  let name = identity.name;
  let skinUrl = identity.skinUrl;
  let capeUrl = '';
  let model = 'auto';
  const authRoot = trimBase(resolveUrl(authlibRoot(domain), cfg.site + '/'));
  if (uuid && authRoot) {
    const cacheKey = `${authRoot}|${uuid}`;
    const cached = currentProfileCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 15 * 1000) {
      const data = cached.data;
      return {
        name: data.name || name,
        skinUrl: data.skinUrl || (skinUrl ? resolveUrl(skinUrl, cfg.site + '/') || skinUrl : ''),
        capeUrl: data.capeUrl || '',
        model: data.model || 'auto',
      };
    }
    try {
      const response = await fetch(
        `${authRoot}/sessionserver/session/minecraft/profile/${encodeURIComponent(uuid)}`,
        { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) },
      );
      if (response.ok) {
        const json = await response.json();
        const prop = Array.isArray(json.properties)
          ? json.properties.find((item) => item && item.name === 'textures')
          : null;
        let tex = null;
        if (prop && prop.value) {
          try { tex = JSON.parse(Buffer.from(String(prop.value), 'base64').toString('utf8')); } catch {}
        }
        const textures = (tex && tex.textures) || {};
        const skin = textures.SKIN || {};
        const cape = textures.CAPE || {};
        if (skin.url) skinUrl = resolveUrl(skin.url, cfg.site + '/') || skinUrl;
        if (cape.url) capeUrl = resolveUrl(cape.url, cfg.site + '/') || '';
        const metaModel = skin.metadata && skin.metadata.model;
        if (metaModel === 'slim' || metaModel === 'classic') model = metaModel;
        if (json.name) name = String(json.name);
        const data = {
          name: sanitizeText(name, 40),
          skinUrl,
          capeUrl,
          model,
        };
        if (currentProfileCache.size > 30) {
          const firstKey = currentProfileCache.keys().next().value;
          if (firstKey !== undefined) currentProfileCache.delete(firstKey);
        }
        currentProfileCache.set(cacheKey, { at: Date.now(), data });
        return data;
      }
    } catch {
      // 离线时退回本地保存的皮肤直链
    }
  }
  if (!name && !skinUrl) return null;
  if (skinUrl) skinUrl = resolveUrl(skinUrl, cfg.site + '/') || skinUrl;
  return { name: sanitizeText(name, 40), skinUrl, capeUrl, model };
}

function normalizeRole(raw, cfg) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const skinRaw = raw.skin && typeof raw.skin === 'object' ? raw.skin : null;
  const capeRaw = raw.cape && typeof raw.cape === 'object' ? raw.cape : null;
  const playerModel = raw.model === 'slim' ? 'slim' : 'classic';
  const skinModelRaw = skinRaw && skinRaw.model ? skinRaw.model : playerModel;
  const skinModel = skinModelRaw === 'slim' ? 'slim' : 'classic';
  const skinUrl = skinRaw ? resolveUrl(skinRaw.url || '', cfg.site + '/') : '';
  const capeUrl = capeRaw ? resolveUrl(capeRaw.url || '', cfg.site + '/') : '';
  return {
    id,
    name: sanitizeText(raw.name || `角色 #${id}`, 40),
    uuid: sanitizeText(raw.uuid || '', 40),
    model: skinModel,
    playerModel,
    skinUrl: skinUrl || '',
    skinName: skinRaw ? sanitizeText(skinRaw.name || '', 80) : '',
    skinModel,
    capeUrl: capeUrl || '',
    capeName: capeRaw ? sanitizeText(capeRaw.name || '', 80) : '',
  };
}

async function fetchRoles(cfg, auth) {
  if (!auth.loggedIn) return { items: [], error: '' };
  try {
    const data = await requestJson(cfg.playersUrl, { token: auth.token, timeout: 8000 });
    const items = listFrom(data, 'items')
      .map((raw) => normalizeRole(raw, cfg))
      .filter(Boolean);
    return { items, error: '' };
  } catch (e) {
    return {
      items: [],
      error: e && e.status === 401
        ? '皮肤站暂未开放启动器读取角色列表'
        : (e && e.message) || '读取角色列表失败',
    };
  }
}

function chooseRole(roles, playerId, auth, activeProfile) {
  if (!Array.isArray(roles) || !roles.length) return null;
  const wantedId = Number(playerId) || 0;
  if (wantedId) {
    const byId = roles.find((role) => role.id === wantedId);
    if (byId) return byId;
  }
  const wantedUuid = String(auth.playerUuid || '').replace(/-/g, '').toLowerCase();
  if (wantedUuid) {
    const byUuid = roles.find((role) => String(role.uuid || '').replace(/-/g, '').toLowerCase() === wantedUuid);
    if (byUuid) return byUuid;
  }
  const wantedName = String(auth.playerName || (activeProfile && activeProfile.name) || '').toLowerCase();
  if (wantedName) {
    const byName = roles.find((role) => String(role.name || '').toLowerCase() === wantedName);
    if (byName) return byName;
  }
  return roles[0];
}

function roleCurrent(role) {
  if (!role) return null;
  return {
    id: role.id,
    name: role.name,
    uuid: role.uuid,
    skinUrl: role.skinUrl,
    capeUrl: role.capeUrl,
    model: role.skinModel || role.model || 'classic',
  };
}

async function wardrobe(domainId, kind, playerId) {
  const type = kind === 'cape' ? 'cape' : kind === 'skin' ? 'skin' : 'all';
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);

  const currentPromise = auth.loggedIn
    ? fetchCurrentProfile(domain, cfg).catch(() => null)
    : Promise.resolve(null);
  const rolesPromise = fetchRoles(cfg, auth);

  const personalPromise = (async () => {
    if (!auth.loggedIn) {
      return { items: [], error: '登录当前域账号后可读取个人衣柜' };
    }
    const query = new URLSearchParams();
    query.set('perPage', '60');
    query.set('page', '1');
    if (type !== 'all') query.set('type', type);
    const url = `${cfg.closetUrl}${cfg.closetUrl.includes('?') ? '&' : '?'}${query.toString()}`;
    try {
      const data = await requestJson(url, { token: auth.token, timeout: 8000 });
      return { items: textureItems(data, cfg.site, type === 'cape' ? 'cape' : 'skin'), error: '' };
    } catch (e) {
      return {
        items: [],
        error: e && e.status === 401
          ? '皮肤站暂未开放启动器读取个人衣柜，已展示当前角色外观；完整衣柜请前往皮肤站查看'
          : (e && e.message) || '读取个人衣柜失败',
      };
    }
  })();

  const libraryPromise = (async () => {
    try {
      const libTypes = type === 'all' ? ['skin', 'cape'] : [type];
      const settled = await Promise.all(libTypes.map(async (libType) => {
        try {
          const libQuery = new URLSearchParams();
          libQuery.set('scope', 'library');
          libQuery.set('type', libType);
          libQuery.set('perPage', '60');
          libQuery.set('page', '1');
          libQuery.set('sort', 'popular');
          const data = await requestJson(`${cfg.texturesUrl}?${libQuery.toString()}`, { timeout: 8000 });
          return { items: textureItems(data, cfg.site, libType) };
        } catch (e) {
          return { items: [], error: e };
        }
      }));
      const items = settled.flatMap((entry) => entry.items || []);
      const failed = settled.find((entry) => entry.error);
      const error = failed && !items.length ? ((failed.error && failed.error.message) || '读取皮肤库失败') : '';
      return { items, error };
    } catch (e) {
      return { items: [], error: (e && e.message) || '读取皮肤库失败' };
    }
  })();

  const [personal, library, activeProfile, roles] = await Promise.all([
    personalPromise,
    libraryPromise,
    currentPromise,
    rolesPromise,
  ]);
  const selectedRole = chooseRole(roles.items, playerId, auth, activeProfile);
  const current = roleCurrent(selectedRole) || activeProfile;

  return {
    ok: true,
    type,
    loggedIn: auth.loggedIn,
    personal,
    library,
    players: roles,
    current,
    selectedPlayerId: selectedRole ? selectedRole.id : 0,
    wardrobeUrl: cfg.wardrobeUrl,
    uploadUrl: cfg.uploadUrl,
  };
}

function authlibRoot(domain) {
  const manifest = domain.manifest || {};
  return (manifest.auth && manifest.auth.yggdrasilUrl) || manifest.yggdrasilUrl || '';
}

async function equip(domainId, payload) {
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const auth = authFor(domain);
  if (!auth.loggedIn) throw new Error('请先登录当前域账号');
  const textureId = Number(payload && payload.textureId);
  if (!Number.isFinite(textureId) || textureId <= 0) throw new Error('缺少材质编号');
  const type = payload && payload.type === 'cape' ? 'cape' : 'skin';

  const requestedPlayerId = Number(payload && payload.playerId) || 0;
  if (cfg.equipUrl) {
    const body = requestedPlayerId ? { textureId, type, playerId: requestedPlayerId } : { textureId, type };
    await requestJson(cfg.equipUrl, {
      method: 'POST',
      token: auth.token,
      body,
      timeout: 9000,
    });
    currentProfileCache.clear();
    return { ok: true };
  }

  // 站点原生接口：先取当前账号角色，再更新该角色的皮肤/披风材质。
  const playersData = await requestJson(cfg.playersUrl, { token: auth.token, timeout: 8000 });
  const players = listFrom(playersData, 'items');
  let playerId = requestedPlayerId;
  if (playerId && !players.some((item) => item && Number(item.id) === playerId)) {
    throw new Error('选择的角色不存在或不属于当前账号');
  }
  if (!playerId) {
    const wanted = String(auth.playerName || '').toLowerCase();
    const matched = players.find((item) => item && String(item.name || '').toLowerCase() === wanted) || players[0];
    playerId = matched ? Number(matched.id) || 0 : 0;
  }
  if (!playerId) throw new Error('站点账号下还没有游戏角色，请先前往皮肤站创建角色');
  const body = type === 'cape' ? { capeTextureId: textureId } : { skinTextureId: textureId };
  await requestJson(`${cfg.playersUrl.replace(/\/+$/, '')}/${playerId}/textures`, {
    method: 'PUT',
    token: auth.token,
    body,
    timeout: 9000,
  });
  currentProfileCache.clear();
  return { ok: true };
}

const assetCache = new Map(); // url -> { dataUrl, at }

async function asset(domainId, rawUrl) {
  const domain = resolveDomain(domainId);
  const cfg = contentConfig(domain);
  const url = String(rawUrl || '').trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('材质地址无效'); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('材质地址无效');
  const allowed = new Set();
  try { allowed.add(new URL(cfg.site).origin); } catch {}
  const authRoot = authlibRoot(domain);
  if (authRoot) {
    try { allowed.add(new URL(authRoot).origin); } catch {}
  }
  if (allowed.size && !allowed.has(parsed.origin)) throw new Error('材质地址不属于当前皮肤站');
  const cacheKey = parsed.toString();
  const hit = assetCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return { ok: true, dataUrl: hit.dataUrl };
  let response;
  try {
    response = await fetch(cacheKey, { signal: AbortSignal.timeout(9000) });
  } catch {
    throw new Error('材质图片加载超时');
  }
  if (!response.ok) throw new Error(`材质图片加载失败（HTTP ${response.status}）`);
  const contentType = String(response.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) throw new Error('材质返回内容不是图片');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 5 * 1024 * 1024) throw new Error('材质图片过大');
  const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`;
  if (assetCache.size > 180) {
    const first = assetCache.keys().next().value;
    if (first !== undefined) assetCache.delete(first);
  }
  assetCache.set(cacheKey, { dataUrl, at: Date.now() });
  return { ok: true, dataUrl };
}

module.exports = {
  context,
  activities,
  activity,
  binding,
  signup,
  cancel,
  wardrobe,
  equip,
  asset,
  // 导出以便单元测试
  _internal: { contentConfig, normalizeActivity, activityEnded, normalizeTexture, normalizeRole, chooseRole, assetCache },
};
