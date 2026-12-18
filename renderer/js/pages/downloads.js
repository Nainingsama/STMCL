'use strict';
/**
 * 下载任务中心（从设置 → 下载资源进入）：
 * 极简顶栏（返回 / 下载任务 / 清空历史 / 下载设置）+ 任务/历史列表或「无数据」空态。
 * 数据源：Store.taskMap 与 localStorage 历史记录。
 */
(function () {
  const { h } = window.Dom;
  const TASK_HISTORY_KEY = 'swustmcl.taskHistory';
  let rootEl = null;

  const ICONS = {
    back: '<path d="M12.5 4.5L7 10l5.5 5.5"/>',
    trash: '<path d="M4.5 6h11M8 6V4.5h4V6M6.5 6l.6 9.5h5.8l.6-9.5M8.5 9v4M11.5 9v4"/>',
    gear: '<circle cx="10" cy="10" r="2.6"/><path d="M10 3.4v1.6M10 15v1.6M3.4 10H5M15 10h1.6M5.3 5.3l1.1 1.1M13.6 13.6l1.1 1.1M14.7 5.3l-1.1 1.1M6.4 13.6l-1.1 1.1"/>',
  };

  function iconSvg(name, size = 18) {
    const el = h('span', { style: { display: 'inline-flex', width: size + 'px', height: size + 'px', alignItems: 'center', justifyContent: 'center' } });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || '') + '</svg>';
    return el;
  }

  function tasks() {
    const live = Object.values(window.Store.get('taskMap') || {});
    let hist = [];
    try { hist = JSON.parse(localStorage.getItem(TASK_HISTORY_KEY) || '[]'); } catch {}
    const seen = new Set(live.map((t) => t.name + '@' + t.start));
    return [...live, ...hist.filter((t) => !seen.has(t.name + '@' + t.start))];
  }

  function removeHistoryRecord(t) {
    if (!t || t.status === 'running') return;
    const sameRecord = (x) => x && x.name === t.name && Number(x.start) === Number(t.start);
    try {
      const hist = JSON.parse(localStorage.getItem(TASK_HISTORY_KEY) || '[]');
      if (Array.isArray(hist)) {
        localStorage.setItem(TASK_HISTORY_KEY, JSON.stringify(hist.filter((x) => !sameRecord(x))));
      }
    } catch {}
    // 已结束任务也会留在 Store.taskMap 中；不同步移除会在历史页重新出现
    const map = window.Store.get('taskMap') || {};
    let changed = false;
    for (const [key, value] of Object.entries(map)) {
      if (sameRecord(value) && value.status !== 'running') {
        delete map[key];
        changed = true;
      }
    }
    if (changed) window.Store.set({ taskMap: { ...map } });
    draw();
    if (window.Toast && window.Toast.info) window.Toast.info('已删除历史记录');
  }

  async function clearAllHistory() {
    const hadHistory = tasks().some((t) => t.status !== 'running');
    if (!hadHistory) {
      if (window.Toast && window.Toast.info) window.Toast.info('暂无历史记录');
      return;
    }
    const ok = await window.Modal.confirm({
      title: '清空下载记录',
      message: '确定清空所有历史下载记录吗？',
      detail: '正在进行的下载任务不受影响。',
      danger: true,
      okText: '清空',
    });
    if (!ok) return;
    try { localStorage.removeItem(TASK_HISTORY_KEY); } catch {}
    const map = { ...(window.Store.get('taskMap') || {}) };
    let changed = false;
    for (const [key, value] of Object.entries(map)) {
      if (value && value.status !== 'running') {
        delete map[key];
        changed = true;
      }
    }
    if (changed) window.Store.set({ taskMap: map });
    draw();
    if (window.Toast && window.Toast.success) window.Toast.success('已清空下载记录');
  }

  function render(root) {
    rootEl = root;
    window.Dom.clear(root);
    root.classList.add('downloads-page');

    const header = h('div.dlh-header', null,
      h('button.dlh-back', {
        type: 'button',
        title: '返回设置',
        'aria-label': '返回设置',
        onclick: () => window.app.goto('settings'),
      }, iconSvg('back', 19)),
      h('div.dlh-title', null, '下载任务'),
      h('span.spacer'),
      h('button.dlh-action', {
        type: 'button',
        title: '清空历史记录',
        'aria-label': '清空历史记录',
        onclick: () => clearAllHistory(),
      }, iconSvg('trash', 18)),
      h('button.dlh-action', {
        type: 'button',
        title: '下载设置',
        'aria-label': '下载设置',
        onclick: () => {
          if (window.Pages.settings && window.Pages.settings.openSection) window.Pages.settings.openSection('download-res');
          window.app.goto('settings');
        },
      }, iconSvg('gear', 18)),
    );
    root.append(header, h('div.dlh-body'));
    draw();

    // 进行中任务耗时每秒跳动
    if (!window.Pages.downloads._tickTimer) {
      window.Pages.downloads._tickTimer = setInterval(() => {
        if (window.Store.state.view !== 'downloads') return;
        const rows = [...document.querySelectorAll('.dlh-time[data-taskkey]')];
        if (!rows.length) return;
        const running = tasks().filter((t) => t.status === 'running');
        rows.forEach((el) => {
          const t = running.find((x) => x.name === el.dataset.taskkey);
          if (t) el.textContent = Math.max(0, Math.round((Date.now() - t.start) / 1000)) + 's';
        });
      }, 1000);
    }
    // 实时：taskMap 变化自动刷新
    if (!window.Pages.downloads._wired) {
      window.Pages.downloads._wired = true;
      window.Store.on('taskMap', () => {
        if (window.Store.state.view === 'downloads' && rootEl) draw();
      });
    }
  }

  function sortedTasks() {
    return tasks().slice().sort((a, b) => {
      const ar = a.status === 'running' ? 0 : 1;
      const br = b.status === 'running' ? 0 : 1;
      if (ar !== br) return ar - br;
      return (b.start || 0) - (a.start || 0);
    });
  }

  function draw() {
    if (!rootEl) return;
    const body = rootEl.querySelector('.dlh-body');
    if (!body) return;
    window.Dom.clear(body);
    const rows = sortedTasks();
    if (!rows.length) {
      body.append(h('div.dlh-empty', null, '无数据'));
      return;
    }
    const list = h('div.dlh-list');
    for (const t of rows) list.append(taskRow(t));
    body.append(list);
  }

  function taskRow(t) {
    const running = t.status === 'running';
    const dur = t.end ? Math.round((t.end - t.start) / 1000) : Math.round((Date.now() - t.start) / 1000);
    const statusText = running ? '进行中'
      : t.status === 'failed' ? '失败'
        : t.status === 'cancelled' ? '已取消' : '完成';
    const progress = running
      ? h('div.dlh-progress', null,
          h('div.dlh-progress-bar' + (!t.percent ? '.indeterminate' : ''), {
            style: { width: (t.percent || 0) + '%' },
          }))
      : null;
    const action = running
      ? (t.cancelKey
          ? h('button.dlh-row-btn', {
              type: 'button',
              onclick: async (e) => {
                e.stopPropagation();
                try {
                  await window.smcl.cancelTask(t.cancelKey);
                  window.Toast.info('已取消：' + t.name);
                } catch (err) {
                  window.Toast.error(String((err && err.message) || err));
                }
              },
            }, '取消')
          : null)
      : h('button.dlh-row-iconbtn', {
          type: 'button',
          title: '删除这条历史记录',
          'aria-label': '删除这条历史记录',
          onclick: (e) => { e.stopPropagation(); removeHistoryRecord(t); },
        }, '×');
    return h('div.dlh-row' + (running ? '.running' : ''), null,
      h('div.dlh-row-main', null,
        h('div.dlh-row-head', null,
          h('span.dlh-source', null, t.source || '本地'),
          h('span.dlh-name.ellipsis', { title: t.name }, t.name),
          h('span.dlh-status.' + (running ? 'running' : t.status), null, statusText),
        ),
        progress,
        h('div.dlh-row-meta', null,
          h('span.ellipsis', null, t.message || (running ? '进行中…' : statusText)),
          h('span.dlh-time.tnum', { dataset: { taskkey: t.name } },
            running ? Math.max(0, Math.round((Date.now() - t.start) / 1000)) + 's' : '耗时 ' + dur + 's'),
        ),
      ),
      action,
    );
  }

  window.Pages = window.Pages || {};
  window.Pages.downloads = {
    render,
    onShow() { if (rootEl) draw(); },
  };
})();
