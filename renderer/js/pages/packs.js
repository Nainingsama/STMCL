'use strict';
/**
 * 整合包：导入（预览 → 同名自动改名 → 安装 → 校验依赖）+ 导出（计划预览 → zip）。
 */
(function () {
  const { h, fmtSize } = window.Dom;
  const errText = (e) => String((e && e.message) || e)
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '');
  let rootEl = null;
  let inspecting = null; // {file, info}
  let activeImportView = null;
  const FORMAT_LABEL = { modrinth: 'Modrinth', curseforge: 'CurseForge', mcbbs: 'MCBBS', raw: 'PCL/HMCL 裸目录', prism: 'Prism/MultiMC 实例' };

  const EXPORT_PRESET_KEY = 'swustmcl.exportPreset';
  const EXPORT_DEFAULTS = {
    packName: '', packVersion: '1.0.0',
    mods: true, modConfig: true, bodySettings: true,
    personal: false, maps: false, screenshots: false, servers: false, resources: false,
  };
  let exportConfigPreset = (() => {
    try { return JSON.parse(localStorage.getItem('swustmcl.exportConfig') || 'null'); } catch { return null; }
  })();
  let exportPreset = (() => {
    try { return { ...EXPORT_DEFAULTS, ...(JSON.parse(localStorage.getItem(EXPORT_PRESET_KEY) || '{}') || {}) }; }
    catch { return { ...EXPORT_DEFAULTS }; }
  })();

  function render(root) {
    rootEl = root;
    window.Dom.clear(root);
    let exportSel = null, exportName = null, exportVersion = null;
    const exportOpts = { ...exportPreset };

    const drop = h('div.dropzone', {
      onclick: () => pickFile(),
    },
      h('div.dz-icon', null, '📦'),
      h('div', { style: { fontSize: '14px', fontWeight: '600' } }, '拖入或点击选择整合包 zip'),
      h('div.faint', null, '支持 Modrinth（.mrpack）/ CurseForge / PCL·HMCL / Prism·MultiMC 实例导出的 zip 包'),
    );
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.remove('dragover');
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && /\.(zip|mrpack)$/i.test(f.name)) pickPath(window.smcl.pathForFile ? window.smcl.pathForFile(f) : f.path);
      else window.Toast.warn('请拖入 .mrpack 或 .zip 整合包');
    });

    const progWrap = h('div', { style: { display: 'none', flexDirection: 'column', gap: '8px', marginTop: '14px' } },
      h('div.progress', null, h('div.progress-bar#packBar', { style: { width: '0%' } })),
      h('div.progress-meta', null, h('span#packMsg', null, ''), h('span#packPct.tnum', null, '')),
    );

    root.append(
      h('div.section-title', null, '导入整合包'),
      h('div.card', null, h('div.card-body', null, drop, progWrap)),
      h('div.section-title', null, '导出整合包', h('span.hint', null, '可自选导出内容；PCL/HMCL/YMCL 推荐 PCL 兼容 zip，Modrinth 用 .mrpack')),
      h('div.card', null,
        h('div.card-body', null,
          h('div.row.row-wrap', { style: { gap: '12px', alignItems: 'flex-end' } },
            h('div.field.grow', { style: { minWidth: '220px' } },
              h('span.field-label', null, '选择实例'),
              exportSel = buildInstanceSelect(),
            ),
            h('div.field.grow', { style: { minWidth: '160px' } },
              h('span.field-label', null, '整合包名称'),
              exportName = h('input.input', { value: exportPreset.packName || '', placeholder: '默认使用实例名' }),
            ),
            h('div.field', { style: { width: '120px', flex: 'none' } },
              h('span.field-label', null, '整合包版本'),
              exportVersion = h('input.input', { value: exportPreset.packVersion || '1.0.0' }),
            ),
          ),
          h('div.export-title', null, '导出内容列表', exportConfigPreset ? h('span.badge.badge-green', { style: { marginLeft: '8px' } }, `已加载配置 · ${exportConfigPreset.includes.length} 项 / 排除 ${exportConfigPreset.excludes.length}`) : null),
          exportCheckRow('游戏本体', '正式版与加载器由启动器在导入时自动安装', true, () => {}, 0, true),
          exportCheckRow('游戏本体设置', '键位、音量、视频设置等（options.txt）', exportPreset.bodySettings, (v) => { exportOpts.bodySettings = v; }, 1),
          exportCheckRow('游戏本体个人信息', '命令历史、已保存的快捷栏等', exportPreset.personal, (v) => { exportOpts.personal = v; }, 1),
          exportCheckRow('Mod 模组', 'mods 目录下的所有模组 jar', exportPreset.mods, (v) => { exportOpts.mods = v; }, 0),
          exportCheckRow('Mod 设置与任务书', 'config / defaultconfigs / ftbquests / patchouli_books / kubejs / scripts', exportPreset.modConfig, (v) => { exportOpts.modConfig = v; }, 1),
          exportCheckRow('已绘制的地图', 'Xaero / JourneyMap 等地图缓存', exportPreset.maps, (v) => { exportOpts.maps = v; }, 1),
          exportCheckRow('截图', 'screenshots 目录', exportPreset.screenshots, (v) => { exportOpts.screenshots = v; }, 0),
          exportCheckRow('多人游戏服务器列表', 'servers.dat', exportPreset.servers, (v) => { exportOpts.servers = v; }, 0),
          exportCheckRow('资源包与光影', 'resourcepacks / shaderpacks', exportPreset.resources, (v) => { exportOpts.resources = v; }, 0),
          h('div.row.mt-12', { style: { gap: '8px', flexWrap: 'wrap' } },
            h('button.btn.btn-primary.pressable', { onclick: () => exportFlow(exportSel, exportName, exportVersion, exportOpts) }, '生成导出计划'),
            h('button.btn.btn-ghost.btn-sm.pressable', { onclick: async () => {
              try {
                const cfg = await window.smcl.pickExportConfig();
                if (!cfg) return;
                exportConfigPreset = cfg;
                try { localStorage.setItem('swustmcl.exportConfig', JSON.stringify(cfg)); } catch {}
                render(rootEl);
                window.Toast.success(`已加载配置：${cfg.includes.length} 项包含 / ${cfg.excludes.length} 项排除`);
              } catch (e) { window.Toast.error(e.message); }
            } }, exportConfigPreset ? '重新读取配置' : '读取 PCL 导出配置'),
            exportConfigPreset ? h('button.btn.btn-ghost.btn-sm.pressable', { onclick: () => { exportConfigPreset = null; try { localStorage.removeItem('swustmcl.exportConfig'); } catch {} render(rootEl); } }, '清除配置') : null,
            h('button.btn.btn-ghost.btn-sm.pressable', { onclick: openExportGuide }, '整合包制作指南'),
          ),
          h('div#exportPlanBox'),
        ),
      ),
    );

    // 切换实例时同步整合包名称与版本，避免沿用上一个实例的填写内容
    const syncExportFields = () => {
      if (!exportSel) return;
      const [dir, id] = String(exportSel.value || '').split('|');
      const inst = (window.Store.get('installed') || []).find((v) => v.id === id && (!dir || v.dir === dir));
      if (exportName) exportName.value = inst ? (inst.displayName || inst.id) : id;
      if (exportVersion) exportVersion.value = '1.0.0';
    };
    if (exportSel) {
      exportSel.addEventListener('change', syncExportFields);
      syncExportFields();
    }
  }

  function buildInstanceSelect() {
    const sel = h('select.select', null);
    const list = window.Store.get('installed') || [];
    for (const v of list) {
      sel.append(h('option', { value: `${v.dir}|${v.id}` }, `${v.id}（${v.dirName}）`));
    }
    return sel;
  }

  async function pickFile() {
    try {
      const file = await window.smcl.pickPack();
      if (file) pickPath(file);
    } catch {}
  }

  async function pickPath(file) {
    window.Toast.info('正在解析整合包…');
    let info;
    if (window.AppBusy) window.AppBusy.start('pack-inspect');
    try {
      info = await window.smcl.inspectPack(file);
    } catch (e) {
      window.Toast.error(errText(e));
      return;
    } finally {
      if (window.AppBusy) window.AppBusy.end('pack-inspect');
    }
    inspecting = { file, info };
    showPreview(info);
  }

  function showPreview(info) {
    const FMT = { modrinth: 'Modrinth', curseforge: 'CurseForge', mcbbs: 'MCBBS', raw: 'PCL/HMCL 裸目录', prism: 'Prism/MultiMC 实例' };
    let modalRef = null;
    const close = (name) => { if (modalRef) modalRef.close(name || true); };

    modalRef = window.Modal.open({
      title: '整合包预览',
      body: (el) => {
        el.append(
          h('div.pack-preview-grid', null,
            info.icon
              ? h('img.pack-preview-icon', { src: info.icon, alt: info.name || '整合包图标', draggable: false })
              : h('div.ver-icon', { style: { width: '56px', height: '56px', fontSize: '20px' } }, (info.loader || 'MC').slice(0, 2)),
            h('div.col', { style: { gap: '6px' } },
              h('div', { style: { fontSize: '17px', fontWeight: '700' } }, info.name),
              info.author ? h('div.faint', null, `作者：${info.author}`) : null,
              info.description ? h('div.muted', null, info.description) : null,
              h('div.row.row-wrap.mt-8', null,
                h('span.badge', null, FMT[info.format] || info.format),
                info.mcVersion ? h('span.badge.badge-blue', null, `MC ${info.mcVersion}`) : null,
                info.loader ? h('span.badge.badge-purple', null, `${info.loader} ${info.loaderVersion || ''}`) : null,
                h('span.badge', null, `📦 ${info.modCount} 个模组文件`),
                h('span.badge', null, `${info.entryCount} 个条目`),
              ),
            ),
          ),
          h('hr.divider'),
          h('div.muted', null,
            info.format === 'prism'
              ? '导入时将：自动创建版本隔离实例（重名自动加序号）→ 安装缺失的原版底座 → 按 mmc-pack.json / patches 还原自定义加载器与启动参数（支持 GTNH 的 LWJGL3ify / RetroFuturaBootstrap）→ 下载依赖库 → 解包 .minecraft 游戏目录 → 校验依赖完整性。'
              : '导入时将：自动创建版本隔离实例（重名自动加序号）→ 自动安装缺失的版本底座与加载器 → 解包 overrides → 下载清单文件 → 校验依赖完整性。'),
          h('div.field.mt-12', null,
            h('span.field-label', null, '实例名（同名实例将自动加序号）'),
            h('input.input#packNameInput', { value: info.name }),
          ),
        );
      },
      footer: [
        h('button.btn.pressable', { onclick: () => close(null) }, '取消'),
        h('button.btn.btn-primary.pressable', {
          onclick: () => {
            const input = document.querySelector('#packNameInput');
            const name = input ? input.value.trim() : info.name;
            close(name);
            doImport(name);
          },
        }, '开始导入'),
      ],
    });
  }

  function buildInstallSteps(info) {
    const steps = [];
    const mcVersion = info.mcVersion ? String(info.mcVersion) : '';
    const loaderName = info.loader ? String(info.loader) : '';
    const files = Array.isArray(info.files) ? info.files : [];
    if (info.format === 'prism') {
      if (mcVersion) steps.push({ key: 'base', label: `安装原版 ${mcVersion}`, match: (p) => p.stage === 'base' });
      steps.push({ key: 'files', label: '下载实例依赖库', match: (p) => p.stage === 'files' });
      steps.push({ key: 'overrides', label: '解包实例文件', match: (p) => p.stage === 'overrides' });
    } else {
      // 顺序按 PCL 风格：先解包/解析/下 Mod，再原版/加载器，各分线实际并发执行
      steps.push({ key: 'overrides', label: '解包整合包文件', match: (p) => p.stage === 'overrides' });
      if (files.some((f) => f && f.projectID && f.fileID)) {
        steps.push({ key: 'resolve', label: '获取 Mod 下载信息', match: (p) => p.stage === 'resolve' });
      }
      if (files.length) steps.push({ key: 'files', label: `下载整合包文件 (${files.length})`, match: (p) => p.stage === 'files' });
      if (mcVersion) steps.push({ key: 'base', label: `安装原版 ${mcVersion}`, match: (p) => p.stage === 'base' });
      if (loaderName) {
        const l = loaderName.toLowerCase();
        if (l === 'forge' || l === 'neoforge') {
          steps.push({ key: 'loader-download', group: 'loader', label: `下载 ${loaderName} 安装器`, match: (p) => p.stage === 'loader' && p.substage === 'download' });
          steps.push({ key: 'loader-prefetch', group: 'loader', label: `下载 ${loaderName} 依赖库`, match: (p) => p.stage === 'loader' && p.substage === 'prefetch' });
          steps.push({ key: 'loader-run', group: 'loader', label: `运行 ${loaderName} 安装器`, match: (p) => p.stage === 'loader' && p.substage === 'run' });
          steps.push({ key: 'loader-libraries', group: 'loader', label: `补全 ${loaderName} 依赖库`, match: (p) => p.stage === 'loader' && p.substage === 'libraries' });
        } else if (l === 'fabric' || l === 'quilt') {
          steps.push({ key: 'loader-meta', group: 'loader', label: `获取 ${loaderName} 配置`, match: (p) => p.stage === 'loader' && p.substage === 'meta' });
          steps.push({ key: 'loader-libraries', group: 'loader', label: `下载 ${loaderName} 依赖库`, match: (p) => p.stage === 'loader' && p.substage === 'libraries' });
          steps.push({ key: 'loader-write', group: 'loader', label: `写入 ${loaderName} 实例`, match: (p) => p.stage === 'loader' && p.substage === 'write' });
        } else {
          steps.push({ key: 'loader', group: 'loader', label: `安装 ${loaderName}`, match: (p) => p.stage === 'loader' });
        }
      }
    }
    steps.push({ key: 'verify', label: '校验依赖完整性', match: (p) => p.stage === 'verify' || p.stage === 'repair' });
    steps.push({ key: 'java', label: '检查 Java 运行时', match: (p) => p.stage === 'java' });
    steps.push({ key: 'done', label: '导入完成', match: (p) => p.stage === 'done' });
    return steps;
  }

  function createImportProgressView(info, name) {
    const steps = buildInstallSteps(info);
    const files = Array.isArray(info.files) ? info.files : [];
    const metaBits = [
      FORMAT_LABEL[info.format] || info.format || '整合包',
      info.mcVersion ? `MC ${info.mcVersion}` : '',
      info.loader ? `${info.loader}${info.loaderVersion ? ' ' + info.loaderVersion : ''}` : '',
      files.length ? `${files.length} 个文件` : '',
    ].filter(Boolean);

    const pctEl = h('div.pi-overall-value.tnum', null, '0.00%');
    const barEl = h('div.progress-bar', { style: { width: '0%' } });
    const speedEl = h('div.pi-stat-value.tnum', null, '—');
    const remEl = h('div.pi-stat-value.tnum', null, '—');
    const stagePctEl = h('span.pi-current-pct.tnum', null, '');
    const currentLabelText = h('span', null, '当前阶段');
    const msgEl = h('div.pi-current-msg', null, '准备开始导入…');
    const stepsCountEl = h('span.pi-steps-count', null, `0 / ${steps.length}`);
    const stepsHost = h('div.pi-steps');

    const summary = h('div.pi-summary', null,
      h('div.pi-pack-meta', null, ...metaBits.map((b, i) => h(`span.pi-meta-chip${i === 0 ? '.accent' : ''}`, null, b))),
      h('div.pi-overall-label', null, '总进度'),
      pctEl,
      h('div.progress.pi-progress', null, barEl),
      h('div.pi-stats', null,
        h('div.pi-stat', null, h('div.pi-stat-label', null, '下载速度'), speedEl),
        h('div.pi-stat', null, h('div.pi-stat-label', null, '剩余文件'), remEl),
      ),
      h('div.pi-current', null,
        h('div.pi-current-label', null, currentLabelText, stagePctEl),
        msgEl,
      ),
    );

    const stepsWrap = h('div.pi-steps-wrap', null,
      h('div.pi-steps-head', null, h('span', null, '安装步骤'), stepsCountEl),
      stepsHost,
    );

    const stepEls = steps.map((s) => {
      const icon = h('span.pi-step-icon');
      const label = h('span.pi-step-label', null, s.label);
      const pctText = h('span.pi-step-pct.tnum');
      const row = h('div.pi-step.pending', null, icon, label, pctText);
      stepsHost.append(row);
      return { ...s, row, icon, label, pctText, state: 'pending' };
    });

    const el = h('div.pack-install-view', null, summary, stepsWrap);
    const setOverall = (n) => {
      const value = Math.max(0, Math.min(100, Number(n) || 0));
      pctEl.textContent = `${value.toFixed(2)}%`;
      barEl.style.width = `${value}%`;
    };
    const setStepState = (idx, state, stagePct) => {
      const st = stepEls[idx];
      if (!st) return;
      st.state = state;
      st.row.className = `pi-step ${state}`;
      st.icon.textContent = state === 'done' ? '✓' : state === 'error' ? '!' : state === 'cancelled' ? '×' : '';
      if (state === 'active' && stagePct != null && Number.isFinite(Number(stagePct))) {
        st.pctText.textContent = `${Math.round(Math.max(0, Math.min(100, Number(stagePct))))}%`;
      } else {
        st.pctText.textContent = '';
      }
    };
    const updateStepsCount = () => {
      stepsCountEl.textContent = `${stepEls.filter((s) => s.state === 'done').length} / ${stepEls.length}`;
    };
    let lastStagePct = null;
    const loaderGroupIdx = steps.map((s, i) => (s.group === 'loader' ? i : -1)).filter((i) => i >= 0);
    const verifyIdx = Math.max(0, steps.findIndex((s) => s.key === 'verify'));

    const findStepIndex = (p) => {
      for (let i = 0; i < steps.length; i += 1) {
        if (steps[i].match(p)) return i;
      }
      if (p.stage === 'loader' && loaderGroupIdx.length) {
        if (p.stageDone || p.substage === 'done') return loaderGroupIdx[loaderGroupIdx.length - 1];
        const active = loaderGroupIdx.find((i) => stepEls[i].state === 'active');
        if (active != null) return active;
        const pending = loaderGroupIdx.find((i) => stepEls[i].state !== 'done');
        return pending != null ? pending : loaderGroupIdx[loaderGroupIdx.length - 1];
      }
      return -1;
    };

    const applySteps = (p, stagePct) => {
      if (p.stage === 'done') {
        stepEls.forEach((_, i) => setStepState(i, 'done'));
        updateStepsCount();
        return;
      }
      const idx = findStepIndex(p);
      if (idx < 0) return;
      if (p.stageDone) {
        if (p.stage === 'loader' && loaderGroupIdx.length) {
          for (const gi of loaderGroupIdx) {
            if (stepEls[gi].state !== 'done') setStepState(gi, 'done');
          }
        } else if (stepEls[idx].state !== 'done') {
          setStepState(idx, 'done');
        }
        updateStepsCount();
        return;
      }
      // 校验 / Java 是收尾阶段；进入时把之前所有并发分线统一标成完成
      if (idx >= verifyIdx) {
        for (let i = 0; i < idx; i += 1) {
          if (stepEls[i].state !== 'done') setStepState(i, 'done');
        }
      }
      if (p.stage === 'loader' && loaderGroupIdx.length) {
        for (const gi of loaderGroupIdx) {
          if (gi < idx) {
            if (stepEls[gi].state !== 'done') setStepState(gi, 'done');
          } else if (gi === idx) {
            setStepState(gi, 'active', stagePct);
          } else if (stepEls[gi].state === 'active' || stepEls[gi].state === 'error' || stepEls[gi].state === 'cancelled') {
            setStepState(gi, 'pending');
          }
        }
      } else {
        setStepState(idx, 'active', stagePct);
      }
      updateStepsCount();
    };

    const finish = (ok, errMsg, cancelled) => {
      if (ok) {
        setOverall(100);
        remEl.textContent = '0';
        msgEl.textContent = '导入完成';
        stagePctEl.textContent = '100%';
        currentLabelText.textContent = '全部完成';
        stepEls.forEach((_, i) => setStepState(i, 'done'));
        updateStepsCount();
        el.classList.add('done');
        return;
      }
      el.classList.add('failed');
      msgEl.textContent = errMsg || (cancelled ? '已取消导入' : '导入失败');
      stagePctEl.textContent = '';
      currentLabelText.textContent = cancelled ? '已取消' : '导入失败';
      let marked = 0;
      for (let i = 0; i < stepEls.length; i += 1) {
        if (stepEls[i].state === 'active' || stepEls[i].state === 'error' || stepEls[i].state === 'cancelled') {
          setStepState(i, cancelled ? 'cancelled' : 'error');
          marked += 1;
        }
      }
      if (!marked) {
        const pending = stepEls.findIndex((s) => s.state !== 'done');
        if (pending >= 0) setStepState(pending, cancelled ? 'cancelled' : 'error');
      }
      updateStepsCount();
    };

    const update = (p) => {
      if (!p) return;
      if (p.stage === 'failed' || p.stage === 'cancelled') {
        finish(false, p.message || (p.stage === 'cancelled' ? '已取消导入' : '导入失败'), p.stage === 'cancelled');
        return;
      }
      const numPct = Number(p.percent);
      if (Number.isFinite(numPct)) setOverall(numPct);
      if (p.speedText) speedEl.textContent = p.speedText;
      else if (p.stage === 'verify' || p.stage === 'done') speedEl.textContent = '—';
      const countOk = p.bytes !== true && p.total != null && p.done != null
        && Number(p.total) > 0 && Number(p.done) >= 0 && Number(p.done) <= Number(p.total);
      // 并发进度里有聚合后的 remaining 时优先显示聚合值
      if (p.remaining != null && Number.isFinite(Number(p.remaining))) {
        remEl.textContent = String(Math.max(0, Math.round(Number(p.remaining))));
      } else if (p.stage === 'done' || p.stage === 'verify') {
        remEl.textContent = '0';
      } else if (countOk) {
        remEl.textContent = String(Math.max(0, Number(p.total) - Number(p.done)));
      }
      let sp = p.stagePercent != null ? Number(p.stagePercent) : null;
      if ((sp == null || !Number.isFinite(sp)) && countOk) {
        sp = (Number(p.done) / Number(p.total)) * 100;
      }
      if (sp == null || !Number.isFinite(sp)) sp = lastStagePct;
      if (sp != null && Number.isFinite(sp)) {
        lastStagePct = sp;
        stagePctEl.textContent = `${Math.round(Math.max(0, Math.min(100, sp)))}%`;
      }
      if (p.message) msgEl.textContent = p.message;
      applySteps(p, sp);
      if (p.stage === 'done') {
        currentLabelText.textContent = '全部完成';
      } else {
        const activeCount = stepEls.filter((s) => s.state === 'active').length;
        if (activeCount > 1) {
          currentLabelText.textContent = `同时进行 ${activeCount} 个任务`;
          stagePctEl.textContent = '';
        } else if (p.stage === 'verify' || p.stage === 'repair' || p.stage === 'java') {
          currentLabelText.textContent = '校验与收尾';
        } else {
          currentLabelText.textContent = '当前阶段';
        }
      }
    };
    const note = (text) => { if (text) msgEl.textContent = text; };
    return { el, update, finish, note };
  }

  async function doImport(customName) {
    if (!inspecting) return;
    const info = inspecting.info;
    const packName = customName || info.name || '';
    const file = inspecting.file;
    const bar = document.getElementById('packBar');
    const msg = document.getElementById('packMsg');
    const pct = document.getElementById('packPct');
    const wrap = bar ? bar.closest('div[style*="display: none"], div[style*="display:none"]') : null;
    if (wrap) wrap.style.display = 'flex';
    if (window.Tasks) window.Tasks.begin('导入整合包 ' + packName, '本地');
    if (window.AppBusy) window.AppBusy.start('pack-import');

    const view = createImportProgressView(info, packName);
    activeImportView = view;
    let modalRef = null;
    let modalOpen = true;
    let lastError = '';
    let cancelledResult = false;
    const closeModal = () => {
      if (!modalOpen) return;
      modalOpen = false;
      window.__packImportModalOpen = false;
      try { modalRef.close('closed'); } catch {}
    };
    const cancelBtn = h('button.btn.btn-danger.pressable', {
      onclick: async () => {
        if (cancelBtn.disabled) return;
        cancelBtn.disabled = true;
        cancelBtn.textContent = '取消中…';
        view.note('正在取消导入…');
        try {
          await window.smcl.cancelTask('modpack');
        } catch (err) {
          cancelBtn.disabled = false;
          cancelBtn.textContent = '取消安装';
          window.Toast.error(errText(err));
        }
      },
    }, '取消安装');
    const bgBtn = h('button.btn.btn-ghost.pressable', { onclick: () => closeModal() }, '后台运行');
    window.__packImportModalOpen = true;
    modalRef = window.Modal.open({
      title: `${FORMAT_LABEL[info.format] || '整合包'} 安装：${packName}`,
      size: 'pack-install-modal',
      dismissible: false,
      body: (el) => { el.append(view.el); },
      footer: [bgBtn, cancelBtn],
    });
    modalRef.then(() => {
      modalOpen = false;
      window.__packImportModalOpen = false;
    });

    let succeeded = false;
    try {
      // 自定义实例名：写入待导入信息（主进程会用同名自动改名逻辑兜底）
      const r = await window.smcl.installPack(file, packName);
      succeeded = true;
      view.finish(true);
      window.Toast.success(`导入完成：${r.id}${r.warnings && r.warnings.length ? `（${r.warnings.length} 个警告）` : ''}`);
      if (r.warnings && r.warnings.length) {
        window.Modal.open({
          title: '导入完成，但有部分文件失败',
          body: (el) => el.append(h('div.col', { style: { gap: '6px' } },
            ...r.warnings.slice(0, 30).map((w) => h('div.faint', { style: { wordBreak: 'break-all' } }, `• ${w}`)))),
        });
      }
      if (r.dependencies && !r.dependencies.ok) {
        window.Toast.warn(`有 ${r.dependencies.missing} 个依赖文件缺失，可在「版本管理」里点 🔧 修复`);
      }
      window.app.refreshInstalled();
      window.app.goto('versions');
    } catch (e) {
      const text = errText(e);
      cancelledResult = /取消/.test(text) || /aborted/i.test(text);
      lastError = text || '导入失败';
      view.finish(false, lastError, cancelledResult);
      if (cancelledResult) window.Toast.info('已取消导入');
      else window.Toast.error(text);
    } finally {
      activeImportView = null;
      if (window.AppBusy) window.AppBusy.end('pack-import');
      inspecting = null;
      if (succeeded || cancelledResult) {
        closeModal();
      } else if (modalOpen) {
        // 失败时保留进度弹窗，让用户看清停在哪个阶段；按钮改为关闭
        cancelBtn.hidden = true;
        bgBtn.textContent = '关闭';
        bgBtn.onclick = () => closeModal();
      }
      setTimeout(() => { if (wrap) wrap.style.display = 'none'; if (bar) bar.style.width = '0%'; }, 1800);
    }
  }

  function exportCheckRow(label, desc, checked, onChange, level = 0, disabled = false) {
    const cb = h('input', {
      type: 'checkbox', checked: Boolean(checked), disabled,
      style: { width: '15px', height: '15px', marginTop: '2px', accentColor: 'var(--accent)', flex: 'none' },
      onchange: () => onChange(cb.checked),
    });
    return h('label.export-check' + (level ? '.child' : '') + (disabled ? '.disabled' : ''), null,
      cb,
      h('div.grow', { style: { minWidth: 0 } },
        h('div.export-check-label', null, label),
        desc ? h('div.faint', null, desc) : null,
      ),
    );
  }

  function savePreset(nameInp, verInp, opts) {
    exportPreset = {
      ...EXPORT_DEFAULTS,
      ...opts,
      packName: String(nameInp.value || '').trim(),
      packVersion: String(verInp.value || '').trim() || '1.0.0',
    };
    try { localStorage.setItem(EXPORT_PRESET_KEY, JSON.stringify(exportPreset)); } catch {}
    window.Toast.success('导出配置已保存');
  }

  function loadPreset() {
    try { exportPreset = { ...EXPORT_DEFAULTS, ...(JSON.parse(localStorage.getItem(EXPORT_PRESET_KEY) || '{}') || {}) }; } catch {}
    render(rootEl);
    window.Toast.info('已读取导出配置');
  }

  function openExportGuide() {
    let modal = null;
    modal = window.Modal.open({
      title: '整合包制作指南',
      body: (el) => el.append(
        h('div.col', { style: { gap: '10px', fontSize: '13px', lineHeight: '1.7' } },
          h('div', null, '1. 选择要导出的实例，填写整合包名称与版本。'),
          h('div', null, '2. 勾选导出内容：「Mod 设置与任务书」包含 config、defaultconfigs、ftbquests、patchouli_books、kubejs、scripts 等。'),
          h('div', null, '3. 「游戏本体」不用打包，导入时会按整合包元数据自动安装对应 MC 版本与加载器。'),
          h('div', null, '4. PCL 兼容 zip：CurseForge manifest + overrides 结构，PCL/HMCL/YMCL 能识别并自动安装游戏本体与加载器。'),
          h('div', null, '5. Modrinth 导出为 .mrpack，适合支持 Modrinth 格式的启动器。'),
          h('div.muted', null, '不会打包启动器程序、存档、日志、libraries、assets 或 natives。'),
        ),
      ),
      footer: [h('button.btn.btn-primary', { onclick: () => modal.close(true) }, '知道了')],
    });
  }

  function planCard(plan) {
    return h('div.card.mt-12', null,
      h('div.card-body', null,
        h('div.row.row-wrap', null,
          h('span.badge.badge-blue', null, `实例 ${plan.id}`),
          h('span.badge', null, `名称 ${plan.packName || plan.id}`),
          h('span.badge', null, `版本 ${plan.packVersion || '1.0.0'}`),
          plan.mcVersion ? h('span.badge', null, `MC ${plan.mcVersion}`) : null,
          plan.loader ? h('span.badge.badge-purple', null, `${plan.loader} ${plan.loaderVersion || ''}`) : null,
          h('span.badge', null, `${plan.files.length} 个文件`),
          h('span.badge.badge-green', null, fmtSize(plan.totalBytes)),
          plan.questFiles > 0 ? h('span.badge.badge-orange', null, `任务书 ${plan.questFiles} 个文件`) : null,
        ),
        h('div.row.mt-12', { style: { flexWrap: 'wrap' } },
          h('button.btn.btn-primary.pressable', { onclick: () => doExport(plan, 'pcl') }, '导出整合包 zip（含任务书）'),
          h('button.btn.btn-ghost.pressable', { onclick: () => doExport(plan, 'mrpack') }, '导出 Modrinth (.mrpack)'),
        ),
      ),
    );
  }

  /** 版本管理 → 实例详情「导出」页：固定当前实例的 PCL 风格导出面板 */
  function buildExportPanel(instance) {
    const host = h('div.export-panel');
    const exportOpts = { ...exportPreset };
    const instName = instance.displayName || instance.id;

    const renderForm = () => {
      window.Dom.clear(host);
      const planBox = h('div.export-plan-box');
      const exportName = h('input.input', {
        value: instName,
        placeholder: '默认使用实例名',
      });
      const exportVersion = h('input.input', {
        value: exportPreset.packVersion || '1.0.0',
      });

      const runExport = async () => {
        const options = {
          ...exportOpts,
          config: exportConfigPreset ? { meta: exportConfigPreset.meta, includes: exportConfigPreset.includes, excludes: exportConfigPreset.excludes } : null,
          packName: String(exportName.value || '').trim() || instName,
          packVersion: String(exportVersion.value || '').trim() || '1.0.0',
        };
        try {
          exportPreset = {
            ...EXPORT_DEFAULTS,
            ...exportOpts,
            packName: String(exportName.value || '').trim(),
            packVersion: options.packVersion,
          };
          try { localStorage.setItem(EXPORT_PRESET_KEY, JSON.stringify(exportPreset)); } catch {}
          const plan = await window.smcl.exportPlan(instance.id, instance.dir || '', options);
          plan.gameRoot = instance.dir || '';
          window.Dom.clear(planBox).append(planCard(plan));
        } catch (err) {
          window.Toast.error(errText(err));
        }
      };

      host.append(
        h('div.card', null,
          h('div.card-body', null,
            h('div.row.row-wrap', { style: { gap: '12px', alignItems: 'flex-end' } },
              h('div.field.grow', { style: { minWidth: '200px' } },
                h('span.field-label', null, '整合包名称'),
                exportName,
              ),
              h('div.field', { style: { width: '120px', flex: 'none' } },
                h('span.field-label', null, '整合包版本'),
                exportVersion,
              ),
            ),
            h('div.export-title', null, '导出内容列表',
              exportConfigPreset
                ? h('span.badge.badge-green', { style: { marginLeft: '8px' } }, `已加载配置 · ${exportConfigPreset.includes.length} 项 / 排除 ${exportConfigPreset.excludes.length}`)
                : null,
            ),
            exportCheckRow('游戏本体', '正式版与加载器由启动器在导入时自动安装', true, () => {}, 0, true),
            exportCheckRow('游戏本体设置', '键位、音量、视频设置等（options.txt）', exportOpts.bodySettings, (v) => { exportOpts.bodySettings = v; }, 1),
            exportCheckRow('游戏本体个人信息', '命令历史、已保存的快捷栏等', exportOpts.personal, (v) => { exportOpts.personal = v; }, 1),
            exportCheckRow('Mod 模组', 'mods 目录下的所有模组 jar', exportOpts.mods, (v) => { exportOpts.mods = v; }, 0),
            exportCheckRow('Mod 设置与任务书', 'config / defaultconfigs / ftbquests / patchouli_books / kubejs / scripts', exportOpts.modConfig, (v) => { exportOpts.modConfig = v; }, 1),
            exportCheckRow('已绘制的地图', 'Xaero / JourneyMap 等地图缓存', exportOpts.maps, (v) => { exportOpts.maps = v; }, 1),
            exportCheckRow('截图', 'screenshots 目录', exportOpts.screenshots, (v) => { exportOpts.screenshots = v; }, 0),
            exportCheckRow('多人游戏服务器列表', 'servers.dat', exportOpts.servers, (v) => { exportOpts.servers = v; }, 0),
            exportCheckRow('资源包与光影', 'resourcepacks / shaderpacks', exportOpts.resources, (v) => { exportOpts.resources = v; }, 0),
            h('div.row.mt-12', { style: { gap: '8px', flexWrap: 'wrap' } },
              h('button.btn.btn-primary.pressable', { onclick: runExport }, '生成导出计划'),
              h('button.btn.btn-ghost.btn-sm.pressable', {
                onclick: async () => {
                  try {
                    const cfg = await window.smcl.pickExportConfig();
                    if (!cfg) return;
                    exportConfigPreset = cfg;
                    try { localStorage.setItem('swustmcl.exportConfig', JSON.stringify(cfg)); } catch {}
                    renderForm();
                    window.Toast.success(`已加载配置：${cfg.includes.length} 项包含 / ${cfg.excludes.length} 项排除`);
                  } catch (e) { window.Toast.error(e.message); }
                },
              }, exportConfigPreset ? '重新读取配置' : '读取 PCL 导出配置'),
              exportConfigPreset
                ? h('button.btn.btn-ghost.btn-sm.pressable', {
                  onclick: () => {
                    exportConfigPreset = null;
                    try { localStorage.removeItem('swustmcl.exportConfig'); } catch {}
                    renderForm();
                  },
                }, '清除配置')
                : null,
              h('button.btn.btn-ghost.btn-sm.pressable', { onclick: openExportGuide }, '整合包制作指南'),
            ),
            planBox,
          ),
        ),
      );
    };
    renderForm();
    return host;
  }

  async function exportFlow(sel, nameInp, verInp, opts) {
    const [dir, id] = String(sel && sel.value || '').split('|');
    if (!id) return window.Toast.warn('没有可导出的实例');
    const options = {
      ...opts,
      config: exportConfigPreset ? { meta: exportConfigPreset.meta, includes: exportConfigPreset.includes, excludes: exportConfigPreset.excludes } : null,
      packName: String((nameInp && nameInp.value) || '').trim() || (exportConfigPreset && exportConfigPreset.meta && exportConfigPreset.meta.Name) || id,
      packVersion: String((verInp && verInp.value) || '').trim() || (exportConfigPreset && exportConfigPreset.meta && exportConfigPreset.meta.Version) || '1.0.0',
    };
    try {
      savePreset(nameInp, verInp, opts);
      const plan = await window.smcl.exportPlan(id, dir, options);
      plan.gameRoot = dir;
      const box = rootEl && rootEl.querySelector('#exportPlanBox');
      if (box) window.Dom.clear(box).append(planCard(plan));
    } catch (err) {
      window.Toast.error(errText(err));
    }
  }

  async function doExport(plan, format = 'pcl') {
    try {
      const safeName = String(plan.packName || plan.id).replace(/[\/:*?"<>|]/g, ' ').trim() || plan.id;
      const dest = await window.smcl.exportPick(format === 'pcl' ? safeName + '-PCL' : safeName, format);
      if (!dest) return;
      window.Toast.info(format === 'pcl' ? '正在打包（含任务书）…' : '正在打包 Modrinth 整合包…');
      if (window.AppBusy) window.AppBusy.start('pack-export');
      const r = await window.smcl.exportPack(plan.id, dest, plan.gameRoot, format, plan.options || {});
      const d = r.detected;
      window.Toast.success(d
        ? `已导出 ${r.count} 个文件 · ${d.format} · MC ${d.mcVersion || '?'}${d.loader ? ' · ' + d.loader + ' ' + (d.loaderVersion || '') : ''}`
        : `已导出 ${r.count} 个文件 → ${dest}`);
    } catch (e) {
      window.Toast.error(errText(e));
    } finally {
      if (window.AppBusy) window.AppBusy.end('pack-export');
    }
  }

  window.Pages = window.Pages || {};
  window.Pages.packs = {
    render,
    onShow() {},
    // 供全局拖拽/版本管理入口调用：直接进入预览流程
    importPath(file) { return pickPath(file); },
    pickPackFlow() { return pickFile(); },
    buildExportPanel,
    onProgress(p) {
      if (activeImportView) activeImportView.update(p);
      const bar = document.getElementById('packBar');
      if (!bar) return;
      bar.style.width = `${Number(p.percent) || 0}%`;
      const msg = document.getElementById('packMsg');
      const pct = document.getElementById('packPct');
      if (msg) msg.textContent = p.message || '';
      if (pct) {
        const n = Number(p.percent);
        pct.textContent = p.percent != null && Number.isFinite(n)
          ? `${Number.isInteger(n) ? n : n.toFixed(2)}%`
          : '';
      }
    },
  };
})();
