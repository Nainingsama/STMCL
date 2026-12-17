'use strict';
/**
 * 新手引导：首次安装（个人域侧边栏全部按钮）+ 首次切换到站点域后的「域内容」按钮引导。
 * 完成或跳过后写入配置，之后不再弹出。
 */
(function () {
  const { h, clear } = window.Dom;

  const PERSONAL_STEPS = [
    {
      target: '.nav-item[data-view="home"]',
      title: '启动页',
      desc: '在这里选择账户与游戏实例，一键启动 Minecraft；还能查看服务器状态、公告、日历与时钟。',
    },
    {
      target: '.nav-item[data-view="account"]',
      title: '账户',
      desc: '管理离线、微软与皮肤站账户和角色，点击卡片即可切换当前账户。',
    },
    {
      target: '.nav-item[data-view="versions"]',
      title: '实例页',
      desc: '在此处添加并选择您的 Minecraft 游戏实例，下载和管理各类游戏资源。',
    },
    {
      target: '.nav-item[data-view="servers"]',
      title: '服务器',
      desc: '查看校服与自定义服务器的状态和在线人数，绑定实例后可直接一键进服。',
    },
    {
      target: '.nav-item[data-view="download"]',
      title: '下载游戏',
      desc: '安装新的 Minecraft 版本与加载器，自动补全依赖并支持断点续传。',
    },
    {
      target: '.nav-item[data-view="content"]',
      title: '资源库',
      desc: '搜索并安装 Mod、整合包、光影与材质包，支持一键补全前置。',
    },
    {
      target: '.nav-item[data-view="packs"]',
      title: '整合包',
      desc: '导入、导出与安装整合包，预览包内内容并自动校验依赖。',
    },
    {
      target: '.nav-item[data-view="downloads"]',
      title: '记录',
      desc: '查看正在进行的下载任务，以及历史下载和安装记录。',
    },
    {
      target: '.nav-item[data-view="settings"]',
      title: '设置',
      desc: '调整主题壁纸、内存与 Java、下载并发与限速、缓存与更新。',
    },
    {
      target: '#domainCard',
      title: '当前域',
      desc: '显示当前所在的域环境（个人域）。点击可切换到其他域，不同域的账号与内容相互独立。',
    },
    {
      target: '#accountCard',
      title: '当前账号',
      desc: '显示当前登录的账号与角色，点击进入账户页管理或切换角色。',
    },
  ];

  const DOMAIN_STEPS = [
    {
      target: '#domainContentBtn',
      title: '域内容',
      desc: '切换到域后新增的入口：查看当前域的活动与公告、报名参与活动，还能打开玩家衣柜更换皮肤与披风。',
    },
  ];

  let active = null;
  let domainTimer = null;

  function settingsNow() {
    try { return window.Store.get('settings') || {}; } catch { return {}; }
  }

  function shouldShow() {
    return !settingsNow().onboardingDone;
  }

  function shouldShowDomain() {
    return !settingsNow().domainOnboardingDone;
  }

  function persistDone(key) {
    try {
      const patch = {};
      patch[key] = true;
      const p = window.smcl && window.smcl.save ? window.smcl.save(patch) : null;
      if (p && typeof p.then === 'function') {
        p.then((s) => { if (s) window.Store.set({ settings: s }); }).catch(() => {});
      }
    } catch {}
  }

  function targetOf(step) {
    return step && step.target ? document.querySelector(step.target) : null;
  }

  function isVisibleTarget(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function startTour(options) {
    if (active) return active;
    const steps = (options.steps || []).filter((s) => isVisibleTarget(targetOf(s)));
    if (!steps.length) return null;

    let index = 0;
    let card = null;
    let spot = null;
    let root = null;
    let finished = false;

    const titleEl = h('div.onb-title');
    const descEl = h('div.onb-desc');
    const dotsEl = h('div.onb-dots');
    const skipBtn = h('button.onb-skip', { type: 'button' }, '跳过');
    const prevBtn = h('button.onb-ghost', { type: 'button' }, '上一步');
    const nextBtn = h('button.onb-next', { type: 'button' }, '下一步');
    const closeBtn = h('button.onb-close', { type: 'button', title: '关闭', 'aria-label': '关闭' }, '×');

    const position = () => {
      if (!root || !card || !spot) return;
      const step = steps[index];
      const target = targetOf(step);
      if (!target) return;
      const r = target.getBoundingClientRect();
      const pad = 5;
      spot.style.left = Math.max(0, r.left - pad) + 'px';
      spot.style.top = Math.max(0, r.top - pad) + 'px';
      spot.style.width = (r.width + pad * 2) + 'px';
      spot.style.height = (r.height + pad * 2) + 'px';
      const cw = card.offsetWidth || 370;
      const ch = card.offsetHeight || 220;
      let left = r.right + 18;
      if (left + cw > window.innerWidth - 16) {
        left = Math.max(16, Math.min(window.innerWidth - cw - 16, (window.innerWidth - cw) / 2));
      }
      let top = r.top + r.height / 2 - ch / 2;
      top = Math.max(16, Math.min(window.innerHeight - ch - 16, top));
      card.style.left = Math.round(left) + 'px';
      card.style.top = Math.round(top) + 'px';
    };

    const close = (done = true) => {
      if (finished) return;
      finished = true;
      if (done && options.doneKey) persistDone(options.doneKey);
      window.removeEventListener('resize', position);
      document.removeEventListener('keydown', onKey, true);
      if (root) root.classList.add('out');
      setTimeout(() => { if (root) root.remove(); if (active === api) active = null; }, 180);
    };

    const render = () => {
      const step = steps[index];
      titleEl.textContent = step.title;
      descEl.textContent = step.desc;
      clear(dotsEl);
      if (steps.length > 1) {
        steps.forEach((_, i) => {
          dotsEl.append(h('span.onb-dot' + (i === index ? '.active' : (i < index ? '.done' : ''))));
        });
      }
      prevBtn.style.visibility = index > 0 ? 'visible' : 'hidden';
      nextBtn.textContent = index === steps.length - 1 ? (steps.length === 1 ? '知道了' : '完成') : '下一步';
      const target = targetOf(step);
      if (target) {
        try { target.scrollIntoView({ block: 'nearest' }); } catch {}
      }
      requestAnimationFrame(position);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); if (index < steps.length - 1) { index += 1; render(); } else close(true); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); if (index > 0) { index -= 1; render(); } }
    };

    skipBtn.addEventListener('click', () => close(true));
    closeBtn.addEventListener('click', () => close(true));
    prevBtn.addEventListener('click', () => { if (index > 0) { index -= 1; render(); } });
    nextBtn.addEventListener('click', () => {
      if (index >= steps.length - 1) close(true);
      else { index += 1; render(); }
    });

    spot = h('div.onb-spot');
    card = h('div.onb-card', { role: 'dialog', 'aria-modal': 'true' },
      h('div.onb-card-head', null,
        h('span.onb-badge', null, options.badge || '新手引导'),
        closeBtn,
      ),
      titleEl,
      descEl,
      h('div.onb-foot', null, dotsEl, h('span.grow'), prevBtn, skipBtn, nextBtn),
    );
    root = h('div.onb-root', null, spot, card);
    document.body.append(root);
    window.addEventListener('resize', position);
    document.addEventListener('keydown', onKey, true);
    render();
    setTimeout(() => { try { nextBtn.focus(); } catch {} }, 50);

    const api = { close, next: () => { if (index < steps.length - 1) { index += 1; render(); } else close(true); }, root };
    active = api;
    return api;
  }

  function start() {
    return startTour({ steps: PERSONAL_STEPS, doneKey: 'onboardingDone', badge: '新手引导' });
  }

  function startDomainGuide() {
    if (active || !shouldShowDomain()) return null;
    const btn = document.getElementById('domainContentBtn');
    if (!btn || btn.hidden || !isVisibleTarget(btn)) return null;
    return startTour({ steps: DOMAIN_STEPS, doneKey: 'domainOnboardingDone', badge: '域引导' });
  }

  /** 切换站点域后调用：等待登录弹窗关闭，再显示「域内容」按钮引导。 */
  function maybeDomainGuide(options = {}) {
    if (domainTimer) { clearTimeout(domainTimer); domainTimer = null; }
    if (!shouldShowDomain()) return;
    const initialDelay = Math.max(50, Number(options.delay) || 600);
    let waited = 0;
    const check = () => {
      domainTimer = null;
      if (!shouldShowDomain() || active) return;
      const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
      if (!domain || domain.personal) return;
      const modal = document.querySelector('#modalRoot .modal-overlay');
      if (modal) {
        if (waited < 60000) {
          waited += 400;
          domainTimer = setTimeout(check, 400);
        }
        return;
      }
      startDomainGuide();
    };
    domainTimer = setTimeout(check, initialDelay);
  }

  window.Onboarding = {
    shouldShow,
    shouldShowDomain,
    start,
    maybeDomainGuide,
    startDomainGuide,
    close: () => {
      if (domainTimer) { clearTimeout(domainTimer); domainTimer = null; }
      if (active) active.close(true);
    },
  };
})();
