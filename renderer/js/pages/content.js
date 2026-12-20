'use strict';
/**
 * 资源：Modrinth / CurseForge 搜索（模组/光影/材质包），
 * 按实例版本与加载器筛选，自动补齐依赖。
 */
(function () {
  const { h, fmtNum, fmtDate, fmtRelative } = window.Dom;
  let rootEl = null;
  let state = { source: 'curseforge', type: 'mod', query: '', hits: [], total: 0, effectiveGv: '' };
  let autoLoaded = false;
  let searchComposing = false;
  let filters = { instance: '', instanceDir: '', gameVersion: '', loader: '' };
  let lastDomainId = null;

  /** 当前域是否提供 CurseForge 中转（由皮肤站持有 Key）。 */
  function cfDomain() {
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    if (!domain || domain.personal) return null;
    const cf = (domain.manifest || {}).curseforge;
    if (!cf || !cf.relayUrl) return null;
    return { domain, configured: Boolean(cf.configured) };
  }

  function iconSvg(name, size = 16) {
    const P = {
      grid: '<path d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z"/>',
      list: '<path d="M7.5 6h9M7.5 10h9M7.5 14h9M4 6h.1M4 10h.1M4 14h.1"/>',
    };
    const el = h('span', { style: { display: 'inline-flex', width: size + 'px', height: size + 'px', alignItems: 'center' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (P[name] || '') + '</svg>';
    return el;
  }
  function syncViewSeg(seg) {
    seg.querySelectorAll('.seg-item').forEach((x, i) => x.classList.toggle('active', (i === 0) === (viewMode === 'grid')));
  }

  const TYPE_LABEL = { mod: '模组', shader: '光影', resourcepack: '材质包', datapack: '数据包', modpack: '整合包' };
  const FORCED_LABEL = { mod: 'Mod', shader: '光影包', resourcepack: '资源包', datapack: '数据包', modpack: '整合包' };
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
    'cosmetic': '外观', 'misc': '杂项', 'performance': '性能', 'adventure and rpg': '冒险与 RPG',
    'server utility': '服务器实用', 'map and information': '地图与信息', 'redstone': '红石',
    'energy': '能源', 'genetics': '基因', 'science': '科学', 'create': '机械动力',
  };

  function categoryZh(name) {
    const raw = String(name || '').trim();
    return CATEGORY_ZH[raw.toLowerCase()] || raw;
  }

  function titleChildren(hit) {
    const zh = hit && hit.__zhTitle;
    if (!zh || zh === hit.title) return hit ? hit.title : '';
    return [zh, h('span.res-title-orig', null, hit.title)];
  }

  function displayDescription(hit) {
    return (hit && (hit.__zhDesc || hit.description)) || '';
  }

  function render(root, opts) {
    rootEl = root;
    window.Dom.clear(root);
    searchComposing = false;
    const forcedType = opts && Object.prototype.hasOwnProperty.call(FORCED_LABEL, opts.type) ? opts.type : '';
    if (forcedType && state.type !== forcedType) {
      state.type = forcedType;
      state.query = '';
      state.hits = [];
      state.total = 0;
      state.effectiveGv = '';
      autoLoaded = false;
      page = 1;
      if (forcedType === 'modpack') {
        filters = { instance: '', instanceDir: '', gameVersion: '', loader: '' };
      }
    }
    // 数据包使用 Modrinth 的 datapack 分类，CurseForge 的 classId 6 是通用 Mod 分类。
    if (state.type === 'datapack') state.source = 'modrinth';
    // 个人域未配置 CurseForge Key 时默认走 Modrinth，避免打开页面就报错。
    if (state.source === 'curseforge' && !window.Store.get('cfReady')) state.source = 'modrinth';
    const activeDomain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const domainKey = (activeDomain && activeDomain.id) || 'personal';
    if (lastDomainId !== domainKey) {
      lastDomainId = domainKey;
      state.hits = [];
      state.total = 0;
      state.effectiveGv = '';
      autoLoaded = false;
      page = 1;
    }
    if (window.DomainContext && window.DomainContext.renderResources) window.DomainContext.renderResources(root);

    const scheduleQuery = window.Dom.debounce((value) => {
      state.query = String(value || '').trim();
      doSearch();
    }, 350);
    const search = h('input.input', {
      placeholder: forcedType === 'modpack'
        ? '搜索 Modrinth / CurseForge 整合包…（回车立即搜索）'
        : forcedType
          ? `搜索${FORCED_LABEL[forcedType]}…（回车立即搜索）`
          : '搜索模组 / 光影 / 材质包 / 数据包…（回车立即搜索）',
      value: state.query,
      style: { maxWidth: '300px' },
      oncompositionstart: () => { searchComposing = true; },
      oncompositionend: () => {
        searchComposing = false;
        scheduleQuery(search.value);
      },
      oninput: (e) => {
        // 输入法组合期间不搜拼音，等中文候选确认后再发起请求
        if (searchComposing || e.isComposing) return;
        scheduleQuery(e.target.value);
      },
      onkeydown: (e) => {
        if (e.isComposing || searchComposing) return;
        if (e.key === 'Enter') {
          state.query = e.target.value.trim();
          doSearch();
        }
      },
    });

    const sourceSeg = h('div.seg', null,
      segItem('source', 'modrinth', 'Modrinth'),
      segItem('source', 'curseforge', 'CurseForge'),
    );
    const syncSourceSeg = () => {
      const isDatapack = state.type === 'datapack';
      if (isDatapack) state.source = 'modrinth';
      sourceSeg.querySelectorAll('.seg-item').forEach((btn) => {
        const isCf = (btn.textContent || '').trim() === 'CurseForge';
        btn.hidden = isDatapack && isCf;
        btn.classList.toggle('active', (btn.textContent || '').trim().toLowerCase() === state.source);
      });
    };
    const typeSeg = forcedType ? null : h('div.seg', null,
      segItem('type', 'mod', '模组'),
      segItem('type', 'shader', '光影'),
      segItem('type', 'resourcepack', '材质包'),
      segItem('type', 'datapack', '数据包'),
    );

    // 加载器筛选（Forge / NeoForge / Fabric）
    const LOADERS = [['', '全部'], ['forge', 'Forge'], ['neoforge', 'NeoForge'], ['fabric', 'Fabric'], ['quilt', 'Quilt']];
    const loaderSeg = h('div.seg', null);
    const syncLoaderSeg = () => {
      loaderSeg.querySelectorAll('.seg-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.loader === filters.loader));
    };
    for (const [val, label] of LOADERS) {
      loaderSeg.append(h('button.seg-item', {
        dataset: { loader: val },
        onclick: (e) => {
          filters.loader = val;
          // 手动改加载器 = 脱离实例，改为自定义筛选
          filters.instance = '';
          filters.instanceDir = '';
          if (instanceSel) instanceSel.value = '';
          loaderSeg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === e.currentTarget));
          page = 1;
          updateHint();
          doSearch();
        },
      }, label));
    }

    // 默认不绑定实例/版本/加载器：先展示全部热门资源，用户再自行筛选。
    filters.instance = filters.instance || '';
    const instanceSel = h('select.select#resInstance', {
      style: { maxWidth: '340px', minWidth: '200px', fontSize: '13px', fontWeight: '600', color: 'var(--text)' },
      onchange: () => {
        updateFilters();
        // 选实例：版本与加载器都跟随该实例
        if (filters.instance) {
          ensureVersionOption(versionSel, filters.gameVersion);
          versionSel.value = filters.gameVersion || '';
          syncLoaderSeg();
        }
        page = 1;
        doSearch();
      },
    });
    fillInstances(instanceSel);

    // 版本选择：与实例选择互斥；加载器可与版本自由组合
    const versionSel = h('select.select#resVersion', {
      style: { maxWidth: '118px', minWidth: '96px', fontSize: '13px', fontWeight: '600', color: 'var(--text)' },
      onchange: () => {
        filters.instance = '';
        filters.instanceDir = '';
        instanceSel.value = '';
        filters.gameVersion = versionSel.value;
        page = 1;
        updateHint();
        doSearch();
      },
    });
    fillVersions(versionSel);
    if (filters.gameVersion) versionSel.value = filters.gameVersion;

    const isModpackType = state.type === 'modpack';
    const isDatapackType = state.type === 'datapack';
    const cf = cfDomain();

    root.append(
      h('div.section-title', null, forcedType ? (FORCED_LABEL[forcedType] + ' 下载') : '资源下载',
        h('span.hint', null, isModpackType
          ? '支持 Modrinth / CurseForge 在线搜索 · 下载后自动创建实例'
          : isDatapackType
            ? '数据包由 Modrinth 在线提供 · 下载后安装到实例 datapacks 目录'
          : cf
            ? (cf.configured ? 'Modrinth 全功能 · CurseForge 由当前域提供' : 'Modrinth 全功能 · 当前域未配置 CurseForge')
            : 'Modrinth 全功能 · CurseForge 需在设置里填写自己的 API Key'),
        ...(forcedType === 'modpack' ? [
          h('span.spacer'),
          h('button.btn.btn-sm.pressable', {
            title: '从本地选择 .mrpack / .zip 整合包导入',
            onclick: () => {
              if (window.Pages.packs && window.Pages.packs.pickPackFlow) window.Pages.packs.pickPackFlow();
              else window.Toast.warn('本地导入模块尚未加载');
            },
          }, '导入本地整合包'),
        ] : []),
      ),
      h('div.res-toolbar', null, search, sourceSeg, ...(typeSeg ? [typeSeg] : []),
        h('span.spacer'),
        h('div.seg', null,
          h('button.seg-item' + (viewMode === 'grid' ? '.active' : ''), { title: '网格视图', onclick: (e) => { viewMode = 'grid'; localStorage.setItem('swustmcl.resView.v2', viewMode); syncViewSeg(e.currentTarget.parentElement); drawHits(); } }, iconSvg('grid', 15)),
          h('button.seg-item' + (viewMode === 'list' ? '.active' : ''), { title: '列表视图', onclick: (e) => { viewMode = 'list'; localStorage.setItem('swustmcl.resView.v2', viewMode); syncViewSeg(e.currentTarget.parentElement); drawHits(); } }, iconSvg('list', 15)),
        ),
      ),
      h('div.res-ver-group', null,
        h('span.field-hint', { style: { whiteSpace: 'nowrap' } }, isModpackType ? '游戏版本' : '版本选择'),
        versionSel,
        ...(isModpackType || isDatapackType ? [] : [loaderSeg]),
      ),
      ...(isModpackType ? [] : [h('div.res-instance-row', null,
        h('span.field-hint', { style: { whiteSpace: 'nowrap' } }, '实例选择'),
        instanceSel,
        h('span.spacer'),
      )]),
      h('div.faint.mb-8#resFilterHint'),
      h('div.res-grid#resGrid', null, h('div.empty', { style: { gridColumn: '1/-1' } }, h('div.empty-icon', null, '🔍'), '输入关键词开始搜索')),
    );

    function segItem(kind, value, label) {
      return h(`button.seg-item.${state[kind] === value ? 'active' : ''}`, {
        onclick: (e) => {
          state[kind] = value;
          if (kind === 'type' && value === 'datapack') state.source = 'modrinth';
          const seg = e.currentTarget.parentElement;
          seg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === e.currentTarget));
          if (kind === 'type') syncSourceSeg();
          doSearch();
        },
      }, label);
    }

    syncSourceSeg();
    updateFilters();
    syncLoaderSeg();
    if (state.hits.length) drawHits();
    // 默认加载热门内容（空关键词按下载量排序）
    else if (!autoLoaded) {
      autoLoaded = true;
      doSearch();
    }
  }

  /** 版本下拉：已装实例涉及的版本 + 当前筛选值，降序去重 */
  function fillVersions(sel) {
    window.Dom.clear(sel);
    const list = window.Store.get('installed') || [];
    const set = new Set();
    for (const v of list) if (v.mcVersion) set.add(String(v.mcVersion));
    if (filters.gameVersion) set.add(String(filters.gameVersion));
    const versions = [...set].sort((a, b) => b.localeCompare(a, 'zh-CN', { numeric: true }));
    sel.append(h('option', { value: '' }, '全部版本'));
    for (const v of versions) sel.append(h('option', { value: v }, v));
  }

  function ensureVersionOption(sel, ver) {
    if (!ver) return;
    if ([...sel.options].some((o) => o.value === ver)) return;
    sel.append(h('option', { value: ver }, ver));
  }

  function fillInstances(sel) {
    window.Dom.clear(sel);
    const list = window.Store.get('installed') || [];
    sel.append(h('option', { value: '' }, '不按默认实例选择'));
    if (!list.length) sel.append(h('option', { value: '', disabled: true }, '（暂无实例）'));
    for (const v of list) {
      sel.append(h('option', { value: v.id, dataset: { dir: v.dir || '', mc: v.mcVersion || '', loader: v.loader } },
        (v.mcVersion && v.mcVersion !== v.id ? `${v.id} · ${v.mcVersion}` : v.id)));
    }
    sel.value = filters.instance || '';
  }

  function updateFilters() {
    const inst = rootEl.querySelector('#resInstance');
    const opt = inst && inst.selectedOptions[0];
    filters.instance = inst ? inst.value : '';
    filters.instanceDir = filters.instance && opt ? (opt.dataset.dir || '') : '';
    if (filters.instance && opt) {
      // 实例模式：版本取自实例；整合包/数据包不受加载器筛选影响
      filters.gameVersion = opt.dataset.mc || '';
      if (state.type !== 'mod') {
        filters.loader = '';
      } else {
        const ldr = opt.dataset.loader || '';
        filters.loader = ldr === '原版' ? '' : String(ldr).toLowerCase();
      }
    } else {
      // 自定义模式：版本来自下拉，加载器仍可自由选择
      const ver = rootEl.querySelector('#resVersion');
      filters.gameVersion = ver ? ver.value : '';
      if (state.type !== 'mod') filters.loader = '';
    }
    updateHint();
  }

  function updateHint() {
    const hint = rootEl.querySelector('#resFilterHint');
    if (!hint) return;
    if (state.type === 'modpack') {
      const only = filters.gameVersion ? ` · 游戏版本 ${filters.gameVersion}` : ' · 全部游戏版本';
      hint.textContent = `在线搜索 Modrinth / CurseForge 整合包${only}（下载后自动创建新实例）`;
      return;
    }
    if (state.type === 'datapack') {
      const only = filters.gameVersion ? `游戏版本 ${filters.gameVersion}` : '全部游戏版本';
      hint.textContent = `按 ${only} 筛选 Modrinth 数据包（安装时再选择目标实例）`;
      return;
    }
    const LBL = { forge: 'Forge', neoforge: 'NeoForge', fabric: 'Fabric', quilt: 'Quilt' };
    const ldr = filters.loader && filters.loader !== '原版' ? ' · ' + (LBL[filters.loader] || filters.loader) : '';
    if (filters.instance) {
      hint.textContent = '按实例「' + filters.instance + '」筛选 ' + (filters.gameVersion || '任意版本') + ldr + ' · 点击安装时可另选位置';
      return;
    }
    if (!filters.gameVersion && !filters.loader) {
      hint.textContent = '未限定版本与加载器：显示全部热门内容（安装时再选择目标实例）';
      return;
    }
    hint.textContent = '按 ' + (filters.gameVersion || '任意版本') + ldr + ' 筛选（安装时再选择目标实例）';
  }

  // PCL 风格列表作为默认视图；旧版网格偏好不迁移，避免升级后仍停留在卡片视图
  let viewMode = localStorage.getItem('swustmcl.resView.v2') || 'list';
  let page = 1; // 当前页（从 1 开始）
  const PAGE_SIZE = 24;
  let searching = false;
  let searchSeq = 0; // 快速切换源/连续输入时，只认最后一次请求的结果

  /** 单源请求（q 可覆盖关键词，用于降级到「全部版本热门」） */
  const reqPayload = (source, gv, offset, q) => ({
    source,
    type: state.type,
    query: q !== undefined ? q : state.query,
    gameVersion: gv,
    loader: filters.loader,
    limit: PAGE_SIZE,
    offset,
  });
  const req = (source, gv, offset, q) => window.smcl.contentSearch(reqPayload(source, gv, offset, q));

  /**
   * 搜索（分页制）。
   * - Modrinth 恒查；CurseForge 已配 Key 时使用对应来源
   * - 选择游戏版本时严格按版本筛选，不自动改写为其他版本的热门内容
   */
  async function doSearch(pageNum = 1) {
    updateHint();
    const mySeq = ++searchSeq;
    searching = true;
    page = Math.max(1, pageNum);
    const grid = rootEl.querySelector('#resGrid');
    if (!grid) { searching = false; return; }
    let showingCache = false;
    let aliasNote = '';
    const hint2El = rootEl.querySelector('#resFilterHint');
    try {
      const offset = (page - 1) * PAGE_SIZE;
      const gv = state.effectiveGv !== undefined && page > 1 ? state.effectiveGv : filters.gameVersion;

      const jobs = [];
      // 按所选源查询：CurseForge 需要 Key（发布版内置/域中转），Modrinth 恒可用
      // 中文关键词不再改写输入框或 state.query：后端会直接搜索原文并在需要时合并译名候选
      if (state.source === 'curseforge') {
        const cfCtx = cfDomain();
        if (!window.Store.get('cfReady')) {
          throw new Error(cfCtx
            ? '当前域尚未配置 CurseForge API Key，请联系域管理员'
            : 'CurseForge 未启用：请在设置里填写 API Key');
        }
      }
      const payload = reqPayload(state.source, gv, offset);
      // 先读缓存立即展示：未过期缓存直接复用；过期缓存先显示再后台刷新。
      const cached = window.smcl.contentSearchCached
        ? await window.smcl.contentSearchCached(payload).catch(() => null)
        : null;
      if (mySeq !== searchSeq) return;
      if (cached && Array.isArray(cached.hits) && cached.hits.length) {
        const src = state.source === 'curseforge' ? 'curseforge' : 'modrinth';
        state.hits = cached.hits.map((x) => ({ ...x, __src: src }));
        state.total = cached.total || 0;
        aliasNote = cached.aliasNote || '';
        state.effectiveGv = filters.gameVersion || '';
        drawHits();
        showingCache = true;
        if (!cached.__stale) {
          if (aliasNote && hint2El) hint2El.innerHTML = '✓ ' + aliasNote;
          return;
        }
        if (hint2El) {
          hint2El.textContent = (aliasNote ? '✓ ' + aliasNote + ' · ' : '') + '已显示缓存，正在后台刷新…';
        }
      } else {
        window.Dom.clear(grid).append(
          h('div.res-loading', { style: { gridColumn: '1/-1' } }, h('span.spinner'), h('span', null, '搜索中…')),
        );
      }
      if (state.source === 'curseforge') jobs.push(req('curseforge', gv, offset));
      else jobs.push(req('modrinth', gv, offset));
      const [first] = await Promise.all(jobs);
      if (mySeq !== searchSeq) return; // 已切换到别的源/更新的关键词，丢弃本次结果
      aliasNote = (first && first.aliasNote) || '';
      const mr = state.source === 'curseforge' ? { hits: [], total: 0 } : (first || { hits: [], total: 0 });
      const cf = state.source === 'curseforge' ? (first || { hits: [], total: 0 }) : null;

      let hits = (mr.hits || []).map((x) => ({ ...x, __src: 'modrinth' }));
      let total = mr.total || 0;
      if (cf && cf.hits) {
        hits = hits.concat((cf.hits || []).map((x) => ({ ...x, __src: 'curseforge' })));
        total += cf.total || 0;
      }

      if (mySeq !== searchSeq) return;
      state.hits = hits;
      state.total = total;
      state.effectiveGv = filters.gameVersion || '';
      if (showingCache) {
        if (aliasNote && hint2El) hint2El.innerHTML = '✓ ' + aliasNote;
        else updateHint();
      }
      drawHits();
      const hint2 = rootEl.querySelector('#resFilterHint');
      if (hint2 && aliasNote) {
        hint2.textContent = '✓ ' + aliasNote;
      } else if (hint2 && state.query && /[\u4e00-\u9fa5]/.test(state.query) && !state.total) {
        hint2.textContent = `没有找到「${state.query}」相关资源，可以换更短的关键词或常见英文名`;
      } else if (hint2 && !state.query && !window.Store.get('cfReady') && state.source === 'curseforge') {
        const cfCtx = cfDomain();
        hint2.textContent = cfCtx
          ? '提示：当前域尚未配置 CurseForge API Key，请联系域管理员'
          : '提示：CurseForge 未启用（请在设置里填写自己的 API Key）';
      }
    } catch (e) {
      if (mySeq !== searchSeq) return;
      if (showingCache) {
        const hint = rootEl.querySelector('#resFilterHint');
        if (hint) {
          hint.textContent = (aliasNote ? '✓ ' + aliasNote + ' · ' : '') + '刷新失败，当前显示缓存结果';
        }
        return;
      }
      const msg = e.message
        .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
        .replace(/^Error:\s*/, '');
      if (/API Key/i.test(msg)) {
        const cfCtx = cfDomain();
        window.Dom.clear(grid).append(
          h('div.empty', { style: { gridColumn: '1/-1', gap: '10px' } },
            h('div.empty-icon', null, '🔑'),
            h('div', null, cfCtx ? '当前域 CurseForge 不可用' : 'CurseForge 需要 API Key 才能搜索'),
            cfCtx
              ? h('div.faint', null, msg)
              : h('div.row', { style: { justifyContent: 'center', marginTop: '4px' } },
                h('button.btn.btn-primary.btn-sm.pressable', {
                  onclick: () => {
                    window.app.goto('settings');
                    if (window.Pages.settings && window.Pages.settings.focusCfKey) window.Pages.settings.focusCfKey();
                  },
                }, '前往设置填写'),
                h('button.btn.btn-ghost.btn-sm.pressable', {
                  onclick: () => window.smcl.openUrl('https://console.curseforge.com/').catch(() => {}),
                }, '申请 API Key ↗'),
              ),
          ),
        );
      } else {
        window.Dom.clear(grid).append(
          h('div.empty', { style: { gridColumn: '1/-1' } }, h('div.empty-icon', null, '📡'), msg),
        );
      }
    } finally {
      if (mySeq === searchSeq) searching = false;
    }
  }

  function scheduleLocalization() {
    if (!window.smcl || typeof window.smcl.contentLocalize !== 'function') return;
    const pending = state.hits.filter((h) => h && h.title && !h.__locTried).slice(0, 24);
    if (!pending.length) return;
    for (const hit of pending) hit.__locTried = true;
    const titles = [...new Set(pending.map((h) => h.title))];
    Promise.resolve(window.smcl.contentLocalize({ titles })).then((map) => {
      let changed = false;
      for (const hit of state.hits) {
        const item = map && map[hit.title];
        if (!item || !item.zh) continue;
        if (hit.__zhTitle !== item.zh) {
          hit.__zhTitle = item.zh;
          if (item.desc) hit.__zhDesc = item.desc;
          changed = true;
        }
      }
      if (changed && rootEl) {
        const grid = rootEl.querySelector('#resGrid');
        if (grid) drawHits();
      }
    }).catch(() => {});
  }

  function hitTitleAttr(hit) {
    return hit.__zhTitle ? `${hit.__zhTitle} (${hit.title})` : hit.title;
  }

  function applyTitleTo(el, hit) {
    if (!el) return;
    window.Dom.clear(el);
    const parts = titleChildren(hit);
    const add = (c) => el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    if (Array.isArray(parts)) parts.forEach(add); else add(parts);
    el.title = hitTitleAttr(hit);
  }

  function drawHits() {
    const grid = rootEl.querySelector('#resGrid');
    if (!grid) return;
    grid.className = viewMode === 'list' ? 'res-list' : 'res-grid';
    window.Dom.clear(grid);
    if (!state.hits.length) {
      grid.append(h('div.empty', { style: { gridColumn: '1/-1' } }, h('div.empty-icon', null, '🈳'),
        state.query ? `没有找到「${state.query}」相关资源 —— 试试更短的词或换英文名` : '没有结果'));
      return;
    }
    for (const hit of state.hits) {
      grid.append(viewMode === 'list' ? resRow(hit) : resCard(hit));
    }
    if (viewMode === 'list') grid.prepend(resTableHead());
    // 分页栏
    const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
    const pager = h('div', { style: { gridColumn: '1/-1', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', padding: '12px 0 4px' } },
      h('button.btn.btn-sm.pressable', { disabled: page <= 1 ? true : null, onclick: () => { doSearch(page - 1); rootEl.querySelector('.main') && document.getElementById('main').scrollTo(0, 0); } }, '‹ 上一页'),
      h('span.faint.tnum', null, `第 ${page} / ${totalPages} 页 · 共 ${state.total} 个`),
      h('button.btn.btn-sm.pressable', { disabled: page >= totalPages ? true : null, onclick: () => { doSearch(page + 1); document.getElementById('main').scrollTo(0, 0); } }, '下一页 ›'),
    );
    grid.append(pager);
    scheduleLocalization();
  }

  function resTableHead() {
    return h('div.res-table-head', null,
      h('span', null, ''),
      h('span', null, '资源'),
      h('span.res-col-source', null, '来源'),
      h('span.res-col-downloads', null, '下载量'),
      h('span.res-col-updated', null, '更新'),
      h('span.res-col-versions', null, '支持版本'),
      h('span', null, ''),
    );
  }

  function dateText(value) {
    const ms = Date.parse(value || '');
    return Number.isFinite(ms) ? fmtDate(ms) : '';
  }

  function resRow(hit) {
    const img = h('img.res-row-thumb', {
      src: hit.iconUrl || 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      loading: 'lazy',
      onerror: (e) => { e.target.style.visibility = 'hidden'; },
    });
    const updated = dateText(hit.dateModified);
    const versions = (hit.versions || []).slice(-2).reverse();
    const tags = (hit.categories || []).slice(0, 2);
    return h('div.card.hoverable.res-row.res-table-row.pressable', {
      onclick: () => showVersions(hit, hit.__src || state.source),
    },
      img,
      h('div.res-main', { style: { minWidth: 0 } },
        h('div.res-title.ellipsis', { title: hitTitleAttr(hit) }, titleChildren(hit)),
        h('div.res-desc.res-row-desc', { title: hit.description || '' }, displayDescription(hit)),
        h('div.res-tags', null,
          tags.map((c) => h('span.badge', { title: c }, categoryZh(c))),
          hit.author ? h('span.faint.ellipsis', { title: hit.author, style: { minWidth: 0, flex: '1' } }, hit.author) : null,
        ),
      ),
      h('div.res-cell.res-col-source', null,
        hit.__src ? h('span.badge.' + (hit.__src === 'curseforge' ? 'badge-orange' : 'badge-green'), null, hit.__src === 'curseforge' ? 'CF' : 'MR') : h('span.faint', null, '—')),
      h('div.res-cell.res-col-downloads', null, '⬇ ' + fmtNum(hit.downloads)),
      h('div.res-cell.res-col-updated', null, updated || '—'),
      h('div.res-cell.res-col-versions', null,
        versions.length ? versions.map((v) => h('span.badge.badge-blue', null, v)) : h('span.faint', null, '—')),
      h('button.btn.btn-primary.btn-sm.res-install-btn.pressable', {
        onclick: (e) => { e.stopPropagation(); showVersions(hit, hit.__src || state.source); },
      }, '安装'),
    );
  }

  function resCard(hit) {
    const img = h('img.res-thumb', {
      src: hit.iconUrl || 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      loading: 'lazy',
      onerror: (e) => { e.target.style.visibility = 'hidden'; },
    });
    return h('div.card.hoverable.res-card.pressable', {
      onclick: () => showVersions(hit, hit.__src || state.source),
    },
      img,
      h('div.res-title', { title: hitTitleAttr(hit) }, titleChildren(hit)),
      h('div.res-desc', { title: hit.description || '' }, displayDescription(hit)),
      h('div.res-meta', null,
        hit.__src ? h('span.badge.' + (hit.__src === 'curseforge' ? 'badge-orange' : 'badge-green'), null, hit.__src === 'curseforge' ? 'CF' : 'MR') : null,
        h('span', null, `⬇ ${fmtNum(hit.downloads)}`),
        h('span', null, `❤ ${fmtNum(hit.follows)}`),
        h('span.ellipsis.grow', null, hit.author || ''),
      ),
      h('div.row.row-wrap', { style: { gap: '4px' } },
        (hit.categories || []).slice(0, 3).map((c) => h('span.badge', { title: c }, categoryZh(c))),
        h('span.badge.badge-blue', null, hit.versions && hit.versions.length ? hit.versions[hit.versions.length - 1] : ''),
      ),
    );
  }

  /** 安装前选择目标实例或自定义文件夹：完全匹配的实例排在前面。 */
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
      const keyOf = (v) => (v && v.dir ? v.dir : '') + '|' + (v && v.id ? v.id : '');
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
      let m;
      m = window.Modal.open({
        title: '选择安装位置',
        body: (el) => {
          el.append(h('div.muted', { style: { marginBottom: '6px' } }, `安装「${fileLabel}」到哪个位置？`));
          el.append(h('div.faint', { style: { marginBottom: '10px' } },
            !ordered.length
              ? '还没有实例，可以直接选择其他文件夹。'
              : matched
                ? `已按文件版本/加载器排序，前 ${matched} 个实例完全匹配；也可以选择其他文件夹。`
                : '没有完全匹配的实例，以下实例可能不兼容；也可以选择其他文件夹。'));
          if (!ordered.length) return;
          const box = h('div.col', { style: { gap: '6px' } });
          for (const v of ordered) {
            const ok = compatible(v);
            box.append(h('button.menu-item', {
              style: { width: '100%', justifyContent: 'flex-start', gap: '8px' },
              onclick: () => m.close({ id: v.id, dir: v.dir || '' }),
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
            title: '自定义文件夹仅安装所选文件，不自动补前置',
            onclick: async () => {
              try {
                const dir = await window.smcl.pickDir();
                if (dir) m.close({ id: '', dir, custom: true });
              } catch (e) {
                window.Toast.error(String((e && e.message) || e));
              }
            },
          }, '选择其他文件夹…'),
          h('span.spacer'),
          h('button.btn', { onclick: () => m.close(null) }, '取消'),
        ],
      });
      m.then((pick) => resolve(pick || null));
    });
  }

  /** 展示必需前置选择弹窗；返回 { selected: [key...] } 或 null（取消）。 */
  function chooseDependencies(plan, hit) {
    return new Promise((resolve) => {
      const deps = Array.isArray(plan && plan.dependencies) ? plan.dependencies : [];
      const autoDeps = Array.isArray(plan && plan.autoDependencies) ? plan.autoDependencies : [];
      const missing = Array.isArray(plan && plan.missingDeps) ? plan.missingDeps : [];
      const checks = [];
      let modal = null;
      const updateLabel = () => {
        const count = checks.filter((c) => c.checked).length;
        if (!confirmBtn) return;
        confirmBtn.textContent = count ? `安装（含 ${count} 个前置）` : '确认安装（不含前置）';
      };
      const confirmBtn = h('button.btn.btn-primary.pressable', {
        onclick: () => {
          if (!modal) return;
          modal.close({ selected: checks.filter((c) => c.checked).map((c) => c.dataset.key) });
        },
      }, '安装');
      modal = window.Modal.open({
        title: `选择前置 · ${hit.__zhTitle || hit.title}`,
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
            h('button.btn.btn-ghost.btn-xs', { onclick: () => { checks.forEach((c) => { c.checked = true; }); updateLabel(); } }, '全选'),
            h('button.btn.btn-ghost.btn-xs', { onclick: () => { checks.forEach((c) => { c.checked = false; }); updateLabel(); } }, '全不选'),
            h('span.spacer'),
            h('span.faint', null, 'Fabric API 已自动跳过提示'),
          );
          const list = h('div.res-dep-list');
          const nameEls = [];
          for (const d of deps) {
            const cb = h('input', {
              type: 'checkbox',
              checked: true,
              dataset: { key: String(d.key || d.filename || '') },
              onchange: updateLabel,
            });
            cb.checked = true;
            const nameEl = h('div.res-dep-name', { title: d.title || d.projectId || '' }, d.title || d.projectId || d.filename || '');
            const sub = [d.versionNumber, d.filename, d.size ? window.Dom.fmtSize(d.size) : '']
              .filter(Boolean).join(' · ');
            nameEls.push({ el: nameEl, title: d.title || '' });
            checks.push(cb);
            list.append(h('label.res-dep-item', null,
              cb,
              h('div.grow', { style: { minWidth: 0 } },
                nameEl,
                sub ? h('div.res-dep-file', { title: sub }, sub) : null,
              ),
            ));
          }
          el.append(tools, list);
          updateLabel();
          if (window.smcl && typeof window.smcl.contentLocalize === 'function') {
            const titles = [...new Set(deps.map((d) => d.title).filter(Boolean))];
            if (titles.length) {
              Promise.resolve(window.smcl.contentLocalize({ titles })).then((map) => {
                if (!map) return;
                for (const { el: nameEl, title } of nameEls) {
                  const item = map[title];
                  if (!item || !item.zh) continue;
                  nameEl.title = `${item.zh} (${title})`;
                  window.Dom.clear(nameEl);
                  nameEl.append(item.zh);
                  if (item.zh !== title) nameEl.append(h('span.res-title-orig', null, title));
                }
              }).catch(() => {});
            }
          }
        },
        footer: [
          h('button.btn', { onclick: () => { if (modal) modal.close({ selected: [] }); } }, '仅安装主文件'),
          h('span.spacer'),
          h('button.btn', { onclick: () => { if (modal) modal.close(null); } }, '取消'),
          confirmBtn,
        ],
      });
      modal.then((result) => resolve(result && Array.isArray(result.selected) ? result : null)).catch(() => resolve(null));
    });
  }

  async function showVersions(hit, sourceOverride) {
    const source = sourceOverride || state.source;
    const modal = window.Modal.open({ title: hit.__zhTitle || hit.title, size: 'lg' });
    const body = modal.bodyEl;
    body.append(h('div.skeleton', { style: { height: '160px' } }));
    const PAGE = 50;
    // 沿用资源页当前的版本/加载器筛选；全部时仍按不加过滤的旧逻辑。
    const initialGv = String(filters.gameVersion || '');
    const initialLoader = String(filters.loader || '');
    let list = [];
    let meta = null;
    try {
      const [loaded, info] = await Promise.all([
        window.smcl.contentVersions({
          source, projectId: hit.id, type: state.type,
          gameVersion: initialGv || undefined,
          loader: initialLoader || undefined,
          offset: 0, limit: PAGE,
        }),
        window.smcl.contentProjectMeta
          ? window.smcl.contentProjectMeta({ source, projectId: hit.id }).catch(() => null)
          : Promise.resolve(null),
      ]);
      list = loaded || [];
      meta = info;
    } catch (e) {
      const msg = String((e && e.message) || e)
        .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
        .replace(/^Error:\s*/, '');
      const isCf = source === 'curseforge' || /CurseForge/i.test(msg);
      const notConfigured = /API Key|未启用|尚未配置/i.test(msg);
      const isRelay = /中转/.test(msg);
      const headline = notConfigured ? 'CurseForge 未启用'
        : isCf ? 'CurseForge 暂时不可用'
          : '版本列表加载失败';
      const detail = notConfigured ? msg
        : isRelay ? '皮肤站的 CurseForge 中转当前无法连接，可能是网络波动或站点中转暂时不可用。'
          : isCf ? 'CurseForge 当前无法连接，可能是网络波动，请稍后重试。'
            : msg;
      window.Dom.clear(body).append(h('div.empty', { style: { gap: '10px' } },
        h('div.empty-icon', null, '⚠'),
        h('div', null, headline),
        h('div.faint', { style: { maxWidth: '520px', lineHeight: '1.7' } }, detail),
        h('div.row', { style: { justifyContent: 'center', marginTop: '4px' } },
          h('button.btn.btn-primary.btn-sm.pressable', {
            onclick: () => {
              modal.close(false);
              showVersions(hit, sourceOverride);
            },
          }, '重试'),
          h('button.btn.btn-sm', { onclick: () => modal.close(false) }, '关闭'),
        ),
      ));
      return;
    }
    window.Dom.clear(body);
    if (!list.length && !(meta && meta.gameVersions && meta.gameVersions.length)) {
      body.append(h('div.empty', null, '该资源没有可用版本'));
      return;
    }

    const versions = (list || []).filter((v) => (v.files || []).length);
    const sourceLabel = source === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const updatedMs = Date.parse(hit.dateModified || '');
    const updatedText = Number.isFinite(updatedMs) ? '更新 ' + fmtRelative(updatedMs) : '';
    const icon = h('img.res-vhead-icon', {
      src: hit.iconUrl || 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      onerror: (e) => { e.target.style.visibility = 'hidden'; },
    });
    const headerTitle = h('div.res-title', { title: hitTitleAttr(hit) }, titleChildren(hit));
    const headerDesc = h('div.res-desc', { title: hit.description || '' }, displayDescription(hit));
    body.append(h('div.res-vhead', null,
      icon,
      h('div.grow', { style: { minWidth: 0 } },
        headerTitle,
        headerDesc,
        h('div.res-meta', null,
          h('span.badge.' + (source === 'curseforge' ? 'badge-orange' : 'badge-green'), null, sourceLabel),
          h('span', null, '⬇ ' + fmtNum(hit.downloads)),
          updatedText ? h('span', null, updatedText) : null,
        ),
      ),
    ));
    // 弹窗打开时若标题尚未翻译，后台补一次中文展示（不阻塞版本列表）
    if (!hit.__zhTitle && !hit.__locTried && window.smcl && typeof window.smcl.contentLocalize === 'function') {
      hit.__locTried = true;
      Promise.resolve(window.smcl.contentLocalize({ titles: [hit.title] })).then((map) => {
        const item = map && map[hit.title];
        if (!item || !item.zh) return;
        hit.__zhTitle = item.zh;
        if (item.desc) hit.__zhDesc = item.desc;
        applyTitleTo(headerTitle, hit);
        headerDesc.textContent = displayDescription(hit);
        if (item.desc) headerDesc.title = item.desc;
      }).catch(() => {});
    }

    const loaderNames = { neoforge: 'NeoForge', forge: 'Forge', fabric: 'Fabric', quilt: 'Quilt' };
    const loaderOrder = { NeoForge: 0, Forge: 1, Fabric: 2, Quilt: 3, '原版': 4 };
    const loaderKeyOf = (v) => {
      const lds = (v.loaders || []).map((x) => String(x).toLowerCase());
      return ['neoforge', 'forge', 'fabric', 'quilt'].find((x) => lds.includes(x)) || '';
    };
    const loaderOf = (v) => loaderNames[loaderKeyOf(v)] || '原版';
    const loaderText = (v) => {
      const lds = (v.loaders || []).map((x) => loaderNames[String(x).toLowerCase()] || String(x));
      return lds.length ? lds.join('/') : '原版';
    };
    const mcOf = (v) => {
      const gvs = (v.gameVersions || []).filter((g) => /^\d/.test(String(g)));
      return gvs[0] || '其他';
    };
    const metaVersions = (meta && Array.isArray(meta.gameVersions)) ? meta.gameVersions : [];
    const collectMcVersions = () => {
      const set = new Set(metaVersions.map(String));
      for (const v of versions) {
        for (const g of v.gameVersions || []) {
          if (/^\d/.test(String(g))) set.add(String(g));
        }
      }
      return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })).reverse();
    };
    let mcVersions = collectMcVersions();
    if (initialGv && !mcVersions.includes(initialGv)) mcVersions = [initialGv, ...mcVersions];
    let activeGv = initialGv || 'all';
    const loaderFilter = initialLoader;
    let openKey = null;
    const groupState = new Map();
    const tabLoading = new Set();
    // 用户明确选择了「游戏版本 + 加载器」时，直接展开该组合的已加载版本，
    // 不再先只露出 5 个最新版本；未筛选时仍保持紧凑的 5 条。
    const expandedFilter = Boolean(initialGv && loaderFilter);
    const stateOf = (key) => {
      if (!groupState.has(key)) groupState.set(key, { visible: expandedFilter ? PAGE : 5, hasMore: true, loading: false });
      return groupState.get(key);
    };
    const tabs = h('div.res-vtabs');
    const groupsHost = h('div.col', { style: { gap: '8px' } });

    const mergeVersions = (more) => {
      const seen = new Set(versions.map((v) => v.id));
      let added = 0;
      for (const v of more || []) {
        if (!(v.files || []).length || seen.has(v.id)) continue;
        versions.push(v);
        seen.add(v.id);
        added += 1;
      }
      mcVersions = collectMcVersions();
      return added;
    };

    const groups = () => {
      const filtered = (activeGv === 'all' ? versions : versions.filter((v) => (v.gameVersions || []).includes(activeGv)))
        .filter((v) => !loaderFilter || loaderKeyOf(v) === loaderFilter);
      const map = new Map();
      for (const v of filtered) {
        const gv = activeGv === 'all' ? mcOf(v) : activeGv;
        const loaderKey = loaderKeyOf(v);
        const loader = loaderNames[loaderKey] || '原版';
        const key = loaderKey + '|' + gv;
        if (!map.has(key)) map.set(key, { key, loader, loaderKey, gv, items: [] });
        map.get(key).items.push(v);
      }
      const out = [...map.values()];
      out.sort((a, b) => String(b.gv).localeCompare(String(a.gv), 'zh-CN', { numeric: true })
        || (loaderOrder[a.loader] ?? 9) - (loaderOrder[b.loader] ?? 9));
      for (const g of out) g.items.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
      return out;
    };

    const loadTab = async (gv) => {
      if (!gv || tabLoading.has(gv)) return;
      tabLoading.add(gv);
      draw();
      try {
        const more = await window.smcl.contentVersions({
          source, projectId: hit.id, type: state.type, gameVersion: gv,
          loader: loaderFilter || undefined, offset: 0, limit: PAGE,
        });
        mergeVersions(more);
      } catch (e) {
        window.Toast.error(String((e && e.message) || e));
      } finally {
        tabLoading.delete(gv);
        draw();
      }
    };

    const tab = (value, label) => h('button.res-vtab' + (activeGv === value ? '.active' : ''), {
      onclick: () => {
        activeGv = value;
        openKey = null;
        draw();
        if (value !== 'all' && !versions.some((v) => (v.gameVersions || []).includes(value))) loadTab(value);
      },
    }, label);

    const loadGroup = async (g) => {
      const st = stateOf(g.key);
      if (st.loading || !st.hasMore) return;
      st.loading = true;
      draw();
      try {
        const more = await window.smcl.contentVersions({
          source, projectId: hit.id, type: state.type,
          gameVersion: g.gv, loader: g.loaderKey || undefined,
          offset: g.items.length, limit: PAGE,
        });
        const added = mergeVersions(more);
        st.visible += Math.max(5, added);
        st.hasMore = (more || []).length >= PAGE;
      } catch (e) {
        window.Toast.error(String((e && e.message) || e));
      } finally {
        st.loading = false;
        draw();
      }
    };

    const versionRow = (v) => {
      const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
      if (!file) return null;
      const type = String(v.versionType || 'release').toLowerCase();
      const beta = type === 'beta' || type === 'alpha';
      const deps = (v.dependencies || []).filter((d) => d.type === 'required');
      const isModpack = state.type === 'modpack';
      const dateMs = Date.parse(v.date || '');
      const metaText = [
        isModpack ? '整合包' : loaderText(v),
        (v.gameVersions || []).filter((g) => /^\d/.test(String(g))).slice(0, 3).join(', '),
        file.filename,
        Number.isFinite(dateMs) ? '更新于 ' + fmtRelative(dateMs) : '',
        beta ? (type === 'alpha' ? 'Alpha' : '测试版') : '',
      ].filter(Boolean).join(' · ');
      return h('div.res-vrow', null,
        h('span.res-vbadge' + (beta ? '.beta' : ''), null, beta ? (type === 'alpha' ? 'A' : 'B') : 'R'),
        h('div.grow', { style: { minWidth: 0 } },
          h('div.res-vname.ellipsis', { title: v.versionNumber || v.name }, v.versionNumber || v.name),
          h('div.faint.res-vmeta', { title: metaText }, metaText),
          deps.length ? h('div.faint.res-vmeta', null, '前置：' + deps.map((d) => d.title || d.projectId).join('、')) : null,
        ),
        h('button.btn.btn-primary.btn-sm.pressable', {
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            const isModpack = state.type === 'modpack';
            if (isModpack) {
              btn.textContent = '下载中…';
              try {
                const dl = await window.smcl.contentInstall({
                  source, projectId: hit.id, versionId: v.id, type: 'modpack',
                });
                if (!dl || !dl.file) throw new Error('整合包下载失败');
                btn.textContent = '正在导入…';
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
                modal.close(true);
                window.app.refreshInstalled();
                window.app.goto('versions');
              } catch (err) {
                window.Toast.error(err.message.replace(/^Error: /, ''));
                btn.disabled = false;
                btn.textContent = '安装';
              }
              return;
            }
            btn.textContent = '选择位置…';
            try {
              const pick = await pickInstance(v, filters.instance
                ? { id: filters.instance, dir: filters.instanceDir }
                : null);
              if (!pick) { btn.disabled = false; btn.textContent = '安装'; return; }
              if (pick.custom) {
                btn.textContent = '安装中…';
                const r = await window.smcl.contentInstall({
                  source, projectId: hit.id, versionId: v.id, customDir: pick.dir, dir: pick.dir, type: state.type,
                });
                window.Toast.success(`已安装到 ${pick.dir}：${r.files.map((f) => f.filename).join('、')}`);
                modal.close(true);
                return;
              }
              const target = (window.Store.get('installed') || []).find((x) => x.id === pick.id && (!pick.dir || x.dir === pick.dir))
                || (window.Store.get('installed') || []).find((x) => x.id === pick.id);
              const installBase = {
                source, projectId: hit.id, versionId: v.id, instance: pick.id,
                dir: (target && target.dir) || pick.dir, type: state.type,
              };
              let selectedDependencies;
              if (typeof window.smcl.contentPlan === 'function') {
                btn.textContent = '检查前置…';
                const plan = await window.smcl.contentPlan(installBase);
                if (plan && Array.isArray(plan.dependencies) && plan.dependencies.length) {
                  btn.textContent = '选择前置…';
                  const chosen = await chooseDependencies(plan, hit);
                  if (!chosen) { btn.disabled = false; btn.textContent = '安装'; return; }
                  selectedDependencies = chosen.selected;
                }
              }
              btn.textContent = '安装中…';
              const r = await window.smcl.contentInstall({
                ...installBase,
                ...(selectedDependencies ? { selectedDependencies } : {}),
              });
              const depCount = r.files.filter((f) => f.dep).length;
              const mainFiles = r.files.filter((f) => !f.dep).map((f) => f.filename).join('、')
                || (r.files[0] && r.files[0].filename) || '';
              window.Toast.success(`已安装 ${mainFiles}${depCount ? `（含 ${depCount} 个前置）` : ''}`);
              modal.close(true);
            } catch (err) {
              window.Toast.error(err.message.replace(/^Error: /, ''));
              btn.disabled = false;
              btn.textContent = '安装';
            }
          },
        }, '安装'),
      );
    };

    const draw = () => {
      window.Dom.clear(tabs);
      tabs.append(tab('all', '全部'));
      for (const gv of mcVersions) tabs.append(tab(gv, gv));
      window.Dom.clear(groupsHost);
      const listGroups = groups();
      if (!listGroups.length) {
        groupsHost.append(h('div.empty', null,
          activeGv !== 'all' && tabLoading.has(activeGv) ? '正在加载该版本…' : '该游戏版本没有可用文件'));
        return;
      }
      // openKey='' 表示用户主动折叠了全部分组，不能被自动展开
      if (openKey === null || (openKey && !listGroups.some((g) => g.key === openKey))) {
        openKey = listGroups[0].key;
      }
      for (const g of listGroups) {
        const st = stateOf(g.key);
        const open = openKey === g.key;
        const head = h('button.res-vgroup-head', {
          onclick: () => { openKey = open ? '' : g.key; draw(); },
        },
          h('span.grow', null, g.loader + ' ' + g.gv),
          h('span.res-vchevron', null, open ? '⌃' : '⌄'),
        );
        const box = h('div.res-vgroup-body');
        if (open) {
          const shown = g.items.slice(0, st.visible);
          for (const v of shown) box.append(versionRow(v));
          if (st.visible < g.items.length) {
            box.append(h('button.btn.btn-ghost.btn-xs.pressable', {
              style: { marginTop: '6px' },
              onclick: () => { st.visible += 5; draw(); },
            }, `显示更多（还有 ${g.items.length - st.visible} 个）`));
          } else if (st.hasMore) {
            box.append(h('button.btn.btn-ghost.btn-xs.pressable', {
              style: { marginTop: '6px' },
              disabled: st.loading ? true : null,
              onclick: () => loadGroup(g),
            }, st.loading ? '加载中…' : '加载更多旧版本'));
          }
        }
        groupsHost.append(h('div.res-vgroup' + (open ? '.open' : ''), null, head, box));
      }
    };

    body.append(tabs, groupsHost);
    draw();
  }

  window.Pages = window.Pages || {};
  window.Pages.content = {
    render,
    onShow() {
      const before = filters.instance;
      // 跟随启动页当前实例（在版本页切换后回来）
      const cur = window.Store.get('homeVersionId') || '';
      const list = window.Store.get('installed') || [];
      if (cur && list.some((v) => v.id === cur) && rootEl) {
        const sel = rootEl.querySelector('#resInstance');
        if (sel) sel.value = cur;
      }
      updateFilters();
      if (rootEl) {
        const sel = rootEl.querySelector('#resInstance');
        if (sel) sel.value = filters.instance || sel.value;
        const ver = rootEl.querySelector('#resVersion');
        if (ver && filters.gameVersion) { if (![...ver.options].some(o=>o.value===filters.gameVersion)) ver.append(new Option(filters.gameVersion, filters.gameVersion)); ver.value = filters.gameVersion; }
      }
      // 实例变了（在版本页切换后回来）→ 自动按新实例重新搜索
      if (before !== filters.instance && filters.instance) {
        page = 1;
        doSearch();
      }
    },
  };
})();
