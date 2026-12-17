'use strict';
/**
 * Toast 通知：普通提示（右上角）+ 可复制的结果卡片（右下角）。
 */
(function () {
  const ICONS = { success: '✔', error: '✖', info: '✦', warn: '⚠' };
  const SVG_CHECK_CIRCLE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.7 2.7 5.4-5.6"/></svg>';
  const SVG_ERROR_CIRCLE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';
  const SVG_INFO_CIRCLE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v5.5M12 7.8h.1"/></svg>';
  const SVG_COPY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6.5A1.5 1.5 0 0 0 14.5 5h-8A1.5 1.5 0 0 0 5 6.5v8A1.5 1.5 0 0 0 6.5 16H8"/></svg>';
  const SVG_CHECK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.2 4.2L19 6.8"/></svg>';
  const SVG_CLOSE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
  const RESULT_ICONS = { success: SVG_CHECK_CIRCLE, error: SVG_ERROR_CIRCLE, info: SVG_INFO_CIRCLE, warn: SVG_INFO_CIRCLE };

  function show(message, type = 'info', duration = 3200) {
    const root = document.getElementById('toastRoot');
    const { h } = window.Dom;
    const el = h(`div.toast.toast-${type}`, null,
      h('span.toast-icon', null, ICONS[type] || ICONS.info),
      h('span.toast-msg', null, String(message)),
    );
    root.append(el);
    const kill = () => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    };
    el.addEventListener('click', kill);
    setTimeout(kill, duration);
    // 同时写进日志
    if (window.smcl && type === 'error') console.error('[toast]', message);
  }

  function resultRoot() {
    let root = document.getElementById('resultToastRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'resultToastRoot';
      root.className = 'result-toast-root';
      document.body.append(root);
    }
    return root;
  }

  /**
   * 右下角结果卡片：标题 + 详情，带复制与关闭按钮。
   * @param {{title?:string, detail?:string, message?:string, type?:string, duration?:number}} options
   */
  function result(options = {}) {
    const opts = typeof options === 'string' ? { title: options } : (options || {});
    const { h } = window.Dom;
    const type = opts.type || 'success';
    const title = String(opts.title || '');
    const detail = String(opts.detail || opts.message || '');
    const root = resultRoot();

    const iconEl = h('span.result-toast-icon');
    iconEl.innerHTML = RESULT_ICONS[type] || RESULT_ICONS.success;
    const copyBtn = h('button.result-toast-btn', { type: 'button', title: '复制结果', 'aria-label': '复制结果' });
    copyBtn.innerHTML = SVG_COPY;
    const closeBtn = h('button.result-toast-btn', { type: 'button', title: '关闭', 'aria-label': '关闭' });
    closeBtn.innerHTML = SVG_CLOSE;

    const el = h(`div.result-toast.result-toast-${type}`, { role: 'status' },
      iconEl,
      h('div.result-toast-main', null,
        h('div.result-toast-title', null, title),
        detail ? h('div.result-toast-detail', null, detail) : null,
      ),
      h('div.result-toast-actions', null, copyBtn, closeBtn),
    );

    let killed = false;
    let timer = null;
    const kill = () => {
      if (killed) return;
      killed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      el.classList.add('out');
      setTimeout(() => {
        el.remove();
        const r = document.getElementById('resultToastRoot');
        if (r && !r.children.length) r.remove();
      }, 240);
    };
    const schedule = (ms) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(kill, ms);
    };

    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const text = [title, detail].filter(Boolean).join('\n');
      try {
        if (window.smcl && window.smcl.clipboardWrite) await window.smcl.clipboardWrite(text);
        copyBtn.innerHTML = SVG_CHECK;
        copyBtn.classList.add('copied');
        setTimeout(() => {
          if (killed) return;
          copyBtn.innerHTML = SVG_COPY;
          copyBtn.classList.remove('copied');
        }, 1500);
      } catch {}
    });
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); kill(); });
    el.addEventListener('mouseenter', () => { if (timer) { clearTimeout(timer); timer = null; } });
    el.addEventListener('mouseleave', () => { if (!killed) schedule(2600); });

    root.append(el);
    schedule(Number(opts.duration) || 10000);
    return { el, close: kill };
  }

  window.Toast = {
    success: (m, d) => show(m, 'success', d),
    error: (m, d) => show(m, 'error', Math.max(d || 0, 4200)),
    info: (m, d) => show(m, 'info', d),
    warn: (m, d) => show(m, 'warn', Math.max(d || 0, 4200)),
    result,
  };
})();
