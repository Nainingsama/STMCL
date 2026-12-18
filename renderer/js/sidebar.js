'use strict';
/** 侧栏固定为窄图标栏：不再支持拖动缩放，布局由 sidebar.css 固定 */
(function () {
  const sb = document.querySelector('.sidebar');
  if (sb) {
    sb.classList.add('collapsed');
    sb.style.width = '';
  }
  const handle = document.getElementById('sidebarResizer');
  if (handle) handle.remove();
})();
