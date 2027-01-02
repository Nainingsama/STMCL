'use strict';
/**
 * 应用入口：路由（淡出→淡入+上浮）、初始化、事件接线、日志抽屉。
 */
(function () {
  const { h } = window.Dom;
  const Pages = window.Pages;

  // ------------------------------------------------------------ 更新任务（单例 + 持久进度卡）
  let updateJob = null;
  // 后台自动下载状态（主进程推送），顶栏按钮据此显示进度/确认更新
  let updateState = { status: 'idle', version: '', percent: 0, message: '' };

  function syncTopbarUpdate() {
    const btn = document.getElementById('topbarUpdateBtn');
    if (!btn) return;
    if (!updateState.version || updateState.status === 'idle' || updateState.status === 'error') {
      btn.hidden = true;
      btn.onclick = null;
      return;
    }
    btn.hidden = false;
    if (updateState.status === 'ready') {
      btn.className = 'topbar-updatebtn ready';
      btn.textContent = '确认更新 v' + updateState.version;
      btn.title = '更新包已下载完成，点击重启安装';
      btn.onclick = () => window.app.confirmUpdateInstall(updateState.version);
    } else {
      btn.className = 'topbar-updatebtn';
      btn.textContent = '更新下载中 ' + Math.round(updateState.percent || 0) + '%';
      btn.title = updateState.message || '正在后台下载更新包';
      btn.onclick = () => window.app.showUpdateProgress();
    }
  }

  function setUpdateProgress(percent, message) {
    if (!updateJob) return;
    if (percent != null) updateJob.percent = Math.max(0, Math.min(100, percent));
    if (message != null) updateJob.message = message;
    const bar = document.getElementById('updBar') || (updateJob.card && updateJob.card.querySelector('.progress-bar'));
    const msg = document.getElementById('updMsg') || (updateJob.card && updateJob.card.querySelector('.upd-card-msg'));
    const pct = document.getElementById('updPct') || (updateJob.card && updateJob.card.querySelector('.upd-card-pct'));
    if (bar) bar.style.width = updateJob.percent + '%';
    if (msg) msg.textContent = updateJob.message || '';
    if (pct) pct.textContent = Math.round(updateJob.percent) + '%';
  }

  async function cancelUpdateDownload() {
    try { await window.smcl.cancelUpdate(); } catch {}
    updateJob = null;
    updateState = { status: 'idle', version: '', percent: 0, message: '' };
    syncTopbarUpdate();
    window.Toast.info('已取消更新下载');
  }

  function ensureUpdateCard() {
    if (updateJob.card && document.body.contains(updateJob.card)) return updateJob.card;
    const close = h('button.iconbtn', {
      title: '收起（后台继续下载）',
      style: { width: '24px', height: '24px' },
      onclick: (e) => { e.stopPropagation(); updateJob.card.remove(); },
    }, '×');
    const card = h('div.task-card.update-card', {
      onclick: () => { if (updateJob) window.app.showUpdateProgress(); },
    },
      h('div.row', { style: { justifyContent: 'space-between' } },
        h('div', { style: { fontWeight: '650', fontSize: '13px' } }, '启动器更新 ' + updateJob.version),
        close,
      ),
      h('div.progress', { style: { marginTop: '8px' } }, h('div.progress-bar', { style: { width: updateJob.percent + '%' } })),
      h('div.progress-meta', null,
        h('span.upd-card-msg', null, updateJob.message || '准备下载…'),
        h('span.upd-card-pct', null, Math.round(updateJob.percent) + '%'),
      ),
    );
    updateJob.card = card;
    document.body.append(card);
    return card;
  }

  async function startUpdate(r) {
    if (updateJob && updateJob.running) {
      window.app.showUpdateProgress();
      return;
    }
    updateJob = { running: true, version: r.version, asset: r.asset, percent: 0, message: '准备下载…', card: null };
    ensureUpdateCard();
    try {
      await window.smcl.installUpdate(r.asset);
      updateJob.running = false;
      setUpdateProgress(100, '校验完成，即将重启换装…');
      window.Toast.success('更新包校验完成，即将重启换装…');
    } catch (e) {
      updateJob.running = false;
      if (updateJob.card) updateJob.card.remove();
      window.app.showUpdateFailure(r, e);
    }
  }

  const VIEW_TITLES = {
    home: '首页', versions: '版本管理', download: '下载',
    account: '账户', downloads: '下载任务', domaincontent: '域内容', saves: '存档', settings: '设置',
  };

  // 页面切换动画期间快速连点会排队多个 switchNow，导致两个 view 同时 active
  let navTimer = null;
  let navSeq = 0;
  let pendingView = null;
  // 前进 / 后退历史（首屏固定在首页）
  const navHistory = ['home'];
  let navPos = 0;

  const app = {
    current: 'home',

    async goto(view, opts) {
      opts = opts || {};
      // 兼容旧入口：资源/整合包统一进入下载页对应分类；服务器入口归入当前域内容。
      if (view === 'content') {
        view = 'download';
        if (!opts.category) opts = { ...opts, category: 'mod' };
      } else if (view === 'packs') {
        view = 'download';
        if (!opts.category) opts = { ...opts, category: 'packs' };
      } else if (view === 'servers') {
        const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
        if (domain && !domain.personal) {
          if (window.Pages.domaincontent && window.Pages.domaincontent.setTab) {
            window.Pages.domaincontent.setTab('servers', true);
          }
          view = 'domaincontent';
        } else {
          view = 'home';
        }
      }
      if (!VIEW_TITLES[view]) return;
      const targetCategory = view === 'download' && opts.category ? String(opts.category) : '';
      if (view === pendingView) return;
      if (view === this.current && !pendingView) {
        if (targetCategory && window.Pages.download && window.Pages.download.openCategory) {
          window.Pages.download.openCategory(targetCategory);
          return;
        }
        // 重复点击当前导航：不重新切页，但允许页面做一次受控刷新（如首页重新探测服务器）。
        if (opts.reclick) {
          const page = Pages[view];
          if (page && page.onReclick) page.onReclick();
        }
        return;
      }
      const fromHistory = Boolean(opts.fromHistory);

      // 取消上一次尚未完成的切换，最后一次点击优先
      navSeq++;
      if (navTimer) { clearTimeout(navTimer); navTimer = null; }
      document.querySelectorAll('.view.leaving').forEach((v) => v.classList.remove('leaving'));
      pendingView = view;
      const seq = navSeq;

      const prev = document.querySelector(`.view[data-view="${this.current}"]`);
      const next = document.querySelector(`.view[data-view="${view}"]`);
      if (!next) { pendingView = null; return; }

      document.querySelectorAll('.nav-item').forEach((n) =>
        n.classList.toggle('active', n.dataset.view === view));
      syncTopbarPage(view);

      const switchNow = () => {
        if (seq !== navSeq) return;
        pendingView = null;
        // 保证任何时刻只有一个页面 active
        document.querySelectorAll('.view[data-view]').forEach((v) => v.classList.toggle('active', v === next));
        window.Store.set({ view });
        const entered = this.current !== view;
        const leavingPage = Pages[this.current];
        if (entered && leavingPage && typeof leavingPage.onHide === 'function') {
          try { leavingPage.onHide(); } catch {}
        }
        this.current = view;
        if (!fromHistory && navHistory[navPos] !== view) {
          navHistory.splice(navPos + 1);
          navHistory.push(view);
          navPos = navHistory.length - 1;
          if (navHistory.length > 60) {
            navHistory.splice(0, navHistory.length - 60);
            navPos = navHistory.length - 1;
          }
        }
        syncNavHistory();
        const page = Pages[view];
        // 首次进入渲染，之后只刷新
        if (page && page.render && !next.dataset.rendered) {
          try {
            page.render(next);
            next.dataset.rendered = '1';
          } catch (e) {
            console.error('[init] 页面渲染失败:', e);
            next.innerHTML = '<div class="empty"><div class="empty-icon">⚠</div><div>页面渲染失败：</div><pre style="white-space:pre-wrap;color:#ff8d92">' + String((e && e.stack) || e).replace(/[<>&]/g, '') + '</pre></div>';
          }
        }
        if (page && page.onShow) page.onShow();
        // 只有真正从其它页面进入时才触发“页面进入”动作（如服务器探测）；
        // 程序化 onShow、窗口 focus 都不算。
        if (entered && page && page.onEnter) page.onEnter();
        // 切换页面回到顶部：避免沿用上一页的滚动位置（首页看起来像布局变了）
        const mainEl = document.getElementById('main');
        if (mainEl) mainEl.scrollTop = 0;
      };

      if (targetCategory) window.__pendingDownloadCategory = targetCategory;
      // 立即切页：旧版会等 140ms 退出动画，快速连点会明显发顿。
      // 页面本身已有 viewIn 淡入动画，不需要再等待退出定时器。
      switchNow();
    },

    /** 域切换后重绘当前页，并让其它页面失效，下次进入时按新域重新渲染 */
    reloadView() {
      const next = document.querySelector(`.view[data-view="${this.current}"]`);
      const page = Pages[this.current];
      // 其它页面先清空并取消「已渲染」标记：否则切过去仍是旧域的内容，必须再切一次域才会刷新
      document.querySelectorAll('.view[data-view]').forEach((view) => {
        if (view.dataset.view === this.current) return;
        if (!view.dataset.rendered) return;
        window.Dom.clear(view);
        delete view.dataset.rendered;
      });
      if (!next || !page || !page.render) return;
      window.Dom.clear(next);
      try {
        page.render(next);
        if (page.onShow) page.onShow();
      } catch (e) {
        console.error('[domain] 页面重绘失败:', e);
      }
    },

    async refreshInstalled(silent) {
      // 防重入并合并并发刷新：删除大实例时目录监听会同时触发刷新，直接丢弃后来的请求
      // 会让 Store 停留在删除前的旧列表；改为记录“还有一次刷新”，等当前刷新结束后再抓取最新列表。
      if (window.__refreshingInstalled) {
        window.__refreshInstalledAgain = true;
        if (!silent) window.__refreshInstalledAgainVisible = true;
        try { return await (window.__refreshInstalledPromise || Promise.resolve()); } catch { return; }
      }
      window.__refreshingInstalled = true;
      window.__refreshInstalledAgain = false;
      window.__refreshInstalledAgainVisible = false;
      const run = (async () => {
        let showNext = !silent;
        try {
          for (;;) {
            window.__refreshInstalledAgain = false;
            const visible = showNext || Boolean(window.__refreshInstalledAgainVisible);
            window.__refreshInstalledAgainVisible = false;
            if (window.Pages && window.Pages.versions && window.Pages.versions.invalidateDetailCache) window.Pages.versions.invalidateDetailCache();
            try {
              const list = await window.smcl.installed();
              window.Store.set({ installed: list });
              try { localStorage.setItem('swustmcl.installed.cache', JSON.stringify(list)); } catch {}
              // 体积后台补齐（30 秒节流，避免频繁全盘扫描）
              if (!window.__sizesAt || Date.now() - window.__sizesAt > 30000) {
                window.__sizesAt = Date.now();
                window.smcl.sizes().catch(() => {});
              }
              const page = Pages[this.current];
              if (visible && page && page.onShow) page.onShow();
            } catch {}
            if (!window.__refreshInstalledAgain) break;
            showNext = Boolean(window.__refreshInstalledAgainVisible);
          }
        } finally {
          window.__refreshingInstalled = false;
          window.__refreshInstalledPromise = null;
        }
      })();
      window.__refreshInstalledPromise = run;
      return run;
    },

    updateAccountCard() {
      const acc = window.Store.get('account');
      const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
      const domainRoot = (window.DomainContext && window.DomainContext.authRoot) ? window.DomainContext.authRoot() : '';
      const normalizeRoot = (value) => String(value || '').replace(/\/+$/, '');
      const clearSidebarAvatar = () => {
        const av = document.getElementById('sidebarAvatar');
        if (!av) return;
        const ctx = av.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, av.width, av.height);
      };
      const setAccountTip = (text) => {
        const card = document.getElementById('accountCard');
        if (!card) return;
        card.dataset.tip = text;
        card.setAttribute('aria-label', text);
      };
      if (domain && !domain.personal) {
        if (!acc || acc.mode !== 'authlib' || normalizeRoot(acc.root) !== domainRoot) {
          document.getElementById('accountName').textContent = '未登录域账号';
          document.getElementById('accountMode').textContent = domain.name;
          document.getElementById('accountMode').title = domain.name;
          setAccountTip('未登录域账号');
          clearSidebarAvatar();
          return;
        }
      }
      if (!acc) {
        document.getElementById('accountName').textContent = '未登录';
        document.getElementById('accountMode').textContent = domain && !domain.personal ? domain.name : '点击登录';
        document.getElementById('accountMode').title = '';
        setAccountTip('未登录');
        clearSidebarAvatar();
        return;
      }
      document.getElementById('accountName').textContent = acc.name;
      setAccountTip(acc.name || '账户');
      const modeLabel = acc.mode === 'msa' ? '正版' : acc.mode === 'authlib' ? ((window.Store.get('settings') || {}).authlibNames || {})[acc.root] || acc.serverName || '皮肤站' : '离线';
      document.getElementById('accountMode').textContent = domain && !domain.personal ? domain.name : modeLabel;
      document.getElementById('accountMode').title = domain && !domain.personal ? domain.name : '';
      window.smcl.getAvatar(acc.uuid, acc.name).then((r) => {
        if (r && r.dataUrl) {
          window.SkinView.drawHead3D(document.getElementById('sidebarAvatar'), r.dataUrl).catch(() => {});
        } else {
          // 皮肤尚未下载完成：稍后自动重试一次
          setTimeout(() => window.app.updateAccountCard(), 4000);
        }
      }).catch(() => {});
    },

    installLauncherUpdate(info) {
      this.showUpdateModal(info);
    },

    showUpdateProgress() {
      if (!updateJob) {
        updateJob = {
          running: updateState.status === 'downloading',
          version: updateState.version || '',
          asset: null,
          percent: updateState.percent || 0,
          message: updateState.message || '准备下载…',
          card: null,
        };
      }
      const modalRef = window.Modal.open({
        title: '启动器更新 ' + (updateJob ? updateJob.version : updateState.version),
        body: (el) => el.append(
          h('div.col', { style: { gap: '10px', padding: '16px 0' } },
            h('div.progress', null, h('div.progress-bar#updBar', { style: { width: (updateJob ? updateJob.percent : updateState.percent) + '%' } })),
            h('div.progress-meta', null,
              h('span#updMsg', null, (updateJob && updateJob.message) || updateState.message || '准备下载…'),
              h('span#updPct', null, Math.round(updateJob ? updateJob.percent : updateState.percent) + '%'),
            ),
          ),
        ),
        footer: [
          h('button.btn.btn-ghost', {
            title: '隐藏更新窗口，在后台继续下载',
            onclick: () => {
              modalRef.close(false);
              window.Toast.info('已转入后台下载');
            },
          }, '后台下载'),
          h('button.btn.btn-danger.pressable', {
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              e.currentTarget.textContent = '正在取消…';
              await cancelUpdateDownload();
              modalRef.close(false);
            },
          }, '取消'),
        ],
      });
      setTimeout(() => {
        const percent = updateJob ? updateJob.percent : updateState.percent;
        const message = (updateJob && updateJob.message) || updateState.message;
        setUpdateProgress(percent, message);
      }, 30);
    },

    showUpdateModal(r) {
      if (updateJob && updateJob.running) { this.showUpdateProgress(); return; }
      const ready = updateState.status === 'ready' && updateState.version === r.version;
      const downloading = updateState.status === 'downloading' && updateState.version === r.version;
      let modalRef = null;
      let downloadBtn = null;
      let laterBtn = null;
      let cancelBtn = null;
      let backgroundBtn = null;
      let downloadStarted = false;
      const showCancelOnly = () => {
        if (laterBtn) laterBtn.style.display = 'none';
        if (downloadBtn) downloadBtn.style.display = 'none';
        if (backgroundBtn) backgroundBtn.style.display = '';
        if (cancelBtn) cancelBtn.style.display = '';
      };
      modalRef = window.Modal.open({
        title: `启动器更新 ${r.version}`,
        body: (el) => {
          const nodes = [
            h('div.row', null,
              h('span.badge.badge-green', null, `v${r.current} → v${r.version}`),
              r.asset ? h('span.faint', null, `${(r.asset.size / 1048576).toFixed(1)} MB · SHA-256 校验`) : null,
            ),
            h('div.changelog.mt-12', null, r.notes || '（无更新日志）'),
          ];
          if (ready) {
            nodes.push(h('div.muted.mt-12', null, '更新包已在后台下载并校验完成，确认后会重启安装。'));
          } else if (downloading) {
            nodes.push(h('div.muted.mt-12', null, `正在后台下载：${Math.round(updateState.percent || 0)}%`));
          }
          if (!r.asset) {
            nodes.push(h('div.muted.mt-12', null, '皮肤站还没有提供可自动安装的更新包，请前往皮肤站手动下载。'));
          }
          // 手动安装包只在下载失败时作为兜底，不干扰正常的一键更新流程
          el.append(...nodes.filter(Boolean));
        },
        footer: [
          backgroundBtn = h('button.btn.btn-ghost', {
            style: { display: downloading ? '' : 'none' },
            title: '隐藏更新窗口，在后台继续下载',
            onclick: () => {
              modalRef.close(false);
              window.Toast.info('已转入后台下载');
            },
          }, '后台下载'),
          laterBtn = h('button.btn.pressable', {
            style: { display: downloading ? 'none' : '' },
            onclick: () => modalRef.close(false),
          }, '稍后'),
          cancelBtn = h('button.btn.btn-danger.pressable', {
            style: { display: downloading ? '' : 'none' },
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              e.currentTarget.textContent = '正在取消…';
              await cancelUpdateDownload();
              modalRef.close(false);
            },
          }, '取消'),
          r.asset
            ? ready
              ? h('button.btn.btn-primary.pressable', { onclick: () => window.app.confirmUpdateInstall(r.version) }, '重启并安装')
              : downloading
                ? null
                : (downloadBtn = h('button.btn.btn-primary.pressable', {
                    onclick: async () => {
                      if (downloadStarted) return;
                      downloadStarted = true;
                      showCancelOnly();
                      const body = modalRef.bodyEl;
                      updateJob = { running: true, version: r.version, asset: r.asset, percent: 0, message: '准备下载…', card: null };
                      window.Dom.clear(body).append(
                        h('div.col', { style: { gap: '10px', padding: '20px 0' } },
                          h('div.progress', null, h('div.progress-bar#updBar', { style: { width: '0%' } })),
                          h('div.progress-meta', null, h('span#updMsg', null, '准备下载…'), h('span#updPct', null, '0%')),
                        ),
                      );
                      try {
                        await window.smcl.prepareUpdate({ version: r.version, asset: r.asset, notes: r.notes });
                        setUpdateProgress(100, '下载完成，准备重启换装…');
                        await window.smcl.applyUpdate();
                        window.Toast.success('更新包校验完成，即将重启换装…');
                      } catch (e) {
                        updateJob = null;
                        modalRef.close(false);
                        const msg = String((e && e.message) || e);
                        if (/已取消更新下载/.test(msg)) return;
                        window.app.showUpdateFailure(r, e);
                      }
                    },
                  }, '下载并安装'))
            : h('button.btn.btn-primary.pressable', { onclick: () => window.smcl.openUrl(r.htmlUrl || 'https://www.swustmc.com/').catch(() => {}) }, '前往下载'),
        ].filter(Boolean),
      });
    },

    /** 自动/手动更新失败：统一给皮肤站手动下载兜底 */
    showUpdateFailure(r, e) {
      const msg = String((e && e.message) || e)
        .replace(/^Error invoking remote method '[^']+': Error: /, '')
        .replace(/^Error: /, '');
      const assetUrl = r.asset && r.asset.url;
      const manual = Array.isArray(r.manual) ? r.manual : [];
      const fallback = (manual.find((item) => item.kind === 'setup') || manual[0] || {}).url || assetUrl || r.htmlUrl;
      window.Modal.confirm({
        title: '更新包下载失败',
        message: msg,
        detail: '可以前往皮肤站手动下载安装包，下载完直接安装/覆盖即可。',
        okText: '打开下载页',
      }).then(async (ok) => {
        if (!ok) return;
        for (const u of [...manual.map((item) => item.url), assetUrl, r.htmlUrl, fallback].filter(Boolean)) {
          try { await window.smcl.openUrl(u); return; } catch {}
        }
        window.Toast.error('无法打开浏览器，请手动访问 ' + (fallback || r.htmlUrl || '皮肤站'));
      });
    },

    async confirmUpdateInstall(version) {
      const ok = await window.Modal.confirm({
        title: '安装启动器更新',
        message: `重启并安装 v${version}？`,
        detail: '启动器会关闭并自动完成替换；账号、实例和配置都会保留。',
        okText: '重启并安装',
      });
      if (!ok) return;
      try {
        await window.smcl.applyUpdate();
      } catch (e) {
        window.Toast.error('安装失败：' + String((e && e.message) || e));
      }
    },
  };

  /** 按设置显示/隐藏侧边栏导航项（首页与设置始终保留） */
  function applyNavVisibility(settings) {
    const s = settings || window.Store.get('settings') || {};
    const hidden = Array.isArray(s.hiddenNavViews) ? s.hiddenNavViews : [];
    document.querySelectorAll('#nav .nav-item[data-view]').forEach((btn) => {
      const view = btn.dataset.view;
      if (view === 'home' || view === 'settings') { btn.style.display = ''; return; }
      btn.style.display = hidden.includes(view) ? 'none' : '';
    });
  }
  app.applyNavVisibility = applyNavVisibility;

  /** 顶栏：当前页图标 + 名称 */
  function syncTopbarPage(view) {
    const nameEl = document.getElementById('topbarViewName');
    if (nameEl) nameEl.textContent = VIEW_TITLES[view] || '';
    const iconBox = document.getElementById('topbarViewIcon');
    if (!iconBox) return;
    window.Dom.clear(iconBox);
    const svg = document.querySelector(`.nav-item[data-view="${view}"] .nav-icon svg`);
    if (svg) iconBox.append(svg.cloneNode(true));
    else iconBox.textContent = '✦';
  }

  function syncNavHistory() {
    const back = document.getElementById('navBack');
    const forward = document.getElementById('navForward');
    if (back) back.disabled = navPos <= 0;
    if (forward) forward.disabled = navPos >= navHistory.length - 1;
  }

  async function goBack() {
    if (navPos <= 0) return;
    navPos -= 1;
    syncNavHistory();
    await app.goto(navHistory[navPos], { fromHistory: true });
  }

  async function goForward() {
    if (navPos >= navHistory.length - 1) return;
    navPos += 1;
    syncNavHistory();
    await app.goto(navHistory[navPos], { fromHistory: true });
  }

  /** 导出诊断日志（启动器日志 + 崩溃记录 + 最近实例日志） */
  window.exportDiagnostics = async () => {
    if (window.AppBusy) window.AppBusy.start('export-logs');
    try {
      let taskHistory = '';
      try { taskHistory = localStorage.getItem('swustmcl.taskHistory') || ''; } catch {}
      const r = await window.smcl.exportLogs({ taskHistory });
      if (r && r.ok) window.Toast.success('诊断日志已导出：' + r.file, 6500);
    } catch (e) {
      window.Toast.error(String(e.message || e).replace(/^Error: /, ''));
    } finally {
      if (window.AppBusy) window.AppBusy.end('export-logs');
    }
  };

  // ------------------------------------------------------------ 初始化
  async function init() {
    // 状态
    const state = await window.smcl.state();
    window.Store.set({
      settings: state.settings,
      account: state.account,
      dirs: state.dirs,
      version: state.version || '',
      gameRunning: state.gameRunning,
      latestRelease: state.latestRelease,
      sysMemory: state.sysMemory || 0,
      taskMap: state.taskMap || {},
      cfReady: state.cfReady || false,
    });

    // 上次检测到的 Java 列表：先展示缓存，后台检测完成后再刷新，避免每次都要重新检测。
    try {
      const cachedJavaList = JSON.parse(localStorage.getItem('swustmcl.javaList') || '[]');
      if (Array.isArray(cachedJavaList) && cachedJavaList.length) window.Store.set({ javaList: cachedJavaList });
    } catch {}
    window.Store.on('javaList', (list) => {
      try { localStorage.setItem('swustmcl.javaList', JSON.stringify(Array.isArray(list) ? list : [])); } catch {}
    });

    // 实例列表冷启动缓存：先渲染上次结果，后台扫描完成后再刷新，避免首页版本下拉空白/等待磁盘。
    try {
      const cachedInstalled = JSON.parse(localStorage.getItem('swustmcl.installed.cache') || '[]');
      if (Array.isArray(cachedInstalled) && cachedInstalled.length) {
        window.Store.set({ installed: cachedInstalled });
      }
    } catch {}

    // 主题先行，避免闪白。Theme 会按当前实际壁纸（含内置预设）异步取色。
    window.Theme.applyAll(state.settings, null);

    // 极简模式全局外观：只要开启极简模式，未开启「极简模式显示壁纸」时
    // 所有页面/窗口都隐藏壁纸（由 Set 写入全局 body class，离开首页也不回退）。
    const applyMinimalModeClasses = (settings) => {
      const st = settings || window.Store.get('settings') || {};
      const minimal = st.homeMode === 'minimal';
      const minimalStyle = st.homeMinimalStyle === 'classic' ? 'classic' : st.homeMinimalStyle === 'panel' ? 'panel' : 'floating';
      document.body.classList.toggle('home-minimal-active', minimal);
      document.body.classList.toggle('home-minimal-style-classic', minimal && minimalStyle === 'classic');
      document.body.classList.toggle('home-minimal-style-floating', minimal && minimalStyle === 'floating');
      document.body.classList.toggle('home-minimal-style-panel', minimal && minimalStyle === 'panel');
      document.body.classList.toggle('home-minimal-wallpaper', minimal && st.homeMinimalWallpaper === true);
    };
    applyMinimalModeClasses(state.settings);
    window.Store.on('settings', (next) => applyMinimalModeClasses(next));

    // 域上下文（个人域 / 站点型域）：先同步账号，再渲染首页
    try {
      if (window.DomainContext) await window.DomainContext.init();
    } catch (e) {
      console.error('[domain] 初始化失败:', e);
    }

    // 渲染首页
    Pages.home.render(document.querySelector('.view[data-view="home"]'));

    // 首帧画完再通知主进程显示窗口，避免启动瞬间白屏
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try { document.getElementById('bootSplash')?.remove(); } catch {}
      try { window.smcl.uiReady && window.smcl.uiReady(); } catch {}
      // 启动时已在站点型域且没有对应账号：直接进入登录界面
      if (window.DomainContext && window.DomainContext.needsLogin && window.DomainContext.needsLogin()) {
        window.DomainContext.promptLogin().catch(() => {});
      }
    }));

    // 首帧显示后再做后台扫描，避免实例/Java/体积扫描抢占启动关键路径。
    setTimeout(() => {
      window.app.refreshInstalled();
    }, 1500);
    setTimeout(() => {
      window.smcl.detectJava().then((l) => window.Store.set({ javaList: l })).catch(() => {});
      window.smcl.sizes().catch(() => {});
    }, 4500);
    // 启动完成后后台预热默认热门搜索缓存，进入资源页时可以直接命中。
    setTimeout(() => {
      try { if (window.smcl.contentPrefetch) window.smcl.contentPrefetch().catch(() => {}); } catch {}
    }, 5000);

    // 物理内存（用于内存滑块上限）
    try {
      const mem = await new Promise((resolve) => {
        // os.totalmem 没暴露给渲染层，从 state 里补——主进程 app:state 返回
        resolve(window.Store.state.sysMemory);
      });
      if (mem) document.documentElement.style.setProperty('--sys-mem', fmtMem(mem));
    } catch {}

    window.app.updateAccountCard();

    // ---------- 窗口控制 ----------
    const btnMax = document.getElementById('btnMax');
    const MAXIMIZE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
    const RESTORE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="3.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M3.5 3.5V2.7A1.2 1.2 0 0 1 4.7 1.5h2.6a1.2 1.2 0 0 1 1.2 1.2v2.6a1.2 1.2 0 0 1-1.2 1.2h-.8" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
    const syncMaxButton = (maximized) => {
      if (!btnMax) return;
      const max = Boolean(maximized);
      btnMax.innerHTML = max ? RESTORE_SVG : MAXIMIZE_SVG;
      btnMax.title = max ? '还原' : '最大化';
      btnMax.setAttribute('aria-label', max ? '还原' : '最大化');
      btnMax.dataset.maximized = max ? '1' : '0';
    };
    document.getElementById('btnMin').onclick = () => window.smcl.win.minimize();
    if (btnMax) btnMax.onclick = () => window.smcl.win.maximize();
    document.getElementById('btnClose').onclick = () => window.smcl.win.close();
    if (typeof window.smcl.win.onMaximized === 'function') window.smcl.win.onMaximized(syncMaxButton);
    if (typeof window.smcl.win.isMaximized === 'function') {
      Promise.resolve(window.smcl.win.isMaximized()).then(syncMaxButton).catch(() => {});
    }

    // ---------- 导航 ----------
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => window.app.goto(btn.dataset.view, { reclick: true }));
    });
    document.getElementById('accountCard').addEventListener('click', () => window.app.goto('account'));
    document.getElementById('navBack').addEventListener('click', goBack);
    document.getElementById('navForward').addEventListener('click', goForward);
    applyNavVisibility(window.Store.get('settings'));
    syncTopbarPage(window.app.current);
    syncNavHistory();
    // 默认启动页：设置页可指定启动后进入的页面（跳过被隐藏的页面）
    const bootSettings = window.Store.get('settings') || {};
    const bootView = String(bootSettings.startView || 'home');
    const bootHidden = Array.isArray(bootSettings.hiddenNavViews) ? bootSettings.hiddenNavViews : [];
    if (bootView !== 'home' && bootView !== 'settings' && !bootHidden.includes(bootView) && VIEW_TITLES[bootView]) {
      const target = document.querySelector(`.view[data-view="${bootView}"]`);
      if (target) {
        window.app.goto(bootView);
        navHistory.length = 0;
        navHistory.push(bootView);
        navPos = 0;
        syncNavHistory();
      }
    }
    document.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    });

    // ---------- 日志抽屉 ----------

    // ---------- 事件：设置变更 ----------
    window.smcl.onSettingsChanged((s) => {
      const cur = window.Store.get('settings');
      if (
        cur && s &&
        Number.isFinite(s.rev) && Number.isFinite(cur.rev) &&
        s.rev < cur.rev
      ) return; // 丢弃迟到的旧 settings 事件
      window.Store.set({ settings: s });
      applyMinimalModeClasses(window.Store.get('settings') || s);
      applyNavVisibility(window.Store.get('settings') || s);
      window.Theme.applyAll(window.Store.get('settings') || s, window.Store.get('wallpaperTheme'));
    });

    // ---------- 全局下载任务卡（类似 PCL 的悬浮进度） ----------
    // 忙状态：导入/下载/导出期间统一显示「后台工作」光标，避免停在手型/链接选择上
    const busyKeys = new Set();
    window.AppBusy = {
      start(key) {
        busyKeys.add(String(key || 'busy'));
        document.body.classList.add('app-busy');
      },
      end(key) {
        busyKeys.delete(String(key || 'busy'));
        if (!busyKeys.size) document.body.classList.remove('app-busy');
      },
      clear() {
        busyKeys.clear();
        document.body.classList.remove('app-busy');
      },
    };

    const TaskCard = {
      cancelKey: '',
      key: '',
      show(name, cancelKey) {
        const c = document.getElementById('taskCard');
        this.cancelKey = cancelKey || '';
        this.key = 'task:' + name;
        window.AppBusy.start(this.key);
        const cb = document.getElementById('taskCancel');
        if (cb) {
          cb.hidden = !this.cancelKey;
          cb.disabled = false;
          cb.textContent = '取消';
          cb.onclick = async (e) => {
            e.stopPropagation();
            if (cb.disabled) return;
            cb.disabled = true;
            cb.textContent = '取消中…';
            try { await window.smcl.cancelTask(this.cancelKey); window.Toast.info('正在取消…'); } catch (err) { window.Toast.error(String(err.message || err)); cb.disabled = false; cb.textContent = '取消'; }
          };
        }
        if (!c) return;
        c.hidden = false;
        c.classList.remove('hide', 'done', 'fail');
        document.getElementById('taskName').textContent = name;
      },
      update(p) {
        if (p && p.cancelKey && p.cancelKey !== this.cancelKey) this.show(document.getElementById('taskName').textContent, p.cancelKey);
        const c = document.getElementById('taskCard');
        if (!c || c.hidden) return;
        const bar = document.getElementById('taskBar');
        const msg = document.getElementById('taskMsg');
        const pct = document.getElementById('taskPct');
        if (bar) bar.style.width = (p.percent || 0) + '%';
        if (msg) msg.textContent = p.message || '';
        if (pct) {
          const n = Number(p.percent);
          pct.textContent = p.percent != null && Number.isFinite(n)
            ? `${Number.isInteger(n) ? n : n.toFixed(2)}%`
            : '';
        }
      },
      finish(ok, text, name) {
        const key = name ? 'task:' + name : this.key;
        if (key) window.AppBusy.end(key);
        if (!name || this.key === key) this.key = '';
        const cb = document.getElementById('taskCancel');
        if (cb) cb.hidden = true;
        const c = document.getElementById('taskCard');
        if (!c || c.hidden) return;
        c.classList.add(ok ? 'done' : 'fail');
        document.getElementById('taskName').textContent = text || (ok ? '任务完成' : '任务失败');
        const msgEl = document.getElementById('taskMsg');
        if (msgEl) msgEl.textContent = text || (ok ? '任务完成' : '任务失败');
        document.getElementById('taskBar').style.width = '100%';
        const cancelled = !ok && /取消/.test(String(text || ''));
        setTimeout(() => { c.hidden = true; }, cancelled ? 700 : ok ? 2600 : 4200);
      },
    };
    window.TaskCard = TaskCard;

    // ---------- 任务系统（下载页数据源）+ 右下角任务卡 ----------
    const TASK_HISTORY_KEY = 'swustmcl.taskHistory';
    const pushTaskHistory = (t) => {
      try {
        const hist = JSON.parse(localStorage.getItem(TASK_HISTORY_KEY) || '[]');
        const rec = { name: t.name, source: t.source, status: t.status, start: t.start, end: t.end, message: t.message, percent: t.percent };
        const next = [rec, ...hist.filter((x) => !(x.name === rec.name && x.start === rec.start))].slice(0, 100);
        localStorage.setItem(TASK_HISTORY_KEY, JSON.stringify(next));
      } catch {}
    };
    const Tasks = {
      /** 新一次尝试开始：强制换新 start，避免沿用上一次（甚至半小时前）的任务计时 */
      begin(name, source) {
        const map = window.Store.get('taskMap') || {};
        map[name] = { name, source: source || '本地', status: 'running', start: Date.now() };
        window.Store.set({ taskMap: { ...map } });
      },
      update(name, source, p) {
        const map = window.Store.get('taskMap') || {};
        const prev = map[name];
        // 已结束任务的迟到进度（安装器日志、队列残余）直接忽略，避免卡片重新弹出/取消键复活
        if (prev && prev.status !== 'running' && prev.end && Date.now() - prev.end < 5000) return false;
        // 失败/取消后重试：换一条新任务（新的 start），否则历史记录会被旧记录覆盖
        const t = prev && prev.status === 'running'
          ? prev
          : (prev && (prev.status === 'failed' || prev.status === 'cancelled')
            ? { name, source: source || prev.source || '本地', status: 'running', start: Date.now() }
            : (prev || { name, source: source || '本地', status: 'running', start: Date.now() }));
        if (p.cancelKey) t.cancelKey = p.cancelKey;
        t.percent = p.percent != null ? p.percent : t.percent;
        t.message = p.message || t.message;
        if (p.stage === 'done' || (p.percent != null && p.percent >= 100)) {
          if (t.status !== 'done') { t.status = 'done'; t.end = Date.now(); pushTaskHistory(t); }
        }
        map[name] = t;
        window.Store.set({ taskMap: { ...map } });
        return true;
      },
      fail(name, msg, source) {
        const map = window.Store.get('taskMap') || {};
        const prev = map[name];
        // 同一次失败事件重复到达时不重复记历史
        if (prev && (prev.status === 'failed' || prev.status === 'cancelled') && prev.end && Date.now() - prev.end < 3000) return;
        // 首次进度事件就是失败时 map 里还没有任务；重试失败时也不能复用旧记录，必须补建/新建
        const t = prev && prev.status === 'running'
          ? prev
          : { name, source: source || (prev && prev.source) || '本地', status: 'running', start: Date.now(), percent: 0 };
        t.status = msg === '已取消' ? 'cancelled' : 'failed';
        t.message = msg || t.message;
        t.end = Date.now();
        pushTaskHistory(t);
        map[name] = t;
        window.Store.set({ taskMap: { ...map } });
      },
    };
    window.Tasks = Tasks;
    const taskFrom = (nameFn, srcFn) => (p) => {
      const name = typeof nameFn === 'function' ? nameFn(p) : nameFn;
      const source = typeof srcFn === 'function' ? srcFn(p) : (srcFn || '本地');
      // 导入整合包时由页面里的 PCL 风格进度弹窗展示；弹窗切到后台后才显示右下角任务卡
      const modalOwnsPack = p && p.cancelKey === 'modpack' && window.__packImportModalOpen;
      if (p.stage === 'failed' || p.stage === 'cancelled') {
        const cancelled = p.stage === 'cancelled';
        Tasks.fail(name, cancelled ? '已取消' : (p.message || '失败'), source);
        if (!modalOwnsPack) TaskCard.finish(false, cancelled ? '已取消' : '导入失败', name);
        return;
      }
      if (!Tasks.update(name, source, p)) return; // 已结束任务的迟到进度
      if (modalOwnsPack) return;
      TaskCard.show(name);
      TaskCard.update(p);
      if (p.stage === 'done' || (p.percent != null && p.percent >= 100)) TaskCard.finish(true, name + ' 完成', name);
    };

    // ---------- 事件：安装进度 ----------
    window.smcl.onInstall(taskFrom((p) => '安装 ' + (p.id || ''), () => 'Minecraft'));
    window.smcl.onInstall((p) => {
      const prog = window.Store.get('installProgress') || {};
      prog[p.id] = p;
      window.Store.set({ installProgress: { ...prog } });
      Pages.download.onProgress && Pages.download.onProgress(p);
      Pages.versions.onProgress && Pages.versions.onProgress(p);
    });
    window.smcl.onLoader((p) => { Pages.download.onProgress && Pages.download.onProgress(p); });
    window.smcl.onLoader(taskFrom((p) => '安装加载器 ' + (p.loader || ''), () => 'Minecraft'));
    window.smcl.onJavaProgress(taskFrom((p) => '下载 Java ' + (p.major || '')));
    window.smcl.onPack((p) => { Pages.packs.onProgress && Pages.packs.onProgress(p); });
    window.smcl.onPack(taskFrom((p) => '导入整合包 ' + (p.name || ''), () => '本地'));
    window.smcl.onContentProgress(taskFrom((p) => '下载资源 ' + String((p && p.projectId) || '').slice(0, 8), (p) => (p && p.source === 'curseforge' ? 'CurseForge' : 'Modrinth')));
    window.smcl.onSavesProgress((p) => Pages.saves.onProgress && Pages.saves.onProgress(p));

    // ---------- 事件：版本体积 ----------
    // 体积是开机后台扫描逐条推送的：页面没渲染时到达的事件先落缓存，
    // 之后渲染实例卡直接从缓存取值（否则后渲染的行徽章永远停在「…」）
    if (window.smcl.onVersionSize) {
      window.smcl.onVersionSize((p) => {
        window.__sizeCache = window.__sizeCache || {};
        window.__sizeCache[`${p.dir}|${p.id}`] = p.size;
        Pages.versions.onSize && Pages.versions.onSize(p);
      });
    }

    // ---------- 事件：游戏 ----------
    // 顶栏运行状态指示（支持多开：记录每个运行中的游戏进程）
    const runningGames = []; // { id, pid }
    const syncTopbarStatus = () => {
      const n = runningGames.length;
      const wrap = document.getElementById('topbarStatus');
      if (!wrap) return;
      wrap.hidden = false;
      const dot = document.getElementById('topbarDot');
      if (dot) {
        dot.style.background = '';
        dot.classList.toggle('running', n > 0);
      }
      const installed = window.Store.state.installed || [];
      const names = runningGames.map((g) => {
        const v = installed.find((x) => x.id === g.id && (!g.dir || x.dir === g.dir));
        return v ? (v.displayName || v.id) : g.id;
      });
      document.getElementById('topbarStatusText').textContent = n ? names.join('、') : '没有运行中的实例';
      document.getElementById('topbarStopBtn').hidden = !n;
      window.Store.set({ gameRunning: n > 0, runningGames: runningGames.slice() });
    };
    const dropRunning = (pid) => {
      const i = pid ? runningGames.findIndex((g) => g.pid === pid) : 0;
      if (i >= 0 && i < runningGames.length) runningGames.splice(i, 1);
    };
    syncTopbarStatus();
    window.Store.on('gameRunning', syncTopbarStatus);
    window.smcl.onGameStarted((p) => {
      runningGames.push({ id: (p && p.id) || '?', pid: (p && p.pid) || 0 });
      syncTopbarStatus();
    });
    window.smcl.onGameExit((payload = {}) => {
      const { pid, code, manual, errorNotified } = payload;
      dropRunning(pid);
      syncTopbarStatus();
      const failed = !manual && !errorNotified && (code === null || code === undefined || Number(code) !== 0);
      if (failed && window.CrashReport && typeof window.CrashReport.handleExit === 'function') {
        Promise.resolve(window.CrashReport.handleExit(payload)).catch(() => {});
        return;
      }
      if (errorNotified) return;
      if (code && !manual) window.Toast.warn(`游戏已退出（代码 ${code}）—— 可在「版本管理 → 实例 → 日志」查看原因`, 6000);
      else if (manual) window.Toast.info('游戏已退出');
      else window.Toast.info(`游戏已退出（代码 ${code ?? '-'}）`);
    });
    // 关闭启动器询问（主题化弹窗）
    let closePromptOpen = false;
    window.smcl.onClosePrompt(() => {
      if (closePromptOpen) return;
      closePromptOpen = true;
      const remember = h('input', { type: 'checkbox', style: { width: '15px', height: '15px', accentColor: 'var(--accent)' } });
      const m = window.Modal.open({
        title: '关闭启动器',
        dismissible: false, // 必须明确选择，避免误触把状态卡死
        body: (el) => el.append(
          h('div', { style: { fontSize: '13.5px', lineHeight: '1.65' } }, '要隐藏到系统托盘，还是直接退出？'),
          h('div.faint', { style: { marginTop: '6px' } }, '已启动的游戏窗口不会被关闭。'),
          h('label.row', { style: { marginTop: '14px', gap: '8px', cursor: 'pointer', fontSize: '12.5px' } },
            remember,
            h('span', null, '记住本次选择（以后不再提示，可在设置里修改）'),
          ),
        ),
        footer: [
          h('button.btn', { onclick: () => choose('cancel') }, '取消'),
          h('button.btn', { onclick: () => choose('minimize') }, '最小化到托盘'),
          h('button.btn.btn-primary', { onclick: () => choose('close') }, '直接退出'),
        ],
      });
      // 无论通过按钮、Esc 还是窗口关闭而消失，都要复位，否则后续点 X 既不出弹窗也关不掉
      m.then(() => { closePromptOpen = false; });
      function choose(action) {
        const r = remember.checked;
        closePromptOpen = false;
        m.close(null);
        window.smcl.closeChoice({ action, remember: r }).catch(() => {});
      }
    });
    window.smcl.onGameError((payload = {}) => {
      const { message, pid, manual } = payload;
      dropRunning(pid);
      syncTopbarStatus();
      if (manual) return;
      if (window.CrashReport && typeof window.CrashReport.handleGameError === 'function') {
        Promise.resolve(window.CrashReport.handleGameError(payload)).catch(() => {});
      } else {
        window.Toast.error(`游戏进程错误：${message}`);
      }
    });
    document.getElementById('topbarStopBtn').addEventListener('click', async (e) => {
      if (runningGames.length <= 1) {
        try { await window.smcl.kill(runningGames[0] && runningGames[0].pid); } catch (err) { window.Toast.error(err.message); }
        return;
      }
      // 多开：列出每个窗口，选择结束哪一个
      const panel = h('div.float-panel.menu-panel');
      const close = () => { panel.remove(); document.removeEventListener('mousedown', onDoc, true); };
      const onDoc = (ev) => { if (!panel.contains(ev.target)) close(); };
      panel.append(h('div', { style: { padding: '6px 10px', fontSize: '12px', color: 'var(--text-dim)' } }, '结束哪一个游戏？'));
      for (const [i, g] of runningGames.entries()) {
        panel.append(h('button.menu-item', {
          onclick: async () => { close(); try { await window.smcl.kill(g.pid); } catch (err) { window.Toast.error(err.message); } },
        }, `结束 ${g.id} #${i + 1}`));
      }
      panel.append(h('button.menu-item.danger', {
        onclick: async () => { close(); try { await window.smcl.kill(); } catch (err) { window.Toast.error(err.message); } },
      }, '全部结束'));
      document.body.append(panel);
      const r = e.currentTarget.getBoundingClientRect();
      const pw = panel.offsetWidth || 190;
      panel.style.left = Math.max(8, Math.min(r.right - pw, window.innerWidth - pw - 12)) + 'px';
      panel.style.top = (r.bottom + 6) + 'px';
      setTimeout(() => document.addEventListener('mousedown', onDoc, true), 0);
    });

    // ---------- 事件：新版本 ----------
    window.smcl.onNewRelease(({ version, gotoInstall }) => {
      window.Store.set({ newReleaseInfo: { version } });
      Pages.home.onShow && Pages.home.onShow();
      if (gotoInstall) window.app.goto('download');
    });
    if (window.smcl.onVersionsChanged) {
      let lastRefresh = 0;
      const refreshVersions = () => {
        if (Date.now() - lastRefresh < 800) return;
        lastRefresh = Date.now();
        window.app.refreshInstalled().catch(() => {});
      };
      window.smcl.onVersionsChanged(refreshVersions);
      // 不在窗口 focus 时刷新：从其他软件切回来不应触发实例扫描或服务器探测。
    }
    window.smcl.onUpdateAvailable((r) => {
      window.Store.set({ updateInfo: r });
      Pages.home.onShow && Pages.home.onShow();
      // 首次打开启动器 5 秒自动检查发现新版本时弹一次提醒；后续 5 分钟巡查只更新顶栏
      if (r && r.prompt) {
        try { window.app.showUpdateModal(r); } catch {}
      }
    });
    window.smcl.onUpdateState((s) => {
      if (!s) return;
      updateState = { ...updateState, ...s };
      syncTopbarUpdate();
      if (updateJob && s.status === 'ready') setUpdateProgress(100, '更新包已下载');
    });
    window.smcl.onUpdateReady((r) => {
      updateState = { status: 'ready', version: r.version, percent: 100, message: '更新包已下载' };
      syncTopbarUpdate();
      if (updateJob) setUpdateProgress(100, '下载完成，准备重启换装…');
      window.Toast.success(`v${r.version} 更新包已下载，可在顶部确认更新`);
    });
    window.smcl.onUpdateProgress((p) => {
      if (p && p.percent != null) {
        updateState.percent = p.percent;
        if (updateState.status !== 'ready') updateState.status = 'downloading';
      }
      if (p && p.message) updateState.message = p.message;
      syncTopbarUpdate();
      if (!updateJob) return;
      setUpdateProgress(p.percent != null ? p.percent : null, p.message || '');
    });
    window.smcl.updateState().then((s) => {
      if (!s) return;
      updateState = { ...updateState, ...s };
      syncTopbarUpdate();
    }).catch(() => {});
    window.smcl.onUpdateChangelog(({ version, notes }) => {
      let modalRef = null;
      modalRef = window.Modal.open({
        title: `已更新到 v${version} 🎉`,
        body: (el) => el.append(h('div.changelog', null, notes || '本次更新完成了。')),
        footer: [h('button.btn.btn-primary.pressable', { onclick: () => modalRef.close(true) }, '好的')],
      });
    });

    // ---------- 拖拽：capture 阶段处理（跨窗口拖入的链接/文本 → 皮肤站识别）----------
    // PCL 同款体验：拖入的 URL 自动填入并识别；拖悬时显示确认浮层
    let dropHover = false;
    /** 从剪贴板读 URL → 填入皮肤站输入框并识别（PCL 式剪贴板导入） */
    async function importFromClipboard(silent) {
      try {
        const text = await window.smcl.clipboardRead();
        const mm = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
        const urlInput = document.querySelector('#alUrl');
        if (!mm) { if (!silent) window.Toast.warn('剪贴板里没有网址 —— 先点皮肤站卡片上的复制按钮'); return false; }
        if (!urlInput) { if (!silent) window.Toast.warn('请先打开「账户」页的皮肤站面板'); return false; }
        urlInput.value = mm[0].replace(/\/+$/, '');
        urlInput.dispatchEvent(new Event('change'));
        window.Toast && window.Toast.success('已识别皮肤站地址：' + mm[0].slice(0, 50));
        hideDropTip();
        return true;
      } catch (e) { if (!silent) window.Toast.error(e.message); return false; }
    }
    window.__importFromClipboard = importFromClipboard;

    function hideDropTip() {
      dropHover = false;
      const t = document.getElementById('__dropTip');
      if (t) t.style.display = 'none';
    }

    const dropTip = () => {
      let t = document.getElementById('__dropTip');
      if (!t) {
        t = document.createElement('div');
        t.id = '__dropTip';
        t.style.cssText = 'position:fixed;inset:0;z-index:99;display:grid;place-items:center;cursor:pointer;background:rgba(10,14,22,0.45);backdrop-filter:blur(3px);';
        t.innerHTML = '<div style="padding:26px 46px;border-radius:16px;border:2px dashed var(--accent,#4b8df0);background:rgba(16,21,32,0.92);color:#fff;font-size:16px;font-weight:650;letter-spacing:0.04em;text-align:center;line-height:1.9;">🫳 松手导入皮肤站<br><span style="font-size:12.5px;font-weight:400;color:#9fb2d0;">或在网页上点「复制」后点击此处 —— 自动读取剪贴板</span></div>';
        t.addEventListener('click', () => importFromClipboard(false));
        document.body.appendChild(t);
      }
      return t;
    };
    window.addEventListener('dragenter', (e) => {
      // text/html 也要认：很多站的 API 卡片拖出时只带 html，不带 uri-list
      const hasUrl = [...(e.dataTransfer && e.dataTransfer.types || [])].some((t) => t === 'text/uri-list' || t === 'text/plain' || t === 'text/html');
      if (hasUrl) {
        dropHover = true;
        dropTip().style.display = 'grid';
        // 剪贴板轮询：网站卡片若带「复制」按钮，点一下即自动导入（无需真拖到窗口）
        if (!window.__clipPoll) {
          let tries = 0;
          window.__clipPoll = setInterval(async () => {
            tries += 1;
            if (tries > 30 || !dropHover) { clearInterval(window.__clipPoll); window.__clipPoll = null; return; }
            const done = await importFromClipboard(true); // silent
            if (done) { clearInterval(window.__clipPoll); window.__clipPoll = null; }
          }, 600);
        }
      }
    }, true);
    window.addEventListener('dragover', (e) => { e.preventDefault(); }, true);
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null && dropHover) hideDropTip();
    }, true);
    window.addEventListener('drop', async (e) => {
      // 捕获阶段先于页面 dropzone 执行，只能按目标判断；页面内投放区自己处理
      if (e.target && e.target.closest && e.target.closest('.dropzone')) return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      hideDropTip();
      // 拖入本地文件：整合包 zip 直接识别并询问是否安装
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      const zip = files.find((f) => /\.(zip|mrpack)$/i.test(f.name || ''));
      if (zip) {
        const p = window.smcl.pathForFile ? window.smcl.pathForFile(zip) : zip.path;
        if (!p) {
          window.Toast.warn('无法读取该文件的路径，请改用「整合包 → 选择文件」');
          return;
        }
        const ok = await window.Modal.confirm({
          title: '导入整合包',
          message: '检测到整合包文件：' + zip.name,
          detail: '将自动识别格式并创建实例（可先预览再确认安装）',
          okText: '去导入',
        });
        if (!ok) return;
        if (window.Pages.packs && window.Pages.packs.importPath) window.Pages.packs.importPath(p);
        else window.Toast.warn('整合包模块尚未加载');
        return;
      }
      const dt = e.dataTransfer || {};
      const text = String(dt.getData('text/uri-list') || dt.getData('text/plain') || '').trim();
      // 皮肤站「添加到启动器」拖拽：直接添加域，不要当成普通网址处理
      if (/^(swustmcl:domain:|ymcl:site:|swustmcl:\/\/(?:add-domain|domain)\b)/i.test(text)) {
        try {
          const item = await window.smcl.domainsAdd(text);
          if (window.DomainContext) {
            await window.DomainContext.reloadState();
            await window.DomainContext.switchTo(item.id);
          } else {
            window.Toast.success('已添加域：' + item.name);
          }
        } catch (err) {
          window.Toast.error(String((err && err.message) || err));
        }
        return;
      }
      let mm = String(text).match(/https?:\/\/[^\s"'<>]+/i);
      if (!mm) {
        // 兜底：从拖入的网页片段（text/html）里提取链接（取捕获组，别把 href=" 一起带进去）
        const href = String(dt.getData('text/html') || '').match(/href\s*=\s*["']?(https?:\/\/[^"'>\s]+)/i);
        if (href) mm = [href[1]];
      }
      if (!mm) {
        window.Toast && window.Toast.warn('拖入的内容里没有找到网址');
        return;
      }
      const url = mm[0].replace(/\/+$/, '');
      const urlInput = document.querySelector('#alUrl');
      if (urlInput) {
        urlInput.value = url;
        urlInput.dispatchEvent(new Event('change'));
        window.Toast.success('已识别皮肤站地址');
        return;
      }
      // 没打开面板：先验证是不是 authlib 皮肤站，是就自动打开「添加角色 → 第三方认证」并预填
      try {
        const meta = await window.smcl.authlibMeta(url);
        window.Toast.success('识别到皮肤站：' + (meta.serverName || meta.root));
        if (window.app.current !== 'account') window.app.goto('account');
        setTimeout(() => {
          if (window.Pages && window.Pages.account && window.Pages.account.openAuthlibUrl) {
            window.Pages.account.openAuthlibUrl(url);
          }
        }, 320);
      } catch {
        window.Toast.warn('拖入的地址不是有效的皮肤站（需 authlib-injector 兼容的 API 地址）');
      }
    }, true);

    // 首次安装引导（跳过后写入 onboardingDone，不再显示）
    if (window.Onboarding && window.Onboarding.shouldShow()) {
      setTimeout(() => {
        try { window.Onboarding.start(); } catch (e) { console.warn('[onboarding]', e); }
      }, 650);
    }

    // 历史日志改为首次展开日志抽屉时再加载，避免启动时创建数百个 DOM 节点。
  }

  function fmtMem(n) {
    return `${(n / 1073741824).toFixed(1)} GB`;
  }

  // ---------- Java 选择弹窗 ----------
    window.JavaPicker = {
      async open(current, onPick) {
        let api = null;
        let list = window.Store.get('javaList') || [];
        if (!list.length) {
          try { list = await window.smcl.detectJava(); window.Store.set({ javaList: list }); } catch {}
        }
        api = window.Modal.open({
          title: '选择 Java 版本',
          size: 'lg',
          body: (el) => {
            if (!list.length) {
              el.append(h('div.empty', null, '未检测到 Java —— 请先安装 JDK，或在下方手动浏览'));
              return;
            }
            el.append(h('div.row.row-wrap.mb-12', null,
              h('span.badge.badge-blue', null, `${list.length} 个已检测`),
              h('span.faint', null, '点击「选择」填入，或切换到全局 Java'),
            ));
            const cur = (current || '').toLowerCase();
            for (const j of list) {
              const isCur = cur && j.path.toLowerCase() === cur;
              el.append(h('div.dl-row', null,
                h('span.badge.' + (j.major >= 21 ? 'badge-green' : j.major >= 17 ? 'badge-blue' : 'badge'), null, 'Java ' + j.major),
                h('div.grow', { style: { minWidth: 0 } },
                  h('div', { style: { fontWeight: '600', fontSize: '13px' } }, `${j.version} · ${j.vendor} · ${j.bits} 位`),
                  h('div.faint.mono.ellipsis', { title: j.path }, j.path),
                ),
                h('span.badge', null, j.source),
                isCur
                  ? h('span.badge.badge-green', null, '✓ 当前')
                  : h('button.btn.btn-sm.pressable', {
                      onclick: () => { onPick(j.path); api.close(j.path); },
                    }, '选择'),
              ));
            }
          },
        });
      },
    };


    window.app = app;
  window.app.init = init; // 测试钩子
  document.addEventListener('DOMContentLoaded', () => {
    Promise.resolve(init()).catch((e) => {
      console.error('[init] 初始化失败:', e);
      document.body.innerHTML = '<div style="display:grid;place-items:center;height:100vh;color:#ff8d92;font-family:sans-serif;">' +
        '<div style="text-align:center"><h2>启动器初始化失败</h2><pre style="max-width:80vw;white-space:pre-wrap;color:#e9edf5;">' +
        String((e && e.stack) || e).replace(/[<>&]/g, '') + '</pre></div></div>';
    });
  });
})();
