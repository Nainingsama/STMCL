'use strict';
/** 侧栏宽度手动拖拽：可缩成图标栏（有最小宽度），双击恢复默认；宽度记忆 */
(function () {
  const sb = document.querySelector('.sidebar');
  const handle = document.getElementById('sidebarResizer');
  if (!sb || !handle) return;
  const KEY = 'swustmcl.sidebarWidth';
  const MIN = 64;
  const MAX = 240; // 最大宽度（约等于 30% 窗口宽度上限）
  const MAX_RATIO = 0.3;
  const COLLAPSE = 150;
  const DEFAULT = 216;
  const NARROW = 1100; // 与 CSS 窄窗口折叠断点保持一致

  const isNarrow = () => window.innerWidth <= NARROW;
  const maxForWindow = () => Math.max(MIN, Math.min(MAX, Math.floor(window.innerWidth * MAX_RATIO)));
  const clampW = (w) => Math.max(MIN, Math.min(maxForWindow(), Number(w) || DEFAULT));

  function renderWidth() {
    const width = isNarrow() ? MIN : clampW(preferred);
    sb.style.width = Math.round(width) + 'px';
    sb.classList.toggle('collapsed', width < COLLAPSE);
    handle.style.display = isNarrow() ? 'none' : '';
  }

  function save(w) {
    try { localStorage.setItem(KEY, String(Math.round(clampW(w)))); } catch {}
  }

  const stored = Number(localStorage.getItem(KEY) || 0);
  let preferred = stored >= MIN ? clampW(stored) : DEFAULT;
  renderWidth();

  let dragging = false;
  let startX = 0;
  let startW = 0;
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || isNarrow()) return;
    dragging = true;
    startX = e.clientX;
    startW = sb.getBoundingClientRect().width;
    document.body.classList.add('resizing-sidebar');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    preferred = clampW(startW + (e.clientX - startX));
    renderWidth();
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('resizing-sidebar');
    save(preferred);
    // 布局重新自适应（首页组件等）
    window.dispatchEvent(new Event('resize'));
  });
  handle.addEventListener('dblclick', () => {
    if (isNarrow()) return;
    preferred = clampW(DEFAULT);
    renderWidth();
    save(preferred);
    window.dispatchEvent(new Event('resize'));
  });

  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      renderWidth();
    });
  });
})();
