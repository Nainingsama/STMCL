'use strict';
/**
 * 把版本隔离实例发布为当前域的服务器整合包。
 * 首次发布需要皮肤站「域管理」生成的发布令牌；之后按文件哈希做增量上传。
 */
(function () {
  const { h, fmtSize } = window.Dom;

  const MIN_JAVA_OPTIONS = [0, 8, 11, 16, 17, 21, 25, 26];
  let publishScanning = false;

  function promptToken(domain) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const input = h('input.input.mono', {
        type: 'password',
        placeholder: '粘贴皮肤站生成的发布令牌（spt_...）',
        autocomplete: 'off',
        spellcheck: 'false',
      });
      let modal = null;
      modal = window.Modal.open({
        title: '填写发布令牌',
        body: (el) => el.append(
          h('div.muted', { style: { marginBottom: '10px' } },
            '发布令牌由皮肤站「域管理 → 启动器发布令牌」生成，只显示一次。',
          ),
          input,
          h('div.row', { style: { marginTop: '10px' } },
            h('button.btn.btn-ghost.btn-sm', {
              onclick: () => window.smcl.openUrl(domain.url + '/#/admin/plugin/launcher-domain').catch(() => {}),
            }, '打开域管理'),
          ),
        ),
        footer: [
          h('button.btn', { onclick: () => { done(null); modal.close(false); } }, '取消'),
          h('button.btn.btn-primary', {
            onclick: async () => {
              const token = input.value.trim();
              if (!token) return window.Toast.warn('请填写发布令牌');
              try {
                await window.smcl.domainPackSetToken(domain.id, token);
                modal.close(true);
                done(token);
              } catch (e) {
                window.Toast.error(String(e.message || e));
              }
            },
          }, '保存'),
        ],
      });
      modal.then((ok) => { if (!ok) done(null); });
      setTimeout(() => input.focus(), 80);
    });
  }

  async function ensureToken(domain) {
    const status = await window.smcl.domainPackTokenStatus(domain.id);
    if (status && status.configured) return true;
    const token = await promptToken(domain);
    return Boolean(token);
  }

  async function openPublish(instance) {
    const domain = window.DomainContext && window.DomainContext.active ? window.DomainContext.active() : null;
    if (!domain || domain.personal) return window.Toast.warn('请先切换到站点型域');
    if (!instance.isolated) {
      return window.Toast.warn('只允许发布版本隔离实例，请先在实例设置中开启版本隔离');
    }
    if (publishScanning) return;
    publishScanning = true;
    // 扫描/哈希在后台进行；超过 150ms 就先给用户一个明确反馈，避免按钮像没响应。
    let loading = null;
    let scanDone = false;
    let scanCanceled = false;
    const loadingTimer = setTimeout(() => {
      if (scanDone || scanCanceled) return;
      loading = window.Modal.open({
        title: '发布到域',
        dismissible: false,
        body: (el) => el.append(
          h('div.row', { style: { gap: '12px', alignItems: 'center' } },
            h('span.spinner', null),
            h('div.grow', { style: { lineHeight: '1.7' } },
              '正在扫描实例文件…',
              h('div.faint', { style: { marginTop: '4px' } }, '正在计算文件哈希，实例较大时需要几秒钟。'),
            ),
          ),
        ),
        footer: [
          h('button.btn', {
            onclick: () => {
              scanCanceled = true;
              scanDone = true;
              clearTimeout(loadingTimer);
              if (loading) loading.close(false);
            },
          }, '取消'),
        ],
      });
    }, 150);
    let scan;
    try {
      scan = await window.smcl.domainPackScan(instance.dir, instance.id);
    } catch (e) {
      scanDone = true;
      clearTimeout(loadingTimer);
      publishScanning = false;
      if (loading) loading.close(false);
      return window.Toast.error(String(e.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    }
    scanDone = true;
    clearTimeout(loadingTimer);
    publishScanning = false;
    if (scanCanceled) return;
    if (loading) loading.close(true);
    if (!(await ensureToken(domain))) return;

    const servers = ((domain.manifest && domain.manifest.servers) || []).filter((server) => server.visible !== false);
    const markerPacks = (scan.marker && Array.isArray(scan.marker.packs)) ? scan.marker.packs : [];
    const existingFor = (serverId) => markerPacks.find((entry) => entry.serverId === serverId) || null;
    const boundServers = new Set(markerPacks.map((entry) => entry.serverId));
    const initialServer = servers.find((server) => boundServers.has(server.id)) || servers[0] || null;
    const initialExisting = initialServer ? existingFor(initialServer.id) : null;
    const defaultName = (initialExisting && initialExisting.packName) || instance.displayName || instance.id;

    const name = h('input.input', { value: defaultName, maxlength: '80' });
    const desc = h('input.input', { placeholder: '整合包介绍（可选）' });
    const serverSel = h('select.select', { style: { width: '100%' } },
      ...servers.map((server) => h('option', {
        value: server.id,
        selected: initialServer && initialServer.id === server.id,
      }, server.name + (server.pack ? `（已绑定：${server.pack.name}）` : ''))),
    );
    let policy = initialExisting && initialExisting.policy === 'required' ? 'required' : 'optional';
    let minJava = Number(initialExisting && initialExisting.minJava) || 0;
    if (!MIN_JAVA_OPTIONS.includes(Number(minJava))) minJava = 0;
    const minJavaSel = h('select.select', { style: { width: '100%' } },
      ...MIN_JAVA_OPTIONS.map((value) => h('option', { value: String(value), selected: Number(minJava) === value },
        value ? `Java ${value}+` : '不设置')),
    );
    const serverInfo = h('div.faint', { style: { marginTop: '6px', lineHeight: '1.7' } });
    const takeover = h('input', { type: 'checkbox' });
    const takeoverWrap = h('label', {
      style: {
        display: 'none', alignItems: 'center', gap: '7px', marginTop: '6px',
        padding: '8px 10px', border: '1px solid var(--card-border)', borderRadius: '9px',
        cursor: 'pointer', fontSize: '12.5px',
      },
    }, takeover, h('span', null, '用当前实例接管该服务器现有整合包'));
    const notes = h('input.input', { placeholder: '本次版本说明（可选，如：更新模组列表）' });
    let nameTouched = false;
    name.addEventListener('input', () => { nameTouched = true; });

    const policyCards = [];
    const setPolicy = (value) => {
      policy = value;
      for (const card of policyCards) {
        card.el.style.borderColor = card.value === value ? 'var(--accent)' : 'var(--card-border)';
        card.el.style.background = card.value === value ? 'var(--accent-soft)' : 'transparent';
      }
    };
    const policyCard = (value, title, detail) => {
      const el = h('div', {
        style: {
          padding: '12px', border: '1px solid var(--card-border)', borderRadius: '12px',
          cursor: 'pointer', marginTop: '8px', transition: 'border-color .15s, background .15s',
        },
        onclick: () => setPolicy(value),
      },
        h('div', { style: { fontWeight: '650', fontSize: '13.5px' } }, title),
        h('div.faint', { style: { marginTop: '4px', lineHeight: '1.6' } }, detail),
      );
      policyCards.push({ el, value });
      return el;
    };

    const applySelectedServer = () => {
      const existing = existingFor(serverSel.value);
      const selectedServer = servers.find((server) => server.id === serverSel.value) || null;
      const bound = selectedServer && selectedServer.pack;
      takeoverWrap.style.display = !existing && bound ? 'flex' : 'none';
      takeover.checked = Boolean(!existing && bound);
      if (existing) {
        serverInfo.textContent = `将更新该服务器上的「${existing.packName || existing.packId}」v${existing.version}。`;
        if (!nameTouched) name.value = existing.packName || instance.displayName || instance.id;
        setPolicy(existing.policy === 'required' ? 'required' : 'optional');
        minJavaSel.value = MIN_JAVA_OPTIONS.includes(Number(existing.minJava)) ? String(existing.minJava) : '0';
      } else if (bound) {
        serverInfo.textContent = `该服务器已绑定「${bound.name}」；勾选“接管”会用当前实例更新它，不勾选则新建一个包。`;
        if (!nameTouched) name.value = bound.name || instance.displayName || instance.id;
        setPolicy(bound.policy === 'required' ? 'required' : 'optional');
        minJavaSel.value = MIN_JAVA_OPTIONS.includes(Number(bound.minJava)) ? String(bound.minJava) : '0';
      } else {
        serverInfo.textContent = '该服务器还没有本实例的整合包：发布会新建一个包。';
        if (!nameTouched) name.value = instance.displayName || instance.id;
        setPolicy('optional');
        minJavaSel.value = '0';
      }
    };
    serverSel.addEventListener('change', applySelectedServer);

    const boundText = markerPacks
      .map((entry) => {
        const server = servers.find((item) => item.id === entry.serverId);
        return `${server ? server.name : entry.serverId} v${entry.version}`;
      })
      .join(' · ');
    const info = h('div.muted', { style: { lineHeight: '1.8' } },
      `实例：${scan.instance.name} · ${scan.instance.mcVersion || '未知版本'} · ${scan.instance.loader || '原版'}`,
      h('br'),
      `文件：${scan.fileCount} 个 · ${fmtSize(scan.totalSize)}`,
      boundText ? h('span', null, h('br'), `已发布：${boundText}`) : null,
    );
    // 发布文件选择：按目录树勾选文件夹/文件；默认全选。
    const allPaths = scan.files.map((file) => file.path);
    const fileSizes = new Map(scan.files.map((file) => [file.path, Number(file.size) || 0]));
    const essentialTop = new Set(['mods', 'config', 'defaultconfigs', 'kubejs', 'scripts', 'patchouli_books']);
    const isEssential = (path) => {
      const top = String(path || '').split('/')[0];
      return essentialTop.has(top) || path === 'servers.dat';
    };
    // 默认只勾选能启动/进服所需的最小集合；world、日志、截图等都是可选。
    const selected = new Set(allPaths.filter(isEssential));
    const rootNode = { name: '', path: '', dirs: new Map(), files: [], depth: 0 };
    for (const file of scan.files) {
      const parts = file.path.split('/');
      let node = rootNode;
      for (let index = 0; index < parts.length - 1; index += 1) {
        const name = parts[index];
        if (!node.dirs.has(name)) {
          node.dirs.set(name, {
            name,
            path: node.path ? node.path + '/' + name : name,
            dirs: new Map(),
            files: [],
            depth: node.depth + 1,
          });
        }
        node = node.dirs.get(name);
      }
      node.files.push({ name: parts[parts.length - 1], path: file.path });
    }
    const pathsUnder = (node, out = []) => {
      for (const file of node.files) out.push(file.path);
      for (const child of node.dirs.values()) pathsUnder(child, out);
      return out;
    };
    const fileChecks = new Map();
    const dirChecks = [];
    const syncTree = (node) => {
      for (const child of node.dirs.values()) syncTree(child);
      if (!node.path) return;
      const paths = pathsUnder(node);
      const picked = paths.filter((path) => selected.has(path)).length;
      const record = dirChecks.find((entry) => entry.node === node);
      if (record) {
        record.el.checked = paths.length > 0 && picked === paths.length;
        record.el.indeterminate = picked > 0 && picked < paths.length;
      }
    };
    const selectedSize = () => allPaths.reduce(
      (sum, path) => selected.has(path) ? sum + (fileSizes.get(path) || 0) : sum, 0,
    );
    const pickerSummary = h('div.faint', { style: { marginTop: '6px' } });
    const syncSummary = () => {
      pickerSummary.textContent = `已选 ${selected.size} / ${allPaths.length} 个文件 · ${fmtSize(selectedSize())}`;
    };
    const renderTree = (node, host) => {
      for (const child of [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = pathsUnder(child).every((path) => selected.has(path));
        const summary = h('summary', { style: { cursor: 'pointer', padding: '2px 0' } },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
            cb, h('span', null, '📁 ' + child.name),
            h('span.faint', null, `（${pathsUnder(child).length} 个文件）`),
          ),
        );
        const content = h('div', { style: { marginLeft: '18px' } });
        const details = h('details', null, summary, content);
        details.open = false;
        cb.addEventListener('change', () => {
          const paths = pathsUnder(child);
          if (cb.checked) paths.forEach((path) => selected.add(path));
          else paths.forEach((path) => selected.delete(path));
          for (const path of paths) {
            const fileCheck = fileChecks.get(path);
            if (fileCheck) fileCheck.checked = selected.has(path);
          }
          syncTree(rootNode);
          syncSummary();
        });
        dirChecks.push({ node: child, el: cb });
        host.append(details);
        renderTree(child, content);
      }
      for (const file of node.files.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = selected.has(file.path);
        const row = h('label', {
          style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', cursor: 'pointer' },
        },
          cb,
          h('span.ellipsis', { title: file.path, style: { flex: '1' } }, file.name),
          h('span.faint', null, fmtSize(fileSizes.get(file.path) || 0)),
        );
        cb.addEventListener('change', () => {
          if (cb.checked) selected.add(file.path);
          else selected.delete(file.path);
          syncTree(rootNode);
          syncSummary();
        });
        fileChecks.set(file.path, cb);
        host.append(row);
      }
    };
    const treeBox = h('div', {
      style: {
        maxHeight: '260px', overflow: 'auto', marginTop: '6px', padding: '8px 10px',
        border: '1px solid var(--card-border)', borderRadius: '10px',
        background: 'rgba(0,0,0,0.12)', fontSize: '12.5px',
      },
    });
    renderTree(rootNode, treeBox);
    const selectAll = () => {
      allPaths.forEach((path) => selected.add(path));
      for (const cb of fileChecks.values()) cb.checked = true;
      syncTree(rootNode);
      syncSummary();
    };
    const selectNone = () => {
      selected.clear();
      for (const cb of fileChecks.values()) cb.checked = false;
      syncTree(rootNode);
      syncSummary();
    };
    syncTree(rootNode);
    syncSummary();
    const filePicker = h('div.field.mt-8', null,
      h('span.field-label', null, '发布文件（可勾选文件夹）'),
      h('div.row', { style: { gap: '6px', marginTop: '4px' } },
        h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: selectAll }, '全选'),
        h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: selectNone }, '全不选'),
        h('span.faint', { style: { marginLeft: '6px' } }, '取消勾选的文件不会上传，也不会出现在新版本清单里。'),
      ),
      h('div.faint', { style: { marginTop: '4px' } }, 'MineKUmusic 的个人登录凭据（qq_session.json / netease_cookie.txt）会自动排除，不会上传。'),
      treeBox,
      pickerSummary,
    );
    const includeSettings = h('input', { type: 'checkbox' });
    const settingsRow = h('label', {
      style: {
        display: 'flex', alignItems: 'center', gap: '7px', marginTop: '8px',
        padding: '8px 10px', border: '1px solid var(--card-border)', borderRadius: '9px',
        cursor: 'pointer', fontSize: '12.5px',
      },
    }, includeSettings, h('span', null,
      '包含游戏设置（options.txt / 光影设置，下载后打开就是发布者当前设置）'));

    const progressText = h('div.faint', { style: { minHeight: '20px', marginTop: '8px' } });
    const progressBar = h('div.progress-bar', { style: { width: '0%' } });
    const progressWrap = h('div.progress', { style: { display: 'none', marginTop: '8px' } }, progressBar);
    const errorBox = h('div', { style: { display: 'none', marginTop: '8px', color: '#ff8d92', fontSize: '12.5px' } });

    let modal = null;
    let finished = false;
    let publishing = false;
    let modalClosed = false;
    let card = null;
    let cardText = null;
    let cardBar = null;
    let cardPct = null;
    let lastProgress = null;
    const okBtn = h('button.btn.btn-primary.pressable', { onclick: () => submit() }, '开始发布');
    const cancelBtn = h('button.btn', { onclick: () => modal.close(false) }, '取消');

    const percentOf = (p) => {
      if (!p) return 0;
      if (p.stage === 'upload' && p.total) return Math.min(100, Math.round(((p.uploaded || 0) / p.total) * 100));
      if (p.stage === 'files' && p.total) return Math.min(100, Math.round(((p.done || 0) / p.total) * 100));
      return Math.max(0, Math.min(100, Number(p.percent) || 0));
    };

    const applyProgress = (p) => {
      if (p) lastProgress = p;
      if (!lastProgress) return;
      const pct = percentOf(lastProgress);
      const message = lastProgress.message || '处理中…';
      progressWrap.style.display = 'block';
      progressBar.style.width = pct + '%';
      progressText.textContent = message;
      if (card) {
        cardBar.style.width = pct + '%';
        cardPct.textContent = Math.round(pct) + '%';
        cardText.textContent = message;
      }
    };

    const ensurePublishCard = () => {
      if (card) return card;
      cardText = h('div.faint', { style: { minHeight: '22px', lineHeight: '1.7' } }, '准备发布…');
      cardBar = h('div.progress-bar', { style: { width: '0%' } });
      cardPct = h('span.pack-task-pct', null, '0%');
      const close = h('button.iconbtn', {
        title: '收起（后台继续发布）',
        onclick: (e) => {
          e.stopPropagation();
          if (card) card.remove();
          card = null;
        },
      }, '×');
      card = h('div.task-card.pack-task-card', null,
        h('div.row', { style: { gap: '6px' } },
          h('div.task-title.grow', null, h('span.task-ico', null, '⬆'), '发布整合包', cardPct),
          close,
        ),
        h('div.pack-task-body', null,
          cardText,
          h('div.progress', { style: { marginTop: '10px' } }, cardBar),
        ),
      );
      document.body.append(card);
      applyProgress();
      return card;
    };

    const unsub = window.smcl.onDomainPackProgress((p) => {
      if (!p || p.task !== 'publish') return;
      applyProgress(p);
    });

    async function submit() {
      if (finished) { modal.close(true); return; }
      if (!servers.length) return window.Toast.warn('当前域还没有服务器，请先在域管理添加服务器');
      if (!serverSel.value) return window.Toast.warn('请选择绑定服务器');
      if (!selected.size) return window.Toast.warn('请至少勾选一个要上传的文件或文件夹');
      publishing = true;
      cancelBtn.textContent = '后台运行';
      cancelBtn.title = '关闭窗口，发布继续在后台进行';
      okBtn.disabled = true;
      okBtn.textContent = '发布中…';
      errorBox.style.display = 'none';
      try {
        const selectedServer = servers.find((server) => server.id === serverSel.value) || null;
        const existingLocal = existingFor(serverSel.value);
        const targetPackId = !existingLocal && takeover.checked && selectedServer && selectedServer.pack
          ? selectedServer.pack.id : '';
        const result = await window.smcl.domainPackPublish({
          domainId: domain.id,
          dir: instance.dir,
          instanceId: instance.id,
          serverId: serverSel.value,
          policy,
          minJava: Number(minJavaSel.value) || 0,
          notes: notes.value.trim(),
          name: name.value.trim() || instance.id,
          description: desc.value.trim(),
          files: Array.from(selected),
          packId: targetPackId,
          includeSettings: includeSettings.checked,
        });
        finished = true;
        publishing = false;
        const diff = result.diff || {};
        const summary = `发布成功：v${result.pack && result.pack.latestVersion ? result.pack.latestVersion : ''} · 新增 ${diff.added || 0} / 修改 ${diff.modified || 0} / 移动 ${diff.moved || 0} / 删除 ${diff.deleted || 0}`;
        progressBar.style.width = '100%';
        progressText.textContent = summary;
        if (card) {
          cardBar.style.width = '100%';
          cardPct.textContent = '100%';
          cardText.textContent = summary;
          setTimeout(() => {
            if (card) { card.remove(); card = null; }
          }, 2200);
        }
        okBtn.textContent = '完成';
        okBtn.disabled = false;
        window.Toast.success('整合包已发布');
        unsub();
        // 发布完成自动关闭弹窗；如果用户已经转入后台，就只更新后台任务卡。
        if (!modalClosed) modal.close(true);
        try {
          await window.smcl.domainsRefresh(domain.id);
          if (window.DomainContext && window.DomainContext.reloadState) await window.DomainContext.reloadState();
        } catch {}
        window.app.reloadView();
      } catch (e) {
        publishing = false;
        okBtn.disabled = false;
        okBtn.textContent = '开始发布';
        cancelBtn.textContent = '取消';
        cancelBtn.title = '';
        const message = String(e.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').replace(/^Error:\s*/, '');
        errorBox.textContent = message;
        errorBox.style.display = 'block';
        if (card) {
          card.classList.add('fail');
          cardPct.textContent = '失败';
          cardText.textContent = message;
        }
        if (modalClosed) {
          window.Toast.error(message);
          unsub();
        }
      }
    }

    modal = window.Modal.open({
      title: '发布整合包到域',
      body: (el) => el.append(
        info,
        h('div.field.mt-12', null, h('span.field-label', null, '整合包名称'), name),
        h('div.field.mt-8', null, h('span.field-label', null, '介绍'), desc),
        h('div.field.mt-8', null, h('span.field-label', null, '绑定服务器'), serverSel, takeoverWrap, serverInfo),
        h('div.field-label', { style: { marginTop: '12px' } }, '绑定方式'),
        policyCard('required', '必装整合包', '玩家进服前必须安装；未安装时引导新建实例并安装，已安装时自动更新。'),
        policyCard('optional', '原版增强包（不绑定）', '只作为可选资源发布；玩家首次进服不会提示下载，服务器页面也显示未绑定整合包。'),
        filePicker,
        settingsRow,
        h('div.field.mt-8', null, h('span.field-label', null, '最低 Java 版本'), minJavaSel),
        h('div.field.mt-8', null, h('span.field-label', null, '版本说明'), notes),
        progressText,
        progressWrap,
        errorBox,
      ),
      footer: [cancelBtn, okBtn],
    });
    applySelectedServer();
    modal.then(() => {
      modalClosed = true;
      if (publishing) {
        ensurePublishCard();
        window.Toast.info('已转入后台发布，完成后会提示');
      } else {
        unsub();
      }
      if (!finished) okBtn.textContent = '开始发布';
    });
  }

  window.PublishPack = { open: openPublish };
})();
