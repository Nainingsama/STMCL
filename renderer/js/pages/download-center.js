'use strict';
/**
 * 统一下载页：左侧分类栏（原版游戏 / 社区资源）+ 右侧内容面板。
 * 复用原版下载、整合包导入导出与 Modrinth/CurseForge 资源搜索模块。
 */
(function () {
  const { h } = window.Dom;
  const vanillaPage = window.Pages.download;
  const contentPage = window.Pages.content;
  const STORAGE_KEY = 'swustmcl.downloadCategory';

  const CATEGORIES = [
    { id: 'vanilla', label: '原版游戏', icon: 'vanilla' },
    { group: '社区资源' },
    { id: 'mod', label: 'Mod', icon: 'mod' },
    { id: 'packs', label: '整合包', icon: 'packs' },
    { id: 'datapack', label: '数据包', icon: 'datapack' },
    { id: 'resourcepack', label: '资源包', icon: 'resourcepack' },
    { id: 'shader', label: '光影包', icon: 'shader' },
  ];
  const VALID_CATS = CATEGORIES.filter((item) => item.id).map((item) => item.id);

  const ICONS = {
    vanilla: '<path d="M10 2.8l6.2 3.5v7.4L10 17.2 3.8 13.7V6.3z"/><path d="M3.8 6.3L10 9.8l6.2-3.5M10 9.8v7.4"/>',
    mod: '<path d="M6.3 3.6h7.4a1.3 1.3 0 011.3 1.3v2.3h-2.3v2.4H7.3V7.2H5V4.9a1.3 1.3 0 011.3-1.3z"/><path d="M5 9.6v5.2a1.3 1.3 0 001.3 1.3h7.4a1.3 1.3 0 001.3-1.3V9.6"/>',
    packs: '<path d="M3.5 7.5L10 4l6.5 3.5v5L10 16l-6.5-3.5z"/><path d="M3.5 7.5L10 11l6.5-3.5M10 11v5"/>',
    datapack: '<path d="M4 5h12v10H4z"/><path d="M7 5v10M13 5v10M4 8.3h3M4 11.7h3M13 8.3h3M13 11.7h3"/>',
    resourcepack: '<rect x="3.2" y="4.2" width="13.6" height="11.6" rx="2"/><circle cx="7.5" cy="8.2" r="1.2"/><path d="M3.8 14l4.2-3.6 3 2.4 2.2-1.8 3 2.8"/>',
    shader: '<circle cx="10" cy="10" r="3.3"/><path d="M10 2.8v2.4M10 14.8v2.4M2.8 10h2.4M14.8 10h2.4M4.9 4.9l1.7 1.7M13.4 13.4l1.7 1.7M15.1 4.9l-1.7 1.7M6.6 13.4l-1.7 1.7"/>',
  };

  let rootEl = null;
  let sideEl = null;
  let contentEl = null;
  let child = null;
  let activeCat = readCat();

  function readCat() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return VALID_CATS.includes(saved) ? saved : 'vanilla';
    } catch {
      return 'vanilla';
    }
  }

  function saveCat() {
    try { localStorage.setItem(STORAGE_KEY, activeCat); } catch {}
  }

  function normalizeCat(cat) {
    const value = String(cat || '');
    return VALID_CATS.includes(value) ? value : 'vanilla';
  }

  function navIcon(name, size = 17) {
    const el = h('span.dlc-nav-ico', { style: { width: size + 'px', height: size + 'px' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size
      + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + (ICONS[name] || '') + '</svg>';
    return el;
  }

  function syncSide() {
    if (!sideEl) return;
    sideEl.querySelectorAll('.dlc-nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cat === activeCat);
    });
  }

  function buildSide() {
    const nav = h('nav.dlc-nav');
    for (const item of CATEGORIES) {
      if (item.group) {
        nav.append(h('div.dlc-group-label', null, item.group));
        continue;
      }
      nav.append(h('button.dlc-nav-item' + (activeCat === item.id ? '.active' : ''), {
        type: 'button',
        dataset: { cat: item.id },
        title: item.label,
        onclick: () => openCategory(item.id, { force: true }),
      }, navIcon(item.icon, 17), h('span', null, item.label)));
    }
    const version = (window.Store.state && window.Store.state.version) || '';
    return h('aside.dlc-side.card', null,
      nav,
      h('div.dlc-side-foot', null,
        h('img.dlc-side-logo', { src: 'assets/logo.png', alt: '' }),
        h('div', { style: { minWidth: 0 } },
          h('div.dlc-side-name', null, '星启 STMCL'),
          h('div.dlc-side-ver', null, version ? `v${version}` : ''),
        ),
      ),
    );
  }

  function render(root) {
    rootEl = root;
    window.Dom.clear(root);
    root.classList.add('download-center-page');
    const req = window.__pendingDownloadCategory;
    if (req) {
      activeCat = normalizeCat(req);
      window.__pendingDownloadCategory = null;
      saveCat();
    } else {
      activeCat = normalizeCat(activeCat);
    }
    sideEl = buildSide();
    contentEl = h('div.dlc-main');
    root.append(h('div.dlc-shell', null, sideEl, contentEl));
    openCategory(activeCat, { force: true, initial: true });
  }

  function openCategory(raw, opts = {}) {
    const id = normalizeCat(raw);
    if (!rootEl || !contentEl) return;
    if (!opts.force && id === activeCat && child) return;
    const prevCat = activeCat;
    activeCat = id;
    saveCat();
    syncSide();
    window.Dom.clear(contentEl);
    const pane = h('div.dlc-pane');
    contentEl.append(pane);
    child = null;
    if (id === 'vanilla' && vanillaPage && vanillaPage.render) {
      if (!opts.initial && prevCat !== 'vanilla' && vanillaPage.resetSearch) vanillaPage.resetSearch();
      vanillaPage.render(pane);
      child = vanillaPage;
    } else if (contentPage && contentPage.render) {
      contentPage.render(pane, { type: id === 'packs' ? 'modpack' : id });
      child = contentPage;
    } else {
      pane.append(h('div.empty', null, '下载模块加载失败'));
    }
    if (!opts.initial && contentEl) contentEl.scrollTop = 0;
  }

  function onShow() {
    if (!rootEl) return;
    const req = window.__pendingDownloadCategory;
    if (req) {
      window.__pendingDownloadCategory = null;
      openCategory(req, { force: true });
    }
    if (child && child.onShow) {
      try { child.onShow(); } catch (e) { console.error('[download-center] onShow 失败:', e); }
    }
  }

  function onReclick() {
    if (child && child.onReclick) child.onReclick();
    else if (child && child.onShow) child.onShow();
  }

  /** 从其它页面进入下载页时右侧内容回到顶部（左侧分类栏固定不动） */
  function onEnter() {
    if (contentEl) contentEl.scrollTop = 0;
    if (activeCat === 'vanilla' && child === vanillaPage && vanillaPage && vanillaPage.resetSearch) {
      vanillaPage.resetSearch();
    }
  }

  window.Pages = window.Pages || {};
  window.Pages.download = {
    render,
    onShow,
    onEnter,
    onReclick,
    openCategory(id) { openCategory(id, { force: true }); },
    getCategory() { return activeCat; },
    onProgress(p) {
      if (vanillaPage && vanillaPage.onProgress) vanillaPage.onProgress(p);
    },
    openCreateWizard: vanillaPage && vanillaPage.openCreateWizard,
  };
})();
