'use strict';
/**
 * 版本管理：跨目录汇总所有实例卡片。
 * 启动 / 打开目录 / 复制启动命令 / 修复依赖 / 删除 / 导入整合包入口。
 */
(function () {
  const { h, fmtSize, fmtDate, fmtDateTime } = window.Dom;
  const instPathOf = (v) => v.instDir || [v.dir, 'versions', v.id].join('\\');
  let rootEl = null;
  let searchEl = null;
  let filterLoader = 'all';

  /** 单色线性 SVG 图标（替代彩色 emoji） */
  function svgIcon(name, size = 16) {
    const P = {
      cubes: '<path d="M10 2.5l6 3.2v5.2l-6 3.2-6-3.2V5.7z"/><path d="M4 5.7l6 3.2 6-3.2M10 8.9v6.2"/>',
      plus: '<path d="M10 4.5v11M4.5 10h11"/>',
      box: '<path d="M3.5 6.3l6.5-3 6.5 3v6.2l-6.5 3-6.5-3z"/><path d="M3.5 6.3L10 9.3l6.5-3M10 9.3v6.2"/>',
      gear: '<circle cx="10" cy="10" r="3"/><path d="M10 2.8v1.8M10 15.4v1.8M2.8 10h1.8M15.4 10h1.8M4.9 4.9l1.3 1.3M13.8 13.8l1.3 1.3M4.9 15.1l1.3-1.3M13.8 6.2l1.3-1.3"/>',
      folder: '<path d="M3 5.8h5.2l1.4 1.9H17v7.5H3z"/>',
      list: '<path d="M7.5 6h9M7.5 10h9M7.5 14h9M4 6h.1M4 10h.1M4 14h.1"/>',
      grid: '<path d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z"/>',
      trash: '<path d="M5 6h10M8.2 6V4.6h3.6V6M6.6 6l.7 9.2h5.4L13.4 6M8.6 8.6v4.8M11.4 8.6v4.8"/>',
      export: '<path d="M10 12V3.2M6.6 6.6L10 3.2l3.4 3.4M4 12.5V16h12v-3.5"/>',
      clock: '<circle cx="10" cy="10" r="6.4"/><path d="M10 6.2V10l2.4 1.9"/>',
      world: '<circle cx="10" cy="10" r="6.4"/><path d="M3.6 10h12.8M10 3.6c1.9 1.8 2.9 4 2.9 6.4s-1 4.6-2.9 6.4c-1.9-1.8-2.9-4-2.9-6.4s1-4.6 2.9-6.4z"/>',
      sun: '<circle cx="10" cy="10" r="2.9"/><path d="M10 2.8v1.8M10 15.4v1.8M2.8 10h1.8M15.4 10h1.8M4.9 4.9l1.3 1.3M13.8 13.8l1.3 1.3M4.9 15.1l1.3-1.3M13.8 6.2l1.3-1.3"/>',
      play: '<path d="M7 4.8l7.6 5.2L7 15.2z"/>',
      refresh: '<path d="M15.6 8.2A5.6 5.6 0 1 0 16 12.4"/><path d="M15.6 3.6v4.6h-4.6"/>',
      shot: '<path d="M3.6 5.6h12.8v9H3.6z"/><circle cx="7.2" cy="8.7" r="1.3"/><path d="M3.6 12.6l4-2.9 5 3.9 3-2.4"/>',
      card: '<path d="M3.5 4.5h13v11h-13zM3.5 8h13"/>',
      eye: '<path d="M2.5 10s2.8-4.7 7.5-4.7S17.5 10 17.5 10s-2.8 4.7-7.5 4.7S2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.2"/>',
      eyeOff: '<path d="M3.2 3.2l13.6 13.6"/><path d="M8.3 5.7A8.9 8.9 0 0 1 10 5.3c4.7 0 7.5 4.7 7.5 4.7a15 15 0 0 1-2.7 3.1M12.2 14.2a8.4 8.4 0 0 1-2.2.3C5.3 14.5 2.5 10 2.5 10a15 15 0 0 1 3.5-3.7"/>',
      search: '<circle cx="8.8" cy="8.8" r="4.5"/><path d="M12.2 12.2L17 17"/>',
      wrap: '<path d="M3.5 5.5h13M3.5 9.5h8.5a2.8 2.8 0 1 1 0 5.6H8.5M10.5 13.1L8.3 15.1l2.2 2.1M3.5 15.1h2.5"/>',
      share: '<circle cx="5.8" cy="10" r="2"/><circle cx="14.2" cy="5" r="2"/><circle cx="14.2" cy="15" r="2"/><path d="M7.6 9.1l4.6-3.2M7.6 10.9l4.6 3.2"/>',
      expand: '<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>',
      download: '<path d="M10 3.5v9m0 0L6.5 9M10 12.5L13.5 9M4 16h12"/>',
      info: '<circle cx="10" cy="10" r="6.5"/><path d="M10 9v4.2M10 6.4h.1"/>',
      dots: '<circle cx="5" cy="10" r="1.25" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="1.25" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1.25" fill="currentColor" stroke="none"/>',
    };
    const el = h('span.icon-svg', { style: { display: 'inline-flex', width: size + 'px', height: size + 'px', flex: 'none', alignItems: 'center' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (P[name] || '') + '</svg>';
    return el;
  }

  // ---------------------------------------------------------- 截图大图查看器
  function openScreenshotViewer(items, startIndex) {
    const shots = (items || []).filter((it) => it && !it.dir);
    if (!shots.length) return;
    let idx = Math.max(0, Math.min(shots.length - 1, Number(startIndex) || 0));
    if (typeof window.__shotViewerClose === 'function') {
      try { window.__shotViewerClose(); } catch {}
    }
    let closed = false;
    let seq = 0;

    const titleEl = h('div.shot-viewer-title');
    const metaEl = h('div.shot-viewer-meta');
    const counterEl = h('div.shot-viewer-counter');
    const stageEl = h('div.shot-viewer-stage');
    const closeBtn = h('button.shot-viewer-close', { type: 'button', title: '关闭 (Esc)', 'aria-label': '关闭' }, '×');
    const prevBtn = h('button.shot-viewer-nav.prev', { type: 'button', title: '上一张 (←)', 'aria-label': '上一张' }, '‹');
    const nextBtn = h('button.shot-viewer-nav.next', { type: 'button', title: '下一张 (→)', 'aria-label': '下一张' }, '›');
    const overlay = h('div.shot-viewer-overlay', { role: 'dialog', 'aria-modal': 'true' },
      h('div.shot-viewer-top', null,
        h('div.shot-viewer-info', null, titleEl, metaEl),
        h('div.shot-viewer-actions', null, counterEl, closeBtn),
      ),
      stageEl,
      prevBtn,
      nextBtn,
    );

    const paintChrome = () => {
      const it = shots[idx] || {};
      titleEl.textContent = it.name || '截图';
      metaEl.textContent = [fmtSize(it.size), fmtDate(it.mtime)].filter(Boolean).join(' · ');
      counterEl.textContent = shots.length > 1 ? `${idx + 1} / ${shots.length}` : '';
      prevBtn.hidden = shots.length <= 1;
      nextBtn.hidden = shots.length <= 1;
    };
    const loadCurrent = async () => {
      const my = ++seq;
      const it = shots[idx] || {};
      paintChrome();
      window.Dom.clear(stageEl).append(
        h('div.shot-viewer-loading', null, h('span.spinner'), h('span', null, '正在加载截图…')),
      );
      try {
        const r = await window.smcl.instanceAssetPreview(it.path);
        if (closed || my !== seq) return;
        const url = r && r.dataUrl;
        if (!url) throw new Error('无法读取截图');
        const img = h('img.shot-viewer-img', { src: url, alt: it.name || '截图', draggable: false });
        img.addEventListener('mousedown', (e) => e.stopPropagation());
        window.Dom.clear(stageEl).append(img);
      } catch (e) {
        if (closed || my !== seq) return;
        window.Dom.clear(stageEl).append(
          h('div.shot-viewer-error', null, '加载截图失败：' + String((e && e.message) || e).replace(/^Error: /, '')),
        );
      }
    };
    const go = (delta) => {
      if (shots.length <= 1) return;
      idx = (idx + delta + shots.length) % shots.length;
      loadCurrent();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      seq += 1;
      document.removeEventListener('keydown', onKey, true);
      overlay.classList.add('out');
      setTimeout(() => overlay.remove(), 180);
      if (window.__shotViewerClose === close) window.__shotViewerClose = null;
    };
    prevBtn.addEventListener('click', (e) => { e.stopPropagation(); go(-1); });
    nextBtn.addEventListener('click', (e) => { e.stopPropagation(); go(1); });
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); close(); });
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay || e.target === stageEl) close();
    });
    document.addEventListener('keydown', onKey, true);
    window.__shotViewerClose = close;
    document.body.append(overlay);
    loadCurrent();
  }

  const LOADER_BADGE = {
    Fabric: 'badge-orange', Quilt: 'badge-purple', Forge: 'badge-red',
    NeoForge: 'badge-orange', OptiFine: 'badge-green', 原版: 'badge-blue',
  };

  const GROUPS = [
    ['primary', '当前文件夹'],
    ['official', '官方启动器'],
    ['PCL', 'PCL'],
    ['HMCL', 'HMCL'],
    ['BakaXL', 'BakaXL'],
    ['Axolotl', '美西螈启动器'],
    ['custom', '自定义文件夹'],
  ];
  const TYPE_META = {
    modpack: { label: '整合包', desc: '含模组或由整合包导入', icon: 'box', order: 0 },
    vanilla: { label: '纯原版', desc: '无加载器、无模组', icon: 'cubes', order: 1 },
    loader: { label: '仅加载器', desc: '装了加载器但还没有模组', icon: 'list', order: 2 },
  };

  let viewMode = localStorage.getItem('swustmcl.versionsView') || 'grid';
  let sortMode = localStorage.getItem('swustmcl.versionsSort') || 'name';
  let groupMode = localStorage.getItem('swustmcl.versionsGroup') || 'folder';
  // 只看已隐藏版本（筛选模式，不再把隐藏版本混在正常列表里）
  let hiddenOnly = localStorage.getItem('swustmcl.hiddenOnly') === '1';
  let selectedId = window.Store.get('selectedInstance') || '';
  let selectedDir = window.Store.get('selectedInstanceDir') || ''; // 同名实例跨目录时用目录区分
  const isSelected = (x) => x.id === selectedId && (!selectedDir || x.dir === selectedDir);
  const isBaseVersion = (v) => v.isBase || v.inheritsCount > 0;
  let query = '';
  const normDirPath = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const PROTECTED_DIR_KINDS = new Set(['primary', 'official', 'PCL', 'HMCL', 'BakaXL']);
  function isRemovableDir(dir, kind) {
    if (PROTECTED_DIR_KINDS.has(kind)) return false;
    const extra = (window.Store.get('settings') || {}).extraDirs || [];
    return extra.some((x) => normDirPath(x) === normDirPath(dir));
  }

  /** 隐藏实例的持久化键：目录 + 实例名（Windows 路径不含 |，可安全拼接） */
  const instKey = (v) => v.dir + '|' + v.id;
  // 正在移入回收站的大实例：按稳定键记录，避免刷新替换 installed 对象后旧对象的 __deleting 标记失效
  const deletingKeys = new Set();
  const isDeletingInst = (v) => deletingKeys.has(instKey(v)) || Boolean(v && v.__deleting);
  let hiddenCache = null;
  function hiddenSet() {
    if (hiddenCache) return hiddenCache;
    try {
      const arr = JSON.parse(localStorage.getItem('swustmcl.hiddenInstances') || '[]');
      hiddenCache = new Set(Array.isArray(arr) ? arr : []);
    } catch { hiddenCache = new Set(); }
    return hiddenCache;
  }
  function saveHiddenSet(set) {
    hiddenCache = set;
    try { localStorage.setItem('swustmcl.hiddenInstances', JSON.stringify([...set])); } catch {}
  }
  const isHiddenInst = (v) => hiddenSet().has(instKey(v));

  function toggleHidden(v) {
    const set = new Set(hiddenSet());
    const key = instKey(v);
    const on = !set.has(key);
    if (on) set.add(key); else set.delete(key);
    saveHiddenSet(set);
    if (selectedId === v.id && (!selectedDir || selectedDir === v.dir)) {
      selectedId = ''; selectedDir = '';
      window.Store.set({ selectedInstance: '', selectedInstanceDir: '' });
    }
    window.Toast.success(on
      ? `已隐藏「${v.displayName || v.id}」，可在「已隐藏版本」中查看`
      : `已取消隐藏「${v.displayName || v.id}」`);
    drawAll();
  }

  /** 纯原版 / 整合包 / 仅加载器 */
  function typeOf(v) {
    if (v.mods > 0 || v.mergedFrom) return 'modpack';
    if (v.loader && v.loader !== '原版') return 'loader';
    return 'vanilla';
  }

  /** 按当前分组方式生成分组；文件夹模式沿用启动器来源分组 */
  function buildGroups(items) {
    if (groupMode === 'version') {
      const map = new Map();
      for (const v of items) {
        const ver = v.mcVersion || '';
        const key = ver || '__unknown__';
        if (!map.has(key)) map.set(key, { key: '#ver:' + key, mode: 'version', label: ver || '未知版本', desc: '', items: [] });
        map.get(key).items.push(v);
      }
      for (const g of map.values()) {
        const loaders = [...new Set(g.items.map((x) => x.loader).filter(Boolean))];
        g.desc = loaders.slice(0, 3).join(' · ') + (loaders.length > 3 ? ' …' : '');
      }
      return [...map.values()].sort((a, b) => {
        const au = a.label === '未知版本'; const bu = b.label === '未知版本';
        if (au || bu) return au && bu ? 0 : (au ? 1 : -1);
        return String(b.label).localeCompare(String(a.label), 'zh-CN', { numeric: true });
      });
    }
    if (groupMode === 'type') {
      const map = new Map();
      for (const v of items) {
        const t = typeOf(v);
        if (!map.has(t)) map.set(t, { key: '#type:' + t, mode: 'type', type: t, label: TYPE_META[t].label, desc: TYPE_META[t].desc, items: [] });
        map.get(t).items.push(v);
      }
      return [...map.values()].sort((a, b) => TYPE_META[a.type].order - TYPE_META[b.type].order);
    }
    // 文件夹模式：按启动器来源分大目录
    const kindLabel = (k) => (GROUPS.find((g) => g[0] === k) || [k, k || '其他'])[1];
    const customNames = (window.Store.get('settings') || {}).dirNames || {};
    const byKind = new Map();
    for (const v of items) {
      const k = v.kind || 'custom';
      if (!byKind.has(k)) byKind.set(k, []);
      byKind.get(k).push(v);
    }
    const order = GROUPS.map((g) => g[0]);
    const kinds = [...byKind.keys()].sort((a, b) => {
      const ia = order.indexOf(a); const ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return kinds.map((k) => {
      const list = byKind.get(k);
      const dir = list[0].dir || '';
      return {
        key: '#dir:' + dir, mode: 'folder', dir, kind: k,
        label: customNames[dir] || kindLabel(k), desc: dir, items: list,
      };
    });
  }

  function render(root) {
    rootEl = root;
    window.Dom.clear(root);
    root.append(
      h('div.ver-page', null,
        h('div.ver-side#verSide'),
        h('div.ver-main#verMain'),
      ),
    );
    drawAll();
  }

  function installedSorted() {
    const all = (window.Store.get('installed') || []).slice();
    const cmp = {
      name: (a, b) => (a.displayName || a.id).localeCompare(b.displayName || b.id, 'zh-CN'),
      version: (a, b) => String(b.mcVersion || '').localeCompare(String(a.mcVersion || ''), 'zh-CN', { numeric: true }),
      size: (a, b) => (((window.__sizeCache || {})[a.dir + '|' + a.id]) || 0) - (((window.__sizeCache || {})[b.dir + '|' + b.id]) || 0) * -1,
    }[sortMode] || ((a, b) => a.id.localeCompare(b.id));
    return all.sort(cmp);
  }

  function sizeBadgeOf(v) {
    const cached = (window.__sizeCache || {})[v.dir + '|' + v.id];
    return h('span.badge', { title: '实例占用空间', dataset: { sizeFor: v.dir + '|' + v.id } }, cached != null ? '占用 ' + fmtSize(cached) : '占用 …');
  }

  /** 右侧列表使用的实例（与左侧一致：滤掉底座；隐藏模式只留隐藏版本） */
  function visibleInstalled() {
    const showBases = localStorage.getItem('swustmcl.showBases') === '1';
    const list = installedSorted().filter((v) => !isDeletingInst(v) && (showBases || !isBaseVersion(v)));
    return hiddenOnly ? list.filter(isHiddenInst) : list.filter((v) => !isHiddenInst(v));
  }

  function openFolderOf(v) {
    return window.smcl.openPath(instPathOf(v)).catch((e) => window.Toast.error(e.message));
  }

  function drawAll() {
    const side = rootEl && rootEl.querySelector('#verSide');
    const mainEl = rootEl && rootEl.querySelector('#verMain');
    if (!side || !mainEl) return;
    // 默认隐藏底座版本（被其它实例继承/合并引用，或纯原版骨架），可点工具栏「底座」显示
    const showBases = localStorage.getItem('swustmcl.showBases') === '1';
    // 清理已删除 / 改名实例留下的隐藏记录（实例列表尚未加载时不要动，避免误清空）
    const installedNow = window.Store.get('installed') || [];
    let hidden = hiddenSet();
    if (installedNow.length) {
      const validKeys = new Set(installedNow.map(instKey));
      const pruned = [...hidden].filter((k) => validKeys.has(k));
      if (pruned.length !== hidden.size) {
        hidden = new Set(pruned);
        saveHiddenSet(hidden);
      }
    }
    let all = installedSorted().filter((v) => !isDeletingInst(v));
    let hiddenBases = 0;
    if (!showBases) {
      hiddenBases = all.filter(isBaseVersion).length;
      all = all.filter((v) => !isBaseVersion(v));
    }
    // 用户手动隐藏的不常用版本：正常列表完全排除；「已隐藏版本」切换为只看隐藏版本
    const visibleAll = all.filter((v) => !hidden.has(instKey(v)));
    const hiddenAll = all.filter((v) => hidden.has(instKey(v)));
    const hiddenCount = hiddenAll.length;
    if (hiddenOnly && !hiddenCount) {
      hiddenOnly = false;
      localStorage.setItem('swustmcl.hiddenOnly', '0');
    }
    all = hiddenOnly ? hiddenAll : visibleAll;
    if (selectedId && !all.some((v) => isSelected(v))) { selectedId = ''; selectedDir = ''; }

    // ---------- 左：实例列表 ----------
    window.Dom.clear(side);
    side.append(
      h('div.ver-side-row.ver-side-all' + (!selectedId && !hiddenOnly ? '.chosen' : ''), {
        dataset: { vid: '' },
        onclick: () => {
          if (hiddenOnly) {
            hiddenOnly = false;
            localStorage.setItem('swustmcl.hiddenOnly', '0');
            selectedId = '';
            selectedDir = '';
            drawAll();
            return;
          }
          selectInstanceById('');
        },
      }, svgIcon('cubes', 17), h('span.ellipsis.grow', null, '全部实例'), h('span.badge', null, String(visibleAll.length))),
    );
    // 分组方式：文件夹 / 游戏版本 / 类型（纯原版、整合包）
    const modeBtn = (mode, label, title) => h('button.ver-side-mode' + (groupMode === mode ? '.active' : ''), {
      title,
      onclick: () => {
        groupMode = mode;
        localStorage.setItem('swustmcl.versionsGroup', mode);
        drawAll();
      },
    }, label);
    side.append(h('div.ver-side-modes', null,
      modeBtn('folder', '文件夹', '按实例所在文件夹分组'),
      modeBtn('version', '版本', '按 Minecraft 游戏版本分组'),
      modeBtn('type', '类型', '按纯原版 / 整合包分类'),
    ));
    let collapsedDirs = [];
    try { collapsedDirs = JSON.parse(localStorage.getItem('swustmcl.collapsedDirs') || '[]') || []; } catch {}
    const isCollapsed = (dir) => collapsedDirs.some((d) => d.toLowerCase() === String(dir).toLowerCase());
    const groups = buildGroups(all);

    function openDirMenu(dir, name, anchor, canRemove) {
      const panel = h('div.menu-panel.float-panel');
      const close = () => { panel.remove(); document.removeEventListener('mousedown', onDoc, true); };
      const onDoc = (ev) => { if (!panel.contains(ev.target)) close(); };
      panel.append(
        h('button.menu-item', {
          onclick: () => { close(); renameDir(dir, name); },
        }, svgIcon('gear', 15), '改名'),
        h('button.menu-item', {
          onclick: () => { close(); window.smcl.openPath(dir).catch((e) => window.Toast.error(e.message)); },
        }, svgIcon('folder', 15), '打开文件夹'),
        canRemove ? h('button.menu-item.danger', {
          onclick: () => { close(); removeDirFlow(dir, name); },
        }, svgIcon('trash', 15), '移除目录') : null,
      );
      document.body.append(panel);
      const r = anchor.getBoundingClientRect();
      const pw = panel.offsetWidth || 172;
      const ph = panel.offsetHeight || 96;
      let left = Math.min(r.left, window.innerWidth - pw - 12);
      let top = r.bottom + 6;
      if (top + ph > window.innerHeight - 12) top = Math.max(12, r.top - ph - 6);
      panel.style.left = Math.max(8, left) + 'px';
      panel.style.top = top + 'px';
      setTimeout(() => document.addEventListener('mousedown', onDoc, true), 0);
    }

    function renameDir(dir, oldName) {
      let input;
      const m = window.Modal.open({
        title: '自定义启动器名称',
        body: (el) => {
          input = h('input.input', { value: oldName || '', placeholder: '例如：PCL、官方启动器、我的整合包目录' });
          el.append(
            h('div.field', null, h('span.field-label', null, '显示名称'), input),
            h('div.faint.mt-8', { style: { wordBreak: 'break-all', userSelect: 'text' } }, dir),
          );
        },
        footer: [
          h('button.btn.pressable', { onclick: () => m.close(null) }, '取消'),
          h('button.btn.btn-primary.pressable', {
            onclick: async () => {
              const val = String(input.value || '').trim();
              if (!val) { window.Toast.warn('名称不能为空'); return; }
              try {
                const cur = (window.Store.get('settings') || {}).dirNames || {};
                const next = { ...cur, [dir]: val };
                const r = await window.smcl.save({ dirNames: next });
                const settings = (r && r.settings) ? Object.assign({}, window.Store.get('settings') || {}, { dirNames: next }) : { ...(window.Store.get('settings') || {}), dirNames: next };
                window.Store.set({ settings });
                m.close(true);
                window.Toast.success('已重命名为：' + val);
                drawAll();
              } catch (e) { window.Toast.error(e.message.replace(/^Error: /, '')); }
            },
          }, '保存'),
        ],
      });
      setTimeout(() => input && input.focus(), 40);
    }

    for (const g of groups) {
      const items = g.items;
      const collapseKey = g.mode === 'folder' ? g.dir : g.key;
      const collapsed = isCollapsed(collapseKey);
      const canRemove = g.mode === 'folder' && isRemovableDir(g.dir, g.kind);
      const head = h('div.ver-side-group-head' + (collapsed ? '.collapsed' : ''), {
        title: (collapsed ? '展开' : '收起') + '：' + (g.mode === 'folder' ? g.dir : g.label),
        onclick: (ev) => {
          if (ev.target.closest('.grp-more') || ev.target.closest('.grp-del')) return;
          collapsedDirs = collapsed
            ? collapsedDirs.filter((d) => d.toLowerCase() !== collapseKey.toLowerCase())
            : [...collapsedDirs, collapseKey];
          try { localStorage.setItem('swustmcl.collapsedDirs', JSON.stringify(collapsedDirs)); } catch {}
          drawAll();
        },
      },
        h('span.grp-caret', null, collapsed ? '›' : '⌄'),
        h('span.grp-name', null, g.label),
        h('span.grp-path.ellipsis', { title: g.mode === 'folder' ? g.dir : g.desc }, g.mode === 'folder' ? g.dir : (g.mode === 'version' ? g.desc : '')),
        h('span.badge', null, String(items.length)),
        canRemove
          ? h('button.iconbtn.grp-del', {
            title: '从列表移除该目录（不删除磁盘文件）',
            onclick: (ev) => { ev.stopPropagation(); removeDirFlow(g.dir, g.label); },
          }, svgIcon('trash', 13))
          : null,
        g.mode === 'folder'
          ? h('button.iconbtn.grp-more', {
            title: '更多',
            onclick: (ev) => { ev.stopPropagation(); openDirMenu(g.dir, g.label, ev.currentTarget, canRemove); },
          }, '…')
          : null,
      );
      side.append(head);
      if (collapsed) continue;
      for (const v of items) {
        const hid = hidden.has(instKey(v));
        side.append(h('div.ver-side-row.ver-side-child' + (isSelected(v) ? '.chosen' : ''), {
          title: v.dir + '\\versions\\' + v.id + (hid ? '（已隐藏）' : ''),
          dataset: { vid: v.id, vdir: v.dir || '' },
          onclick: () => selectInstanceById(v.id, v.dir),
          oncontextmenu: (ev) => { ev.preventDefault(); openInstanceMenu(v, pointAnchor(ev)); },
        },
          v.icon
            ? h('img.ver-side-icon', { src: v.icon, alt: '', draggable: false })
            : h('span.loader-mini', { innerHTML: window.LoaderIcon.svg(v.loader, 16) }),
          h('span.ellipsis.grow', null, v.displayName || v.id),
          hid ? h('span.faint', { title: '已隐藏', style: { display: 'inline-flex', flex: 'none' } }, svgIcon('eyeOff', 13)) : null,
          h('span.faint', { style: { fontSize: '11px', flex: 'none' } }, v.mcVersion || ''),
        ));
      }
    }
    side.append(h('span.spacer'));
    if (hiddenCount) {
      side.append(h('button.ver-side-btn.ver-side-hidden-btn' + (hiddenOnly ? '.on' : ''), {
        title: hiddenOnly ? '当前只显示已隐藏版本，点击返回全部实例' : '只显示已隐藏版本，可在这里取消隐藏',
        onclick: () => {
          hiddenOnly = !hiddenOnly;
          localStorage.setItem('swustmcl.hiddenOnly', hiddenOnly ? '1' : '0');
          selectedId = '';
          selectedDir = '';
          drawAll();
        },
      }, svgIcon(hiddenOnly ? 'eye' : 'eyeOff', 14),
        h('span.ellipsis.grow', null, hiddenOnly ? '已隐藏版本（点击返回）' : '已隐藏版本'),
        h('span.badge', null, String(hiddenCount))));
    }
    side.append(
      h('button.ver-side-btn', { onclick: () => addDirFlow() }, svgIcon('plus', 14), '添加与导入'),
      h('button.ver-side-btn', { onclick: () => importPackFlow() }, svgIcon('box', 14), '导入整合包'),
      h('button.ver-side-btn', { onclick: () => window.app.goto('settings') }, svgIcon('gear', 14), '全局游戏设置'),
    );

    renderRight(all, mainEl, hiddenBases);
  }

  /** 只重绘右侧（选中实例 / 切换视图时用，左侧栏保持不变） */
  const detailNodeCache = new Map();
  function renderRight(all, mainEl, hiddenBases = 0) {
    mainEl = mainEl || (rootEl && rootEl.querySelector('#verMain'));
    if (!mainEl) return;
    window.Dom.clear(mainEl);
    if (selectedId) {
      const dv = all.find((x) => x.id === selectedId && (!selectedDir || x.dir === selectedDir));
      if (dv) {
        // 8 秒内复用同一个详情节点：来回切换实例不再重建概览（体感明显更跟手）
        const key = dv.dir + '|' + dv.id + '|' + detailTab;
        const hit = detailNodeCache.get(key);
        if (hit && Date.now() - hit.t < 8000) { mainEl.append(hit.node); return; }
        const node = detailView(dv);
        detailNodeCache.set(key, { node, t: Date.now() });
        mainEl.append(node);
        return;
      }
    }
    const baseCount = (window.Store.get('installed') || []).filter(isBaseVersion).length;
    const showBases = localStorage.getItem('swustmcl.showBases') === '1';
    const viewSeg = h('div.seg', null,
      h('button.seg-item' + (viewMode === 'grid' ? '.active' : ''), { title: '网格视图', onclick: () => { viewMode = 'grid'; localStorage.setItem('swustmcl.versionsView', viewMode); drawAll(); } }, '网格'),
      h('button.seg-item' + (viewMode === 'list' ? '.active' : ''), { title: '列表视图', onclick: () => { viewMode = 'list'; localStorage.setItem('swustmcl.versionsView', viewMode); drawAll(); } }, '列表'),
    );
    const sortSel = h('select.select', { style: { maxWidth: '150px' }, title: '排序方式', onchange: (e) => { sortMode = e.target.value; localStorage.setItem('swustmcl.versionsSort', sortMode); drawAll(); } },
      h('option', { value: 'name', selected: sortMode === 'name' }, '实例名称'),
      h('option', { value: 'version', selected: sortMode === 'version' }, '游戏版本'),
      h('option', { value: 'size', selected: sortMode === 'size' }, '占用空间'),
    );
    const searchInp = h('input.input#verSearch', {
      value: query,
      placeholder: '搜索实例…',
      style: { maxWidth: '190px' },
      oninput: window.Dom.debounce((e) => {
        query = e.target.value.trim().toLowerCase();
        const caret = e.target.selectionStart;
        drawAll();
        // 重绘后把焦点和光标还给搜索框，否则输一个字符就会失焦
        const next = rootEl && rootEl.querySelector('#verSearch');
        if (next) { next.focus(); try { next.setSelectionRange(caret, caret); } catch {} }
      }, 180),
    });
    mainEl.append(
      h('div.ver-topbar', null,
        h('div.ver-title-lg', null, hiddenOnly ? '已隐藏版本' : '全部实例'),
        h('span.spacer'),
        searchInp,
        h('button.btn.btn-ghost.btn-xs.pressable', {
          title: (() => {
            if (!baseCount) return '当前没有底座版本（被引用或被合并的原版）';
            return `底座版本共 ${baseCount} 个，当前${showBases ? '显示' : '隐藏'}${!showBases && hiddenBases ? `（已隐藏 ${hiddenBases} 个）` : ''} —— 点击切换`;
          })(),
          style: showBases ? { opacity: 1 } : { opacity: 0.6 },
          onclick: (e) => {
            if (!baseCount) { window.Toast.info('当前没有底座版本，导入的整合包已合并为独立实例'); return; }
            const on = localStorage.getItem('swustmcl.showBases') === '1';
            localStorage.setItem('swustmcl.showBases', on ? '0' : '1');
            e.currentTarget.style.opacity = on ? '0.6' : '1';
            window.Toast.info(on ? `已隐藏 ${baseCount} 个底座版本` : `已显示 ${baseCount} 个底座版本`);
            drawAll();
          },
        }, '底座', baseCount ? h('span.badge', { style: { marginLeft: '5px' } }, String(baseCount)) : null),
        h('button.iconbtn', { title: '刷新', onclick: async () => { try { await window.app.refreshInstalled(); window.Toast.success('已刷新'); } catch {} } }, svgIcon('refresh', 16)),
        sortSel,
        viewSeg,
        h('button.btn.btn-sm.pressable', { onclick: () => importPackFlow() }, svgIcon('box', 14), '导入整合包'),
      ),
    );

    const filtered = all.filter((v) => !query || v.id.toLowerCase().includes(query) || (v.displayName || '').toLowerCase().includes(query));
    const content = h('div.ver-content');
    mainEl.append(content);

    if (!filtered.length) {
      content.append(h('div.empty', null, h('div.empty-icon', null, svgIcon('cubes', 34)),
        all.length
          ? (hiddenOnly ? '没有匹配的已隐藏版本' : '没有匹配的实例')
          : (hiddenOnly ? '还没有隐藏任何版本' : '未发现任何实例 —— 试试「下载」或通过快捷方式自动发现 PCL/HMCL 目录')));
      return;
    }
    // 按当前分类方式分组（文件夹 / 游戏版本 / 类型），组内沿用当前排序方式
    const groups = buildGroups(filtered);
    for (const g of groups) {
      const head = g.mode === 'folder'
        ? h('div.ver-dir-head', { title: g.dir + '\\versions' },
          svgIcon('folder', 14),
          h('span.ver-dir-name', null, g.label),
          h('span.badge', null, String(g.items.length)),
          h('span.ver-dir-path.ellipsis', null, g.dir),
          h('button.iconbtn', {
            title: '打开该文件夹',
            onclick: (e) => { e.stopPropagation(); window.smcl.openPath(g.dir).catch((err) => window.Toast.error(err.message)); },
          }, svgIcon('folder', 14)),
        )
        : h('div.ver-dir-head', { title: g.desc || g.label },
          svgIcon(g.mode === 'version' ? 'cubes' : ((TYPE_META[g.type] || {}).icon || 'box'), 14),
          h('span.ver-dir-name', null, g.label),
          h('span.badge', null, String(g.items.length)),
          g.desc ? h('span.ver-dir-path.ellipsis', null, g.desc) : null,
        );
      content.append(head);
      if (viewMode === 'grid') {
        const grid = h('div.ver-tiles');
        for (const v of g.items) grid.append(tileOf(v));
        content.append(grid);
      } else {
        const rows = h('div.ver-rows');
        for (const v of g.items) rows.append(rowOf(v));
        content.append(rows);
      }
    }
  }

  /** 选中实例：只切换左侧高亮 + 重绘右侧，避免整个列表重建造成的卡顿 */
  let selRenderTimer = null;
  function selectInstanceById(id, dir) {
    selectedId = id || '';
    selectedDir = id ? String(dir || '') : '';
    window.Store.set({ selectedInstance: selectedId, selectedInstanceDir: selectedDir });
    const sideEl = rootEl && rootEl.querySelector('#verSide');
    if (sideEl) {
      sideEl.querySelectorAll('.ver-side-row').forEach((row) => {
        row.classList.toggle('chosen', row.dataset.vid === selectedId && (!selectedDir || row.dataset.vdir === selectedDir));
      });
    }
    if (selRenderTimer) clearTimeout(selRenderTimer);
    const targetId = selectedId;
    selRenderTimer = setTimeout(() => {
      selRenderTimer = null;
      if (selectedId !== targetId) return; // 已被更新的点击覆盖
      renderRight(visibleInstalled(), rootEl && rootEl.querySelector('#verMain'));
    }, 40);
  }

  function selectInstance(v) {
    selectedId = v.id;
    selectedDir = v.dir || '';
    window.Store.set({ selectedInstance: v.id, selectedInstanceDir: selectedDir });
    drawAll();
  }

  function tileOf(v) {
    const hv = window.Store.get('homeVersionId') || '';
    const hd = window.Store.get('homeVersionDir') || '';
    const isSel = v.id === hv && (!hd || v.dir === hd);
    const hid = isHiddenInst(v);
    return h('div.card.hoverable.ver-tile' + (isSel ? '.selected' : ''), {
      onclick: () => { window.setLaunchTarget(v.id, v.dir); drawAll(); },
      ondblclick: (e) => { if (e.target.closest('button, a, input, select')) return; launchOne(v); },
    },
      h('span.inst-radio' + (isSel ? '.on' : ''), { style: { position: 'absolute', left: '12px', top: '12px' } }),
      h('span.ver-tile-actions', { style: { position: 'absolute', right: '8px', top: '8px', display: 'flex', alignItems: 'center', gap: '2px' } },
        h('button.iconbtn', { title: '更多操作', onclick: (e) => { e.stopPropagation(); openInstanceMenu(v, e.currentTarget); } }, svgIcon('dots', 15)),
      ),
      v.icon
        ? h('div.ver-tile-icon', null, h('img.ver-pack-icon', { src: v.icon, alt: '', draggable: false }))
        : h('div.ver-tile-icon', { innerHTML: window.LoaderIcon.svg(v.loader, 42) }),
      h('div.ver-tile-name.ellipsis', { title: v.id }, v.displayName || v.id),
      h('div.ver-tile-sub', null, (v.mcVersion || v.type) + (v.loader && v.loader !== '原版' ? ', ' + v.loader : '')),
      h('div.ver-tile-badges', null,
        hid ? h('span.badge', { title: '已隐藏：可在「…」菜单中取消隐藏' }, '已隐藏') : null,
        v.isolated ? h('span.badge.badge-accent', null, '隔离') : null,
        isBaseVersion(v) ? h('span.badge', { title: '底座版本：被其它实例引用，或纯原版骨架' }, '底座') : null,
        v.mods > 0 ? h('span.badge', null, v.mods + ' 模组') : null,
        !v.hasJar ? h('span.badge.badge-red', { title: '缺少 client.jar，可在详情里体检修复' }, '缺 jar') : null,
        sizeBadgeOf(v),
      ),
    );
  }

  function rowOf(v) {
    const hv = window.Store.get('homeVersionId') || '';
    const hd = window.Store.get('homeVersionDir') || '';
    const isSel = v.id === hv && (!hd || v.dir === hd);
    const hid = isHiddenInst(v);
    return h('div.ver-row' + (isSel ? '.selected' : ''), {
      onclick: () => { window.setLaunchTarget(v.id, v.dir); drawAll(); },
      ondblclick: (e) => { if (e.target.closest('button, a, input, select')) return; launchOne(v); },
    },
      h('span.inst-radio' + (isSel ? '.on' : '')),
      v.icon
        ? h('img.ver-row-icon', { src: v.icon, alt: '', draggable: false })
        : h('span.loader-mini', { style: { width: '24px', flex: 'none' }, innerHTML: window.LoaderIcon.svg(v.loader, 22) }),
      h('div.grow', { style: { minWidth: 0 } },
        h('div.ver-row-name.ellipsis', { title: v.id }, v.displayName || v.id),
        h('div.faint.ver-row-meta', null, (v.mcVersion || v.type) + (v.loader && v.loader !== '原版' ? ', ' + v.loader : '') + (v.dirName ? ' · ' + v.dirName : '')),
      ),
      h('span.ver-row-badges', null,
        hid ? h('span.badge', null, '已隐藏') : null,
        v.isolated ? h('span.badge.badge-accent', null, '隔离') : null,
        isBaseVersion(v) ? h('span.badge', { title: '底座版本：被其它实例引用，或纯原版骨架' }, '底座') : null,
        v.mods > 0 ? h('span.badge', null, v.mods + ' 模组') : null,
        sizeBadgeOf(v),
      ),
      h('span.ver-row-actions', null,
        h('button.iconbtn', { title: '打开文件夹', onclick: (e) => { e.stopPropagation(); openFolderOf(v); } }, svgIcon('folder', 15)),
        h('button.iconbtn', { title: '实例详情', onclick: (e) => { e.stopPropagation(); openDetail(v); } }, svgIcon('gear', 15)),
        h('button.iconbtn', { title: '更多操作', onclick: (e) => { e.stopPropagation(); openInstanceMenu(v, e.currentTarget, { extrasOnly: true }); } }, svgIcon('dots', 15)),
      ),
    );
  }

  /** 把右键位置包装成菜单定位所需的锚点 */
  function pointAnchor(ev) {
    return { getBoundingClientRect: () => ({ left: ev.clientX, right: ev.clientX, top: ev.clientY, bottom: ev.clientY }) };
  }

  /** 实例「…」菜单：打开文件夹 / 实例详情 / 体检 / 发布 / 隐藏 / 删除；extrasOnly 仅显示后几项 */
  function openInstanceMenu(v, anchor, opts = {}) {
    const panel = h('div.menu-panel.float-panel');
    const close = () => { panel.remove(); document.removeEventListener('mousedown', onDoc, true); };
    const onDoc = (ev) => { if (!panel.contains(ev.target)) close(); };
    const items = [];
    if (!opts.extrasOnly) {
      items.push(['打开文件夹', () => openFolderOf(v), false, 'folder']);
      items.push(['实例详情', () => openDetail(v), false, 'gear']);
    }
    items.push(['体检补全', () => repairOne(v), false, 'refresh']);
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    if (domain && !domain.personal && v.isolated && window.PublishPack) {
      items.push(['发布到社团域', () => window.PublishPack.open(v), false, 'export']);
    }
    const hid = isHiddenInst(v);
    items.push([hid ? '取消隐藏' : '隐藏此版本', () => toggleHidden(v), false, hid ? 'eye' : 'eyeOff']);
    items.push(['删除实例', () => deleteOne(v), true, 'trash']);
    for (const [label, fn, danger, ic] of items) {
      panel.append(h('button.menu-item' + (danger ? '.danger' : ''), { onclick: () => { close(); fn(); } }, svgIcon(ic, 15), label));
    }
    document.body.append(panel);
    const r = anchor.getBoundingClientRect();
    const pw = panel.offsetWidth || 180;
    const ph = panel.offsetHeight || 240;
    let left = Math.min(r.right - pw, window.innerWidth - pw - 12);
    let top = r.bottom + 6;
    if (top + ph > window.innerHeight - 12) top = Math.max(12, r.top - ph - 6);
    panel.style.left = Math.max(8, left) + 'px';
    panel.style.top = top + 'px';
    setTimeout(() => document.addEventListener('mousedown', onDoc, true), 0);
  }

  // ---------------------------------------------------------- 实例详情（共享构建器）
  const ovHistoryCache = { time: 0, data: [] };

  async function loadHistoryCached() {
    if (Date.now() - ovHistoryCache.time < 30000 && ovHistoryCache.data.length) return ovHistoryCache.data;
    try { ovHistoryCache.data = await window.smcl.historyList(); } catch { ovHistoryCache.data = []; }
    ovHistoryCache.time = Date.now();
    return ovHistoryCache.data;
  }

  function buildOverviewPane(v) {
    const pane = h('div.ov-cards');

    // ---------- 基本信息（含游戏时长 / 上次游玩 / 模组 / 截图）----------
    const infoItem = (label, value) => h('div.ov-info-item', null,
      h('div.ov-info-label', null, label),
      h('div.ov-info-val', null, value),
    );
    const infoCard = h('div.ov-card.ov-card-wide', null,
      h('div.ov-card-title', null, '版本信息'),
      h('div.ov-info-grid', null,
        infoItem('游戏版本', v.mcVersion || v.type || '未知'),
        infoItem('加载器', v.loader || '原版'),
        infoItem('游戏时长', h('span#ovPlaytime', null, '统计中…')),
        infoItem('上次游玩', h('span#ovLast', null, '统计中…')),
        infoItem('模组', v.mods > 0 ? v.mods + ' 个' : '无'),
        infoItem('截图', h('span#ovShots', null, '统计中…')),
      ),
    );

    // ---------- 个性化：图标 / 分类 ----------
    const iconPreview = h('div.ov-icon-preview', null,
      v.icon
        ? h('img', { src: v.icon, alt: '', draggable: false })
        : h('span.loader-mini', { style: { width: '30px', flex: 'none' }, innerHTML: window.LoaderIcon.svg(v.loader, 30) }),
    );
    const refreshOverview = async () => {
      try {
        detailNodeCache.clear();
        await window.app.refreshInstalled(true);
        const fresh = (window.Store.get('installed') || []).find((x) => x.id === v.id && (!v.dir || x.dir === v.dir));
        if (fresh) {
          Object.assign(v, fresh);
          if (iconNameEl) iconNameEl.textContent = fresh.icon ? '当前图标' : '默认图标';
          if (iconPreview) {
            window.Dom.clear(iconPreview);
            if (fresh.icon) iconPreview.append(h('img', { src: fresh.icon, alt: '', draggable: false }));
            else iconPreview.append(h('span.loader-mini', { style: { width: '30px', flex: 'none' }, innerHTML: window.LoaderIcon.svg(fresh.loader, 30) }));
          }
        }
        drawAll();
      } catch {}
    };
    const iconNameEl = h('div.ov-val', null, v.icon ? '当前图标' : '默认图标');
    const pickIconBtn = h('button.btn.btn-sm.pressable', {
      type: 'button',
      onclick: async () => {
        try {
          const r = await window.smcl.instanceIconPick(v.dir, v.id);
          if (!r || !r.ok) return;
          window.Toast.success('图标已更新');
          await refreshOverview();
        } catch (e) {
          window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
        }
      },
    }, '更换图标');
    const resetIconBtn = h('button.btn.btn-ghost.btn-sm.pressable', {
      type: 'button',
      title: '移除 STMCL 自定义图标；若 PCL 有自定义图标则继续显示 PCL 图标',
      onclick: async () => {
        try {
          const r = await window.smcl.instanceIconReset(v.dir, v.id);
          if (!r || !r.ok) return;
          window.Toast.success(r.removed ? '已恢复默认图标' : '当前没有 STMCL 自定义图标');
          await refreshOverview();
        } catch (e) {
          window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
        }
      },
    }, '恢复默认');

    const personalCard = h('div.ov-card', null,
      h('div.ov-card-title', null, '个性化'),
      h('div.ov-row', { style: { alignItems: 'flex-start', marginTop: 0 } },
        iconPreview,
        h('div.grow', { style: { minWidth: 0 } },
          h('div.faint', null, '图标'),
          iconNameEl,
          h('div.row', { style: { gap: '6px', marginTop: '8px', flexWrap: 'wrap' } }, pickIconBtn, resetIconBtn),
        ),
      ),
    );

    // ---------- 快捷方式 ----------
    const openInstanceFolder = async (kind) => {
      try {
        await window.smcl.instanceFolder(v.dir, v.id, kind, v.isolated !== false);
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    };
    const folderBtn = (kind, label, iconName) => h('button.ov-more-item', {
      type: 'button', onclick: () => openInstanceFolder(kind),
    }, svgIcon(iconName, 18), label);
    const quickCard = h('div.ov-card', null,
      h('div.ov-card-title', null, '快捷方式'),
      h('div.ov-more.ov-quick-grid', null,
        folderBtn('version', '版本文件夹', 'folder'),
        folderBtn('saves', '存档文件夹', 'world'),
        folderBtn('mods', 'Mod 文件夹', 'box'),
        folderBtn('screenshots', '截图文件夹', 'shot'),
      ),
    );

    // ---------- 高级管理 ----------
    const advCard = h('div.ov-card', null,
      h('div.ov-card-title', null, '高级管理'),
      h('div.row', { style: { gap: '8px', flexWrap: 'wrap' } },
        h('button.btn.btn-sm.pressable', {
          type: 'button',
          onclick: async () => {
            try {
              const r = await window.smcl.exportCommand(v.id, v.dir);
              if (r && r.ok) window.Toast.success('启动脚本已导出：' + r.file, 6500);
              else if (r && r.canceled) { /* 用户取消 */ }
              else throw new Error((r && r.error) || '导出未完成');
            } catch (e) {
              window.Toast.error('导出失败：' + String((e && e.message) || e).replace(/^Error: /, ''));
            }
          },
        }, svgIcon('export', 14), '导出启动脚本'),
        h('button.btn.btn-sm.pressable', {
          type: 'button', onclick: () => repairOne(v),
        }, svgIcon('refresh', 14), '补全文件'),
        h('button.btn.btn-sm.pressable', {
          type: 'button', onclick: () => toggleHidden(v),
        }, svgIcon(isHiddenInst(v) ? 'eye' : 'eyeOff', 14), isHiddenInst(v) ? '取消隐藏' : '隐藏版本'),
        h('button.btn.btn-sm.btn-danger.pressable', {
          type: 'button', onclick: () => deleteOne(v),
        }, svgIcon('trash', 14), '删除版本'),
      ),
    );

    pane.append(infoCard, personalCard, quickCard, advCard);

    (async () => {
      const hist = (await loadHistoryCached()).filter((x) => x.id === v.id);
      const total = hist.reduce((s, x) => s + Math.max(0, (x.end || x.start) - (x.start || 0)), 0);
      const mins = Math.round(total / 60000);
      const pt = pane.querySelector('#ovPlaytime');
      if (pt) pt.textContent = Math.floor(mins / 60) + ' 小时 ' + (mins % 60) + ' 分';
      const lastEl = pane.querySelector('#ovLast');
      if (lastEl) {
        const last = hist[hist.length - 1];
        if (last) {
          const d = new Date(last.end || last.start);
          const dur = Math.max(0, (last.end || last.start) - (last.start || 0));
          lastEl.textContent = d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0')
            + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
            + ' · ' + Math.max(1, Math.round(dur / 60000)) + ' 分钟';
        } else lastEl.textContent = '无数据';
      }
      try {
        const r = await window.smcl.instanceAssetCount(v.dir, v.id, 'screenshots');
        const sh = pane.querySelector('#ovShots');
        if (sh) sh.textContent = r.count ? r.count + ' 张' : '无';
      } catch {}
    })();
    return pane;
  }

  function buildWorldsPane(v) {
    const pane = h('div');
    pane.append(h('div.skeleton', { style: { height: '120px' } }));
    const savesDir = [instPathOf(v), 'saves'].join('\\');
    window.smcl.saves().then((all) => {
      const list = (Array.isArray(all) ? all : [])
        .filter((x) => x.dir === v.dir && x.instanceId === v.id)
        .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
      window.Dom.clear(pane);
      pane.append(h('div.row.mb-8', null,
        h('div.faint.grow', null, '这个实例的存档（' + list.length + ' 个）'),
        h('button.btn.btn-ghost.btn-xs', { onclick: () => window.smcl.openPath(savesDir).catch((e) => window.Toast.error(e.message)) }, svgIcon('folder', 14), '打开存档目录'),
      ));
      if (!list.length) {
        pane.append(h('div.empty', null, h('div.empty-icon', null, svgIcon('world', 34)), '这个实例还没有存档'));
        return;
      }
      const rows = h('div.col', { style: { gap: '8px' } });
      for (const s of list) {
        rows.append(h('div.dl-row', null,
          h('div.save-thumb', { style: { width: '44px', height: '44px', borderRadius: '8px', backgroundImage: s.icon ? 'url("' + s.icon + '")' : 'none', backgroundSize: 'cover', flex: 'none' } }),
          h('div.grow', { style: { minWidth: 0 } },
            h('div', { style: { fontWeight: '600', fontSize: '13px' } }, s.name + (s.hardcore ? ' 💀' : '')),
            h('div.faint', null, (s.version || '?') + ' · ' + (s.gameType || '生存') + ' · 上次游玩 ' + fmtDateTime(s.lastPlayed)),
          ),
          h('button.btn.btn-ghost.btn-xs', { onclick: () => window.smcl.openPath(s.path).catch((e) => window.Toast.error(e.message)) }, svgIcon('folder', 15)),
          h('button.btn.btn-ghost.btn-xs.btn-danger', { title: '移入回收站', onclick: async () => {
            const ok = await window.Modal.confirm({ title: '删除存档「' + s.name + '」？', message: '将移入回收站，可从回收站恢复。', danger: true, okText: '删除' });
            if (!ok) return;
            try { await window.smcl.trashSave(s.path); window.Toast.success('已移入回收站'); window.Pages.versions.openDetail(v, '世界'); } catch (e) { window.Toast.error(e.message); }
          } }, svgIcon('trash', 15)),
        ));
      }
      pane.append(rows);
    }).catch((e) => { window.Dom.clear(pane).append(h('div.empty', null, e.message)); });
    return pane;
  }

  function buildAssetsPane(v, kind) {
    const isShot = kind === 'screenshots';
    const stKey = 'swustmcl.assetView.' + kind;
    let view = localStorage.getItem(stKey) || (isShot ? 'grid' : 'list');
    let sort = 'mtime-desc';
    let data = { items: [], folder: '' };
    const bodyBox = h('div', { style: { marginTop: '8px' } });
    const pane = h('div');
    const viewSeg = h('div.seg', null,
      h('button.seg-item' + (view === 'grid' ? '.active' : ''), { onclick: () => { view = 'grid'; localStorage.setItem(stKey, view); syncSeg(); draw(); } }, '网格'),
      h('button.seg-item' + (view === 'list' ? '.active' : ''), { onclick: () => { view = 'list'; localStorage.setItem(stKey, view); syncSeg(); draw(); } }, '列表'),
    );
    function syncSeg() {
      viewSeg.querySelectorAll('.seg-item').forEach((x, i) => x.classList.toggle('active', (i === 0) === (view === 'grid')));
    }
    const sortSel = h('select.select', { style: { maxWidth: '175px' }, onchange: (e) => { sort = e.target.value; draw(); } },
      h('option', { value: 'mtime-desc' }, '修改时间（新→旧）'),
      h('option', { value: 'name-asc' }, '名称 A→Z'),
      h('option', { value: 'name-desc' }, '名称 Z→A'),
      h('option', { value: 'size-desc' }, '大小（大→小）'),
    );
    const openFolderBtn = isShot ? null
      : h('button.btn.btn-ghost.btn-xs', { onclick: () => window.smcl.openPath(data.folder).catch((e) => window.Toast.error(e.message)) }, svgIcon('folder', 14), '打开文件夹');
    pane.append(
      h('div.row', { style: { gap: '8px', flexWrap: 'wrap' } },
        viewSeg, sortSel,
        h('span.spacer'),
        h('button.btn.btn-ghost.btn-xs', { onclick: () => load() }, '↻ 刷新'),
        openFolderBtn,
      ),
      bodyBox,
    );
    function sorted() {
      const arr = data.items.slice();
      if (sort === 'name-asc') arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      else if (sort === 'name-desc') arr.sort((a, b) => b.name.localeCompare(a.name, 'zh-CN'));
      else if (sort === 'size-desc') arr.sort((a, b) => b.size - a.size);
      else arr.sort((a, b) => b.mtime - a.mtime);
      return arr;
    }
    async function trash(it) {
      const ok = await window.Modal.confirm({ title: '移到回收站', message: it.name, danger: true, okText: '删除' });
      if (!ok) return;
      try { await window.smcl.instanceAssetTrash(it.path); window.Toast.success('已移到回收站'); load(); } catch (e) { window.Toast.error(String(e.message || e).replace(/^Error: /, '')); }
    }
    function openShot(it) {
      if (!isShot || it.dir) return;
      const arr = sorted().filter((x) => !x.dir);
      const i = arr.findIndex((x) => x.path === it.path);
      if (i >= 0) openScreenshotViewer(arr, i);
    }
    function assetCard(it) {
      const canPreview = isShot && !it.dir;
      const packKind = kind === 'resourcepacks' || kind === 'shaderpacks';
      const thumb = isShot && it.thumb
        ? h('img', { src: it.thumb, style: { width: '100%', borderRadius: '8px', display: 'block' }, draggable: false })
        : (packKind && it.thumb)
          ? h('div.asset-pack-thumb', null, h('img', { src: it.thumb, alt: '', draggable: false }))
          : h('div', { style: { height: '76px', borderRadius: '8px', background: 'rgba(255,255,255,0.05)', display: 'grid', placeItems: 'center' } }, svgIcon(isShot ? 'shot' : kind === 'shaderpacks' ? 'sun' : 'box', 26));
      return h('div.card.hoverable', {
        style: { padding: '8px', position: 'relative', cursor: canPreview ? 'zoom-in' : (isShot ? 'default' : 'pointer') },
        title: canPreview ? it.name + '（双击查看大图）' : it.name,
        onclick: () => {
          if (!isShot) window.smcl.openPath(it.path).catch((e) => window.Toast.error(e.message));
        },
        ondblclick: (e) => {
          if (!canPreview || (e.target && e.target.closest && e.target.closest('button'))) return;
          openShot(it);
        },
      },
        thumb,
        h('div', { style: { fontSize: '12px', fontWeight: '600', marginTop: '6px', wordBreak: 'break-all' } }, it.name),
        h('div.faint', { style: { fontSize: '11px' } }, (it.dir ? '文件夹' : fmtSize(it.size)) + ' · ' + fmtDate(it.mtime)),
        h('button.iconbtn', { title: '移到回收站', style: { position: 'absolute', right: '4px', top: '4px' }, onclick: (e) => { e.stopPropagation(); trash(it); }, ondblclick: (e) => e.stopPropagation() }, svgIcon('trash', 15)),
      );
    }
    function assetRow(it) {
      const canPreview = isShot && !it.dir;
      const packKind = kind === 'resourcepacks' || kind === 'shaderpacks';
      return h('div.dl-row', {
        style: { cursor: canPreview ? 'zoom-in' : (isShot ? 'default' : 'pointer') },
        title: canPreview ? it.name + '（双击查看大图）' : it.name,
        onclick: () => {
          if (!isShot) window.smcl.openPath(it.path).catch((e) => window.Toast.error(e.message));
        },
        ondblclick: (e) => {
          if (!canPreview || (e.target && e.target.closest && e.target.closest('button'))) return;
          openShot(it);
        },
      },
        packKind && it.thumb
          ? h('img.asset-row-thumb', { src: it.thumb, alt: '', draggable: false })
          : h('span', { style: { display: 'inline-flex', flex: 'none' } }, svgIcon(isShot ? 'shot' : kind === 'shaderpacks' ? 'sun' : 'box', 18)),
        h('div.grow', { style: { minWidth: 0 } },
          h('div', { style: { fontWeight: '600', fontSize: '13px', wordBreak: 'break-all' } }, it.name),
          h('div.faint', null, (it.dir ? '文件夹' : fmtSize(it.size)) + ' · ' + fmtDate(it.mtime)),
        ),
        h('button.btn.btn-ghost.btn-xs', { onclick: (e) => { e.stopPropagation(); trash(it); }, ondblclick: (e) => e.stopPropagation() }, svgIcon('trash', 15)),
      );
    }
    function draw() {
      window.Dom.clear(bodyBox);
      const items = sorted();
      if (!items.length) {
        bodyBox.append(h('div.empty', null, h('div.empty-icon', null, isShot ? svgIcon('shot', 34) : kind === 'shaderpacks' ? svgIcon('sun', 34) : svgIcon('box', 34)), isShot ? '这里还是空的 —— 进入游戏后按 F2 截图即可在这里看到' : '这里还是空的 —— 点「打开文件夹」把文件放进去'));
        return;
      }
      if (view === 'grid') {
        const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' } });
        for (const it of items) grid.append(assetCard(it));
        bodyBox.append(grid);
      } else {
        const listEl = h('div.col', { style: { gap: '6px' } });
        for (const it of items) listEl.append(assetRow(it));
        bodyBox.append(listEl);
      }
    }
    async function load() {
      window.Dom.clear(bodyBox).append(h('div.skeleton', { style: { height: '120px' } }));
      try { data = await window.smcl.instanceAssets(v.dir, v.id, kind); } catch (e) { window.Dom.clear(bodyBox).append(h('div.empty', null, String(e.message || e).replace(/^Error: /, ''))); return; }
      draw();
    }
    load();
    return pane;
  }

  function buildSettingsPane(v, onSaved) {
    const pane = h('div');
    pane.append(h('div.skeleton', { style: { height: '120px' } }));
    window.smcl.instanceGetSettings(v.dir, v.id).then((cfg) => {
      window.Dom.clear(pane);
      const settings = window.Store.get('settings') || {};
      const fileName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
      const pathLabel = (p) => {
        const parts = String(p || '').split(/[\\/]/).filter(Boolean);
        return parts.slice(-3).join('\\') || fileName(p);
      };
      const nameInput = h('input.input', { value: cfg.displayName || '', placeholder: '留空则使用实例目录名' });
      const jvmInput = h('input.input.mono', { value: cfg.jvmArgs || '', placeholder: '留空则使用全局设置' });
      const renameInput = h('input.input', { value: v.id });
      const isolateSel = h('select.select', null,
        h('option', { value: 'auto', selected: (cfg.isolate === undefined || cfg.isolate === 'auto') }, '跟随全局设置'),
        h('option', { value: 'true', selected: cfg.isolate === true }, '版本隔离'),
        h('option', { value: 'false', selected: cfg.isolate === false }, '共享目录'),
      );

      // Java：下拉选择（跟随全局 / 已检测列表），不再手填路径
      const javaSel = h('select.select.inst-java-select');
      const javaHint = h('div.field-hint');
      const fillJavaOptions = (preferred) => {
        const want = preferred !== undefined ? preferred : javaSel.value;
        const list = Array.isArray(window.Store.get('javaList')) ? window.Store.get('javaList') : [];
        const gPath = String(settings.javaPath || '').trim();
        window.Dom.clear(javaSel);
        javaSel.append(h('option', { value: '' }, gPath ? `跟随全局设置（全局指定：${pathLabel(gPath)}）` : '跟随全局设置（自动选择）'));
        const seen = new Set();
        for (const j of list) {
          if (!j || !j.path || seen.has(j.path)) continue;
          seen.add(j.path);
          const bits = [`Java ${j.major || '?'}`];
          if (j.version) bits.push(String(j.version));
          if (j.vendor) bits.push(String(j.vendor));
          if (j.source) bits.push(String(j.source));
          const tail = pathLabel(j.path);
          if (tail && !bits.includes(tail)) bits.push(tail);
          javaSel.append(h('option', { value: j.path, title: j.path }, bits.join(' · ')));
        }
        if (cfg.javaPath && !seen.has(cfg.javaPath)) {
          javaSel.append(h('option', { value: cfg.javaPath, title: cfg.javaPath }, `当前实例 Java · ${pathLabel(cfg.javaPath)}`));
        }
        const options = [...javaSel.options];
        const has = options.some((o) => o.value === want);
        if (has) javaSel.value = want;
        else if (want && want !== cfg.javaPath) {
          javaSel.append(h('option', { value: want, title: want }, `当前 Java · ${pathLabel(want)}`));
          javaSel.value = want;
        } else {
          javaSel.value = '';
        }
        javaHint.textContent = list.length
          ? `已检测到 ${list.length} 个 Java；实例专用设置优先于全局设置`
          : '未检测到 Java；可跟随全局设置，或到「设置 → Java 与性能」检测/下载';
      };
      fillJavaOptions(cfg.javaPath || '');
      if (!(Array.isArray(window.Store.get('javaList')) && window.Store.get('javaList').length)) {
        try {
          window.smcl.detectJava().then((list) => {
            window.Store.set({ javaList: Array.isArray(list) ? list : [] });
          }).catch(() => {});
        } catch {}
      }
      const stopJavaWatch = window.Store.on('javaList', () => {
        if (!javaSel.isConnected) { if (typeof stopJavaWatch === 'function') stopJavaWatch(); return; }
        fillJavaOptions();
      });

      // 内存分配：跟随全局 / 自动配置 / 自定义
      const physMB = Math.max(2048, Math.floor(((window.Store.state && window.Store.state.sysMemory) || 8 * 1073741824) / 1048576));
      const memCap = Math.max(2048, Math.min(65536, Math.floor((physMB * 0.9) / 512) * 512));
      const globalMem = Math.max(1024, Math.min(memCap, Math.round(Number(settings.memory) || 4096)));
      let instMemMode = ['global', 'auto', 'custom'].includes(cfg.memoryMode)
        ? cfg.memoryMode
        : (Number(cfg.memory) > 0 ? 'custom' : 'global');
      let customMem = Math.max(1024, Math.min(memCap, Math.round(Number(cfg.memory) || globalMem)));
      let lastUsage = null;
      let allocSeq = 0;
      let lastAllocMb = customMem;
      const fmtGiB1 = (bytes) => (Math.max(0, Number(bytes) || 0) / 1073741824).toFixed(1);
      const fmtGbFromMb = (mb) => (Math.max(0, Number(mb) || 0) / 1024).toFixed(1);
      const modsCount = Math.max(0, Number(v.mods) || 0);
      const radioName = 'inst-mem-mode-' + String(v.id || '').replace(/[^a-z0-9_-]/gi, '');
      const radios = {};
      const setRadio = (mode) => {
        if (radios.global) radios.global.checked = mode === 'global';
        if (radios.auto) radios.auto.checked = mode === 'auto';
        if (radios.custom) radios.custom.checked = mode === 'custom';
      };

      const sliderEl = h('input.slider.inst-mem-slider', {
        type: 'range', min: '1024', max: String(memCap), step: '512', value: String(customMem),
        oninput: (e) => {
          customMem = Math.max(1024, Math.min(memCap, Math.round(Number(e.target.value) || 1024)));
          paintSlider();
          if (instMemMode === 'custom') refreshAlloc();
        },
      });
      const customValEl = h('span.inst-mem-custom-val');
      const paintSlider = () => {
        const pct = memCap > 1024 ? ((customMem - 1024) / (memCap - 1024)) * 100 : 0;
        sliderEl.value = String(customMem);
        sliderEl.style.setProperty('--fill', Math.max(0, Math.min(100, pct)).toFixed(1) + '%');
        sliderEl.disabled = instMemMode !== 'custom';
        customValEl.textContent = fmtGbFromMb(customMem) + ' GB';
        customValEl.classList.toggle('is-active', instMemMode === 'custom');
      };

      const usedValEl = h('span.inst-mem-stat-val.inst-mem-used-val', null, '…');
      const allocValEl = h('span.inst-mem-stat-val.inst-mem-alloc-val', null, '…');
      const usedBarEl = h('div.inst-mem-bar-used');
      const allocBarEl = h('div.inst-mem-bar-alloc');
      const freeBarEl = h('div.inst-mem-bar-free');
      const paintUsage = () => {
        if (!memoryPanel || !memoryPanel.isConnected) return;
        if (!lastUsage) {
          usedValEl.textContent = '正在读取…';
          return;
        }
        const total = Number(lastUsage.total) || 0;
        const free = Math.max(0, Math.min(total, Number(lastUsage.free) || 0));
        const used = Math.max(0, Number(lastUsage.used) || (total - free));
        if (!total) {
          usedValEl.textContent = '读取失败';
          return;
        }
        const allocBytes = Math.max(0, lastAllocMb * 1048576);
        const usable = Math.min(allocBytes, free);
        const usedRatio = Math.max(0, Math.min(1, used / total));
        const allocRatio = Math.max(0, Math.min(1 - usedRatio, usable / total));
        const freeRatio = Math.max(0, 1 - usedRatio - allocRatio);
        usedBarEl.style.width = (usedRatio * 100).toFixed(2) + '%';
        allocBarEl.style.width = (allocRatio * 100).toFixed(2) + '%';
        freeBarEl.style.width = (freeRatio * 100).toFixed(2) + '%';
        allocBarEl.classList.toggle('is-short', allocBytes > free + 1048576);
        usedValEl.textContent = fmtGiB1(used) + ' GB / ' + fmtGiB1(total) + ' GB';
        allocValEl.textContent = fmtGbFromMb(lastAllocMb) + ' GB';
      };

      const refreshAlloc = async () => {
        const seq = ++allocSeq;
        const mode = instMemMode;
        let mb = customMem;
        if (mode === 'global') {
          if (settings.autoMemory) {
            try { mb = Number(await window.smcl.memoryAuto(modsCount)); } catch {}
            if (!Number.isFinite(mb) || mb <= 0) mb = globalMem;
          } else {
            mb = globalMem;
          }
        } else if (mode === 'auto') {
          try { mb = Number(await window.smcl.memoryAuto(modsCount)); } catch { mb = globalMem; }
          if (!Number.isFinite(mb) || mb <= 0) mb = globalMem;
        }
        if (seq !== allocSeq) return;
        lastAllocMb = Math.max(256, Math.round(mb));
        paintUsage();
      };

      const refreshUsage = async () => {
        try { lastUsage = await window.smcl.memoryUsage(); } catch {}
        if (memoryPanel && memoryPanel.isConnected) paintUsage();
      };

      const setInstMemMode = (mode) => {
        instMemMode = ['global', 'auto', 'custom'].includes(mode) ? mode : 'global';
        setRadio(instMemMode);
        paintSlider();
        refreshAlloc();
      };

      const makeRadio = (mode, label) => h('label.inst-mem-option', null,
        (() => {
          const r = h('input.inst-mem-radio', {
            type: 'radio', name: radioName, value: mode,
            checked: instMemMode === mode,
            onchange: () => setInstMemMode(mode),
          });
          radios[mode] = r;
          return r;
        })(),
        h('span.inst-mem-option-label', null, label),
      );

      const globalLabel = settings.autoMemory
        ? '跟随全局设置（自动分配）'
        : '跟随全局设置（当前 ' + globalMem + ' MB）';
      const customRow = h('div.inst-mem-custom-row', null,
        makeRadio('custom', '自定义'),
        h('div.inst-mem-slider-wrap', null, sliderEl, customValEl),
      );
      const memOptimizeSel = h('select.select.inst-mem-optimize-select', null,
        h('option', { value: 'global', selected: !['on', 'off'].includes(cfg.memoryOptimize) }, '跟随全局设置'),
        h('option', { value: 'on', selected: cfg.memoryOptimize === 'on' }, '开启'),
        h('option', { value: 'off', selected: cfg.memoryOptimize === 'off' }, '关闭'),
      );
      const memoryPanel = h('div.inst-mem-panel', null,
        h('div.inst-mem-options', null,
          makeRadio('global', globalLabel),
          makeRadio('auto', '自动配置'),
          customRow,
        ),
        h('div.inst-mem-opt-row', null,
          h('span.inst-mem-opt-label', null, '启动游戏前进行内存优化'),
          memOptimizeSel,
        ),
        h('div.inst-mem-stats', null,
          h('div.inst-mem-stats-labels', null,
            h('span', null, '已使用内存'),
            h('span', null, '游戏分配'),
          ),
          h('div.inst-mem-status-bar', null, usedBarEl, allocBarEl, freeBarEl),
          h('div.inst-mem-stats-values', null, usedValEl, allocValEl),
        ),
      );
      setRadio(instMemMode);
      paintSlider();
      refreshUsage();
      refreshAlloc();
      const usageTimer = setInterval(() => {
        if (!memoryPanel.isConnected) { clearInterval(usageTimer); return; }
        refreshUsage();
      }, 3000);

      pane.append(h('div.card.inst-settings-card', null,
        h('div.field', null, h('span.field-label', null, '显示名'), nameInput),
        h('div.field', null,
          h('span.field-label', null, 'Java（此实例专用）'),
          javaSel,
          javaHint,
        ),
        h('div.field', null,
          h('span.field-label', null, '内存分配（此实例专用）'),
          memoryPanel,
        ),
        h('div.field', null, h('span.field-label', null, 'JVM 参数'), jvmInput),
        h('div.field', null, h('span.field-label', null, '版本隔离'), isolateSel),
        h('hr.divider'),
        h('div.field', null, h('span.field-label', null, '重命名实例（目录与文件同步改名）'), renameInput),
        h('div.row.mt-12', null,
          h('button.btn.btn-danger.btn-sm.pressable', { onclick: async () => {
            const newId = (renameInput.value || '').trim();
            if (!newId || newId === v.id) return window.Toast.warn('请输入新实例名');
            try {
              await window.smcl.instanceRename(v.dir, v.id, newId);
              window.Toast.success('已改名 → ' + newId);
              window.app.refreshInstalled();
              selectedId = newId;
              if (onSaved) onSaved();
            } catch (e) { window.Toast.error(e.message.replace(/^Error: /, '')); }
          } }, '应用改名'),
          h('span.spacer'),
          h('button.btn.btn-primary.pressable', { onclick: async () => {
            try {
              await window.smcl.instanceSaveSettings(v.dir, v.id, {
                displayName: nameInput.value.trim(),
                javaPath: javaSel.value,
                memoryMode: instMemMode,
                memory: customMem,
                memoryOptimize: memOptimizeSel.value,
                jvmArgs: jvmInput.value,
                isolate: isolateSel.value === 'auto' ? 'auto' : isolateSel.value === 'true',
              });
              window.Toast.success('实例设置已保存');
              window.app.refreshInstalled();
              if (onSaved) onSaved();
            } catch (e) { window.Toast.error(e.message.replace(/^Error: /, '')); }
          } }, '保存设置'),
        ),
      ));
    }).catch((e) => { window.Dom.clear(pane).append(h('div.empty', null, e.message)); });
    return pane;
  }

  function buildLogsPane(v) {
    const pane = h('div.ilog-pane');
    let allLines = [];
    let meta = { file: '', exists: false, total: 0, start: 1 };
    let lastSig = '';
    let firstLoad = true;
    let loading = false;
    let timer = null;
    let expanded = null;
    let source = 'live';
    let wrap = true;
    const filters = { error: true, warn: true, info: true };

    const searchInput = h('input.input.ilog-search-input', {
      type: 'text',
      placeholder: '搜索日志',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': '搜索日志',
      oninput: window.Dom.debounce(() => draw(), 120),
    });
    const sourceSel = h('select.select.ilog-source', {
      title: '日志范围',
      onchange: () => {
        source = sourceSel.value === 'full' ? 'full' : 'live';
        lastSig = '';
        load(false);
      },
    },
      h('option', { value: 'live', selected: true }, '实时日志'),
      h('option', { value: 'full' }, '完整日志'),
    );
    const chipsEl = h('div.ilog-chips', null, [['error', '错误'], ['warn', '警告'], ['info', '信息']].map(([id, label]) => {
      const btn = h('button.ilog-chip.' + id + '.active', {
        type: 'button',
        onclick: () => {
          filters[id] = !filters[id];
          btn.classList.toggle('active', filters[id]);
          draw();
        },
      }, label);
      return btn;
    }));
    const wrapBtn = h('button.ilog-tool.active', {
      type: 'button',
      title: '自动换行',
      onclick: () => { wrap = !wrap; wrapBtn.classList.toggle('active', wrap); draw(); },
    }, svgIcon('wrap', 15), '换行');
    const fontSel = h('select.select.ilog-font', {
      title: '日志字号',
      onchange: () => draw(),
    }, ...['11px', '12px', '13px', '14px', '15px', '16px'].map((sz) => h('option', { value: sz, selected: sz === '12px' }, sz)));
    const clearBtn = h('button.ilog-tool.danger', { type: 'button', onclick: () => doClear() }, svgIcon('trash', 15), '清除');
    const exportBtn = h('button.ilog-tool', { type: 'button', onclick: () => doExport() }, svgIcon('download', 15), '导出');
    const shareBtn = h('button.ilog-tool', { type: 'button', onclick: () => doShare() }, svgIcon('share', 15), '分享');
    const expandBtn = h('button.ilog-tool', { type: 'button', onclick: () => openExpanded() }, svgIcon('expand', 15), '展开');
    const logList = h('div.ilog-list');
    const emptyEl = h('div.ilog-empty', null, '正在读取日志…');
    const logPanel = h('div.ilog-panel', null, logList, emptyEl);
    const fileEl = h('div.ilog-file.ellipsis.mono', { title: '' }, '');

    const levelOf = (line) => {
      const text = String(line || '');
      if (/(?:^|[\\/\s\[])(ERROR|FATAL|SEVERE)(?:\]|\s|:|$)|Exception(?:\b|:)|Error:|游戏进程错误|退出码\s+[1-9]/i.test(text)) return 'error';
      if (/(?:^|[\\/\s\[])(WARN|WARNING)(?:\]|\s|:|$)|警告/i.test(text)) return 'warn';
      return 'info';
    };
    function appendTokens(target, text) {
      const str = String(text || '');
      const re = /\[([^\[\]]{1,100})\]/g;
      let last = 0;
      let m;
      while ((m = re.exec(str))) {
        if (m.index > last) target.append(str.slice(last, m.index));
        const inner = m[1];
        let cls = 'ilog-brk';
        if (/^\d{1,2}:\d{2}:\d{2}/.test(inner)) cls += ' ilog-time';
        else if (/(^|\/)(ERROR|FATAL|SEVERE)\b/i.test(inner)) cls += ' ilog-err';
        else if (/(^|\/)(WARN|WARNING)\b/i.test(inner)) cls += ' ilog-warn';
        else if (/(^|\/)(INFO|DEBUG|TRACE)\b/i.test(inner)) cls += ' ilog-info';
        else if (/启动器/.test(inner)) cls += ' ilog-main';
        target.append(h('span', { className: cls }, '[' + inner + ']'));
        last = re.lastIndex;
      }
      if (last < str.length) target.append(str.slice(last));
    }
    function filteredLines() {
      const q = (searchInput.value || '').trim().toLowerCase();
      const out = [];
      for (let i = 0; i < allLines.length; i += 1) {
        const line = allLines[i];
        const lvl = levelOf(line);
        if (!filters[lvl]) continue;
        if (q && !line.toLowerCase().includes(q)) continue;
        out.push({ line, lvl, num: (meta.start || 1) + i });
      }
      return out;
    }
    function renderInto(listEl, items) {
      window.Dom.clear(listEl);
      if (!allLines.length) return;
      if (!items.length) {
        listEl.append(h('div.ilog-empty-inline', null, '没有匹配的日志'));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const textEl = h('span.ilog-text');
        appendTokens(textEl, item.line);
        frag.append(h('div.ilog-line.lvl-' + item.lvl, null,
          h('span.ilog-num', null, String(item.num)),
          textEl,
        ));
      }
      listEl.append(frag);
    }
    function draw(options = {}) {
      const items = filteredLines();
      const fontSize = fontSel.value || '12px';
      logPanel.style.setProperty('--ilog-font', fontSize);
      logList.classList.toggle('wrap', wrap);
      renderInto(logList, items);
      emptyEl.hidden = allLines.length > 0;
      logList.hidden = allLines.length === 0;
      if (!allLines.length && !loading) {
        emptyEl.textContent = meta.exists === false ? '这个实例还没有日志 —— 启动一次游戏后这里会显示日志' : '暂无日志';
      }
      fileEl.textContent = meta.file || '';
      fileEl.title = meta.file || '';
      if (expanded && expanded.list.isConnected) {
        expanded.panel.style.setProperty('--ilog-font', fontSize);
        expanded.list.classList.toggle('wrap', wrap);
        renderInto(expanded.list, items);
        const exFile = expanded.overlay.querySelector('.ilog-ex-file');
        if (exFile) { exFile.textContent = meta.file || ''; exFile.title = meta.file || ''; }
      }
      if (options.scrollBottom) {
        requestAnimationFrame(() => {
          logPanel.scrollTop = logPanel.scrollHeight;
          if (expanded && expanded.panel.isConnected) expanded.panel.scrollTop = expanded.panel.scrollHeight;
        });
      }
    }
    function currentText() {
      return filteredLines().map((x) => x.line).join('\n');
    }
    async function load(silent) {
      if (loading) return;
      loading = true;
      let r;
      try {
        const limit = source === 'full' ? 5000 : 1200;
        r = await window.smcl.instanceLog(v.dir, v.id, limit);
      } catch (e) {
        loading = false;
        if (pane.isConnected && !allLines.length) {
          emptyEl.hidden = false;
          logList.hidden = true;
          emptyEl.textContent = '读取日志失败：' + String((e && e.message) || e).replace(/^Error: /, '');
        }
        return;
      }
      loading = false;
      const lines = Array.isArray(r && r.lines) ? r.lines : [];
      const total = Number(r && r.total) || lines.length;
      const start = Number(r && r.start) || 1;
      meta = { file: (r && r.file) || '', exists: Boolean(r && r.exists), total, start };
      const sig = [source, meta.exists, lines.length, total, start, lines[0] || '', lines[lines.length - 1] || ''].join('|');
      if (firstLoad || sig !== lastSig) {
        const nearBottom = firstLoad || (logPanel.scrollHeight - logPanel.scrollTop - logPanel.clientHeight < 90);
        firstLoad = false;
        lastSig = sig;
        allLines = lines;
        draw({ scrollBottom: !silent || nearBottom });
      } else if (!pane.isConnected || !allLines.length) {
        draw();
      }
    }
    async function doClear() {
      if (!allLines.length) { window.Toast.info('暂无日志可清除'); return; }
      const ok = await window.Modal.confirm({
        title: '清空实例日志',
        message: `确定清空「${v.displayName || v.id}」的日志文件吗？`,
        detail: '只会删除这个实例的日志，不影响其它实例。',
        danger: true,
        okText: '清空',
      });
      if (!ok) return;
      try {
        await window.smcl.instanceLogClear(v.dir, v.id);
        allLines = [];
        meta = { ...meta, total: 0, start: 1, exists: false };
        lastSig = '';
        window.Toast.success('实例日志已清空');
        if (expanded && expanded.close) expanded.close();
        draw();
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    }
    async function doExport() {
      if (!allLines.length) { window.Toast.info('暂无日志可导出'); return; }
      try {
        const r = await window.smcl.instanceLogExport(v.dir, v.id);
        if (!r || r.canceled) return;
        if (r.ok) window.Toast.success('日志已导出：' + r.file);
        else window.Toast.error(r.error || '导出失败');
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    }
    async function doShare() {
      const text = currentText();
      if (!text) { window.Toast.info('当前没有可分享的日志'); return; }
      const MAX = 300 * 1024;
      const clipped = text.length > MAX;
      try {
        await window.smcl.clipboardWrite(clipped ? text.slice(0, MAX) + '\n…（已截断）' : text);
        window.Toast.success(clipped ? '日志较长，已复制前 300KB' : '日志已复制到剪贴板，可直接分享');
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    }
    function openExpanded() {
      if (expanded) return;
      const closeBtn = h('button.iconbtn', { title: '收起 (Esc)', onclick: () => close() }, '×');
      const exList = h('div.ilog-list.ilog-ex-list');
      const exPanel = h('div.ilog-panel.ilog-ex-panel', null, exList);
      const overlay = h('div.ilog-expand-overlay', { role: 'dialog', 'aria-modal': 'true' },
        h('div.ilog-ex-head', null,
          h('div.ilog-ex-title-wrap', null,
            h('div.ilog-ex-title', null, '实例日志 · ' + (v.displayName || v.id)),
            h('div.ilog-ex-file.mono.ellipsis', { title: meta.file || '' }, meta.file || ''),
          ),
          closeBtn,
        ),
        exPanel,
      );
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
      };
      const close = () => {
        if (!expanded) return;
        document.removeEventListener('keydown', onKey, true);
        overlay.classList.add('out');
        setTimeout(() => overlay.remove(), 180);
        expanded = null;
      };
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
      document.addEventListener('keydown', onKey, true);
      document.body.append(overlay);
      expanded = { overlay, panel: exPanel, list: exList, close };
      draw({ scrollBottom: true });
    }

    pane.append(
      h('div.ilog-toolbar-top', null,
        h('div.ilog-search', null, svgIcon('search', 15), searchInput),
        sourceSel,
      ),
      h('div.ilog-toolbar', null,
        chipsEl,
        h('span.spacer'),
        wrapBtn,
        fontSel,
        clearBtn,
        exportBtn,
        shareBtn,
        expandBtn,
      ),
      fileEl,
      logPanel,
    );
    load(false);
    timer = setInterval(() => {
      if (!pane.isConnected) {
        clearInterval(timer);
        timer = null;
        if (expanded && expanded.close) expanded.close();
        return;
      }
      if (source === 'live') load(true);
    }, 1500);
    return pane;
  }

  // ---------------------------------------------------------- 实例设置弹窗（复用共享构建器）
  function openInstanceSettings(v, initialTab) {
    const TABS = [['settings', '设置'], ['worlds', '世界'], ['resourcepacks', '资源包'], ['shaderpacks', '光影'], ['screenshots', '截图'], ['logs', '日志']];
    let tab = initialTab || 'settings';
    const seg = h('div.seg', { style: { marginBottom: '12px' } });
    const host = h('div');
    function show() {
      seg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
      window.Dom.clear(host);
      if (tab === 'settings') host.append(buildSettingsPane(v, () => {}));
      else if (tab === 'worlds') host.append(buildWorldsPane(v));
      else if (tab === 'resourcepacks' || tab === 'shaderpacks' || tab === 'screenshots') host.append(buildAssetsPane(v, tab));
      else host.append(buildLogsPane(v));
    }
    for (const [k, label] of TABS) {
      seg.append(h('button.seg-item' + (tab === k ? '.active' : ''), { dataset: { tab: k }, onclick: () => { tab = k; show(); } }, label));
    }
    modalRef = window.Modal.open({
      title: '实例设置 · ' + (v.displayName || v.id),
      size: 'lg',
      body: (el) => { el.append(seg, host); show(); },
    });
  }

  // ---------------------------------------------------------- 实例详情页（右侧）
  let detailTab = '概览';
  const DETAIL_TABS = ['概览', '世界', '模组', '资源包', '原理图', '光影', '截图', '日志', '设置', '导出'];

  function openDetail(v, tab) {
    selectedId = v.id;
    selectedDir = v.dir || '';
    window.Store.set({ selectedInstance: v.id, selectedInstanceDir: selectedDir });
    detailTab = tab || '概览';
    if (window.app.current !== 'versions') window.app.goto('versions');
    else drawAll();
  }

  function detailView(v) {
    const hid = isHiddenInst(v);
    const el = h('div.ver-detail');
    el.append(h('div.ver-detail-head', null,
      h('div.ver-detail-title', null,
        v.icon
          ? h('img.ver-detail-icon', { src: v.icon, alt: '', draggable: false })
          : h('span.loader-mini', { style: { width: '26px', flex: 'none' }, innerHTML: window.LoaderIcon.svg(v.loader, 26) }),
        h('span.ellipsis', { title: v.id }, v.displayName || v.id),
        hid ? h('span.badge', null, '已隐藏') : null,
      ),
      h('span.spacer'),
      h('button.btn.btn-sm.pressable', {
        title: '把该实例设为首页启动实例',
        onclick: () => { window.setLaunchTarget(v.id, v.dir); window.Toast.success('已设为启动实例：' + (v.displayName || v.id)); },
      }, '设为启动实例'),
      h('button.btn.btn-primary.btn-sm.pressable', { onclick: () => launchOne(v) }, svgIcon('play', 14), '启动实例'),
    ));
    const seg = h('div.seg.ver-detail-tabs');
    const bodyEl = h('div.ver-detail-body');
    function show() {
      seg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x.dataset.tab === detailTab));
      window.Dom.clear(bodyEl);
      if (detailTab === '概览') bodyEl.append(buildOverviewPane(v));
      else if (detailTab === '世界') bodyEl.append(buildWorldsPane(v));
      else if (detailTab === '模组') bodyEl.append(buildModsPane(v));
      else if (detailTab === '资源包') bodyEl.append(buildAssetsPane(v, 'resourcepacks'));
      else if (detailTab === '光影') bodyEl.append(buildAssetsPane(v, 'shaderpacks'));
      else if (detailTab === '截图') bodyEl.append(buildAssetsPane(v, 'screenshots'));
      else if (detailTab === '日志') bodyEl.append(buildLogsPane(v));
      else if (detailTab === '原理图') bodyEl.append(h('div.empty', null, h('div.empty-icon', null, svgIcon('grid', 34)), '原理图目录暂未发现内容'));
      else if (detailTab === '导出') {
        if (window.Pages.packs && window.Pages.packs.buildExportPanel) bodyEl.append(window.Pages.packs.buildExportPanel(v));
        else bodyEl.append(h('div.empty', null, '导出模块尚未加载'));
      } else bodyEl.append(buildSettingsPane(v, () => drawAll()));
    }
    for (const t of DETAIL_TABS) {
      seg.append(h('button.seg-item' + (detailTab === t ? '.active' : ''), { dataset: { tab: t }, onclick: () => { detailTab = t; show(); } }, t));
    }
    el.append(seg, bodyEl);
    show();
    return el;
  }

  // ---------------------------------------------------------- Mod 管理弹窗（PCL 风格）
  // ---------------------------------------------------------- Mod 管理（详情页「模组」标签 / 弹窗共用）
  function buildModsPane(v) {
    // 隔离实例的 mods 在 versions/<id>/mods，共享实例在游戏根目录
    const modsDirOf = () => (v.isolated ? [instPathOf(v), 'mods'] : [v.dir, 'mods']).join('\\');
    const host = h('div');
    let searchEl = null;
    let allMods = [];
    let filterMode = 'all';
    let updateChecking = false;
    let updateChecked = false;
    let updateRun = 0;
    let tabsEl = null;

    const errMsg = (e) => String((e && e.message) || e).replace(/^Error: /, '');
    const modTitle = (m) => m.modName || m.name || m.fileName || '未命名模组';

    function modIconEl(m, size = 34) {
      if (m.icon) {
        return h('div.mod-icon', null,
          h('img', {
            src: m.icon,
            alt: '',
            style: {
              width: size + 'px', height: size + 'px', borderRadius: Math.max(6, Math.round(size * 0.2)) + 'px',
              imageRendering: 'pixelated', display: 'block', objectFit: 'cover',
            },
          }),
        );
      }
      return h('div.mod-icon', null, h('div.mod-icon-fallback', {
        style: { width: size + 'px', height: size + 'px', borderRadius: Math.max(6, Math.round(size * 0.2)) + 'px' },
      }, svgIcon('box', Math.max(16, Math.round(size * 0.47)))));
    }

    async function revealMod(m) {
      try {
        if (window.smcl.modsReveal) await window.smcl.modsReveal(m.file);
        else await window.smcl.openPath(modsDirOf());
      } catch (e) {
        window.Toast.error(errMsg(e));
      }
    }

    function openModDetail(m) {
      const title = modTitle(m);
      let modal = null;
      const infoRow = (label, value) => h('div.mod-detail-row', null,
        h('span.mod-detail-label', null, label),
        h('span.mod-detail-value', null, value || '—'),
      );
      const update = m.__update;
      modal = window.Modal.open({
        title: '模组详情',
        body: (el) => el.append(
          h('div.mod-detail-head', null,
            modIconEl(m, 48),
            h('div.mod-detail-headmain', null,
              h('div.mod-detail-name', { title }, title),
              h('div.mod-detail-file', { title: m.file || '' }, m.fileName || m.file || ''),
              h('div.mod-detail-badges', null,
                h('span.badge.' + (m.enabled ? 'badge-green' : 'badge-orange'), null, m.enabled ? '已启用' : '已禁用'),
                m.version ? h('span.badge', null, 'v' + m.version) : null,
                update ? h('span.badge.badge-blue', { title: '发现新版本：' + (update.versionNumber || update.filename || '') }, '可更新') : null,
              ),
            ),
          ),
          h('div.mod-detail-list', null,
            infoRow('作者', m.authors),
            infoRow('版本', m.version),
            infoRow('文件大小', m.size ? fmtSize(m.size) : ''),
            infoRow('修改时间', m.mtime ? fmtDateTime(m.mtime) : ''),
            update ? infoRow('可用更新', [update.versionNumber, update.filename].filter(Boolean).join(' · ') || '有新版本') : null,
            infoRow('文件路径', m.file),
          ),
          m.description ? h('div.mod-detail-desc', null,
            h('div.mod-detail-desc-title', null, '简介'),
            h('div.mod-detail-desc-body', null, m.description),
          ) : null,
        ),
        footer: [
          h('button.btn', { type: 'button', onclick: () => revealMod(m) }, svgIcon('folder', 14), '打开所在位置'),
          h('span.spacer'),
          h('button.btn.btn-primary', { type: 'button', onclick: () => modal.close(true) }, '关闭'),
        ],
      });
    }

    function currentList() {
      const q = (searchEl && searchEl.value ? searchEl.value : '').toLowerCase();
      let rows = allMods;
      if (filterMode === 'enabled') rows = rows.filter((m) => m.enabled);
      else if (filterMode === 'disabled') rows = rows.filter((m) => !m.enabled);
      else if (filterMode === 'updatable') rows = rows.filter((m) => Boolean(m.__update));
      if (!q) return rows;
      return rows.filter((m) =>
        ((m.modName || m.name) + ' ' + (m.version || '') + ' ' + (m.authors || '') + ' ' + m.fileName + ' ' + (m.description || ''))
          .toLowerCase().includes(q));
    }

    function tabCount(key) {
      if (key === 'all') return allMods.length;
      if (key === 'enabled') return allMods.filter((m) => m.enabled).length;
      if (key === 'disabled') return allMods.filter((m) => !m.enabled).length;
      if (key === 'updatable') {
        if (updateChecking) return '…';
        if (!updateChecked) return '';
        return allMods.filter((m) => Boolean(m.__update)).length;
      }
      return '';
    }

    function paintTabs() {
      if (!tabsEl) return;
      window.Dom.clear(tabsEl);
      const TABS = [
        ['all', '全部'],
        ['enabled', '启用'],
        ['disabled', '禁用'],
        ['updatable', '可更新'],
      ];
      for (const [key, label] of TABS) {
        const n = tabCount(key);
        tabsEl.append(h('button.mod-filter-tab' + (filterMode === key ? '.active' : ''), {
          type: 'button',
          title: key === 'updatable' && !updateChecked ? '点击检查可更新模组' : '',
          onclick: () => {
            if (filterMode === key && key !== 'updatable') return;
            filterMode = key;
            paintTabs();
            if (key === 'updatable' && !updateChecked && !updateChecking) checkUpdates();
            else drawRows();
          },
        },
          h('span', null, label + (n === '' ? '' : ' (' + n + ')')),
        ));
      }
    }

    async function checkUpdates() {
      if (updateChecking) return;
      updateChecking = true;
      updateChecked = false;
      const run = ++updateRun;
      paintTabs();
      drawRows();
      const list = allMods.filter((m) => m.enabled);
      let cursor = 0;
      const worker = async () => {
        for (;;) {
          if (run !== updateRun || !host.isConnected) return;
          const m = list[cursor++];
          if (!m) return;
          try {
            const r = await window.smcl.modsCheckUpdate(m.file, v.mcVersion || '');
            m.__update = r && r.latest ? r.latest : null;
          } catch {
            m.__update = null;
          }
          if (run !== updateRun || !host.isConnected) return;
          if (filterMode === 'updatable') drawRows();
          paintTabs();
        }
      };
      const count = Math.min(4, Math.max(1, list.length));
      await Promise.all(Array.from({ length: count }, () => worker()));
      if (run !== updateRun) return;
      updateChecking = false;
      updateChecked = true;
      paintTabs();
      drawRows();
    }

    async function loadList() {
      window.Dom.clear(host).append(h('div.skeleton', { style: { height: '160px' } }));
      try {
        allMods = await window.smcl.modsList(v.dir, v.id);
      } catch (e) {
        window.Dom.clear(host).append(h('div.empty', null, errMsg(e)));
        return;
      }
      updateRun += 1;
      filterMode = 'all';
      updateChecking = false;
      updateChecked = false;
      window.Dom.clear(host);
      searchEl = h('input.input.mod-search', {
        placeholder: '搜索模组（名称 / 作者 / 版本）…',
        oninput: window.Dom.debounce(() => drawRows(), 160),
      });
      tabsEl = h('div.mod-filter-tabs');
      host.append(
        h('div.row.mod-toolbar', null,
          searchEl,
          h('span.spacer'),
          h('button.btn.btn-sm.pressable', {
            onclick: () => window.smcl.openPath(modsDirOf()).catch((e) => window.Toast.error(errMsg(e))),
          }, svgIcon('folder', 14), '打开 mods 文件夹'),
        ),
        tabsEl,
        h('div.row.mod-table-head', null,
          h('div.mod-icon'),
          h('div.grow', null, '名称'),
          h('div.mod-ver', null, '版本'),
          h('div.mod-ops', null, '操作'),
        ),
        h('div.col.mod-table-body', { style: { gap: '8px' } }),
        h('div.faint.mt-8.mod-summary'),
      );
      paintTabs();
      drawRows();
    }

    function drawRows() {
      const body = host.querySelector('.mod-table-body');
      const summary = host.querySelector('.mod-summary');
      if (!body) return;
      window.Dom.clear(body);
      const rows = currentList();
      if (!rows.length) {
        let msg;
        if (!allMods.length) msg = '这个实例还没有装 Mod — 去「资源」页搜索安装，或把 .jar 拖进 mods 文件夹';
        else if (filterMode === 'updatable' && updateChecking) msg = '正在检查模组更新…';
        else if (filterMode === 'updatable' && updateChecked) msg = '没有发现可更新的模组';
        else if (filterMode === 'updatable') msg = '点击「可更新」开始检查模组更新';
        else if (searchEl && searchEl.value.trim()) msg = '没有匹配的模组';
        else msg = '该分类下没有模组';
        body.append(h('div.empty', null, msg));
        if (summary) summary.textContent = '';
        return;
      }
      for (const m of rows) body.append(modRow(m));
      const enabledCount = allMods.filter((m) => m.enabled).length;
      if (summary) summary.textContent = `共 ${allMods.length} 个 · 启用 ${enabledCount} · 禁用 ${allMods.length - enabledCount}`;
    }

    function modRow(m) {
      const sw = h('button.switch' + (m.enabled ? '.on' : ''), {
        title: m.enabled ? '禁用' : '启用',
        onclick: async (e) => {
          e.stopPropagation();
          sw.disabled = true;
          try {
            const r = await window.smcl.modsToggle(m.file, !m.enabled);
            if (r && typeof r.enabled === 'boolean') m.enabled = r.enabled;
            else m.enabled = !m.enabled;
            if (r && r.file) {
              m.file = r.file;
              m.fileName = String(r.file).split(/[\\/]/).pop();
            }
            window.Toast.success((m.enabled ? '已启用：' : '已禁用：') + modTitle(m));
            drawRows();
          } catch (err) {
            window.Toast.error(errMsg(err));
            sw.disabled = false;
          }
        },
      });
      const opBtn = (iconName, title, fn, extraClass) => h('button.iconbtn.mod-op-btn' + (extraClass ? '.' + extraClass : ''), {
        type: 'button',
        title,
        'aria-label': title,
        onclick: (e) => { e.stopPropagation(); fn(); },
      }, svgIcon(iconName, 16));
      const update = m.__update;
      return h('div.row.dl-row.mod-row' + (m.enabled ? '' : '.is-disabled'), { style: { gap: '12px' }, dataset: { mod: m.fileName || '' } },
        modIconEl(m, 34),
        h('div.grow.mod-main', { style: { minWidth: 0 } },
          h('div.mod-name', null,
            h('span.mod-name-text', { title: modTitle(m) }, modTitle(m)),
            m.authors ? h('span.mod-author', null, ' · ' + m.authors) : null,
          ),
          h('div.mod-desc.ellipsis', { title: m.description || m.fileName || '' }, m.description || m.fileName || ''),
        ),
        h('div.mod-ver.tnum', { title: m.fileName || '' },
          update ? h('span.mod-update-badge', { title: '可更新到 ' + (update.versionNumber || update.filename || '') }, '可更新') : null,
          h('span', null, m.version || '—'),
        ),
        h('div.mod-ops', null,
          opBtn('info', '详情', () => openModDetail(m), 'mod-op-info'),
          opBtn('folder', '打开所在位置', () => revealMod(m), 'mod-op-folder'),
          sw,
          opBtn('trash', '删除', async () => {
            try {
              await window.smcl.modsDelete(m.file);
              allMods = allMods.filter((x) => x !== m);
              window.Toast.success('已移入回收站：' + modTitle(m));
              paintTabs();
              drawRows();
            } catch (err) { window.Toast.error(errMsg(err)); }
          }, 'mod-op-delete'),
        ),
      );
    }

    loadList();
    return host;
  }

  function openModManager(v) {
    window.Modal.open({
      title: 'Mod 管理 · ' + (v.displayName || v.id),
      size: 'lg',
      body: (el) => el.append(buildModsPane(v)),
    });
  }

  async function launchOne(v) {
    try {
      await window.LaunchFeedback.run(
        () => window.smcl.launch(v.id, v.dir),
        { title: '正在启动游戏…', success: '游戏启动成功', id: v.id, dir: v.dir }
      );
      // 首页启动卡跟随刚启动的实例（并持久化，重启后仍保持）
      window.setLaunchTarget(v.id, v.dir);
      window.app.goto('home');
    } catch {}
  }

  async function repairOne(v) {
    const bar = v && null;
    window.Toast.info(`开始体检 ${v.id}…`);
    try {
      const r = await window.smcl.repair(v.id, v.dir);
      if (r.ok) window.Toast.success(r.fixed ? `修复完成：补齐 ${r.fixed} 个文件` : '依赖完整，无需修复');
      else window.Toast.error(`仍有 ${r.remaining.length} 个文件未补齐，可尝试切换下载源后重试`);
      window.app.refreshInstalled();
    } catch (e) {
      window.Toast.error(e.message.replace(/^Error: /, ''));
    }
  }

  async function deleteOne(v) {
    const ok = await window.Modal.confirm({
      title: '删除实例',
      message: `确定删除实例「${v.id}」吗？`,
      detail: `${v.dir}\\versions\\${v.id}（将移入回收站，可恢复）`,
      okText: '移入回收站',
      danger: true,
    });
    if (!ok) return;
    const key = instKey(v);
    if (deletingKeys.has(key)) return;
    // 大实例移入回收站可能要几秒：按目录+实例名隐藏并给出反馈，刷新列表不会让旧条目重新冒出来。
    deletingKeys.add(key);
    if (selectedId === v.id && (!selectedDir || selectedDir === v.dir)) {
      selectedId = '';
      selectedDir = '';
      window.Store.set({ selectedInstance: '', selectedInstanceDir: '' });
    }
    drawAll();
    window.Toast.info('正在移入回收站…');
    try {
      await window.smcl.deleteVersion(v.id, v.dir);
      // 等刷新真正完成后再移除标记并重绘，避免目录监听与删除完成后的刷新互相覆盖。
      await window.app.refreshInstalled(true);
      const currentInstalled = window.Store.get('installed') || [];
      if (currentInstalled.some((x) => instKey(x) === key)) {
        window.Store.set({ installed: currentInstalled.filter((x) => instKey(x) !== key) });
      }
      deletingKeys.delete(key);
      drawAll();
      window.Toast.success('已移入回收站');
    } catch (e) {
      deletingKeys.delete(key);
      try { await window.app.refreshInstalled(true); } catch {}
      drawAll();
      window.Toast.error(e.message.replace(/^Error: /, ''));
    }
  }

  async function importPackFlow() {
    if (window.Pages.packs && window.Pages.packs.pickPackFlow) return window.Pages.packs.pickPackFlow();
    window.Toast.warn('整合包模块尚未加载');
  }

  async function addDirFlow() {
    try {
      const res = await window.smcl.addDir();
      if (!res) return; // 用户取消选择：不弹成功提示
      if (res && res.settings) window.Store.set({ settings: res.settings });
      if (res && res.already) {
        window.Toast.info('该目录已在列表中');
      } else {
        window.Toast.success('目录已添加' + (res && res.added ? '：' + res.added : ''));
        detailNodeCache.clear();
        await window.app.refreshInstalled();
        drawAll();
      }
    } catch (e) {
      window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
    }
  }

  async function removeDirFlow(dir, label) {
    const ok = await window.Modal.confirm({
      title: '移除目录',
      message: `确定从实例列表移除${label ? '「' + label + '」' : '这个目录'}吗？`,
      detail: `${dir}\n只会从启动器列表中移除该目录，不会删除磁盘上的任何文件；之后可通过「添加与导入」重新添加。`,
      okText: '移除',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await window.smcl.removeDir(dir);
      if (res && res.settings) {
        window.Store.set({ settings: res.settings });
      } else {
        const cur = window.Store.get('settings') || {};
        const extraDirs = (cur.extraDirs || []).filter((x) => normDirPath(x) !== normDirPath(dir));
        window.Store.set({ settings: { ...cur, extraDirs } });
      }
      if (selectedDir && normDirPath(selectedDir) === normDirPath(dir)) {
        selectedId = '';
        selectedDir = '';
        window.Store.set({ selectedInstance: '', selectedInstanceDir: '' });
      }
      detailNodeCache.clear();
      window.Toast.success('目录已移除');
      await window.app.refreshInstalled();
      drawAll();
    } catch (e) {
      window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
    }
  }

  window.Pages = window.Pages || {};
  window.Pages.versions = {
    invalidateDetailCache() { detailNodeCache.clear(); },
    openModManager,
    openDetail,
    render(root) { render(root); },
    onShow() { drawAll(); },
    /** 体积后台推送（目录路径带反斜杠，不能用属性选择器直接拼，逐个比对才可靠） */
    onSize(payload) {
      if (!rootEl) return;
      const key = `${payload.dir}|${payload.id}`;
      const el = [...rootEl.querySelectorAll('[data-size-for]')].find((n) => n.dataset.sizeFor === key);
      if (el) el.textContent = `占用 ${fmtSize(payload.size)}`;
    },
  };
})();
