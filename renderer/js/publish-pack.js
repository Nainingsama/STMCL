'use strict';
/**
 * 把版本隔离实例发布为当前域的服务器整合包。
 * 首次发布需要皮肤站「域管理」生成的发布令牌；之后按文件哈希做增量上传。
 * 发布前会与站点上已发布版本对比：默认只显示新增/修改项目，
 * 旧版本文件的去留放到单独的「旧版本文件管理」里选择。
 * 默认勾选必装内容，隐私项默认不勾选。
 */
(function () {
  const { h, fmtSize } = window.Dom;

  const MIN_JAVA_OPTIONS = [0, 8, 11, 16, 17, 21, 25, 26];
  const ESSENTIAL_TOP = new Set(['mods', 'config', 'defaultconfigs', 'kubejs', 'scripts', 'patchouli_books', 'libraries', 'confluxmap', 'data']);
  const ESSENTIAL_FILES = new Set(['servers.dat', 'servers.dat_old']);
  const PRIVATE_DEFAULT_DIRS = ['config/dangomusic/', 'config/confluxmap/'];
  const PRIVATE_DEFAULT_FILES = new Set(['command_history.txt', 'usercache.json', 'hotbar.nbt']);
  const PRIVATE_DEFAULT_RE = /(?:^|\/)[^/]*(?:qq_session|netease_cookie|credential|password|passwd|secret|token|cookie|session|account|login|authlib)[^/]*\.(?:json|json5|txt|toml|ya?ml|properties|ini|cfg)$/i;
  let publishScanning = false;

  function normalizeRelPath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  }

  /** 个人隐私项：默认不自动勾选（用户仍可手动单独勾选）。 */
  function isPrivateDefaultPath(path) {
    const rel = normalizeRelPath(path);
    if (!rel) return false;
    if (PRIVATE_DEFAULT_FILES.has(rel)) return true;
    const lower = rel.toLowerCase();
    if (PRIVATE_DEFAULT_DIRS.some((prefix) => lower.startsWith(prefix))) return true;
    return PRIVATE_DEFAULT_RE.test(rel);
  }

  /** 必装内容：默认勾选，但隐私项除外。 */
  function isEssentialPath(path) {
    const rel = normalizeRelPath(path);
    if (!rel || isPrivateDefaultPath(rel)) return false;
    const top = rel.split('/')[0];
    return ESSENTIAL_TOP.has(top) || ESSENTIAL_FILES.has(rel);
  }

  function defaultEssentialSelection(files) {
    return new Set((files || []).filter((file) => isEssentialPath(file && file.path)).map((file) => file.path));
  }

  function messageOf(error) {
    return String((error && error.message) || error || '')
      .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
      .replace(/^Error:\s*/, '');
  }

  function instanceMetaSignature(instance) {
    const v = instance && typeof instance === 'object' ? instance : {};
    return [v.name || '', v.mcVersion || '', v.loader || '', v.loaderVersion || '', Number(v.javaMajor) || 0, v.icon || '']
      .map((x) => String(x)).join('\u0000');
  }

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
                window.Toast.error(messageOf(e));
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

  /** 递归收集目录树下所有文件路径 */
  function pathsUnder(node, out = []) {
    for (const file of node.files) out.push(file.path);
    for (const child of node.dirs.values()) pathsUnder(child, out);
    return out;
  }

  /** 把扁平文件列表构造成按目录分组的树 */
  function makeTree(files) {
    const root = { name: '', path: '', dirs: new Map(), files: [], depth: 0 };
    for (const file of files) {
      const parts = String(file.path || '').split('/').filter(Boolean);
      if (!parts.length) continue;
      let node = root;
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
      node.files.push(file);
    }
    return root;
  }

  function openPublish(instance) {
    return (async () => {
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
        return window.Toast.error(messageOf(e));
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
      const markerBoundServer = servers.find((server) => boundServers.has(server.id)) || null;
      const markerBindingMissing = markerPacks.length > 0 && !markerBoundServer;
      // 绝不静默回退到第一个服务器：否则会把其他服务器的整合包当成当前实例的发布目标。
      const initialServer = markerBoundServer;
      const initialExisting = initialServer ? existingFor(initialServer.id) : null;
      const defaultName = (initialExisting && initialExisting.packName) || instance.displayName || instance.id;

      const name = h('input.input', { value: defaultName, maxlength: '80' });
      const desc = h('input.input', { placeholder: '整合包介绍（可选）' });
      const serverSel = h('select.select', { style: { width: '100%' } });
      if (!initialServer) serverSel.append(h('option', { value: '', selected: true }, '请选择要绑定的服务器'));
      for (const server of servers) {
        serverSel.append(h('option', {
          value: server.id,
          selected: Boolean(initialServer && initialServer.id === server.id),
        }, server.name + (server.pack ? `（已绑定：${server.pack.name}）` : '')));
      }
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

      // ---------------- 与站点已发布版本的对比状态 ----------------
      let targetPackId = '';
      let remotePack = null;
      let remoteVersions = [];
      let remoteLoading = false;
      let versionsLoading = false;
      let remoteError = '';
      let versionsError = '';
      let compareSeq = 0;
      let compareData = { oldFiles: [], oldByPath: new Map(), added: [], modified: [], unchanged: [] };
      const instanceMetadataChanged = () => Boolean(remotePack)
        && instanceMetaSignature(scan.instance) !== instanceMetaSignature(remotePack.instance);
      let selected = defaultEssentialSelection(scan.files);
      let removed = new Set();
      let publishing = false;
      let cancelRequested = false;
      let publishCancelKey = '';

      const compareBox = h('div', { style: { marginTop: '8px' } });
      const removalWrap = h('div', {
        style: {
          display: 'none', marginTop: '10px', padding: '10px 12px',
          border: '1px solid var(--card-border)', borderRadius: '10px',
          background: 'rgba(255, 255, 255, 0.025)',
        },
      });
      const versionsWrap = h('div', { style: { marginTop: '4px' } });

      const resolveTargetPackId = () => {
        const existing = existingFor(serverSel.value);
        if (existing && existing.packId) return String(existing.packId);
        const server = servers.find((item) => item.id === serverSel.value) || null;
        if (server && server.pack && takeover.checked) return String(server.pack.id || '');
        return '';
      };

      const applySelectedServer = () => {
        const existing = existingFor(serverSel.value);
        const selectedServer = servers.find((server) => server.id === serverSel.value) || null;
        const bound = selectedServer && selectedServer.pack;
        takeoverWrap.style.display = !existing && bound ? 'flex' : 'none';
        // 接管其他服务器已绑定的整合包必须由用户明确勾选，绝不默认勾选。
        takeover.checked = false;
        if (!selectedServer) {
          serverInfo.textContent = markerBindingMissing
            ? '当前实例原先绑定的服务器已不存在，请手动选择要发布到的服务器（不会自动覆盖其他服务器）。'
            : '请先选择要绑定到的服务器。';
          loadRemote('');
          return;
        }
        if (existing) {
          serverInfo.textContent = `将更新该服务器上的「${existing.packName || existing.packId}」。发布前会先与站点最新版本对比。`;
          if (!nameTouched) name.value = existing.packName || instance.displayName || instance.id;
          setPolicy(existing.policy === 'required' ? 'required' : 'optional');
          minJavaSel.value = MIN_JAVA_OPTIONS.includes(Number(existing.minJava)) ? String(existing.minJava) : '0';
        } else if (bound) {
          serverInfo.textContent = `该服务器已绑定「${bound.name}」；默认不会修改它。如需用当前实例覆盖更新，请手动勾选下方“接管”选项；否则请选择其他服务器。`;
          if (!nameTouched) name.value = bound.name || instance.displayName || instance.id;
          setPolicy(bound.policy === 'required' ? 'required' : 'optional');
          minJavaSel.value = MIN_JAVA_OPTIONS.includes(Number(bound.minJava)) ? String(bound.minJava) : '0';
        } else {
          serverInfo.textContent = '该服务器还没有本实例的整合包：发布会新建一个包。';
          if (!nameTouched) name.value = instance.displayName || instance.id;
          setPolicy('optional');
          minJavaSel.value = '0';
        }
        loadRemote(resolveTargetPackId());
      };
      serverSel.addEventListener('change', applySelectedServer);
      takeover.addEventListener('change', () => loadRemote(resolveTargetPackId()));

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

      // 更新提示/次要文案
      const compareHint = h('div.faint', { style: { marginTop: '6px', lineHeight: '1.65' } });

      function buildCompareData() {
        const oldFiles = (remotePack && Array.isArray(remotePack.files) ? remotePack.files : [])
          .map((file) => ({
            path: String(file && file.path || ''),
            hash: String(file && file.hash || '').toLowerCase(),
            size: Number(file && file.size) || 0,
          }))
          .filter((file) => file.path);
        const oldByPath = new Map(oldFiles.map((file) => [file.path, file]));
        const added = [];
        const modified = [];
        const unchanged = [];
        for (const file of scan.files) {
          const old = oldByPath.get(file.path);
          if (!old) added.push(file);
          else if (String(old.hash).toLowerCase() !== String(file.hash).toLowerCase()
            || Number(old.size) !== Number(file.size)) modified.push(file);
          else unchanged.push(file);
        }
        compareData = { oldFiles, oldByPath, added, modified, unchanged };
        // 更新发布默认勾选新增/修改项，但隐私项默认不勾选，需要手动确认后再上传。
        selected = new Set([...added, ...modified]
          .filter((file) => !isPrivateDefaultPath(file.path))
          .map((file) => file.path));
        removed = new Set();
      }

      function mountFileTree(host, files, options) {
        window.Dom.clear(host);
        if (!files.length) {
          host.append(h('div.faint', { style: { padding: '6px 2px' } }, options.emptyText || '没有文件'));
          return;
        }
        const root = makeTree(files);
        const folderRecords = new Map();
        const fileRecords = new Map();
        const selectableUnder = (node) => pathsUnder(node).filter((path) => !isPrivateDefaultPath(path));
        const syncFolders = (node) => {
          for (const child of node.dirs.values()) syncFolders(child);
          if (!node.path) return;
          const record = folderRecords.get(node);
          if (!record) return;
          const paths = pathsUnder(node);
          const picked = paths.filter((path) => options.selected.has(path)).length;
          record.el.checked = paths.length > 0 && picked === paths.length;
          record.el.indeterminate = picked > 0 && picked < paths.length;
        };
        const renderNode = (node, parentEl) => {
          for (const child of [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
            const cb = h('input', { type: 'checkbox' });
            const allPaths = pathsUnder(child);
            const paths = allPaths.filter((path) => !isPrivateDefaultPath(path));
            const hasPrivate = allPaths.length > paths.length;
            const summary = h('summary', { style: { cursor: 'pointer', padding: '2px 0' } },
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                cb,
                h('span', null, '📁 ' + child.name),
                h('span.faint', null, `（${allPaths.length} 项${hasPrivate ? ' · 含隐私' : ''}）`),
              ),
            );
            const content = h('div', { style: { marginLeft: '18px' } });
            const details = h('details', null, summary, content);
            details.open = false;
            cb.addEventListener('click', (e) => e.stopPropagation());
            cb.addEventListener('change', () => {
              if (cb.checked) paths.forEach((path) => options.selected.add(path));
              else paths.forEach((path) => options.selected.delete(path));
              for (const path of paths) {
                const check = fileRecords.get(path);
                if (check) check.checked = options.selected.has(path);
              }
              syncFolders(root);
              if (options.onChanged) options.onChanged();
            });
            folderRecords.set(child, { el: cb });
            parentEl.append(details);
            renderNode(child, content);
          }
          for (const file of node.files.slice().sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))) {
            const cb = h('input', { type: 'checkbox' });
            cb.checked = options.selected.has(file.path);
            const name = String(file.path).split('/').pop();
            const privateItem = isPrivateDefaultPath(file.path);
            const row = h('label', {
              title: file.path + (privateItem ? '（隐私项，默认不勾选）' : ''),
              style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', cursor: 'pointer' },
            },
              cb,
              h('span.ellipsis', { style: { flex: '1' } }, name),
              privateItem ? h('span.badge.badge-orange', { title: '个人隐私项，默认不勾选；手动勾选后才会公开上传' }, '隐私') : null,
              options.badgeOf ? options.badgeOf(file.path) : null,
              h('span.faint', null, fmtSize(Number(file.size) || 0)),
            );
            cb.addEventListener('change', () => {
              if (cb.checked) options.selected.add(file.path);
              else options.selected.delete(file.path);
              syncFolders(root);
              if (options.onChanged) options.onChanged();
            });
            fileRecords.set(file.path, cb);
            parentEl.append(row);
          }
        };
        const box = h('div', {
          style: {
            maxHeight: '250px', overflow: 'auto', marginTop: '6px', padding: '8px 10px',
            border: '1px solid var(--card-border)', borderRadius: '10px',
            background: 'rgba(0,0,0,0.12)', fontSize: '12.5px',
          },
        });
        renderNode(root, box);
        syncFolders(root);
        host.append(box);
      }

      function renderCompareUI() {
        window.Dom.clear(compareBox);
        window.Dom.clear(removalWrap);
        window.Dom.clear(compareHint);
        removalWrap.style.display = 'none';
        if (remoteLoading) {
          compareHint.textContent = '正在读取站点已发布版本并对比实例文件…';
          compareBox.append(h('div.row', { style: { gap: '8px', alignItems: 'center', padding: '6px 0' } },
            h('span.spinner'), h('span.faint', null, '正在对比现有整合包…')));
          return;
        }
        if (remoteError) {
          compareHint.textContent = '读取已发布版本失败，暂时无法安全生成新版本清单。';
          compareBox.append(
            h('div', { style: { padding: '8px 10px', borderRadius: '8px', background: 'rgba(229,72,77,.1)', color: '#ff8d92', fontSize: '12.5px', lineHeight: '1.7' } }, remoteError),
            h('div.row', { style: { marginTop: '6px' } },
              h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => loadRemote(targetPackId) }, '重新读取')),
          );
          return;
        }

        const oldVersion = remotePack
          ? (Number(remotePack.version && remotePack.version.version) || Number(remotePack.latestVersion) || 0)
          : 0;
        const nextVersion = oldVersion > 0 ? oldVersion + 1 : 1;
        const changed = remotePack ? [...compareData.added, ...compareData.modified] : scan.files.slice();
        const localByPath = new Map(scan.files.map((file) => [file.path, file]));
        const addedSet = new Set(compareData.added.map((file) => file.path));
        const modifiedSet = new Set(compareData.modified.map((file) => file.path));
        const mainHost = h('div');
        const mainSummary = h('div.faint', { style: { marginTop: '6px' } });
        let removalSummaryEl = null;
        let renderRemovalTree = null;

        const selectedSize = () => changed.reduce(
          (sum, file) => selected.has(file.path) ? sum + (Number(file.size) || 0) : sum, 0,
        );
        const updateSummaries = () => {
          if (remotePack) {
            const kept = Math.max(0, compareData.oldFiles.length - removed.size);
            mainSummary.textContent = `已选变更 ${selected.size} / ${changed.length} 项 · ${fmtSize(selectedSize())} · 旧版保留 ${kept} 项`
              + (removed.size ? ` · 计划移除 ${removed.size} 项` : '')
              + (instanceMetadataChanged() ? ' · 图标/实例信息有更新' : '');
            if (removalSummaryEl) {
              const removedSize = compareData.oldFiles.reduce(
                (sum, file) => removed.has(file.path) ? sum + (Number(file.size) || 0) : sum, 0,
              );
              removalSummaryEl.textContent = `已选择移除 ${removed.size} 项 · ${fmtSize(removedSize)}（未勾选的旧版本文件默认保留）`;
            }
          } else {
            mainSummary.textContent = `已选 ${selected.size} / ${scan.files.length} 个文件 · ${fmtSize(selectedSize())}`;
          }
        };
        const mountMain = () => {
          mountFileTree(mainHost, changed, {
            selected,
            badgeOf: remotePack ? (path) => {
              if (addedSet.has(path)) return h('span.badge.badge-green', null, '新增');
              if (modifiedSet.has(path)) return h('span.badge.badge-orange', null, '修改');
              return null;
            } : null,
            onChanged: updateSummaries,
            emptyText: remotePack ? '与已发布版本相比没有新增或修改项目' : '没有可发布的文件',
          });
          updateSummaries();
        };

        if (remotePack) {
          compareHint.textContent = `与已发布 v${oldVersion} 对比：新增 ${compareData.added.length} · 修改 ${compareData.modified.length} · 未变化 ${compareData.unchanged.length}。发布后版本号自动递增为 v${nextVersion}。`
            + (instanceMetadataChanged() ? ' 图标或实例信息有更新，将随新版本一并保存。' : '');
          compareBox.append(
            h('div.row', { style: { gap: '6px', alignItems: 'center' } },
              h('span.field-label', null, `包内容（新增/修改）`),
              h('span.faint', null, `共 ${changed.length} 项，仅显示相对 v${oldVersion} 的新增与修改`),
            ),
            h('div.row', { style: { gap: '6px', marginTop: '4px' } },
              h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                changed.filter((file) => !isPrivateDefaultPath(file.path)).forEach((file) => selected.add(file.path));
                mountMain();
              } }, '全选（不含隐私）'),
              h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                selected.clear();
                mountMain();
              } }, '全不选'),
              h('span.faint', { style: { marginLeft: '6px' } }, '默认勾选新增/修改项，隐私项默认不勾选；取消勾选的变更不会写入新版本，未变化文件不显示，旧版本文件见下方管理'),
            ),
            mainHost,
            mainSummary,
            h('div.faint', { style: { marginTop: '4px' } }, '隐私项（个人账号、令牌、隐私配置、存档等）默认不勾选；MineKUmusic 已知登录凭据、config/dangomusic、config/confluxmap 等自动排除或默认不选，手动勾选后仍会公开上传。'),
          );

          const oldFiles = compareData.oldFiles;
          removalWrap.style.display = oldFiles.length ? 'block' : 'none';
          if (oldFiles.length) {
            let removalQuery = '';
            const removalHost = h('div');
            const filterInput = h('input.input', {
              placeholder: '筛选旧版本文件路径，例如 mods/',
              style: { fontSize: '12.5px', padding: '6px 9px' },
            });
            removalSummaryEl = h('div.faint', { style: { marginTop: '6px' } });
            renderRemovalTree = () => {
              const q = removalQuery.trim().toLowerCase();
              const list = q ? oldFiles.filter((file) => file.path.toLowerCase().includes(q)) : oldFiles;
              mountFileTree(removalHost, list, {
                selected: removed,
                badgeOf: (path) => localByPath.has(path) ? null : h('span.badge.badge-red', null, '本地已删除'),
                onChanged: updateSummaries,
                emptyText: '没有匹配的旧版本文件',
              });
              updateSummaries();
            };
            filterInput.addEventListener('input', () => {
              removalQuery = filterInput.value;
              renderRemovalTree();
            });
            const missingOld = () => oldFiles.filter((file) => !localByPath.has(file.path)).map((file) => file.path);
            removalWrap.append(
              h('div.row', { style: { gap: '6px', alignItems: 'center' } },
                h('span.field-label', null, `旧版本文件管理（旧版 v${oldVersion}，${oldFiles.length} 项）`),
                h('span.faint', null, '默认全部保留'),
              ),
              h('div.faint', { style: { marginTop: '4px', lineHeight: '1.65' } },
                '只有勾选的项目才会从新版本清单中移除，玩家更新时对应文件会被删除；不勾选则保留旧版本文件。'),
              h('div.row', { style: { gap: '6px', marginTop: '6px' } },
                filterInput,
              ),
              h('div.row', { style: { gap: '6px', marginTop: '4px' } },
                h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                  for (const path of missingOld()) removed.add(path);
                  renderRemovalTree();
                } }, '选中本地已删除项'),
                h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                  removed.clear();
                  renderRemovalTree();
                } }, '清除移除选择'),
              ),
              removalHost,
              removalSummaryEl,
            );
            renderRemovalTree();
          }
        } else {
          compareHint.textContent = `首次发布：发布后版本号自动为 v1；默认勾选必装目录并排除隐私项，可按需增删。`;
          compareBox.append(
            h('div.row', { style: { gap: '6px', alignItems: 'center' } },
              h('span.field-label', null, '包内容（首次发布）'),
              h('span.faint', null, `本地文件 ${scan.files.length} 个`),
            ),
            h('div.row', { style: { gap: '6px', marginTop: '4px' } },
              h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                scan.files.filter((file) => !isPrivateDefaultPath(file.path)).forEach((file) => selected.add(file.path));
                mountMain();
              } }, '全选（不含隐私）'),
              h('button.btn.btn-ghost.btn-xs', { type: 'button', onclick: () => {
                selected.clear();
                mountMain();
              } }, '全不选'),
              h('span.faint', { style: { marginLeft: '6px' } }, '默认勾选必装内容，隐私项默认不勾选；未勾选的文件不会上传，也不会出现在新版本清单里'),
            ),
            mainHost,
            mainSummary,
            h('div.faint', { style: { marginTop: '4px' } }, '隐私项（个人账号、令牌、隐私配置、存档等）默认不勾选；MineKUmusic 已知登录凭据、config/dangomusic、config/confluxmap 等自动排除或默认不选，手动勾选后仍会公开上传。'),
          );
        }
        mountMain();
      }

      async function withdrawVersion(v) {
        if (!v || publishing) return;
        const currentLatest = Math.max(0, ...remoteVersions.map((item) => Number(item.version) || 0));
        const remaining = remoteVersions.filter((item) => Number(item.version) !== Number(v.version));
        const nextLatest = remaining.length ? Math.max(...remaining.map((item) => Number(item.version) || 0)) : 0;
        const isLatest = Number(v.version) === currentLatest;
        const detail = isLatest
          ? (nextLatest > 0
            ? `撤回后 v${nextLatest} 将重新成为最新版本。`
            : '撤回后该整合包将没有已发布版本，新玩家不会再被引导下载。')
          : '该版本不是当前最新版本，撤回后会从历史版本列表移除。';
        const ok = await window.Modal.confirm({
          title: `撤回 v${v.version}`,
          message: '撤回后客户端不再把该版本当作更新目标；已安装的实例保持当前版本。',
          detail,
          danger: true,
          okText: '撤回',
        });
        if (!ok) return;
        try {
          await window.smcl.domainPackWithdraw({
            domainId: domain.id,
            packId: targetPackId,
            version: Number(v.version) || 0,
          });
          window.Toast.success(`已撤回 v${v.version}`);
          await loadRemote(targetPackId);
          try {
            await window.smcl.domainsRefresh(domain.id);
            if (window.DomainContext && window.DomainContext.reloadState) await window.DomainContext.reloadState();
          } catch {}
        } catch (e) {
          window.Toast.error(messageOf(e));
        }
      }

      function renderVersionsUI() {
        window.Dom.clear(versionsWrap);
        if (!targetPackId) {
          versionsWrap.append(h('div.faint', { style: { lineHeight: '1.7' } }, '首次发布，发布后已发布版本会显示在这里。'));
          return;
        }
        if (versionsLoading) {
          versionsWrap.append(h('div.row', { style: { gap: '8px', alignItems: 'center', padding: '4px 0' } },
            h('span.spinner'), h('span.faint', null, '正在读取已发布版本…')));
          return;
        }
        if (versionsError) {
          const rawError = String(versionsError || '');
          const packMissing = /整合包不存在|版本不存在/.test(rawError);
          const unsupported = !packMissing
            && (/接口不存在|not[ _-]?found|HTTP\s*404/i.test(rawError));
          const authProblem = /请先登录|unauthorized|发布令牌.*(?:无效|过期|缺少)|令牌.*(?:无效|过期)|缺少发布令牌/i.test(rawError);
          const text = authProblem
            ? '发布令牌无效或已过期，无法读取已发布版本；请重新填写发布令牌。'
            : unsupported
              ? '当前域皮肤站的 launcher-domain 插件版本较旧（需 1.0.12+），暂不支持查看/撤回历史版本（不影响发布新版本）。'
              : '读取已发布版本失败：' + rawError;
          versionsWrap.append(
            h('div.faint', { style: { lineHeight: '1.7', color: authProblem ? '#ffb86c' : '' } }, text),
            h('div.row', { style: { marginTop: '4px' } },
              h('button.btn.btn-ghost.btn-xs', {
                type: 'button',
                onclick: async () => {
                  if (authProblem) {
                    const token = await promptToken(domain);
                    if (!token) return;
                  }
                  loadRemote(targetPackId);
                },
              }, authProblem ? '重新填写令牌' : '重试')),
          );
          return;
        }
        if (!remoteVersions.length) {
          versionsWrap.append(h('div.faint', { style: { lineHeight: '1.7' } }, '该整合包还没有已发布版本。'));
          return;
        }
        const maxVersion = Math.max(0, ...remoteVersions.map((item) => Number(item.version) || 0));
        const sorted = remoteVersions.slice().sort((a, b) => Number(b.version) - Number(a.version));
        const list = h('div.col', { style: { gap: '6px' } });
        for (const v of sorted) {
          const latest = v.latest || Number(v.version) === maxVersion;
          const dateText = v.createdAt ? String(v.createdAt).slice(0, 10) : '';
          const metaBits = [dateText, v.fileCount ? `${v.fileCount} 个文件` : '', v.totalSize ? fmtSize(v.totalSize) : ''].filter(Boolean).join(' · ');
          const btn = h('button.btn.btn-danger.btn-xs', {
            type: 'button',
            onclick: () => withdrawVersion(v),
          }, '撤回');
          list.append(h('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '8px',
              padding: '8px 10px', border: '1px solid var(--card-border)', borderRadius: '9px',
              background: 'rgba(255,255,255,0.03)',
            },
          },
            h('div.grow', { style: { minWidth: 0 } },
              h('div.row', { style: { gap: '6px', alignItems: 'center' } },
                h('strong', null, 'v' + (v.version || 0)),
                latest ? h('span.badge.badge-green', null, '当前') : null,
                h('span.faint', null, metaBits),
              ),
              v.notes ? h('div.faint', { style: { marginTop: '2px', lineHeight: '1.5' } }, v.notes) : null,
            ),
            btn,
          ));
        }
        versionsWrap.append(
          h('div.faint', { style: { marginBottom: '6px', lineHeight: '1.65' } },
            '撤回后客户端不再把该版本当作更新目标；已安装的实例保持当前版本。'),
          list,
        );
      }

      async function loadRemote(packId) {
        const seq = ++compareSeq;
        targetPackId = String(packId || '');
        remotePack = null;
        remoteVersions = [];
        remoteError = '';
        versionsError = '';
        remoteLoading = Boolean(targetPackId);
        versionsLoading = Boolean(targetPackId);
        compareData = { oldFiles: [], oldByPath: new Map(), added: [], modified: [], unchanged: [] };
        if (!targetPackId) {
          selected = defaultEssentialSelection(scan.files);
          removed = new Set();
          renderCompareUI();
          renderVersionsUI();
          return;
        }
        renderCompareUI();
        renderVersionsUI();
        const [packResult, versionsResult] = await Promise.allSettled([
          window.smcl.domainPackPublished({ domainId: domain.id, packId: targetPackId }),
          window.smcl.domainPackVersions({ domainId: domain.id, packId: targetPackId }),
        ]);
        if (seq !== compareSeq) return;
        remoteLoading = false;
        versionsLoading = false;
        if (packResult.status === 'fulfilled') {
          remotePack = packResult.value || null;
          buildCompareData();
        } else {
          const reason = messageOf(packResult.reason);
          // 站点已删除旧整合包或已撤回全部版本：按首次发布对比，保留 packId 以便同 ID 重新发布。
          if (/不存在|not found|HTTP 404/i.test(reason)) {
            remotePack = null;
            selected = defaultEssentialSelection(scan.files);
            removed = new Set();
            compareData = { oldFiles: [], oldByPath: new Map(), added: [], modified: [], unchanged: [] };
          } else {
            remoteError = reason;
          }
        }
        if (versionsResult.status === 'fulfilled') {
          remoteVersions = Array.isArray(versionsResult.value) ? versionsResult.value : [];
        } else {
          versionsError = messageOf(versionsResult.reason);
        }
        renderCompareUI();
        renderVersionsUI();
      }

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
      let modalClosed = false;
      let card = null;
      let cardText = null;
      let cardBar = null;
      let cardPct = null;
      let cardStop = null;
      let lastProgress = null;
      const stopBtn = h('button.btn.btn-danger', {
        type: 'button',
        style: { display: 'none' },
        onclick: () => cancelPublish(),
      }, '中断上传');
      const okBtn = h('button.btn.btn-primary.pressable', { onclick: () => submit() }, '开始发布');
      const cancelBtn = h('button.btn', { onclick: () => modal.close(false) }, '取消');

      const percentOf = (p) => {
        if (!p) return 0;
        if (p.stage === 'upload' && p.total) return Math.min(100, Math.round(((p.uploaded || 0) / p.total) * 100));
        if (p.stage === 'files' && p.total) return Math.min(100, Math.round(((p.done || 0) / p.total) * 100));
        return Math.max(0, Math.min(100, Number(p.percent) || 0));
      };

      const applyProgress = (p) => {
        if (cancelRequested) return;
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
        cardStop = h('button.btn.btn-ghost.btn-xs', {
          type: 'button',
          title: '中断本次上传',
          onclick: (e) => {
            e.stopPropagation();
            cancelPublish();
          },
        }, '中断上传');
        if (cancelRequested) {
          cardStop.disabled = true;
          cardStop.textContent = '取消中…';
        }
        const close = h('button.iconbtn', {
          title: '收起（后台继续发布）',
          onclick: (e) => {
            e.stopPropagation();
            if (card) card.remove();
            card = null;
            cardStop = null;
          },
        }, '×');
        card = h('div.task-card.pack-task-card', null,
          h('div.row', { style: { gap: '6px' } },
            h('div.task-title.grow', null, h('span.task-ico', null, '⬆'), '发布整合包', cardPct),
            h('div.pack-task-actions', null, cardStop, close),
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
        if (p.cancelKey && publishCancelKey && p.cancelKey !== publishCancelKey) return;
        applyProgress(p);
      });

      function buildManifestFiles() {
        if (!remotePack) {
          return scan.files
            .filter((file) => selected.has(file.path))
            .map((file) => ({ path: file.path, hash: file.hash, size: Number(file.size) || 0 }));
        }
        const map = new Map(compareData.oldFiles.map((file) => [file.path, {
          path: file.path, hash: file.hash, size: Number(file.size) || 0,
        }]));
        for (const file of [...compareData.added, ...compareData.modified]) {
          if (!selected.has(file.path)) continue;
          map.set(file.path, { path: file.path, hash: file.hash, size: Number(file.size) || 0 });
        }
        for (const path of removed) map.delete(path);
        return [...map.values()];
      }

      function manifestSignature(files) {
        return files
          .map((file) => `${file.path}\u0000${String(file.hash || '').toLowerCase()}\u0000${Number(file.size) || 0}`)
          .sort()
          .join('\n');
      }

      async function cancelPublish() {
        if (!publishing || cancelRequested) return;
        cancelRequested = true;
        stopBtn.disabled = true;
        stopBtn.textContent = '取消中…';
        if (cardStop) {
          cardStop.disabled = true;
          cardStop.textContent = '取消中…';
        }
        progressWrap.style.display = 'block';
        progressText.textContent = '正在中断上传…';
        if (cardText) cardText.textContent = '正在中断上传…';
        try {
          const result = await window.smcl.cancelTask(publishCancelKey);
          if ((!result || !result.ok) && publishing) {
            cancelRequested = false;
            stopBtn.disabled = false;
            stopBtn.textContent = '中断上传';
            if (cardStop) {
              cardStop.disabled = false;
              cardStop.textContent = '中断上传';
            }
            progressText.textContent = lastProgress?.message || '上传任务可能已结束';
          }
        } catch (e) {
          if (!publishing) return;
          cancelRequested = false;
          stopBtn.disabled = false;
          stopBtn.textContent = '中断上传';
          if (cardStop) {
            cardStop.disabled = false;
            cardStop.textContent = '中断上传';
          }
          errorBox.textContent = '取消上传失败：' + messageOf(e);
          errorBox.style.display = 'block';
        }
      }

      async function submit() {
        if (finished) { modal.close(true); return; }
        if (!servers.length) return window.Toast.warn('当前域还没有服务器，请先在域管理添加服务器');
        if (!serverSel.value) return window.Toast.warn('请选择绑定服务器');
        if (remoteLoading) return window.Toast.warn('正在对比已发布版本，请稍候');
        if (remoteError) return window.Toast.warn('读取已发布版本失败，请先重新读取后再发布');
        if (remotePack) {
          const manifestFiles = buildManifestFiles();
          if (!manifestFiles.length) return window.Toast.warn('请至少保留一个文件，或取消移除后再发布');
          if (manifestSignature(manifestFiles) === manifestSignature(compareData.oldFiles) && !instanceMetadataChanged()) {
            return window.Toast.warn('与当前已发布版本相比没有变化，无需发布新版本');
          }
        } else if (!selected.size) {
          return window.Toast.warn('请至少勾选一个要上传的文件或文件夹');
        }
        const selectedServer = servers.find((server) => server.id === serverSel.value) || null;
        const existingLocal = existingFor(serverSel.value);
        if (selectedServer && selectedServer.pack && !existingLocal && !takeover.checked) {
          return window.Toast.warn(`该服务器已绑定整合包「${selectedServer.pack.name}」，请先手动勾选“接管”，或选择其他服务器`);
        }
        const packId = !existingLocal && takeover.checked && selectedServer && selectedServer.pack
          ? selectedServer.pack.id : '';
        const manifestFiles = buildManifestFiles();
        publishCancelKey = `domainpacks:publish:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
        cancelRequested = false;
        lastProgress = null;
        publishing = true;
        stopBtn.style.display = '';
        stopBtn.disabled = false;
        stopBtn.textContent = '中断上传';
        cancelBtn.textContent = '后台运行';
        cancelBtn.title = '关闭窗口，发布继续在后台进行';
        okBtn.disabled = true;
        okBtn.textContent = '发布中…';
        errorBox.style.display = 'none';
        progressBar.style.width = '0%';
        progressWrap.style.display = 'block';
        progressText.textContent = '正在准备发布…';
        if (card) cardText.textContent = '正在准备发布…';
        try {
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
            files: manifestFiles.map((file) => file.path),
            manifestFiles,
            packId,
            includeSettings: includeSettings.checked,
            cancelKey: publishCancelKey,
          });
          finished = true;
          publishing = false;
          cancelRequested = false;
          publishCancelKey = '';
          stopBtn.style.display = 'none';
          stopBtn.disabled = false;
          stopBtn.textContent = '中断上传';
          if (cardStop) {
            cardStop.style.display = 'none';
            cardStop.disabled = false;
            cardStop.textContent = '中断上传';
          }
          const diff = result.diff || {};
          const summary = `发布成功：v${result.pack && result.pack.latestVersion ? result.pack.latestVersion : ''} · 新增 ${diff.added || 0} / 修改 ${diff.modified || 0} / 移动 ${diff.moved || 0} / 删除 ${diff.deleted || 0}`;
          progressBar.style.width = '100%';
          progressText.textContent = summary;
          if (card) {
            cardBar.style.width = '100%';
            cardPct.textContent = '100%';
            cardText.textContent = summary;
            setTimeout(() => {
              if (card) { card.remove(); card = null; cardStop = null; }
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
          const message = messageOf(e);
          const canceled = cancelRequested || /已取消上传/.test(message);
          publishing = false;
          cancelRequested = false;
          publishCancelKey = '';
          okBtn.disabled = false;
          okBtn.textContent = '开始发布';
          cancelBtn.textContent = '取消';
          cancelBtn.title = '';
          stopBtn.style.display = 'none';
          stopBtn.disabled = false;
          stopBtn.textContent = '中断上传';
          if (cardStop) {
            cardStop.style.display = 'none';
            cardStop.disabled = false;
            cardStop.textContent = '中断上传';
          }
          if (canceled) {
            errorBox.style.display = 'none';
            progressText.textContent = '已取消上传，未发布新版本';
            if (card) {
              card.classList.add('fail');
              cardPct.textContent = '已取消';
              cardText.textContent = '已取消上传，未发布新版本';
              setTimeout(() => {
                if (card) { card.remove(); card = null; cardStop = null; }
              }, 2600);
            }
            if (modalClosed) {
              window.Toast.info('已取消上传');
              unsub();
            }
            return;
          }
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
          h('div.field.mt-8', null,
            h('div.row', { style: { gap: '6px', alignItems: 'center' } },
              h('span.field-label', null, '包内容'),
              h('span.faint', null, '先与现有整合包对比，仅列出新增/修改项，默认勾选可公开变更，隐私项不勾选'),
            ),
            compareHint,
            compareBox,
            removalWrap,
          ),
          settingsRow,
          h('div.field.mt-8', null, h('span.field-label', null, '最低 Java 版本'), minJavaSel),
          h('div.field.mt-8', null, h('span.field-label', null, '版本说明'), notes),
          h('div.field.mt-8', null, h('span.field-label', null, '已发布版本'), versionsWrap),
          progressText,
          progressWrap,
          errorBox,
        ),
        footer: [stopBtn, cancelBtn, okBtn],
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
    })();
  }

  window.PublishPack = { open: openPublish };
})();
