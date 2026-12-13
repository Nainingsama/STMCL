'use strict';
/**
 * 服务器列表共用操作：整合包下载/启动按钮、本地实例选择弹窗。
 * 首页和服务器页共用，避免两处各维护一套相同的状态机。
 */
(function () {
  const { h } = window.Dom;

  const instKey = (v) => (v && v.dir ? v.dir : '') + '|' + (v && v.id ? v.id : '');

  function packButton(srv, size = 'btn-sm') {
    if (!srv.pack || !window.DomainPackJoin) return null;
    const cached = window.DomainPackJoin.cachedState(srv);
    const btn = h('button.btn.btn-ghost.' + size, {
      title: '下载/启动整合包（不自动进服）',
      onclick: async () => {
        btn.disabled = true;
        try {
          if (btn.dataset.upToDate === '1') await window.DomainPackJoin.launchOnly(srv);
          else await window.DomainPackJoin.download(srv);
        } catch {
          // 取消启动不是错误；finally 会恢复按钮。
        } finally {
          btn.disabled = false;
        }
      },
    }, cached ? (cached.upToDate ? '启动' : '下载') : '…');
    btn.disabled = !cached;
    if (cached) btn.dataset.upToDate = cached.upToDate ? '1' : '0';
    const sync = (st) => {
      btn.dataset.upToDate = st.upToDate ? '1' : '0';
      btn.textContent = st.upToDate ? '启动' : '下载';
      btn.title = st.upToDate ? '启动游戏（不自动进服）' : '下载/更新整合包';
      btn.disabled = false;
    };
    window.DomainPackJoin.state(srv).then(sync).catch(() => { btn.disabled = false; });
    return btn;
  }

  function pickInstance(srv, installed, options = {}) {
    return new Promise((resolve) => {
      if (!installed.length) {
        window.Toast.warn('还没有安装实例，请先到「下载游戏」安装');
        return resolve(null);
      }
      const serverVer = String(srv.mcVersion || srv.version || '');
      // 与服务器版本一致的实例排前面，避免默认选中错误的客户端
      const ordered = installed.slice().sort((a, b) => {
        const am = serverVer && String(a.mcVersion || '') === serverVer ? 0 : 1;
        const bm = serverVer && String(b.mcVersion || '') === serverVer ? 0 : 1;
        if (am !== bm) return am - bm;
        return String(a.displayName || a.id).localeCompare(String(b.displayName || b.id), 'zh-CN');
      });
      const remembered = window.ServerBindings ? window.ServerBindings.remembered(srv) : null;
      const firstCompatible = ordered.find((v) => !serverVer || String(v.mcVersion || '') === serverVer);
      const selectedKey = remembered ? instKey(remembered) : (firstCompatible ? instKey(firstCompatible) : instKey(ordered[0]));
      const sel = h('select.select', { style: { width: '100%' } },
        ...ordered.map((v) => {
          const mismatch = Boolean(serverVer && String(v.mcVersion || '') !== serverVer);
          return h('option', { value: instKey(v), selected: instKey(v) === selectedKey },
            (v.displayName || v.id)
            + (v.mcVersion ? ' · ' + v.mcVersion : '')
            + (v.dirName ? ' · ' + v.dirName : '')
            + (mismatch ? '（与服务器 ' + serverVer + ' 不一致）' : ''));
        }));
      const warning = srv.domain && !srv.pack
        ? h('div', {
          style: {
            marginBottom: '10px', padding: '8px 10px', borderRadius: '8px',
            background: 'rgba(240, 160, 32, 0.12)', color: '#f0b04a',
            lineHeight: '1.65', fontSize: '12.5px',
          },
        }, `该服务器未绑定整合包，启动器无法自动准备对应客户端。${serverVer ? `服务器版本为 ${serverVer}，` : ''}请选择版本和模组都匹配的本地实例，否则可能崩溃或无法进服。`)
        : null;
      const m = window.Modal.open({
        title: options.title || ('加入 ' + srv.name),
        body: (el) => el.append(
          warning || h('div', { style: { height: '2px' } }),
          h('div.muted', { style: { marginBottom: '10px' } },
            srv.domain
              ? '选择用于加入 ' + srv.host + ':' + srv.port + ' 的本地实例（会记住你的选择）：'
              : '选择用于加入 ' + srv.host + ':' + srv.port + ' 的实例（同时保存为该服务器的默认实例）：'),
          sel,
        ),
        footer: [
          h('button.btn', { onclick: () => m.close(null) }, '取消'),
          h('button.btn.btn-primary', {
            onclick: async () => {
              const picked = ordered.find((v) => instKey(v) === sel.value);
              if (picked && !srv.domain) {
                try { await window.smcl.serversSave(Object.assign({}, srv, { instanceId: picked.id })); } catch {}
              }
              m.close(picked || null);
            },
          }, '启动并记住'),
        ],
      });
      m.then((r) => resolve(r || null));
    });
  }

  window.ServerActions = { packButton, pickInstance };
})();
