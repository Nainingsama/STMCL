'use strict';
/**
 * 资源下载（PCL 风格）：搜索列表页 + 资源详情页。
 * 支持 Modrinth / CurseForge，中文搜索不改写输入，中文标题/简介/分类，
 * 版本列表直接在详情页展示，安装前可选择前置依赖（Fabric API 自动附带）。
 */
(function () {
  const { h, fmtNum, fmtDate, fmtRelative, fmtSize } = window.Dom;

  const TYPE_LABEL = { mod: 'Mod', shader: '光影包', resourcepack: '资源包', datapack: '数据包', modpack: '整合包' };
  const FORCED_LABEL = { mod: 'Mod', shader: '光影包', resourcepack: '资源包', datapack: '数据包', modpack: '整合包' };
  const LOADER_LABEL = { forge: 'Forge', neoforge: 'NeoForge', fabric: 'Fabric', quilt: 'Quilt' };
  const LOADER_ORDER = ['', 'forge', 'neoforge', 'fabric', 'quilt'];
  const COMMON_MC = [
    '1.21.4', '1.21.3', '1.21.2', '1.21.1', '1.21', '1.20.6', '1.20.4', '1.20.2', '1.20.1',
    '1.20', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2', '1.8.9', '1.7.10',
  ];
  const PAGE_SIZE = 24;

  const CATEGORY_ZH = {
    adventure: '冒险', cursed: '诅咒', decoration: '装饰', economy: '经济', equipment: '装备',
    food: '食物', 'game-mechanics': '游戏机制', library: '前置库', magic: '魔法',
    management: '管理', minigame: '小游戏', mobs: '生物', optimization: '优化', social: '社交',
    storage: '存储', technology: '科技', transportation: '交通', utility: '实用',
    worldgen: '世界生成', shaders: '光影', resourcepacks: '材质包', mods: '模组',
    blocks: '方块', items: '物品', entities: '实体', gui: '界面', models: '模型',
    audio: '音效', fonts: '字体', tweaks: '微调', colorful: '彩色', simplistic: '简约',
    realistic: '写实', themed: '主题', cartoon: '卡通', lighting: '光照', bloom: '泛光',
    'vanilla-like': '原版风格', 'api and library': '前置与库', armor: '盔甲', tools: '工具',
    'food and drink': '食物与饮品', 'world gen': '世界生成', 'player transport': '玩家交通',
    cosmetic: '外观', misc: '杂项', performance: '性能', 'adventure and rpg': '冒险与 RPG',
    'server utility': '服务器实用', 'map and information': '地图与信息', redstone: '红石',
    energy: '能源', genetics: '基因', science: '科学', create: '机械动力',
  };

  const locCache = new Map(); // title -> { zh, desc }
  const locPending = new Set();
  const projectInfoCache = new Map();
  const projectInfoPending = new Map();
  const prefetchedPages = new Set();

  let rootEl = null;
  let searchInput = null;
  let hintEl = null;
  let resultsHost = null;
  let detailBodyHost = null;
  let detailTitleEl = null;
  let detailDescEl = null;
  let listScrollTop = 0;
  let searchComposing = false;
  let searchSeq = 0;
  let autoLoaded = false;
  let refreshListInstances = null;
  let filters = { instance: '', instanceDir: '', gameVersion: '', loader: '' };

  const state = {
    source: 'all',
    type: 'mod',
    query: '',
    hits: [],
    total: 0,
    page: 1,
    loading: false,
    error: '',
    aliasNote: '',
    resultSources: [],
    hasSearched: false,
    view: 'list',
    detail: null,
  };

  function categoryZh(name) {
    const raw = String(name || '').trim();
    return CATEGORY_ZH[raw.toLowerCase()] || raw;
  }

  function errorMsg(e) {
    return String((e && e.message) || e || '未知错误')
      .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
      .replace(/^Error:\s*/, '');
  }

  function cfDomain() {
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    if (!domain || domain.personal) return null;
    const cf = (domain.manifest || {}).curseforge;
    if (!cf || !cf.relayUrl) return null;
    return { domain, configured: Boolean(cf.configured) };
  }

  function scrollParent() {
    if (!rootEl) return null;
    return rootEl.closest('.dlc-main') || document.getElementById('main') || document.documentElement;
  }

  function setScrollTop(value) {
    const scroller = scrollParent();
    if (!scroller) return;
    scroller.scrollTop = value || 0;
    if (window.requestAnimationFrame) {
      requestAnimationFrame(() => {
        if (scroller.isConnected) scroller.scrollTop = value || 0;
      });
    }
  }

  function locOf(title) {
    return locCache.get(String(title || ''));
  }

  function zhTitleOf(hit) {
    const loc = locOf(hit && hit.title);
    if (loc && loc.zh) return loc.zh;
    return (hit && hit.titleZh) || '';
  }

  function descOf(hit) {
    const loc = locOf(hit && hit.title);
    if (loc && loc.desc) return loc.desc;
    return (hit && hit.descriptionZh) || (hit && hit.description) || '';
  }

  function hitSource(hit, fallback) {
    const value = (hit && (hit.source || hit.__src)) || fallback;
    return value === 'curseforge' ? 'curseforge' : 'modrinth';
  }

  function tagHits(hits, fallbackSource) {
    return (hits || []).map((hit) => {
      const source = hitSource(hit, fallbackSource === 'all' ? 'modrinth' : fallbackSource);
      return { ...hit, source, __src: source };
    });
  }

  function resultSourcesOf(result, fallbackSource, hits) {
    if (result && Array.isArray(result.sources) && result.sources.length) return result.sources;
    const set = [];
    for (const hit of hits || []) {
      const source = hit && (hit.source || hit.__src);
      if (source && !set.includes(source)) set.push(source);
    }
    if (set.length) return set;
    return [fallbackSource === 'curseforge' ? 'curseforge' : 'modrinth'];
  }

  function isFabricApiDependency(dep) {
    if (!dep) return false;
    const id = String(dep.projectId || dep.id || '');
    if (id === 'P7dR8mSH' || id === '306612') return true;
    const title = String(dep.title || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
    const slug = String(dep.slug || '').trim().toLowerCase();
    return slug === 'fabric-api' || title === 'fabric api';
  }

  function openExternal(url) {
    if (!url || !window.smcl || typeof window.smcl.openUrl !== 'function') return;
    try {
      const pending = window.smcl.openUrl(url);
      if (pending && typeof pending.catch === 'function') {
        pending.catch((e) => {
          if (window.Toast) window.Toast.error(errorMsg(e).replace(/^.*链接不在允许范围内.*$/, '无法打开外部链接'));
        });
      }
    } catch (e) {
      if (window.Toast) window.Toast.error(errorMsg(e));
    }
  }

  function sourcePageUrl(hit, source) {
    const key = String((hit && (hit.slug || hit.id)) || '').trim();
    if (!key) return '';
    if (source === 'curseforge') {
      const paths = { mod: 'mc-mods', modpack: 'modpacks', resourcepack: 'texture-packs', shader: 'shaders', datapack: 'mc-mods' };
      return `https://www.curseforge.com/minecraft/${paths[state.type] || 'mc-mods'}/${encodeURIComponent(key)}`;
    }
    const paths = { mod: 'mod', modpack: 'modpack', resourcepack: 'resourcepack', shader: 'shader', datapack: 'datapack' };
    return `https://modrinth.com/${paths[state.type] || 'mod'}/${encodeURIComponent(key)}`;
  }

  function stripTitleAlias(title) {
    let s = String(title || '').trim();
    for (let i = 0; i < 2; i += 1) {
      const next = s.replace(/\s*[（(\[][^()\[\]（）]{1,32}[)）\]]\s*$/, '').trim();
      if (!next || next === s) break;
      s = next;
    }
    return s || String(title || '').trim();
  }

  function mcmodPageUrl(hit) {
    const loc = locOf(hit && hit.title);
    const mcmodId = (loc && loc.mcmodId) || (hit && hit.mcmodId) || '';
    if (mcmodId) return `https://www.mcmod.cn/class/${mcmodId}.html`;
    const q = zhTitleOf(hit) || stripTitleAlias(hit && hit.title) || '';
    return q ? `https://search.mcmod.cn/s?key=${encodeURIComponent(q)}` : 'https://www.mcmod.cn/';
  }

  function fillTitleEl(el, hit) {
    if (!el || !hit) return;
    window.Dom.clear(el);
    const zh = zhTitleOf(hit);
    if (zh && zh.toLowerCase() !== String(hit.title || '').toLowerCase()) {
      el.append(zh, h('span.pcl-res-orig', null, hit.title));
      el.title = `${zh} (${hit.title})`;
    } else {
      el.append(hit.title || '');
      el.title = hit.title || '';
    }
  }

  function makeTitleNode(hit, className) {
    const el = h('div' + (className ? '.' + className : ''));
    fillTitleEl(el, hit);
    return el;
  }

  function refreshLocalizedNodes() {
    if (!rootEl) return;
    rootEl.querySelectorAll('[data-loc-title]').forEach((el) => {
      const title = el.dataset.locTitle;
      if (title) fillTitleEl(el, { title });
    });
    rootEl.querySelectorAll('[data-loc-desc]').forEach((el) => {
      const title = el.dataset.locDesc;
      const loc = locOf(title);
      if (loc && loc.desc) el.textContent = loc.desc;
      else if (el.dataset.origDesc) el.textContent = el.dataset.origDesc;
    });
  }

  function projectInfoKey(source, projectId) {
    return `${source || 'modrinth'}:${projectId}`;
  }

  function getProjectInfo(source, projectId) {
    return projectInfoCache.get(projectInfoKey(source, projectId)) || null;
  }

  function loadProjectInfo(source, projectId) {
    const key = projectInfoKey(source, projectId);
    if (projectInfoCache.has(key)) return Promise.resolve(projectInfoCache.get(key));
    if (projectInfoPending.has(key)) return projectInfoPending.get(key);
    if (!window.smcl || typeof window.smcl.contentProjectMeta !== 'function') return Promise.resolve(null);
    const pending = Promise.resolve(window.smcl.contentProjectMeta({ source, projectId }))
      .then((info) => {
        if (!info) return null;
        const normalized = {
          ...info,
          id: String(info.id || projectId),
          source: info.source || source,
          title: info.title || String(projectId),
        };
        if (normalized.localized || normalized.titleZh || normalized.mcmodId) {
          locCache.set(normalized.title, {
            zh: normalized.titleZh || '',
            desc: normalized.descriptionZh || '',
            mcmodId: String(normalized.mcmodId || ''),
          });
        }
        projectInfoCache.set(key, normalized);
        return normalized;
      })
      .catch(() => null)
      .finally(() => projectInfoPending.delete(key));
    projectInfoPending.set(key, pending);
    return pending;
  }

  function absorbHitLocalization(hits) {
    for (const hit of hits || []) {
      if (!hit || !hit.title) continue;
      if (hit.localized === false) continue;
      const hasFields = hit.localized === true
        || Object.prototype.hasOwnProperty.call(hit, 'titleZh')
        || Object.prototype.hasOwnProperty.call(hit, 'mcmodId');
      if (!hasFields) continue;
      locCache.set(hit.title, {
        zh: hit.titleZh || '',
        desc: hit.descriptionZh || '',
        mcmodId: String(hit.mcmodId || ''),
      });
    }
  }

  function requestLocalization(hits, opts = {}) {
    if (!window.smcl || typeof window.smcl.contentLocalize !== 'function') return;
    const fast = Boolean(opts && opts.fast);
    const titles = [];
    for (const hit of hits || []) {
      const title = hit && hit.title;
      if (!title || /^\d+$/.test(String(title)) || locCache.has(title) || locPending.has(title)) continue;
      locPending.add(title);
      titles.push(title);
      if (titles.length >= 24) break;
    }
    if (!titles.length) return;
    Promise.resolve(window.smcl.contentLocalize(fast ? { titles, fast: true } : { titles })).then((map) => {
      for (const title of titles) {
        locPending.delete(title);
        const item = map && map[title];
        locCache.set(title, item
          ? { zh: item.zh || '', desc: item.desc || '', mcmodId: String(item.mcmodId || '') }
          : { zh: '', desc: '', mcmodId: '' });
      }
      refreshLocalizedNodes();
      if (state.view === 'list') {
        if (!state.loading && resultsHost) {
          const scroller = scrollParent();
          const top = scroller ? scroller.scrollTop : 0;
          drawResults();
          if (scroller) scroller.scrollTop = top;
        }
      } else if (state.view === 'detail' && state.detail) {
        if (detailTitleEl) fillTitleEl(detailTitleEl, state.detail.hit);
        if (detailDescEl) detailDescEl.textContent = descOf(state.detail.hit) || '暂无简介';
      }
    }).catch(() => {
      for (const title of titles) locPending.delete(title);
    });
  }

  function currentScrollerToTop() {
    const scroller = scrollParent();
    if (scroller) scroller.scrollTop = 0;
  }

  // ------------------------------------------------------------------ 列表页

  function versionChoices() {
    const set = new Set(COMMON_MC);
    const installed = window.Store.get('installed') || [];
    for (const v of installed) {
      if (v && v.mcVersion) set.add(String(v.mcVersion));
    }
    const latest = window.Store.get('latestRelease');
    if (latest) set.add(String(latest));
    if (filters.gameVersion) set.add(String(filters.gameVersion));
    return [...set].filter(Boolean).sort((a, b) => b.localeCompare(a, 'zh-CN', { numeric: true }));
  }

  function fillInstanceOptions(sel) {
    if (!sel) return;
    window.Dom.clear(sel);
    const installed = window.Store.get('installed') || [];
    sel.append(h('option', { value: '' }, '不按实例筛选'));
    if (!installed.length) {
      sel.append(h('option', { value: '', disabled: true }, '（暂无实例）'));
    }
    for (const v of installed) {
      sel.append(h('option', {
        value: v.id,
        dataset: { dir: v.dir || '', mc: v.mcVersion || '', loader: v.loader || '' },
      }, `${v.displayName || v.id}${v.mcVersion ? ' · ' + v.mcVersion : ''}${v.loader ? ' · ' + v.loader : ''}`));
    }
    if (filters.instance && !installed.some((v) => v.id === filters.instance)) {
      filters.instance = '';
      filters.instanceDir = '';
    }
    sel.value = filters.instance || '';
  }

  function ensureVersionOption(sel, version) {
    if (!sel || !version) return;
    if ([...sel.options].some((o) => o.value === version)) return;
    sel.append(h('option', { value: version }, version));
  }

  function renderListPage(opts = {}) {
    state.view = 'list';
    state.detail = null;
    detailBodyHost = null;
    detailTitleEl = null;
    detailDescEl = null;
    window.Dom.clear(rootEl);

    const isModpack = state.type === 'modpack';
    const isDatapack = state.type === 'datapack';
    const isMod = state.type === 'mod';
    const scheduleQuery = window.Dom.debounce((value) => {
      if (!searchInput || !searchInput.isConnected) return;
      const q = String(value || '').trim();
      if (q === state.query) return;
      state.query = q;
      state.page = 1;
      doSearch(1);
    }, 380);

    searchInput = h('input.input.pcl-search-input', {
      type: 'search',
      placeholder: isModpack
        ? '搜索整合包名称或关键词（支持中文，回车搜索）'
        : isDatapack
          ? '搜索数据包名称或关键词（支持中文，回车搜索）'
          : `搜索${FORCED_LABEL[state.type] || '资源'}名称或关键词（支持中文，回车搜索）`,
      value: state.query,
      autocomplete: 'off',
      oncompositionstart: () => { searchComposing = true; },
      oncompositionend: (e) => {
        searchComposing = false;
        scheduleQuery(e.target.value);
      },
      oninput: (e) => {
        if (searchComposing || e.isComposing) return;
        scheduleQuery(e.target.value);
      },
      onkeydown: (e) => {
        if (e.isComposing || searchComposing) return;
        if (e.key === 'Enter') {
          const q = e.target.value.trim();
          if (q === state.query && state.hasSearched) { state.page = 1; doSearch(1); return; }
          state.query = q;
          state.page = 1;
          doSearch(1);
        }
      },
    });

    const sourceSeg = h('div.seg.pcl-source-seg');
    const sourceOptions = isDatapack
      ? [['modrinth', 'Modrinth']]
      : [['all', '全部'], ['modrinth', 'Modrinth'], ['curseforge', 'CurseForge']];
    if (state.type === 'datapack') state.source = 'modrinth';
    for (const [value, label] of sourceOptions) {
      const btn = h('button.seg-item' + (state.source === value ? '.active' : ''), {
        type: 'button',
        onclick: () => {
          if (state.source === value) return;
          state.source = value;
          state.aliasNote = '';
          sourceSeg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === btn));
          state.page = 1;
          updateFiltersHint();
          doSearch(1);
        },
      }, label);
      sourceSeg.append(btn);
    }

    const versionSel = h('select.select.pcl-filter-select', {
      onchange: () => {
        filters.gameVersion = versionSel.value || '';
        if (filters.instance) {
          filters.instance = '';
          filters.instanceDir = '';
          if (instanceSel) instanceSel.value = '';
        }
        state.page = 1;
        updateFiltersHint();
        doSearch(1);
      },
    });
    versionSel.append(h('option', { value: '' }, '全部游戏版本'));
    for (const v of versionChoices()) versionSel.append(h('option', { value: v }, v));
    versionSel.value = filters.gameVersion || '';

    const loaderSel = isMod ? h('select.select.pcl-filter-select', {
      onchange: () => {
        filters.loader = loaderSel.value || '';
        if (filters.instance) {
          filters.instance = '';
          filters.instanceDir = '';
          if (instanceSel) instanceSel.value = '';
        }
        state.page = 1;
        updateFiltersHint();
        doSearch(1);
      },
    }) : null;
    if (loaderSel) {
      loaderSel.append(h('option', { value: '' }, '全部加载器'));
      for (const key of LOADER_ORDER.slice(1)) loaderSel.append(h('option', { value: key }, LOADER_LABEL[key]));
      loaderSel.value = filters.loader || '';
    }

    const instanceSel = !isModpack ? h('select.select.pcl-filter-select', {
      onchange: () => {
        const val = instanceSel.value || '';
        filters.instance = val;
        const opt = instanceSel.selectedOptions[0];
        filters.instanceDir = val && opt ? (opt.dataset.dir || '') : '';
        if (val && opt) {
          const mc = opt.dataset.mc || '';
          if (mc) {
            filters.gameVersion = mc;
            ensureVersionOption(versionSel, mc);
            versionSel.value = mc;
          }
          if (isMod) {
            const loader = String(opt.dataset.loader || '').toLowerCase();
            filters.loader = (loader === '原版' || loader === 'vanilla') ? '' : (LOADER_LABEL[loader] ? loader : '');
            if (loaderSel) loaderSel.value = filters.loader;
          }
        }
        state.page = 1;
        updateFiltersHint();
        doSearch(1);
      },
    }) : null;
    if (instanceSel) fillInstanceOptions(instanceSel);

    refreshListInstances = () => fillInstanceOptions(instanceSel);
    const resetFilters = () => {
      filters = { instance: '', instanceDir: '', gameVersion: '', loader: '' };
      versionSel.value = '';
      if (loaderSel) loaderSel.value = '';
      if (instanceSel) instanceSel.value = '';
      state.page = 1;
      updateFiltersHint();
      doSearch(1);
    };

    const filterControl = (label, control) => h('label.pcl-filter', null,
      h('span.pcl-filter-label', null, label),
      control,
    );

    hintEl = h('div.pcl-res-hint');
    resultsHost = h('div.pcl-res-results');

    rootEl.append(
      h('div.pcl-res-page', null,
        h('div.pcl-res-searchbar', null,
          h('div.pcl-search-wrap', null,
            h('span.pcl-search-ico', null, '⌕'),
            searchInput,
          ),
          sourceSeg,
        ),
        h('div.pcl-res-filters', null,
          filterControl('游戏版本', versionSel),
          loaderSel ? filterControl('加载器', loaderSel) : null,
          instanceSel ? filterControl('按实例筛选', instanceSel) : null,
          h('span.spacer'),
          h('button.btn.btn-ghost.btn-xs.pressable', { type: 'button', onclick: resetFilters, title: '清空筛选条件' }, '重置筛选'),
        ),
        hintEl,
        resultsHost,
      ),
    );

    updateFiltersHint();
    if (!state.hasSearched) {
      if (!autoLoaded) {
        autoLoaded = true;
        doSearch(1);
      }
    } else {
      drawResults();
    }
  }

  function updateFiltersHint() {
    if (!hintEl) return;
    let text = '';
    if (state.type === 'modpack') {
      text = `在线搜索 Modrinth / CurseForge 整合包，下载后自动创建实例${filters.gameVersion ? ' · 游戏版本 ' + filters.gameVersion : ''}`;
    } else if (state.type === 'datapack') {
      text = `按 ${filters.gameVersion || '全部'} 游戏版本搜索 Modrinth 数据包（安装时选择目标实例）`;
    } else {
      const parts = [];
      if (filters.instance) parts.push(`实例「${filters.instance}」`);
      if (filters.gameVersion) parts.push(`版本 ${filters.gameVersion}`);
      if (filters.loader) parts.push(LOADER_LABEL[filters.loader] || filters.loader);
      if (parts.length) {
        text = `按 ${parts.join(' · ')} 筛选（安装时再选择目标实例）`;
      } else if (state.source === 'all' && !window.Store.get('cfReady')) {
        text = '当前域 CurseForge 未配置，将只搜索 Modrinth（仍会合并全部可用来源）';
      } else if (state.source === 'curseforge' && !window.Store.get('cfReady')) {
        const cf = cfDomain();
        text = cf
          ? '当前域尚未配置 CurseForge API Key，请联系域管理员'
          : 'CurseForge 未启用（请在设置里填写 API Key）';
      } else {
        text = '未限定版本与加载器，显示热门内容（安装时再选择目标实例）';
      }
    }
    if (state.aliasNote) text = `✓ ${state.aliasNote}${text ? ' · ' + text : ''}`;
    hintEl.textContent = text;
  }

  function prefetchNextPage(payload, total) {
    if (!window.smcl || typeof window.smcl.contentSearch !== 'function') return;
    const offset = Math.max(0, Number(payload && payload.offset) || 0);
    const nextOffset = offset + PAGE_SIZE;
    if (!Number(total) || total <= nextOffset) return;
    const key = [
      payload.source, payload.type, String(payload.query || ''),
      payload.gameVersion || '', payload.loader || '', nextOffset,
    ].join('\u0000');
    if (prefetchedPages.has(key)) return;
    if (prefetchedPages.size > 200) prefetchedPages.clear();
    prefetchedPages.add(key);
    const nextPayload = { ...payload, offset: nextOffset, __noAutoPrefetch: true };
    setTimeout(() => {
      Promise.resolve(window.smcl.contentSearch(nextPayload)).catch(() => {
        prefetchedPages.delete(key);
      });
    }, 0);
  }

  async function doSearch(pageNum = 1) {
    if (!rootEl || state.view !== 'list') return;
    state.page = Math.max(1, pageNum);
    const mySeq = ++searchSeq;
    state.loading = true;
    state.error = '';
    state.aliasNote = '';
    updateFiltersHint();
    let showingCache = false;
    try {
      const source = state.source;
      if (source === 'curseforge') {
        const cf = cfDomain();
        if (!window.Store.get('cfReady')) {
          throw new Error(cf
            ? '当前域尚未配置 CurseForge API Key，请联系域管理员'
            : 'CurseForge 未启用：请在设置里填写 API Key');
        }
      }
      const offset = (state.page - 1) * PAGE_SIZE;
      const payload = {
        source,
        type: state.type,
        query: state.query,
        gameVersion: filters.gameVersion || '',
        loader: filters.loader || '',
        limit: PAGE_SIZE,
        offset,
      };
      const cached = window.smcl.contentSearchCached
        ? await window.smcl.contentSearchCached(payload).catch(() => null)
        : null;
      if (mySeq !== searchSeq) return;
      if (cached && Array.isArray(cached.hits) && cached.hits.length) {
        state.hits = tagHits(cached.hits, source);
        state.resultSources = resultSourcesOf(cached, source, state.hits);
        absorbHitLocalization(state.hits);
        state.total = cached.total || 0;
        state.aliasNote = cached.aliasNote || '';
        state.loading = false;
        state.hasSearched = true;
        drawResults();
        updateFiltersHint();
        showingCache = true;
        if (!cached.__stale) {
          prefetchNextPage(payload, state.total);
          return;
        }
        if (hintEl) hintEl.textContent = (state.aliasNote ? '✓ ' + state.aliasNote + ' · ' : '') + '已显示缓存，正在后台刷新…';
      } else {
        drawResults();
      }
      const first = await window.smcl.contentSearch(payload);
      if (mySeq !== searchSeq) return;
      state.hits = tagHits((first && first.hits) || [], source);
      state.resultSources = resultSourcesOf(first, source, state.hits);
      absorbHitLocalization(state.hits);
      state.total = (first && first.total) || 0;
      state.aliasNote = (first && first.aliasNote) || '';
      state.loading = false;
      state.error = '';
      state.hasSearched = true;
      drawResults();
      updateFiltersHint();
      prefetchNextPage(payload, state.total);
    } catch (e) {
      if (mySeq !== searchSeq) return;
      state.loading = false;
      if (showingCache) {
        if (hintEl) hintEl.textContent = (state.aliasNote ? '✓ ' + state.aliasNote + ' · ' : '') + '刷新失败，当前显示缓存结果';
        return;
      }
      state.error = errorMsg(e);
      drawResults();
    } finally {
      if (mySeq === searchSeq) state.loading = false;
    }
  }

  function drawResults() {
    if (!resultsHost) return;
    window.Dom.clear(resultsHost);
    if (state.loading) {
      for (let i = 0; i < 5; i += 1) {
        resultsHost.append(h('div.card.pcl-res-skel', null,
          h('div.skeleton.pcl-skel-icon'),
          h('div.grow', { style: { minWidth: 0 } },
            h('div.skeleton.pcl-skel-line', { style: { width: '42%' } }),
            h('div.skeleton.pcl-skel-line', { style: { width: '86%', marginTop: '8px' } }),
            h('div.skeleton.pcl-skel-line', { style: { width: '64%', marginTop: '6px' } }),
          ),
        ));
      }
      return;
    }
    if (state.error) {
      drawSearchError();
      return;
    }
    if (!state.hits.length) {
      resultsHost.append(h('div.empty', null,
        h('div.empty-icon', null, '🔍'),
        state.query ? `没有找到「${state.query}」相关资源，试试更短的词或换英文名` : '没有找到相关资源',
      ));
      return;
    }
    const nameOf = (source) => source === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const sourceLabel = state.source === 'all'
      ? ((state.resultSources || []).length ? state.resultSources.map(nameOf).join(' + ') : 'Modrinth + CurseForge')
      : nameOf(state.source);
    const summary = h('div.pcl-res-summary', null,
      h('span', null, state.query ? `「${state.query}」的搜索结果` : '热门资源'),
      h('span.faint', null, `共 ${state.total} 个 · 来源 ${sourceLabel}`),
    );
    const list = h('div.pcl-res-list');
    for (const hit of state.hits) {
      list.append(hitRow(hit, hitSource(hit, state.source)));
    }
    resultsHost.append(summary, list);
    const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
    if (totalPages > 1) {
      resultsHost.append(h('div.pcl-pager', null,
        h('button.btn.btn-sm.pressable', {
          type: 'button',
          disabled: state.page <= 1 ? true : null,
          onclick: () => { doSearch(1); currentScrollerToTop(); },
        }, '« 回到第一页'),
        h('button.btn.btn-sm.pressable', {
          type: 'button',
          disabled: state.page <= 1 ? true : null,
          onclick: () => { doSearch(state.page - 1); currentScrollerToTop(); },
        }, '‹ 上一页'),
        h('span.faint.tnum', null, `第 ${state.page} / ${totalPages} 页 · 共 ${state.total} 个`),
        h('button.btn.btn-sm.pressable', {
          type: 'button',
          disabled: state.page >= totalPages ? true : null,
          onclick: () => { doSearch(state.page + 1); currentScrollerToTop(); },
        }, '下一页 ›'),
      ));
    }
    requestLocalization(state.hits, { fast: true });
  }

  function drawSearchError() {
    const msg = state.error || '搜索失败';
    if (state.source !== 'all' && /API Key|未启用|尚未配置/i.test(msg)) {
      const cf = cfDomain();
      resultsHost.append(h('div.empty', { style: { gap: '10px' } },
        h('div.empty-icon', null, '🔑'),
        h('div', null, cf ? '当前域 CurseForge 不可用' : 'CurseForge 需要 API Key 才能搜索'),
        cf
          ? h('div.faint', null, msg)
          : h('div.row', { style: { justifyContent: 'center', marginTop: '4px' } },
            h('button.btn.btn-primary.btn-sm.pressable', {
              type: 'button',
              onclick: () => {
                window.app.goto('settings');
                if (window.Pages.settings && window.Pages.settings.focusCfKey) window.Pages.settings.focusCfKey();
              },
            }, '前往设置填写'),
            h('button.btn.btn-ghost.btn-sm.pressable', {
              type: 'button',
              onclick: () => window.smcl.openUrl('https://console.curseforge.com/').catch(() => {}),
            }, '申请 API Key ↗'),
          ),
      ));
      return;
    }
    resultsHost.append(h('div.empty', null,
      h('div.empty-icon', null, '📡'),
      h('div', null, msg),
      h('div.row', { style: { justifyContent: 'center', marginTop: '8px' } },
        h('button.btn.btn-primary.btn-sm.pressable', { type: 'button', onclick: () => doSearch(state.page) }, '重试'),
      ),
    ));
  }

  function hitRow(hit, source) {
    const icon = h('div.pcl-res-icon');
    if (hit.iconUrl) {
      const img = h('img', {
        src: hit.iconUrl,
        alt: '',
        loading: 'lazy',
        onerror: () => { img.style.display = 'none'; },
      });
      icon.append(img);
    } else {
      icon.append(h('span.pcl-res-icon-letter', null, String(hit.title || '?').trim().slice(0, 1).toUpperCase()));
    }
    const titleEl = makeTitleNode(hit, 'pcl-res-name');
    const descEl = h('div.pcl-res-desc', { title: hit.description || '' }, descOf(hit) || '暂无简介');
    const badges = (hit.categories || []).slice(0, 3).map((c) => h('span.badge', { title: c }, categoryZh(c)));
    const versions = (hit.versions || []).slice(-2).reverse();
    const updatedMs = Date.parse(hit.dateModified || '');
    return h('div.card.hoverable.pcl-res-item', {
      role: 'button',
      tabindex: '0',
      onclick: () => showDetail(hit, source),
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          showDetail(hit, source);
        }
      },
    },
      icon,
      h('div.pcl-res-main', null,
        h('div.pcl-res-titleline', null,
          titleEl,
          h('span.badge.' + (source === 'curseforge' ? 'badge-orange' : 'badge-green'), null, source === 'curseforge' ? 'CurseForge' : 'Modrinth'),
        ),
        descEl,
        h('div.pcl-res-tags', null,
          h('span.pcl-res-author', null, `by ${hit.author || '未知作者'}`),
          badges,
          versions.map((v) => h('span.badge.badge-blue', null, v)),
        ),
      ),
      h('div.pcl-res-side', null,
        h('div.pcl-res-stat', null, h('span', null, '下载'), h('strong.tnum', null, fmtNum(hit.downloads))),
        h('div.pcl-res-updated', null, Number.isFinite(updatedMs) ? `更新 ${fmtDate(updatedMs)}` : ''),
        h('span.pcl-res-arrow', { 'aria-hidden': 'true' }, '›'),
      ),
    );
  }

  // ------------------------------------------------------------------ 详情页

  function showDetail(hit, source) {
    if (!hit) return;
    const scroller = scrollParent();
    if (scroller) listScrollTop = scroller.scrollTop;
    state.view = 'detail';
    state.detail = {
      hit,
      source: source || hitSource(hit, state.source === 'all' ? 'modrinth' : state.source),
      meta: null,
      versions: [],
      loadedCount: 0,
      knownGv: new Set(),
      series: 'all',
      openKey: '',
      groupShown: new Map(),
      groupLoading: new Set(),
      groupLoaded: new Set(),
      groupHasMore: new Map(),
      groupErrors: new Map(),
      loading: true,
      loadingMore: false,
      error: '',
      hasMore: false,
      seq: 0,
    };
    requestLocalization([hit]);
    renderDetailPage();
    fetchDetailVersions({ reset: true });
  }

  function backToList() {
    state.view = 'list';
    state.detail = null;
    renderListPage();
    setScrollTop(listScrollTop);
  }

  function renderDetailPage() {
    const d = state.detail;
    if (!d) return renderListPage();
    window.Dom.clear(rootEl);
    const hit = d.hit;
    const sourceLabel = d.source === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const updatedMs = Date.parse(hit.dateModified || '');
    const icon = h('div.pcl-detail-icon');
    if (hit.iconUrl) {
      const img = h('img', {
        src: hit.iconUrl,
        alt: '',
        onerror: () => { img.style.display = 'none'; },
      });
      icon.append(img);
    } else {
      icon.append(h('span.pcl-res-icon-letter', null, String(hit.title || '?').trim().slice(0, 1).toUpperCase()));
    }
    detailTitleEl = h('div.pcl-detail-title');
    fillTitleEl(detailTitleEl, hit);
    detailDescEl = h('div.pcl-detail-desc', null, descOf(hit) || '暂无简介');
    const catBadges = (hit.categories || []).slice(0, 6).map((c) => h('span.badge', { title: c }, categoryZh(c)));
    const hero = h('div.card.pcl-detail-hero', null,
      icon,
      h('div.pcl-detail-info', null,
        h('div.pcl-detail-titlerow', null,
          detailTitleEl,
          h('span.badge.' + (d.source === 'curseforge' ? 'badge-orange' : 'badge-green'), null, sourceLabel),
        ),
        h('div.pcl-detail-author', null, `by ${hit.author || '未知作者'}`),
        detailDescEl,
        h('div.pcl-detail-metaline', null,
          h('span', null, `⬇ ${fmtNum(hit.downloads)} 下载`),
          updatedMs ? h('span', null, `更新于 ${fmtDate(updatedMs)}`) : null,
          catBadges,
        ),
        h('div.pcl-detail-actions', null,
          h('button.btn.btn-sm.pressable', {
            type: 'button',
            onclick: () => openExternal(sourcePageUrl(hit, d.source)),
          }, `转到 ${sourceLabel}`),
          state.type === 'mod'
            ? h('button.btn.btn-sm.pressable', {
              type: 'button',
              onclick: () => openExternal(mcmodPageUrl(hit)),
            }, '转到 MC百科')
            : null,
        ),
      ),
    );
    detailBodyHost = h('div.pcl-detail-body');
    rootEl.append(h('div.pcl-res-page.pcl-detail-page', null,
      h('div.pcl-detail-top', null,
        h('button.btn.btn-ghost.btn-sm.pressable.pcl-back', {
          type: 'button',
          onclick: backToList,
        }, '‹ 返回资源列表'),
        h('span.faint', null, `资源下载 / ${FORCED_LABEL[state.type] || '资源'} / 详情`),
      ),
      hero,
      detailBodyHost,
    ));
    currentScrollerToTop();
    drawDetailBody();
  }

  async function fetchDetailVersions({ reset = false, append = false } = {}) {
    const d = state.detail;
    if (!d) return;
    const seq = ++d.seq;
    d.loading = !append ? true : d.loading;
    if (append) d.loadingMore = true;
    else d.error = '';
    drawDetailBody();
    try {
      const metaPromise = d.meta
        ? Promise.resolve(d.meta)
        : (typeof window.smcl.contentProjectMeta === 'function'
          ? window.smcl.contentProjectMeta({ source: d.source, projectId: d.hit.id }).catch(() => null)
          : Promise.resolve(null));

      // CurseForge：先读取元数据拿到全部版本/加载器分组，首屏零版本请求；展开某组时再单独加载该组。
      if (d.source === 'curseforge' && !append) {
        const meta = await metaPromise;
        if (!state.detail || state.detail !== d || seq !== d.seq) return;
        if (meta) {
          d.meta = meta;
          for (const g of meta.gameVersions || []) {
            if (/^\d/.test(String(g))) d.knownGv.add(String(g));
          }
        }
        if (meta && Array.isArray(meta.fileGroups) && meta.fileGroups.length) {
          d.versions = [];
          d.loadedCount = 0;
          d.hasMore = false;
          d.loading = false;
          d.loadingMore = false;
          d.error = '';
          drawDetailBody();
          return;
        }
        const list = await window.smcl.contentVersions({
          source: d.source, projectId: d.hit.id, type: state.type, offset: 0, limit: 50,
        });
        if (!state.detail || state.detail !== d || seq !== d.seq) return;
        const arr = (list || []).filter((v) => v && Array.isArray(v.files) && v.files.length);
        for (const v of arr) {
          for (const g of v.gameVersions || []) {
            if (/^\d/.test(String(g))) d.knownGv.add(String(g));
          }
        }
        d.versions = arr;
        d.loadedCount = arr.length;
        d.hasMore = arr.length >= 50;
        d.loading = false;
        d.loadingMore = false;
        d.error = '';
        drawDetailBody();
        return;
      }

      const pageLimit = d.source === 'curseforge' ? 50 : 500;
      const offset = append ? (d.loadedCount || 0) : 0;
      const [meta, list] = await Promise.all([
        metaPromise,
        window.smcl.contentVersions({
          source: d.source, projectId: d.hit.id, type: state.type,
          offset, limit: pageLimit,
        }),
      ]);
      if (!state.detail || state.detail !== d || seq !== d.seq) return;
      if (meta) {
        d.meta = meta;
        for (const g of meta.gameVersions || []) {
          if (/^\d/.test(String(g))) d.knownGv.add(String(g));
        }
      }
      const arr = (list || []).filter((v) => v && Array.isArray(v.files) && v.files.length);
      for (const v of arr) {
        for (const g of v.gameVersions || []) {
          if (/^\d/.test(String(g))) d.knownGv.add(String(g));
        }
      }
      if (append) {
        const seen = new Set(d.versions.map((v) => v.id));
        for (const v of arr) {
          if (seen.has(v.id)) continue;
          seen.add(v.id);
          d.versions.push(v);
        }
        d.loadedCount = (d.loadedCount || 0) + arr.length;
      } else {
        d.versions = arr;
        d.loadedCount = arr.length;
      }
      d.hasMore = arr.length >= pageLimit;
      d.loading = false;
      d.loadingMore = false;
      d.error = '';
    } catch (e) {
      if (!state.detail || state.detail !== d || seq !== d.seq) return;
      d.loading = false;
      d.loadingMore = false;
      d.error = errorMsg(e);
    }
    if (state.detail === d) drawDetailBody();
  }

  function parseMc(v) {
    const m = String(v || '').match(/^(\d+)\.(\d+)/);
    if (!m) return null;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return { major, minor, series: major === 1 ? `1.${minor}` : `${major}.${minor}` };
  }

  function mcSeries(v) {
    const p = parseMc(v);
    return p ? p.series : '';
  }

  function primaryMcOf(v) {
    const gvs = (v.gameVersions || []).map(String).filter((g) => /^\d/.test(g));
    return gvs.find((g) => /^\d+\.\d+/.test(g)) || gvs[0] || '其他';
  }

  function loaderKeyOf(v) {
    const lds = (v.loaders || []).map((x) => String(x).toLowerCase());
    return ['neoforge', 'forge', 'fabric', 'quilt'].find((x) => lds.includes(x)) || '';
  }

  function loaderOrderIndex(key) {
    const order = ['neoforge', 'forge', 'fabric', 'quilt', ''];
    const i = order.indexOf(key);
    return i < 0 ? 9 : i;
  }

  function buildSeriesTabs(d) {
    const all = new Set();
    const add = (raw) => {
      const p = parseMc(String(raw || ''));
      if (p) all.add(p.series);
    };
    for (const g of d.knownGv) add(g);
    for (const v of d.versions) {
      for (const g of v.gameVersions || []) add(g);
    }
    const list = [...all].sort((a, b) => b.localeCompare(a, 'zh-CN', { numeric: true }));
    return [{ key: 'all', label: '全部' }, ...list.map((s) => ({ key: s, label: s }))];
  }

  function buildVersionGroups(versions, source, meta = null) {
    const map = new Map();
    const ensureGroup = (gv, loaderKey) => {
      const key = `${loaderKey || 'vanilla'}|${gv}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          gv,
          loaderKey,
          label: state.type === 'mod' ? `${LOADER_LABEL[loaderKey] || '原版'} ${gv}` : gv,
          items: [],
          depMap: new Map(),
        });
      }
      return map.get(key);
    };
    if (source === 'curseforge' && meta && Array.isArray(meta.fileGroups)) {
      for (const fg of meta.fileGroups) {
        const gv = String((fg && fg.gameVersion) || '');
        if (!gv) continue;
        ensureGroup(gv, String((fg && fg.loader) || '').toLowerCase());
      }
    }
    for (const v of versions) {
      const loaderKey = loaderKeyOf(v);
      const gvs = [...new Set((v.gameVersions || []).map(String).filter((g) => /^\d/.test(g)))];
      if (!gvs.length) gvs.push(primaryMcOf(v));
      for (const gv of gvs) {
        const g = ensureGroup(gv, loaderKey);
        if (!g.items.includes(v)) g.items.push(v);
        for (const dep of v.dependencies || []) {
          if (String(dep.type || '').toLowerCase() !== 'required' || !dep.projectId) continue;
          if (isFabricApiDependency(dep)) continue;
          const id = String(dep.projectId);
          if (!g.depMap.has(id)) {
            g.depMap.set(id, { projectId: id, title: dep.title || '', source });
          }
        }
      }
    }
    const groups = [...map.values()];
    for (const g of groups) {
      g.items.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
      g.deps = [...g.depMap.values()];
      delete g.depMap;
    }
    groups.sort((a, b) => String(b.gv).localeCompare(String(a.gv), 'zh-CN', { numeric: true })
      || loaderOrderIndex(a.loaderKey) - loaderOrderIndex(b.loaderKey));
    return groups;
  }

  function prereqCard(dep, source) {
    const card = h('button.pcl-prereq-card', { type: 'button', title: '查看前置资源详情' });
    const fill = (data) => {
      if (data && isFabricApiDependency({ projectId: dep.projectId, title: data.title, slug: data.slug })) {
        card.remove();
        return;
      }
      const hit = data || {
        id: String(dep.projectId),
        title: dep.title || String(dep.projectId),
        description: '',
        author: '',
        downloads: 0,
        follows: 0,
        iconUrl: '',
        dateModified: '',
        categories: [],
        source,
      };
      const title = hit.title || dep.title || String(dep.projectId);
      window.Dom.clear(card);
      const icon = h('div.pcl-prereq-icon');
      if (hit.iconUrl) {
        const img = h('img', {
          src: hit.iconUrl,
          alt: '',
          loading: 'lazy',
          onerror: () => { img.style.display = 'none'; },
        });
        icon.append(img);
      } else {
        icon.append(h('span.pcl-res-icon-letter', null, String(title || '?').trim().slice(0, 1).toUpperCase()));
      }
      const nameEl = h('div.pcl-prereq-name', { dataset: { locTitle: title } });
      fillTitleEl(nameEl, { title });
      const origDesc = hit.description || '';
      const descEl = h('div.pcl-prereq-desc', { dataset: { locDesc: title, origDesc } },
        descOf({ title, description: origDesc }) || '暂无简介');
      const updatedMs = Date.parse(hit.dateModified || '');
      card.append(
        icon,
        h('div.pcl-prereq-main', null,
          nameEl,
          descEl,
          h('div.pcl-prereq-meta', null,
            (hit.categories || []).slice(0, 1).map((c) => h('span.badge', { title: c }, categoryZh(c))),
            hit.downloads ? h('span', null, `⬇ ${fmtNum(hit.downloads)}`) : null,
            updatedMs ? h('span', null, `更新 ${fmtDate(updatedMs)}`) : null,
            h('span', null, source === 'curseforge' ? 'CurseForge' : 'Modrinth'),
          ),
        ),
      );
      const openHit = {
        ...hit,
        id: String(hit.id || dep.projectId),
        title,
        source: hit.source || source,
      };
      card.onclick = () => showDetail(openHit, openHit.source);
      requestLocalization([openHit]);
    };
    const cached = getProjectInfo(source, dep.projectId);
    fill(cached);
    if (!cached) {
      loadProjectInfo(source, dep.projectId).then((info) => {
        if (card.isConnected && info) fill(info);
      });
    }
    return card;
  }

  function reloadDetailKeepingScroll() {
    const scroller = scrollParent();
    const top = scroller ? scroller.scrollTop : 0;
    drawDetailBody();
    if (scroller) scroller.scrollTop = top;
  }

  async function fetchGroupVersions(group, d, first) {
    const key = group.key;
    try {
      if (!window.smcl || typeof window.smcl.contentVersions !== 'function') return;
      const limit = d.source === 'curseforge' ? 50 : 100;
      const current = buildVersionGroups(d.versions, d.source, d.meta).find((x) => x.key === key);
      const offset = current ? current.items.length : group.items.length;
      const list = await window.smcl.contentVersions({
        source: d.source,
        projectId: d.hit.id,
        type: state.type,
        gameVersion: group.gv,
        loader: group.loaderKey || undefined,
        offset,
        limit,
      });
      if (!state.detail || state.detail !== d) return;
      const arr = (list || []).filter((v) => v && Array.isArray(v.files) && v.files.length);
      const seen = new Set(d.versions.map((v) => v.id));
      for (const v of arr) {
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        d.versions.push(v);
        for (const g of v.gameVersions || []) {
          if (/^\d/.test(String(g))) d.knownGv.add(String(g));
        }
      }
      d.groupLoaded.add(key);
      d.groupHasMore.set(key, arr.length >= limit);
    } catch (e) {
      d.groupErrors.set(key, errorMsg(e));
      if (window.Toast) window.Toast.error('加载该分组版本失败：' + errorMsg(e));
    } finally {
      if (state.detail === d) {
        const fresh = buildVersionGroups(d.versions, d.source, d.meta).find((x) => x.key === key);
        d.groupLoading.delete(key);
        if (fresh && d.groupLoaded.has(key)) {
          d.groupShown.set(key, first ? Math.min(5, fresh.items.length) : fresh.items.length);
        }
        reloadDetailKeepingScroll();
      }
    }
  }

  function loadMoreGroup(group, d) {
    const key = group.key;
    if (d.groupLoading.has(key)) return;
    const current = buildVersionGroups(d.versions, d.source, d.meta).find((x) => x.key === key) || group;
    const loadedCount = current.items.length;
    const shownCount = d.groupShown.get(key) || 5;
    if (loadedCount > shownCount) {
      d.groupShown.set(key, loadedCount);
      reloadDetailKeepingScroll();
      return;
    }
    if (d.source !== 'curseforge') return;
    if (d.groupLoaded.has(key) && !d.groupHasMore.get(key)) return;
    d.groupErrors.delete(key);
    d.groupLoading.add(key);
    reloadDetailKeepingScroll();
    fetchGroupVersions(group, d, loadedCount === 0);
  }

  function versionGroupNode(group, d) {
    const open = d.openKey === group.key;
    const key = group.key;
    const loading = d.groupLoading.has(key);
    const groupError = d.groupErrors.get(key) || '';
    const countLabel = group.items.length
      ? `${group.items.length}${d.groupHasMore.get(key) ? '+' : ''} 个版本`
      : (loading ? '加载中…' : '待加载');
    const head = h('button.pcl-vgroup-head', {
      type: 'button',
      'aria-expanded': open ? 'true' : 'false',
      onclick: () => {
        d.openKey = open ? '' : key;
        drawDetailBody();
      },
    },
      h('span.pcl-vgroup-title', null, group.label),
      h('span.pcl-vgroup-count', null, countLabel),
      h('span.pcl-vgroup-chev', null, open ? '⌃' : '⌄'),
    );
    const wrap = h('div.card.pcl-vgroup' + (open ? '.open' : ''), null, head);
    if (open) {
      const body = h('div.pcl-vgroup-body');
      if (!group.items.length && d.source === 'curseforge' && !d.groupLoaded.has(key)) {
        if (groupError) {
          body.append(
            h('div.faint', { style: { padding: '10px 0' } }, `加载失败：${groupError}`),
            h('div.pcl-vgroup-morewrap', null,
              h('button.btn.btn-ghost.btn-xs.pressable.pcl-vgroup-more', {
                type: 'button',
                onclick: () => loadMoreGroup(group, d),
              }, '重试加载'),
            ),
          );
        } else {
          if (!loading) {
            d.groupLoading.add(key);
            queueMicrotask(() => fetchGroupVersions(group, d, true));
          }
          body.append(h('div.faint', { style: { padding: '10px 0' } }, '正在加载该分类版本…'));
        }
        wrap.append(body);
        return wrap;
      }
      if (group.deps.length) {
        body.append(h('div.pcl-vgroup-sec', null, '前置资源'));
        const prereqList = h('div.pcl-prereq-list');
        for (const dep of group.deps) prereqList.append(prereqCard(dep, d.source));
        body.append(prereqList);
      }
      body.append(h('div.pcl-vgroup-sec', null, '版本列表'));
      const shownCount = d.groupShown.get(key) || 5;
      const shown = group.items.slice(0, shownCount);
      const list = h('div.pcl-version-list');
      for (const v of shown) {
        const row = versionRow(v, d.hit, d.source);
        if (row) list.append(row);
      }
      if (!shown.length) {
        list.append(h('div.faint', { style: { padding: '8px 0' } }, '该分类暂无可用版本'));
      }
      body.append(list);
      const remaining = group.items.length - shown.length;
      const canFetchMore = d.source === 'curseforge'
        && (d.groupHasMore.get(key) === true || (!d.groupLoaded.has(key) && group.items.length > 0));
      if (remaining > 0 || canFetchMore) {
        const label = loading
          ? '正在加载版本…'
          : (remaining > 0 ? `加载更多版本（还有 ${remaining} 个）` : '加载更多版本');
        body.append(h('div.pcl-vgroup-morewrap', null,
          h('button.btn.btn-ghost.btn-xs.pressable.pcl-vgroup-more', {
            type: 'button',
            disabled: loading ? true : null,
            onclick: () => loadMoreGroup(group, d),
          }, label),
        ));
      }
      wrap.append(body);
    }
    return wrap;
  }

  function drawDetailBody() {
    if (!detailBodyHost || !state.detail) return;
    const d = state.detail;
    window.Dom.clear(detailBodyHost);
    const tabs = h('div.pcl-vtabs');
    for (const tab of buildSeriesTabs(d)) {
      tabs.append(h('button.pcl-vtab' + (d.series === tab.key ? '.active' : ''), {
        type: 'button',
        onclick: () => {
          if (d.series === tab.key) return;
          d.series = tab.key;
          d.openKey = '';
          drawDetailBody();
        },
      }, tab.label));
    }
    detailBodyHost.append(h('div.pcl-detail-controls', null,
      h('div.pcl-detail-vtabs-wrap', null, tabs),
    ));

    if (d.error && !d.versions.length) {
      detailBodyHost.append(h('div.empty', null,
        h('div.empty-icon', null, '⚠'),
        h('div', null, d.error),
        h('div.row', { style: { justifyContent: 'center', marginTop: '8px' } },
          h('button.btn.btn-primary.btn-sm.pressable', { type: 'button', onclick: () => fetchDetailVersions({ reset: true }) }, '重试'),
        ),
      ));
      return;
    }
    if (d.loading && !d.versions.length) {
      const host = h('div.pcl-vgroups');
      for (let i = 0; i < 3; i += 1) host.append(h('div.skeleton.pcl-vgroup-skel'));
      detailBodyHost.append(host);
      return;
    }

    const allGroups = buildVersionGroups(d.versions, d.source, d.meta);
    const groups = allGroups.filter((g) => d.series === 'all' || mcSeries(g.gv) === d.series);
    if (groups.length) {
      if (d.openKey && !groups.some((g) => g.key === d.openKey)) d.openKey = '';
    } else if (d.openKey) {
      d.openKey = '';
    }
    if (d.error) {
      detailBodyHost.append(h('div.pcl-detail-warn', null, `加载更多失败：${d.error}`));
    }
    if (!groups.length) {
      detailBodyHost.append(h('div.empty', null,
        h('div.empty-icon', null, '📦'),
        d.versions.length ? '该 MC 版本分类下没有可用版本' : '该资源没有可用版本',
      ));
    } else {
      const host = h('div.pcl-vgroups');
      for (const g of groups) host.append(versionGroupNode(g, d));
      detailBodyHost.append(host);
    }
  }

  function versionRow(v, hit, source) {
    const files = v.files || [];
    const file = files.find((f) => f.primary) || files[0];
    if (!file) return null;
    const type = String(v.versionType || 'release').toLowerCase();
    const beta = type === 'beta' || type === 'alpha';
    const loaders = (v.loaders || []).map((x) => LOADER_LABEL[String(x).toLowerCase()] || String(x));
    const deps = (v.dependencies || []).filter((dep) =>
      String(dep.type || '').toLowerCase() === 'required' && !isFabricApiDependency(dep));
    const dateMs = Date.parse(v.date || '');
    const metaParts = [
      loaders.length ? loaders.join(' / ') : '原版',
      file.filename,
      deps.length ? `${deps.length} 项前置` : '',
      Number.isFinite(dateMs) ? `更新于 ${fmtRelative(dateMs)}` : '',
      beta ? (type === 'alpha' ? 'Alpha' : '测试版') : '',
    ].filter(Boolean);
    const btn = h('button.btn.btn-primary.btn-sm.pressable.pcl-vdownload', { type: 'button' }, '下载');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      startInstall(v, hit, source, btn);
    });
    return h('div.pcl-vrow', null,
      h('span.pcl-vbadge' + (beta ? '.beta' : ''), { title: type === 'alpha' ? 'Alpha' : type === 'beta' ? 'Beta' : 'Release' },
        beta ? (type === 'alpha' ? 'A' : 'B') : 'R'),
      h('div.pcl-vrow-main', null,
        h('div.pcl-vname.ellipsis', { title: v.versionNumber || v.name || file.filename }, v.versionNumber || v.name || file.filename),
        h('div.pcl-vmeta', { title: metaParts.join(' · ') }, metaParts.join(' · ')),
      ),
      btn,
    );
  }

  // ------------------------------------------------------------------ 安装流程

  function pickInstance(file, preferred = null) {
    return new Promise((resolve) => {
      const all = window.Store.get('installed') || [];
      const gvs = (file && file.gameVersions) || [];
      const lds = ((file && file.loaders) || []).map((x) => String(x).toLowerCase());
      const norm = (x) => String(x || '').toLowerCase();
      const compatible = (v) => {
        const gvOk = !gvs.length || gvs.includes(v.mcVersion);
        const instLoader = norm(v.loader);
        const ldOk = !lds.length || lds.includes(instLoader)
          || (instLoader === '原版' && lds.includes('minecraft'));
        return gvOk && ldOk;
      };
      const keyOf = (v) => `${(v && v.dir) || ''}|${(v && v.id) || ''}`;
      const prefKey = preferred ? keyOf(preferred) : '';
      const ordered = all.slice().sort((a, b) => {
        if (prefKey && keyOf(a) === prefKey && keyOf(b) !== prefKey) return -1;
        if (prefKey && keyOf(b) === prefKey && keyOf(a) !== prefKey) return 1;
        const ac = compatible(a) ? 0 : 1;
        const bc = compatible(b) ? 0 : 1;
        if (ac !== bc) return ac - bc;
        return String(a.displayName || a.id).localeCompare(String(b.displayName || b.id), 'zh-CN');
      });
      const matched = ordered.filter(compatible).length;
      const fileLabel = (file && file.files && file.files[0] && file.files[0].filename)
        || (file && file.versionNumber) || '该版本';
      let modal = null;
      modal = window.Modal.open({
        title: '选择安装位置',
        body: (el) => {
          el.append(h('div.muted', { style: { marginBottom: '6px' } }, `将「${fileLabel}」安装到哪个位置？`));
          el.append(h('div.faint', { style: { marginBottom: '10px' } },
            !ordered.length
              ? '还没有实例，可以选择安装到其他文件夹。'
              : matched
                ? `已按文件版本/加载器排序，前 ${matched} 个实例完全匹配；也可以选择其他文件夹。`
                : '没有完全匹配的实例，以下实例可能不兼容；也可以选择其他文件夹。'));
          if (!ordered.length) return;
          const box = h('div.col', { style: { gap: '6px', maxHeight: '300px', overflow: 'auto' } });
          for (const v of ordered) {
            const ok = compatible(v);
            box.append(h('button.menu-item', {
              type: 'button',
              style: { width: '100%', justifyContent: 'flex-start', gap: '8px' },
              onclick: () => modal.close({ id: v.id, dir: v.dir || '' }),
            },
              h('span.grow', { style: { minWidth: 0, textAlign: 'left' } },
                h('div.ellipsis', { title: v.displayName || v.id }, v.displayName || v.id),
                h('div.faint.ellipsis', null,
                  [v.loader && v.loader !== '原版' ? v.loader : '原版',
                    v.mcVersion || '', v.dirName || ''].filter(Boolean).join(' · ')),
              ),
              ok ? h('span.badge.badge-green', null, '匹配') : h('span.badge.badge-orange', null, '不匹配'),
              prefKey && keyOf(v) === prefKey ? h('span.badge.badge-blue', null, '当前筛选') : null,
            ));
          }
          el.append(box);
        },
        footer: [
          h('button.btn.pressable', {
            type: 'button',
            title: '自定义文件夹仅安装所选文件，不自动补前置',
            onclick: async () => {
              try {
                const dir = await window.smcl.pickDir();
                if (dir) modal.close({ id: '', dir, custom: true });
              } catch (e) {
                window.Toast.error(errorMsg(e));
              }
            },
          }, '选择其他文件夹…'),
          h('span.spacer'),
          h('button.btn', { type: 'button', onclick: () => modal.close(null) }, '取消'),
        ],
      });
      modal.then((pick) => resolve(pick || null)).catch(() => resolve(null));
    });
  }

  /** 必需前置选择弹窗；Fabric API 自动附带不提示。 */
  function chooseDependencies(plan, hit, autoChecked = true) {
    return new Promise((resolve) => {
      const deps = Array.isArray(plan && plan.dependencies) ? plan.dependencies : [];
      const autoDeps = Array.isArray(plan && plan.autoDependencies) ? plan.autoDependencies : [];
      const missing = Array.isArray(plan && plan.missingDeps) ? plan.missingDeps : [];
      const checks = [];
      let modal = null;
      let confirmBtn = null;
      const updateLabel = () => {
        if (!confirmBtn) return;
        const count = checks.filter((c) => c.checked).length;
        confirmBtn.textContent = count ? `安装（含 ${count} 个前置）` : '确认安装（不含前置）';
      };
      confirmBtn = h('button.btn.btn-primary.pressable', {
        type: 'button',
        onclick: () => {
          if (!modal) return;
          modal.close({ selected: checks.filter((c) => c.checked).map((c) => c.dataset.key) });
        },
      }, '安装');
      modal = window.Modal.open({
        title: `选择前置 · ${zhTitleOf(hit) || hit.title}`,
        size: 'lg',
        body: (el) => {
          el.append(h('div.muted', { style: { marginBottom: '4px' } },
            `即将安装主文件「${plan && plan.main ? plan.main.filename : ''}」，请选择要一起下载的前置：`));
          if (autoDeps.length) {
            el.append(h('div.faint', { style: { marginBottom: '4px' } },
              `自动附带（无需选择）：${autoDeps.map((d) => d.title || d.filename).join('、')}`));
          }
          if (missing.length) {
            el.append(h('div.faint', { style: { marginBottom: '4px', color: 'var(--warning, #d79a3b)' } },
              `未找到适配版本：${missing.map((d) => d.title || d.projectId).join('、')}，将跳过`));
          }
          const tools = h('div.row', { style: { gap: '6px', marginTop: '8px' } },
            h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => { checks.forEach((c) => { c.checked = true; }); updateLabel(); } }, '全选'),
            h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => { checks.forEach((c) => { c.checked = false; }); updateLabel(); } }, '全不选'),
            h('span.spacer'),
            h('span.faint', null, (autoChecked ? '已按「自动安装前置」默认全选，可调整' : '已按「自动安装前置」默认不选，可调整') + ' · Fabric API 自动附带'),
          );
          const list = h('div.pcl-dep-list');
          const nameEls = [];
          for (const dep of deps) {
            const cb = h('input', {
              type: 'checkbox',
              dataset: { key: String(dep.key || dep.filename || '') },
              onchange: updateLabel,
            });
            cb.checked = Boolean(autoChecked);
            const nameEl = h('div.pcl-dep-name', { title: dep.title || dep.projectId || '' }, dep.title || dep.projectId || dep.filename || '');
            nameEls.push({ el: nameEl, title: dep.title || '' });
            const sub = [dep.versionNumber, dep.filename, dep.size ? fmtSize(dep.size) : ''].filter(Boolean).join(' · ');
            checks.push(cb);
            list.append(h('label.pcl-dep-item', null,
              cb,
              h('div.grow', { style: { minWidth: 0 } },
                nameEl,
                sub ? h('div.pcl-dep-file', { title: sub }, sub) : null,
              ),
            ));
          }
          el.append(tools, list);
          updateLabel();
          if (window.smcl && typeof window.smcl.contentLocalize === 'function') {
            const titles = [...new Set(deps.map((dep) => dep.title).filter(Boolean))];
            if (titles.length) {
              Promise.resolve(window.smcl.contentLocalize({ titles })).then((map) => {
                if (!map) return;
                for (const { el: nameEl, title } of nameEls) {
                  const item = map[title];
                  if (!item || !item.zh) continue;
                  locCache.set(title, { zh: item.zh, desc: item.desc || '' });
                  nameEl.title = `${item.zh} (${title})`;
                  window.Dom.clear(nameEl);
                  nameEl.append(item.zh);
                  if (item.zh !== title) nameEl.append(h('span.pcl-res-orig', null, title));
                }
              }).catch(() => {});
            }
          }
        },
        footer: [
          h('button.btn', { type: 'button', onclick: () => { if (modal) modal.close({ selected: [] }); } }, '仅安装主文件'),
          h('span.spacer'),
          h('button.btn', { type: 'button', onclick: () => { if (modal) modal.close(null); } }, '取消'),
          confirmBtn,
        ],
      });
      modal.then((result) => resolve(result && Array.isArray(result.selected) ? result : null)).catch(() => resolve(null));
    });
  }

  async function startInstall(v, hit, source, btn) {
    if (!btn || btn.dataset.busy === '1') return;
    btn.dataset.busy = '1';
    btn.disabled = true;
    const reset = () => {
      btn.dataset.busy = '';
      btn.disabled = false;
      btn.textContent = '下载';
    };
    try {
      if (state.type === 'modpack') {
        btn.textContent = '下载中…';
        const dl = await window.smcl.contentInstall({ source, projectId: hit.id, versionId: v.id, type: 'modpack' });
        if (!dl || !dl.file) throw new Error('整合包下载失败');
        btn.textContent = '导入中…';
        window.Toast.info('整合包已下载，正在创建实例…');
        const r = await window.smcl.installPack(dl.file);
        window.Toast.success(`整合包已安装：${r.id}${r.warnings && r.warnings.length ? `（${r.warnings.length} 个警告）` : ''}`);
        if (r.warnings && r.warnings.length) {
          window.Modal.open({
            title: '整合包导入完成，但有部分文件失败',
            body: (el) => el.append(h('div.col', { style: { gap: '6px' } },
              ...r.warnings.slice(0, 30).map((w) => h('div.faint', { style: { wordBreak: 'break-all' } }, `• ${w}`)))),
          });
        }
        if (r.dependencies && !r.dependencies.ok) {
          window.Toast.warn(`有 ${r.dependencies.missing} 个依赖文件缺失，可在「版本管理」里体检修复`);
        }
        window.app.refreshInstalled();
        window.app.goto('versions');
        return;
      }
      btn.textContent = '选择位置…';
      const preferred = filters.instance
        ? { id: filters.instance, dir: filters.instanceDir }
        : null;
      const pick = await pickInstance(v, preferred);
      if (!pick) return;
      const installed = window.Store.get('installed') || [];
      const target = pick.id
        ? (installed.find((x) => x.id === pick.id && (!pick.dir || x.dir === pick.dir)) || installed.find((x) => x.id === pick.id))
        : null;
      const installBase = {
        source, projectId: hit.id, versionId: v.id, type: state.type,
        dir: pick.custom ? pick.dir : ((target && target.dir) || pick.dir || ''),
      };
      if (pick.custom) {
        installBase.customDir = pick.dir;
      } else {
        installBase.instance = pick.id;
      }
      let installPayload = installBase;
      if (!pick.custom) {
        btn.textContent = '检查前置…';
        const plan = await window.smcl.contentPlan(installBase);
        const depCount = plan && Array.isArray(plan.dependencies) ? plan.dependencies.length : 0;
        const missingCount = plan && Array.isArray(plan.missingDeps) ? plan.missingDeps.length : 0;
        if (depCount || missingCount) {
          const autoPrereq = (window.Store.get('settings') || {}).autoInstallPrerequisites !== false;
          const chosen = await chooseDependencies(plan, hit, autoPrereq);
          if (!chosen) return;
          installPayload = { ...installBase, selectedDependencies: Array.isArray(chosen.selected) ? chosen.selected : [] };
        }
      }
      btn.textContent = '下载中…';
      const r = await window.smcl.contentInstall(installPayload);
      const files = (r && r.files) || [];
      if (pick.custom) {
        window.Toast.success(`已安装到 ${pick.dir}：${files.map((f) => f.filename).join('、')}`);
      } else {
        const depCount = files.filter((f) => f.dep).length;
        const mainFiles = files.filter((f) => !f.dep).map((f) => f.filename).join('、')
          || (files[0] && files[0].filename) || '';
        window.Toast.success(`已安装 ${mainFiles}${depCount ? `（含 ${depCount} 个前置）` : ''}`);
      }
    } catch (e) {
      window.Toast.error(errorMsg(e));
    } finally {
      reset();
    }
  }

  // ------------------------------------------------------------------ 页面接口

  function render(root, opts) {
    rootEl = root;
    const previousType = state.type;
    const forcedType = opts && Object.prototype.hasOwnProperty.call(FORCED_LABEL, opts.type) ? opts.type : '';
    const typeChanged = Boolean(forcedType && state.type !== forcedType);
    if (forcedType) state.type = forcedType;
    if (state.type === 'datapack') state.source = 'modrinth';
    else if (previousType === 'datapack' && forcedType && state.source === 'modrinth') state.source = 'all';
    if (state.type !== 'mod') filters.loader = '';
    if (typeChanged) {
      state.query = '';
      state.hits = [];
      state.total = 0;
      state.page = 1;
      state.loading = false;
      state.error = '';
      state.aliasNote = '';
      state.resultSources = [];
      state.hasSearched = false;
      autoLoaded = false;
      if (forcedType === 'modpack') {
        filters = { instance: '', instanceDir: '', gameVersion: '', loader: '' };
      }
    }
    if (state.source === 'curseforge' && !window.Store.get('cfReady')) state.source = 'modrinth';
    state.view = 'list';
    state.detail = null;
    renderListPage();
  }

  window.Pages = window.Pages || {};
  window.Pages.content = {
    render,
    onShow() {
      if (!rootEl) return;
      if (state.view === 'list') {
        if (typeof refreshListInstances === 'function') refreshListInstances();
        updateFiltersHint();
      }
    },
  };
})();
