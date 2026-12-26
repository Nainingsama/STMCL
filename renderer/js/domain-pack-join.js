'use strict';
/**
 * 域服务器整合包进服流程：必装包强制安装/更新；
 * 原版增强包提供「本地实例 / 增强包 / 纯净原版」三选一。
 */
(function () {
  const { h, fmtSize } = window.Dom;

  function activeDomain() {
    return window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
  }

  function installedList() {
    return (window.Store.get('installed') || []);
  }

  async function installedPacks() {
    try { return await window.smcl.domainPackInstalled(); } catch { return []; }
  }

  /** 同域同服务器只绑定一个整合包：packId 一致优先，站点重建包导致 packId 变化时按 serverId 回退匹配。 */
  function packEntryMatches(item, srv, pack) {
    if (!item || !pack || !pack.id) return false;
    if (item.packId === pack.id) return true;
    if (!srv || !srv.id || !item.serverId || item.serverId !== srv.id) return false;
    const domain = activeDomain();
    if (item.domainId && domain && domain.id && item.domainId !== domain.id) return false;
    return true;
  }

  /** 该服务器整合包对应的本地实例；优先安装来源，没有安装实例时旧发布源/复制实例也作为可更新实例。 */
  function matchingInstalledPacks(allPacks, srv) {
    const pack = srv && srv.pack;
    if (!pack || !pack.id) return [];
    const matched = (Array.isArray(allPacks) ? allPacks : []).filter((item) => packEntryMatches(item, srv, pack));
    const installed = matched.filter((item) => item.origin !== 'publish');
    return installed.length ? installed : matched;
  }

  function sameInstance(entry, inst) {
    return Boolean(entry && inst && entry.id === inst.id && (entry.dir || '') === (inst.dir || ''));
  }

  function isUpToDate(current, pack) {
    if (!current || !pack) return false;
    // packId 变化（站点重建整合包）时旧版本号不可比，需要合并更新一次把实例重新绑定到新包。
    if (packReplaced(current, pack)) return false;
    return (Number(current.version) || 0) >= (Number(pack.latestVersion) || 0);
  }

  /** 本地 marker 的整合包 ID 与站点当前不同：旧包被撤回/重建后保留的旧标志，版本号不可直接比较。 */
  function packReplaced(current, pack) {
    return Boolean(current && current.packId && pack && pack.id && current.packId !== pack.id);
  }

  // 域服务器未绑定整合包时，玩家为它手动指定的本地实例（按域 + 服务器记忆）
  const BIND_KEY = 'swustmcl.serverBindings';
  const instKey = (v) => (v && v.dir ? v.dir : '') + '|' + (v && v.id ? v.id : '');
  function bindingKey(srv) {
    const domain = activeDomain();
    return ((domain && domain.id) || 'personal') + '|'
      + (srv.id || ((srv.host || '') + ':' + (srv.port || 25565)));
  }
  function bindings() {
    try {
      const value = JSON.parse(localStorage.getItem(BIND_KEY) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  function remembered(srv) {
    const key = bindings()[bindingKey(srv)];
    if (!key) return null;
    return installedList().find((v) => instKey(v) === key) || null;
  }
  function forget(srv) {
    if (!srv) return;
    try {
      const map = bindings();
      delete map[bindingKey(srv)];
      localStorage.setItem(BIND_KEY, JSON.stringify(map));
    } catch {}
    notifyServersChanged();
  }
  function remember(srv, inst) {
    if (!srv) return;
    try {
      const map = bindings();
      if (inst) map[bindingKey(srv)] = instKey(inst);
      else delete map[bindingKey(srv)];
      localStorage.setItem(BIND_KEY, JSON.stringify(map));
    } catch {}
    notifyServersChanged();
  }
  function notifyServersChanged() {
    try { window.dispatchEvent(new CustomEvent('swustmcl:servers-changed')); } catch {}
  }

  /** 26.3 与 26.3.build.273 视为同一游戏版本，避免没必要的“不一致”提示。 */
  function versionCompatible(client, server) {
    const a = String(client || '').trim();
    const b = String(server || '').trim();
    if (!a || !b) return true;
    return a === b || b.startsWith(a + '.') || a.startsWith(b + '.');
  }

  function matchingLocal(pack) {
    const mc = String((pack.instance && pack.instance.mcVersion) || '');
    if (!mc) return null;
    const list = installedList().filter((inst) => versionCompatible(inst.mcVersion, mc));
    if (!list.length) return null;
    const loader = String((pack.instance && pack.instance.loader) || '');
    return list.find((inst) => loader && inst.loader === loader) || list[0];
  }

  function progressTask(title, taskName = '', source = '域下载') {
    const text = h('div.faint', { style: { minHeight: '22px', lineHeight: '1.7' } }, '准备中…');
    const pct = h('span.pack-task-pct', null, '0%');
    const bar = h('div.progress-bar', { style: { width: '0%' } });
    const body = h('div.pack-task-body', null,
      text,
      h('div.progress', { style: { marginTop: '10px' } }, bar),
    );
    let unsub = null;
    let removeTimer = null;
    const closeBtn = h('button.iconbtn', { title: '关闭', hidden: true }, '×');
    const collapseBtn = h('button.iconbtn', { title: '收起/展开', style: { fontSize: '16px' } }, '−');
    const backgroundBtn = h('button.btn.btn-ghost.btn-xs', { title: '转入后台下载，安装继续' }, '后台下载');
    const card = h('div.task-card.pack-task-card', null,
      h('div.row', { style: { gap: '6px' } },
        h('div.task-title.grow', null, h('span.task-ico', null, '⬇'), title, pct),
        h('div.pack-task-actions', null, backgroundBtn, collapseBtn, closeBtn),
      ),
      body,
    );
    document.body.append(card);

    const setPercent = (value) => {
      const n = Math.max(0, Math.min(100, Number(value) || 0));
      bar.style.width = n + '%';
      pct.textContent = Math.round(n) + '%';
    };
    const setCollapsed = (value) => {
      card.classList.toggle('collapsed', value);
      collapseBtn.textContent = value ? '+' : '−';
      collapseBtn.title = value ? '展开安装进度' : '收起安装进度（后台继续）';
      backgroundBtn.hidden = value;
    };
    backgroundBtn.onclick = (e) => {
      e.stopPropagation();
      setCollapsed(true);
      window.Toast.info('已转入后台下载，完成后会提示');
    };
    collapseBtn.onclick = (e) => {
      e.stopPropagation();
      setCollapsed(!card.classList.contains('collapsed'));
    };
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      if (unsub) unsub();
      card.remove();
    };

    const record = (p, percent) => {
      if (!taskName || !window.Tasks) return;
      window.Tasks.update(taskName, source, { ...p, percent });
    };
    unsub = window.smcl.onDomainPackProgress((p) => {
      if (!p || (p.task && p.task !== 'install')) return;
      text.textContent = p.message || '处理中…';
      let percent = 30;
      if (p.stage === 'upload') {
        percent = p.total ? Math.round(((p.uploaded || 0) / p.total) * 100) : 60;
      } else if (p.stage === 'files') {
        if (p.totalBytes) {
          percent = Math.round(((p.bytes || 0) / p.totalBytes) * 100);
        } else {
          percent = p.total ? Math.round(((p.done || 0) / p.total) * 100) : 60;
        }
      } else if (p.percent) {
        percent = Math.max(2, Number(p.percent) || 2);
      }
      setPercent(percent);
      record(p, percent);
    });
    return {
      set(message) { text.textContent = message; },
      close() {
        if (unsub) { unsub(); unsub = null; }
        setPercent(100);
        text.textContent = '整合包已就绪';
        card.classList.add('done');
        record({ stage: 'done', message: '整合包已就绪' }, 100);
        if (removeTimer) clearTimeout(removeTimer);
        removeTimer = setTimeout(() => card.remove(), 2500);
      },
      fail(message) {
        if (unsub) { unsub(); unsub = null; }
        text.textContent = message;
        card.classList.add('fail');
        pct.textContent = '失败';
        closeBtn.hidden = false;
        setCollapsed(false);
        if (taskName && window.Tasks) window.Tasks.fail(taskName, message, source);
      },
    };
  }

  async function runInstall(payload, title, taskName = '') {
    const domain = activeDomain();
    const source = (domain && (domain.name || domain.url)) || '域下载';
    const progress = progressTask(title, taskName, source);
    if (taskName && window.Tasks) window.Tasks.begin(taskName, source);
    try {
      const result = await window.smcl.domainPackInstall(payload);
      progress.close();
      window.Toast.success('整合包已就绪');
      window.app.refreshInstalled(true);
      return result;
    } catch (e) {
      const message = String(e.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').replace(/^Error:\s*/, '');
      progress.fail(message);
      return null;
    }
  }

  function confirmInstall(pack, update, installed) {
    return new Promise((resolve) => {
      let modal = null;
      const size = pack.totalSize ? `，约 ${fmtSize(pack.totalSize)}` : '';
      const title = update ? '更新必装整合包' : '安装必装整合包';
      const message = update
        ? `服务器「${pack.name}」有新版本 v${pack.latestVersion}${size}。更新后才能进入服务器。`
        : `进入该服务器前必须安装「${pack.name}」v${pack.latestVersion}${size}。`;
      modal = window.Modal.open({
        title,
        body: (el) => el.append(
          h('div.muted', { style: { lineHeight: '1.8' } }, message),
          h('div.faint', { style: { marginTop: '8px' } },
            update ? '将更新该整合包管理的文件，玩家自己新增的文件会保留。' : '将新建一个实例并安装；已有的其他实例不会被覆盖。'),
        ),
        footer: [
          h('button.btn', { onclick: () => { modal.close(false); resolve(false); } }, '取消'),
          h('button.btn.btn-primary', { onclick: () => { modal.close(true); resolve(true); } }, update ? '更新并进服' : '安装并进服'),
        ],
      });
      modal.then((ok) => { if (!ok) resolve(false); });
    });
  }

  function chooseOptional(pack) {
    return new Promise((resolve) => {
      const local = matchingLocal(pack);
      let modal = null;
      const choose = (value) => { modal.close(value); };
      const buttons = [];
      if (local) {
        buttons.push(h('button.btn.btn-primary', { onclick: () => choose({ type: 'local', instance: local }) }, '本地实例进服'));
      }
      buttons.push(h('button.btn' + (local ? '.btn-ghost' : '.btn-primary'), {
        onclick: () => choose({ type: 'pack' }),
      }, '下载原版增强包'));
      buttons.push(h('button.btn.btn-ghost', { onclick: () => choose({ type: 'vanilla' }) }, '下载纯净原版'));
      modal = window.Modal.open({
        title: '进入 ' + pack.name,
        body: (el) => el.append(...[
          h('div.muted', { style: { lineHeight: '1.8' } },
            `该服务器提供「原版增强包」v${pack.latestVersion}。你可以直接使用本地对应版本实例，也可以下载增强包，或安装纯净原版。`,
          ),
          local ? h('div.faint', { style: { marginTop: '8px' } }, `本地匹配实例：${local.displayName || local.id}（${local.mcVersion || ''}）`) : null,
          h('div.faint', { style: { marginTop: '8px' } },
            '增强包会新建实例，不会覆盖你现有的实例。',
          ),
        ].filter(Boolean)),
        footer: [
          h('button.btn', { onclick: () => modal.close(null) }, '取消'),
          ...buttons,
        ],
      });
      modal.then((value) => resolve(value || null));
    });
  }

  /** 手动点击「更新整合包」时的更新确认；必装包不更新无法进服。 */
  function confirmUpdate(st) {
    return new Promise((resolve) => {
      const pack = st.pack || {};
      const required = pack.policy === 'required';
      const size = pack.totalSize ? `，约 ${fmtSize(pack.totalSize)}` : '';
      const replaced = Boolean(st.packChanged);
      let modal = null;
      modal = window.Modal.open({
        title: required ? '更新必装整合包' : '更新整合包',
        body: (el) => el.append(
          h('div.muted', { style: { lineHeight: '1.8' } },
            replaced
              ? `「${pack.name || '整合包'}」本地是此前撤回/重建前的旧整合包 v${st.currentVersion || 0}，服务器已重新发布 v${st.latest || 0}${size}。`
              : `「${pack.name || '整合包'}」当前 v${st.currentVersion || 0}，服务器最新 v${st.latest || 0}${size}。`),
          h('div.faint', { style: { marginTop: '8px', lineHeight: '1.7' } },
            required
              ? `这是必装整合包：必须更新到最新版本才能进入服务器。更新会原地合并到${replaced ? '重新发布的整合包并重新绑定，' : '当前整合包实例，'}玩家自己新增的文件会保留。`
              : `更新会原地合并到${replaced ? '重新发布的整合包并重新绑定，' : '当前整合包实例，'}玩家自己新增的文件会保留。不更新也可以继续使用当前版本。`),
        ),
        footer: [
          h('button.btn', { onclick: () => modal.close(false) }, '取消'),
          h('button.btn.btn-primary', { onclick: () => modal.close(true) }, `更新到 v${st.latest || 0}`),
        ],
      });
      modal.then((ok) => resolve(Boolean(ok)));
    });
  }

  /** 可选包已安装旧版本时，进服前询问：使用旧版、更新后进服或取消。 */
  function chooseOutdatedOptional(st) {
    return new Promise((resolve) => {
      const pack = st.pack || {};
      const size = pack.totalSize ? `，约 ${fmtSize(pack.totalSize)}` : '';
      const replaced = Boolean(st.packChanged);
      let modal = null;
      modal = window.Modal.open({
        title: replaced ? '整合包已重新发布' : '整合包有新版本',
        body: (el) => el.append(
          h('div.muted', { style: { lineHeight: '1.8' } },
            replaced
              ? `服务器「${pack.name || '可选整合包'}」已重新发布 v${st.latest || 0}${size}，本地是此前撤回/重建前的旧整合包 v${st.currentVersion || 0}。`
              : `服务器「${pack.name || '可选整合包'}」提供 v${st.latest || 0}${size}，本地当前为 v${st.currentVersion || 0}。`),
          h('div.faint', { style: { marginTop: '8px' } },
            replaced
              ? '更新会原地合并到新整合包并重新绑定，玩家自己新增的文件会保留；也可以先用旧整合包进服。'
              : '可以直接用当前版本进服；也可以先更新到最新版本。'),
        ),
        footer: [
          h('button.btn', { onclick: () => modal.close(null) }, '取消'),
          h('button.btn.btn-ghost', { onclick: () => modal.close('use') }, `使用 v${st.currentVersion || 0} 进服`),
          h('button.btn.btn-primary', { onclick: () => modal.close('update') }, `更新到 v${st.latest || 0} 并进服`),
        ],
      });
      modal.then((value) => resolve(value || null));
    });
  }

  /**
   * 同一整合包可能留下多个实例（改名/更新后），以最高已安装版本为准。
   */
  function currentInstalled(installed) {
    return installed.slice().sort((a, b) => {
      const version = (Number(b.version) || 0) - (Number(a.version) || 0);
      if (version) return version;
      return (b.active ? 1 : 0) - (a.active ? 1 : 0);
    })[0] || null;
  }

  // 缓存按钮状态，避免每次探测/重绘先显示“下载”再变回“启动”。
  // 键里带上最新版本号和策略：域清单刷新后按钮/提示状态立即失效重算。
  const stateCache = new Map();
  const cacheKey = (srv) => `${(srv && srv.host) || ''}:${(srv && srv.port) || 25565}|${(srv && srv.pack && srv.pack.id) || ''}|${Number(srv && srv.pack && srv.pack.latestVersion) || 0}|${(srv && srv.pack && srv.pack.policy) || ''}`;
  function cachedState(srv) {
    const hit = stateCache.get(cacheKey(srv));
    if (!hit) return null;
    if (Date.now() - hit.at > 30000) {
      stateCache.delete(cacheKey(srv));
      return null;
    }
    return hit.state;
  }

  async function installedFor(srv) {
    const pack = srv && srv.pack;
    if (!pack || !pack.id) return null;
    const installed = matchingInstalledPacks(await installedPacks(), srv);
    return currentInstalled(installed);
  }

  /** 手动切换某个服务器的进服实例；清除选择则恢复自动匹配。 */
  async function pickInstance(srv) {
    if (!srv) return null;
    const installed = installedList();
    if (!installed.length) {
      window.Toast.warn('还没有安装实例，请先到「下载」安装');
      return null;
    }
    const pack = srv.pack && srv.pack.id ? srv.pack : null;
    const allPacks = await installedPacks();
    const packList = pack ? matchingInstalledPacks(allPacks, srv) : [];
    const packKeys = new Set(packList.map((item) => instKey(item)));
    let current = srv.domain
      ? remembered(srv)
      : (installed.find((item) => item.id === srv.instanceId) || remembered(srv));
    if (current && pack && allPacks.some((item) => packEntryMatches(item, srv, pack)
      && sameInstance(item, current)
      && !packKeys.has(instKey(item)))) {
      forget(srv);
      current = null;
    }
    const autoPack = currentInstalled(packList);
    const serverVer = String(srv.mcVersion || srv.version || '');
    const ordered = installed.slice().sort((a, b) => {
      const ap = packKeys.has(instKey(a)) ? 0 : 1;
      const bp = packKeys.has(instKey(b)) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      const am = serverVer && String(a.mcVersion || '') === serverVer ? 0 : 1;
      const bm = serverVer && String(b.mcVersion || '') === serverVer ? 0 : 1;
      if (am !== bm) return am - bm;
      return String(a.displayName || a.id).localeCompare(String(b.displayName || b.id), 'zh-CN');
    });
    const byKey = new Map(ordered.map((item) => [instKey(item), item]));
    const autoOutdated = Boolean(autoPack && (Number(autoPack.version) || 0) < (Number(pack && pack.latestVersion) || 0));
    const autoText = pack
      ? ('自动选择（推荐） · ' + (autoPack
        ? '整合包「' + (autoPack.packName || autoPack.id) + '」v' + (autoPack.version || 0)
          + (autoOutdated ? '（需更新到 v' + (Number(pack.latestVersion) || 0) + '）' : '')
        : '尚未下载整合包'))
      : '自动选择（推荐） · 按服务器版本匹配';
    const sel = h('select.select', { style: { width: '100%' } },
      h('option', { value: '', selected: !current }, autoText),
      ...ordered.map((item) => {
        const isPack = packKeys.has(instKey(item));
        const name = item.displayName || item.id;
        const bits = [isPack ? '整合包' : '本地', name];
        if (item.mcVersion && !name.includes(item.mcVersion)) bits.push(item.mcVersion);
        if (item.loader && item.loader !== '原版' && !name.includes(item.loader)) bits.push(item.loader);
        if (item.dirName && item.dirName !== '主目录' && !name.includes(item.dirName)) bits.push(item.dirName);
        let text = bits.join(' · ');
        if (!versionCompatible(item.mcVersion, serverVer)) text += '（与服务器 ' + serverVer + ' 不一致）';
        return h('option', { value: instKey(item), selected: Boolean(current && instKey(current) === instKey(item)) }, text);
      }),
    );
    const note = current
      ? '当前手动指定：' + (current.displayName || current.id)
      : (pack && autoPack ? '当前自动使用已下载的整合包实例。' : '当前为自动匹配。');
    const warning = pack && pack.policy === 'required'
      ? h('div', {
        style: {
          marginBottom: '10px', padding: '8px 10px', borderRadius: '8px',
          background: 'rgba(240, 160, 32, 0.12)', color: '#f0b04a',
          lineHeight: '1.65', fontSize: '12.5px',
        },
      }, '这是必装整合包服务器：手动指定其他实例会跳过整合包校验，仅在确认版本和模组都匹配时使用。')
      : null;
    let modal = null;
    let pickedInstance = null;
    const saveBtn = h('button.btn.btn-primary', {
      onclick: async () => {
        saveBtn.disabled = true;
        const picked = sel.value ? byKey.get(sel.value) || null : null;
        pickedInstance = picked;
        try {
          if (!srv.domain) {
            await window.smcl.serversSave({ ...srv, instanceId: picked ? picked.id : '' });
          }
          if (picked) remember(srv, picked);
          else forget(srv);
          window.Toast.success(picked
            ? '已切换进服实例：' + (picked.displayName || picked.id)
            : '已恢复自动选择进服实例');
          modal.close(true);
        } catch (e) {
          window.Toast.error(String(e.message || e));
          saveBtn.disabled = false;
        }
      },
    }, '保存');
    modal = window.Modal.open({
      title: '切换进服实例 · ' + (srv.name || srv.host || ''),
      body: (el) => el.append(
        warning || h('div', { style: { height: '2px' } }),
        h('div.muted', { style: { marginBottom: '10px', lineHeight: '1.7' } },
          '选择进入 ' + (srv.host || '') + ':' + (srv.port || 25565) + ' 使用的本地实例。'),
        sel,
        h('div.faint', { style: { marginTop: '8px', lineHeight: '1.7' } }, note),
      ),
      footer: [
        h('button.btn', { onclick: () => modal.close(null) }, '取消'),
        saveBtn,
      ],
    });
    return modal.then((value) => (value ? pickedInstance : null));
  }

  /**
   * 处理服务器整合包，并返回用于启动的实例。
   * 必装包必须安装最新版本；可选包已安装旧版时由玩家决定直接进服或更新后进服。
   * @returns {Promise<{id:string,dir:string}|null>}
   */
  async function prepareJoin(srv) {
    const domain = activeDomain();
    const pack = srv && srv.pack;
    let bound = remembered(srv);
    if (!domain || domain.personal || !pack || !pack.id) {
      return bound ? { id: bound.id, dir: bound.dir } : { id: srv.instanceId, dir: srv.dir || '' };
    }
    const allPacks = await installedPacks();
    const installed = matchingInstalledPacks(allPacks, srv);
    const installedKeys = new Set(installed.map((item) => instKey(item)));
    // 旧版本可能把“发布源实例”手动绑定到这个服务器；有正式安装实例时忽略并清掉。
    if (bound && allPacks.some((item) => packEntryMatches(item, srv, pack)
      && sameInstance(item, bound)
      && !installedKeys.has(instKey(item)))) {
      forget(srv);
      bound = null;
    }
    // 可选包允许玩家手动换实例；必装包必须使用启动器管理的整合包实例。
    if (bound && pack.policy !== 'required') return { id: bound.id, dir: bound.dir };
    const current = currentInstalled(installed);

    if (pack.policy !== 'required') {
      const latest = Number(pack.latestVersion) || 0;
      const currentVersion = Number(current && current.version) || 0;
      if (current && isUpToDate(current, pack)) {
        return { id: current.id, dir: current.dir };
      }
      if (current) {
        const choice = await chooseOutdatedOptional({ pack, currentVersion, latest, packChanged: packReplaced(current, pack) });
        if (!choice) return null;
        if (choice === 'use') return { id: current.id, dir: current.dir };
      }
      // 可选包没有真正安装过时，点“进服”也应下载，而不是误用同名本地实例。
      const result = await runInstall({
        mode: 'pack',
        domainId: domain.id,
        packId: pack.id,
        serverId: srv.id,
        mcDir: current ? current.dir : '',
        instanceId: current ? current.id : '',
      }, current ? '正在更新可选整合包…' : '正在下载可选整合包…',
      (pack.name || '可选整合包') + (current ? '（更新）' : '（下载）'));
      return result ? { id: result.instanceId, dir: result.dir } : null;
    }

    const latest = Number(pack.latestVersion) || 0;
    if (current && isUpToDate(current, pack)) {
      return { id: current.id, dir: current.dir };
    }
    if (current) {
      window.Toast.warn(`必装整合包「${pack.name || '整合包'}」需先更新到 v${latest}，请点击「更新整合包」`);
      return null;
    }
    const ok = await confirmInstall(pack, false, null);
    if (!ok) return null;
    const result = await runInstall({
      mode: 'pack',
      domainId: domain.id,
      packId: pack.id,
      serverId: srv.id,
      mcDir: '',
      instanceId: '',
    }, '正在安装必装整合包…', (pack.name || '必装整合包') + '（安装）');
    return result ? { id: result.instanceId, dir: result.dir } : null;
  }

  async function state(srv) {
    const pack = srv && srv.pack;
    if (!pack || !pack.id) {
      return { pack: null, installed: [], current: null, latest: 0, currentVersion: 0, packChanged: false, upToDate: false, outdated: false };
    }
    const installed = matchingInstalledPacks(await installedPacks(), srv);
    const current = currentInstalled(installed);
    const latest = Number(pack.latestVersion) || 0;
    const currentVersion = current ? (Number(current.version) || 0) : 0;
    const packChanged = packReplaced(current, pack);
    const upToDate = Boolean(current && isUpToDate(current, pack));
    const value = {
      pack,
      installed,
      current,
      latest,
      currentVersion,
      packChanged,
      upToDate,
      outdated: Boolean(current && !upToDate),
    };
    stateCache.set(cacheKey(srv), { at: Date.now(), state: value });
    return value;
  }

  async function download(srv) {
    const domain = activeDomain();
    const pack = srv && srv.pack;
    if (!domain || domain.personal || !pack || !pack.id) return null;
    const st = await state(srv);
    const current = st.current;
    const result = await runInstall({
      mode: 'pack',
      domainId: domain.id,
      packId: pack.id,
      serverId: srv.id,
      mcDir: current ? current.dir : '',
      instanceId: current ? current.id : '',
    }, st.upToDate ? '正在校验整合包…' : (current ? '正在更新整合包…' : '正在下载整合包…'),
    (pack.name || '整合包') + (st.upToDate ? '（校验）' : current ? '（更新）' : '（下载）'));
    if (result) {
      const latest = Number(pack.latestVersion) || 0;
      stateCache.set(cacheKey(srv), {
        at: Date.now(),
        state: {
          pack, installed: [], latest, currentVersion: latest,
          current: {
            id: result.instanceId,
            dir: result.dir,
            domainId: domain.id,
            serverId: srv.id || '',
            packId: pack.id,
            active: true,
            version: latest,
            origin: 'install',
          },
          packChanged: false,
          upToDate: true, outdated: false,
        },
      });
      window.app.refreshInstalled(true);
      // 不调用 reloadView：只通知服务器列表重绘按钮，避免整页重新加载。
      notifyServersChanged();
    }
    return result;
  }

  /** 更新已安装的整合包：先确认版本变化，再直接替换当前整合包实例。 */
  async function update(srv) {
    const domain = activeDomain();
    const pack = srv && srv.pack;
    if (!domain || domain.personal || !pack || !pack.id) return null;
    const st = await state(srv);
    if (!st.current) return download(srv);
    if (!st.outdated) return null;
    const ok = await confirmUpdate(st);
    if (!ok) return null;
    return download(srv);
  }

  async function launchOnly(srv) {
    let bound = srv && srv.pack && srv.pack.policy === 'required' ? null : remembered(srv);
    if (bound && srv.pack && srv.pack.id) {
      const allPacks = await installedPacks();
      const installed = matchingInstalledPacks(allPacks, srv);
      const installedKeys = new Set(installed.map((item) => instKey(item)));
      if (allPacks.some((item) => packEntryMatches(item, srv, srv.pack)
        && sameInstance(item, bound)
        && !installedKeys.has(instKey(item)))) {
        forget(srv);
        bound = null;
      }
    }
    if (bound) {
      await window.LaunchFeedback.run(
        () => window.smcl.launch(bound.id, bound.dir),
        { title: '正在启动游戏…', success: '游戏启动成功', id: bound.id, dir: bound.dir }
      );
      window.setLaunchTarget(bound.id, bound.dir);
      return true;
    }
    let st = await state(srv);
    let inst = st.current;
    if (!inst || !st.upToDate) {
      const result = st.outdated ? await update(srv) : await download(srv);
      if (!result) return false;
      inst = { id: result.instanceId, dir: result.dir };
    }
    await window.LaunchFeedback.run(
      () => window.smcl.launch(inst.id, inst.dir),
      { title: '正在启动游戏…', success: '游戏启动成功', id: inst.id, dir: inst.dir }
    );
    window.setLaunchTarget(inst.id, inst.dir);
    return true;
  }

  async function join(srv) {
    if (srv && srv.domain && window.DomainContext && window.DomainContext.freshServer) {
      try { srv = await window.DomainContext.freshServer(srv); } catch {}
    }
    const inst = await prepareJoin(srv);
    if (!inst || !inst.id) return false;
    await window.LaunchFeedback.run(
      () => window.smcl.launch(inst.id, inst.dir, { server: { host: srv.host, port: srv.port } }),
      { title: '正在进入服务器…', success: '游戏已启动，正在进入服务器', id: inst.id, dir: inst.dir }
    );
    window.setLaunchTarget(inst.id, inst.dir);
    return true;
  }

  window.ServerBindings = { remembered, remember, forget };
  window.DomainPackJoin = {
    prepareJoin, state, cachedState, installedFor, pickInstance, download, update, launchOnly, join,
  };
})();
