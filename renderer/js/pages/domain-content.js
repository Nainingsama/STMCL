'use strict';
/**
 * 域内容：站点活动列表 / 详情 / 报名，以及玩家衣柜（3D 预览）。
 * 个人信息仅显示「已绑定 / 未绑定 / 非本校/已毕业」，不展示真名、学号等隐私字段。
 */
(function () {
  const domH = window.Dom.h;
  // 兼容 h(spec, child...) 写法：第二参数为普通对象时视为属性，其余视为子节点。
  function h(spec, props, ...children) {
    if (props === null || props === undefined) return domH(spec, null, ...children);
    const isProps = typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props);
    if (isProps) return domH(spec, props, ...children);
    return domH(spec, null, props, ...children);
  }
  const errText = (e) => String((e && e.message) || e)
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '');

  const STORAGE_VIEW_KEY = 'swustmcl.domainContent.activityView';
  const STORAGE_TAB_KEY = 'swustmcl.domainContent.tab';
  const COVER_THEMES = 5;

  let rootEl = null;
  let state = freshState();
  let viewer = null;
  let viewerSeq = 0;
  let stageMounting = false;
  const assetCache = new Map();
  const slimDetectCache = new Map();
  const assetQueue = [];
  let assetRunning = 0;
  const ASSET_CONCURRENCY = 8;
  let cardObserver = null;
  const previewItemMap = new WeakMap();
  let thumbShared = null;
  let thumbQueue = Promise.resolve();

  function normalizeTab(tab) {
    return tab === 'wardrobe' || tab === 'servers' ? tab : 'activities';
  }

  function freshState(tab) {
    let savedTab = tab || '';
    if (!savedTab) {
      try { savedTab = localStorage.getItem(STORAGE_TAB_KEY) || 'activities'; } catch { savedTab = 'activities'; }
    }
    let savedView = 'grid';
    try {
      savedView = localStorage.getItem(STORAGE_VIEW_KEY) === 'list' ? 'list' : 'grid';
    } catch {}
    return {
      domainId: '',
      tab: normalizeTab(savedTab),
      filter: 'all',
      query: '',
      activityView: savedView,
      context: null,
      binding: { loaded: false, bound: false, loggedIn: false, nonStudent: false, error: '' },
      activityItems: [],
      activityLoaded: false,
      activityLoading: false,
      activityError: '',
      busyActivity: '',
      wardrobeLoaded: false,
      wardrobeLoading: false,
      wardrobeRaw: null,
      wardrobeError: '',
      wardrobeTab: 'skin',
      libraryType: 'all',
      selectedKey: '',
      selectedRoleId: 0,
      backEquipment: 'cape',
      busyEquip: '',
      fallbackSkinDataUrl: '',
      accountName: '',
    };
  }

  // ------------------------------------------------------------ 图标
  const ICON_PATHS = {
    home: '<path d="M3.2 9.4L10 3.8l6.8 5.6V16a.8.8 0 01-.8.8H4a.8.8 0 01-.8-.34z"/>',
    shirt: '<path d="M7 3.5l-3.4 2 1.8 3 1.8-1v8h5.6v-8l1.8 1 1.8-3-3.4-2a2.6 2.6 0 01-6 0z"/>',
    user: '<circle cx="10" cy="6.8" r="3.1"/><path d="M3.8 16.6c.9-3.2 3.4-4.8 6.2-4.8s5.3 1.6 6.2 4.8"/>',
    calendar: '<rect x="3.2" y="4.6" width="13.6" height="12" rx="1.6"/><path d="M3.2 8.2h13.6M6.6 3.2v2.6M13.4 3.2v2.6"/>',
    server: '<rect x="3" y="4" width="14" height="5" rx="1.4"/><rect x="3" y="11" width="14" height="5" rx="1.4"/><path d="M6 6.5h.1M6 13.5h.1"/>',
    pin: '<path d="M10 17s5-4.3 5-8.2a5 5 0 10-10 0C5 12.7 10 17 10 17z"/><circle cx="10" cy="8.7" r="1.7"/>',
    users: '<circle cx="7.6" cy="7.4" r="2.4"/><path d="M3.3 16c.5-2.7 2.2-4 4.3-4s3.8 1.3 4.3 4"/><path d="M12.6 5.4a2.2 2.2 0 010 4.3M13.4 12.4c1.8.3 3.1 1.4 3.6 3.6"/>',
    grid: '<rect x="3" y="3" width="5.6" height="5.6" rx="1"/><rect x="11.4" y="3" width="5.6" height="5.6" rx="1"/><rect x="3" y="11.4" width="5.6" height="5.6" rx="1"/><rect x="11.4" y="11.4" width="5.6" height="5.6" rx="1"/>',
    list: '<path d="M4 5.2h12M4 10h12M4 14.8h12"/>',
    search: '<circle cx="9" cy="9" r="4.8"/><path d="M12.8 12.8L16.4 16.4"/>',
    refresh: '<path d="M15.8 8.2A5.8 5.8 0 1 0 16 12.2"/><path d="M15.8 3.6v4.6h-4.6"/>',
    upload: '<path d="M10 13.2V4.5m0 0L6.6 7.9M10 4.5l3.4 3.4M4 15.6h12"/>',
    spool: '<path d="M5 6.8h10v6.4H5z"/><path d="M7 4.4h6v2.4H7zM7 13.2h6v2.4H7z"/>',
    info: '<circle cx="10" cy="10" r="6.6"/><path d="M10 9v4.2M10 6.4h.01"/>',
    close: '<path d="M5 4l10 10M15 4L5 14"/>',
    external: '<path d="M11.5 4.2h4.3v4.3M15.8 4.2L9.2 10.8M8.2 5.2H4.8a.8.8 0 00-.8.8v9.2a.8.8 0 00.8.8h9.2a.8.8 0 00.8-.8v-3.4"/>',
  };

  function icon(name, size = 16) {
    const el = h('span.dc-ico', { style: { width: size + 'px', height: size + 'px' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size
      + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + (ICON_PATHS[name] || '') + '</svg>';
    return el;
  }

  // ------------------------------------------------------------ 基础工具
  function currentDomain() {
    const item = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    return item && !item.personal ? item : null;
  }

  function activeDomainId() {
    const item = currentDomain();
    return item ? item.id : '';
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function parseDate(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function fmtDateTime(value, fallback = '待定') {
    const d = parseDate(value);
    if (!d) return fallback;
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function fmtRange(start, end) {
    const a = parseDate(start);
    const b = parseDate(end);
    if (!a && !b) return '时间待定';
    if (a && b) {
      if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()) {
        return `${fmtDateTime(a)} – ${pad2(b.getHours())}:${pad2(b.getMinutes())}`;
      }
      return `${fmtDateTime(a)} – ${fmtDateTime(b)}`;
    }
    return a ? `${fmtDateTime(a)} 开始` : `截止 ${fmtDateTime(b)}`;
  }

  function keyOf(item) {
    if (!item) return '';
    return `${item.type || 'skin'}:${item.id}`;
  }

  function urlKey(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';
    try {
      const base = (state.context && state.context.siteUrl) || window.location.href;
      return new URL(raw, base).toString();
    } catch {
      return raw;
    }
  }

  function maskError(msg) {
    return String(msg || '请求失败')
      .replace(/^Error invoking remote method '[^']+':\s*/, '')
      .replace(/^Error:\s*/, '');
  }

  function coverTheme(item) {
    const text = String(item.id || '') + String(item.title || '');
    let sum = 0;
    for (let i = 0; i < text.length; i += 1) sum = (sum + text.charCodeAt(i) * (i + 3)) % 997;
    return sum % COVER_THEMES;
  }

  // ------------------------------------------------------------ 活动数据
  function normalizeActivity(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const idValue = raw.id;
    if (idValue === undefined || idValue === null || String(idValue) === '') return null;
    const mineRaw = raw.mine && typeof raw.mine === 'object' ? raw.mine : null;
    const mine = mineRaw ? {
      status: String(mineRaw.status || ''),
      verify: String(mineRaw.verify || ''),
    } : null;
    const now = Date.now();
    const endMs = parseDate(raw.endTime) ? parseDate(raw.endTime).getTime() : 0;
    const status = String(raw.status || '');
    const ended = raw.ended === true || status === 'CLOSED' || Boolean(endMs && endMs < now);
    const capacity = Math.max(0, Number(raw.capacity) || 0);
    const joinedCount = Number(raw.joinedCount ?? (raw.stats && raw.stats.joined)) || 0;
    const passedCount = Number(raw.passedCount ?? (raw.stats && raw.stats.passed)) || 0;
    const spotsLeft = capacity > 0
      ? (raw.spotsLeft !== undefined && raw.spotsLeft !== null && Number.isFinite(Number(raw.spotsLeft))
        ? Math.max(0, Number(raw.spotsLeft))
        : Math.max(0, capacity - joinedCount))
      : null;
    const signupEndMs = parseDate(raw.signupEnd) ? parseDate(raw.signupEnd).getTime() : 0;
    const cancelFlags = [raw.cancelOpen, mineRaw && mineRaw.cancelOpen].filter((v) => typeof v === 'boolean');
    const cancelOpen = cancelFlags.length
      ? cancelFlags.every(Boolean)
      : (!ended && !(signupEndMs && now > signupEndMs));
    const started = Boolean(parseDate(raw.startTime) && parseDate(raw.startTime).getTime() <= now);
    return {
      id: String(idValue),
      status,
      title: String(raw.title || '未命名活动').slice(0, 200),
      summary: String(raw.summary || ''),
      description: String(raw.description || ''),
      startTime: raw.startTime || null,
      endTime: raw.endTime || null,
      signupEnd: raw.signupEnd || null,
      location: String(raw.location || ''),
      capacity,
      joinedCount,
      passedCount,
      spotsLeft,
      minPlaytimeMinutes: Number(raw.minPlaytimeMinutes) || 0,
      signupOpen: raw.signupOpen === true && !ended,
      cancelOpen,
      ended,
      started,
      cover: String(raw.cover || ''),
      mine,
      joined: Boolean(mine && mine.status === 'JOINED'),
      stats: raw.stats && typeof raw.stats === 'object'
        ? { joined: Number(raw.stats.joined) || 0, passed: Number(raw.stats.passed) || 0 }
        : null,
    };
  }

  function statusBadgeInfo(a) {
    if (a.ended) return { text: '已结束', cls: 'ended' };
    if (a.status === 'OPEN') return a.signupOpen
      ? { text: '开放报名', cls: 'open' }
      : { text: '报名已截止', cls: 'muted' };
    if (a.status === 'DRAFT') return { text: '草稿', cls: 'muted' };
    return { text: '报名未开放', cls: 'muted' };
  }

  function verifyLabel(value) {
    return { PENDING: '待核验', PASSED: '已通过', REJECTED: '未通过' }[String(value || '').toUpperCase()] || '';
  }

  function signupStateText(a) {
    if (a.joined) {
      const verify = verifyLabel(a.mine && a.mine.verify);
      return verify ? `已报名 · ${verify}` : '已报名';
    }
    if (a.ended) return '活动已结束';
    if (a.signupOpen) {
      if (a.spotsLeft !== null && a.spotsLeft <= 0) return '名额已满';
      return '现在可以报名';
    }
    if (a.signupEnd) return `报名截止：${fmtDateTime(a.signupEnd)}`;
    return '报名暂未开放';
  }

  async function loadActivities(force = false) {
    const domain = currentDomain();
    if (!domain) return;
    if (state.activityLoading) return;
    if (state.activityLoaded && !force) return;
    const seq = ++loadActivitiesSeq;
    const domainId = domain.id;
    state.activityLoading = true;
    try {
      const [ctxRes, bindRes, actsRes] = await Promise.all([
        window.smcl.domainContentContext(domainId).catch((e) => ({ ok: false, error: errText(e) })),
        window.smcl.domainContentBinding(domainId).catch((e) => ({ ok: false, bound: false, error: errText(e) })),
        window.smcl.domainContentActivities(domainId).catch((e) => ({ ok: false, items: [], error: errText(e) })),
      ]);
      if (seq !== loadActivitiesSeq || currentDomain()?.id !== domainId) return;
      if (ctxRes && ctxRes.ok) {
        state.context = ctxRes;
        state.accountName = ctxRes.playerName || '';
      } else if (!state.context) {
        state.context = fallbackContext(domain);
      }
      applyBindingResult(bindRes);
      if (actsRes && actsRes.ok && Array.isArray(actsRes.items)) {
        state.activityItems = actsRes.items.map(normalizeActivity).filter(Boolean);
        state.activityLoaded = true;
        state.activityError = '';
      } else {
        state.activityItems = [];
        state.activityLoaded = true;
        state.activityError = maskError((actsRes && actsRes.error) || '活动接口暂不可用');
      }
    } catch (e) {
      if (seq !== loadActivitiesSeq || currentDomain()?.id !== domainId) return;
      state.activityItems = [];
      state.activityLoaded = true;
      state.activityError = maskError(e);
    } finally {
      if (seq === loadActivitiesSeq) {
        state.activityLoading = false;
        if (rootEl && rootEl.isConnected) paint();
      }
    }
  }

  let loadActivitiesSeq = 0;
  let loadWardrobeSeq = 0;

  let bindingLoading = false;
  let bindingSeq = 0;

  function applyBindingResult(bindRes) {
    if (bindRes && bindRes.ok) {
      state.binding = {
        loaded: true,
        bound: Boolean(bindRes.bound),
        nonStudent: Boolean(bindRes.nonStudent),
        loggedIn: bindRes.loggedIn !== false,
        error: '',
      };
    } else {
      state.binding = {
        loaded: true,
        bound: false,
        nonStudent: false,
        loggedIn: Boolean(state.context && state.context.loggedIn),
        error: maskError(bindRes && bindRes.error),
      };
    }
  }

  /** 独立读取个人信息绑定状态：服务器 / 衣柜标签页首次进入也要加载，不再等活动页请求顺带刷新。 */
  async function loadBindingInfo(force = false) {
    const domain = currentDomain();
    if (!domain) return;
    if (bindingLoading) return;
    if (state.binding.loaded && !force) return;
    const seq = ++bindingSeq;
    const domainId = domain.id;
    bindingLoading = true;
    try {
      const bindRes = await window.smcl.domainContentBinding(domainId)
        .catch((e) => ({ ok: false, bound: false, error: errText(e) }));
      if (seq !== bindingSeq || currentDomain()?.id !== domainId) return;
      applyBindingResult(bindRes);
      syncHeroBinding();
    } finally {
      if (seq === bindingSeq) bindingLoading = false;
    }
  }

  function syncHeroBinding() {
    if (!rootEl) return;
    const bindingKnown = Boolean(state.binding && state.binding.loaded);
    const bound = Boolean(state.binding && state.binding.bound);
    const nonStudent = Boolean(state.binding && state.binding.nonStudent);
    const pill = rootEl.querySelector('.dc-bind-pill');
    if (pill) {
      pill.classList.toggle('bound', bound);
      pill.classList.toggle('external', nonStudent);
      pill.title = nonStudent
        ? '非本校学生 / 已毕业学生'
        : bound ? '个人信息已绑定' : bindingKnown ? '个人信息未绑定' : '正在检查个人信息…';
      const val = pill.querySelector('.dc-bind-value');
      if (val) val.textContent = nonStudent ? '非本校/已毕业' : bound ? '已绑定' : bindingKnown ? '未绑定' : '检查中…';
      pill.dataset.bindingState = bindingKnown ? (nonStudent ? 'non-student' : bound ? 'bound' : 'unbound') : 'unknown';
    }
    const action = rootEl.querySelector('.dc-bind-action');
    if (action) action.style.display = bindingKnown && !bound && !nonStudent ? '' : 'none';
  }

  function fallbackContext(domain) {
    const manifest = (domain && domain.manifest) || {};
    const site = String(manifest.siteUrl || (domain && domain.url) || '').replace(/\/+$/, '');
    return {
      ok: true,
      domainId: domain ? domain.id : '',
      domainName: (domain && domain.name) || '',
      siteUrl: site,
      homeUrl: site ? `${site}/` : '',
      bindUrl: site ? `${site}/#/profile?welcome=1` : '',
      wardrobeUrl: site ? `${site}/#/closet` : '',
      libraryUrl: site ? `${site}/#/library` : '',
      uploadUrl: site ? `${site}/#/upload` : '',
      activityUrl: site ? `${site}/#/plugin/activity` : '',
      loggedIn: false,
      playerName: '',
    };
  }

  // ------------------------------------------------------------ 面板绘制
  function paint(options) {
    if (rootEl) disposeViewer();
    if (cardObserver) {
      try { cardObserver.disconnect(); } catch {}
      cardObserver = null;
    }
    const domain = currentDomain();
    if (!rootEl) return;
    const resetScroll = Boolean(options && options.resetScroll);
    const prevMain = rootEl.querySelector('.dc-main');
    const prevMainScroll = prevMain ? prevMain.scrollTop : 0;
    const pageMain = document.getElementById('main');
    const prevPageScroll = pageMain ? pageMain.scrollTop : 0;
    const prevGrid = rootEl.querySelector('.dc-tex-grid');
    const prevScroll = prevGrid ? prevGrid.scrollTop : 0;
    const prevKey = `${state.wardrobeTab}:${state.libraryType}:${state.selectedKey}`;
    window.Dom.clear(rootEl);
    if (!domain) {
      rootEl.append(h('div.empty',
        h('div.empty-icon', null, '✦'),
        h('div', null, '域内容仅在站点型域可用'),
        h('div.faint.mt-8', null, '请在左下角切换到一个站点型域后再打开。'),
      ));
      return;
    }
    const domainName = domain.name || '当前域';
    const ctx = state.context || fallbackContext(domain);
    const shell = h('div.dc-shell');
    const activePanel = state.tab === 'wardrobe'
      ? buildWardrobePanel(domain)
      : state.tab === 'servers'
        ? buildServersPanel()
        : buildActivitiesPanel(domain);
    shell.append(
      buildSidebar(domainName),
      h('div.dc-main',
        buildHero(domainName, ctx),
        h('div.dc-notices', null, buildNotices()),
        activePanel,
      ),
    );
    rootEl.append(shell);
    if (state.tab === 'servers') {
      const host = rootEl.querySelector('.dc-servers-host');
      if (host && window.Pages.servers && window.Pages.servers.render) {
        try {
          window.Pages.servers.render(host, { embedded: true });
        } catch (e) {
          window.Dom.clear(host).append(h('div.empty', null, '服务器面板加载失败：' + errText(e)));
        }
      }
    }
    if (state.tab === 'wardrobe' && state.wardrobeLoaded) {
      const nextGrid = rootEl.querySelector('.dc-tex-grid');
      if (nextGrid && prevScroll > 0
          && prevKey === `${state.wardrobeTab}:${state.libraryType}:${state.selectedKey}`) {
        nextGrid.scrollTop = prevScroll;
      }
      // 页面切走（view 无 active）时不要创建后台动画的 WebGL 预览，等 onShow 再挂载
      if (rootEl.classList.contains('active') || !document.querySelector('.view.active')) {
        const slot = shell.querySelector('#dcStageSlot');
        if (slot) mountStagePreview(slot);
      }
    }
    const nextMain = shell.querySelector('.dc-main');
    if (resetScroll) {
      if (nextMain) nextMain.scrollTop = 0;
      if (pageMain) pageMain.scrollTop = 0;
    } else {
      // 等舞台预览内容重新填入后再恢复滚动位置；否则内容变短时会被浏览器截断到较小的 scrollTop。
      if (nextMain && prevMainScroll > 0) nextMain.scrollTop = prevMainScroll;
      // 窄屏下右侧区域不独立滚动，页面滚动由 #main 承担。
      if (pageMain && prevPageScroll > 0) pageMain.scrollTop = prevPageScroll;
    }
  }

  function buildServersPanel() {
    return h('div.dc-servers-panel', null, h('div.dc-servers-host'));
  }

  function buildSidebar(domainName) {
    const item = (id, label, iconName, tab) => h('button.dc-side-btn' + (state.tab === tab ? '.active' : ''), {
      onclick: () => {
        if (state.tab === tab) return;
        state.tab = normalizeTab(tab);
        try { localStorage.setItem(STORAGE_TAB_KEY, state.tab); } catch {}
        paint({ resetScroll: true });
        if (state.tab === 'wardrobe') loadWardrobe();
        else if (state.tab === 'servers') {
          if (window.DomainContext && window.DomainContext.ensureFresh) window.DomainContext.ensureFresh(15000).catch(() => {});
        } else loadActivities();
      },
    }, icon(iconName, 17), h('span', null, label));
    return h('aside.dc-side.card',
      h('div.dc-side-brand',
        h('div.dc-side-kicker', null, 'DOMAIN CONTENT'),
        h('div.dc-side-title', null, '域内容'),
        h('div.dc-side-domain', { title: domainName }, domainName),
      ),
      h('nav.dc-side-nav', null,
        item('servers', '服务器', 'server', 'servers'),
        item('activities', '社团活动', 'calendar', 'activities'),
        item('wardrobe', '玩家衣柜', 'shirt', 'wardrobe'),
      ),
      h('div.dc-side-foot',
        h('div.dc-side-foot-line', null, icon('info', 13), h('span', null, '内容由当前域皮肤站提供')),
      ),
    );
  }

  function buildHero(domainName, ctx) {
    const bindingKnown = Boolean(state.binding && state.binding.loaded);
    const bound = Boolean(state.binding && state.binding.bound);
    const nonStudent = Boolean(state.binding && state.binding.nonStudent);
    const bindPill = h('button.dc-bind-pill' + (nonStudent ? '.external' : bound ? '.bound' : ''), {
      title: nonStudent
        ? '非本校学生 / 已毕业学生'
        : bound ? '个人信息已绑定' : bindingKnown ? '个人信息未绑定' : '正在检查个人信息…',
      onclick: () => openSite(ctx.bindUrl, '绑定个人信息'),
    },
      h('span.dc-bind-dot'),
      h('span.dc-bind-label', null, '个人信息：'),
      h('span.dc-bind-value', null, nonStudent ? '非本校/已毕业' : bound ? '已绑定' : bindingKnown ? '未绑定' : '检查中…'),
    );
    bindPill.dataset.bindingState = bindingKnown ? (nonStudent ? 'non-student' : bound ? 'bound' : 'unbound') : 'unknown';
    const bindAction = h('button.btn.btn-sm.dc-bind-action', {
      style: { display: bindingKnown && !bound && !nonStudent ? '' : 'none' },
      onclick: () => openSite(ctx.bindUrl, '绑定个人信息'),
    }, icon('user', 15), h('span', null, '绑定个人信息'));
    return h('section.dc-hero.card',
      h('div.dc-hero-glow'),
      h('div.dc-hero-main',
        h('div.dc-hero-eyebrow', null, icon('spool', 14), h('span', null, 'SWUST DOMAIN · ' + domainName)),
        h('h1.dc-hero-title', null, '域内容'),
        h('p.dc-hero-sub', null, '查看当前域服务器与社团活动、报名参与，或者打开玩家衣柜更换你的皮肤与披风。'),
        h('div.dc-hero-actions',
          h('button.btn.btn-primary.btn-sm', { onclick: () => openSite(ctx.homeUrl, '皮肤站主页') }, icon('home', 15), h('span', null, '皮肤站主页')),
          bindAction,
          h('button.btn.btn-sm', {
            onclick: () => openSite(heroSiteUrl('library'), '皮肤库'),
          }, icon('shirt', 15), h('span', null, '皮肤库')),
        ),
      ),
      h('div.dc-hero-side',
        bindPill,
      ),
    );
  }

  function buildNotices() {
    const list = [];
    if (state.context && state.context.loggedIn === false) {
      list.push(h('div.dc-notice.info',
        icon('info', 16),
        h('div.grow', null, '尚未登录当前域账号，报名、个人衣柜与换肤需要登录后使用。'),
        h('button.btn.btn-xs.btn-primary', {
          onclick: async () => {
            if (window.DomainContext && window.DomainContext.needsLogin && window.DomainContext.needsLogin()) {
              await window.DomainContext.promptLogin();
            } else {
              window.app.goto('account');
            }
          },
        }, '去登录'),
      ));
    }
    return list;
  }

  // ------------------------------------------------------------ 活动页
  function buildActivitiesPanel(domain) {
    const filterDefs = [
      ['all', '全部活动'],
      ['open', '报名中'],
      ['ended', '已结束'],
    ];
    const filterBar = h('div.dc-filter-chips');
    for (const [val, label] of filterDefs) {
      filterBar.append(h('button.dc-chip' + (state.filter === val ? '.active' : ''), {
        onclick: () => { state.filter = val; paint(); },
      }, label));
    }
    const searchInput = h('input.input.dc-search', {
      type: 'search',
      placeholder: '搜索活动标题、简介或地点…',
      value: state.query,
    });
    const countEl = h('span.dc-count-text');
    const body = h('div.dc-act-body-wrap');
    searchInput.addEventListener('input', window.Dom.debounce(() => {
      state.query = searchInput.value.trim();
      drawActivityList(body, countEl);
    }, 120));
    const setView = (mode) => {
      if (state.activityView === mode) return;
      state.activityView = mode;
      try { localStorage.setItem(STORAGE_VIEW_KEY, mode); } catch {}
      paint();
    };
    const toolbar = h('section.dc-toolbar.card',
      h('div.dc-toolbar-row',
        filterBar,
        h('span.spacer'),
        h('div.dc-search-box', null, icon('search', 15), searchInput),
        h('div.seg.dc-view-seg',
          h('button.seg-item' + (state.activityView === 'grid' ? '.active' : ''), {
            title: '网格查看', onclick: () => setView('grid'),
          }, icon('grid', 14), h('span', null, '网格')),
          h('button.seg-item' + (state.activityView === 'list' ? '.active' : ''), {
            title: '列表查看', onclick: () => setView('list'),
          }, icon('list', 14), h('span', null, '列表')),
        ),
        h('button.iconbtn.dc-refresh-btn', {
          title: '刷新活动',
          onclick: () => loadActivities(true),
        }, icon('refresh', 16)),
      ),
      h('div.dc-toolbar-meta',
        h('span', null, `活动由 ${domain.name || '当前域'} 皮肤站提供`),
        countEl,
      ),
    );
    const panel = h('div.dc-panel', toolbar, body);
    queueMicrotask(() => drawActivityList(body, countEl));
    return panel;
  }

  function filteredActivities() {
    let items = state.activityItems.slice();
    if (state.filter === 'open') items = items.filter((a) => !a.ended);
    else if (state.filter === 'ended') items = items.filter((a) => a.ended);
    const q = state.query.toLowerCase();
    if (q) {
      items = items.filter((a) => `${a.title} ${a.summary} ${a.location}`.toLowerCase().includes(q));
    }
    items.sort((a, b) => {
      if (a.ended !== b.ended) return a.ended ? 1 : -1;
      if (!a.ended) {
        const sa = parseDate(a.startTime)?.getTime() || Number.MAX_SAFE_INTEGER;
        const sb = parseDate(b.startTime)?.getTime() || Number.MAX_SAFE_INTEGER;
        return sa - sb;
      }
      return (parseDate(b.endTime)?.getTime() || 0) - (parseDate(a.endTime)?.getTime() || 0);
    });
    return items;
  }

  function drawActivityList(body, countEl) {
    if (!body) return;
    window.Dom.clear(body);
    const total = state.activityItems.length;
    const items = filteredActivities();
    if (countEl) {
      countEl.textContent = state.activityLoaded
        ? `显示 ${items.length} / ${total} 个活动`
        : '正在加载活动…';
    }
    if (state.activityLoading && !state.activityLoaded) {
      body.append(h('div.dc-loading', null, h('span.spinner'), h('span', null, '正在加载活动…')));
      return;
    }
    if (!items.length) {
      body.append(h('div.empty.dc-empty',
        h('div.empty-icon', null, '🗓'),
        h('div', null, total ? '没有符合条件的活动' : '暂无活动'),
        h('div.faint.mt-8', null, total ? '换一个筛选条件或搜索关键词试试。' : '当前域暂时没有可显示的活动。'),
      ));
      return;
    }
    const grid = h('div.dc-activities.' + (state.activityView === 'list' ? 'list' : 'grid'));
    for (const item of items) grid.append(activityCard(item));
    body.append(grid);
  }

  function metaRow(iconName, label, value) {
    return h('div.dc-meta-row',
      h('span.dc-meta-ico', null, icon(iconName, 14)),
      h('span.dc-meta-label', null, label),
      h('span.dc-meta-value', { title: value }, value),
    );
  }

  function activityCard(a) {
    const badge = statusBadgeInfo(a);
    const joined = a.joined;
    const busy = state.busyActivity && state.busyActivity.startsWith(a.id + ':');
    const theme = coverTheme(a);
    const coverChildren = [
      h('div.dc-cover-scene', null,
        h('i.dc-cloud.c1'), h('i.dc-cloud.c2'), h('i.dc-cloud.c3'),
        h('i.dc-hill.h1'), h('i.dc-hill.h2'), h('i.dc-hill.h3'),
        h('i.dc-tree.t1'), h('i.dc-tree.t2'), h('i.dc-ground'),
      ),
    ];
    if (a.cover) {
      const img = h('img.dc-cover-img', { src: a.cover, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.remove());
      coverChildren.push(img);
    }
    coverChildren.push(
      h('div.dc-cover-top',
        h('span.dc-status-badge.' + badge.cls, null, badge.text),
        joined ? h('span.dc-joined-badge', null, '已报名') : null,
      ),
      h('div.dc-cover-bottom',
        h('span.dc-cover-loc', null, a.location || '地点待定'),
      ),
    );
    const cover = h('div.dc-act-cover.dc-theme-' + theme, null, ...coverChildren);

    const actions = h('div.dc-act-actions');
    if (joined) {
      if (a.cancelOpen === false) {
        actions.append(h('button.btn.btn-sm', { disabled: true, title: '报名时间已截止，无法取消报名' }, '报名已截止'));
      } else {
        const cancelBtn = h('button.btn.btn-sm.dc-cancel-btn', {
          disabled: busy,
          onclick: (e) => { e.stopPropagation(); handleSignupAction(a, 'cancel'); },
        }, busy ? '提交中…' : '取消报名');
        actions.append(cancelBtn);
      }
    } else if (a.ended) {
      actions.append(h('button.btn.btn-sm', { disabled: true, title: '活动已结束' }, '报名'));
    } else if (!a.signupOpen) {
      actions.append(h('button.btn.btn-sm', { disabled: true }, '报名未开放'));
    } else if (a.spotsLeft !== null && a.spotsLeft <= 0) {
      actions.append(h('button.btn.btn-sm', { disabled: true }, '名额已满'));
    } else {
      actions.append(h('button.btn.btn-sm.btn-primary', {
        disabled: busy,
        onclick: (e) => { e.stopPropagation(); handleSignupAction(a, 'signup'); },
      }, busy ? '提交中…' : '立即报名'));
    }
    actions.append(h('button.btn.btn-sm.btn-ghost.dc-detail-btn', {
      onclick: (e) => { e.stopPropagation(); openActivityDetail(a); },
    }, '详情'));
    actions.append(h('button.btn.btn-sm.btn-ghost.dc-activity-link', {
      title: '前往皮肤站活动页',
      onclick: (e) => { e.stopPropagation(); openSite(heroSiteUrl('activity'), '活动页面'); },
    }, icon('external', 13), h('span', null, '活动页面')));

    const playtimeText = a.minPlaytimeMinutes > 0
      ? ` · 核验条件：累计活跃 ≥ ${Math.round(a.minPlaytimeMinutes / 6) / 10} 小时`
      : '';
    const joinedText = `${a.joinedCount}${a.capacity ? ` / ${a.capacity}` : ''} 人${playtimeText}`;

    return h('article.dc-activity.card',
      cover,
      h('div.dc-act-content',
        h('div.dc-act-title-row',
          h('h3.dc-act-title', { title: a.title }, a.title),
          joined ? h('span.dc-inline-state.joined', null, signupStateText(a)) : null,
        ),
        h('p.dc-act-summary', null, a.summary || '暂无活动简介'),
        h('div.dc-act-meta',
          metaRow('calendar', '时间', fmtRange(a.startTime, a.endTime)),
          metaRow('pin', '地点', a.location || '待定'),
          metaRow('users', '报名', joinedText),
        ),
        h('div.dc-act-foot',
          h('span.dc-act-state' + (joined ? '.joined' : a.ended ? '.ended' : '.open'), null, signupStateText(a)),
          actions,
        ),
      ),
    );
  }

  function heroSiteUrl(kind) {
    const ctx = state.context || fallbackContext(currentDomain());
    if (kind === 'bind') return ctx.bindUrl;
    if (kind === 'wardrobe') return ctx.wardrobeUrl;
    if (kind === 'library') return ctx.libraryUrl || `${String(ctx.siteUrl || '').replace(/\/+$/, '')}/#/library`;
    if (kind === 'upload') return ctx.uploadUrl;
    if (kind === 'activity') {
      return ctx.activityUrl || `${String(ctx.siteUrl || '').replace(/\/+$/, '')}/#/plugin/activity`;
    }
    return ctx.homeUrl;
  }

  async function openSite(url, label) {
    if (!url) {
      window.Toast.warn('当前域没有配置站点地址');
      return;
    }
    const domain = currentDomain();
    if (!domain) return;
    try {
      if (window.smcl.domainContentOpen) await window.smcl.domainContentOpen(domain.id, url);
      else await window.smcl.openUrl(url);
    } catch (e) {
      window.Toast.error(`无法打开${label || '皮肤站'}：${errText(e)}`);
    }
  }

  async function handleSignupAction(a, action) {
    if (state.busyActivity) return false;
    if (action === 'cancel' && a.cancelOpen === false) {
      window.Toast.warn('报名已截止，无法取消报名');
      return false;
    }
    if (action === 'cancel') {
      const ok = await window.Modal.confirm({
        title: '取消报名',
        message: `确定取消「${a.title}」的报名吗？`,
        detail: '取消后如果名额仍充足，可以再次报名。',
        okText: '取消报名',
        danger: true,
      });
      if (!ok) return false;
    }
    const domain = currentDomain();
    if (!domain) return false;
    const loggedIn = Boolean(state.context && state.context.loggedIn);
    if (!loggedIn) {
      if (window.DomainContext && window.DomainContext.needsLogin && window.DomainContext.needsLogin()) {
        await window.DomainContext.promptLogin();
      } else {
        window.Toast.warn('请先登录当前域账号');
      }
      return false;
    }
    state.busyActivity = `${a.id}:${action}`;
    paint();
    try {
      const res = action === 'signup'
        ? await window.smcl.domainContentSignup(domain.id, a.id)
        : await window.smcl.domainContentCancel(domain.id, a.id);
      if (!res || !res.ok) throw new Error((res && res.error) || (action === 'signup' ? '报名失败' : '取消报名失败'));
      window.Toast.success(action === 'signup' ? '报名成功' : '已取消报名');
      state.busyActivity = '';
      await loadActivities(true);
      return true;
    } catch (e) {
      window.Toast.error(errText(e));
      state.busyActivity = '';
      if (rootEl && rootEl.isConnected) paint();
      return false;
    }
  }

  function renderDetailContent(a, extra = {}) {
    const badge = statusBadgeInfo(a);
    const closed = a.ended;
    const progressPct = a.capacity > 0 ? Math.min(100, Math.round((a.joinedCount / a.capacity) * 100)) : 0;
    const requirement = [];
    if (a.minPlaytimeMinutes > 0) requirement.push(`累计活跃时长 ≥ ${Math.round(a.minPlaytimeMinutes / 6) / 10} 小时`);
    if (extra.playtimeServerNames && extra.playtimeServerNames.length) {
      requirement.push(`统计服务器：${extra.playtimeServerNames.join('、')}`);
    }
    const desc = h('div.dc-detail-desc');
    desc.textContent = a.description || a.summary || '暂无详细说明。';
    return h('div.dc-detail',
      h('div.dc-detail-cover.dc-theme-' + coverTheme(a) + '.detail-cover', null,
        h('div.dc-cover-scene', null,
          h('i.dc-cloud.c1'), h('i.dc-cloud.c2'), h('i.dc-cloud.c3'),
          h('i.dc-hill.h1'), h('i.dc-hill.h2'), h('i.dc-hill.h3'),
          h('i.dc-tree.t1'), h('i.dc-tree.t2'), h('i.dc-ground'),
        ),
        h('div.dc-detail-cover-badges',
          h('span.dc-status-badge.' + badge.cls, null, badge.text),
          a.joined ? h('span.dc-joined-badge', null, '已报名') : null,
        ),
      ),
      h('h2.dc-detail-title', null, a.title),
      h('p.dc-detail-summary', null, a.summary || ''),
      h('div.dc-detail-stats',
        h('div.dc-detail-stat',
          h('span.dc-detail-stat-label', null, '报名人数'),
          h('span.dc-detail-stat-value', null, `${a.joinedCount}${a.capacity ? ` / ${a.capacity}` : ''}`),
        ),
        h('div.dc-detail-stat',
          h('span.dc-detail-stat-label', null, '剩余名额'),
          h('span.dc-detail-stat-value', null, a.capacity > 0 ? String(a.spotsLeft === null ? Math.max(0, a.capacity - a.joinedCount) : a.spotsLeft) : '不限'),
        ),
        h('div.dc-detail-stat',
          h('span.dc-detail-stat-label', null, '我的状态'),
          h('span.dc-detail-stat-value', null, a.joined ? '已报名' : (closed ? '已结束' : '未报名')),
        ),
      ),
      a.capacity > 0 ? h('div.dc-detail-progress',
        h('div.progress', null, h('div.progress-bar', { style: { width: progressPct + '%' } })),
        h('span.faint', null, `${progressPct}%`),
      ) : null,
      h('div.dc-detail-info',
        metaRow('calendar', '活动时间', fmtRange(a.startTime, a.endTime)),
        metaRow('calendar', '报名截止', a.signupEnd ? fmtDateTime(a.signupEnd) : '未设置'),
        metaRow('pin', '活动地点', a.location || '待定'),
        metaRow('users', '核验条件', requirement.length ? requirement.join('；') : '无特殊要求'),
      ),
      h('div.dc-detail-section',
        h('div.dc-detail-section-title', null, '活动介绍'),
        desc,
      ),
    );
  }

  async function openActivityDetail(source) {
    const a0 = normalizeActivity(source);
    if (!a0) return;
    let current = a0;
    let extra = {};
    let modal = null;
    const actionSlot = h('div.dc-detail-action-slot');
    const syncActionSlot = () => {
      window.Dom.clear(actionSlot);
      const busy = state.busyActivity && state.busyActivity.startsWith(current.id + ':');
      if (current.joined) {
        if (current.cancelOpen === false) {
          actionSlot.append(h('span.dc-detail-endtag', null, '报名已截止，不可取消'));
        } else {
          actionSlot.append(h('button.btn.btn-sm.dc-cancel-btn', {
            disabled: busy,
            onclick: async () => {
              const ok = await handleSignupAction(current, 'cancel');
              if (ok) modal.close(true);
            },
          }, busy ? '提交中…' : '取消报名'));
        }
      } else if (current.ended) {
        actionSlot.append(h('span.dc-detail-endtag', null, '活动已结束'));
      } else if (!current.signupOpen) {
        actionSlot.append(h('span.dc-detail-endtag', null, '报名未开放'));
      } else if (current.spotsLeft !== null && current.spotsLeft <= 0) {
        actionSlot.append(h('span.dc-detail-endtag', null, '名额已满'));
      } else {
        actionSlot.append(h('button.btn.btn-sm.btn-primary', {
          disabled: busy,
          onclick: async () => {
            const ok = await handleSignupAction(current, 'signup');
            if (ok) modal.close(true);
          },
        }, busy ? '提交中…' : '立即报名'));
      }
    };
    const drawBody = () => {
      if (!modal || !modal.bodyEl) return;
      window.Dom.clear(modal.bodyEl).append(renderDetailContent(current, extra));
      syncActionSlot();
    };
    modal = window.Modal.open({
      title: '活动详情',
      size: 'lg',
      body: (el) => {
        el.append(renderDetailContent(current, extra));
        syncActionSlot();
      },
      footer: [
        h('button.btn', { onclick: () => modal.close(false) }, '关闭'),
        h('button.btn', {
          onclick: () => openSite(heroSiteUrl('activity'), '活动页面'),
        }, icon('external', 14), h('span', null, '活动页面')),
        actionSlot,
      ],
    });
    const domain = currentDomain();
    if (!domain) return;
    try {
      const res = await window.smcl.domainContentActivity(domain.id, current.id);
      if (res && res.ok && res.activity) {
        const next = normalizeActivity(res.activity);
        if (next) {
          current = next;
          extra = { playtimeServerNames: res.playtimeServerNames || [] };
          drawBody();
        }
      }
    } catch {
      // 详情接口失败时继续使用列表里的数据展示
    }
  }

  // ------------------------------------------------------------ 玩家衣柜
  async function loadWardrobe(force = false) {
    const domain = currentDomain();
    if (!domain) return;
    if (state.wardrobeLoading) return;
    if (state.wardrobeLoaded && !force) return;
    const seq = ++loadWardrobeSeq;
    const domainId = domain.id;
    state.wardrobeLoading = true;
    try {
      const ctxRes = state.context ? null : await window.smcl.domainContentContext(domainId).catch(() => null);
      if (seq !== loadWardrobeSeq || currentDomain()?.id !== domainId) return;
      if (ctxRes && ctxRes.ok) {
        state.context = ctxRes;
        state.accountName = ctxRes.playerName || '';
      } else if (!state.context) {
        state.context = fallbackContext(domain);
      }
      const res = await window.smcl.domainContentWardrobe(domainId, 'all');
      if (seq !== loadWardrobeSeq || currentDomain()?.id !== domainId) return;
      if (!res || !res.ok) {
        state.wardrobeRaw = {
          personal: { items: [], error: '' },
          library: { items: [], error: '' },
          current: null,
        };
        state.wardrobeError = maskError((res && res.error) || '读取玩家衣柜失败');
        state.wardrobeLoaded = true;
      } else {
        state.wardrobeRaw = res;
        syncSelectedRole(res);
        state.wardrobeError = '';
        state.wardrobeLoaded = true;
        // 同步登录状态（上下文接口失败时用衣柜结果兜底）
        if (state.context && typeof res.loggedIn === 'boolean') state.context.loggedIn = res.loggedIn;
      }
    } catch (e) {
      if (seq !== loadWardrobeSeq || currentDomain()?.id !== domainId) return;
      state.wardrobeRaw = {
        personal: { items: [], error: '' },
        library: { items: [], error: '' },
        current: null,
      };
      state.wardrobeError = maskError(e);
      state.wardrobeLoaded = true;
    } finally {
      if (seq === loadWardrobeSeq) {
        state.wardrobeLoading = false;
        if (rootEl && rootEl.isConnected) paint();
      }
    }
  }

  function wardrobeRoles() {
    const raw = state.wardrobeRaw || {};
    return raw.players && Array.isArray(raw.players.items) ? raw.players.items : [];
  }

  function syncSelectedRole(raw) {
    const roles = raw && raw.players && Array.isArray(raw.players.items) ? raw.players.items : [];
    if (!roles.length) {
      state.selectedRoleId = 0;
      return;
    }
    const wanted = Number(state.selectedRoleId) || 0;
    if (roles.some((role) => role.id === wanted)) return;
    const current = (raw && raw.current) || {};
    const currentId = Number(current.id) || 0;
    const currentName = String(current.name || '').toLowerCase();
    const match = (currentId && roles.find((role) => role.id === currentId))
      || (currentName && roles.find((role) => String(role.name || '').toLowerCase() === currentName))
      || roles[0];
    state.selectedRoleId = match ? match.id : 0;
  }

  function selectedRole() {
    const roles = wardrobeRoles();
    if (!roles.length) return null;
    const id = Number(state.selectedRoleId) || 0;
    return roles.find((role) => role.id === id) || roles[0] || null;
  }

  function switchRole(roleId) {
    const roles = wardrobeRoles();
    const role = roles.find((item) => item.id === Number(roleId));
    if (!role || role.id === Number(state.selectedRoleId)) return;
    state.selectedRoleId = role.id;
    state.selectedKey = '';
    paint();
  }

  function setBackEquipment(mode) {
    const next = mode === 'elytra' ? 'elytra' : 'cape';
    if (state.backEquipment === next) return;
    state.backEquipment = next;
    if (rootEl) {
      rootEl.querySelectorAll('.dc-back-seg [data-back]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.back === next);
      });
    }
    applyBackEquipment();
  }

  function applyBackEquipment() {
    if (!viewer || !viewer.instance || !viewer.hasCape) return;
    try {
      viewer.instance.playerObject.backEquipment = state.backEquipment === 'elytra' ? 'elytra' : 'cape';
      viewer.instance.render();
    } catch {}
  }

  function rawCurrentSkin() {
    const role = selectedRole();
    if (role) {
      if (!role.skinUrl) return null;
      return {
        id: 'current',
        type: 'skin',
        model: role.skinModel === 'slim' ? 'slim' : role.skinModel === 'classic' ? 'classic' : 'auto',
        name: `${role.name || state.accountName || '我的角色'} 的当前皮肤`,
        url: role.skinUrl,
        isCurrent: true,
        _current: true,
        uploader: role.name || '当前角色',
      };
    }
    const raw = state.wardrobeRaw || {};
    const current = raw.current;
    if (!current || !current.skinUrl) return null;
    return {
      id: 'current',
      type: 'skin',
      model: current.model === 'slim' ? 'slim' : current.model === 'classic' ? 'classic' : 'auto',
      name: `${current.name || state.accountName || '我的角色'} 的当前皮肤`,
      url: current.skinUrl,
      isCurrent: true,
      _current: true,
      uploader: '当前角色',
    };
  }

  function rawCurrentCape() {
    const role = selectedRole();
    if (role) {
      if (!role.capeUrl) return null;
      return {
        id: 'current-cape',
        type: 'cape',
        model: 'classic',
        name: role.capeName || '当前披风',
        url: role.capeUrl,
        isCurrent: true,
        _current: true,
        uploader: role.name || state.accountName || '当前角色',
      };
    }
    const raw = state.wardrobeRaw || {};
    const current = raw.current;
    if (!current || !current.capeUrl) return null;
    return {
      id: 'current-cape',
      type: 'cape',
      model: 'classic',
      name: '当前披风',
      url: current.capeUrl,
      isCurrent: true,
      _current: true,
      uploader: current.name || state.accountName || '当前角色',
    };
  }

  function currentWardrobeItems() {
    const raw = state.wardrobeRaw || {};
    if (state.wardrobeTab === 'library') {
      const list = Array.isArray(raw.library && raw.library.items) ? raw.library.items : [];
      if (state.libraryType === 'skin' || state.libraryType === 'cape') {
        return list.filter((item) => item.type === state.libraryType);
      }
      return list;
    }
    const type = state.wardrobeTab;
    const personal = Array.isArray(raw.personal && raw.personal.items) ? raw.personal.items : [];
    let items = personal.filter((item) => item.type === type);
    if (type === 'skin') {
      const cur = rawCurrentSkin();
      if (cur) {
        const exists = items.some((item) => urlKey(item.url) === urlKey(cur.url));
        if (!exists) items = [cur, ...items];
      }
    } else if (type === 'cape') {
      const curCape = rawCurrentCape();
      if (curCape) {
        const exists = items.some((item) => urlKey(item.url) === urlKey(curCape.url));
        if (!exists) items = [curCape, ...items];
      }
    }
    return items;
  }

  /** 未手动选卡片时的默认选中项：皮肤/披风优先当前正在使用的外观。 */
  function defaultWardrobeItem(items) {
    if (!Array.isArray(items) || !items.length) return null;
    if (state.wardrobeTab === 'skin') {
      const current = items.find((item) => item && item.type === 'skin' && isCurrentTexture(item));
      if (current) return current;
      const curSkin = rawCurrentSkin();
      if (curSkin) {
        const match = items.find((item) => urlKey(item.url) === urlKey(curSkin.url));
        if (match) return match;
      }
    } else if (state.wardrobeTab === 'cape') {
      const current = items.find((item) => item && item.type === 'cape' && isCurrentTexture(item));
      if (current) return current;
    }
    return items[0];
  }

  function isCurrentTexture(item) {
    if (!item) return false;
    if (item._current || item.isCurrent) return true;
    if (item.type === 'cape') {
      const curCape = rawCurrentCape();
      return Boolean(curCape && urlKey(curCape.url) === urlKey(item.url) && urlKey(item.url));
    }
    const cur = rawCurrentSkin();
    if (!cur) return false;
    return urlKey(cur.url) === urlKey(item.url) && urlKey(item.url) !== '';
  }

  function computePreviews(tab, selectedItem) {
    const currentSkin = rawCurrentSkin();
    const currentCape = rawCurrentCape();
    if (tab === 'skin') {
      const skin = selectedItem || currentSkin;
      const includeCape = Boolean(skin && isCurrentTexture(skin) && currentCape);
      return { skin, cape: includeCape ? currentCape : null };
    }
    if (tab === 'cape') {
      return { skin: currentSkin, cape: selectedItem && selectedItem.type === 'cape' ? selectedItem : null };
    }
    if (selectedItem && selectedItem.type === 'cape') return { skin: currentSkin, cape: selectedItem };
    if (selectedItem && selectedItem.type === 'skin') {
      return { skin: selectedItem, cape: isCurrentTexture(selectedItem) ? currentCape : null };
    }
    return { skin: currentSkin, cape: currentCape };
  }

  function buildWardrobeTabs(raw) {
    const tabs = [
      ['skin', '皮肤'],
      ['cape', '披风'],
      ['library', '皮肤库'],
    ];
    return h('div.seg.dc-ward-seg', null, ...tabs.map(([id, label]) => h('button.seg-item' + (state.wardrobeTab === id ? '.active' : ''), {
      onclick: () => {
        if (state.wardrobeTab === id) return;
        state.wardrobeTab = id;
        state.selectedKey = '';
        paint();
      },
    }, label)));
  }

  function buildWardrobePanel() {
    const raw = state.wardrobeRaw || {};
    const ctx = state.context || fallbackContext(currentDomain());
    const loggedIn = Boolean(state.context && state.context.loggedIn);
    const roles = wardrobeRoles();
    const header = h('div.dc-ward-head',
      h('div', null,
        h('div.dc-eyebrow', null, 'PLAYER WARDROBE'),
        h('h2.dc-ward-title', null, '玩家衣柜'),
        h('p.dc-ward-sub', null, '读取当前域皮肤站的个人衣柜与公开皮肤库，选择外观并在 3D 中预览。'),
      ),
      h('div.dc-ward-head-actions',
        h('button.btn.btn-sm.btn-ghost', { onclick: () => openSite(ctx.wardrobeUrl || ctx.uploadUrl, '皮肤站衣柜') }, icon('shirt', 14), h('span', null, '皮肤站衣柜')),
        h('button.btn.btn-sm.btn-primary', { onclick: () => openSite(ctx.uploadUrl || ctx.wardrobeUrl, '上传皮肤') }, icon('upload', 14), h('span', null, '上传皮肤')),
      ),
    );
    const panel = h('section.dc-panel.dc-ward-panel', header);

    if (state.wardrobeLoading && !state.wardrobeLoaded) {
      panel.append(h('div.card.dc-ward-card',
        h('div.dc-loading', null, h('span.spinner'), h('span', null, '正在读取玩家衣柜与皮肤库…')),
      ));
      return panel;
    }
    if (!state.wardrobeLoaded) {
      panel.append(h('div.card.dc-ward-card',
        h('div.empty.dc-empty',
          h('div.empty-icon', null, '🎨'),
          h('div', null, '打开玩家衣柜'),
          h('div.faint.mt-8', null, '正在准备皮肤预览…'),
        ),
      ));
      queueMicrotask(() => loadWardrobe());
      return panel;
    }

    const items = currentWardrobeItems();
    let selectedItem = items.find((item) => keyOf(item) === state.selectedKey) || defaultWardrobeItem(items) || items[0] || null;
    if (selectedItem) state.selectedKey = keyOf(selectedItem);
    else state.selectedKey = '';

    const notices = [];
    if (state.wardrobeError) {
      notices.push(h('div.dc-inline-notice.warn', null, icon('info', 14), h('span', null, `读取衣柜失败：${state.wardrobeError}`), h('button.btn.btn-xs', { onclick: () => loadWardrobe(true) }, '重试')));
    }
    if (state.wardrobeTab !== 'library' && raw.personal && raw.personal.error) {
      notices.push(h('div.dc-inline-notice.info', null,
        icon('info', 14),
        h('span.grow', null, raw.personal.error),
        h('button.btn.btn-xs', { onclick: () => openSite(ctx.wardrobeUrl, '皮肤站衣柜') }, '前往皮肤站衣柜'),
      ));
    }
    if (state.wardrobeTab === 'library' && raw.library && raw.library.error) {
      notices.push(h('div.dc-inline-notice.warn', null, icon('info', 14), h('span', null, `读取皮肤库失败：${raw.library.error}`), h('button.btn.btn-xs', { onclick: () => loadWardrobe(true) }, '重试')));
    }
    if (loggedIn && raw.players && raw.players.error) {
      notices.push(h('div.dc-inline-notice.warn', null, icon('info', 14), h('span', null, `读取角色列表失败：${raw.players.error}`), h('button.btn.btn-xs', { onclick: () => loadWardrobe(true) }, '重试')));
    }

    const countText = state.wardrobeTab === 'library'
      ? (state.libraryType === 'skin'
        ? `皮肤 · ${items.length} 件`
        : state.libraryType === 'cape'
          ? `披风 · ${items.length} 件`
          : `公开皮肤库 · ${items.length} 件`)
      : `${state.wardrobeTab === 'cape' ? '我的披风' : '我的皮肤'} · ${items.length} 件`;
    const libraryFilter = state.wardrobeTab === 'library'
      ? h('div.dc-lib-filter', null,
          ...[['all', '全部'], ['skin', '皮肤'], ['cape', '披风']].map(([id, label]) =>
            h('button.dc-chip' + (state.libraryType === id ? '.active' : ''), {
              onclick: () => {
                if (state.libraryType === id) return;
                state.libraryType = id;
                state.selectedKey = '';
                paint();
              },
            }, label)),
        )
      : null;
    const roleBar = loggedIn && roles.length
      ? h('div.dc-role-row',
          h('span.dc-role-label', null, '当前角色'),
          h('select.select.dc-role-select', {
            title: '切换角色后，预览与装备都会作用于该角色',
            disabled: Boolean(state.busyEquip),
            onchange: (e) => switchRole(e.target.value),
          }, ...roles.map((role) => h('option', {
            value: String(role.id),
            selected: role.id === Number(state.selectedRoleId),
          }, role.name || `角色 #${role.id}`))),
          h('span.dc-role-hint', null, roles.length > 1 ? '预览与装备作用于所选角色' : '当前账号角色'),
        )
      : null;
    const tabsRow = h('div.dc-ward-tabs-row',
      buildWardrobeTabs(raw),
      h('span.dc-ward-count', null, countText),
      libraryFilter,
      h('span.spacer'),
      h('button.iconbtn.dc-refresh-btn', { title: '刷新衣柜', onclick: () => loadWardrobe(true) }, icon('refresh', 16)),
    );

    const stageSlot = h('div#dcStageSlot.dc-stage-slot');
    const grid = h('div.dc-tex-grid');
    if (!items.length) {
      const emptyMsg = state.wardrobeTab === 'cape'
        ? '你的衣柜里还没有披风'
        : state.wardrobeTab === 'skin'
          ? '你的衣柜里还没有收藏皮肤'
          : '皮肤库里暂时没有公开材质';
      grid.append(h('div.empty.dc-empty.dc-grid-empty',
        h('div.empty-icon', null, '🎨'),
        h('div', null, emptyMsg),
        h('div.faint.mt-8', null, state.wardrobeTab === 'library' ? '去皮肤站上传第一件材质吧。' : '可以前往皮肤站收藏或上传材质。'),
        h('button.btn.btn-sm.btn-primary', {
          style: { marginTop: '12px' },
          onclick: () => openSite(ctx.wardrobeUrl || ctx.uploadUrl, '皮肤站衣柜'),
        }, '前往皮肤站衣柜'),
      ));
    } else {
      let cardIndex = 0;
      for (const item of items) {
        grid.append(textureCard(item, {
          selected: keyOf(item) === state.selectedKey,
          eager: cardIndex < 6,
          onSelect: () => {
            state.selectedKey = keyOf(item);
            const wrap = rootEl && rootEl.querySelector('.dc-tex-grid');
            if (wrap) {
              wrap.querySelectorAll('.dc-skin-card').forEach((cardEl) => {
                cardEl.classList.toggle('selected', cardEl.dataset.key === state.selectedKey);
              });
            }
            mountStagePreview(stageSlot);
          },
        }));
        cardIndex += 1;
      }
    }

    const layout = h('div.card.dc-ward-card',
      roleBar,
      tabsRow,
      notices.length ? h('div.dc-inline-notices', null, notices) : null,
      h('div.dc-ward-layout',
        stageSlot,
        h('div.dc-tex-panel',
          h('div.dc-tex-panel-head',
            h('span', null, state.wardrobeTab === 'library' ? '皮肤库' : state.wardrobeTab === 'cape' ? '我的披风' : '我的皮肤'),
            h('span.faint', null, '点击卡片可在左侧 3D 预览'),
          ),
          grid,
        ),
      ),
    );
    panel.append(layout);
    return panel;
  }

  function textureCard(item, { selected, onSelect, eager }) {
    const isCape = item.type === 'cape';
    const current = isCurrentTexture(item);
    const canvas = h('canvas.dc-skin-canvas' + (isCape ? '.is-cape' : ''));
    const uploader = item.uploader || '未知社员';
    const statsText = current
      ? (isCape ? '当前装备披风' : '当前使用皮肤')
      : `${isCape ? '披风' : '皮肤'} · ${Number(item.downloads) || 0} 次下载`;
    const open = () => {
      if (typeof onSelect === 'function') onSelect();
    };
    const card = h('article.dc-skin-card.card' + (selected ? '.selected' : ''), {
      dataset: { key: keyOf(item) },
      title: item.name || '',
      tabIndex: 0,
      onclick: open,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      },
    },
      h('div.dc-skin-preview' + (isCape ? '.is-cape' : ''),
        canvas,
        isCape ? h('span.dc-skin-corner', null, '披风') : null,
        current ? h('span.dc-skin-current', null, '当前') : null,
        h('span.dc-skin-hover', null, '点击预览'),
      ),
      h('div.dc-skin-body',
        h('div.dc-skin-title-row',
          h('h4.dc-skin-title', { title: item.name || '' }, item.name || '未命名材质'),
          item.isPublic === false ? h('span.dc-skin-private', null, '私有') : null,
        ),
        h('div.dc-skin-uploader.ellipsis', { title: uploader }, uploader),
        h('div.dc-skin-stats', null, statsText),
      ),
    );
    if (eager) drawTextureCardPreview(canvas, item);
    else observeTexturePreview(canvas, item);
    return card;
  }

  function buildStageContent(previews, selectedItem) {
    const previewSkin = previews.skin || null;
    const previewCape = previews.cape || null;
    const title = previewSkin ? previewSkin.name : '选择皮肤预览';
    const subParts = [];
    if (previewSkin) {
      subParts.push(previewSkin.type === 'cape' ? '披风' : previewSkin.model === 'slim' ? '纤细模型' : previewSkin.model === 'classic' ? '经典模型' : '自动识别模型');
    }
    if (previewCape) subParts.push(`披风：${previewCape.name}`);
    const selected = selectedItem || null;
    const canEquip = selected && !isCurrentTexture(selected);
    const loggedIn = Boolean(state.context && state.context.loggedIn);
    const equipLabel = !loggedIn
      ? '登录后装备'
      : (selected && selected.type === 'cape' ? '设为披风' : '设为皮肤');
    const equipBtn = h('button.btn.btn-primary.btn-sm.dc-stage-equip', {
      disabled: (!canEquip && loggedIn) || Boolean(state.busyEquip),
      onclick: () => {
        if (!loggedIn) {
          if (window.DomainContext && window.DomainContext.needsLogin && window.DomainContext.needsLogin()) {
            window.DomainContext.promptLogin();
          } else {
            window.Toast.info('请先登录当前域账号');
          }
          return;
        }
        if (selected) equipTexture(selected);
      },
    }, state.busyEquip && selected && state.busyEquip === keyOf(selected)
      ? '处理中…'
      : (canEquip || !loggedIn ? equipLabel : '当前使用中'));
    const ctx = state.context || fallbackContext(currentDomain());
    const hasCapePreview = Boolean(previewCape);
    const backMode = state.backEquipment === 'elytra' && hasCapePreview ? 'elytra' : 'cape';
    return h('div.card.dc-stage-card',
      h('div.dc-stage-head',
        h('div', null,
          h('div.dc-eyebrow', null, '3D PREVIEW'),
          h('h3.dc-stage-title', { title }, title),
          subParts.length ? h('div.dc-stage-sub', null, subParts.join(' · ')) : null,
        ),
        h('button.iconbtn.dc-stage-reset', {
          title: '复位视角',
          onclick: () => resetViewer(),
        }, icon('refresh', 15)),
      ),
      h('div.dc-stage-canvas-wrap',
        h('canvas.dc-stage-canvas'),
        h('canvas.dc-stage-fallback', { hidden: true }),
        h('div.dc-stage-loading', null, h('span.spinner'), h('span', null, '正在加载预览…')),
        h('div.dc-stage-hint', null, '拖动旋转 · 滚轮缩放 · 双击复位'),
      ),
      h('div.dc-stage-fallback-note', { hidden: true }, '当前环境不支持 WebGL，已切换为 2D 预览。'),
      previewSkin ? h('div.dc-stage-back',
        h('span.dc-stage-back-label', null, '背部预览'),
        h('div.seg.dc-back-seg', { title: hasCapePreview ? '切换披风 / 鞘翅预览' : '当前没有可用的披风材质，无法预览鞘翅' },
          h('button.seg-item' + (backMode === 'cape' ? '.active' : ''), {
            type: 'button',
            dataset: { back: 'cape' },
            onclick: () => setBackEquipment('cape'),
          }, '披风'),
          h('button.seg-item' + (backMode === 'elytra' ? '.active' : ''), {
            type: 'button',
            dataset: { back: 'elytra' },
            disabled: !hasCapePreview,
            onclick: () => setBackEquipment('elytra'),
          }, '鞘翅'),
        ),
      ) : null,
      h('div.dc-stage-info',
        selected
          ? h('div.dc-stage-selected',
              h('span.dc-stage-selected-label', null, '已选择'),
              h('span.dc-stage-selected-name', { title: selected.name }, selected.name),
              h('span.dc-tex-type-tag', null, selected.type === 'cape' ? '披风' : '皮肤'),
            )
          : h('div.faint', null, '点击右侧卡片选择材质'),
      ),
      h('div.dc-stage-actions',
        equipBtn,
        h('button.btn.btn-sm.btn-ghost', {
          onclick: () => openSite(ctx.wardrobeUrl, '皮肤站衣柜'),
        }, icon('shirt', 14), h('span', null, '皮肤站衣柜')),
      ),
      h('div.dc-offline-note',
        h('strong', null, '关于皮肤生效'),
        h('span', null, '衣柜换肤会同步到当前域皮肤站账号。若装备失败，请前往皮肤站衣柜完成操作；离线账户可在启动器账户页导入本地皮肤。'),
      ),
    );
  }

  async function mountStagePreview(slot) {
    if (!slot) return;
    stageMounting = true;
    try {
      const items = currentWardrobeItems();
      const selected = items.find((item) => keyOf(item) === state.selectedKey) || defaultWardrobeItem(items) || items[0] || null;
      if (selected) state.selectedKey = keyOf(selected);
      const previews = computePreviews(state.wardrobeTab, selected);
      window.Dom.clear(slot).append(buildStageContent(previews, selected));
      await mountViewer(slot, previews);
    } finally {
      stageMounting = false;
    }
  }

  async function resetViewer() {
    if (!viewer) return;
    const instance = viewer.instance;
    try {
      instance.playerWrapper.rotation.x = 0;
      instance.playerWrapper.rotation.y = viewer.initialAngle ?? 0;
      instance.zoom = 0.86;
      instance.controls.target.set(0, 4, 0);
      instance.controls.update();
      instance.render();
    } catch {}
  }

  // ------------------------------------------------------------ 材质图片加载（主进程代理，避免 CORS）
  function loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败'));
      img.src = dataUrl;
    });
  }

  function loadAssetUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return Promise.reject(new Error('缺少材质地址'));
    if (raw.startsWith('data:')) return Promise.resolve(raw);
    const key = urlKey(raw) || raw;
    if (assetCache.has(key)) return assetCache.get(key);
    const p = new Promise((resolve, reject) => {
      assetQueue.push({ url: raw, resolve, reject });
      pumpAssetQueue();
    });
    assetCache.set(key, p);
    p.catch(() => { assetCache.delete(key); });
    return p;
  }

  function pumpAssetQueue() {
    while (assetRunning < ASSET_CONCURRENCY && assetQueue.length) {
      const job = assetQueue.shift();
      assetRunning += 1;
      const domainId = activeDomainId();
      const run = (async () => {
        try {
          if (!domainId) throw new Error('未选择域');
          const res = await window.smcl.domainContentAsset(domainId, job.url);
          if (!res || !res.ok || !res.dataUrl) throw new Error((res && res.error) || '材质加载失败');
          job.resolve(res.dataUrl);
        } catch (e) {
          job.reject(e);
        } finally {
          assetRunning -= 1;
          pumpAssetQueue();
        }
      })();
      void run;
    }
  }

  /** 按皮肤 PNG 自身布局判断 slim（纤细）还是 classic 模型，逻辑与 skinview3d 一致。 */
  async function detectSlimDataUrl(dataUrl, cacheKey) {
    const key = cacheKey || '';
    if (key && slimDetectCache.has(key)) return slimDetectCache.get(key);
    let slim = false;
    try {
      const img = await loadImageElement(dataUrl);
      if (img.height < 64) {
        slim = false;
      } else {
        const scale = img.width / 64;
        const c = document.createElement('canvas');
        c.width = Math.max(64, img.width);
        c.height = Math.round(img.height);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const anyPixel = (x, y, w, h) => {
          const data = ctx.getImageData(
            Math.round(x * scale), Math.round(y * scale),
            Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)),
          ).data;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] !== 0) return true;
          }
          return false;
        };
        // 纤细模型专属区域：右臂顶部/下部 + 左臂顶部/下部
        slim = anyPixel(50, 16, 2, 4) || anyPixel(54, 20, 2, 12)
          || anyPixel(42, 48, 2, 4) || anyPixel(46, 52, 2, 12);
      }
    } catch {}
    if (key) slimDetectCache.set(key, slim);
    return slim;
  }

  async function resolveItemSlim(item, dataUrl) {
    if (!item) return false;
    if (item.model === 'slim') return true;
    if (item.model === 'classic') return false;
    return detectSlimDataUrl(dataUrl, urlKey(item.url) || String(item.id || ''));
  }

  function getThumbShared() {
    const api = window.skinview3d;
    if (!api || !api.SkinViewer) throw new Error('skinview3d 未加载');
    if (thumbShared) return thumbShared;
    const canvas = document.createElement('canvas');
    const viewer = new api.SkinViewer({
      canvas,
      width: 240,
      height: 480,
      model: 'classic',
      autoRotate: false,
      enableRotate: false,
      enableZoom: false,
      enablePan: false,
      background: null,
      fov: 40,
      zoom: 0.9,
    });
    if (viewer.globalLight) viewer.globalLight.intensity = 2.8;
    if (viewer.cameraLight) viewer.cameraLight.intensity = 2.0;
    viewer.playerWrapper.position.y = 2.6;
    viewer.controls.target.set(0, 4, 0);
    viewer.controls.update();
    thumbShared = { canvas, viewer };
    return thumbShared;
  }

  /** 与皮肤站皮肤库一致的正面 3D 缩略图：共享一个 viewer 顺序渲染，再拷贝到卡片 canvas。 */
  function drawSkin3DCardThumb(target, dataUrl, model, shouldRender) {
    if (!window.skinview3d || !window.skinview3d.SkinViewer || !dataUrl) return Promise.resolve(false);
    const task = thumbQueue.then(async () => {
      if (shouldRender && !shouldRender()) return false;
      const { canvas, viewer } = getThumbShared();
      viewer.width = 240;
      viewer.height = 480;
      await viewer.loadSkin(dataUrl, { model });
      if (shouldRender && !shouldRender()) return false;
      viewer.autoRotate = false;
      viewer.playerWrapper.position.y = 2.6;
      viewer.playerWrapper.rotation.set(0, 0, 0);
      viewer.controls.target.set(0, 4, 0);
      viewer.controls.update();
      viewer.zoom = 0.9;
      viewer.render();
      const width = Math.max(80, Math.min(220, target.clientWidth || 160));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(width * 2 * dpr);
      if (target.width !== pixelWidth || target.height !== pixelHeight) {
        target.width = pixelWidth;
        target.height = pixelHeight;
      }
      const ctx = target.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(canvas, 0, 0, target.width, target.height);
      return true;
    });
    thumbQueue = task.catch(() => {});
    return task;
  }

  function observeTexturePreview(canvas, item) {
    previewItemMap.set(canvas, item);
    if (typeof IntersectionObserver === 'undefined') {
      drawTextureCardPreview(canvas, item);
      return;
    }
    if (!cardObserver) {
      cardObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target;
          cardObserver?.unobserve(target);
          const itemData = previewItemMap.get(target);
          if (itemData) drawTextureCardPreview(target, itemData);
        }
      }, { root: null, rootMargin: '180px' });
    }
    cardObserver.observe(canvas);
  }

  async function drawTextureCardPreview(canvas, item) {
    try {
      const dataUrl = await loadAssetUrl(item.url);
      if (!canvas.isConnected) return;
      if (item.type === 'cape') {
        await drawCape2D(canvas, dataUrl);
        return;
      }
      const slim = await resolveItemSlim(item, dataUrl);
      if (!canvas.isConnected) return;
      const model = item.model === 'slim' ? 'slim' : item.model === 'classic' ? 'classic' : (slim ? 'slim' : 'classic');
      if (supportsWebGL()) {
        try {
          const ok = await drawSkin3DCardThumb(canvas, dataUrl, model, () => canvas.isConnected);
          if (ok) return;
        } catch {}
      }
      await window.SkinView.drawDoll(canvas, dataUrl, { slim });
    } catch {
      drawPreviewPlaceholder(canvas, item.type === 'cape');
    }
  }

  async function drawCape2D(canvas, dataUrl) {
    const img = await loadImageElement(dataUrl);
    const modern = img.width >= 64;
    const sourceW = modern ? 10 : img.width;
    const sourceH = modern ? 16 : img.height;
    const unit = 10;
    canvas.width = sourceW * unit;
    canvas.height = sourceH * unit;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const sx = modern ? img.width / 64 : 1;
    ctx.drawImage(
      img,
      (modern ? 1 : 0) * sx,
      (modern ? 1 : 0) * sx,
      sourceW * sx,
      sourceH * sx,
      0,
      0,
      sourceW * unit,
      sourceH * unit,
    );
  }

  function drawPreviewPlaceholder(canvas, isCape) {
    canvas.width = isCape ? 100 : 160;
    canvas.height = isCape ? 160 : 320;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(canvas.width * 0.28, canvas.height * 0.35, canvas.width * 0.44, canvas.height * 0.3);
  }

  function placeholderSkinDataUrl() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const rect = (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    // 基础方块人：头、身体、手臂、腿（64x64 标准布局）
    rect(8, 8, 8, 8, '#e5bd95');
    rect(40, 8, 8, 8, '#7b92a6');
    rect(20, 20, 8, 12, '#7b92a6');
    rect(44, 20, 4, 12, '#7b92a6');
    rect(36, 52, 4, 12, '#7b92a6');
    rect(4, 20, 4, 12, '#394754');
    rect(20, 52, 4, 12, '#394754');
    rect(6, 10, 1, 1, '#1f2d3d');
    rect(11, 10, 1, 1, '#1f2d3d');
    return canvas.toDataURL('image/png');
  }

  async function fallbackSkinData() {
    if (state.fallbackSkinDataUrl) return state.fallbackSkinDataUrl;
    try {
      const acc = window.Store.get('account') || {};
      if (window.smcl && window.smcl.getAvatar) {
        const r = await window.smcl.getAvatar(acc.uuid || '', acc.name || '');
        if (r && r.dataUrl) state.fallbackSkinDataUrl = r.dataUrl;
      }
    } catch {}
    if (!state.fallbackSkinDataUrl) state.fallbackSkinDataUrl = placeholderSkinDataUrl();
    return state.fallbackSkinDataUrl;
  }

  function supportsWebGL() {
    try {
      if (!window.skinview3d || !window.skinview3d.SkinViewer) return false;
      const test = document.createElement('canvas');
      return Boolean(window.WebGLRenderingContext && (test.getContext('webgl') || test.getContext('experimental-webgl')));
    } catch {
      return false;
    }
  }

  function disposeViewer() {
    viewerSeq += 1;
    if (!viewer) return;
    try {
      if (viewer.ro) viewer.ro.disconnect();
      window.removeEventListener('resize', viewer.onResize);
      viewer.canvas.removeEventListener('dblclick', viewer.onDblClick);
      if (viewer.instance && viewer.instance.dispose) viewer.instance.dispose();
    } catch {}
    viewer = null;
  }

  async function mountViewer(host, previews) {
    disposeViewer();
    const seq = viewerSeq;
    const canvas = host.querySelector('.dc-stage-canvas');
    const fallbackCanvas = host.querySelector('.dc-stage-fallback');
    const loadingEl = host.querySelector('.dc-stage-loading');
    const noteEl = host.querySelector('.dc-stage-fallback-note');
    if (!canvas) return;

    let skinData = null;
    let capeData = null;
    try {
      if (previews.skin && previews.skin.url) {
        skinData = await loadAssetUrl(previews.skin.url);
      }
    } catch {}
    if (seq !== viewerSeq) return;
    if (!skinData) {
      try { skinData = await fallbackSkinData(); } catch { skinData = placeholderSkinDataUrl(); }
    }
    if (previews.cape && previews.cape.url) {
      try { capeData = await loadAssetUrl(previews.cape.url); } catch {}
    }
    if (seq !== viewerSeq) return;

    const skinModel = previews.skin && previews.skin.model;
    const model = skinModel === 'slim' ? 'slim' : skinModel === 'classic' ? 'classic' : 'auto-detect';
    const showFallback = async (message) => {
      if (seq !== viewerSeq) return;
      if (loadingEl) loadingEl.hidden = true;
      canvas.hidden = true;
      if (fallbackCanvas) {
        fallbackCanvas.hidden = false;
        try {
          if (previews.cape) await drawCape2D(fallbackCanvas, capeData || skinData);
          else {
            const slim = await resolveItemSlim(previews.skin, skinData);
            await window.SkinView.drawDoll(fallbackCanvas, skinData, { slim });
          }
        } catch {
          drawPreviewPlaceholder(fallbackCanvas, Boolean(previews.cape));
        }
      }
      if (noteEl) {
        noteEl.hidden = false;
        noteEl.textContent = message || (state.backEquipment === 'elytra'
          ? '当前环境不支持 WebGL，已切换为 2D 预览（仅显示披风）。'
          : '当前环境不支持 WebGL，已切换为 2D 预览。');
      }
    };

    if (!supportsWebGL()) {
      await showFallback();
      return;
    }
    try {
      const api = window.skinview3d;
      const width = Math.max(1, Math.round(canvas.clientWidth || 300));
      const height = Math.max(1, Math.round(canvas.clientHeight || 360));
      const instance = new api.SkinViewer({
        canvas,
        width,
        height,
        skin: skinData || undefined,
        model,
        autoRotate: false,
        enableRotate: true,
        enableZoom: true,
        enablePan: false,
        background: null,
        fov: 46,
        zoom: 0.86,
      });
      if (capeData && instance.loadCape) {
        const capeEquipment = state.backEquipment === 'elytra' ? 'elytra' : 'cape';
        Promise.resolve(instance.loadCape(capeData, { backEquipment: capeEquipment })).then(() => {
          if (!viewer || viewer.instance !== instance) return;
          try {
            if (instance.playerObject) {
              instance.playerObject.backEquipment = state.backEquipment === 'elytra' ? 'elytra' : 'cape';
            }
            instance.render();
          } catch {}
        }).catch(() => {});
      }
      instance.autoRotateSpeed = 0.42;
      if (instance.globalLight) instance.globalLight.intensity = 2.8;
      if (instance.cameraLight) instance.cameraLight.intensity = 2.0;
      instance.playerWrapper.position.y = 2.6;
      instance.controls.target.set(0, 4, 0);
      instance.controls.update();
      // 无论是否装备披风，初始与复位都朝向正面
      const initialAngle = 0;
      instance.playerWrapper.rotation.y = initialAngle;
      instance.autoRotate = true;
      instance.render();

      const resize = () => {
        if (!viewer || viewer.instance !== instance) return;
        const w = Math.max(1, Math.round(canvas.clientWidth || 300));
        const hgt = Math.max(1, Math.round(canvas.clientHeight || 360));
        try {
          if (instance.width !== w) instance.width = w;
          if (instance.height !== hgt) instance.height = hgt;
          instance.render();
        } catch {}
      };
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
      if (ro) ro.observe(canvas);
      const onResize = () => resize();
      window.addEventListener('resize', onResize);
      const onDblClick = () => resetViewer();
      canvas.addEventListener('dblclick', onDblClick);

      viewer = { instance, canvas, ro, onResize, onDblClick, initialAngle, hasCape: Boolean(capeData) };
      if (loadingEl) loadingEl.hidden = true;
      canvas.hidden = false;
      resize();
    } catch (e) {
      if (seq === viewerSeq) await showFallback();
    }
  }

  // ------------------------------------------------------------ 装备
  async function equipTexture(item) {
    if (!item) return;
    if (isCurrentTexture(item)) {
      window.Toast.info(item.type === 'cape' ? '当前已在使用这件披风' : '当前已在使用这款皮肤');
      return;
    }
    if (state.busyEquip) return;
    const loggedIn = Boolean(state.context && state.context.loggedIn);
    if (!loggedIn) {
      if (window.DomainContext && window.DomainContext.needsLogin && window.DomainContext.needsLogin()) {
        await window.DomainContext.promptLogin();
      } else {
        window.Toast.info('请先登录当前域账号');
      }
      return;
    }
    const domain = currentDomain();
    if (!domain) return;
    const textureId = Number(item.id);
    if (!Number.isFinite(textureId) || textureId <= 0) {
      window.Toast.warn('该材质尚未同步到皮肤站，暂时无法装备');
      return;
    }
    state.busyEquip = keyOf(item);
    paint();
    try {
      const role = selectedRole();
      const playerId = role ? role.id : 0;
      const res = await window.smcl.domainContentEquip(domain.id, textureId, item.type === 'cape' ? 'cape' : 'skin', playerId);
      if (!res || !res.ok) {
        const msg = maskError((res && res.error) || '装备失败');
        if (res && (res.status === 401 || res.status === 403 || /登录|权限|角色/.test(msg))) {
          window.Toast.error(`装备失败：${msg}（可前往皮肤站衣柜操作）`, 6000);
        } else {
          window.Toast.error(`装备失败：${msg}`);
        }
        state.busyEquip = '';
        if (rootEl && rootEl.isConnected) paint();
        return;
      }
      const kindLabel = item.type === 'cape' ? '披风' : '皮肤';
      window.Toast.success(role && role.name ? `已为 ${role.name} 更换${kindLabel}` : `已更换${kindLabel}`);
      try { window.smcl.getAvatar('', '', '', true).catch(() => {}); } catch {}
      state.selectedKey = keyOf(item);
      state.busyEquip = '';
      await loadWardrobe(true);
    } catch (e) {
      window.Toast.error(`装备失败：${errText(e)}`);
      state.busyEquip = '';
      if (rootEl && rootEl.isConnected) paint();
    }
  }

  // ------------------------------------------------------------ 生命周期
  function ensureDomainState() {
    const domain = currentDomain();
    const id = domain ? domain.id : '';
    if (state.domainId === id) return domain;
    disposeViewer();
    const keepTab = state.tab;
    state = freshState(keepTab);
    state.domainId = id;
    bindingSeq += 1;
    bindingLoading = false;
    return domain;
  }

  function maybeLoad() {
    if (!rootEl) return;
    if (state.tab === 'activities') {
      if (!state.activityLoading && !state.activityLoaded) loadActivities();
      else if (!state.binding.loaded) loadBindingInfo();
    } else {
      if (!state.binding.loaded) loadBindingInfo();
      if (state.tab === 'wardrobe' && !state.wardrobeLoading && !state.wardrobeLoaded) loadWardrobe();
    }
  }

  function render(root) {
    rootEl = root || rootEl || document.querySelector('.view[data-view="domaincontent"]');
    if (rootEl) rootEl.classList.add('domain-content-page');
    ensureDomainState();
    if (!currentDomain()) {
      paint();
      return;
    }
    paint();
    maybeLoad();
  }

  function mountViewerIfNeeded() {
    if (!rootEl || state.tab !== 'wardrobe' || !state.wardrobeLoaded) return;
    if (viewer || stageMounting) return;
    if (!rootEl.classList.contains('active')) return;
    const slot = rootEl.querySelector('#dcStageSlot');
    if (slot) mountStagePreview(slot);
  }

  function onShow() {
    if (!rootEl) return;
    ensureDomainState();
    maybeLoad();
    mountViewerIfNeeded();
  }

  function onEnter() {
    if (!rootEl) return;
    ensureDomainState();
    if (state.tab === 'servers') {
      if (!state.binding.loaded) loadBindingInfo();
      if (window.Pages.servers && window.Pages.servers.onEnter) window.Pages.servers.onEnter();
      return;
    }
    maybeLoad();
    mountViewerIfNeeded();
  }

  function onHide() {
    disposeViewer();
  }

  function onReclick() {
    if (state.tab === 'servers') {
      if (window.Pages.servers && window.Pages.servers.onReclick) window.Pages.servers.onReclick();
    } else if (state.tab === 'activities') loadActivities(true);
    else loadWardrobe(true);
  }

  /** 供路由/外部入口切换内页标签；applyNow 时若页面已渲染则立即重绘当前页 */
  function setTab(tab, applyNow = false) {
    if (!['servers', 'activities', 'wardrobe'].includes(tab)) return;
    state.tab = normalizeTab(tab);
    try { localStorage.setItem(STORAGE_TAB_KEY, state.tab); } catch {}
    if (!applyNow || !rootEl || !rootEl.isConnected || !currentDomain()) return;
    paint();
    if (state.tab === 'servers') {
      if (!state.binding.loaded) loadBindingInfo();
      if (window.DomainContext && window.DomainContext.ensureFresh) window.DomainContext.ensureFresh(15000).catch(() => {});
    } else if (state.tab === 'wardrobe') {
      if (!state.binding.loaded) loadBindingInfo();
      loadWardrobe();
    } else loadActivities();
  }

  window.Pages = window.Pages || {};
  window.Pages.domaincontent = {
    render,
    onShow,
    onEnter,
    onHide,
    onReclick,
    setTab,
  };
})();
