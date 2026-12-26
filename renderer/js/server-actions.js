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
    let latestState = window.DomainPackJoin.cachedState(srv);
    let busy = false;
    const btn = h('button.btn.btn-ghost.' + size, {
      title: '下载/更新整合包（进服时使用）',
      onclick: async () => {
        if (busy) return;
        busy = true;
        btn.disabled = true;
        try {
          const st = latestState || await window.DomainPackJoin.state(srv);
          if (!st.current) await window.DomainPackJoin.download(srv);
          else if (st.outdated) await window.DomainPackJoin.update(srv);
          else if (st.upToDate) await window.DomainPackJoin.launchOnly(srv);
          else await window.DomainPackJoin.download(srv);
        } catch {
          // 取消启动/更新不是错误；finally 会恢复按钮。
        } finally {
          busy = false;
          try {
            const st = await window.DomainPackJoin.state(srv);
            latestState = st;
            apply(st);
          } catch {
            btn.disabled = false;
          }
        }
      },
    }, '…');
    btn.disabled = !latestState;
    const apply = (st) => {
      if (!st) return;
      latestState = st;
      const current = st.current;
      const outdated = Boolean(st.outdated);
      const upToDate = Boolean(st.upToDate);
      btn.dataset.upToDate = upToDate ? '1' : '0';
      btn.dataset.outdated = outdated ? '1' : '0';
      btn.style.display = '';
      btn.classList.toggle('btn-primary', outdated);
      btn.classList.toggle('btn-ghost', !outdated);
      if (!current) {
        btn.textContent = '下载整合包';
        btn.title = '下载并安装整合包（不自动进服）';
      } else if (outdated) {
        btn.textContent = '更新整合包';
        btn.title = (st.packChanged
          ? `更新整合包：本地是旧整合包 v${st.currentVersion || 0}，将原地更新到重新发布的 v${st.latest || 0}`
          : `更新整合包 v${st.currentVersion || 0} → v${st.latest || 0}`)
          + (st.pack && st.pack.policy === 'required' ? '（必装包，更新后才能进服）' : '（可选更新）');
      } else if (upToDate) {
        // 已是最新整合包时不单独显示「启动」按钮，统一由「进服」进入服务器
        btn.style.display = 'none';
        btn.textContent = '进服';
        btn.title = '进入服务器';
      } else {
        btn.textContent = '下载整合包';
        btn.title = '下载并安装整合包（不自动进服）';
      }
      btn.disabled = busy;
    };
    const sync = (st) => {
      apply(st);
      if (!busy) btn.disabled = false;
    };
    if (latestState) {
      apply(latestState);
      btn.disabled = false;
    }
    window.DomainPackJoin.state(srv).then(sync).catch(() => { if (!busy) btn.disabled = false; });
    return btn;
  }

  /** 卡片标题旁的小徽章：整合包本地版本落后时提示 v1 → v2。 */
  function packUpdateBadge(srv) {
    const badge = h('span.badge.badge-orange', { style: { marginLeft: '6px', display: 'none' } });
    if (!srv.pack || !window.DomainPackJoin) return badge;
    const sync = (st) => {
      if (!st || !st.outdated) {
        badge.style.display = 'none';
        badge.textContent = '';
        badge.title = '';
        return;
      }
      badge.style.display = 'inline-flex';
      badge.textContent = st.packChanged
        ? `可更新到 v${st.latest || 0}`
        : `可更新 v${st.currentVersion || 0} → v${st.latest || 0}`;
      badge.title = st.packChanged
        ? '整合包已重新发布，本地是旧整合包，可点击「更新整合包」原地升级并保留玩家文件'
        : (st.pack && st.pack.policy === 'required'
          ? '必装整合包需更新到最新版本后才能进服'
          : '整合包有新版本，可点击「更新整合包」升级');
    };
    const cached = window.DomainPackJoin.cachedState(srv);
    if (cached) sync(cached);
    window.DomainPackJoin.state(srv).then(sync).catch(() => {});
    return badge;
  }

  /** 卡片内的更新提示文案：必装包提示不更新无法进服，可选包提示可升级。 */
  function packUpdateHint(srv) {
    const el = h('div.pack-update-hint', { style: { display: 'none' } });
    if (!srv.pack || !window.DomainPackJoin) return el;
    const sync = (st) => {
      if (!st || !st.outdated) {
        el.style.display = 'none';
        el.textContent = '';
        return;
      }
      const required = st.pack && st.pack.policy === 'required';
      el.style.display = 'block';
      el.classList.toggle('required', required);
      el.textContent = st.packChanged
        ? (required
          ? `必装整合包已重新发布为 v${st.latest || 0}（本地旧整合包 v${st.currentVersion || 0}）：请点击「更新整合包」原地升级，未更新前无法进服`
          : `整合包已重新发布为 v${st.latest || 0}（本地旧整合包 v${st.currentVersion || 0}）：点击「更新整合包」原地升级并保留玩家文件，或继续使用当前版本`)
        : (required
          ? `必装整合包需更新 v${st.currentVersion || 0} → v${st.latest || 0}：请点击「更新整合包」，未更新前无法进服`
          : `整合包有新版本 v${st.latest || 0}（本地 v${st.currentVersion || 0}）：点击「更新整合包」升级，或继续使用当前版本`);
    };
    const cached = window.DomainPackJoin.cachedState(srv);
    if (cached) sync(cached);
    window.DomainPackJoin.state(srv).then(sync).catch(() => {});
    return el;
  }

  /** 必装整合包版本落后时禁用「进服」按钮，更新完成后自动恢复。 */
  function syncJoinButton(srv, btn) {
    if (!btn || !srv.pack || srv.pack.policy !== 'required' || !window.DomainPackJoin) return btn;
    const apply = (st) => {
      const outdated = Boolean(st && st.outdated);
      btn.disabled = outdated;
      btn.title = outdated
        ? `必装整合包需先更新到 v${st.latest || 0}（当前 v${st.currentVersion || 0}）`
        : '进入服务器';
    };
    const cached = window.DomainPackJoin.cachedState(srv);
    if (cached) apply(cached);
    else btn.disabled = true; // 等待状态确认，避免旧版本抢在提示前点进服
    window.DomainPackJoin.state(srv).then(apply).catch(() => { btn.disabled = false; });
    return btn;
  }

  function pickInstance(srv, installed, options = {}) {
    return new Promise((resolve) => {
      if (!installed.length) {
        window.Toast.warn('还没有安装实例，请先到「下载」安装');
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
          }, '进服并记住'),
        ],
      });
      m.then((r) => resolve(r || null));
    });
  }

  window.ServerActions = { packButton, packUpdateBadge, packUpdateHint, syncJoinButton, pickInstance };
})();
