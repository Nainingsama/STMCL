'use strict';
/**
 * 设置：左侧分组导航 + 分区内容（外观 / 首页与导航 / 启动默认值 / Java 与性能 / 存储 / 更新 / 关于）。
 */
(function () {
  const { h, fmtSize } = window.Dom;
  let rootEl = null;
  let contentEl = null;
  let themeUnsub = null;
  let pageDisposers = [];
  let justRendered = false;
  let renderedRev = null;
  let activeSection = 'home-nav';
  let connectionTestRunner = null;
  let requestedSection = '';
  let searchQuery = '';
  let logFilter = 'all';

  const set = (patch) => window.smcl.save(patch).then((s) => window.Store.set({ settings: s })).catch((e) => window.Toast.error(e.message.replace(/^Error: /, '')));

  // ------------------------------------------------------------ 导航与图标
  const ICONS = {
    search: '<circle cx="8.8" cy="8.8" r="4.2"/><path d="M12 12l4 4"/>',
    interface: '<rect x="3" y="4" width="14" height="10" rx="2"/><path d="M7 17h6M10 14v3"/>',
    appearance: '<path d="M10 3a7 7 0 1 0 0 14c1 0 1.7-.7 1.7-1.6 0-.45-.2-.85-.5-1.15-.3-.3-.45-.7-.45-1.1 0-.9.7-1.55 1.6-1.55H14a3 3 0 0 0 3-3C17 5.5 13.9 3 10 3z"/><circle cx="6.6" cy="8.4" r="0.8" fill="currentColor" stroke="none"/><circle cx="8.4" cy="5.9" r="0.8" fill="currentColor" stroke="none"/><circle cx="11.5" cy="5.8" r="0.8" fill="currentColor" stroke="none"/>',
    home: '<path d="M3 9.5L10 3l7 6.5V17a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1z"/>',
    game: '<rect x="2.8" y="6.1" width="14.4" height="8.2" rx="3.2"/><path d="M6.5 9.1v2.4M5.3 10.3h2.4M12.5 9.6h.1M14.1 11.1h.1"/>',
    launch: '<path d="M10 3l1.8 3.5 3.8.5-2.8 2.6.7 3.8L10 11.6l-3.5 1.8.7-3.8L4.4 7l3.8-.5z"/>',
    cpu: '<rect x="6" y="6" width="8" height="8" rx="1.6"/><path d="M8.4 3.2V6M11.6 3.2V6M8.4 14v2.8M11.6 14v2.8M3.2 8.4H6M3.2 11.6H6M14 8.4h2.8M14 11.6h2.8"/>',
    shield: '<path d="M10 2.7l5.6 2.1v4.9c0 3.4-2.2 5.8-5.6 7.1-3.4-1.3-5.6-3.7-5.6-7.1V4.8z"/><path d="M7.5 9.8l1.7 1.7 3.3-3.3"/>',
    storage: '<rect x="3" y="4" width="14" height="5.2" rx="1.8"/><rect x="3" y="10.8" width="14" height="5.2" rx="1.8"/><path d="M5.7 6.6h.1M5.7 13.4h.1"/>',
    update: '<path d="M15.6 8.2A5.6 5.6 0 1 0 16 12.4"/><path d="M15.6 3.6v4.6h-4.6"/>',
    about: '<circle cx="10" cy="10" r="6.8"/><path d="M10 9v4.2M10 6.4h.1"/>',
    repo: '<path d="M4.5 4.5A1.5 1.5 0 0 1 6 3h9.5v13H6a1.5 1.5 0 0 0-1.5 1.5z"/><path d="M4.5 4.5v13M7.5 6.5H12M7.5 9.5H12"/>',
    book: '<path d="M3.5 4.5c2.3-.8 4.4-.4 6.5 1 2.1-1.4 4.2-1.8 6.5-1v10.5c-2.3-.8-4.4-.4-6.5 1-2.1-1.4-4.2-1.8-6.5-1z"/><path d="M10 5.5v10.5"/>',
    external: '<path d="M8 4H4.2v11.8H16V12"/><path d="M10.5 3.5h6v6M16.5 3.5L9 11"/>',
    issue: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.5v4.3M10 13.4h.1"/>',
    download: '<path d="M10 3.5v9m0 0L6.5 9M10 12.5 13.5 9M4 16h12"/>',
    code: '<path d="M7.5 5.5L3 10l4.5 4.5M12.5 5.5L17 10l-4.5 4.5"/>',
    spark: '<path d="M10 2.8l1.7 3.8 4.4.6-3.2 2.8.9 4.2-3.8-2.2-3.8 2.2.9-4.2L4 7.2l4.3-.6z"/>',
    users: '<circle cx="10" cy="6.5" r="3.2"/><path d="M3.5 17c1-3.4 3.6-5 6.5-5s5.5 1.6 6.5 5"/>',
    folder: '<path d="M3 5.8h5.2l1.4 1.9H17v7.5H3z"/>',
    moon: '<path d="M15.3 12.5A5.8 5.8 0 0 1 7.5 4.7a5.8 5.8 0 1 0 7.8 7.8z"/>',
    sun: '<circle cx="10" cy="10" r="3"/><path d="M10 2.8v1.6M10 15.6v1.6M2.8 10h1.6M15.6 10h1.6M4.9 4.9l1.1 1.1M14 14l1.1 1.1M15.1 4.9 14 6M6 14l-1.1 1.1"/>',
    oled: '<rect x="3" y="4" width="14" height="10" rx="2"/><path d="M7 17h6"/><path d="M8 8.5h4"/>',
    system: '<rect x="3" y="4" width="6.5" height="12" rx="1.4"/><rect x="10.5" y="4" width="6.5" height="12" rx="1.4"/>',
    check: '<path d="M4.2 10.2l3.6 3.6 8-8"/>',
    beta: '<path d="M8 3h4M9 3v4.3L4.8 15a1.2 1.2 0 0 0 1 1.8h8.4a1.2 1.2 0 0 0 1-1.8L11 7.3V3"/>',
    chevron: '<path d="M5 8l5 5 5-5"/>',
  };

  function svg(path, size = 16) {
    const el = h('span', { style: { display: 'inline-flex', width: size + 'px', height: size + 'px', flex: 'none', alignItems: 'center', justifyContent: 'center' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
    return el;
  }

  const THEME_OPTIONS = [
    { id: 'dark', label: '深色', icon: ICONS.moon },
    { id: 'light', label: '浅色', icon: ICONS.sun },
    { id: 'oled', label: 'OLED 纯黑', icon: ICONS.oled },
    { id: 'system', label: '跟随系统', icon: ICONS.system },
  ];
  const ACCENT_OPTIONS = [
    { id: 'brand', label: '校徽蓝', swatch: 'linear-gradient(135deg,#1668dc,#4b8df0)' },
    { id: 'pink', label: '樱花粉', swatch: 'linear-gradient(135deg,#d94f95,#f07fb3)' },
    { id: 'orange', label: '琥珀橙', swatch: 'linear-gradient(135deg,#e8822d,#f9b466)' },
    { id: 'green', label: '森林绿', swatch: 'linear-gradient(135deg,#249f68,#55d396)' },
    { id: 'purple', label: '星云紫', swatch: 'linear-gradient(135deg,#8b5cf6,#b996ff)' },
    { id: 'cyan', label: '海盐青', swatch: 'linear-gradient(135deg,#12a4b8,#4fd4e6)' },
    { id: 'red', label: '珊瑚红', swatch: 'linear-gradient(135deg,#d94b52,#f47e84)' },
    { id: 'gold', label: '月光金', swatch: 'linear-gradient(135deg,#c99526,#edc261)' },
    { id: 'mint', label: '薄荷绿', swatch: 'linear-gradient(135deg,#1fa99a,#5ee0cf)' },
    { id: 'indigo', label: '靛紫蓝', swatch: 'linear-gradient(135deg,#5566e8,#8c98ff)' },
    { id: 'lime', label: '青柠绿', swatch: 'linear-gradient(135deg,#6fa52d,#a7d85c)' },
    { id: 'cocoa', label: '焦糖棕', swatch: 'linear-gradient(135deg,#a96a3f,#d39a6d)' },
    { id: 'slate', label: '石墨灰', swatch: 'linear-gradient(135deg,#5b6b82,#8796ad)' },
    { id: 'wallpaper', label: '跟随壁纸取色', swatch: 'conic-gradient(from 210deg,#1668dc,#249f68,#e8822d,#d94f95,#8b5cf6,#1668dc)' },
  ];

  const NAV_GROUPS = [
    {
      id: 'interface', label: '界面', icon: ICONS.interface,
      items: [
        { id: 'home-nav', label: '首页与导航', icon: ICONS.home, desc: '启动页与侧边栏导航', keywords: '首页 导航 启动页 默认页面 侧边栏 显示 隐藏 导航栏 快捷 切换 账户 实例 选择' },
        { id: 'appearance', label: '外观', icon: ICONS.appearance, desc: '壁纸、主题色与界面外观', keywords: '外观 壁纸 主题 深色 浅色 颜色 亮度 模糊 透明度 蒙版 填充 壁纸模式 轮换 不透明度 取色 液态 玻璃 对比度 增强 性能 可读性' },
      ],
    },
    {
      id: 'game', label: '游戏', icon: ICONS.game,
      items: [
        { id: 'launch', label: '启动默认值', icon: ICONS.game, desc: '启动行为与默认实例隔离', keywords: '启动 默认 全屏 关闭 托盘 隐藏 版本隔离 自动隐藏' },
        { id: 'download-res', label: '下载资源', icon: ICONS.download, desc: '下载记录、下载源、并发与限速', keywords: '下载 记录 任务 历史 下载记录 下载任务 下载源 并发 线程 限速 速度 DoH DNS CurseForge API Key 网络' },
        { id: 'java', label: 'Java 与性能', icon: ICONS.cpu, desc: 'Java 运行时、内存、JVM 与显卡', keywords: 'Java JDK 路径 内存 分配 自动优化 优化 JVM 参数 GPU 显卡 高性能 兼容 搜狗 输入法 性能 自动下载 运行时 创建实例 runtime' },
      ],
    },
    {
      id: 'privacy', label: '数据与隐私', icon: ICONS.shield,
      items: [
        { id: 'storage', label: '存储', icon: ICONS.storage, desc: '游戏存储位置与下载缓存', keywords: '存储 数据 目录 路径 位置 游戏存储位置 磁盘 更改 打开 缓存 下载缓存 清除缓存' },
      ],
    },
    {
      id: 'support', label: '应用与支持', icon: ICONS.about,
      items: [
        { id: 'update', label: '更新', icon: ICONS.update, desc: '启动器更新、通道与更新日志', keywords: '更新 检查 自动 通道 测试版 正式版 新版本 提醒 Minecraft 更新日志 往期 历史 changelog 公告' },
        { id: 'about', label: '关于', icon: ICONS.about, desc: '项目信息、GitHub 与诊断日志', keywords: '关于 GitHub 开源 源码 许可 许可证 MIT 版本 日志 诊断 反馈 issues releases' },
      ],
    },
  ];

  const NAV_ITEMS = [];
  const NAV_MAP = {};
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      const entry = { ...item, group: group.label };
      NAV_ITEMS.push(entry);
      NAV_MAP[item.id] = entry;
    }
  }

  function disposeThemeSub() {
    if (themeUnsub) {
      try { themeUnsub(); } catch {}
      themeUnsub = null;
    }
    for (const fn of pageDisposers) {
      try { fn(); } catch {}
    }
    pageDisposers = [];
  }

  function selectSection(id) {
    if (!NAV_MAP[id] || !rootEl) return;
    const changed = id !== activeSection;
    activeSection = id;
    rootEl.querySelectorAll('.settings-nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.section === id);
    });
    paintPage();
    if (changed) {
      const mainEl = document.getElementById('main');
      if (mainEl) mainEl.scrollTop = 0;
    }
  }

  function applySearch() {
    if (!rootEl) return;
    const q = searchQuery.trim().toLowerCase();
    let visible = 0;
    rootEl.querySelectorAll('.settings-nav-item').forEach((btn) => {
      const hit = !q || String(btn.dataset.search || '').includes(q);
      btn.style.display = hit ? '' : 'none';
      if (hit) visible += 1;
    });
    const empty = rootEl.querySelector('.settings-search-empty');
    if (empty) empty.hidden = visible > 0;
  }

  function firstSearchMatch() {
    if (!rootEl) return null;
    const q = searchQuery.trim().toLowerCase();
    for (const btn of rootEl.querySelectorAll('.settings-nav-item')) {
      if (btn.style.display === 'none') continue;
      if (!q || String(btn.dataset.search || '').includes(q)) return btn.dataset.section;
    }
    return null;
  }

  function buildNav(s) {
    const searchInput = h('input.settings-search-input', {
      type: 'text',
      value: searchQuery,
      placeholder: '搜索设置',
      autocomplete: 'off',
      spellcheck: 'false',
      oninput: () => { searchQuery = searchInput.value; applySearch(); },
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          const id = firstSearchMatch();
          if (id) {
            e.preventDefault();
            selectSection(id);
          }
        }
      },
    });
    const nav = h('aside.settings-side', null,
      h('div.settings-search', null, svg(ICONS.search, 15), searchInput),
      h('div.settings-nav-wrap', null,
        h('div.settings-nav-items', null, ...NAV_ITEMS.map((item) =>
          h('button.settings-nav-item', {
            dataset: { section: item.id, search: `${item.group} ${item.label} ${item.keywords || ''}` },
            onclick: () => selectSection(item.id),
          }, svg(item.icon, 16), h('span', null, item.label))
        )),
        h('div.settings-search-empty', { hidden: true }, '没有匹配的设置项'),
      ),
      h('div.settings-side-foot', null,
        h('img.settings-side-logo', { src: 'assets/logo.png', alt: '' }),
        h('div', null,
          h('div.settings-side-name', null, '星启 STMCL'),
          h('div.settings-side-ver', null, s ? `v${window.Store.state.version || ''}` : ''),
        ),
      ),
    );
    return nav;
  }

  function pageHead(meta) {
    return h('div.settings-page-head', null,
      h('span.settings-page-head-icon', null, svg(meta.icon, 20)),
      h('div', { style: { minWidth: 0 } },
        h('div.settings-page-title', null, meta.label),
        meta.desc ? h('div.settings-page-desc', null, meta.desc) : null,
      ),
    );
  }

  function render(root) {
    rootEl = root;
    disposeThemeSub();
    window.Dom.clear(root);
    const s = window.Store.get('settings') || {};
    renderedRev = Number.isFinite(s.rev) ? s.rev : null;
    if (!NAV_MAP[activeSection]) activeSection = 'home-nav';

    contentEl = h('div.settings-content');
    const shell = h('div.settings-shell', null, buildNav(s), contentEl);
    root.append(shell);
    root.querySelectorAll('.settings-nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.section === activeSection);
    });
    applySearch();
    paintPage();
    justRendered = true;
  }

  function paintPage() {
    if (!contentEl) return;
    disposeThemeSub();
    window.Dom.clear(contentEl);
    const s = window.Store.get('settings') || {};
    const meta = NAV_MAP[activeSection] || NAV_MAP['home-nav'];
    contentEl.append(pageHead(meta));
    const body = h('div.settings-page');
    contentEl.append(body);
    connectionTestRunner = null;

    let nodes = [];
    switch (activeSection) {
      case 'appearance':
        nodes = [appearanceEffectsCard(s), appearanceCard(s)];
        break;
      case 'home-nav':
        nodes = homeNavPage(s);
        break;
      case 'launch':
        nodes = [launchDefaultsCard(s)];
        break;
      case 'download-res':
        nodes = [contentDownloadCard(s), networkCard(s), proxyCard(s), connectionTestCard(s), downloadTasksLinkCard()];
        break;
      case 'java':
        nodes = [javaCard(s), memoryCard(s), perfCard(s)];
        break;
      case 'storage':
        nodes = storagePage(s);
        break;
      case 'update':
        nodes = updatePage(s);
        break;
      case 'about':
        nodes = aboutPage(s);
        break;
      default:
        nodes = [];
    }
    body.append(...nodes.filter(Boolean));
  }

  // ------------------------------------------------------------ 启动默认值
  function launchDefaultsCard(s) {
    const LANG_OPTIONS = [
      ['follow', '跟随启动器语言'],
      ['zh_cn', '简体中文（中国大陆）'],
      ['zh_tw', '繁體中文（台灣）'],
      ['en_us', 'English (US)'],
      ['ja_jp', '日本語'],
      ['ko_kr', '한국어'],
    ];
    const langVal = LANG_OPTIONS.some(([v]) => v === s.defaultGameLanguage) ? s.defaultGameLanguage : 'follow';
    const langSel = h('select.select', {
      style: { minWidth: '180px' },
      onchange: (e) => set({ defaultGameLanguage: e.target.value }),
    }, ...LANG_OPTIONS.map(([value, label]) => h('option', { value, selected: value === langVal }, label)));

    const isolateSwitch = h('button.switch' + (s.isolateByDefault ? '.on' : ''), {
      onclick: () => { isolateSwitch.classList.toggle('on'); set({ isolateByDefault: isolateSwitch.classList.contains('on') }); },
    });
    const fsSwitch = h('button.switch' + (s.fullscreen ? '.on' : ''), {
      onclick: () => { fsSwitch.classList.toggle('on'); set({ fullscreen: fsSwitch.classList.contains('on') }); },
    });
    const maxSwitch = h('button.switch' + (s.maximizeWindow ? '.on' : ''), {
      onclick: () => { maxSwitch.classList.toggle('on'); set({ maximizeWindow: maxSwitch.classList.contains('on') }); },
    });
    const res = s.resolution || {};
    let lastWidth = Math.max(320, Math.min(7680, Math.round(Number(res.width) || 854)));
    let lastHeight = Math.max(240, Math.min(4320, Math.round(Number(res.height) || 480)));
    const widthIn = h('input.input', {
      type: 'number', min: '320', max: '7680', step: '1', value: String(lastWidth),
      style: { width: '120px' }, title: '游戏启动时窗口的宽度',
    });
    const heightIn = h('input.input', {
      type: 'number', min: '240', max: '4320', step: '1', value: String(lastHeight),
      style: { width: '120px' }, title: '游戏启动时窗口的高度',
    });
    const commitResolution = () => {
      const width = Math.round(Number(widthIn.value));
      const height = Math.round(Number(heightIn.value));
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || width > 7680 || height < 240 || height > 4320) {
        window.Toast.warn('窗口尺寸无效：宽度需为 320~7680，高度需为 240~4320');
        widthIn.value = String(lastWidth);
        heightIn.value = String(lastHeight);
        return;
      }
      lastWidth = width;
      lastHeight = height;
      set({ resolution: { enabled: true, width, height } });
    };
    widthIn.addEventListener('change', commitResolution);
    heightIn.addEventListener('change', commitResolution);

    const autoHideSwitch = h('button.switch' + (s.autoHideOnGame !== false ? '.on' : ''), {
      onclick: () => { autoHideSwitch.classList.toggle('on'); set({ autoHideOnGame: autoHideSwitch.classList.contains('on') }); },
    });

    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '启动默认值')),
      h('div.card-body', null,
        row('默认游戏语言', '用于新实例的语言，现有存档保留游戏内语言设置。', langSel),
        row('全屏', '启动时让游戏以全屏模式运行。', fsSwitch),
        row('最大化窗口', '启动时最大化 Minecraft 窗口。', maxSwitch),
        row('宽度', '游戏启动时窗口的宽度（320~7680）。', widthIn),
        row('高度', '游戏启动时窗口的高度（240~4320）。', heightIn),
        row('启动游戏后', '自动隐藏启动器到系统托盘；所有游戏实例都退出后自动恢复窗口', autoHideSwitch),
        row('版本隔离', '开启后每个版本使用独立的 mods / saves / config 目录（gameDir 指向实例目录）', isolateSwitch),
        row('关闭启动器时', '最小化按钮：最小化到任务栏；关闭按钮选择「最小化到托盘」才会隐藏到托盘；正在运行的游戏窗口不受影响',
          segGroup(['ask', 'minimize', 'close'], ['每次询问', '最小化到托盘', '直接退出'], s.closeAction || 'ask', (v) => set({ closeAction: v })), true),
      ),
    );
  }

  // ------------------------------------------------------------ 首页与导航
  function homeNavPage(s) {
    const START_OPTIONS = [
      ['home', '首页'],
      ['versions', '版本管理'],
      ['download', '下载'],
      ['account', '账户'],
    ];
    const startView = START_OPTIONS.some(([v]) => v === s.startView) ? s.startView : 'home';
    const startSelect = h('select.select', {
      style: { minWidth: '150px' },
      onchange: (e) => set({ startView: e.target.value }),
    }, ...START_OPTIONS.map(([value, label]) => h('option', { value, selected: value === startView }, label)));

    const NAV_TOGGLES = [
      { view: 'account', label: '账户', icon: ICONS.about, desc: '账户与角色管理' },
      { view: 'versions', label: '版本管理', icon: ICONS.game, desc: '已安装实例、MOD 与实例设置' },
      { view: 'download', label: '下载', icon: ICONS.download, desc: '原版游戏、Mod、整合包与各类资源下载' },
    ];
    const hidden = new Set((Array.isArray(s.hiddenNavViews) ? s.hiddenNavViews : [])
      .filter((v) => NAV_TOGGLES.some((item) => item.view === v)));

    const navRows = NAV_TOGGLES.map((item) => {
      const sw = h('button.switch' + (!hidden.has(item.view) ? '.on' : ''), {
        title: '显示 / 隐藏侧边栏导航',
        onclick: () => {
          const on = !sw.classList.contains('on');
          sw.classList.toggle('on', on);
          if (on) hidden.delete(item.view);
          else hidden.add(item.view);
          const next = Array.from(hidden);
          set({ hiddenNavViews: next }).then(() => {
            if (window.app && window.app.applyNavVisibility) {
              window.app.applyNavVisibility(window.Store.get('settings') || { hiddenNavViews: next });
            }
          });
        },
      });
      return row(
        h('span.row-with-icon', null, svg(item.icon, 15), h('span', null, item.label)),
        item.desc,
        sw,
      );
    });

    const homeMode = s.homeMode === 'minimal' ? 'minimal' : 'info';
    const homeModeSeg = segGroup(['info', 'minimal'], ['信息', '极简'], homeMode, (v) => set({ homeMode: v }));

    const HM_STYLES = [
      {
        id: 'panel',
        label: '侧栏面板',
        desc: '左侧玻璃面板，账户、整合包与启动入口',
        icon: '<rect x="3" y="4" width="14" height="12" rx="2"/><rect x="4.5" y="5.5" width="4" height="9" rx="1.2"/><rect x="10" y="6" width="5" height="1.8" rx="0.7"/><rect x="10" y="9" width="5" height="1.8" rx="0.7"/>',
      },
      {
        id: 'classic',
        label: '经典居中',
        desc: '居中问候，账户与实例卡片上下排列',
        icon: '<rect x="5" y="4" width="10" height="2" rx="1"/><rect x="3" y="8" width="14" height="3.5" rx="1"/><rect x="3" y="13" width="14" height="3.5" rx="1"/>',
      },
      {
        id: 'floating',
        label: '右下悬浮',
        desc: '右下角横排双卡片，支持壁纸背景',
        icon: '<rect x="3" y="4" width="14" height="12" rx="2"/><rect x="10" y="11" width="3" height="2" rx="0.6"/><rect x="13.4" y="11" width="3" height="2" rx="0.6"/>',
      },
    ];
    let currentMinimalStyle = ['classic', 'floating', 'panel'].includes(s.homeMinimalStyle) ? s.homeMinimalStyle : 'floating';
    const hmCardEls = new Map();
    const syncHmCards = () => {
      hmCardEls.forEach((card, id) => card.classList.toggle('active', id === currentMinimalStyle));
    };
    const hmCards = HM_STYLES.map((opt) => {
      const card = h('button.hm-style-card.' + opt.id + (opt.id === currentMinimalStyle ? '.active' : ''), {
        type: 'button',
        dataset: { style: opt.id },
        title: opt.label,
        onclick: () => {
          if (currentMinimalStyle === opt.id) return;
          currentMinimalStyle = opt.id;
          syncHmCards();
          set({ homeMinimalStyle: opt.id });
        },
      },
        h('span.hm-style-art', null,
          h('span.hm-style-scene', null,
            h('span.hm-style-greet'),
            h('span.hm-style-pair', null, h('span.hm-style-block'), h('span.hm-style-block')),
          ),
        ),
        h('span.hm-style-meta', null,
          h('span.tm-radio'),
          h('span.hm-style-text', null,
            h('span.hm-style-name', null, opt.label),
            h('span.hm-style-desc', null, opt.desc),
          ),
          h('span.tm-ico', null, svg(opt.icon, 14)),
        ),
      );
      hmCardEls.set(opt.id, card);
      return card;
    });
    const minimalWallpaperSwitch = h('button.switch' + (s.homeMinimalWallpaper === true ? '.on' : ''), {
      title: '极简模式下显示壁纸',
      onclick: () => {
        const on = !minimalWallpaperSwitch.classList.contains('on');
        minimalWallpaperSwitch.classList.toggle('on', on);
        set({ homeMinimalWallpaper: on });
      },
    });
    const quickSwitchSwitch = h('button.switch' + (s.quickSwitch !== false ? '.on' : ''), {
      title: '快捷切换实例与账户',
      onclick: () => {
        const on = !quickSwitchSwitch.classList.contains('on');
        quickSwitchSwitch.classList.toggle('on', on);
        set({ quickSwitch: on });
      },
    });
    return [
      h('div.card', null,
        h('div.card-body', null,
          row('主页布局', '在信息主页和极简启动页之间切换。', homeModeSeg, true),
          row('快捷切换实例与账户', '启用后，点击启动页的切换按钮可直接选择账户或实例，而无需跳转页面', quickSwitchSwitch),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '极简主页样式')),
        h('div.card-body', null,
          h('div.hm-style-grid', null, ...hmCards),
          row('极简模式显示壁纸', '默认关闭；开启后极简主页会使用当前背景壁纸，关闭时使用主题纯色背景', minimalWallpaperSwitch),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '启动页面')),
        h('div.card-body', null,
          row('启动时打开', '启动器完成初始化后默认进入的页面；若所选页面在侧边栏被隐藏，则启动时回退到首页', startSelect),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '侧边栏导航')),
        h('div.card-body', null,
          ...navRows,
          h('div.faint.mt-8', null, '首页与设置始终显示；隐藏其他页面只是从侧边栏收起，不影响页面内跳转与已打开页面。'),
        ),
      ),
    ];
  }

  // ------------------------------------------------------------ Java 与性能
  function memoryCard(s) {
    const jvmInput = h('input.input.mono', {
      value: s.jvmArgs || '',
      placeholder: '例如：-XX:+UseG1GC -Dfml.ignoreInvalidMinecraftCertificates=true',
      style: { width: '100%', minWidth: '280px' },
      onchange: (e) => set({ jvmArgs: e.target.value }),
    });

    const physMB = Math.max(2048, Math.floor(((window.Store.state && window.Store.state.sysMemory) || 8 * 1073741824) / 1048576));
    const memCapMb = Math.max(2048, Math.min(65536, Math.floor((physMB * 0.9) / 512) * 512));
    let autoMemory = Boolean(s.autoMemory);
    let allocMb = Math.min(Number(s.memory) || 4096, memCapMb);
    let lastUsage = null;
    let optimizing = false;

    const fmtGiB = (bytes) => (Math.max(0, Number(bytes) || 0) / 1073741824).toFixed(2);
    const fmtMem = (bytes) => {
      const b = Math.max(0, Number(bytes) || 0);
      if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
      if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
      if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
      return b + ' B';
    };
    const selectedMods = () => {
      const installed = window.Store.get('installed') || [];
      const hid = window.Store.get('homeVersionId') || '';
      const hdir = window.Store.get('homeVersionDir') || '';
      let sel = installed.find((v) => v.id === hid && (!hdir || !v.dir || v.dir === hdir));
      if (!sel) sel = installed.find((v) => v.id === hid);
      if (!sel) sel = installed[0];
      return sel ? Math.max(0, Number(sel.mods) || 0) : 0;
    };

    const statusHintEl = h('span.mem-status-text', null, '正在读取内存状态…');
    const usedTextEl = h('span.mem-legend-val', null, '…');
    const allocTextEl = h('span.mem-legend-val', null, '');
    const remainTextEl = h('span.mem-legend-val', null, '');

    const usedBarEl = h('div.mem-bar-used');
    const allocBarEl = h('div.mem-bar-alloc');
    const remainBarEl = h('div.mem-bar-free');

    const optLabelEl = h('span.mem-opt-progress-label', null, '准备内存优化');
    const optPctEl = h('span.mem-opt-progress-pct', null, '0%');
    const optFillEl = h('div.mem-opt-progress-fill');
    const optProgressEl = h('div.mem-opt-progress', null,
      h('div.mem-opt-progress-head', null, optLabelEl, optPctEl),
      h('div.mem-opt-progress-track', null, optFillEl),
    );

    const paintStatus = () => {
      if (!usedBarEl.isConnected) return;
      if (!lastUsage) {
        statusHintEl.textContent = '正在读取内存状态…';
        return;
      }
      const total = Number(lastUsage.total) || 0;
      const free = Math.max(0, Math.min(total, Number(lastUsage.free) || 0));
      const used = Math.max(0, total - free);
      if (!total) {
        statusHintEl.textContent = '内存状态读取失败';
        return;
      }
      const allocBytes = Math.max(0, allocMb * 1048576);
      const usableBytes = Math.min(allocBytes, free);
      const remainBytes = Math.max(0, free - allocBytes);
      const usedRatio = Math.max(0, Math.min(1, used / total));
      const allocRatio = Math.max(0, Math.min(1 - usedRatio, usableBytes / total));
      const remainRatio = Math.max(0, Math.min(1 - usedRatio - allocRatio, remainBytes / total));
      usedBarEl.style.width = (usedRatio * 100).toFixed(2) + '%';
      allocBarEl.style.width = (allocRatio * 100).toFixed(2) + '%';
      remainBarEl.style.width = (remainRatio * 100).toFixed(2) + '%';
      allocBarEl.classList.toggle('is-short', allocBytes > free + 1048576);
      usedTextEl.textContent = `${fmtGiB(used)} / ${fmtGiB(total)} GiB`;
      allocTextEl.textContent = allocBytes > free + 1048576
        ? `${fmtGiB(allocBytes)} GiB（可用 ${fmtGiB(free)} GiB）`
        : `${fmtGiB(allocBytes)} GiB`;
      remainTextEl.textContent = `${fmtGiB(remainBytes)} GiB`;
      statusHintEl.textContent = optimizing ? '正在优化内存…' : (autoMemory ? '自动分配' : '手动分配');
    };

    const refreshUsage = async () => {
      try {
        lastUsage = await window.smcl.memoryUsage();
      } catch {}
      paintStatus();
    };

    // 手动内存：滑杆 + 手输（仅关闭“自动分配内存”时显示）
    const memInput = h('input.input.mem-input', {
      type: 'number', min: '1024', max: String(memCapMb), step: '512',
      value: String(allocMb),
      title: '手动输入内存（MB）',
      onchange: async (e) => {
        let v = Math.round(Number(e.target.value) || 0);
        v = Math.max(1024, Math.min(memCapMb, v));
        e.target.value = String(v);
        await switchToManual(v);
      },
    });
    const memSlider = slider(allocMb, 1024, memCapMb, 512, async (v) => {
      await switchToManual(v);
    });
    const memSliderValue = memSlider.querySelector('.slider-value');
    if (memSliderValue) memSliderValue.remove();
    const memSliderInput = memSlider.querySelector('input.slider');
    if (memSliderInput) {
      memSliderInput.addEventListener('input', () => {
        const n = Number(memSliderInput.value) || 1024;
        if (document.activeElement !== memInput) memInput.value = String(n);
        allocMb = n;
        paintStatus();
      });
    }

    function setMemValue(v) {
      const n = Math.max(1024, Math.min(memCapMb, Math.round(Number(v) || 4096)));
      allocMb = n;
      memInput.value = String(n);
      if (memSliderInput) {
        memSliderInput.value = String(n);
        memSliderInput.style.setProperty('--fill', ((n - 1024) / (memCapMb - 1024)) * 100 + '%');
      }
      paintStatus();
      return n;
    }

    async function switchToManual(v) {
      const n = setMemValue(v);
      autoMemory = false;
      autoSwitch.classList.remove('on');
      manualBox.style.display = '';
      await set({ autoMemory: false, memory: n });
    }

    const manualBox = h('div.mem-manual-box', { style: { display: autoMemory ? 'none' : '' } },
      h('div.mem-manual-head', null,
        h('span.field-label', null, '手动分配'),
        h('span.field-hint', null, '拖动滑杆或输入内存大小（MB）'),
      ),
      h('div.slider-wrap.mem-row', { style: { gap: '10px' } }, memSlider, memInput, h('span.mem-unit', null, 'MB')),
    );

    const autoSwitch = h('button.switch' + (autoMemory ? '.on' : ''), {
      title: '启动时自动分配内存',
      onclick: async () => {
        const next = !autoSwitch.classList.contains('on');
        autoSwitch.classList.toggle('on', next);
        autoMemory = next;
        if (next) {
          let v = Number(memInput.value) || allocMb || 4096;
          try {
            const a = await window.smcl.memoryAuto(selectedMods());
            if (Number(a) > 0) v = Number(a);
          } catch {}
          setMemValue(v);
          manualBox.style.display = 'none';
          await set({ autoMemory: true, memory: allocMb });
          window.Toast.success('已开启自动分配内存：' + allocMb + ' MB');
        } else {
          // 关闭自动分配：沿用当前自动计算值作为手动初值
          await switchToManual(Number(memInput.value) || allocMb || 4096);
        }
        paintStatus();
      },
    });

    if (autoMemory) {
      manualBox.style.display = 'none';
      if (window.smcl.memoryAuto) {
        window.smcl.memoryAuto(selectedMods()).then((v) => { if (Number(v) > 0) setMemValue(v); }).catch(() => {});
      }
    } else {
      requestAnimationFrame(() => {
        if (memSliderInput) memSliderInput.style.setProperty('--fill', ((allocMb - 1024) / (memCapMb - 1024)) * 100 + '%');
      });
    }

    const freeMemSwitch = h('button.switch' + (s.autoFreeMemory !== false ? '.on' : ''), {
      title: '启动游戏前优化内存',
      onclick: () => { freeMemSwitch.classList.toggle('on'); set({ autoFreeMemory: freeMemSwitch.classList.contains('on') }); },
    });

    const setOptimizeProgress = (percent, label) => {
      const pct = Math.max(0, Math.min(100, Number(percent) || 0));
      if (label) optLabelEl.textContent = String(label);
      optPctEl.textContent = Math.round(pct) + '%';
      optFillEl.style.width = pct.toFixed(1) + '%';
    };

    const freeNow = h('button.btn.mem-opt-btn.pressable', {
      type: 'button',
      onclick: () => runOptimize(),
    });
    const paintOptBtn = () => {
      freeNow.disabled = optimizing;
      freeNow.classList.toggle('is-busy', optimizing);
      if (optimizing) {
        freeNow.replaceChildren(h('span.spinner'), h('span', null, '正在优化…'));
      } else {
        freeNow.replaceChildren(svg(ICONS.spark, 16), h('span', null, '内存优化'));
      }
    };
    paintOptBtn();

    async function runOptimize() {
      if (optimizing) return;
      optimizing = true;
      optProgressEl.classList.add('show');
      setOptimizeProgress(0, '准备内存优化');
      paintOptBtn();
      paintStatus();
      try {
        const r = await window.smcl.freeMemory();
        if (r && r.after) lastUsage = r.after;
        else if (r && r.usage) lastUsage = r.usage;
        paintStatus();
        if (r && r.ok) {
          const freed = Math.max(0, Number(r.freed) || 0);
          const processes = Math.max(0, Number(r.processes) || 0);
          const freedText = freed > 0
            ? `已释放 ${fmtMem(freed)} 内存`
            : (processes > 0 ? `已整理 ${processes} 个进程的工作集` : '内存已处于较优状态');
          if (window.Toast && window.Toast.result) {
            window.Toast.result({ title: '内存优化完成', detail: freedText + '。', type: 'success', duration: 10000 });
          } else {
            window.Toast.success('内存优化完成：' + freedText);
          }
        } else {
          const err = (r && r.error) || '优化未完成';
          const canceled = /取消|拒绝|cancel/i.test(err);
          if (window.Toast && window.Toast.result) {
            window.Toast.result(canceled
              ? { title: '内存优化已取消', detail: '未获得管理员权限，未执行系统级内存清理。', type: 'info', duration: 6000 }
              : { title: '内存优化未完成', detail: err, type: 'error', duration: 8000 });
          } else {
            if (canceled) window.Toast.info('已取消内存优化');
            else window.Toast.warn('内存优化未完成：' + err);
          }
        }
      } catch (e) {
        const msg = String((e && e.message) || e).replace(/^Error: /, '');
        if (window.Toast && window.Toast.result) {
          window.Toast.result({ title: '内存优化失败', detail: msg, type: 'error', duration: 8000 });
        } else {
          window.Toast.error(msg);
        }
      } finally {
        optimizing = false;
        paintOptBtn();
        setOptimizeProgress(100, '优化完成');
        setTimeout(() => {
          if (!optimizing && optProgressEl.isConnected) optProgressEl.classList.remove('show');
        }, 1000);
        refreshUsage();
      }
    }

    let optUnsub = null;
    if (window.smcl && window.smcl.onMemoryOptimizeProgress) {
      optUnsub = window.smcl.onMemoryOptimizeProgress((p) => {
        if (!usedBarEl.isConnected) {
          try { if (optUnsub) optUnsub(); } catch {}
          optUnsub = null;
          return;
        }
        if (!p) return;
        if (p.usage) {
          lastUsage = p.usage;
          paintStatus();
        }
        if (optimizing && p.source !== 'launch' && typeof p.percent === 'number') {
          setOptimizeProgress(p.percent, p.label || '正在优化内存');
        }
      });
      pageDisposers.push(() => { try { if (optUnsub) optUnsub(); } catch {} optUnsub = null; });
    }

    let statusTimer = null;
    statusTimer = setInterval(() => {
      if (!usedBarEl.isConnected) {
        clearInterval(statusTimer);
        statusTimer = null;
        return;
      }
      if (!optimizing) refreshUsage();
    }, 3000);
    refreshUsage();

    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '内存与 JVM')),
      h('div.card-body', null,
        row('启动时自动分配内存', '根据物理内存、当前可用内存与已安装的模组，在每次启动时动态调整内存', autoSwitch),
        row('启动游戏前优化内存', '等待 Windows 内存优化完成后再启动游戏，避免启动时内存不足', freeMemSwitch),
        manualBox,
        h('div.mem-status-block', null,
          h('div.mem-status-head', null,
            h('div.set-row-label', null, '内存状态'),
            statusHintEl,
          ),
          h('div.mem-status-bar', null, usedBarEl, allocBarEl, remainBarEl),
          optProgressEl,
          h('div.mem-status-legend', null,
            h('span.mem-legend-item', null, h('i.mem-legend-dot.used'), '已使用内存', usedTextEl),
            h('span.mem-legend-item', null, h('i.mem-legend-dot.alloc'), '游戏分配', allocTextEl),
            h('span.mem-legend-item', null, h('i.mem-legend-dot.free'), '分配后剩余', remainTextEl),
          ),
        ),
        h('div.mem-opt-row', null,
          h('div.mem-opt-text', null,
            h('div.set-row-label', null, '内存优化'),
            h('div.set-row-desc', null, '释放 Windows 中未使用的工作集和待机内存；点击后会请求管理员权限，优化时内存条会实时变化，完成后在右下角显示结果'),
          ),
          freeNow,
        ),
        h('div.set-row', { style: { marginTop: '4px' } },
          h('div.set-row-main', null,
            h('div.set-row-label', null, 'JVM 参数'),
            h('div.set-row-desc', null, '附加到 java 命令后，谨慎修改'),
          ),
          h('div.set-row-ctl', { style: { flex: '1 1 100%', maxWidth: '100%', marginTop: '8px' } }, jvmInput),
        ),
      ),
    );
  }

  function javaCard(s) {
    const listBox = h('div.java-manage-list');
    let detecting = false;
    let detectBtn = null;

    const currentList = () => {
      const list = window.Store.get('javaList');
      return Array.isArray(list) ? list : [];
    };

    const javaKind = (j) => {
      const p = String((j && (j.path || j.java)) || '').toLowerCase();
      return /[\\/]jre[^\\/]*[\\/]/.test(p) ? 'JRE' : 'JDK';
    };
    const isLtsMajor = (major) => [8, 11, 17, 21, 25].includes(Number(major));

    const stopListWatch = window.Store.on('javaList', () => {
      if (!listBox.isConnected) { stopListWatch(); return; }
      drawJavaList();
    });

    const clearBtn = s.javaPath ? h('button.btn.btn-ghost.btn-sm.pressable', {
      onclick: () => set({ javaPath: '' }).then(() => renderAll()),
    }, '清除手动指定') : null;

    detectBtn = h('button.btn.btn-sm.pressable', { onclick: () => detect() }, '重新检测');
    const pickBtn = h('button.btn.btn-sm.pressable', {
      onclick: async () => {
        try {
          const p = await window.smcl.pickJava();
          if (p) { await set({ javaPath: p }); renderAll(); }
        } catch (e) { window.Toast.error(e.message.replace(/^Error: /, '')); }
      },
    }, '手动指定 javaw.exe');

    async function detect() {
      if (detecting) return;
      detecting = true;
      detectBtn.disabled = true;
      detectBtn.textContent = '检测中…';
      drawJavaList();
      try {
        const list = await window.smcl.detectJava();
        window.Store.set({ javaList: Array.isArray(list) ? list : [] });
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      } finally {
        detecting = false;
        detectBtn.disabled = false;
        detectBtn.textContent = '重新检测';
        if (listBox.isConnected) drawJavaList();
      }
    }

    function drawJavaList() {
      window.Dom.clear(listBox);
      const list = currentList();
      if (!list.length) {
        listBox.append(h('div.java-empty.faint', null,
          detecting ? '正在检测 Java…' : '未检测到 Java —— 请安装对应版本的 JDK，或手动指定。'));
        return;
      }
      for (const j of list) {
        const isCurrent = Boolean(s.javaPath && (s.javaPath === j.path || s.javaPath === j.java));
        const title = `${javaKind(j)} ${j.version || ''}`.trim();
        listBox.append(h('div.java-row' + (isCurrent ? '.active' : ''), {
          title: '设为启动使用的 Java',
          onclick: () => { set({ javaPath: j.path }).then(renderAll); },
        },
          h('div.jr-main', null,
            h('div.jr-head', null,
              h('span.jr-title', null, title),
              h('span.jr-pill', null, 'Java ' + (j.major || '?') + (isLtsMajor(j.major) ? ' (LTS)' : '')),
              h('span.jr-vendor', null, j.vendor || 'Java'),
            ),
            h('div.jr-path.ellipsis', { title: j.path || j.java || '' }, j.path || j.java || ''),
          ),
          isCurrent ? h('span.jr-selected', null, '当前') : null,
          h('button.iconbtn.jr-open', {
            title: '打开所在文件夹',
            onclick: (e) => {
              e.stopPropagation();
              window.smcl.openPath(j.path || j.java).catch((err) => window.Toast.error(String(err.message || err).replace(/^Error: /, '')));
            },
          }, svg(ICONS.folder, 15)),
        ));
      }
    }

    function openJavaDownloadDialog() {
      const VERSIONS = {
        mojang: [8, 16, 17, 21, 25],
        adoptium: [8, 11, 17, 21, 25],
      };
      let vendor = 'mojang';
      let major = 25;
      let kind = 'jre';
      const vendorSel = h('select.select.java-dl-select', {
        onchange: () => {
          vendor = vendorSel.value === 'adoptium' ? 'adoptium' : 'mojang';
          fillMajors(major);
          sync();
        },
      },
        h('option', { value: 'mojang', selected: true }, 'Mojang'),
        h('option', { value: 'adoptium' }, 'Adoptium'),
      );
      const majorSel = h('select.select.java-dl-select', {
        onchange: () => { major = Number(majorSel.value) || 21; },
      });
      const kindSel = h('select.select.java-dl-select', {
        onchange: () => { kind = kindSel.value === 'jdk' ? 'jdk' : 'jre'; },
      },
        h('option', { value: 'jre', selected: true }, 'JRE'),
        h('option', { value: 'jdk' }, 'JDK'),
      );
      const descEl = h('div.java-dl-desc');
      function fillMajors(prefer) {
        const list = VERSIONS[vendor] || VERSIONS.mojang;
        window.Dom.clear(majorSel);
        for (const v of list) majorSel.append(h('option', { value: String(v) }, String(v)));
        const pick = list.includes(Number(prefer)) ? Number(prefer) : (list.includes(21) ? 21 : list[list.length - 1]);
        majorSel.value = String(pick);
        major = pick;
      }
      function sync() {
        const isMojang = vendor === 'mojang';
        if (isMojang) { kind = 'jre'; kindSel.value = 'jre'; }
        [...kindSel.options].forEach((o) => { if (o.value === 'jdk') o.disabled = isMojang; });
        descEl.textContent = isMojang
          ? '由 Mojang 分发的 Java 运行时将安装到游戏目录的 runtime 文件夹（Mojang 仅提供 JRE）。'
          : '由 Adoptium（Temurin）分发的 Java 运行时将安装到游戏目录的 runtime 文件夹（优先使用清华镜像）。';
      }
      fillMajors(major);
      sync();
      let modal = null;
      const confirmBtn = h('button.btn.btn-primary.pressable', {
        onclick: async () => {
          vendor = vendorSel.value === 'adoptium' ? 'adoptium' : 'mojang';
          major = Number(majorSel.value) || 21;
          kind = vendor === 'mojang' ? 'jre' : (kindSel.value === 'jdk' ? 'jdk' : 'jre');
          if (modal) modal.close(null);
          const vLabel = vendor === 'mojang' ? 'Mojang' : 'Adoptium';
          window.Toast.info(`开始下载 Java ${major}（${vLabel} ${kind.toUpperCase()}）…`);
          try {
            const r = await window.smcl.installJava({ vendor, major, kind });
            if (r && r.existing) window.Toast.info(`Java ${major} 运行时已存在`);
            else window.Toast.success(`Java ${major} ${kind.toUpperCase()} 安装完成`);
            await detect();
          } catch (e) {
            const msg = String((e && e.message) || e)
              .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
              .replace(/^Error: /, '');
            window.Toast.error('下载 Java 失败：' + msg, 6500);
          }
        },
      }, '确定');
      modal = window.Modal.open({
        title: '下载 Java',
        size: 'sm',
        body: (el) => el.append(
          h('div.java-dl-row', null, vendorSel, majorSel, kindSel),
          descEl,
        ),
        footer: [
          h('button.btn', { onclick: () => modal && modal.close(null) }, '取消'),
          confirmBtn,
        ],
      });
    }

    const downloadBtn = h('button.btn.btn-sm.pressable', {
      title: '下载 Java 运行时',
      onclick: () => openJavaDownloadDialog(),
    }, svg(ICONS.download, 14), '下载 Java');
    const autoJavaSwitch = h('button.switch' + (s.autoDownloadJava !== false ? '.on' : ''), {
      title: '自动下载可用版本 Java 运行时',
      onclick: () => {
        const on = !autoJavaSwitch.classList.contains('on');
        autoJavaSwitch.classList.toggle('on', on);
        set({ autoDownloadJava: on });
      },
    });

    drawJavaList();
    if (!currentList().length) {
      setTimeout(() => {
        if (listBox.isConnected && !currentList().length && !detecting) detect();
      }, 150);
    }

    return h('div.card', null,
      h('div.card-head', null,
        h('div.card-title', null, 'Java 管理'),
        h('span.spacer'),
        clearBtn,
        downloadBtn,
        detectBtn,
        pickBtn,
      ),
      h('div.card-body', null,
        listBox,
        h('hr.divider'),
        row('自动下载可用版本 Java 运行时', '启用后，新建实例时若不存在可用版本的 Java 运行时，将自动安装至游戏目录的 runtime 文件夹', autoJavaSwitch),
      ),
    );
  }

  function perfCard(s) {
    const autoFixInjectors = h('button.switch' + (s.autoFixInjectors !== false ? '.on' : ''), {
      onclick: () => { autoFixInjectors.classList.toggle('on'); set({ autoFixInjectors: autoFixInjectors.classList.contains('on') }); },
    });
    const gpuBadgeStatus = h('span.badge.' + (s.gpuFallback ? 'badge-orange' : 'badge-green'), null, s.gpuFallback ? '兼容模式已启用' : '正常');
    const gpuFix = s.gpuFallback
      ? h('button.btn.btn-sm.pressable', {
          onclick: async () => {
            await set({ gpuFallback: false });
            window.Toast.success('已恢复硬件加速，请重启启动器生效');
            renderAll();
          },
        }, '恢复硬件加速')
      : null;
    const gpuStatus = h('div.row', { style: { gap: '8px' } }, gpuBadgeStatus, gpuFix);
    const gpuBadge = h('span.badge.badge-grey', null, '检测中…');
    const refreshGpu = async () => {
      try {
        const st = await window.smcl.gpuStatus();
        if (!gpuBadge.isConnected) return;
        if (!st.supported) { gpuBadge.className = 'badge badge-grey'; gpuBadge.textContent = '仅 Windows'; return; }
        if (!st.total) { gpuBadge.className = 'badge badge-orange'; gpuBadge.textContent = '未检测到 Java'; return; }
        const all = st.high >= st.total;
        gpuBadge.className = 'badge ' + (all ? 'badge-green' : 'badge-grey');
        gpuBadge.textContent = all
          ? '已启用 · ' + st.high + '/' + st.total + ' 个 javaw'
          : '未启用（' + st.high + '/' + st.total + '）';
      } catch { if (gpuBadge.isConnected) gpuBadge.textContent = '检测失败'; }
    };
    setTimeout(refreshGpu, 60);
    const gpuBtn = h('button.btn.btn-sm.pressable', {
      onclick: async () => {
        gpuBtn.disabled = true;
        try {
          const r = await window.smcl.applyGpuAll('high');
          if (!r.applied.length) window.Toast.warn('没有可写入的 javaw.exe（先确认已检测到 Java）');
          else window.Toast.success('已把 ' + r.applied.length + ' 个 javaw 写入 Windows 高性能显卡偏好' + (r.failed.length ? '，' + r.failed.length + ' 个失败' : ''));
          await refreshGpu();
        } catch (e) { window.Toast.error(e.message); }
        gpuBtn.disabled = false;
      },
    }, '写入高性能偏好');
    const gpuCell = h('div.row', { style: { gap: '8px' } }, gpuBtn, gpuBadge);

    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '性能与兼容')),
      h('div.card-body', null,
        row('GPU 兼容兜底', 'GPU 进程崩溃后自动写入标记，下次启动携带兼容参数（--no-sandbox / --disable-gpu-sandbox）', gpuStatus),
        row('第三方软件兼容', '搜狗输入法的云组件会让启动器闪退；开启后启动时自动临时结束这些组件（不影响打字，可在搜狗设置里根治）', autoFixInjectors),
        row('显卡偏好', '把 javaw.exe 写入 Windows「按应用设置图形性能」；开启后每次启动启动器都会重新写入，注册表被驱动更新清掉也能恢复', gpuCell, true),
      ),
    );
  }

  // ------------------------------------------------------------ 存储
  function storagePage(s) {
    const ST_COLORS = {
      instances: '#4f8df5',
      libraries: '#36b37e',
      assets: '#f0a132',
      cache: '#b18cff',
      launcher: '#ec6f91',
      logs: '#56b9d6',
      updates: '#94a3b8',
    };
    const fmtBytes = (n) => {
      const v = Number(n) || 0;
      if (v <= 0) return '0 B';
      if (v < 1024) return `${v} B`;
      if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
      if (v < 1073741824) return `${(v / 1048576).toFixed(1)} MB`;
      return `${(v / 1073741824).toFixed(2)} GB`;
    };
    const pctText = (p) => {
      if (!(p > 0)) return '0%';
      if (p < 0.1) return '<0.1%';
      return p.toFixed(1) + '%';
    };
    const openLocation = async (target) => {
      if (!target) {
        window.Toast.warn('没有可打开的数据位置');
        return;
      }
      try {
        const r = await window.smcl.openPath(target);
        if (typeof r === 'string' && r.trim()) window.Toast.error('打开位置失败：' + r);
      } catch (e) {
        window.Toast.error('打开位置失败：' + String((e && e.message) || e).replace(/^Error: /, ''));
      }
    };

    const overviewHost = h('div.st-overview', null, h('div.st-loading', null, '正在读取存储数据…'));
    const updatedEl = h('span.st-updated', null, '尚未统计');
    const refreshTextEl = h('span', null, '更新');
    const refreshBtn = h('button.btn.btn-sm.btn-ghost.pressable.st-refresh-btn', {
      type: 'button',
      onclick: () => loadOverview(true),
    }, svg(ICONS.update, 14), refreshTextEl);
    let overviewLoading = false;
    let selectedCat = '';

    // 把统计结果画成环形图 + 分类图例 + 实例占用列表；点击图例/环段可高亮并打开数据位置
    const renderOverview = (data) => {
      window.Dom.clear(overviewHost);
      const total = Math.max(0, Number(data.total) || 0);
      const cats = (data.categories || []).map((c) => ({
        id: c.id,
        label: c.label || c.id,
        bytes: Math.max(0, Number(c.bytes) || 0),
        color: ST_COLORS[c.id] || '#7c8799',
        path: String(c.path || ''),
      }));
      if (!cats.length) {
        cats.push({ id: 'instances', label: '实例数据', bytes: 0, color: ST_COLORS.instances, path: '' });
      }
      if (!cats.some((c) => c.id === selectedCat)) selectedCat = '';
      if (data.updatedAt) {
        updatedEl.textContent = '更新于 ' + (window.Dom.fmtTime ? window.Dom.fmtTime(data.updatedAt) : new Date(data.updatedAt).toLocaleTimeString());
      } else {
        updatedEl.textContent = '';
      }

      // 环形图：pathLength=100 简化百分比偏移，分段间留一点小缺口
      const segs = [];
      let offset = 0;
      for (const c of cats) {
        const pct = total > 0 ? (c.bytes / total) * 100 : 0;
        if (pct <= 0) continue;
        const gap = pct > 2.2 ? 0.7 : 0;
        const dash = Math.max(0.02, pct - gap);
        segs.push(`<circle class="st-seg" data-cat="${c.id}" cx="60" cy="60" r="42" fill="none" stroke="${c.color}" stroke-width="15" pathLength="100" stroke-dasharray="${dash.toFixed(3)} ${(100 - dash).toFixed(3)}" stroke-dashoffset="${(-offset).toFixed(3)}" transform="rotate(-90 60 60)"/>`);
        offset += pct;
      }
      const svgWrap = h('div.st-donut-svg');
      svgWrap.innerHTML = `<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="42" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="15"/>${segs.join('')}</svg>`;
      const donutTotalEl = h('div.st-donut-total', null, fmtBytes(total));
      const donutSubEl = h('div.st-donut-sub', null, '总占用');
      const donut = h('div.st-donut', null, svgWrap, h('div.st-donut-center', null, donutTotalEl, donutSubEl));

      const legendRows = new Map();
      const legend = h('div.st-legend', null, cats.map((c) => {
        const pct = total > 0 ? (c.bytes / total) * 100 : 0;
        const row = h('button.st-legend-row' + (c.bytes > 0 ? '' : '.is-empty'), {
          type: 'button',
          dataset: { cat: c.id },
          title: '点击高亮该分类，再次点击取消；可在下方打开数据位置',
          onclick: () => {
            selectedCat = selectedCat === c.id ? '' : c.id;
            applySelection();
          },
        },
          h('span.st-legend-dot', { style: { background: c.color } }),
          h('span.st-legend-name', null, c.label),
          h('span.st-legend-size', null, fmtBytes(c.bytes)),
          h('span.st-legend-pct', null, pctText(pct)),
        );
        legendRows.set(c.id, row);
        return row;
      }));

      const chartRow = h('div.st-chart-row', null,
        h('div.st-donut-wrap', null, donut),
        h('div.st-chart-main', null,
          h('div.st-total-line', null,
            h('span.st-total-value', null, fmtBytes(total)),
            h('span.st-total-label', null, '总占用空间'),
          ),
          legend,
        ),
      );

      // 选中分类后显示路径与「打开位置」按钮
      const detailDot = h('span.st-detail-dot');
      const detailName = h('span.st-detail-name');
      const detailMeta = h('span.st-detail-meta');
      const detailPath = h('div.st-detail-path.mono');
      const detailOpen = h('button.btn.btn-sm.pressable.st-detail-open', {
        type: 'button',
        onclick: () => {
          const cat = cats.find((c) => c.id === selectedCat);
          openLocation(cat && cat.path);
        },
      }, svg(ICONS.folder, 14), '打开位置');
      const detailEl = h('div.st-cat-detail', null,
        detailDot,
        h('div.st-detail-main', null,
          h('div.st-detail-title', null, detailName, detailMeta),
          detailPath,
        ),
        detailOpen,
      );
      detailPath.addEventListener('click', () => {
        const cat = cats.find((c) => c.id === selectedCat);
        if (cat && cat.path) openLocation(cat.path);
      });

      function applySelection() {
        const cat = selectedCat ? cats.find((c) => c.id === selectedCat) : null;
        svgWrap.querySelectorAll('circle.st-seg').forEach((circle) => {
          const id = circle.getAttribute('data-cat');
          circle.classList.toggle('active', Boolean(cat) && id === cat.id);
          circle.classList.toggle('is-dim', Boolean(cat) && id !== cat.id);
        });
        legendRows.forEach((row, id) => {
          row.classList.toggle('active', Boolean(cat) && id === cat.id);
          row.classList.toggle('is-dim', Boolean(cat) && id !== cat.id);
        });
        if (cat) {
          const pct = total > 0 ? (cat.bytes / total) * 100 : 0;
          donutTotalEl.textContent = fmtBytes(cat.bytes);
          donutSubEl.textContent = cat.label + ' · ' + pctText(pct);
          detailDot.style.background = cat.color;
          detailName.textContent = cat.label;
          detailMeta.textContent = fmtBytes(cat.bytes) + ' · ' + pctText(pct);
          detailPath.textContent = cat.path || '暂无对应目录';
          detailPath.title = cat.path || '';
          detailOpen.disabled = !cat.path;
          detailEl.classList.add('show');
        } else {
          donutTotalEl.textContent = fmtBytes(total);
          donutSubEl.textContent = '总占用';
          detailEl.classList.remove('show');
        }
      }

      svgWrap.querySelectorAll('circle.st-seg').forEach((circle) => {
        circle.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = circle.getAttribute('data-cat') || '';
          selectedCat = selectedCat === id ? '' : id;
          applySelection();
        });
      });
      svgWrap.addEventListener('click', (e) => {
        if (e.target === svgWrap || (e.target.tagName === 'svg')) {
          selectedCat = '';
          applySelection();
        }
      });
      applySelection();

      const instList = (data.instances || []).map((it) => {
        const size = Math.max(0, Number(it.size) || 0);
        const pct = total > 0 ? (size / total) * 100 : 0;
        const meta = [it.mcVersion, it.loader, it.dirName].filter(Boolean).join(' · ');
        const fill = pct > 0 ? Math.min(100, Math.max(1.5, pct)) : 0;
        return h('button.st-inst-row', {
          type: 'button',
          title: '打开实例目录',
          onclick: () => openLocation(it.instDir || it.dir),
        },
          h('span.st-inst-ico', null, svg(ICONS.folder, 16)),
          h('span.st-inst-main', null,
            h('span.st-inst-top', null,
              h('span.st-inst-name', null, it.name || it.id || '未命名实例'),
              h('span.st-inst-meta', null, meta || '实例目录'),
            ),
            h('span.st-inst-bar', null,
              h('i', { style: { width: fill.toFixed(2) + '%', background: ST_COLORS.instances } }),
            ),
          ),
          h('span.st-inst-size', null, fmtBytes(size)),
          h('span.st-inst-pct', null, pctText(pct)),
        );
      });

      const instSection = h('div.st-inst-section', null,
        h('div.st-inst-head', null,
          h('div.st-inst-title', null, '实例占用'),
          h('div.st-inst-count', null, (data.instances || []).length ? `${data.instances.length} 个实例` : '暂无实例'),
        ),
        instList.length
          ? h('div.st-inst-list', null, instList)
          : h('div.st-empty', null, '还没有安装任何游戏实例，安装后这里会显示每个实例的占用。'),
      );

      overviewHost.append(chartRow, detailEl, instSection);
    };

    const loadOverview = async (force) => {
      if (overviewLoading) return;
      overviewLoading = true;
      refreshBtn.disabled = true;
      refreshBtn.classList.add('is-busy');
      const hadContent = Boolean(overviewHost.querySelector('.st-chart-row'));
      const prevUpdatedText = updatedEl.textContent;
      refreshTextEl.textContent = force ? '更新中…' : '读取中…';
      if (!hadContent) {
        window.Dom.clear(overviewHost);
        overviewHost.append(h('div.st-loading', null, force ? '正在重新统计存储占用…' : '正在读取存储数据…'));
      } else if (force) {
        updatedEl.textContent = '正在更新…';
      }
      try {
        const data = await window.smcl.storageOverview({ force: Boolean(force) });
        if (!overviewHost.isConnected) return;
        renderOverview(data || {});
      } catch (e) {
        if (!overviewHost.isConnected) return;
        const msg = String((e && e.message) || e).replace(/^Error: /, '');
        if (hadContent) {
          updatedEl.textContent = prevUpdatedText;
          window.Toast.error('更新存储统计失败：' + msg);
        } else {
          window.Dom.clear(overviewHost);
          overviewHost.append(h('div.st-error', null, '读取存储数据失败：' + msg));
        }
      } finally {
        overviewLoading = false;
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('is-busy');
        refreshTextEl.textContent = '更新';
      }
    };

    const overviewCard = h('div.card', null,
      h('div.card-head', { style: { alignItems: 'center' } },
        h('div', null,
          h('div.card-title', null, '存储占用'),
          h('div.st-card-sub', null, '统计当前游戏存储位置与启动器数据的磁盘占用；进入页面显示上次缓存，点击「更新」才会重新统计'),
        ),
        h('div.st-head-actions', null, updatedEl, refreshBtn),
      ),
      h('div.card-body', null, overviewHost),
    );
    loadOverview(false);

    const gameDirText = h('div.faint.mono', {
      style: { userSelect: 'text', wordBreak: 'break-all', marginTop: '6px', cursor: 'pointer' },
      title: '点击复制路径',
      onclick: async () => { try { await window.smcl.clipboardWrite(window.Store.get('settings').mcDir || ''); window.Toast.success('路径已复制'); } catch {} },
    }, s.mcDir || '（未设置）');
    const gameDirRow = h('div', null,
      row('游戏存储位置', '版本 / 资源 / 存档的安装根目录，可放任意盘符；更改后原目录不会被移动。点击路径可复制',
        h('div.row', null,
          h('button.btn.btn-sm.pressable', { onclick: async () => {
            try {
              const nd = await window.smcl.pickDirNew();
              if (nd) {
                await set({ mcDir: nd });
                gameDirText.textContent = nd;
                window.Toast.success('游戏存储位置：' + nd);
                loadOverview(true);
              }
            } catch (e) { window.Toast.error(e.message.replace(/^Error: /, '')); }
          } }, '📁 更改位置'),
          h('button.btn.btn-ghost.btn-sm.pressable', { onclick: () => openLocation(window.Store.get('settings').mcDir || '') }, '打开'),
        ), true),
      gameDirText,
    );
    const cachePathEl = h('div.faint.mono', {
      style: { userSelect: 'text', wordBreak: 'break-all', marginTop: '6px', cursor: 'pointer', fontSize: '11.5px' },
      title: '点击复制路径',
      onclick: async () => {
        if (!cacheDir) return;
        try { await window.smcl.clipboardWrite(cacheDir); window.Toast.success('路径已复制'); } catch {}
      },
    }, '正在读取下载缓存目录…');
    const cacheSizeEl = h('div.faint', { style: { marginTop: '3px', fontSize: '11px' } }, '正在统计占用…');
    let cacheDir = '';
    const formatDirUsage = (bytes, files) => `当前占用 ${fmtBytes(bytes)}${files > 0 ? ` · ${files} 个文件` : ''}`;
    const refreshCacheInfo = async () => {
      try {
        const info = await window.smcl.cacheInfo();
        cacheDir = (info && info.dir) || '';
        cachePathEl.textContent = cacheDir || '（未设置）';
        cachePathEl.title = '点击复制路径';
        cacheSizeEl.textContent = formatDirUsage(Number(info && info.size) || 0, Number(info && info.files) || 0);
      } catch (e) {
        cachePathEl.textContent = '读取下载缓存目录失败';
        cacheSizeEl.textContent = '';
      }
    };
    refreshCacheInfo();
    const changeCacheDir = async () => {
      try {
        const dir = await window.smcl.cachePickDir();
        if (!dir) return;
        await set({ downloadCacheDir: dir });
        await refreshCacheInfo();
        window.Toast.success('下载缓存目录：' + dir);
        loadOverview(true);
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      }
    };
    const openCacheDir = async () => {
      try {
        if (!cacheDir) await refreshCacheInfo();
        if (!cacheDir) return;
        await openLocation(cacheDir);
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      }
    };
    const clearCache = async () => {
      const ok = await window.Modal.confirm({
        title: '清除下载缓存',
        message: '确定清除下载缓存目录中的所有文件？',
        detail: '此操作不会清除已下载的模组、资源包、光影等资源文件。',
        danger: true,
        okText: '清除',
      });
      if (!ok) return;
      try {
        const r = await window.smcl.cacheClear();
        const bytes = Number(r && r.bytes) || 0;
        window.Toast.success('已清除下载缓存' + (bytes ? '，释放 ' + fmtSize(bytes) : ''));
        refreshCacheInfo();
        loadOverview(true);
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      }
    };

    const updatePathEl = h('div.faint.mono', {
      style: { userSelect: 'text', wordBreak: 'break-all', marginTop: '6px', cursor: 'pointer', fontSize: '11.5px' },
      title: '点击复制路径',
      onclick: async () => {
        if (!updateCacheDir) return;
        try { await window.smcl.clipboardWrite(updateCacheDir); window.Toast.success('路径已复制'); } catch {}
      },
    }, '正在读取更新缓存目录…');
    const updateSizeEl = h('div.faint', { style: { marginTop: '3px', fontSize: '11px' } }, '');
    let updateCacheDir = '';
    const refreshUpdateInfo = async () => {
      try {
        const info = await window.smcl.updateCacheInfo();
        updateCacheDir = (info && info.dir) || '';
        updatePathEl.textContent = updateCacheDir || '（未设置）';
        updatePathEl.title = '点击复制路径';
        const bytes = Number(info && info.size) || 0;
        const files = Number(info && info.files) || 0;
        updateSizeEl.textContent = formatDirUsage(bytes, files);
      } catch (e) {
        updatePathEl.textContent = '读取更新缓存目录失败';
        updateSizeEl.textContent = '';
      }
    };
    refreshUpdateInfo();
    const openUpdateCacheDir = async () => {
      try {
        if (!updateCacheDir) await refreshUpdateInfo();
        if (!updateCacheDir) return;
        await openLocation(updateCacheDir);
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      }
    };
    const clearUpdateCache = async () => {
      const ok = await window.Modal.confirm({
        title: '清除更新缓存',
        message: '确定清除更新缓存目录中的所有文件？',
        detail: '会删除旧版本更新包、解压暂存目录以及已下载但尚未安装的新版本更新，不影响当前已安装的启动器。',
        danger: true,
        okText: '清除',
      });
      if (!ok) return;
      try {
        const r = await window.smcl.updateCacheClear();
        const bytes = Number(r && r.bytes) || 0;
        window.Toast.success('已清除更新缓存' + (bytes ? '，释放 ' + fmtBytes(bytes) : ''));
        refreshUpdateInfo();
        loadOverview(true);
      } catch (e) {
        window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
      }
    };

    const logDirEl = h('div.faint.mono', {
      style: { userSelect: 'text', wordBreak: 'break-all', marginTop: '6px', cursor: 'pointer', fontSize: '11.5px' },
      title: '点击复制路径',
      onclick: async () => {
        if (!logDir) return;
        try { await window.smcl.clipboardWrite(logDir); window.Toast.success('路径已复制'); } catch {}
      },
    }, '正在读取日志目录…');
    const logSizeEl = h('div.faint', { style: { marginTop: '3px', fontSize: '11px' } }, '正在统计占用…');
    let logDir = '';
    const refreshLogDirInfo = async () => {
      try {
        const info = await window.smcl.logDir();
        logDir = (info && info.dir) || '';
        logDirEl.textContent = logDir || '（日志目录不可用）';
        logSizeEl.textContent = formatDirUsage(Number(info && info.size) || 0, Number(info && info.files) || 0);
      } catch {
        logDirEl.textContent = '读取日志目录失败';
        logSizeEl.textContent = '';
      }
    };
    refreshLogDirInfo();
    const openLogDir = async () => {
      try {
        if (!logDir) await refreshLogDirInfo();
        if (logDir) await openLocation(logDir);
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    };
    const autoCleanLogsSwitch = h('button.switch' + (s.autoCleanLogs !== false ? '.on' : ''), {
      title: '自动清理启动器日志',
      onclick: () => {
        const on = !autoCleanLogsSwitch.classList.contains('on');
        autoCleanLogsSwitch.classList.toggle('on', on);
        set({ autoCleanLogs: on }).then(() => {
          if (on) window.Toast.info('已开启自动清理，30 天及以前的日志会在后台清理');
        });
      },
    });
    const resetAllSettings = async () => {
      const ok = await window.Modal.confirm({
        title: '重置所有设置',
        message: '确定将所有启动器设置重置为默认值吗？',
        detail: '壁纸、主题、首页布局、下载、Java、目录等设置将恢复默认；账号、皮肤站域、已安装游戏、存档与日志文件不会被删除。',
        danger: true,
        okText: '重置',
      });
      if (!ok) return;
      try {
        const next = await window.smcl.resetSettings();
        if (next) {
          window.Store.set({ settings: next });
          try { window.Theme.applyAll(next, null); } catch {}
          try { if (window.app && window.app.applyNavVisibility) window.app.applyNavVisibility(next); } catch {}
        }
        window.Toast.success('所有设置已重置为默认值');
        renderAll();
        try { window.app.refreshInstalled(true); } catch {}
      } catch (e) {
        window.Toast.error(String((e && e.message) || e).replace(/^Error: /, ''));
      }
    };

    return [
      overviewCard,
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '游戏存储')),
        h('div.card-body', null, gameDirRow),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '缓存')),
        h('div.card-body', null,
          h('div.set-row', null,
            h('div.set-row-main', null,
              h('div.set-row-label', null, '下载缓存目录'),
              cachePathEl,
              cacheSizeEl,
            ),
            h('div.set-row-ctl', { style: { maxWidth: '100%' } },
              h('button.btn.btn-sm.pressable', { onclick: changeCacheDir }, '修改'),
              h('button.btn.btn-ghost.btn-sm.pressable', { onclick: openCacheDir }, '打开'),
            ),
          ),
          row('清除下载缓存', '清除下载缓存目录中的所有文件，此操作不会清除已下载的资源文件',
            h('button.btn.btn-sm.btn-danger.pressable', { onclick: clearCache }, '清除')),
          h('div.set-row', null,
            h('div.set-row-main', null,
              h('div.set-row-label', null, '更新缓存目录'),
              updatePathEl,
              updateSizeEl,
            ),
            h('div.set-row-ctl', { style: { maxWidth: '100%' } },
              h('button.btn.btn-ghost.btn-sm.pressable', { onclick: openUpdateCacheDir }, '打开'),
            ),
          ),
          row('清除更新缓存', '清除旧版本更新包与解压暂存目录，以及已下载但尚未安装的更新包',
            h('button.btn.btn-sm.btn-danger.pressable', { onclick: clearUpdateCache }, '清除')),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '日志与重置')),
        h('div.card-body', null,
          h('div.set-row', null,
            h('div.set-row-main', null,
              h('div.set-row-label', null, '启动器日志目录'),
              logDirEl,
              logSizeEl,
            ),
            h('div.set-row-ctl', { style: { maxWidth: '100%' } },
              h('button.btn.btn-ghost.btn-sm.pressable', { onclick: openLogDir }, '打开'),
            ),
          ),
          row('自动清理启动器日志', '自动清理 30 天及以前的启动器日志文件', autoCleanLogsSwitch, true),
          h('div.set-row', null,
            h('div.set-row-main', null,
              h('div.set-row-label', null, '重置所有设置'),
              h('div.set-row-desc', null, '将所有启动器设置重置为默认值（不会删除账号、域、游戏文件和日志文件）'),
            ),
            h('div.set-row-ctl', { style: { maxWidth: '100%' } },
              h('button.btn.btn-sm.btn-danger.pressable', { onclick: resetAllSettings }, '重置'),
            ),
          ),
        ),
      ),
    ];
  }

  // ------------------------------------------------------------ 外观
  function appearanceCard(s) {
    const wp = s.wallpaper || {};
    const mode = wp.mode === 'slideshow' ? 'slideshow' : 'daynight';

    const wpPreviewImg = h('div.wp-preview-img');
    const wpPreviewVideo = h('video.wp-preview-video', { preload: 'metadata', hidden: true });
    wpPreviewVideo.muted = true;
    wpPreviewVideo.loop = true;
    wpPreviewVideo.playsInline = true;
    wpPreviewVideo.crossOrigin = 'anonymous';
    const wpPreviewMask = h('div.wp-preview-mask');
    const wpPreviewLabel = h('span.wp-preview-label', null, '实时预览');
    const wpPreview = h('div.wp-preview', null,
      wpPreviewImg,
      wpPreviewVideo,
      wpPreviewMask,
      wpPreviewLabel,
    );
    const updatePreview = () => {
      const info = window.Theme && window.Theme.previewInfo ? window.Theme.previewInfo(window.Store.get('settings') || {}) : null;
      if (!info) return;
      const isVideo = Boolean(info.isVideo);
      wpPreview.classList.toggle('is-light', info.isLight);
      wpPreview.classList.toggle('is-oled', info.isOled);
      wpPreview.classList.toggle('is-disabled', !info.enabled);
      if (isVideo) {
        wpPreviewImg.style.backgroundImage = 'none';
        wpPreviewVideo.hidden = false;
        if (wpPreviewVideo.dataset.src !== info.src) {
          wpPreviewVideo.dataset.src = info.src;
          wpPreviewVideo.src = info.src;
          try { wpPreviewVideo.load(); } catch {}
        }
        wpPreviewVideo.style.opacity = info.enabled ? String(info.opacity) : '0';
        wpPreviewVideo.style.filter = `blur(${info.blur}px)`;
        wpPreviewVideo.style.transform = `scale(${info.blur > 0 ? 1 + (info.blur / 40) * 0.18 : 1})`;
        wpPreviewVideo.style.objectFit = info.fit === 'stretch' ? 'fill' : info.fit === 'contain' ? 'contain' : 'cover';
        if (info.enabled && !document.hidden) {
          try {
            const p = wpPreviewVideo.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
        } else {
          try { wpPreviewVideo.pause(); } catch {}
        }
      } else {
        wpPreviewVideo.hidden = true;
        try { wpPreviewVideo.pause(); } catch {}
        if (wpPreviewVideo.dataset.src) {
          wpPreviewVideo.dataset.src = '';
          try { wpPreviewVideo.removeAttribute('src'); wpPreviewVideo.load(); } catch {}
        }
        wpPreviewImg.style.backgroundImage = info.src ? `url("${String(info.src).replace(/"/g, '\\"')}")` : 'none';
        wpPreviewImg.style.opacity = info.enabled ? String(info.opacity) : '0';
        wpPreviewImg.style.filter = `blur(${info.blur}px)`;
        wpPreviewImg.style.transform = `scale(${info.blur > 0 ? 1 + (info.blur / 40) * 0.18 : 1.03})`;
        wpPreviewImg.style.backgroundSize = info.fit === 'stretch' ? '100% 100%' : info.fit === 'contain' ? 'contain' : 'cover';
        wpPreviewImg.style.backgroundRepeat = 'no-repeat';
        wpPreviewImg.style.backgroundPosition = 'center';
      }
      wpPreviewMask.className = 'wp-preview-mask wp-mask-' + info.mask;
      wpPreviewMask.style.opacity = String(info.enabled ? info.dim : 0);
      wpPreviewLabel.textContent = !info.enabled
        ? (info.isOled ? 'OLED 纯黑 · 壁纸已关闭' : '背景壁纸已关闭')
        : (!info.src ? '尚未设置壁纸，显示主题底色'
          : (info.isVideo ? '实时预览 · 动态壁纸' : (info.mode === 'slideshow' ? '实时预览 · 壁纸轮换' : '实时预览 · 昼夜切换')));
    };
    updatePreview();

    const enableSwitch = h('button.switch' + (wp.enabled ? '.on' : ''), {
      title: '启用 / 停用背景壁纸',
      onclick: () => { enableSwitch.classList.toggle('on'); saveWp({ enabled: enableSwitch.classList.contains('on') }); },
    });

    async function importTo(slot, label) {
      try {
        const r = await window.smcl.wallpaperPick(slot);
        if (!r) return; // 用户取消选择
        // 主进程回包已带最新 settings，直接落 Store，避免 settings 事件乱序导致 UI/按钮状态滞后
        const next = r.settings || window.Store.get('settings');
        const theme = r.theme || null;
        window.Store.set({ settings: next, wallpaperTheme: theme });
        window.Theme.applyAll(next, theme);
        window.Toast.success(label + '已导入');
        renderAll();
      } catch (e) { window.Toast.error(String(e.message || e).replace(/^Error: /, '')); }
    }
    async function clearSlot(slot, label) {
      try {
        const next = await window.smcl.wallpaperClear(slot);
        const settings = next || window.Store.get('settings');
        // 清掉旧主题，Theme 会按回落后的预设壁纸重新取色
        window.Store.set({ settings, wallpaperTheme: null });
        window.Theme.applyAll(settings, null);
        window.Toast.success(label + '已清除');
        renderAll();
      } catch (e) { window.Toast.error(String(e.message || e).replace(/^Error: /, '')); }
    }

    const slotRow = (slot, label, hasImg, hint) => h('div.field.mt-8', null,
      h('div.row', null,
        h('span.field-label.grow', null, label),
        h('span.faint', null, hasImg ? '已设置' : '默认图'),
        h('button.btn.btn-sm.pressable', { onclick: () => importTo(slot, label) }, '导入'),
        h('button.btn.btn-ghost.btn-sm.pressable', { onclick: () => clearSlot(slot, label) }, '清除'),
      ),
      h('div.field-hint', { style: { marginTop: '3px' } }, hint),
    );

    const images = wp.images || [];
    const listBox = h('div.col', { style: { gap: '6px', marginTop: '8px' } });
    for (const name of images) {
      listBox.append(h('div.row.dl-row', { style: { gap: '8px' } },
        h('span.mono.ellipsis.grow', { style: { fontSize: '12px' } }, name),
        h('button.iconbtn', {
          title: '从轮换中移除',
          style: { color: '#ff6369' },
          onclick: async () => {
            try {
              const next = await window.smcl.wallpaperRemove(name);
              const settings = next || window.Store.get('settings');
              window.Store.set({ settings, wallpaperTheme: null });
              window.Theme.applyAll(settings, null);
              window.Toast.success('已移除');
              renderAll();
            } catch (e) { window.Toast.error(String(e.message || e).replace(/^Error: /, '')); }
          },
        }, window.Dom.icon('trash', 14)),
      ));
    }
    if (!images.length) listBox.append(h('div.faint', { style: { padding: '6px 0' } }, '还没有壁纸 —— 导入图片或视频，过一段时间自动平滑切换'));

    const interval = slider(wp.intervalMin ?? 10, 1, 120, 1, (v) => saveWp({ intervalMin: v }), (v) => v + ' 分钟');

    const modeSeg = segGroup(['daynight', 'slideshow'], ['昼夜切换', '不切换（多张轮换）'], mode, (v) => saveWp({ mode: v }).then(() => renderAll()));

    const fitSeg = segGroup(['cover', 'contain', 'stretch'], ['铺满', '完整', '拉伸'], wp.fit || 'cover', (v) => saveWp({ fit: v }));
    const maskSeg = segGroup(['none', 'soft', 'top', 'bottom', 'vignette'], ['无', '柔和', '顶部', '底部', '暗角'], wp.mask || 'soft', (v) => saveWp({ mask: v }));
    const opacity = slider(wp.opacity ?? 0.6, 0.05, 1, 0.05, (v) => saveWp({ opacity: v }), (v) => Math.round(v * 100) + '%');
    const blur = slider(wp.blur ?? 0, 0, 40, 1, (v) => saveWp({ blur: v }), (v) => v + 'px');
    const dim = slider(wp.dim ?? 0.35, 0, 0.85, 0.05, (v) => saveWp({ dim: v }), (v) => Math.round(v * 100) + '%');
    const ui = slider(wp.ui ?? 0.78, 0.35, 1, 0.05, (v) => saveWp({ ui: v }), (v) => Math.round(v * 100) + '%');

    // 主题色：主题对象由 Theme 按“当前实际壁纸”维护，这里只订阅展示。
    let sampled = window.Store.get('wallpaperTheme') || null;
    const currentTheme = () => window.Store.get('wallpaperTheme') || null;
    const currentThemeMode = () => {
      const v = (window.Store.get('settings') || {}).theme || 'dark';
      return THEME_OPTIONS.some((o) => o.id === v) ? v : 'dark';
    };
    const currentAccent = () => {
      const v = (window.Store.get('settings') || {}).accent || 'brand';
      return ACCENT_OPTIONS.some((o) => o.id === v) ? v : 'brand';
    };
    const sampledHint = h('div.faint.mt-8', null);
    const paletteRow = h('div.wp-palette-row', { hidden: true });
    const updateSampledHint = () => {
      window.Dom.clear(paletteRow);
      paletteRow.hidden = true;
      const palette = sampled && Array.isArray(sampled.palette) ? sampled.palette.filter(Boolean) : [];
      if (palette.length && currentAccent() === 'wallpaper') {
        paletteRow.hidden = false;
        paletteRow.append(h('span.wp-palette-label', null, '壁纸取色'));
        palette.slice(0, 6).forEach((hex, i) => {
          paletteRow.append(h('span.wp-palette-swatch' + (i === 0 ? '.primary' : ''), {
            style: { background: hex },
            title: i === 0 ? `壁纸主色 ${hex}` : `壁纸配色 ${hex}`,
          }));
        });
      }
      if (currentAccent() !== 'wallpaper') {
        sampledHint.textContent = '当前使用固定强调色；选择「跟随壁纸取色」后将从当前壁纸提取配色';
        return;
      }
      if (currentThemeMode() === 'oled') {
        sampledHint.textContent = 'OLED 纯黑模式下壁纸已关闭，无法从壁纸取色';
        return;
      }
      if (sampled && sampled.sampled) {
        const mainHex = palette[0] ? ` · 主色 ${palette[0]}` : '';
        sampledHint.textContent = sampled.video
          ? `已从动态壁纸画面提取配色${mainHex}（随画面自动更新）`
          : `已从壁纸提取 ${palette.length || 1} 个配色${mainHex}`;
      } else if (sampled) {
        sampledHint.textContent = '壁纸接近纯灰，已自动回落到校徽蓝';
      } else if (wp.enabled) {
        sampledHint.textContent = '正在从当前壁纸取色…';
      } else {
        sampledHint.textContent = '启用壁纸后可跟随取色';
      }
    };
    updateSampledHint();
    themeUnsub = window.Store.on('wallpaperTheme', (theme) => {
      sampled = theme || null;
      if (sampledHint.isConnected) updateSampledHint();
      updatePreview();
    });

    const syncThemeCards = () => {
      if (!rootEl) return;
      const cur = currentThemeMode();
      rootEl.querySelectorAll('.tm-card').forEach((card) => card.classList.toggle('active', card.dataset.theme === cur));
    };
    const syncAccentTiles = () => {
      if (!rootEl) return;
      const cur = currentAccent();
      rootEl.querySelectorAll('.ac-tile').forEach((tile) => tile.classList.toggle('active', tile.dataset.accent === cur));
    };
    const chooseTheme = (id) => {
      if (currentThemeMode() === id) return;
      set({ theme: id }).then(() => {
        // 切深/浅/OLED 可能换到另一套预设图，不能沿用旧主题；让 Theme 重新解析
        window.Theme.applyAll(window.Store.get('settings') || {}, null);
        syncThemeCards();
        syncAccentTiles();
        updateSampledHint();
        updatePreview();
      });
    };
    const chooseAccent = (id) => {
      if (currentAccent() === id) return;
      set({ accent: id }).then(() => {
        window.Theme.applyAll(window.Store.get('settings') || {}, currentTheme());
        syncAccentTiles();
        updateSampledHint();
        updatePreview();
      });
    };

    const themeCards = THEME_OPTIONS.map((opt) => h('button.tm-card.' + opt.id + (opt.id === currentThemeMode() ? '.active' : ''), {
      type: 'button',
      dataset: { theme: opt.id },
      title: opt.label,
      onclick: () => chooseTheme(opt.id),
    },
      h('span.tm-art', null,
        h('span.tm-pattern'),
        h('span.tm-window', null,
          h('span.tm-side', null, h('i'), h('i'), h('i'), h('i')),
          h('span.tm-main', null,
            h('span.tm-topbar'),
            h('span.tm-cards', null, h('span.tm-block'), h('span.tm-block'), h('span.tm-block')),
            h('span.tm-lines', null, h('i'), h('i')),
          ),
          h('span.tm-dot'),
        ),
      ),
      h('span.tm-meta', null,
        h('span.tm-radio'),
        h('span.tm-name', null, opt.label),
        h('span.tm-ico', null, svg(opt.icon, 14)),
      ),
    ));
    const accentTiles = ACCENT_OPTIONS.map((opt) => h('button.ac-tile' + (opt.id === currentAccent() ? '.active' : ''), {
      type: 'button',
      dataset: { accent: opt.id },
      title: opt.id === 'wallpaper' ? '从当前壁纸提取强调色' : opt.label,
      onclick: () => chooseAccent(opt.id),
    },
      h('span.ac-dot', { style: { background: opt.swatch } }),
      h('span.ac-name', null, opt.label),
      h('span.ac-check', null, svg(ICONS.check, 13)),
    ));

    function saveWp(patch) {
      const cur = (window.Store.get('settings') || {}).wallpaper || {};
      const next = { ...cur, ...patch, enabled: patch.enabled ?? cur.enabled ?? true };
      return set({ wallpaper: next }).then(() => {
        window.Theme.applyAll(window.Store.get('settings'), currentTheme());
        updatePreview();
      });
    }

    const modeRows = mode === 'daynight'
      ? [
          slotRow('day', '白天壁纸（深色主题）', Boolean(wp.dayImage), '08:00 - 19:00 使用；支持图片或视频，未设置时用内置白天图'),
          slotRow('night', '夜间壁纸（深色主题）', Boolean(wp.nightImage || wp.image), '19:00 - 08:00 使用；支持图片或视频，未设置时用内置夜间图'),
          slotRow('light', '浅色主题壁纸', Boolean(wp.imageLight), '浅色主题始终使用这张；支持图片或视频，未设置时用内置浅色图'),
        ]
      : [
          h('div.field.mt-8', null,
            h('div.row', null,
              h('span.field-label.grow', null, '轮换壁纸（' + images.length + ' 张）'),
              h('button.btn.btn-primary.btn-sm.pressable', { onclick: () => importTo('list', '壁纸') }, '＋ 导入壁纸/视频'),
            ),
            listBox,
          ),
          h('div.field.mt-8', null, h('span.field-label', null, '切换间隔'), interval),
        ];

    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '壁纸与主题')),
      h('div.card-body', null,
        wpPreview,
        h('div.row', { style: { marginTop: '12px' } }, h('span.field-label.grow', null, '启用背景壁纸'), enableSwitch),
        h('div.wp-params-grid', null,
          h('div.wp-param', null, h('div.wp-param-label', null, '填充方式'), fitSeg),
          h('div.wp-param', null, h('div.wp-param-label', null, '蒙版'), maskSeg),
          h('div.wp-param', null, h('div.wp-param-label', null, '背景可见度'), opacity),
          h('div.wp-param', null, h('div.wp-param-label', null, '背景模糊'), blur),
          h('div.wp-param', null, h('div.wp-param-label', null, '压暗强度'), dim),
          h('div.wp-param', null, h('div.wp-param-label', null, '界面玻璃不透明度'), ui),
        ),
        h('hr.divider'),
        h('div.field.mt-8', { style: { marginTop: '0' } },
          h('div.row', null, h('span.field-label.grow', null, '壁纸模式'), modeSeg),
          h('div.field-hint', { style: { marginTop: '4px' } },
            '支持图片与 MP4 / WebM / GIF 动态壁纸；多张会按间隔平滑轮换'),
        ),
        ...modeRows,
        h('hr.divider'),
        h('div.appearance-color-section', null,
          h('div.appearance-color-head', null,
            h('div.set-row-label', null, '色彩主题'),
            h('div.set-row-desc', null, '选择偏好的界面主题；OLED 模式使用纯黑背景，跟随系统会随系统深浅色自动切换。'),
          ),
          h('div.tm-grid', null, ...themeCards),
        ),
        h('div.appearance-color-section', null,
          h('div.appearance-color-head', null,
            h('div.set-row-label', null, '强调色'),
            h('div.set-row-desc', null, '选择用于按钮、选中状态和高亮元素的颜色；也可以跟随当前壁纸自动取色。'),
          ),
          h('div.ac-grid', null, ...accentTiles),
          sampledHint,
          paletteRow,
        ),
      ),
    );
  }

  function appearanceEffectsCard(s) {
    const liquidSwitch = h('button.switch' + (s.liquidGlass ? '.on' : ''), {
      title: '液态玻璃效果',
      onclick: () => {
        const on = !liquidSwitch.classList.contains('on');
        liquidSwitch.classList.toggle('on', on);
        set({ liquidGlass: on }).then(() => {
          if (window.Theme) window.Theme.applyAll(window.Store.get('settings') || {}, window.Store.get('wallpaperTheme'));
        });
      },
    });
    const contrastSwitch = h('button.switch' + (s.enhanceContrast ? '.on' : ''), {
      title: '增强对比度',
      onclick: () => {
        const on = !contrastSwitch.classList.contains('on');
        contrastSwitch.classList.toggle('on', on);
        set({ enhanceContrast: on }).then(() => {
          if (window.Theme) window.Theme.applyAll(window.Store.get('settings') || {}, window.Store.get('wallpaperTheme'));
        });
      },
    });
    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '界面效果')),
      h('div.card-body', null,
        row('液态玻璃效果', '启用后，部分界面将使用「液态玻璃」效果，此效果可能影响性能', liquidSwitch),
        row('增强对比度', '提高文字、边框与控件的对比度，改善深色和浅色主题下的可读性', contrastSwitch),
      ),
    );
  }

  // ------------------------------------------------------------ 下载与网络
  function cfKeyRow(s) {
    const activeDomain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    const relay = activeDomain && !activeDomain.personal
      ? ((activeDomain.manifest || {}).curseforge || null)
      : null;
    if (relay && relay.relayUrl) {
      const configured = Boolean(relay.configured);
      return h('div#cfKeyField', null,
        h('div.set-row', null,
          h('div.set-row-main', null,
            h('div.set-row-label', null, 'CurseForge API Key'),
            h('div.set-row-desc', null,
              configured
                ? '当前域由「' + activeDomain.name + '」皮肤站中转 CurseForge 请求，Key 由站点提供，无需在本机填写，也不会下发到本机。'
                : '当前域由「' + activeDomain.name + '」皮肤站中转 CurseForge，但站点尚未配置 Key，请联系域管理员。'),
          ),
          h('div.set-row-ctl', { style: { maxWidth: '100%' } },
            h('span.badge.' + (configured ? 'badge-green' : 'badge-orange'), null,
              configured ? '由皮肤站提供' : '域未配置'),
          ),
        ),
      );
    }
    const input = h('input.input.mono', {
      type: 'password',
      value: s.cfApiKey || '',
      placeholder: '可选：粘贴自己的 CurseForge API Key（留空使用公共镜像）',
      style: { minWidth: '260px', flex: '1 1 260px' },
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const ownKey = Boolean((s.cfApiKey || '').trim());
    const status = h('span.badge.badge-green', null, ownKey ? '自有 Key 直连' : '公共镜像（免 Key）');
    const save = h('button.btn.btn-sm.btn-primary.pressable', {
      onclick: async () => {
        const key = String(input.value || '').trim();
        try {
          const st = await set({ cfApiKey: key });
          status.className = 'badge badge-green';
          status.textContent = key ? '自有 Key 直连' : '公共镜像（免 Key）';
          if (st && st.cfReady !== undefined) window.Store.set({ cfReady: st.cfReady });
          window.Toast.success(key ? 'CurseForge API Key 已保存，将直连官方接口' : '已清除 API Key，将使用公共 CurseForge 镜像');
        } catch (e) { window.Toast.error(String(e.message || e).replace(/^Error: /, '')); }
      },
    }, '保存');
    const apply = h('button.btn.btn-ghost.btn-sm.pressable', {
      onclick: () => window.smcl.openUrl('https://console.curseforge.com/').catch(() => {}),
    }, '申请地址 ↗');
    const box = h('div.row#cfKeyRow', { style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, input, save, apply, status);
    return h('div', { id: 'cfKeyField' },
      h('div.set-row', null,
        h('div.set-row-main', null,
          h('div.set-row-label', null, 'CurseForge API Key'),
          h('div.set-row-desc', null, '个人域默认免 Key 使用公共 CurseForge 镜像获取项目与文件信息（下载直连 CurseForge CDN，不走皮肤站中转）；也可以填写自己的 CurseForge API Key 直连官方接口。Key 只保存在本机配置，不会上传。'),
        ),
        h('div.set-row-ctl', { style: { maxWidth: '100%' } }, box),
      ),
    );
  }

  function downloadTasksLinkCard() {
    return h('div.card.settings-link-card', null,
      h('button.settings-link-row', {
        type: 'button',
        title: '查看下载任务与历史记录',
        onclick: () => window.app.goto('downloads'),
      },
        h('span.settings-link-icon', null, svg(ICONS.download, 18)),
        h('span.settings-link-main', null,
          h('span.settings-link-title', null, '下载记录'),
          h('span.settings-link-desc', null, '查看正在进行的下载任务与历史记录'),
        ),
        h('span.settings-link-arrow', null, '→'),
      ),
    );
  }

  function networkCard(s) {
    const dohSwitch = h('button.switch' + (s.doh ? '.on' : ''), {
      onclick: () => { dohSwitch.classList.toggle('on'); set({ doh: dohSwitch.classList.contains('on') }); },
    });
    const srcSeg = h('div.seg', null,
      seg('auto', '智能选择'),
      seg('bmcl', '尽量镜像'),
      seg('mojang', '尽量官方'),
    );
    function seg(v, label) {
      return h(`button.seg-item.${(s.downloadSource || 'auto') === v ? 'active' : ''}`, {
        onclick: (e) => {
          srcSeg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === e.currentTarget));
          set({ downloadSource: v });
        },
      }, label);
    }
    const threads = slider(s.downloadThreads || 16, 1, 32, 1, (v) => set({ downloadThreads: v }), (v) => `${v} 线程`);
    const threadsBox = h('div', { style: { display: s.autoDownloadThreads !== false ? 'none' : '' } },
      row('下载线程', '手动指定同时下载文件的最大数量（1~32）；仅关闭自动选择后生效', threads),
    );
    const autoThreadsSwitch = h('button.switch' + (s.autoDownloadThreads !== false ? '.on' : ''), {
      onclick: () => {
        const on = !autoThreadsSwitch.classList.contains('on');
        autoThreadsSwitch.classList.toggle('on', on);
        threadsBox.style.display = on ? 'none' : '';
        set({ autoDownloadThreads: on });
      },
    });
    const limitSlider = slider(Number(s.downloadSpeedLimit) || 4, 0.5, 100, 0.5, (v) => set({ downloadSpeedLimit: v }), (v) => `${v} MB/s`);
    const limitBox = h('div', { style: { display: s.downloadSpeedLimitEnabled ? '' : 'none' } },
      row('下载限速', '所有下载任务共享的总速度上限（0.5~100 MB/s）；会同时限制游戏、整合包、资源与 Java 下载', limitSlider),
    );
    const limitSwitch = h('button.switch' + (s.downloadSpeedLimitEnabled ? '.on' : ''), {
      onclick: () => {
        const on = !limitSwitch.classList.contains('on');
        limitSwitch.classList.toggle('on', on);
        limitBox.style.display = on ? '' : 'none';
        set({ downloadSpeedLimitEnabled: on });
      },
    });
    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '下载与网络')),
      h('div.card-body', null,
        row('下载源', '智能选择 = 官方优先，失败时自动切换镜像源；清单获取始终双源竞速', srcSeg, true),
        row('自动选择并发数', '根据 CPU、任务数量与文件大小自动决定同时下载的并发数（推荐）', autoThreadsSwitch),
        threadsBox,
        row('限制下载速度', '限制所有下载任务的总速度，避免占满带宽影响游戏或其他程序', limitSwitch),
        limitBox,
        row('DoH 加速解析', '域名被污染 / 解析异常时开启（DNS over HTTPS · 阿里公共 DNS）', dohSwitch),
        cfKeyRow(s),
      ),
    );
  }

  function contentDownloadCard(s) {
    const sw = h('button.switch' + (s.autoInstallPrerequisites !== false ? '.on' : ''), {
      onclick: () => { sw.classList.toggle('on'); set({ autoInstallPrerequisites: sw.classList.contains('on') }); },
    });
    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '内容与下载')),
      h('div.card-body', null,
        row('自动安装前置', '安装内容时自动下载所需前置。每次安装前仍可在确认对话框中调整选择。', sw),
      ),
    );
  }

  function proxyCard(s) {
    const mode = ['direct', 'system', 'custom'].includes(s.proxyMode) ? s.proxyMode : 'direct';
    const modeSel = h('select.select', {
      style: { minWidth: '210px' },
      onchange: async (e) => {
        const next = ['direct', 'system', 'custom'].includes(e.target.value) ? e.target.value : 'direct';
        await set({ proxyMode: next });
        renderAll();
      },
    },
      h('option', { value: 'direct', selected: mode === 'direct' }, '不使用代理（直连）'),
      h('option', { value: 'system', selected: mode === 'system' }, '使用系统代理'),
      h('option', { value: 'custom', selected: mode === 'custom' }, '自定义代理'),
    );
    const urlIn = h('input.input', { value: s.proxyUrl || '', placeholder: '例如 http://127.0.0.1:7890', autocomplete: 'off', spellcheck: 'false' });
    const userIn = h('input.input', { value: s.proxyUsername || '', placeholder: '代理需要认证时填写', autocomplete: 'off', spellcheck: 'false' });
    const passIn = h('input.input', { type: 'password', value: '', placeholder: s.proxyPasswordSet ? '已保存（留空保持不变）' : '可选', autocomplete: 'new-password' });
    const customHint = h('div.faint', { style: { fontSize: '11.5px', lineHeight: '1.6' } }, '支持 HTTP / HTTPS 代理，例如 http://127.0.0.1:7890。代理密码保存在本机加密存储中，不会上传。');
    const saveBtn = h('button.btn.btn-sm.btn-primary.pressable', {
      type: 'button',
      onclick: async () => {
        const url = urlIn.value.trim();
        if (url) {
          try {
            const u = new URL(url);
            if (!/^https?:$/.test(u.protocol) || !u.hostname) throw new Error('bad');
          } catch {
            window.Toast.warn('代理地址格式无效，请填写如 http://127.0.0.1:7890');
            return;
          }
        }
        try {
          const patch = { proxyUrl: url, proxyUsername: userIn.value.trim() };
          if (passIn.value) patch.proxyPassword = passIn.value;
          const st = await window.smcl.save(patch);
          window.Store.set({ settings: st });
          passIn.value = '';
          window.Toast.success('代理设置已保存');
          renderAll();
        } catch (e) {
          window.Toast.error(String((e && e.message) || e).replace(/^Error:\s*/, ''));
        }
      },
    }, '保存代理设置');
    const clearAuthBtn = h('button.btn.btn-sm.pressable', {
      type: 'button',
      onclick: async () => {
        try {
          const st = await window.smcl.save({ proxyUsername: '', proxyPassword: null });
          window.Store.set({ settings: st });
          window.Toast.success('已清除代理认证信息');
          renderAll();
        } catch (e) {
          window.Toast.error(String((e && e.message) || e).replace(/^Error:\s*/, ''));
        }
      },
    }, '清除认证');
    const customBox = h('div.proxy-custom', { style: { display: mode === 'custom' ? '' : 'none' } },
      row('代理地址', '支持 HTTP / HTTPS 代理，例如 http://127.0.0.1:7890', urlIn, true),
      row('认证用户名（可选）', '代理服务器需要用户名密码认证时填写', userIn, true),
      row('认证密码（可选）', s.proxyPasswordSet ? '已保存加密密码；留空保持不变' : '可选，保存在本机加密存储中', passIn, true),
      customHint,
      h('div.row', { style: { justifyContent: 'flex-end', gap: '8px', marginTop: '8px' } }, clearAuthBtn, saveBtn),
    );
    const testBtn = h('button.btn.btn-sm.pressable', {
      type: 'button',
      onclick: () => {
        const el = document.getElementById('connectionTestCard');
        if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        if (typeof connectionTestRunner === 'function') connectionTestRunner('settings');
      },
    }, '开始测试');
    return h('div.card', null,
      h('div.card-head', null, h('div.card-title', null, '代理设置')),
      h('div.card-body', null,
        h('div.proxy-intro', null, '配置启动器连接互联网的方式。系统代理遵循操作系统设置。自定义代理允许指定代理地址及可选的认证信息。'),
        row('代理模式', '直连不经过代理；系统代理读取操作系统设置；自定义代理使用下方填写的地址', modeSel, true),
        customBox,
        row('测试连接', '测试常用服务在当前代理设置下的连通性与延迟', testBtn),
      ),
    );
  }

  function connectionTestCard(s) {
    const TARGETS = [
      { id: 'curseforge', name: 'CurseForge API', host: 'api.curseforge.com' },
      { id: 'modrinth', name: 'Modrinth API', host: 'api.modrinth.com' },
      { id: 'modrinth-cdn', name: 'Modrinth CDN', host: 'cdn.modrinth.com' },
      { id: 'mojang', name: 'Mojang API', host: 'api.mojang.com' },
      { id: 'minecraft-services', name: 'Minecraft Services API', host: 'api.minecraftservices.com' },
    ];
    const methodSel = h('select.select', { style: { minWidth: '195px' } },
      h('option', { value: 'settings' }, '使用启动器代理设置'),
      h('option', { value: 'direct' }, '不使用代理（直连）'),
    );
    const cards = new Map();
    const resultMap = new Map();
    let testing = false;

    const setStatus = (entry, status, result) => {
      const meta = {
        untested: ['尚未测试', 'idle'],
        pending: ['测试中…', 'pending'],
        ok: ['响应正常', 'ok'],
        fail: ['连接失败', 'fail'],
        cancelled: ['已取消', 'cancelled'],
      }[status] || ['尚未测试', 'idle'];
      entry.statusEl.textContent = meta[0];
      entry.statusEl.className = 'net-target-status ' + meta[1];
      entry.card.dataset.status = status;
      if (status === 'ok' || status === 'fail' || status === 'cancelled') {
        entry.metricsEl.style.display = '';
        entry.latencyEl.textContent = result && result.latency ? result.latency + ' ms' : '—';
        entry.ipEl.textContent = (result && result.ip) || '—';
      } else if (status === 'pending') {
        entry.metricsEl.style.display = '';
        entry.latencyEl.textContent = '测试中…';
        entry.ipEl.textContent = '—';
      } else {
        entry.metricsEl.style.display = 'none';
      }
      if (status === 'ok' || status === 'fail' || status === 'cancelled') {
        entry.detailsToggle.style.display = '';
        entry.detailEl.textContent = (result && result.detail) || (result && result.error) || '';
      } else {
        entry.detailsToggle.style.display = 'none';
        entry.detailEl.style.display = 'none';
        entry.detailsToggle.textContent = '▸ 连接详情';
      }
    };

    const applyResult = (result) => {
      if (!result || !result.id) return;
      resultMap.set(result.id, result);
      const entry = cards.get(result.id);
      if (!entry) return;
      setStatus(entry, result.status || (result.ok ? 'ok' : 'fail'), result);
    };

    const updateButtons = (pendingIds) => {
      const pendingSet = new Set(Array.isArray(pendingIds) ? pendingIds : []);
      cards.forEach((entry, id) => {
        entry.btn.disabled = testing;
        entry.btn.textContent = testing && pendingSet.has(id) ? '测试中…' : '测试';
      });
      testAllBtn.disabled = false;
      if (testing) {
        testAllBtn.textContent = '停止测试';
        testAllBtn.classList.add('btn-danger');
      } else {
        testAllBtn.textContent = '开始全部测试';
        testAllBtn.classList.remove('btn-danger');
      }
    };

    let testAllBtn = null;
    const runTests = async (ids) => {
      if (testing) return;
      if (!window.smcl || typeof window.smcl.networkTest !== 'function') {
        window.Toast.warn('当前版本不支持连接测试');
        return;
      }
      const list = Array.isArray(ids) && ids.length ? ids.slice() : TARGETS.map((t) => t.id);
      testing = true;
      updateButtons(list);
      for (const id of list) applyResult({ id, status: 'pending' });
      try {
        const method = methodSel.value === 'direct' ? 'direct' : 'settings';
        const r = await window.smcl.networkTest({ method, targets: list });
        if (r && Array.isArray(r.results)) {
          for (const item of r.results) {
            const prev = resultMap.get(item.id) || {};
            applyResult({ ...prev, ...item });
          }
        } else if (r && r.error) {
          window.Toast.error(r.error);
        }
      } catch (e) {
        const msg = String((e && e.message) || e).replace(/^Error:\s*/, '');
        for (const id of list) {
          if ((resultMap.get(id) || {}).status === 'pending') {
            applyResult({ id, status: 'fail', error: msg, latency: 0, ip: '', detail: '错误信息：' + msg });
          }
        }
      } finally {
        testing = false;
        updateButtons();
      }
    };

    const copyReport = async () => {
      const lines = [
        'STMCL 网络诊断报告',
        '生成时间：' + new Date().toLocaleString(),
        '启动器版本：v' + ((window.Store.state && window.Store.state.version) || ''),
        '连接方式：' + (methodSel.value === 'direct' ? '不使用代理（直连）' : '使用启动器代理设置'),
        '代理模式：' + (s.proxyMode === 'system' ? '使用系统代理' : s.proxyMode === 'custom' ? '自定义代理' : '不使用代理（直连）'),
      ];
      if (s.proxyMode === 'custom' && s.proxyUrl) lines.push('代理地址：' + s.proxyUrl);
      lines.push('');
      for (const t of TARGETS) {
        const r = resultMap.get(t.id);
        const statusText = !r ? '尚未测试' : r.status === 'ok' ? '响应正常' : r.status === 'pending' ? '测试中' : r.status === 'cancelled' ? '已取消' : '连接失败';
        lines.push('[' + statusText + '] ' + t.name + '（' + t.host + '）');
        if (r && (r.status === 'ok' || r.status === 'fail')) {
          lines.push('  响应耗时：' + (r.latency || 0) + ' ms');
          lines.push('  实际连接 IP：' + (r.ip || '—'));
          if (r.httpStatus) lines.push('  HTTP 状态：' + r.httpStatus);
        }
        if (r && r.error) lines.push('  错误信息：' + r.error);
        if (r && r.detail) {
          for (const line of String(r.detail).split(/\r?\n/)) lines.push('  ' + line);
        }
        lines.push('');
      }
      try {
        await window.smcl.clipboardWrite(lines.join('\n'));
        window.Toast.success('诊断报告已复制到剪贴板');
      } catch (e) {
        window.Toast.error('复制失败：' + String((e && e.message) || e));
      }
    };

    const copyBtn = h('button.btn.btn-sm.pressable', { type: 'button', onclick: copyReport }, '复制诊断报告');
    testAllBtn = h('button.btn.btn-sm.pressable', {
      type: 'button',
      onclick: async () => {
        if (!testing) { runTests(null); return; }
        testAllBtn.disabled = true;
        testAllBtn.textContent = '正在停止…';
        try { if (window.smcl.networkTestCancel) await window.smcl.networkTestCancel(); } catch {}
      },
    }, '开始全部测试');

    const targetList = h('div.net-target-list');
    for (const t of TARGETS) {
      const statusEl = h('span.net-target-status.idle', null, '尚未测试');
      const latencyEl = h('span.net-metric-value', null, '—');
      const ipEl = h('span.net-metric-value', null, '—');
      const btn = h('button.btn.btn-sm.pressable.net-target-test', {
        type: 'button',
        onclick: () => runTests([t.id]),
      }, '测试');
      const metricsEl = h('div.net-target-metrics', { style: { display: 'none' } },
        h('div.net-metric', null, h('span.net-metric-label', null, '响应耗时'), latencyEl),
        h('div.net-metric', null, h('span.net-metric-label', null, '实际连接 IP'), ipEl),
      );
      const detailEl = h('div.net-target-detail', { style: { display: 'none' } });
      let expanded = false;
      const detailsToggle = h('button.net-target-details-toggle', {
        type: 'button',
        style: { display: 'none' },
        onclick: () => {
          expanded = !expanded;
          detailEl.style.display = expanded ? '' : 'none';
          detailsToggle.textContent = (expanded ? '▾ ' : '▸ ') + '连接详情';
        },
      }, '▸ 连接详情');
      const card = h('div.net-target-card', { dataset: { target: t.id } },
        h('div.net-target-head', null,
          h('div.net-target-main', null,
            h('div.net-target-name', null, t.name),
            h('div.net-target-host', null, t.host),
          ),
          h('div.net-target-side', null, statusEl, btn),
        ),
        metricsEl,
        detailsToggle,
        detailEl,
      );
      const entry = { card, statusEl, latencyEl, ipEl, metricsEl, detailEl, detailsToggle, btn };
      cards.set(t.id, entry);
      targetList.append(card);
    }

    const rootCard = h('div.card', { id: 'connectionTestCard' },
      h('div.card-head', null, h('div.card-title', null, '连接测试')),
      h('div.card-body', null,
        h('div.net-test-panel', null,
          h('div.net-test-controls', null,
            h('label.net-test-method', null,
              h('span.net-test-method-label', null, '连接方式'),
              methodSel,
            ),
            h('span.spacer'),
            copyBtn,
            testAllBtn,
          ),
          h('div.net-test-note', null, '使用代理或 VPN 时，实际连接 IP 可能属于代理服务器。DNS 地址由启动器解析，可能与代理实际访问的目标不同。'),
        ),
        targetList,
      ),
    );

    connectionTestRunner = (method) => {
      if (method === 'direct' || method === 'settings') methodSel.value = method;
      runTests(null);
    };
    if (window.smcl.onNetworkTestProgress) {
      const off = window.smcl.onNetworkTestProgress((r) => {
        if (!rootCard.isConnected) return;
        applyResult(r);
      });
      if (typeof off === 'function') pageDisposers.push(off);
    }
    updateButtons();
    return rootCard;
  }

  // ------------------------------------------------------------ 更新
  function updatePage(s) {
    const autoCheck = h('button.switch' + (s.autoCheck ? '.on' : ''), {
      onclick: () => { autoCheck.classList.toggle('on'); set({ autoCheck: autoCheck.classList.contains('on') }); },
    });
    const autoUpdate = h('button.switch' + (s.autoUpdateCheck ? '.on' : ''), {
      onclick: () => { autoUpdate.classList.toggle('on'); set({ autoUpdateCheck: autoUpdate.classList.contains('on') }); },
    });
    const isBetaVersionTag = (v) => /-beta\.\d+$/i.test(String(v || ''));
    let selectedChannel = s.updateChannel === 'beta' ? 'beta' : 'stable';
    const channelLatest = {};
    const channelButtons = new Map();
    const makeChannelOption = (value, title, desc) => {
      const latest = h('span.st-channel-latest', null, '最新' + title + '：读取中…');
      channelLatest[value] = latest;
      const btn = h('button.st-channel-option' + (selectedChannel === value ? '.active' : ''), {
        type: 'button',
        'aria-pressed': selectedChannel === value ? 'true' : 'false',
        onclick: () => {
          if (selectedChannel === value) return;
          selectedChannel = value;
          for (const [key, node] of channelButtons) {
            const on = key === value;
            node.classList.toggle('active', on);
            node.setAttribute('aria-pressed', on ? 'true' : 'false');
          }
          set({ updateChannel: value });
        },
      },
        h('div.st-channel-main', null,
          h('div.st-channel-title', null, title),
          h('div.st-channel-desc', null, desc),
        ),
        h('div.st-channel-side', null, latest),
      );
      channelButtons.set(value, btn);
      return btn;
    };
    const fillChannelVersions = async () => {
      let stableVersion = '';
      let betaVersion = '';
      // 优先读取皮肤站各通道最新清单，避免运行旧版本时“最新测试版”停留在安装包内置日志的版本。
      try {
        if (window.smcl.updateChannels) {
          const r = await window.smcl.updateChannels();
          stableVersion = String((r && r.stable) || '').replace(/^v/, '');
          betaVersion = String((r && r.beta) || '').replace(/^v/, '');
        }
      } catch {}
      // 离线或接口不可用时回退到内置更新日志的版本列表。
      if (!stableVersion || !betaVersion) {
        try {
          let r = null;
          if (window.smcl.releaseNotesAll) {
            r = await window.smcl.releaseNotesAll();
          } else if (window.smcl.releaseNotes) {
            const one = await window.smcl.releaseNotes();
            r = one && one.ok ? { entries: [one] } : { entries: [] };
          }
          const entries = (r && r.entries) || [];
          if (!stableVersion) {
            const latestOfficial = entries.find((e) => !isBetaVersionTag(e.version));
            if (latestOfficial) stableVersion = String(latestOfficial.version || '');
          }
          if (!betaVersion) {
            const latestBeta = entries.find((e) => isBetaVersionTag(e.version));
            if (latestBeta) betaVersion = String(latestBeta.version || '');
          }
        } catch {}
      }
      if (channelLatest.stable) channelLatest.stable.textContent = '最新正式版：' + (stableVersion ? 'v' + stableVersion : '暂无');
      if (channelLatest.beta) channelLatest.beta.textContent = '最新测试版：' + (betaVersion ? 'v' + betaVersion : '暂无');
    };
    fillChannelVersions();
    const updateBtn = h('button.btn.btn-sm.btn-primary.pressable', { onclick: checkUpdateFlow }, '检查启动器更新');
    const logFilterBar = h('div.st-log-filter', { hidden: true });
    const logBox = h('div.st-changelog-box', null, h('div.faint', null, '正在读取更新日志…'));
    setTimeout(() => fillChangelog(logBox, logFilterBar), 0);

    return [
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '启动器更新')),
        h('div.card-body', null,
          row('检查更新', `当前版本 v${window.Store.state.version || ''} · 从皮肤站检查更新（体积 / SHA-256 / zip 结构三重校验）`, updateBtn),
          row('自动检查更新', '启动 5 秒后检查新版本，发现更新时弹窗提醒一次（每次启动仅一次）；之后每 5 分钟静默检查并在后台下载更新包', autoUpdate),
          row('Minecraft 新版本提醒', '后台每 5 分钟检查 Minecraft 新正式版，弹系统通知', autoCheck),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '更新通道')),
        h('div.card-body', null,
          h('div.st-channel-intro', null, '选择 星启 STMCL 接收的启动器版本。'),
          h('div.st-channel-options', null,
            makeChannelOption('stable', '正式版', '稳定且经过测试的新功能与修复，更新频率较慢。'),
            makeChannelOption('beta', '测试版', '包含最新功能的新版本，但稳定性较低，更新频率更快。'),
          ),
        ),
      ),
      h('div.card', null,
        h('div.card-head', null, h('div.card-title', null, '更新日志'), h('span.spacer'), h('span.card-sub', null, '往期版本')),
        h('div.card-body', null, logFilterBar, logBox),
      ),
    ];
  }

  async function fillChangelog(box, filterBar) {
    try {
      let r = null;
      if (window.smcl.releaseNotesAll) {
        r = await window.smcl.releaseNotesAll();
      } else if (window.smcl.releaseNotes) {
        const one = await window.smcl.releaseNotes();
        r = one && one.ok ? { ok: true, entries: [one] } : { ok: false, entries: [] };
      }
      if (!box.isConnected) return;
      const entries = (r && r.entries) || [];
      window.Dom.clear(box);
      if (!entries.length) {
        box.append(h('div.faint', { style: { padding: '8px 0' } }, '暂无更新日志'));
        if (filterBar) filterBar.hidden = true;
        return;
      }
      const isBetaVersion = (v) => /-beta\.\d+$/i.test(String(v || ''));
      const officialCount = entries.filter((e) => !isBetaVersion(e.version)).length;
      const betaCount = entries.length - officialCount;

      const applyLogFilter = (key) => {
        logFilter = ['all', 'official', 'beta'].includes(key) ? key : 'all';
        if (filterBar) {
          filterBar.querySelectorAll('.st-log-filter-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.filter === logFilter);
          });
        }
        box.querySelectorAll('.st-change-entry').forEach((el) => {
          el.style.display = (logFilter === 'all' || el.dataset.category === logFilter) ? '' : 'none';
        });
      };

      if (filterBar) {
        window.Dom.clear(filterBar);
        filterBar.hidden = false;
        const filters = [
          ['all', '全部', entries.length],
          ['official', '正式版', officialCount],
          ['beta', '测试版', betaCount],
        ];
        for (const [key, label, count] of filters) {
          filterBar.append(h('button.st-log-filter-btn' + (logFilter === key ? '.active' : ''), {
            type: 'button',
            dataset: { filter: key },
            onclick: () => applyLogFilter(key),
          }, h('span', null, label), h('span.st-log-filter-count', null, String(count))));
        }
      }

      const current = String(window.Store.state.version || '').replace(/^v/, '');
      for (const entry of entries) {
        const isCurrent = entry.version === current;
        const isBeta = isBetaVersion(entry.version);
        const items = entry.items || [];
        box.append(h('div.st-change-entry' + (isCurrent ? '.current' : ''), { dataset: { category: isBeta ? 'beta' : 'official' } },
          h('div.st-change-head', null,
            isBeta
              ? h('span.st-release-badge.beta', null, svg(ICONS.beta, 12), h('span', null, '测试版'))
              : h('span.st-release-badge.official', null, svg(ICONS.spark, 12), h('span', null, '正式版')),
            h('span.st-change-ver', null, 'v' + entry.version),
            entry.date ? h('span.st-change-date', null, entry.date) : null,
            isCurrent ? h('span.badge.badge-accent', null, '当前版本') : null,
          ),
          items.length
            ? h('ul.st-change-list', null, ...items.map((t) => h('li', null, t)))
            : h('div.faint', null, '该版本没有详细条目'),
        ));
      }
      if (filterBar) applyLogFilter(logFilter);
    } catch {
      if (box.isConnected) window.Dom.clear(box).append(h('div.faint', null, '更新日志读取失败'));
      if (filterBar && filterBar.isConnected) filterBar.hidden = true;
    }
  }

  async function checkUpdateFlow() {
    try {
      const r = await window.smcl.checkUpdate({});
      if (!r.available) {
        window.Toast.success(`已是最新版本（${r.current}）`);
        return;
      }
      window.app.showUpdateModal(r);
    } catch (e) {
      const msg = String(e.message || e).replace(/^Error: /, '');
      if (/fetch failed|连接更新服务器|network|ENOTFOUND|ETIMEDOUT/i.test(msg)) {
        window.Modal.confirm({
          title: '无法连接更新服务器',
          message: '当前网络无法访问 GitHub（更新检查和下载都会被限制）。',
          detail: '可以前往 Releases 页面手动下载；如果页面也打不开，给下载链接加加速前缀，例如 https://gh-proxy.com/ 加在原链接前。',
          okText: '打开下载页',
        }).then((ok) => {
          if (ok) window.smcl.openUrl('https://github.com/Nainingsama/STMCL/releases').catch(() => {});
        });
      } else {
        window.Toast.error(msg);
      }
    }
  }

  // ------------------------------------------------------------ 关于（GitHub 仓库版式）
  /** 用户协议与免责声明（参照皮肤站条款，适配启动器与域服务） */
  function openLegalModal() {
    const openUrl = (url) => window.smcl.openUrl(url).catch(() => {});
    const SECTIONS = [
      {
        title: '一、服务说明与适用范围',
        paras: [
          '星启 STMCL 是由西南科技大学 Minecraft 星空社技术组（以下简称“星空社技术组”或“我们”）维护的校园公益 Minecraft 启动器，提供实例管理、资源下载、整合包导入、皮肤站账号认证、站点域内容与启动器更新等功能。',
          '本启动器属于校园社团公益项目，与 Mojang Studios、Microsoft 及其关联公司不存在隶属、代理或合作关系；Minecraft 名称、商标、游戏内容及相关知识产权的权利归其各自权利人所有。',
          '本协议适用于你使用本启动器，以及由皮肤站提供的域、认证、更新等关联服务。相关页面另有单独规则或提示的，同时适用该等规则。',
        ],
      },
      {
        title: '二、账号与本地数据安全',
        paras: [],
        list: [
          '请妥善保管你的 Minecraft、微软及皮肤站账号凭据，不得出租、出借、转让账号或与他人共享账号从事违规活动。因你保管不善造成的损失，在法律法规允许的范围内由你承担。',
          '启动器会在本机保存设置，并使用系统加密存储账号令牌等敏感信息，不会主动上传你的账号密码。请勿将包含个人隐私、令牌或凭据的配置与缓存文件分享给他人。',
          '禁止批量注册、冒用他人身份或社团名义、绕过权限与安全验证机制，或以任何方式干扰皮肤站、启动器及游戏服务器的正常运行。',
        ],
      },
      {
        title: '三、用户行为规范',
        paras: ['使用本启动器及相关服务时，你应遵守中华人民共和国法律法规、学校及社团管理规定，尊重他人合法权益，不得实施以下行为：'],
        list: [
          '发布、上传或传播违反法律法规、危害国家安全、破坏社会稳定、宣扬恐怖主义或极端主义、煽动民族仇恨或歧视、散布谣言、赌博、诈骗、毒品、淫秽色情、暴力血腥或其他违背公序良俗的内容；',
          '侵害他人著作权、商标权、专利权、肖像权、名誉权、隐私权、个人信息权益或其他合法权益；',
          '上传或传播病毒、木马、恶意程序、外挂、作弊工具，或利用本服务实施网络攻击、端口扫描、漏洞利用、拒绝服务攻击、批量抓取、绕过限流等危害服务安全的行为；',
          '冒充社团管理员、技术组、其他用户或官方人员，伪造活动证明、授权文件或身份资料；',
          '实施骚扰、辱骂、人身攻击、恶意举报、垃圾信息、引流推广等干扰他人正常使用的行为。',
        ],
      },
      {
        title: '四、用户内容与授权',
        paras: [
          '你导入、导出或发布到皮肤站及站点域的整合包、配置、皮肤、材质、说明文字等内容（以下统称“用户内容”）应为你本人原创或已取得合法授权，并遵守相关服务的内容规范。你保留对原创用户内容依法享有的权利。',
          '为向你及用户提供存储、展示、预览、下载、审核、备份、游戏认证同步及域发布等服务，你同意相关服务在必要范围内对公开用户内容进行复制、缓存、展示、分发和格式转换；你自愿设为私密的内容仅用于提供相应私密功能。',
          '我们有权对用户内容进行必要的审核、标注来源、隐藏、下架或删除；对涉嫌违法违规或侵权的内容，有权依法保存有关记录并配合有关部门处理。请勿在公开内容中上传他人身份证件、学号、手机号、住址、私人照片等个人信息。',
        ],
      },
      {
        title: '五、游戏认证、启动器与第三方服务',
        paras: [],
        list: [
          '启动器内的皮肤站认证地址用于对应站点及接入的 Minecraft 服务器登录与材质同步。你不得利用认证服务从事违法活动、绕过服务器封禁、盗取他人账号或破坏服务器秩序。',
          '启动器可能访问 Modrinth、CurseForge、MC百科、GitHub、Mojang、Microsoft 等第三方网站或接口。第三方内容、资源、下载文件与隐私做法由相应第三方负责，请遵守其条款并自行评估安全风险。',
          '社团 Minecraft 服务器可能由不同管理员独立维护并适用其规则，启动器及皮肤站不对第三方服务器的运营行为作担保。',
          '本启动器及相关开源代码适用仓库中载明的 MIT 许可证；本协议不排除或限制你依据该许可证享有的权利。',
        ],
      },
      {
        title: '六、服务变更、中断与免责声明',
        paras: [],
        list: [
          '本启动器与皮肤站属于校园公益服务，按“现状”提供。我们会尽力维护服务稳定，但不保证服务不中断、无错误或完全满足你的特定需求。',
          '因系统维护、升级、网络故障、设备故障、第三方服务中断、不可抗力或其他非我们可控的原因，相关功能可能变更、暂停或终止，我们会尽可能提前或以合理方式提示。',
          '在法律允许的范围内，我们不对因使用或无法使用本服务产生的间接损失、数据丢失或第三方行为承担责任；因我们故意或重大过失造成的损失，依法承担相应责任。',
          '请自行备份重要的存档、配置与账号资料；因你违反本协议、违规操作或终端设备安全问题造成的损失，由你自行承担。',
        ],
      },
      {
        title: '七、知识产权与投诉',
        paras: [
          '启动器及皮肤站的页面设计、程序代码、标识、文字和社团素材等，其知识产权归星空社技术组或相应权利人所有，未经许可不得擅自复制、改编、镜像或用于商业用途。',
          '如你认为相关内容侵犯了你的合法权益，可通过皮肤站「问题反馈」或启动器 GitHub 仓库 Issues 提交投诉，并提供权利证明、涉嫌侵权内容的具体位置及事实说明；我们会在核实后依法处理。',
        ],
      },
      {
        title: '八、协议更新与适用法律',
        paras: [
          '我们可能根据法律法规变化、社团管理需要或服务调整修订本协议。修订后的内容将在启动器或皮肤站页面公布并标注更新日期；更新后你继续使用本服务，即视为接受修订后的协议。',
          '本协议的订立、履行、解释及争议解决适用中华人民共和国法律（不含冲突法规范）。因本协议或使用本服务发生争议，双方应先友好协商；协商不成的，可向运营者所在地有管辖权的人民法院提起诉讼。',
        ],
      },
      {
        title: '九、联系我们',
        paras: [
          '如你对本协议、账号处理、内容审核或服务安全有疑问、意见或投诉，可通过皮肤站「问题反馈」或启动器 GitHub 仓库 Issues 联系西南科技大学 Minecraft 星空社技术组。我们会在核实身份与事实后尽快处理并反馈。',
        ],
      },
    ];

    const body = h('div.legal-modal-body', null,
      h('div.legal-modal-lead', null, '欢迎使用星启 STMCL。请在使用本启动器及皮肤站提供的相关服务前仔细阅读本协议与免责声明。你开始使用本启动器，即视为已阅读、理解并同意遵守本协议；如不同意，请停止使用。'),
      ...SECTIONS.map((sec) => h('div.legal-section', null,
        h('h3', null, sec.title),
        ...(sec.paras || []).map((p) => h('p', null, p)),
        sec.list && sec.list.length ? h('ul', null, ...sec.list.map((li) => h('li', null, li))) : null,
      )),
      h('div.legal-modal-updated', null, '更新日期：2026-12-21 · 完整皮肤站条款可前往 www.swustmc.com 查看'),
    );
    const m = window.Modal.open({
      title: '用户协议与免责声明',
      size: 'lg',
      body,
      footer: [
        h('button.btn', { type: 'button', onclick: () => openUrl('https://www.swustmc.com/#/terms') }, '打开皮肤站条款'),
        h('span.spacer'),
        h('button.btn.btn-primary', { type: 'button', onclick: () => m.close(true) }, '我已阅读'),
      ],
    });
  }

  function aboutPage(s) {
    const version = window.Store.state.version || '';
    const repo = 'https://github.com/Nainingsama/STMCL';
    const open = (url) => window.smcl.openUrl(url).catch(() => {});
    const badge = (label, cls) => h('span.gh-badge' + (cls ? '.' + cls : ''), null, label);

    const repoHeader = h('div.card.gh-repo-card', null,
      h('div.gh-repo-top', null,
        h('div.gh-repo-title', null,
          svg(ICONS.repo, 18),
          h('span.gh-repo-path', null, 'Nainingsama', h('span.gh-slash', null, '/'), 'STMCL'),
          h('span.gh-public', null, '公开'),
        ),
        h('div.gh-repo-actions', null,
          h('button.btn.btn-sm.pressable', { onclick: () => open(repo) }, svg(ICONS.external, 14), '打开 GitHub 仓库'),
          h('button.btn.btn-ghost.btn-sm', { onclick: () => open(repo + '/issues') }, svg(ICONS.issue, 14), '问题反馈'),
        ),
      ),
    );

    const cover = h('div.gh-about-cover', null,
      h('div.gh-about-cover-content', null,
        h('img.gh-about-logo', { src: 'assets/logo.png', alt: 'STMCL' }),
        h('div', null,
          h('h2.gh-about-title', null, '星启 STMCL'),
          h('div.gh-about-sub', null, '西南科技大学 Minecraft 启动器 · Electron + 原生 HTML/CSS/JS'),
        ),
      ),
    );

    const readme = h('div.card.gh-readme-card', null,
      h('div.gh-readme-head', null, svg(ICONS.book, 15), h('span', null, 'README.md')),
      h('div.gh-readme-body', null,
        cover,
        h('div.gh-badge-row', null,
          badge('Electron 33', 'blue'),
          badge('MIT License', 'green'),
          badge('Windows 10 / 11', 'purple'),
          badge('v' + version, 'accent'),
        ),
        h('p.gh-p', null, '星启 STMCL 是面向西南科技大学 Minecraft 社区的启动器，基于 Electron 与原生 HTML/CSS/JS 构建，免安装、MIT 开源。'),
        h('div.gh-readme-section-title', null, '功能亮点'),
        h('ul.gh-list', null,
          h('li', null, '站点型域与域内容：公告、服务器、活动报名与玩家衣柜'),
          h('li', null, '多启动器目录识别：PCL / HMCL / 美西螈实例自动发现'),
          h('li', null, '整合包增量发布、更新合并与旧版本文件管理'),
          h('li', null, '深浅双主题、动态壁纸与壁纸取色'),
          h('li', null, '皮肤站签名清单更新，体积 / SHA-256 / zip 结构三重校验'),
        ),
        h('div.gh-readme-section-title', null, '快速开始'),
        h('div.gh-install-box', null,
          h('span.gh-prompt', null, '$'),
          h('span.gh-install-code', null, 'git clone ' + repo + '.git'),
          h('button.btn.btn-ghost.btn-xs', {
            onclick: async () => { try { await window.smcl.clipboardWrite(repo + '.git'); window.Toast.success('仓库地址已复制'); } catch {} },
          }, '复制'),
        ),
      ),
    );

    const infoValues = {
      version: h('span', null, version ? 'v' + version : '—'),
      license: h('span', null, 'MIT License'),
      platform: h('span', null, 'Windows 10 / 11'),
      electron: h('span', null, '—'),
      node: h('span', null, '—'),
    };
    const infoRow = (label, valueNode) => h('div.gh-info-row', null, h('span.gh-info-label', null, label), h('span.gh-info-value', null, valueNode));
    window.smcl.appInfo().then((info) => {
      if (!contentEl || !contentEl.isConnected) return;
      if (info.electron) infoValues.electron.textContent = String(info.electron);
      if (info.node) infoValues.node.textContent = String(info.node);
      if (info.platform) infoValues.platform.textContent = info.platform === 'win32' ? 'Windows 10 / 11' : String(info.platform);
    }).catch(() => {});

    const side = h('div.gh-about-side', null,
      h('div.card.gh-side-card', null,
        h('div.card-head', null, h('div.card-title', null, '关于')),
        h('div.card-body', null,
          h('p.gh-p', { style: { marginTop: 0 } }, '星启 STMCL 是西南科技大学 Minecraft 社区的启动器，采用 MIT 开源许可。'),
          h('div.gh-topic-row', null,
            badge('Minecraft'), badge('Electron'), badge('Launcher'), badge('Windows'),
          ),
          h('button.btn.btn-sm.btn-block.pressable', { style: { marginTop: '12px' }, onclick: () => open(repo) }, svg(ICONS.external, 14), '在 GitHub 查看'),
        ),
      ),
      h('div.card.gh-side-card', null,
        h('div.card-head', null, h('div.card-title', null, '仓库信息')),
        h('div.card-body', null,
          h('div.gh-info-list', null,
            infoRow('版本', infoValues.version),
            infoRow('许可证', infoValues.license),
            infoRow('平台', infoValues.platform),
            infoRow('Electron', infoValues.electron),
            infoRow('Node.js', infoValues.node),
          ),
        ),
      ),
      h('div.card.gh-side-card', null,
        h('div.card-head', null, h('div.card-title', null, '项目与社区')),
        h('div.card-body', null,
          h('div.gh-link-list', null,
            h('button.gh-link-item', { onclick: () => open(repo) }, svg(ICONS.code, 15), h('span', null, '源代码'), svg(ICONS.external, 13)),
            h('button.gh-link-item', { onclick: () => open(repo + '/issues') }, svg(ICONS.issue, 15), h('span', null, '问题与反馈'), svg(ICONS.external, 13)),
            h('button.gh-link-item', { onclick: () => open(repo + '/releases') }, svg(ICONS.download, 15), h('span', null, '发布版本'), svg(ICONS.external, 13)),
            h('button.gh-link-item', { onclick: () => open(repo + '/blob/main/LICENSE') }, svg(ICONS.shield, 15), h('span', null, 'MIT 许可证'), svg(ICONS.external, 13)),
          ),
        ),
      ),
      h('div.card.gh-side-card', null,
        h('div.card-head', null, h('div.card-title', null, '诊断与维护')),
        h('div.card-body', null,
          h('div.faint', { style: { lineHeight: 1.6, marginBottom: '10px' } }, '导出启动器最近日志、崩溃记录和最近 20 个实例日志（zip，不含账号密码）。'),
          h('button.btn.btn-sm.btn-block.pressable', { onclick: () => window.exportDiagnostics() }, svg(ICONS.download, 14), '导出诊断日志'),
        ),
      ),
    );

    const developers = [
      { login: 'Nainingsama', name: 'naining', avatar: 'assets/developer-naining.jpg', role: '开发者 / 维护者', contributions: 85 },
      { login: 'zhou-BZDDX', name: 'zhou_yihan', avatar: 'assets/contributor-zhou-bzddx.jpg', role: '贡献者', contributions: 75 },
    ];
    const contributorMeta = new Map();
    const applyContributorCounts = (list) => {
      if (!Array.isArray(list)) return;
      for (const c of developers) {
        const hit = list.find((x) => x && String(x.login || '').toLowerCase() === c.login.toLowerCase());
        const n = hit ? Number(hit.contributions) : NaN;
        if (!Number.isFinite(n) || n < 0) continue;
        c.contributions = n;
        const meta = contributorMeta.get(c.login.toLowerCase());
        if (meta) meta.textContent = '@' + c.login + ' · ' + c.role + ' · ' + n + ' 次提交';
      }
    };
    const syncContributorCounts = async () => {
      const cacheKey = 'stmcl.ghContributors.v2';
      const normalizeList = (list) => list
        .filter((x) => x && typeof x.login === 'string' && Number.isFinite(Number(x.contributions)))
        .map((x) => ({ login: x.login, contributions: Number(x.contributions) }));
      let cachedAt = 0;
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
        if (cached && Array.isArray(cached.list) && cached.list.length) {
          cachedAt = Number(cached.t) || 0;
          applyContributorCounts(cached.list);
          if (Date.now() - cachedAt < 60 * 1000) return;
        }
      } catch {}
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch('https://api.github.com/repos/Nainingsama/STMCL/contributors?per_page=100', {
          headers: { Accept: 'application/vnd.github+json' },
          signal: ctrl.signal,
          cache: 'no-store',
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list)) return;
        const normalized = normalizeList(list);
        if (!normalized.length) return;
        try { localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), list: normalized })); } catch {}
        applyContributorCounts(normalized);
      } catch {}
    };
    const developerCard = h('div.card.gh-dev-card', null,
      h('div.gh-dev-head', null,
        svg(ICONS.users, 15),
        h('span', null, '开发者与贡献者'),
        h('span.gh-dev-count', null, developers.length + ' 位'),
      ),
      h('div.gh-contributors', null, ...developers.map((c) => {
        const meta = h('div.gh-contributor-meta', null, '@' + c.login + ' · ' + c.role + ' · ' + c.contributions + ' 次提交');
        contributorMeta.set(c.login.toLowerCase(), meta);
        return h('div.gh-contributor', null,
          h('button.gh-contributor-avatar-btn', {
            type: 'button',
            title: '打开 GitHub 主页：@' + c.login,
            'aria-label': '打开 @' + c.login + ' 的 GitHub 主页',
            onclick: () => open('https://github.com/' + c.login),
          }, h('img.gh-contributor-avatar', { src: c.avatar, alt: c.name })),
          h('div.gh-contributor-info', null,
            h('div.gh-contributor-name', null, c.name),
            meta,
          ),
        );
      })),
    );
    syncContributorCounts();

    const legalCard = h('div.card.gh-legal-card', null,
      h('div.card-head', null, h('div.card-title', null, '用户协议与免责声明')),
      h('div.card-body', null,
        h('p.gh-p', { style: { marginTop: 0 } }, '使用星启 STMCL 即表示你已阅读并同意《用户协议与免责声明》。本协议适用于启动器及皮肤站提供的域、认证、更新等关联服务；完整条款与隐私、内容规范可在皮肤站查看。'),
        h('div.gh-legal-actions', null,
          h('button.btn.btn-sm.btn-primary.pressable', { type: 'button', onclick: openLegalModal }, '查看用户协议与免责声明'),
          h('button.btn.btn-sm.pressable', { type: 'button', onclick: () => open('https://www.swustmc.com/#/terms') }, '皮肤站使用条款'),
          h('button.btn.btn-sm.pressable', { type: 'button', onclick: () => open('https://www.swustmc.com/#/privacy') }, '隐私声明'),
          h('button.btn.btn-sm.pressable', { type: 'button', onclick: () => open('https://www.swustmc.com/#/content-policy') }, '内容规范'),
        ),
      ),
    );

    return [repoHeader, h('div.gh-about-grid', null, h('div.gh-about-main', null, readme, legalCard, developerCard), side)];
  }

  // ------------------------------------------------------------ 小部件
  function row(label, desc, ctl, wide) {
    return h('div.set-row', null,
      h('div.set-row-main', null,
        h('div.set-row-label', null, label),
        desc ? h('div.set-row-desc', null, desc) : null,
      ),
      h('div.set-row-ctl', { style: wide ? { maxWidth: '100%', marginTop: '8px', alignSelf: 'stretch' } : null }, ctl),
    );
  }

  function slider(value, min, max, step, onchange, fmt) {
    const val = h('span.slider-value', null, fmt ? fmt(value) : `${value} MB`);
    let timer = null;
    const fire = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => onchange(Number(el.value)), 110); };
    const el = h('input.slider', {
      type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
      oninput: () => {
        el.style.setProperty('--fill', `${((el.value - min) / (max - min)) * 100}%`);
        val.textContent = fmt ? fmt(Number(el.value)) : `${el.value} MB`;
        fire(); // 拖动过程中就实时生效（防抖），不用松手
      },
      onchange: () => { if (timer) { clearTimeout(timer); timer = null; } onchange(Number(el.value)); },
    });
    requestAnimationFrame(() => el.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`));
    return h('div.slider-wrap', null, el, val);
  }

  function segGroup(values, labels, current, onchange) {
    const seg = h('div.seg', { style: { flexWrap: 'wrap' } });
    values.forEach((v, i) => {
      seg.append(h(`button.seg-item.${current === v ? 'active' : ''}`, {
        onclick: (e) => {
          seg.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === e.currentTarget));
          onchange(v);
        },
      }, labels[i]));
    });
    return seg;
  }

  function renderAll() {
    if (!rootEl) return;
    const mainEl = document.getElementById('main');
    const top = mainEl ? mainEl.scrollTop : 0;
    render(rootEl);
    if (mainEl) mainEl.scrollTop = top;
  }

  window.Pages = window.Pages || {};
  window.Pages.settings = {
    render,
    /** 供其它页面跳转：切到指定设置分区（保留下一次进入的目标） */
    openSection(id) {
      if (!NAV_MAP[id]) return;
      requestedSection = id;
      activeSection = id;
      if (!rootEl) return;
      rootEl.querySelectorAll('.settings-nav-item').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.section === id);
      });
      paintPage();
    },
    /** 资源页跳转：切换至「下载资源」页的下载与网络卡片，滚动到 CurseForge Key 并聚焦 */
    focusCfKey() {
      if (!rootEl) return;
      if (activeSection !== 'download-res') selectSection('download-res');
      setTimeout(() => {
        const el = rootEl && rootEl.querySelector('#cfKeyField');
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const inp = el.querySelector('input');
        if (inp) { inp.focus(); inp.select(); }
        el.classList.add('cf-flash');
        setTimeout(() => el.classList.remove('cf-flash'), 1600);
      }, 260);
    },
    onShow() {
      // 首次进入时 app.js 已调用 render，避免同一帧重复构建整页
      if (justRendered) { justRendered = false; return; }
      // 设置没变就复用已渲染的 DOM；从其它页面改过设置（rev 变化）才重建
      const s = window.Store.get('settings') || {};
      const rev = Number.isFinite(s.rev) ? s.rev : null;
      if (rev != null && rev === renderedRev) return;
      renderAll();
    },
    /** 每次从其它页面进入设置默认回到首项；仅明确指定（如下载设置）时保留目标分区 */
    onEnter() {
      if (!rootEl) return;
      const target = requestedSection || 'home-nav';
      requestedSection = '';
      if (activeSection !== target) {
        activeSection = target;
        rootEl.querySelectorAll('.settings-nav-item').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.section === target);
        });
        paintPage();
      }
      const mainEl = document.getElementById('main');
      if (mainEl) mainEl.scrollTop = 0;
    },
    onSettingsChanged() { if (rootEl && window.Store.get('view') === 'settings') renderAll(); },
  };
})();
