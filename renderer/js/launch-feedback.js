'use strict';
/** 启动游戏时的统一加载遮罩与成功/失败提示。 */
(function () {
  const { h } = window.Dom;

  function cleanError(error) {
    return String((error && error.message) || error)
      .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
      .replace(/^Error:\s*/, '');
  }

  /**
   * @param {() => Promise<any>} task
   * @param {{title?: string, success?: string}} options
   */
  async function run(task, options = {}) {
    const title = options.title || '正在启动游戏…';
    const text = h('div.muted', { style: { lineHeight: '1.8' } }, title);
    const detail = h('div.faint', { style: { marginTop: '6px', minHeight: '18px' } }, '请稍候，正在准备游戏进程…');
    let canceled = false;
    let startedPid = 0;
    let cancelBtn = null;
    let modalClosed = false;
    let cancelResolve = null;
    const canceledToken = {};
    const cancelPromise = new Promise((resolve) => { cancelResolve = resolve; });
    const closeModal = (ok) => {
      if (modalClosed) return;
      modalClosed = true;
      modal.close(ok);
    };
    const offStart = window.smcl.onGameStarted ? window.smcl.onGameStarted((p) => {
      if (!p || !p.pid) return;
      startedPid = p.pid;
      if (canceled) window.smcl.kill(p.pid).catch(() => {});
    }) : () => {};
    cancelBtn = h('button.btn', {
      onclick: async () => {
        if (canceled) return;
        canceled = true;
        cancelBtn.disabled = true;
        cancelBtn.textContent = '已取消';
        // 取消是本地状态：立即关窗，不能等后台下载/Java 检测/内存整理走完。
        closeModal(false);
        window.Toast.info('已取消启动');
        cancelResolve(canceledToken);
        try { await window.smcl.cancelTask('launch'); } catch {}
        if (startedPid) { try { await window.smcl.kill(startedPid); } catch {} }
      },
    }, '取消');
    const modal = window.Modal.open({
      title: '启动游戏',
      dismissible: false,
      body: (el) => el.append(
        h('div.row', { style: { gap: '12px', alignItems: 'flex-start' } },
          h('span.spinner', { style: { marginTop: '3px', flex: 'none' } }),
          h('div.grow', null, text, detail),
        ),
      ),
      footer: [cancelBtn],
    });
    const off = window.smcl.onInstall((p) => {
      if (!p || !p.message) return;
      if (p.stage === 'preflight' || p.stage === 'meta' || p.stage === 'verify') detail.textContent = p.message;
    });
    const offMem = window.smcl.onMemoryOptimizeProgress ? window.smcl.onMemoryOptimizeProgress((p) => {
      if (!p || p.source !== 'launch' || !p.label) return;
      detail.textContent = '正在优化内存：' + p.label + (typeof p.percent === 'number' ? ' ' + Math.round(p.percent) + '%' : '');
    }) : () => {};
    const cleanupSubs = () => {
      try { off(); } catch {}
      try { offMem(); } catch {}
    };
    const taskPromise = Promise.resolve().then(task);
    // 任务结束后再解除 game:started 监听：取消后延迟启动的进程仍要能立即杀掉。
    taskPromise.then(() => offStart(), () => offStart());
    try {
      const result = await Promise.race([taskPromise, cancelPromise]);
      if (result === canceledToken) {
        cleanupSubs();
        const error = new Error('已取消启动');
        error.aborted = true;
        error.__cancelHandled = true;
        throw error;
      }
      cleanupSubs();
      if (canceled) {
        closeModal(false);
        return result;
      }
      closeModal(true);
      window.Toast.success(options.success || '游戏启动成功');
      return result;
    } catch (error) {
      cleanupSubs();
      if (error && error.__cancelHandled) throw error;
      if (canceled) {
        const canceledError = new Error('已取消启动');
        canceledError.aborted = true;
        throw canceledError;
      }
      closeModal(false);
      const msg = cleanError(error);
      if (/取消/.test(msg)) {
        window.Toast.info('已取消启动');
      } else if (window.CrashReport && typeof window.CrashReport.showError === 'function') {
        let target = {};
        try { target = JSON.parse(localStorage.getItem('swustmcl.launchTarget') || 'null') || {}; } catch {}
        try {
          window.CrashReport.showError(error, {
            id: (options && options.id) || target.id || '',
            dir: (options && options.dir) || target.dir || '',
            kind: 'launch',
            dialogTitle: '游戏启动失败',
          });
        } catch {
          window.Toast.error(msg);
        }
      } else {
        window.Toast.error(msg);
      }
      // 域账号令牌失效时，进服失败后自动弹一次该域的皮肤站登录。
      try {
        const managed = window.DomainContext && window.DomainContext.managed && window.DomainContext.managed();
        if (managed && /登录已失效|重新登录|未登录|Invalid token|无效会话|认证失败/i.test(msg)) {
          const now = Date.now();
          if (now - (window.__lastDomainLoginPrompt || 0) > 8000) {
            window.__lastDomainLoginPrompt = now;
            setTimeout(() => {
              try { window.app.goto('account'); } catch {}
              setTimeout(() => {
                try { if (window.Pages && window.Pages.account && window.Pages.account.openDomainLogin) window.Pages.account.openDomainLogin(); } catch {}
              }, 260);
            }, 320);
          }
        }
      } catch {}
      throw error;
    }
  }

  window.LaunchFeedback = { run, cleanError };
})();
