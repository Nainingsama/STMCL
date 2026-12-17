'use strict';
/**
 * 首页：启动区（版本 / 玩家 / 内存 / 启动按钮）+ 状态展示 + 公告与新版本提示条。
 */
(function () {
  const { h, fmtSize, icon } = window.Dom;

  // ------------------------------------------------------------ 下拉浮层工具
  let activeFloat = null; // 同一时间只允许一个浮层，避免重复点击叠加
  function openFloatPanel(anchor, panel, onClose) {
    if (activeFloat) {
      const sameAnchor = activeFloat.anchor === anchor;
      try { activeFloat.close(); } catch {}
      activeFloat = null;
      if (sameAnchor) return () => {}; // 点同一个入口 = 收起
    }
    panel.classList.add('float-panel');
    document.body.append(panel);
    const r = anchor.getBoundingClientRect();
    const pw = panel.offsetWidth || 320;
    const ph = panel.offsetHeight || 300;
    let left = Math.min(r.left, window.innerWidth - pw - 12);
    let top = r.bottom + 6;
    if (top + ph > window.innerHeight - 12) top = Math.max(12, r.top - ph - 6);
    panel.style.left = Math.max(8, left) + 'px';
    panel.style.top = Math.max(8, top) + 'px';
    const close = () => {
      panel.remove();
      document.removeEventListener('mousedown', onDoc, true);
      if (activeFloat && activeFloat.close === close) activeFloat = null;
      if (onClose) onClose();
    };
    activeFloat = { anchor, close };
    const onDoc = (ev) => {
      if (!panel.contains(ev.target) && !anchor.contains(ev.target)) close();
    };
    setTimeout(() => document.addEventListener('mousedown', onDoc, true), 0);
    return close;
  }

  /** 立即收起当前浮层（页面跳转前调用，避免浮层残留在新页面） */
  function closeActiveFloat() {
    if (!activeFloat) return;
    try { activeFloat.close(); } catch {}
  }

  const instPathOf = (v) => v.instDir || [v.dir, 'versions', v.id].join('\\');
  const instKey = (v) => (v && v.dir ? v.dir : '') + '|' + (v ? v.id : '');
  const parseInstKey = (key) => {
    const s = String(key || '');
    const i = s.indexOf('|');
    return i >= 0 ? { dir: s.slice(0, i), id: s.slice(i + 1) } : { dir: '', id: s };
  };

  // 记住最近一次选择/启动的实例（Store 只在内存里，重启后会丢）
  const LAUNCH_TARGET_KEY = 'swustmcl.launchTarget';
  function savedLaunchTarget() {
    try {
      const v = JSON.parse(localStorage.getItem(LAUNCH_TARGET_KEY) || 'null');
      return v && v.id ? v : null;
    } catch { return null; }
  }
  function setLaunchTarget(id, dir) {
    const d = dir || '';
    window.Store.set({ homeVersionId: id, homeVersionDir: d });
    try { localStorage.setItem(LAUNCH_TARGET_KEY, JSON.stringify({ id, dir: d })); } catch {}
  }
  window.setLaunchTarget = setLaunchTarget;

  function versionDisplay(select) {
    const list = window.Store.state.installed || [];
    const want = parseInstKey(select && select.value);
    const cur = list.find((v) => v.id === want.id && (!want.dir || v.dir === want.dir))
      || list.find((v) => v.id === want.id);
    if (!cur) return { label: '（暂无实例）', meta: '', full: '（暂无实例）', loader: '' };
    const label = cur.displayName || cur.id;
    const metaBits = [];
    if (cur.mcVersion && !label.includes(cur.mcVersion)) metaBits.push(cur.mcVersion);
    if (cur.loader && cur.loader !== '原版' && !label.includes(cur.loader)) metaBits.push(cur.loader);
    if (cur.dirName && cur.dirName !== '主目录' && !label.includes(cur.dirName)) metaBits.push(cur.dirName);
    const meta = metaBits.join(' · ');
    const full = label + (meta ? ' · ' + meta : '');
    return { label, meta, full, loader: cur.loader || '原版' };
  }

  function paintVersionIcon(el, loader) {
    if (!el) return;
    window.Dom.clear(el);
    if (loader && window.LoaderIcon) el.innerHTML = window.LoaderIcon.svg(loader, 30);
    else el.append(icon('cubes', 23));
  }

  /** 只更新文字，不重建按钮，避免版本名过长时换行或把宽度撑开。 */
  function paintVersionTrigger(select) {
    const trigger = els.versionTrigger;
    if (!trigger) return;
    const info = versionDisplay(select);
    const label = trigger.querySelector('.version-label');
    const meta = trigger.querySelector('.version-meta');
    const iconEl = trigger.querySelector('.version-icon');
    if (label) label.textContent = info.label;
    else trigger.textContent = info.label;
    if (meta) meta.textContent = info.meta || '当前选择的实例';
    paintVersionIcon(iconEl, info.loader);
    trigger.title = info.full;
  }

  /** 当前域下的可用账户判断：站点型域只认对应皮肤站账户。 */
  function domainAccount() {
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const managed = Boolean(domain && !domain.personal);
    const root = managed && window.DomainContext.authRoot ? window.DomainContext.authRoot() : '';
    const account = window.Store.state.account || null;
    const normalize = (v) => String(v || '').replace(/\/+$/, '');
    const allowed = !managed || Boolean(account && account.mode === 'authlib' && normalize(account.root) === root);
    return { domain, managed, root, account, allowed };
  }

  /** 实例选择浮层：搜索列表 + 启动游戏大按钮（形态参考 SJMC） */
  function openInstancePicker(anchor, select, opts = {}) {
    const list = window.Store.state.installed || [];
    if (!list.length) { window.Toast.warn('还没有可启动的实例，先去「下载游戏」装一个吧'); return; }
    let chosen = select.value || instKey(list[0]);
    const search = h('input.input', { placeholder: '搜索实例…', oninput: () => draw() });
    const rowsBox = h('div.inst-list');
    const panel = h('div.inst-picker');
    function draw() {
      window.Dom.clear(rowsBox);
      const q = search.value.trim().toLowerCase();
      const rows = list.filter((v) => !q || v.id.toLowerCase().includes(q) || String(v.mcVersion || '').toLowerCase().includes(q));
      for (const v of rows) {
        rowsBox.append(h('div.inst-row' + (instKey(v) === chosen ? '.chosen' : ''), {
          onclick: () => {
            chosen = instKey(v);
            select.value = instKey(v);
            window.setLaunchTarget(v.id, v.dir);
            if (opts.onPick) opts.onPick();
            else paintVersionTrigger(select);
            draw();
          },
        },
          h('span.inst-radio' + (instKey(v) === chosen ? '.on' : '')),
          h('span.loader-mini', { style: { width: '20px', flex: 'none' }, innerHTML: window.LoaderIcon.svg(v.loader, 18) }),
          h('div.grow', { style: { minWidth: 0 } },
            h('div.inst-id.ellipsis', null, v.id),
            h('div.faint', null, [v.mcVersion || v.type, v.loader && v.loader !== '原版' ? v.loader : '', v.dirName && v.dirName !== '主目录' ? v.dirName : ''].filter(Boolean).join(' · ')),
          ),
        ));
      }
      if (!rows.length) rowsBox.append(h('div.faint', { style: { padding: '12px' } }, '没有匹配的实例'));
    }
    draw();
    let close = () => {};
    const launchBtn = h('button.btn.btn-primary.pressable', {
      style: { flex: 1, height: '46px', fontSize: '15.5px', fontWeight: 700 },
      onclick: async () => {
        close();
        select.value = chosen;
        const pick = parseInstKey(chosen);
        window.setLaunchTarget(pick.id, pick.dir);
        if (opts.onPick) opts.onPick();
        else paintVersionTrigger(select);
        await doLaunch(opts.launchBtn || els.launchBtn);
      },
    }, '启动游戏');
    const gear = h('button.btn.iconbtn', { title: '版本管理', style: { width: '46px', height: '46px' }, onclick: () => { close(); window.app.goto('versions'); } }, '⚙');
    panel.append(search, rowsBox, h('div.row', { style: { gap: '8px', marginTop: '10px' } }, gear, launchBtn));
    close = openFloatPanel(anchor, panel);
    setTimeout(() => search.focus(), 30);
  }

  /** 账户/角色切换浮层：头像 + 名字 + 模式，点击即切换 */
  async function openAccountPicker(anchor) {
    let store;
    try { store = await window.smcl.accountsList(); } catch { return; }
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const managed = Boolean(domain && !domain.personal);
    const domainRoot = (window.DomainContext && window.DomainContext.authRoot) ? window.DomainContext.authRoot() : '';
    const normalizeRoot = (v) => String(v || '').replace(/\/+$/, '');
    const list = ((store && store.list) || []).filter(
      (a) => !managed || (a.type === 'authlib' && normalizeRoot(a.payload && a.payload.root) === domainRoot)
    );
    if (!list.length) {
      window.Toast.warn(managed ? '当前域还没有登录账号，请先在账户页登录域账号' : '还没有账户，去账户页添加');
      return;
    }
    const names = (window.Store.get('settings') || {}).authlibNames || {};
    const labelOf = (a) => {
      if (a.type === 'msa') return '微软正版';
      if (a.type === 'offline') return '离线模式';
      const root = (a.payload && a.payload.root) || '';
      return names[root] || (a.payload && a.payload.serverName) || '皮肤站';
    };
    const panel = h('div.acct-picker');
    let close = () => {};

    // 站点型域：首页展示的是角色，点击切换角色而不是整个账号
    if (managed) {
      panel.append(h('div', { style: { padding: '4px 10px 8px', fontSize: '12px', color: 'var(--text-dim)', fontWeight: '600' } }, '切换角色'));
      let roleCount = 0;
      for (const a of list) {
        const payload = a.payload || {};
        const profiles = Array.isArray(payload.profiles) && payload.profiles.length
          ? payload.profiles
          : [{ id: a.uuid || (payload.selected && payload.selected.id) || '', name: a.name }];
        const activeProfileId = a.uuid || (payload.selected && payload.selected.id) || '';
        for (const p of profiles) {
          const current = a.uid === store.activeId && (!activeProfileId || p.id === activeProfileId);
          const canvas = h('canvas', { width: 8, height: 8 });
          const row = h('div.acct-row' + (current ? '.chosen' : ''), {
            onclick: async () => {
              if (current) { close(); return; }
              close();
              try {
                const st = await window.smcl.accountsSelectProfile(a.uid, p.id);
                window.Store.set({ account: st, settings: await window.smcl.state().then((x) => x.settings) });
                window.app.updateAccountCard();
                window.Toast.success('已切换角色：' + p.name);
                if (rootEl2) await render(rootEl2);
              } catch (e) { window.Toast.error(e.message); }
            },
          },
            h('span.inst-radio' + (current ? '.on' : ''), { style: { flex: 'none' } }),
            canvas,
            h('div.grow', { style: { minWidth: 0 } },
              h('div', { style: { fontWeight: '650', fontSize: '13.5px' } }, p.name),
              h('div.faint', null, labelOf(a)),
            ),
          );
          window.smcl.getAvatar(p.id, p.name, a.uid, true).then((r) => window.SkinView.drawHead3D(canvas, r && r.dataUrl)).catch(() => {});
          panel.append(row);
          roleCount += 1;
        }
      }
      if (!roleCount) panel.append(h('div.faint', { style: { padding: '8px 10px' } }, '该域账号下还没有角色'));
    } else {
      for (const a of list) {
        const canvas = h('canvas', { width: 8, height: 8 });
        const row = h('div.acct-row' + (a.uid === store.activeId ? '.chosen' : ''), {
          onclick: async () => {
            close();
            try {
              const st = await window.smcl.accountsSwitch(a.uid);
              window.Store.set({ account: st, settings: await window.smcl.state().then((x) => x.settings) });
              window.app.updateAccountCard();
              window.Toast.success('已切换账号：' + a.name);
              if (rootEl2) await render(rootEl2);
            } catch (e) { window.Toast.error(e.message); }
          },
        },
          h('span.inst-radio' + (a.uid === store.activeId ? '.on' : ''), { style: { flex: 'none' } }),
          canvas,
          h('div.grow', { style: { minWidth: 0 } },
            h('div', { style: { fontWeight: '650', fontSize: '13.5px' } }, a.name),
            h('div.faint', null, labelOf(a)),
          ),
        );
        window.smcl.getAvatar(a.uuid, a.name, a.uid).then((r) => window.SkinView.drawHead3D(canvas, r && r.dataUrl)).catch(() => {});
        panel.append(row);
      }
    }
    close = openFloatPanel(anchor, panel);
  }

  // ------------------------------------------------------------ 首页组件化（拖拽 / 缩放 / 刷新）
  const HOME_WIDGET_KEY = 'swustmcl.homeLayout.v14'; // 仅保存手动拖动/缩放的组件 // x/w 存比例，y/h 存像素
  const W_MIN = { w: 260, h: 150 };
  const W_MAX = { w: 920, h: 820 };
  // 每类组件单独的最大尺寸：启动卡不需要拉太大，日历/服务器更能吃空间
  const W_MAX_MAP = {
    launch: { w: 660, h: 520 },
    status: { w: 720, h: 520 },
    servers: { w: 920, h: 780 },
    calendar: { w: 860, h: 800 },
    announce: { w: 920, h: 420 },
    running: { w: 920, h: 160 },
    clock: { w: 760, h: 480 },
  };
  const maxOf = (id) => ({ ...W_MAX, ...(W_MAX_MAP[id] || {}) });
  const clampNum = (v, min, max) => Math.min(max, Math.max(min, v));

  function domainHomeLayout() {
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    if (!domain || domain.personal) return null;
    const layout = domain.manifest && domain.manifest.homeLayout;
    return layout && layout.cards && Object.keys(layout.cards).length ? layout : null;
  }

  function applyDomainLayout(canvas, layout) {
    if (!canvas || !layout) return;
    const width = Math.max(640, canvas.clientWidth || 900);
    const cols = Math.max(1, Number(layout.columns) || 12);
    const gap = Math.max(0, Number(layout.gap) || 16);
    const rowHeight = Math.max(1, Number(layout.rowHeight) || 40);
    const cell = Math.max(1, (width - gap * (cols - 1)) / cols);
    for (const holder of canvas.querySelectorAll('.home-widget')) {
      const cfg = (layout.cards || {})[holder.dataset.widget];
      const visible = cfg && cfg.visible !== false && holder.dataset.gameHidden !== '1';
      holder.style.display = visible ? 'flex' : 'none';
      if (!visible) continue;
      const col = Math.max(1, Math.min(cols, Number(cfg.col) || 1));
      const span = Math.max(1, Math.min(cols - col + 1, Number(cfg.width) || 1));
      const row = Math.max(1, Number(cfg.row) || 1);
      const rows = Math.max(1, Number(cfg.height) || 1);
      holder.style.left = ((col - 1) * (cell + gap)) + 'px';
      holder.style.top = ((row - 1) * (rowHeight + gap)) + 'px';
      holder.style.width = (span * cell + (span - 1) * gap) + 'px';
      holder.style.height = (rows * rowHeight + (rows - 1) * gap) + 'px';
    }
    updateCanvasHeight(canvas);
  }

  /** 给首页卡片补统一标题栏和刷新按钮；域布局与本地布局共用。 */
  function prepareWidgetCard(w) {
    const card = w.card;
    card.classList.add('widget-card');
    let head = card.querySelector('.card-head');
    if (!head) {
      head = h('div.card-head');
      const body = card.querySelector('.card-body');
      const innerTitle = body && body.querySelector(':scope > .section-title');
      if (innerTitle) innerTitle.remove();
      card.insertBefore(head, card.firstChild);
      head.append(h('div.card-title', null, w.title));
    }
    head.classList.add('widget-head');
    head.append(h('button.iconbtn', { title: '刷新', onclick: (e) => { e.stopPropagation(); if (w.refresh) w.refresh(); } }, '↻'));
    return card;
  }

  /** 窗口尺寸变化后重算首页卡片位置；整个页面只绑定一次。 */
  function bindHomeResize() {
    if (home._resizeBound) return;
    home._resizeBound = true;
    let rt = null;
    window.addEventListener('resize', () => {
      if (rt) clearTimeout(rt);
      rt = setTimeout(() => {
        const c = document.querySelector('.home-canvas');
        if (c) applyResponsiveLayout(c);
      }, 160);
    });
  }

  function mountDomainWidgets(canvas, widgets, layout) {
    const holders = {};
    canvas.__domainLayout = layout;
    for (const w of widgets) {
      const card = prepareWidgetCard(w);
      const holder = h('div.home-widget', { style: { display: 'none' } });
      holder.dataset.widget = w.id;
      holder.dataset.domainLocked = '1';
      holder.dataset.gameHidden = w.hidden ? '1' : '0';
      holder.append(card);
      canvas.append(holder);
      holders[w.id] = holder;
    }
    applyDomainLayout(canvas, layout);
    bindHomeResize();
    return holders;
  }

  /** 固定首页布局：不再支持拖动/缩放，窗口变化时按列宽重算 */
  function fixedLayout(canvas) {
    const width = Math.max(640, canvas.clientWidth || 900);
    const gap = 16;
    const c1 = Math.round((width - gap * 2) * 0.49);
    const c2 = Math.round((width - gap * 2) * 0.255);
    const c3 = Math.max(260, width - gap * 2 - c1 - c2);
    const x1 = 0;
    const x2 = c1 + gap;
    const x3 = x2 + c2 + gap;
    return {
      launch: { x: x1, y: 0, w: c1, h: 320 },
      clock: { x: x2, y: 0, w: c2, h: 280 },
      calendar: { x: x3, y: 0, w: c3, h: 496 },
      announce: { x: x2, y: 296, w: c2, h: 200 },
      servers: { x: x1, y: 336, w: c1, h: 370 },
      recent: { x: x2, y: 512, w: c2 + gap + c3, h: 194 },
    };
  }

  function mountWidgets(canvas, widgets) {
    const domainLayout = domainHomeLayout();
    if (domainLayout) return mountDomainWidgets(canvas, widgets, domainLayout);
    const def = fixedLayout(canvas);
    const holders = {};
    for (const w of widgets) {
      const d = def[w.id] || { x: 0, y: 0, w: 320, h: 240 };
      const mx = maxOf(w.id);
      const pos = {
        x: d.x,
        y: d.y,
        w: clampNum(d.w, W_MIN.w, mx.w),
        h: clampNum(d.h, W_MIN.h, mx.h),
      };
      const card = prepareWidgetCard(w);
      const holder = h('div.home-widget', { style: { left: pos.x + 'px', top: pos.y + 'px', width: pos.w + 'px', height: pos.h + 'px' } });
      holder.dataset.widget = w.id;
      if (w.hidden) holder.style.display = 'none';
      holder.append(card);
      canvas.append(holder);
      holders[w.id] = holder;
    }
    updateCanvasHeight(canvas);

    // 重叠自愈：旧缓存 / 新增组件可能导致卡片互相压住，检测到就整面板回到默认布局
    try {
      const items = Object.values(holders).filter((el) => el.style.display !== 'none');
      let bad = false;
      for (let i = 0; i < items.length && !bad; i++) {
        const a = items[i].getBoundingClientRect();
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j].getBoundingClientRect();
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 6 && oy > 6) { bad = true; break; }
        }
      }
      if (bad) {
        localStorage.removeItem(HOME_WIDGET_KEY);
        for (const w of widgets) {
          const holder = holders[w.id];
          const d = def[w.id];
          if (!holder || !d) continue;
          holder.style.left = d.x + 'px';
          holder.style.top = d.y + 'px';
          holder.style.width = d.w + 'px';
          holder.style.height = d.h + 'px';
        }
        updateCanvasHeight(canvas);
        console.info('[home] 检测到卡片重叠，已恢复默认布局');
      }
    } catch {}

    // 默认布局不写缓存：只有用户手动拖动/缩放时才保存，避免启动过程中的中间态被固化
    bindHomeResize();
    return holders;
  }

  function bindDrag(canvas, holder, head) {
    head.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, select, a, .switch')) return;
      e.preventDefault();
      const sx = e.clientX;
      const sy = e.clientY;
      const ox = parseFloat(holder.style.left) || 0;
      const oy = parseFloat(holder.style.top) || 0;
      const move = (ev) => {
        const maxX = Math.max(0, canvas.clientWidth - holder.offsetWidth);
        holder.style.left = clampNum(ox + ev.clientX - sx, 0, maxX) + 'px';
        holder.style.top = Math.max(0, oy + ev.clientY - sy) + 'px';
        updateCanvasHeight(canvas);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        resolveOverlaps(canvas, holder);
        saveWidgetFraction(canvas, holder);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  function bindResize(canvas, holder, handle) {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX;
      const sy = e.clientY;
      const ow = holder.offsetWidth;
      const oh = holder.offsetHeight;
      const mx = maxOf(holder.dataset.widget);
      const move = (ev) => {
        const left = parseFloat(holder.style.left) || 0;
        const maxW = Math.min(mx.w, Math.max(W_MIN.w, canvas.clientWidth - left));
        holder.style.width = clampNum(ow + ev.clientX - sx, W_MIN.w, maxW) + 'px';
        holder.style.height = clampNum(oh + ev.clientY - sy, W_MIN.h, mx.h) + 'px';
        updateCanvasHeight(canvas);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        resolveOverlaps(canvas, holder);
        saveWidgetFraction(canvas, holder);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  function resolveOverlaps(canvas, holder) {
    const rectOf = (el) => ({ x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0, w: el.offsetWidth, h: el.offsetHeight });
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const others = [...canvas.querySelectorAll('.home-widget')].filter((el) => el !== holder && el.style.display !== 'none');
    const me = rectOf(holder);
    for (let i = 0; i < 80; i++) {
      let moved = false;
      for (const el of others) {
        const r = rectOf(el);
        if (hit(me, r)) {
          me.y = r.y + r.h + 12;
          moved = true;
        }
      }
      if (!moved) break;
    }
    holder.style.top = me.y + 'px';
    updateCanvasHeight(canvas);
  }

  function updateCanvasHeight(canvas) {
    let maxBottom = 460;
    for (const el of canvas.querySelectorAll('.home-widget')) {
      if (el.style.display === 'none') continue;
      maxBottom = Math.max(maxBottom, (parseFloat(el.style.top) || 0) + el.offsetHeight);
    }
    canvas.style.height = maxBottom + 28 + 'px';
  }

  function readSavedLayout() {
    try { return JSON.parse(localStorage.getItem(HOME_WIDGET_KEY) || '{}') || {}; } catch { return {}; }
  }
  function writeSavedLayout(out) {
    try { localStorage.setItem(HOME_WIDGET_KEY, JSON.stringify(out)); } catch {}
  }

  /** 只保存被手动拖动/缩放的组件；其它组件保持原比例，避免窗口缩放时的裁剪值被反写 */
  function saveWidgetFraction(canvas, holder) {
    const cw = Math.max(1, canvas.clientWidth || 1);
    const out = readSavedLayout();
    out[holder.dataset.widget] = {
      x: Math.round(((parseFloat(holder.style.left) || 0) / cw) * 1000) / 1000,
      w: Math.round((holder.offsetWidth / cw) * 1000) / 1000,
      y: Math.round(parseFloat(holder.style.top) || 0),
      h: holder.offsetHeight,
    };
    writeSavedLayout(out);
  }

  /** 首次挂载：只补没有记录过的组件（新组件），已有布局不动 */
  function saveMissingLayout(canvas) {
    const cw = Math.max(1, canvas.clientWidth || 1);
    const out = readSavedLayout();
    let changed = false;
    for (const el of canvas.querySelectorAll('.home-widget')) {
      const id = el.dataset.widget;
      if (out[id]) continue;
      out[id] = {
        x: Math.round(((parseFloat(el.style.left) || 0) / cw) * 1000) / 1000,
        w: Math.round((el.offsetWidth / cw) * 1000) / 1000,
        y: Math.round(parseFloat(el.style.top) || 0),
        h: el.offsetHeight,
      };
      changed = true;
    }
    if (changed) writeSavedLayout(out);
  }

  /** 窗口尺寸变化：横向按比例重排（拖动过的布局也不会跑偏/留大空白） */
  function applyResponsiveLayout(canvas) {
    if (!canvas) return;
    if (canvas.__domainLayout) {
      applyDomainLayout(canvas, canvas.__domainLayout);
      return;
    }
    const def = fixedLayout(canvas);
    for (const el of canvas.querySelectorAll('.home-widget')) {
      const d = def[el.dataset.widget];
      if (!d) continue;
      const mx = maxOf(el.dataset.widget);
      el.style.left = Math.round(d.x) + 'px';
      el.style.top = Math.round(d.y) + 'px';
      el.style.width = Math.round(clampNum(d.w, W_MIN.w, mx.w)) + 'px';
      el.style.height = Math.round(clampNum(d.h, W_MIN.h, mx.h)) + 'px';
    }
    updateCanvasHeight(canvas);
  }

  // ------------------------------------------------------------ 时钟
  function clockCard() {
    const dateEl = h('div.clock-date');
    const timeEl = h('div.clock-time');
    const tzEl = h('span.clock-tz');
    const weekdayEl = h('span.clock-weekday');
    const sloganEl = h('div.clock-slogan');
    const SLOGANS = ['一方一世界', '少年你相信命运么', '星光不负赶路人'];
    const sloganOf = (now) => SLOGANS[Math.floor(now.getTime() / 300000) % SLOGANS.length]; // 每 5 分钟轮换
    const tick = () => {
      const now = new Date();
      const pad = (x) => String(x).padStart(2, '0');
      dateEl.textContent = now.getFullYear() + '年' + pad(now.getMonth() + 1) + '月' + pad(now.getDate()) + '日';
      weekdayEl.textContent = '星期' + '日一二三四五六'[now.getDay()];
      timeEl.textContent = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
      const off = -now.getTimezoneOffset() / 60;
      tzEl.textContent = 'UTC' + (off >= 0 ? '+' : '') + off;
      sloganEl.textContent = sloganOf(now);
    };
    tick();
    if (home._clockTimer) clearInterval(home._clockTimer);
    home._clockTimer = setInterval(() => {
      if (!document.body.contains(dateEl)) { clearInterval(home._clockTimer); home._clockTimer = null; return; }
      tick();
    }, 1000);
    const card = h('div.card.clock-card', null,
      h('div.card-body', null,
        dateEl,
        h('div.clock-time-row', null, timeEl, tzEl, weekdayEl),
        sloganEl,
      ),
    );
    card.__refresh = () => tick();
    return card;
  }

  // ------------------------------------------------------------ 服务器列表
  function serverCard() {
    const body = h('div.card-body');
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const managed = Boolean(domain && !domain.personal);
    const card = h('div.card.server-card', null,
      h('div.card-head', null,
        h('div.card-title', { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: '6px' } },
          icon('server', 16),
          h('span.ellipsis', { title: managed ? (domain.name + ' · 服务器') : '服务器', style: { minWidth: 0 } }, managed ? (domain.name + ' · 服务器') : '服务器'),
        ),
        h('span.spacer'),
        managed ? null : h('button.btn.btn-ghost.btn-xs', { onclick: openAddServer }, '＋ 添加'),
      ),
      body,
    );
    drawServers(body);
    // 手动刷新/重新进入首页时才强制探测；平时只显示上一次结果。
    card.__refresh = () => refreshServerCard(true);
    return card;
  }

  const serverProbeState = { at: 0, busy: false, pending: false };
  /** 首页服务器卡统一入口：合并连续点击，避免多次点首页同时探测把界面拖死。 */
  async function refreshServerCard(forcePing = false) {
    const body = document.querySelector('.view[data-view="home"] .server-card .card-body')
      || document.querySelector('.server-card .card-body');
    if (!body) return;
    if (serverProbeState.busy) { serverProbeState.pending = true; return; }
    if (forcePing && Date.now() - serverProbeState.at < 1200) return;
    serverProbeState.busy = true;
    try {
      await drawServers(body, forcePing);
    } finally {
      serverProbeState.busy = false;
      if (serverProbeState.pending) {
        serverProbeState.pending = false;
        setTimeout(() => refreshServerCard(false), 0);
      }
    }
  }

  async function drawServers(body, forcePing = false) {
    if (!body) return;
    serverProbeState.at = Date.now();
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const managed = Boolean(domain && !domain.personal);
    let list = [];
    if (managed) {
      list = ((domain.manifest && domain.manifest.servers) || []).map((srv) => ({
        id: srv.id, name: srv.name, host: srv.host, port: srv.port,
        note: srv.note || '', version: srv.version || '', mcVersion: srv.mcVersion || '',
        altHosts: srv.altHosts || [],
        instanceId: '', builtin: false, domain: true, pack: srv.pack || null,
      }));
    } else {
      try { list = await window.smcl.serversList(); } catch {}
    }
    window.Dom.clear(body);
    if (!list.length) {
      body.append(h('div.empty', null, h('div.empty-icon', null, icon('server', 34)), managed ? '该域还没有配置服务器' : '还没有服务器 —— 点右上「＋ 添加」'));
      return;
    }
    const installed = window.Store.get('installed') || [];
    const pingTasks = [];
    for (const srv of list) {
      const dot = h('span.srv-dot.loading');
      const players = h('span.srv-players', null, '探测中…');
      const metaEl = h('div.srv-meta', null, srv.host + ':' + srv.port, players, srv.note ? ' · ' + srv.note : '');
      const pack = srv.pack || null;
      const requiredPack = pack && pack.policy === 'required' ? pack : null;
      // 必装包由启动器自动安装/更新，不允许再手动换实例；可选包和未绑定服务器才需要。
      const canSwitchInstance = !pack || pack.policy !== 'required';
      const boundLocal = canSwitchInstance && srv.domain && window.ServerBindings
        ? window.ServerBindings.remembered(srv)
        : null;
      const boundText = boundLocal
        ? ' · 手动实例「' + (boundLocal.displayName || boundLocal.id) + '」'
        : '';
      const joinBtn = h('button.btn.btn-primary.btn-xs.pressable', {
        title: requiredPack ? '启动并进入服务器' : '进入服务器',
        onclick: () => joinServer(srv),
      }, '进服');
      window.ServerActions.syncJoinButton(srv, joinBtn);
      const row = h('div.srv-row', null,
        dot,
        h('div.grow', { style: { minWidth: 0 } },
          h('div.srv-name', null,
            srv.name,
            srv.builtin ? h('span.badge.badge-blue', { style: { marginLeft: '6px' } }, '校服') : null,
            pack ? h('span.badge.badge-orange', { style: { marginLeft: '6px' } }, pack.policy === 'required' ? '必装整合包' : '可选整合包') : null,
            window.ServerActions.packUpdateBadge(srv),
            srv.domain && !pack ? h('span.badge', { style: { marginLeft: '6px' }, title: '域管理员尚未给该服务器绑定整合包，进服时需要选择本地实例' }, '未绑定整合包') : null,
          ),
          metaEl,
          h('div.faint.srv-bind', null,
            srv.domain
              ? (pack
                ? '来自域 · ' + (pack.policy === 'required' ? '必装整合包' : '可选增强包') + boundText
                : '来自域 · 未绑定整合包' + (boundLocal ? boundText : ' · 进服时选择本地实例'))
                + ((srv.altHosts || []).length ? ' · 次 IP ' + srv.altHosts.length + ' 个' : '')
              : srv.instanceId
                ? (installed.some((v) => v.id === srv.instanceId) ? '已安装「' + srv.instanceId + '」' : '绑定实例「' + srv.instanceId + '」（未安装）')
                : '未绑定整合包'),
          window.ServerActions.packUpdateHint(srv),
        ),
        h('div.row', { style: { gap: '6px', flex: 'none' } },
          h('button.btn.btn-ghost.btn-xs', { title: '复制服务器地址', onclick: async () => {
            try { await window.smcl.clipboardWrite(srv.host + ':' + srv.port); window.Toast.success('已复制 ' + srv.host + ':' + srv.port); } catch (e) { window.Toast.error(e.message); }
          } }, '⧉'),
          canSwitchInstance ? h('button.btn.btn-ghost.btn-xs', {
            title: boundLocal
              ? '当前手动绑定「' + (boundLocal.displayName || boundLocal.id) + '」，点击切换'
              : '切换这个服务器的进服实例',
            onclick: async () => {
              if (window.DomainPackJoin && window.DomainPackJoin.pickInstance) {
                await window.DomainPackJoin.pickInstance(srv);
              }
            },
          }, '换实例') : null,
          window.ServerActions.packButton(srv, 'btn-xs'),
          joinBtn,
          srv.domain ? null : h('button.btn.btn-ghost.btn-xs', { title: '移除这个服务器', style: { color: '#ff6369' }, onclick: () => editServer(srv) }, icon('trash', 14)),
        ),
      );
      body.append(row);
      pingTasks.push(window.smcl.serversPing(srv.host, srv.port, forcePing).then((r) => {
        if (!r || !r.online) {
          dot.className = 'srv-dot off';
          players.textContent = ' · 离线';
          return;
        }
        dot.className = 'srv-dot on';
        players.textContent = ' · ' + ((r.players && r.players.online) || 0) + '/' + ((r.players && r.players.max) || 0) + ' 人在线';
        if (r.version && !srv.note) metaEl.append(' · ' + r.version);
      }).catch(() => { dot.className = 'srv-dot off'; players.textContent = ' · 离线'; }));
    }
    await Promise.allSettled(pingTasks);
  }

  async function joinServer(srv) {
    const dom = domainAccount();
    if (dom.managed && !dom.allowed) {
      window.Toast.warn('请先登录「' + dom.domain.name + '」域账号');
      window.app.goto('account');
      return;
    }
    if (srv.domain && window.DomainContext && window.DomainContext.freshServer) {
      try { srv = await window.DomainContext.freshServer(srv); } catch {}
    }
    const pack = srv.pack || null;
    if (pack && window.DomainPackJoin) {
      // 有整合包就统一走整合包流程：未安装时会先下载，手动换过本地实例时优先用本地绑定。
      try {
        const ok = await window.DomainPackJoin.join(srv);
        if (ok) window.Store.set({ gameRunning: true });
      } catch {}
      return;
    }
    const installed = window.Store.get('installed') || [];
    let inst = installed.find((v) => v.id === srv.instanceId);
    if (!inst && window.ServerBindings) inst = window.ServerBindings.remembered(srv);
    if (!inst) {
      const picked = await window.ServerActions.pickInstance(srv, installed, { title: '加入 ' + srv.name });
      if (!picked) return;
      inst = picked;
    }
    if (window.ServerBindings) window.ServerBindings.remember(srv, inst);
    try {
      await window.LaunchFeedback.run(
        () => window.smcl.launch(inst.id, inst.dir, { server: { host: srv.host, port: srv.port } }),
        { title: '正在进入服务器…', success: '游戏已启动，正在进入服务器' }
      );
      window.setLaunchTarget(inst.id, inst.dir);
      window.Store.set({ gameRunning: true });
    } catch {}
  }

  function openAddServer() {
    const name = h('input.input', { placeholder: '服务器名称（如：好友服）' });
    const addr = h('input.input', { placeholder: '地址，如 mc.example.com 或 mc.example.com:25565' });
    const note = h('input.input', { placeholder: '备注（可选，如 周目 / 加载器）' });
    const m = window.Modal.open({
      title: '添加服务器',
      body: (el) => el.append(
        h('div.field', null, h('span.field-label', null, '名称'), name),
        h('div.field.mt-8', null, h('span.field-label', null, '地址'), addr),
        h('div.field.mt-8', null, h('span.field-label', null, '备注'), note),
      ),
      footer: [
        h('button.btn', { onclick: () => m.close(null) }, '取消'),
        h('button.btn.btn-primary', { onclick: async () => {
          const raw = addr.value.trim();
          if (!raw) return window.Toast.warn('请填写服务器地址');
          const mm = raw.match(/^([^:\s]+)(?::(\d+))?$/);
          if (!mm) return window.Toast.warn('地址格式不对，应为 host 或 host:port');
          try {
            await window.smcl.serversSave({ name: name.value.trim() || mm[1], host: mm[1], port: Number(mm[2]) || 25565, note: note.value.trim() });
            m.close(true);
            window.Toast.success('已添加服务器');
            drawServers(document.querySelector('.server-card .card-body'));
          } catch (e) { window.Toast.error(e.message); }
        } }, '添加'),
      ],
    });
  }

  function editServer(srv) {
    window.Modal.confirm({ title: '移除服务器「' + srv.name + '」？', message: '将从首页列表中移除（已绑定的实例不受影响）。', danger: true, okText: '移除' }).then(async (ok) => {
      if (!ok) return;
      try {
        await window.smcl.serversRemove(srv.id);
        window.Toast.success('已移除');
        drawServers(document.querySelector('.server-card .card-body'));
      } catch (e) { window.Toast.error(e.message); }
    });
  }

  // ------------------------------------------------------------ 最近项目
  function recentCard() {
    const card = h('div.card.recent-card');
    const body = h('div.card-body.recent-body', null, h('div.muted', null, '正在读取游玩记录…'));
    card.append(body);

    const relTime = (ms) => {
      const diff = Date.now() - ms;
      if (diff < 60000) return '刚刚';
      const m = Math.floor(diff / 60000);
      if (m < 60) return m + ' 分钟前';
      const h = Math.floor(m / 60);
      if (h < 24) return h + ' 小时前';
      const d = Math.floor(h / 24);
      if (d < 7) return d + ' 天前';
      const w = Math.floor(d / 7);
      if (w < 5) return w + ' 周前';
      const date = new Date(ms);
      return (date.getMonth() + 1) + '月' + date.getDate() + '日';
    };

    async function launchRecent(v) {
      if (!v) return;
      window.setLaunchTarget(v.id, v.dir);
      try {
        await window.LaunchFeedback.run(
          () => window.smcl.launch(v.id, v.dir),
          { title: '正在启动游戏…', success: '游戏启动成功' }
        );
        window.Store.set({ gameRunning: true });
      } catch {}
    }

    function openMore(anchor, v) {
      if (!v) return;
      const panel = h('div.menu-panel.float-panel');
      let close = () => {};
      const item = (label, ic, fn) => h('button.menu-item', { onclick: () => { close(); fn(); } }, icon(ic, 15), label);
      panel.append(
        item('启动', 'play', () => launchRecent(v)),
        item('打开文件夹', 'folder', () => window.smcl.openPath(instPathOf(v)).catch((e) => window.Toast.error(e.message))),
        item('实例详情', 'apps', () => window.Pages.versions && window.Pages.versions.openDetail(v)),
        item('设为启动实例', 'cubes', () => { window.setLaunchTarget(v.id, v.dir); window.Toast.success('已设为启动实例：' + (v.displayName || v.id)); }),
      );
      close = openFloatPanel(anchor, panel);
    }

    async function draw() {
      let sessions = [];
      try { sessions = await window.smcl.historyList(); } catch { sessions = []; }
      const installed = window.Store.get('installed') || [];
      const latest = new Map();
      for (const s of sessions) {
        if (!s || !s.id) continue;
        const key = s.id; // 同一实例的不同目录/旧记录合并为一项，取最近一次
        const end = Number(s.end || s.start || 0);
        const old = latest.get(key);
        if (!old || end > old.end) latest.set(key, { id: s.id, dir: s.dir || '', end });
      }
      const rows = [...latest.values()].sort((a, b) => b.end - a.end).slice(0, 12);
      // 只保留仍然存在的实例：删除实例后历史记录不应继续出现在最近项目里
      const items = rows.map((rec) => ({
        rec,
        v: installed.find((x) => x.id === rec.id && (!rec.dir || x.dir === rec.dir)) || installed.find((x) => x.id === rec.id),
      })).filter((x) => x.v);
      window.Dom.clear(body);
      if (!items.length) {
        body.append(h('div.recent-empty', null, rows.length ? '最近启动的实例已被删除。' : '还没有游玩记录，启动一次游戏后会出现在这里。'));
        return;
      }
      const list = h('div.recent-list');
      for (const { rec, v } of items) {
        const name = v ? (v.displayName || v.id) : rec.id;
        const sub = '上次游玩于 ' + relTime(rec.end) + (v && v.mcVersion ? ' · ' + v.mcVersion : '');
        const playBtn = h('button.recent-play.iconbtn', {
          title: v ? '启动 ' + name : '实例已不存在',
          disabled: !v,
          onclick: (e) => { e.stopPropagation(); launchRecent(v); },
        }, icon('play', 16));
        const moreBtn = h('button.iconbtn.recent-more', {
          title: '更多操作',
          onclick: (e) => { e.stopPropagation(); openMore(e.currentTarget, v); },
        }, '⋯');
        const iconEl = h('span.recent-icon');
        if (v && window.LoaderIcon) iconEl.innerHTML = window.LoaderIcon.svg(v.loader, 26);
        else iconEl.append(icon('cubes', 24));
        list.append(h('div.recent-row' + (v ? '' : '.missing'), {
          title: v ? name : name + '（实例已不存在）',
          onclick: () => launchRecent(v),
        },
          iconEl,
          h('div.grow', { style: { minWidth: 0 } },
            h('div.recent-name.ellipsis', null, name),
            h('div.recent-sub.ellipsis', null, sub),
          ),
          playBtn,
          moreBtn,
        ));
      }
      body.append(list);
    }

    card.__refresh = draw;
    draw();
    return card;
  }

  // ------------------------------------------------------------ 日历（游玩记录）
  function calendarCard() {
    const card = h('div.card.cal-card');
    let month = new Date();
    let selected = new Date();
    let sessions = [];
    const body = h('div.card-body');
    card.append(h('div.card-head', null, h('div.card-title', null, icon('calendar', 16), '日历')), body);

    const fmtDay = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

    async function draw() {
      try { sessions = await window.smcl.historyList(); } catch { sessions = []; }
      let sitePlaytime = null;
      const activeDomain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
      if (activeDomain && !activeDomain.personal) {
        try { sitePlaytime = await window.smcl.domainPlaytime(activeDomain.id); } catch { sitePlaytime = null; }
      }
      const dayMap = new Map();
      for (const s of sessions) {
        const key = fmtDay(new Date(s.start));
        const dur = Math.max(0, (s.end || s.start) - (s.start || 0));
        const cur = dayMap.get(key) || { count: 0, ms: 0, ids: new Set() };
        cur.count += 1;
        cur.ms += dur;
        if (s.id) cur.ids.add(s.id);
        dayMap.set(key, cur);
      }
      window.Dom.clear(body);
      const year = month.getFullYear();
      const mon = month.getMonth();
      const head = h('div.row.cal-head', null,
        h('button.btn.btn-ghost.btn-xs', { onclick: () => { month = new Date(year, mon - 1, 1); draw(); } }, '‹'),
        h('div.grow', { style: { textAlign: 'center', fontWeight: '650' } }, year + '年' + (mon + 1) + '月'),
        h('button.btn.btn-ghost.btn-xs', { onclick: () => { month = new Date(year, mon + 1, 1); draw(); } }, '›'),
      );
      const grid = h('div.cal-grid');
      ['一', '二', '三', '四', '五', '六', '日'].forEach((w) => grid.append(h('div.cal-wd', null, w)));
      const first = new Date(year, mon, 1);
      const startOffset = (first.getDay() + 6) % 7;
      const daysInMonth = new Date(year, mon + 1, 0).getDate();
      for (let i = 0; i < startOffset; i++) grid.append(h('div.cal-cell.empty'));
      const today = new Date();
      for (let d = 1; d <= daysInMonth; d++) {
        const date = new Date(year, mon, d);
        const key = fmtDay(date);
        const rec = dayMap.get(key);
        const isSel = fmtDay(selected) === key;
        const isToday = fmtDay(today) === key;
        grid.append(h('div.cal-cell' + (rec ? '.played' : '') + (isSel ? '.sel' : '') + (isToday ? '.today' : ''), {
          onclick: () => { selected = date; draw(); },
        }, String(d)));
      }
      const selKey = fmtDay(selected);
      const rec = dayMap.get(selKey) || { ms: 0, ids: new Set() };
      const mins = Math.round(rec.ms / 60000);
      const ids = [...rec.ids];
      // 统计：今天 / 本周（周一起）/ 累计
      const now = new Date();
      const todayKey = fmtDay(now);
      const weekStart = new Date(now);
      weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      weekStart.setHours(0, 0, 0, 0);
      let todayMs = 0;
      let weekMs = 0;
      let totalMs = 0;
      for (const [key, r] of dayMap) {
        totalMs += r.ms;
        if (key === todayKey) todayMs += r.ms;
        const d0 = new Date(key + 'T00:00:00').getTime();
        if (d0 >= weekStart.getTime()) weekMs += r.ms;
      }
      const fmtDur = (ms) => {
        const m = Math.round(ms / 60000);
        return Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
      };
      const siteTotal = Number(sitePlaytime && sitePlaytime.totalMillis) || 0;
      const useSite = siteTotal > 0;
      const siteActive = Number(sitePlaytime && sitePlaytime.activeMillis) || 0;
      const siteAfk = Math.min(Number(sitePlaytime && sitePlaytime.afkMillis) || 0, siteTotal);
      body.append(...[
        head,
        grid,
        h('div.cal-stats', null,
          useSite
            ? [
              h('div.cal-stat', null, h('div.faint', null, '总在线'), h('div.cal-stat-val', null, fmtDur(siteTotal))),
              h('div.cal-stat', null, h('div.faint', null, '活跃'), h('div.cal-stat-val', null, fmtDur(siteActive))),
              h('div.cal-stat', null, h('div.faint', null, '挂机'), h('div.cal-stat-val', null, fmtDur(siteAfk))),
            ]
            : [
              h('div.cal-stat', null, h('div.faint', null, '今天'), h('div.cal-stat-val', null, fmtDur(todayMs))),
              h('div.cal-stat', null, h('div.faint', null, '本周'), h('div.cal-stat-val', null, fmtDur(weekMs))),
              h('div.cal-stat', null,
                h('div.faint', null, '累计'),
                h('div.cal-stat-val', null, fmtDur(totalMs)),
                h('div.faint', null, '玩了 ' + dayMap.size + ' 天')),
            ],
        ),
        useSite
          ? h('div.faint', { style: { marginTop: '-2px', lineHeight: '1.7' } },
              `来自皮肤站 · 本地记录：今天 ${fmtDur(todayMs)} · 本周 ${fmtDur(weekMs)}`)
          : null,
        h('div.cal-detail', null,
          h('div.cal-detail-title', null, (selected.getMonth() + 1) + '月' + selected.getDate() + '日你游玩了：'),
          ids.length
            ? h('div.faint', null, ids.join('、') + ' · 共 ' + fmtDur(rec.ms))
            : h('div.faint', null, '这一天没有游玩记录。'),
        ),
      ].flat().filter(Boolean));
    }
    card.__refresh = draw;
    draw();
    return card;
  }


  let els = {};
  let rootEl2 = null;
  let miniTimer = null;
  let miniSubscribed = false;

  function currentHomeMode() {
    const settings = window.Store.get('settings') || {};
    return settings.homeMode === 'minimal' ? 'minimal' : 'info';
  }

  function greetingPhrase(now = new Date()) {
    const hh = now.getHours();
    if (hh >= 5 && hh < 8) return '早上好';
    if (hh >= 8 && hh < 12) return '上午好';
    if (hh >= 12 && hh < 14) return '中午好';
    if (hh >= 14 && hh < 18) return '下午好';
    if (hh >= 18 && hh < 20) return '傍晚好';
    if (hh >= 20 && hh < 24) return '晚上好';
    return '夜深了';
  }

  function currentPlayerName() {
    const dom = domainAccount();
    if (dom.managed && !dom.allowed) return '未登录域账号';
    const acc = dom.account || null;
    return (acc && acc.name) || ((window.Store.get('settings') || {}).playerName) || 'Steve';
  }

  function currentAccountModeText(dom) {
    const acc = (dom && dom.account) || {};
    if (dom && dom.managed) return dom.domain.name;
    if (acc.mode === 'msa') return '微软正版';
    if (acc.mode === 'authlib') return (((window.Store.get('settings') || {}).authlibNames) || {})[acc.root] || acc.serverName || '皮肤站';
    return '离线账户';
  }

  function miniSvg(path, size = 16) {
    const el = h('span', { style: { display: 'inline-flex', width: size + 'px', height: size + 'px', alignItems: 'center', justifyContent: 'center' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
    return el;
  }

  function ensureHomeModeSwitch() {
    let el = document.getElementById('homeModeSwitch');
    if (el) return el;
    const infoBtn = h('button.home-mode-btn', {
      type: 'button', title: '信息主页', 'aria-label': '信息主页', dataset: { mode: 'info' },
      onclick: () => switchHomeMode('info'),
    }, miniSvg('<rect x="3.5" y="3.5" width="5" height="5" rx="1.2"/><rect x="11.5" y="3.5" width="5" height="5" rx="1.2"/><rect x="3.5" y="11.5" width="5" height="5" rx="1.2"/><rect x="11.5" y="11.5" width="5" height="5" rx="1.2"/>', 15));
    const minimalBtn = h('button.home-mode-btn', {
      type: 'button', title: '极简主页', 'aria-label': '极简主页', dataset: { mode: 'minimal' },
      onclick: () => switchHomeMode('minimal'),
    }, miniSvg('<path d="M4 10h12"/>', 15));
    el = h('div#homeModeSwitch.home-mode-switch', { role: 'group', 'aria-label': '主页布局' }, infoBtn, minimalBtn);
    document.body.append(el);
    return el;
  }

  function showHomeModeSwitch(mode) {
    const el = ensureHomeModeSwitch();
    el.style.display = 'flex';
    el.querySelectorAll('.home-mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
  }

  function hideHomeModeSwitch() {
    const el = document.getElementById('homeModeSwitch');
    if (el) el.style.display = 'none';
  }

  async function switchHomeMode(mode) {
    const next = mode === 'minimal' ? 'minimal' : 'info';
    if (currentHomeMode() === next) return;
    try {
      const saved = await window.smcl.save({ homeMode: next });
      window.Store.set({ settings: saved });
      if (rootEl2) render(rootEl2);
    } catch (e) {
      window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
    }
  }

  function clearMiniTimer() {
    if (miniTimer) { clearInterval(miniTimer); miniTimer = null; }
  }

  function syncMinimalState() {
    if (!rootEl2 || home._renderedMode !== 'minimal') return;
    const view = rootEl2;
    const dom = domainAccount();
    const acc = dom.account || {};
    const blocked = dom.managed && !dom.allowed;
    const accNameEl = view.querySelector('.home-mini-account-name');
    const accModeEl = view.querySelector('.home-mini-account-mode');
    const accActionEl = view.querySelector('.home-mini-account-action');
    const greetEl = view.querySelector('.home-mini-greeting-text');
    const displayName = blocked ? '未登录域账号' : (acc.name || 'Steve');
    if (greetEl) greetEl.textContent = greetingPhrase() + '，' + (blocked ? '未登录域账号' : currentPlayerName());
    if (accNameEl) accNameEl.textContent = displayName;
    const modeText = currentAccountModeText(dom);
    if (accModeEl) {
      accModeEl.textContent = modeText;
      accModeEl.title = modeText;
    }
    if (accActionEl) accActionEl.textContent = dom.managed ? '管理 ›' : '切换 ›';
    const accAvatar = view.querySelector('.home-mini-avatar canvas');
    if (accAvatar) drawAvatar(accAvatar).catch(() => {});

    const sel = view.querySelector('#homeVersion');
    const nameEl = view.querySelector('.home-mini-version-card .home-mini-instance-name');
    const metaEl = view.querySelector('.home-mini-version-card .home-mini-instance-meta');
    const versionIconEl = view.querySelector('.home-mini-version-icon');
    const btn = view.querySelector('.home-mini-btn');
    if (!sel || !nameEl) return;
    const installed = window.Store.get('installed') || [];
    const has = installed.length > 0 && !!sel.value;
    if (has) {
      const info = versionDisplay(sel);
      nameEl.textContent = info.label;
      metaEl.textContent = info.meta || '已选择实例';
      paintVersionIcon(versionIconEl, info.loader);
    } else {
      nameEl.textContent = '选择实例';
      metaEl.textContent = installed.length ? '点击选择要启动的实例' : '还没有可启动的实例';
      paintVersionIcon(versionIconEl, '');
    }
    if (btn && !btn.classList.contains('busy')) {
      btn.textContent = has ? '启动游戏' : '选择实例';
    }
  }

  function renderMinimal(root) {
    home._renderedMode = 'minimal';
    clearMiniTimer();
    window.Dom.clear(root);
    root.classList.add('home-minimal-view');
    els = {};

    const versionSelect = h('select.select', {
      id: 'homeVersion',
      style: { display: 'none' },
      onchange: () => {
        const p = parseInstKey(versionSelect.value);
        window.setLaunchTarget(p.id, p.dir);
        syncMinimalState();
      },
    });
    fillVersions(versionSelect);

    const miniLaunchBtn = h('button.btn.btn-primary.pressable.home-mini-btn', {
      type: 'button',
      onclick: async (e) => {
        e.stopPropagation();
        const installed = window.Store.get('installed') || [];
        if (!installed.length || !versionSelect.value) {
          openInstancePicker(miniLaunchBtn, versionSelect, { launchBtn: miniLaunchBtn, onPick: syncMinimalState });
          return;
        }
        await doLaunch(miniLaunchBtn);
      },
    }, '选择实例');

    const instanceName = h('div.home-mini-instance-name', null, '选择实例');
    const instanceMeta = h('div.home-mini-instance-meta');
    const versionIcon = h('div.home-mini-icon.home-mini-version-icon');
    const greetingEl = h('div.home-mini-greeting-text');
    const card = h('div.card.home-mini-card.home-mini-version-card', {
      title: '点击选择实例',
      onclick: () => openInstancePicker(card, versionSelect, { launchBtn: miniLaunchBtn, onPick: syncMinimalState }),
    },
      versionIcon,
      h('div.home-mini-info', null, instanceName, instanceMeta),
      miniLaunchBtn,
    );

    const miniAvatar = h('canvas.avatar-canvas', { width: 8, height: 8 });
    const accountName = h('div.home-mini-instance-name.home-mini-account-name');
    const accountMode = h('div.home-mini-instance-meta.home-mini-account-mode');
    const accountAction = h('span.home-mini-account-action');
    const accountCard = h('div.card.home-mini-card.home-mini-account-card', {
      title: '账户',
      onclick: () => {
        const dom = domainAccount();
        // 账户切换仅限个人域；站点型域内只能去账户页管理/登录当前域账号
        if (dom.managed) { window.app.goto('account'); return; }
        openAccountPicker(accountCard);
      },
    },
      h('div.home-mini-icon.home-mini-avatar', null, miniAvatar),
      h('div.home-mini-info', null, accountName, accountMode),
      accountAction,
    );

    root.append(h('div.home-minimal', null,
      h('div.home-minimal-inner', null,
        h('div.home-mini-greeting', null, greetingEl),
        h('div.home-mini-underline'),
        h('div.home-mini-cards', null, accountCard, card),
        versionSelect,
      ),
    ));

    els = { versionSelect, launchBtn: miniLaunchBtn, banners: null };
    home._refreshRunningRow = null;
    home._recentRefresh = null;
    home._refreshTiles = null;
    if (window.Store.state.gameRunning) setLaunching(miniLaunchBtn, false, '再启动一个');
    syncMinimalState();

    if (!miniSubscribed) {
      miniSubscribed = true;
      window.Store.on('account', () => {
        if (home._renderedMode === 'minimal') syncMinimalState();
      });
      window.Store.on('installed', () => {
        if (home._renderedMode !== 'minimal') return;
        const sel = rootEl2 && rootEl2.querySelector('#homeVersion');
        if (sel) fillVersions(sel);
        syncMinimalState();
      });
      window.Store.on('gameRunning', (running) => {
        if (home._renderedMode !== 'minimal') return;
        const btn = rootEl2 && rootEl2.querySelector('.home-mini-btn');
        if (btn) setLaunching(btn, false, running ? '再启动一个' : undefined);
      });
    }

    miniTimer = setInterval(() => {
      if (!document.body.contains(greetingEl)) { clearInterval(miniTimer); miniTimer = null; return; }
      greetingEl.textContent = greetingPhrase() + '，' + currentPlayerName();
    }, 60000);
    showHomeModeSwitch('minimal');
  }

  async function render(root) {
    rootEl2 = root;
    const mode = currentHomeMode();
    if (mode === 'minimal') {
      renderMinimal(root);
      return;
    }
    home._renderedMode = 'info';
    root.classList.remove('home-minimal-view');
    clearMiniTimer();
    window.Dom.clear(root);
    const s = window.Store.state;

    // ---------- 提示条区 ----------
    const banners = h('div.col', { style: { gap: '10px' } });
    renderBanners(banners);

    // ---------- 启动区 ----------
    const versionSelect = h('select.select', {
      id: 'homeVersion',
      style: { display: 'none' },
      onchange: () => { const p = parseInstKey(versionSelect.value); window.setLaunchTarget(p.id, p.dir); },
    });
    fillVersions(versionSelect);
    const initialVersion = versionDisplay(versionSelect);
    const versionIcon = h('span.launch-tile-icon.version-icon');
    paintVersionIcon(versionIcon, initialVersion.loader);
    const versionTrigger = h('button.launch-tile.launch-tile-version', {
      type: 'button',
      title: initialVersion.full,
      onclick: () => openInstancePicker(versionTrigger, versionSelect),
    },
      versionIcon,
      h('span.launch-tile-main', null,
        h('span.launch-tile-label', null, '游戏版本'),
        h('span.launch-tile-title.version-label', null, initialVersion.label),
        h('span.launch-tile-sub.version-meta', null, initialVersion.meta || '当前选择的实例'),
      ),
      h('span.launch-tile-arrow', null, '▾'),
    );

    const avatar = h('canvas.avatar-canvas', { width: 8, height: 8 });
    const domainAcc = domainAccount();
    const playerName = domainAcc.managed && !domainAcc.allowed
      ? '未登录域账号'
      : (domainAcc.account ? domainAcc.account.name : (s.settings ? s.settings.playerName : 'Steve'));
    const modeText = domainAcc.managed
      ? domainAcc.domain.name
      : (s.account ? (s.account.mode === 'msa' ? '微软正版' : s.account.mode === 'authlib' ? ((((window.Store.get('settings') || {}).authlibNames) || {})[s.account.root] || s.account.serverName || '皮肤站') : '离线账户') : '离线账户');
    const playerChip = h('div.player-chip.launch-tile.launch-tile-player', null,
      h('span.avatar-wrap.launch-tile-avatar', null, avatar),
      h('div.launch-tile-main', null,
        h('div.launch-tile-label', null, '账户'),
        h('div.pc-name.launch-tile-title', { title: playerName }, playerName),
        h('div.pc-mode.launch-tile-sub', { title: modeText }, modeText),
      ),
      h('button.btn.btn-ghost.btn-xs.launch-tile-action', {
        onclick: (e) => { e.stopPropagation(); closeActiveFloat(); window.app.goto('account'); },
      }, '管理'),
    );
    playerChip.style.cursor = 'pointer';
    playerChip.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const cur = domainAccount();
      if (cur.managed && !cur.allowed) { window.app.goto('account'); return; }
      openAccountPicker(playerChip);
    });

    // 账号变化 → 同步玩家卡片（登录/登出后）
    const syncPlayerChip = async () => {
      // 实时查当前 DOM：订阅只注册一次，但页面重渲染后元素会换新，不能捕获旧节点
      const dom = domainAccount();
      const acc = dom.account || {};
      const chip = document.querySelector('.view[data-view="home"] .player-chip') || playerChip;
      const nameEl = chip.querySelector('.pc-name');
      const modeEl = chip.querySelector('.pc-mode');
      const av = chip.querySelector('canvas');
      if (!nameEl) return;
      const blocked = dom.managed && !dom.allowed;
      nameEl.textContent = blocked ? '未登录域账号' : (acc.name || 'Steve');
      const mode = dom.managed
        ? dom.domain.name
        : (acc.mode === 'msa' ? '微软正版' : acc.mode === 'authlib' ? ((((window.Store.get('settings') || {}).authlibNames) || {})[acc.root] || acc.serverName || '皮肤站') : '离线账户');
      modeEl.textContent = mode;
      modeEl.title = mode;
      if (blocked) {
        if (av) await window.SkinView.drawHead3D(av, '');
        return;
      }
      try {
        const r = await window.smcl.getAvatar(acc.uuid || '', acc.name || 'Steve');
        if (av) await window.SkinView.drawHead3D(av, r && r.dataUrl);
      } catch {}
    };
    if (!home._accSub) { home._accSub = true; window.Store.on('account', () => syncPlayerChip()); }
    syncPlayerChip();

    const launchBtn = h('button.btn.btn-primary.btn-lg.launch-btn', {
      onclick: () => doLaunch(launchBtn),
    }, '启 动');
    if (s.gameRunning) setLaunching(launchBtn, false, '再启动一个');

    const runningNameEl = h('span.launch-running-name.ellipsis');
    const runningRow = h('div.launch-running', { style: { display: 'none' } },
      h('span.pulse-dot'),
      runningNameEl,
      h('button.btn.btn-danger.btn-xs.pressable', {
        onclick: async (e) => {
          e.stopPropagation();
          try {
            await window.smcl.kill();
            window.Store.set({ gameRunning: false });
            window.Toast.info('已发送结束指令');
          } catch (err) { window.Toast.error(err.message); }
        },
      }, '结束游戏'),
    );
    function refreshRunningRow() {
      const games = window.Store.get('runningGames') || [];
      const installed = window.Store.get('installed') || [];
      const names = games.map((g) => {
        const v = installed.find((x) => x.id === g.id);
        return v ? (v.displayName || v.id) : g.id;
      });
      runningRow.style.display = names.length ? 'flex' : 'none';
      runningNameEl.textContent = names.join('、');
      runningNameEl.title = names.join('、');
    }

    const launchCard = h('div.card.launch-card', null,
      h('div.launch-inner', null,
        h('div.launch-content', null, playerChip, versionTrigger),
        runningRow,
        h('div.launch-btn-row', null, launchBtn),
      ),
    );

    // ---------- 公告 ----------
    const activeDomain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const domainManaged = Boolean(activeDomain && !activeDomain.personal);
    const domainAnnouncement = domainManaged ? (((activeDomain.manifest || {}).announcement || {}).text || '') : '';
    const announceCard = domainManaged
      ? h('div.card.announce-card', null,
          h('div.card-head', null, h('div.card-title.ellipsis', { title: activeDomain.name + ' · 公告', style: { minWidth: 0 } }, activeDomain.name + ' · 公告')),
          h('div.card-body', null,
            h('div.banner.banner-info', null, '✦', h('div.grow', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.75', overflowWrap: 'anywhere', minWidth: 0 } }, domainAnnouncement || '域管理员还没有发布公告。')),
            h('div.muted', null, '当前处于站点型域，服务器、资源与账号由该域管理。'),
          ),
        )
      : h('div.card.announce-card', null,
          h('div.card-head', null, h('div.card-title', null, '公告')),
          h('div.card-body.announce-body', null, h('div.muted', null, '正在读取更新日志…')),
        );

    // 公告内容：个人域显示最新更新日志（每次发版自动更新）
    async function fillAnnounce() {
      const bodyEl = announceCard.querySelector('.announce-body');
      if (!bodyEl) return;
      if (domainManaged) {
        window.Dom.clear(bodyEl).append(
          h('div.banner.banner-info', null, '✦', h('div.grow', null, domainAnnouncement || '域管理员还没有发布公告。')),
          h('div.muted', null, '当前处于站点型域，服务器、资源与账号由该域管理。'),
        );
        return;
      }
      try {
        const r = await window.smcl.releaseNotes();
        if (!r || !r.ok) throw new Error('no notes');
        const shown = r.items.slice(0, 2).map((t) => (String(t).length > 48 ? String(t).slice(0, 48) + '…' : String(t)));
        window.Dom.clear(bodyEl).append(...[
          h('div.banner.banner-info.announce-head', null, '✦',
            h('div.grow', null,
              h('div', { style: { fontWeight: '650' } }, 'v' + r.version + ' 更新'),
              r.date ? h('div.announce-date', null, r.date) : null,
            )),
          h('div.col.announce-list', null,
            ...shown.map((t) => h('div.announce-item', { title: t }, '· ' + t)),
          ),
          r.items.length > shown.length
            ? h('button.announce-more', { onclick: () => openReleaseNotes(r) }, '查看全部 ' + r.items.length + ' 条更新 ›')
            : null,
        ].filter(Boolean));
      } catch {
        window.Dom.clear(bodyEl).append(
          h('div.banner.banner-info', null, '✦', h('div.grow', null, '欢迎使用星启 STMCL')),
          h('div.muted', null, '更新日志暂不可用，可前往皮肤站查看。'),
        );
      }
    }

    /** 公告卡「查看全部」：完整更新日志弹窗 */
    function openReleaseNotes(r) {
      let modal = null;
      modal = window.Modal.open({
        title: 'v' + r.version + ' 更新' + (r.date ? ' · ' + r.date : ''),
        body: (el) => {
          const list = h('div.announce-modal-list');
          for (const t of r.items) list.append(h('div.announce-modal-item', null, '· ' + t));
          el.append(list);
        },
        footer: [h('button.btn.btn-primary', { onclick: () => modal.close(true) }, '知道了')],
      });
    }

    // ---- 组件化首页：卡片可拖拽 / 缩放 / 刷新，互不重叠，页面可滚动 ----
    const srvCard = serverCard();
    const calCard = calendarCard();
    const recent = recentCard();
    const widgets = [
      { id: 'launch', title: '启动', card: launchCard, refresh: () => paintVersionTrigger(els.versionSelect) },
      { id: 'recent', title: '从最近的项目开始', card: recent, refresh: () => recent.__refresh && recent.__refresh() },
      { id: 'servers', title: '服务器', card: srvCard, refresh: () => srvCard.__refresh && srvCard.__refresh() },
      { id: 'calendar', title: '日历', card: calCard, refresh: () => calCard.__refresh && calCard.__refresh() },
      { id: 'announce', title: '公告', card: announceCard, refresh: () => fillAnnounce() },
      { id: 'clock', title: '时钟', card: clockCard(), refresh: () => {} },
    ];
    const canvas = h('div.home-canvas.mt-12');
    root.append(banners, canvas);
    const holderMap = mountWidgets(canvas, widgets);
    fillAnnounce();
    els.canvas = canvas;
    void holderMap;

    setTimeout(() => drawAvatar(avatar), 800);
    els = { banners, versionSelect, versionTrigger, launchBtn };
    home._refreshRunningRow = refreshRunningRow;
    home._recentRefresh = () => recent.__refresh && recent.__refresh();
    refreshRunningRow();
    setTimeout(refreshStatus, 800);

    // 数据异步到达后刷新状态卡片（去重订阅）
    if (!home._subscribed) {
      home._subscribed = true;
      window.Store.on('installed', () => {
        if (home._recentRefresh) home._recentRefresh();
        if (window.Store.state.view === 'home') refreshServerCard(false);
      });
      // 游戏运行状态变化（含游戏自行退出）→ 同步启动按钮、运行行与最近项目
      window.Store.on('gameRunning', (running) => {
        if (els.launchBtn) setLaunching(els.launchBtn, false, running ? '再启动一个' : undefined);
        if (home._refreshRunningRow) home._refreshRunningRow();
        if (!running) setTimeout(() => { if (home._recentRefresh) home._recentRefresh(); }, 1200);
      });
      window.Store.on('runningGames', () => { if (home._refreshRunningRow) home._refreshRunningRow(); });
      // 域清单刷新后重新计算服务器卡上的整合包版本提示/更新按钮。
      window.Store.on('domain', () => {
        if (window.Store.state.view === 'home') refreshServerCard(false);
      });
      window.addEventListener('swustmcl:servers-changed', () => {
        if (window.Store.state.view === 'home') refreshServerCard(false);
      });
    }
    home._refreshTiles = () => {
      if (!els.statusGrid) return;
      const tiles = els.statusGrid.querySelectorAll('.st-value');
      const fns = [javaTileValue, dirsTileValue, installedTileValue, safetyTileValue];
      tiles.forEach((el, i) => {
        Promise.resolve(fns[i]()).then((v) => {
          window.Dom.clear(el).append(...[].concat(v).filter(Boolean));
          const tile = el.closest('.status-tile');
          if (tile) tile.title = String(tile.querySelector('.st-label') ? tile.querySelector('.st-label').textContent : '') + '：' + String(el.textContent || '').replace(/\s+/g, ' ').trim();
        }).catch(() => {});
      });
    };
    home._refreshTiles();
    showHomeModeSwitch('info');
  }

  // ---- 状态瓦片取值（独立函数，便于数据到达后刷新） ----
  function javaTileValue() {
    const list = window.Store.state.javaList || [];
    if (!list.length) return h('span.badge.badge-orange', null, '未检测到');
    const need = latestRequiredJava();
    const ok = list.some((j) => j.major >= need);
    return [
      h('span.badge.' + (ok ? 'badge-green' : 'badge-orange'), null, `${list.length} 个可用`),
      h('span.faint', null, `最高 ${Math.max(...list.map((j) => j.major))} · 需 ${need}+`),
    ];
  }
  function dirsTileValue() {
    const installed = window.Store.state.installed || [];
    const seen = new Map();
    for (const v of installed) if (v.dir && !seen.has(v.dir)) seen.set(v.dir, v.dirName || v.dir);
    const names = [...seen.values()];
    return [
      h('span', null, `${seen.size} 个目录`),
      h('span.faint.ellipsis', null, names.length ? names.join(' · ') : '未发现'),
    ];
  }
  function installedTileValue() {
    return h('span', null, `${(window.Store.state.installed || []).length} 个`);
  }
  function safetyTileValue() {
    const s = window.Store.state;
    return [
      h('span.badge.badge-green', null, '正常'),
      s.settings && s.settings.gpuFallback ? h('span.badge.badge-orange', null, 'GPU 兼容模式') : null,
    ];
  }

  function renderBanners(container) {
    window.Dom.clear(container);
    const s = window.Store.state;
    // 新正式版
    if (s.newReleaseInfo) {
      container.append(h('div.banner.banner-info', null,
        '⬆',
        h('div.grow', null, h('b', null, `Minecraft ${s.newReleaseInfo.version} 已发布`), '，点击右侧一键安装'),
        h('button.btn.btn-primary.btn-sm.pressable', {
          onclick: () => window.app.goto('download'),
        }, '去安装'),
        h('button.iconbtn', { title: '忽略', onclick: () => { window.Store.set({ newReleaseInfo: null }); renderBanners(container); } }, '✕'),
      ));
    }
    // 启动器更新
    if (s.updateInfo) {
      container.append(h('div.banner.banner-ok', null,
        '✦',
        h('div.grow', null, h('b', null, `启动器新版本 ${s.updateInfo.version}`), ' 可用'),
        h('button.btn.btn-primary.btn-sm.pressable', { onclick: () => window.app.installLauncherUpdate(s.updateInfo) }, '一键更新'),
      ));
    }
  }

  function statusTile(label, icon, valueFn) {
    const valueEl = h('div.st-value', null, h('span.skeleton', { style: { width: '80px', height: '14px' } }));
    const tile = h('div.card.status-tile', null,
      h('span.st-label', null, `${icon} ${label}`),
      valueEl,
    );
    Promise.resolve(valueFn()).then((v) => {
      window.Dom.clear(valueEl).append(...[].concat(v).filter(Boolean));
      tile.title = label + '：' + String(valueEl.textContent || '').replace(/\s+/g, ' ').trim();
    }).catch(() => {
      window.Dom.clear(valueEl).append(h('span.faint', null, '获取失败'));
    });
    return tile;
  }

  async function refreshStatus() {
    if (!(window.Store.state.javaList || []).length) {
      try {
        const list = await window.smcl.detectJava();
        window.Store.set({ javaList: list });
      } catch {}
    }
  }

  function fillVersions(select) {
    const list = window.Store.state.installed || [];
    window.Dom.clear(select);
    if (!list.length) {
      select.append(h('option', { value: '' }, '（暂无实例，请先下载）'));
      return;
    }
    const saved = savedLaunchTarget() || {};
    const preferredId = window.Store.get('homeVersionId') || saved.id || '';
    const preferredDir = window.Store.get('homeVersionDir') || saved.dir || '';
    const hit = list.find((v) => v.id === preferredId && (!preferredDir || v.dir === preferredDir)) || list.find((v) => v.id === preferredId);
    for (const v of list) {
      select.append(h('option', { value: instKey(v), dataset: { id: v.id, dir: v.dir || '' } }, `${v.id}${v.loader !== '原版' ? ` · ${v.loader}` : ''}${v.dirName !== '主目录' ? `（${v.dirName}）` : ''}`));
    }
    const first = hit || list[0];
    select.value = instKey(first);
    window.setLaunchTarget(first.id, first.dir || '');
  }

  async function doLaunch(btn) {
    const pick = parseInstKey(els.versionSelect.value);
    const id = pick.id;
    if (!id) {
      window.Toast.warn('还没有可启动的实例，先去「下载游戏」装一个吧');
      return;
    }
    const dom = domainAccount();
    if (dom.managed && !dom.allowed) {
      window.Toast.warn('请先登录「' + dom.domain.name + '」域账号');
      window.app.goto('account');
      return;
    }
    const inst = (window.Store.state.installed || []).find((v) => v.id === id && (!pick.dir || v.dir === pick.dir)) || (window.Store.state.installed || []).find((v) => v.id === id);
    // 以刚点下的实例为准，避免启动后/返回首页时跳回旧选择
    window.setLaunchTarget(id, pick.dir || (inst && inst.dir) || '');
    setLaunching(btn, true, '启动中…');
    try {
      // 启动前自动补全缺失依赖（jar 损坏检测在主进程 repair.check 里）
      await window.LaunchFeedback.run(
        () => window.smcl.launch(id, inst ? inst.dir : undefined),
        { title: '正在启动游戏…', success: '游戏启动成功' }
      );
      setLaunching(btn, false, '再启动一个');
      window.Store.set({ gameRunning: true });
      if (els.runningWidget) {
        els.runningWidget.dataset.gameHidden = '0';
        if (els.canvas && els.canvas.__domainLayout) applyDomainLayout(els.canvas, els.canvas.__domainLayout);
        else { els.runningWidget.style.display = 'block'; if (els.canvas) updateCanvasHeight(els.canvas); }
      }
    } catch (e) {
      setLaunching(btn, false);
      // 启动失败后立即刷新实例状态（可能缺 jar）
      window.app.refreshInstalled();
    }
  }

  function setLaunching(btn, busy, text) {
    window.Dom.clear(btn);
    if (busy) {
      btn.classList.add('busy');
      btn.disabled = true;
      btn.append(h('span.spinner'), h('span', { style: { marginLeft: '8px' } }, text || '启动中…'));
    } else {
      btn.classList.remove('busy');
      btn.disabled = false;
      btn.textContent = text || (btn.classList.contains('home-mini-btn') ? '启动游戏' : '启 动');
    }
  }

  async function drawAvatar(canvas) {
    const dom = domainAccount();
    if (dom.managed && !dom.allowed) {
      await window.SkinView.drawHead3D(canvas, '');
      return;
    }
    const acc = dom.account || window.Store.state.account;
    try {
      const r = await window.smcl.getAvatar(acc ? acc.uuid : '', acc ? acc.name : 'Steve');
      await window.SkinView.drawHead3D(canvas, r && r.dataUrl);
    } catch {}
  }

  function latestRequiredJava() {
    const list = window.Store.state.installed || [];
    return list.reduce((m, v) => Math.max(m, v.javaMajor || 8), 8);
  }

  window.Pages = window.Pages || {};
  const home = {
    render,
    onShow() {
      const want = currentHomeMode();
      if (want !== home._renderedMode) {
        render(rootEl2 || document.querySelector('.view[data-view="home"]'));
        return;
      }
      if (want === 'minimal') {
        syncMinimalState();
        showHomeModeSwitch('minimal');
        return;
      }
      showHomeModeSwitch('info');
      if (els.versionSelect) { fillVersions(els.versionSelect); paintVersionTrigger(els.versionSelect); }
      if (els.banners) renderBanners(els.banners);
      if (home._refreshTiles) home._refreshTiles();
      drawAvatar(document.querySelector('.player-chip canvas'));
    },
    onEnter() {
      // 真正从其它页面进入首页时才强制探测；窗口 focus/程序化 onShow 不触发。
      if (home._renderedMode === 'minimal') return;
      refreshServerCard(true);
      if (window.DomainContext && window.DomainContext.ensureFresh) window.DomainContext.ensureFresh(15000).catch(() => {});
    },
    onReclick() {
      // 已经在首页时重复点“首页”：同样强制探测，但由 refreshServerCard 合并连点。
      if (home._renderedMode === 'minimal') return;
      refreshServerCard(true);
      if (window.DomainContext && window.DomainContext.ensureFresh) window.DomainContext.ensureFresh(15000).catch(() => {});
    },
    onHide() {
      hideHomeModeSwitch();
    },
  };
  window.Pages.home = home;
})();
