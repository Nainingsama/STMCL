'use strict';
/**
 * 下载游戏：官方版本清单（正式/快照/旧版筛选）+ 逐行进度 + 修复按钮
 * + 加载器在线安装（Fabric/Quilt/Forge/NeoForge，底座缺失自动补装）。
 */

// 愚人节版本（Mojang 清单里 type 仍是 snapshot；分类与 PCL 保持一致）
const MC_FOOLS = new Set([
  '26w14a', '25w14craftmine', '24w14potato', '23w13a_or_b', '22w13oneblockatatime',
  '20w14infinite', '3D Shareware v1.34', '1.RV-Pre1', '15w14a',
]);
const MC_FOOL_NAMES = { '20w14infinite': '20w14∞' };
// 愚人节版本简介（文案参考 PCL）
const MC_FOOL_DESCS = {
  '26w14a': '2026 | 为什么需要物品栏？让方块们跟着你走吧！',
  '25w14craftmine': '2025 | 你可以合成任何东西——包括合成你的世界！',
  '24w14potato': '2024 | 毒马铃薯一直被大家忽视和低估，于是我们超级加强了它！',
  '23w13a_or_b': '2023 | 研究表明：玩家喜欢作出选择——越多越好！',
  '22w13oneblockatatime': '2022 | 一次一个方块更新！迎接全新的挖掘、合成与骑乘玩法吧！',
  '20w14infinite': '2020 | 我们加入了 20 亿个全新的维度，让无限的想象变成了现实！',
  '3D Shareware v1.34': '2019 | 我们从地下室的废墟里找到了这个开发于 1994 年的杰作！',
  '1.RV-Pre1': '2016 | 是时候将现代科技带入 Minecraft 了！',
  '15w14a': '2015 | 作为一款全年龄向的游戏，我们需要和平，需要爱与拥抱。',
};
const mcIsFool = (v) => Boolean(v && (MC_FOOLS.has(v.id) || /potato|craftmine|oneblockatatime|_or_b$/i.test(v.id)));
const mcVersionName = (v) => (MC_FOOL_NAMES[v.id] || v.id);
const mcFoolDesc = (v) => (MC_FOOL_DESCS[v.id] || '');
const mcTypeLabel = (v) => (mcIsFool(v) ? '愚人节' : ({ release: '正式', snapshot: '快照', old_beta: 'Beta', old_alpha: 'Alpha' }[v.type] || v.type));
const mcBadgeClass = (v) => (mcIsFool(v) ? 'badge-purple' : (v.type === 'release' ? 'badge-green' : v.type === 'snapshot' ? 'badge-orange' : 'badge'));

(function () {
  const { h } = window.Dom;
  let rootEl = null;
  let manifestData = null;
  let query = '';
  let searchInput = null;
  let manifestLoading = false;
  let latestHost = null;
  let sectionsHost = null;
  let sourceHint = null;
  const PAGE = 50;
  const expanded = { release: false, snapshot: false, old: false, fools: false };
  const shownCount = { release: PAGE, snapshot: PAGE, old: PAGE, fools: PAGE };
  const installState = {};

  function render(root) {
    rootEl = root;
    window.Dom.clear(root);
    latestHost = null;
    sectionsHost = null;
    sourceHint = null;
    const search = h('input.input', {
      placeholder: '搜索版本号，如 1.21.2',
      value: query,
      style: { maxWidth: '260px' },
      oninput: window.Dom.debounce(() => {
        if (!search.isConnected) return;
        query = search.value.trim().toLowerCase();
        drawSections();
      }, 180),
    });
    searchInput = search;
    sourceHint = h('span.hint', null, manifestData
      ? `清单来源：${manifestData.source === 'race' ? '双源竞速' : manifestData.source}`
      : '加载中…');
    latestHost = h('div.dl-latest-host');
    sectionsHost = h('div.dl-sections');
    root.append(
      h('div.section-title', null, '原版游戏',
        h('span.spacer'),
        h('button.btn.btn-primary.btn-sm.pressable', { onclick: () => window.Pages.download.openCreateWizard() }, '➕ 创建实例'),
        sourceHint,
      ),
      h('div.dl-tabs', null, search,
        h('span.faint', { style: { fontSize: '12px' } }, '点击分类展开对应版本列表'),
      ),
      latestHost,
      sectionsHost,
    );
    if (manifestData) {
      drawLatest();
      drawSections();
    } else {
      latestHost.append(h('div.skeleton', { style: { height: '92px', borderRadius: '14px' } }));
      sectionsHost.append(h('div.skeleton', { style: { height: '170px', borderRadius: '14px' } }));
      loadManifest();
    }
  }

  async function loadManifest(force) {
    if (manifestLoading) return;
    manifestLoading = true;
    try {
      manifestData = await window.smcl.manifest({ force: Boolean(force), type: 'all' });
      if (sourceHint) sourceHint.textContent = `清单来源：${manifestData.source === 'race' ? '双源竞速' : manifestData.source}`;
      drawLatest();
      drawSections();
    } catch (e) {
      if (latestHost) {
        window.Dom.clear(latestHost).append(
          h('div.card.dl-error', null,
            h('div.grow', null,
              h('div', null, '版本清单获取失败'),
              h('div.faint', { style: { marginTop: '4px' } }, e.message || String(e)),
            ),
            h('button.btn.btn-sm.pressable', { onclick: () => loadManifest(true) }, '重试'),
          ),
        );
      }
      if (sectionsHost) window.Dom.clear(sectionsHost);
    } finally {
      manifestLoading = false;
    }
  }

  function sortVersions(list) {
    return list.slice().sort((a, b) => (Date.parse(b.releaseTime) || 0) - (Date.parse(a.releaseTime) || 0));
  }

  function drawLatest() {
    if (!latestHost || !manifestData) return;
    window.Dom.clear(latestHost);
    const releases = sortVersions((manifestData.versions || []).filter((v) => v.type === 'release' && !mcIsFool(v)));
    const v = releases[0];
    if (!v) return;
    const installed = (window.Store.get('installed') || []).some((x) => x.id === v.id);
    const installNow = (e) => {
      if (e) e.stopPropagation();
      window.Pages.download.openCreateWizard({ mc: v.id, mcEntry: v, startStep: 2 });
    };
    latestHost.append(
      h('div.card.hoverable.dl-latest', {
        title: '安装或创建 ' + mcVersionName(v),
        onclick: installNow,
      },
        h('div.dl-latest-icon', { innerHTML: window.LoaderIcon.svg('vanilla', 44) }),
        h('div.grow', { style: { minWidth: 0 } },
          h('div.dl-latest-kicker', null, '最新版本'),
          h('div.dl-latest-name.ellipsis', { title: mcVersionName(v) }, mcVersionName(v)),
          h('div.dl-latest-sub', null, '最新正式版' + (v.releaseTime ? ' · ' + String(v.releaseTime).slice(0, 10) : '')),
        ),
        installed ? h('span.badge.badge-green', null, '✓ 已安装') : null,
        h('button.btn.btn-primary.btn-sm.pressable', { onclick: installNow }, '安装'),
      ),
    );
  }

  function drawSections() {
    if (!sectionsHost || !manifestData) return;
    window.Dom.clear(sectionsHost);
    const all = manifestData.versions || [];
    const groups = [
      { key: 'release', title: '正式版', desc: '稳定发布的正式版本', items: sortVersions(all.filter((v) => v.type === 'release' && !mcIsFool(v))) },
      { key: 'snapshot', title: '预览版', desc: '快照与测试版本', items: sortVersions(all.filter((v) => v.type === 'snapshot' && !mcIsFool(v))) },
      { key: 'old', title: '远古版', desc: 'Beta / Alpha 历史版本', items: sortVersions(all.filter((v) => v.type === 'old_beta' || v.type === 'old_alpha')) },
      { key: 'fools', title: '愚人节版', desc: '愚人节特别版本', items: sortVersions(all.filter((v) => mcIsFool(v))) },
    ];
    if (query) {
      for (const g of groups) g.items = g.items.filter((v) => String(v.id || '').toLowerCase().includes(query));
      if (!groups.some((g) => g.items.length)) {
        sectionsHost.append(h('div.empty', null, h('div.empty-icon', null, '🔍'), '没有匹配的版本'));
        return;
      }
    }
    const installedIds = new Set((window.Store.get('installed') || []).map((v) => v.id));
    for (const g of groups) {
      if (query && !g.items.length) continue;
      const count = g.items.length;
      const open = query ? true : Boolean(expanded[g.key]);
      const head = h('button.dl-section-head', {
        type: 'button',
        'aria-expanded': open ? 'true' : 'false',
        onclick: () => {
          if (query) return;
          expanded[g.key] = !expanded[g.key];
          drawSections();
        },
      },
        h('span.dl-section-arrow' + (open ? '.open' : ''), null, '›'),
        h('span.dl-section-title', null, g.title),
        h('span.dl-section-desc', null, g.desc),
        h('span.badge', null, String(count)),
      );
      const section = h('div.dl-section' + (open ? '.open' : ''), null, head);
      if (open) {
        const body = h('div.dl-section-body.dl-list');
        if (!count) {
          body.append(h('div.empty.dl-section-empty', null, '此分类暂无版本'));
        } else {
          const shown = shownCount[g.key] || PAGE;
          const slice = g.items.slice(0, shown);
          for (const v of slice) body.append(rowOf(v, installedIds.has(v.id)));
          if (g.items.length > slice.length) {
            body.append(h('div.dl-more-wrap', null,
              h('button.btn.btn-ghost.btn-sm.pressable', {
                onclick: () => { shownCount[g.key] = shown + PAGE; drawSections(); },
              }, `加载更多（已显示 ${slice.length} / ${g.items.length}）`),
            ));
          }
        }
        section.append(body);
      }
      sectionsHost.append(section);
    }
  }

  function rowOf(v, installed) {
    const bar = h('div.progress-bar', { style: { width: '0%' } });
    const prog = h('div.dl-progress', null,
      h('div.progress', null, bar),
      h('div.progress-meta', null, h('span.msg', null, ''), h('span.pct.tnum', null, '')),
    );
    const badge = mcBadgeClass(v);
    const action = h('button.btn.btn-sm.pressable', {
      title: installed ? '重新安装（可选择加载器，已存在的文件会跳过）' : '',
      onclick: (e) => {
        e.stopPropagation();
        window.Pages.download.openCreateWizard({ mc: v.id, mcEntry: v, startStep: 2 });
      },
    }, installed ? '重装' : '安装');

    const desc = mcFoolDesc(v);
    const nameEl = desc
      ? h('span.dl-name.dl-name-fools', null,
        h('span', null, mcVersionName(v)),
        h('span.dl-desc', { title: desc }, desc))
      : h('span.dl-name', null, mcVersionName(v));

    const row = h('div.dl-row', null,
      h('span.badge.' + badge, null, mcTypeLabel(v)),
      nameEl,
      installed ? h('span.badge.badge-green', null, '✓ 已安装') : null,
      h('span.dl-time.grow', null, String(v.releaseTime || '').slice(0, 10)),
      prog,
      action,
    );
    installState[v.id] = { bar, prog, action, row };
    return row;
  }

  window.Pages = window.Pages || {};
  window.Pages.download = {
    render,
    resetSearch() {
      query = '';
      if (searchInput) searchInput.value = '';
      if (manifestData) drawSections();
    },
    onShow() {
      if (!manifestData) loadManifest();
      window.app.refreshInstalled();
    },
    /** 安装进度事件（主进程推送） */
    onProgress(p) {
      const st = installState[p.id];
      if (!st) return;
      st.bar.style.width = `${p.percent || 0}%`;
      const msg = st.prog.querySelector('.msg');
      const pct = st.prog.querySelector('.pct');
      if (msg) msg.textContent = p.message || '';
      if (pct) pct.textContent = p.percent != null ? `${p.percent}%` : '';
    },
  };
})();

// ============================================================ 创建实例向导
(function () {
  let loaderVers = null;
  async function openCreateWizard(preset) {
  const p0 = preset || {};
  let step = p0.startStep || 1;
  const sel = { mc: p0.mc || null, mcEntry: p0.mcEntry || null, loader: p0.loader || null, loaderVer: null, name: p0.name || '', isolate: 'auto' };
  let manifest = null;
  let modalRef = null;
  let bodyEl = null;
  let nextBtn = null;
  const syncNext = () => { if (nextBtn) { const ok = canNext(); nextBtn.style.opacity = ok ? '' : '0.45'; nextBtn.style.pointerEvents = ok ? '' : 'none'; } };
  const STEPS = ['选择游戏版本', '选择加载器', '基本设置'];

  modalRef = window.Modal.open({
    title: '创建新实例',
    size: 'lg',
    body: (el) => {
      bodyEl = el;
      el.append(h('div.skeleton', { style: { height: '320px' } }));
      window.smcl.manifest({ type: 'all' }).then((m) => { manifest = m; draw(); }).catch((e) => {
        window.Dom.clear(el).append(h('div.empty', null, e.message));
      });
    },
  });

  function draw() {
    const el = bodyEl;
    window.Dom.clear(el);
    el.append(h('div.wizard-steps', null, STEPS.map((label, i) => {
      const n = i + 1;
      const state = n < step ? 'done' : n === step ? 'cur' : '';
      return h('div.wizard-step.' + state, null,
        h('div.wizard-dot', null, n < step ? '✓' : String(n)),
        h('div.wizard-label', null, label),
        n < STEPS.length ? h('div.wizard-line.' + (n < step ? 'done' : '')) : null,
      );
    })));
    const content = h('div.wizard-content');
    el.append(content);
    if (step === 1) drawStep1(content);
    else if (step === 2) drawStep2(content);
    else drawStep3(content);
    el.append(h('div.row.mt-16', null,
      h('button.btn.pressable', { onclick: () => modalRef.close(null) }, '取消'),
      h('span.spacer'),
      step > 1 ? h('button.btn.pressable', { onclick: () => { step -= 1; draw(); } }, '上一步') : null,
      (nextBtn = h('button.btn.btn-primary.pressable', {
        style: canNext() ? {} : { opacity: 0.45, pointerEvents: 'none' },
        onclick: () => { if (canNext()) next(); },
      }, step === 3 ? '🚀 创建实例' : '下一步')),
    ));
  }

  function canNext() {
    if (step === 1) return Boolean(sel.mc);
    if (step === 2) return sel.loader === 'vanilla' || Boolean(sel.loaderVer);
    return true;
  }

  function next() {
    if (step === 3) return create();
    step += 1;
    draw();
  }

  let mcFilter = 'release';
  let mcQuery = '';
  function drawStep1(box) {
    window.Dom.clear(box); // 防叠加
    const list = h('div.wizard-list');
    const drawVersions = () => {
      window.Dom.clear(list);
      let rows = (manifest.versions || []);
      if (mcFilter === 'old') rows = rows.filter((v) => v.type === 'old_beta' || v.type === 'old_alpha');
      else if (mcFilter === 'fools') rows = rows.filter(mcIsFool);
      else if (mcFilter === 'snapshot') rows = rows.filter((v) => v.type === 'snapshot' && !mcIsFool(v));
      else if (mcFilter !== 'all') rows = rows.filter((v) => v.type === mcFilter);
      if (mcQuery) rows = rows.filter((v) => v.id.toLowerCase().includes(mcQuery));
      rows = rows.slice(0, 600);
      if (sel.mc && !rows.some((v) => v.id === sel.mc)) {
        const hit = (manifest.versions || []).find((v) => v.id === sel.mc);
        if (hit) rows.unshift(hit);
      }
      for (const v of rows) {
        const chosen = sel.mc === v.id;
        list.append(h('div.wizard-row' + (chosen ? '.chosen' : ''), {
          onclick: () => {
            sel.mc = v.id; sel.mcEntry = v; draw();
            // 预取四个加载器的版本列表（loaders.js 有 60s 缓存）→ 第 2 步秒出
            ['fabric', 'quilt', 'forge', 'neoforge'].forEach((ld) => {
              window.smcl.listLoaders(ld, v.id).catch(() => {});
            });
          },
        },
          h('span.badge.' + mcBadgeClass(v), null, mcTypeLabel(v)),
          h('div.grow', { style: { fontWeight: '600', fontSize: '13px' } }, mcVersionName(v)),
          h('span.dl-time', null, (v.releaseTime || '').slice(0, 10)),
        ));
      }
      if (!rows.length) list.append(h('div.empty', null, '没有匹配的版本'));
    };
    box.append(h('div.row.mb-12', null,
      h('input.input', {
        placeholder: '搜索版本号…',
        style: { maxWidth: '220px' },
        oninput: window.Dom.debounce((e) => { mcQuery = e.target.value.trim().toLowerCase(); drawVersions(); }, 150),
      }),
      h('div.seg', null, ['release', 'snapshot', 'fools', 'old', 'all'].map((t) =>
        h('button.seg-item.' + (mcFilter === t ? '.active' : ''), {
          onclick: (e) => {
            mcFilter = t;
            box.querySelectorAll('.seg-item').forEach((x) => x.classList.toggle('active', x === e.currentTarget));
            drawVersions();
          },
        }, { release: '正式版', snapshot: '快照', fools: '愚人节', old: '旧版', all: '全部' }[t]),
      )),
    ));
    box.append(list);
    drawVersions();
  }

  function drawStep2(box) {
    window.Dom.clear(box); // 防叠加
    const LOADERS = [
      { key: 'vanilla', name: '不装加载器', desc: '纯净原版', icon: 'MC', cls: '' },
      { key: 'fabric', name: 'Fabric', desc: '轻量 · 生态最活跃', icon: 'Fa', cls: 'loader-Fabric' },
      { key: 'quilt', name: 'Quilt', desc: 'Fabric 兼容', icon: 'Qu', cls: 'loader-Quilt' },
      { key: 'forge', name: 'Forge', desc: '老牌 · 大型模组', icon: 'Fo', cls: 'loader-Forge' },
      { key: 'neoforge', name: 'NeoForge', desc: '1.20.1+ 新生态', icon: 'Ne', cls: 'loader-NeoForge' },
    ];
    const grid = h('div.wizard-loaders');
    const verPane = h('div.wizard-list.loader-vers');
    box.append(grid, verPane);

    const drawVers = async () => {
      window.Dom.clear(verPane);
      if (sel.loader === 'vanilla' || !sel.loader) return;
      verPane.append(h('div.muted', null, '加载器版本加载中…'));
      try {
        loaderVers = await window.smcl.listLoaders(sel.loader, sel.mc);
        window.Dom.clear(verPane);
        if (!loaderVers.length) { verPane.append(h('div.empty', null, '该 MC 版本暂无此加载器')); return; }
        for (const l of loaderVers.slice(0, 25)) {
          const chosen = sel.loaderVer === l.version;
          verPane.append(h('div.wizard-row' + (chosen ? '.chosen' : ''), {
            onclick: () => {
              sel.loaderVer = l.version;
              if (!sel.name || sel.name === sel.mc || sel.name.indexOf(sel.loader) === 0) {
                sel.name = L_NAME(sel.loader) + '-' + l.version + '-' + sel.mc;
              }
              draw();
              syncNext();
            },
          },
            h('div.grow', { style: { fontWeight: '600', fontSize: '13px' } }, l.version),
            h('span.badge.' + (l.stable ? 'badge-green' : 'badge-orange'), null, l.stable ? '稳定' : '测试'),
          ));
        }
      } catch (e) {
        window.Dom.clear(verPane).append(
          h('div.empty', null, h('div.empty-icon', null, '📡'), e.message),
          h('div.row', { style: { justifyContent: 'center' } },
            h('button.btn.btn-sm.pressable', { onclick: () => drawVers() }, '🔄 重试'),
          ),
        );
      }
    };
    const L_NAME = (k) => k;

    const avail = {}; // key -> true / false / null(未知)
    for (const L of LOADERS) {
      const card = h('div.wizard-loader' + (sel.loader === L.key ? '.chosen' : '') + (L.cls ? '.' + L.cls : ''), {
        onclick: () => {
          if (avail[L.key] === false) {
            window.Toast.warn('该 Minecraft 版本没有可用的 ' + L.name);
            return;
          }
          sel.loader = L.key;
          sel.loaderVer = null;
          if (L.key === 'vanilla') sel.name = sel.mc;
          else if (!sel.name || sel.name.indexOf(L.key) === 0 || sel.name.indexOf(L.name) === 0) {
            sel.name = L.key + '-' + sel.mc;
          }
          grid.querySelectorAll('.wizard-loader').forEach((x) => x.classList.remove('chosen'));
          card.classList.add('chosen');
          syncNext();
          drawVers();
        },
      },
        h('div.ver-icon.ver-icon-img', { innerHTML: window.LoaderIcon.svg(L.key, 30) }),
        h('div.grow', null,
          h('div', { style: { fontWeight: '650', fontSize: '13.5px' } }, L.name),
          h('div.faint.loader-desc', null, L.desc),
        ),
      );
      grid.append(card);
      if (L.key === 'vanilla') { avail[L.key] = true; continue; }
      // 按当前 MC 版本检测加载器是否可用（查不到 = 未知，保持可选）
      window.smcl.listLoaders(L.key, sel.mc).then((list) => {
        avail[L.key] = Array.isArray(list) && list.length > 0;
        if (!avail[L.key]) {
          card.classList.add('disabled');
          card.title = '该版本没有 ' + L.name + ' 支持';
          const desc = card.querySelector('.loader-desc');
          if (desc) desc.textContent = '该版本不支持';
          if (sel.loader === L.key) { sel.loader = 'vanilla'; sel.loaderVer = null; card.classList.remove('chosen'); syncNext(); drawVers(); }
        }
      }).catch(() => { avail[L.key] = null; });
    }
    if (sel.loader) drawVers();
    syncNext();
  }

  function drawStep3(box) {
    const nameInput = h('input.input', { value: sel.name, oninput: (e) => { sel.name = e.target.value; } });
    const isolateSel = h('select.select', null,
      h('option', { value: 'auto', selected: sel.isolate === 'auto' }, '跟随全局设置'),
      h('option', { value: 'true', selected: sel.isolate === 'true' }, '版本隔离（独立 mods/saves）'),
      h('option', { value: 'false', selected: sel.isolate === 'false' }, '共享目录'),
    );
    isolateSel.addEventListener('change', () => { sel.isolate = isolateSel.value; });
    box.append(
      h('div.field', null,
        h('span.field-label', null, '实例名'),
        nameInput,
        h('span.field-hint', null, sel.loader === 'vanilla'
          ? '纯原版实例，稍后可在实例设置里改名/装加载器'
          : `将安装 ${sel.loader} ${sel.loaderVer}，底座 ${sel.mc} 缺失时自动补装`),
      ),
      h('div.field.mt-8', null, h('span.field-label', null, '版本隔离'), isolateSel),
    );
  }

  let creating = false;
  async function create() {
    if (creating) return;
    creating = true;
    const el = bodyEl;
    window.Dom.clear(el);
    el.append(
      h('div.col', { style: { gap: '12px', padding: '30px 6px' } },
        h('div.row', null,
          h('div', { style: { fontWeight: '700', fontSize: '15px' }, className: 'grow' }, `正在创建 ${sel.name || sel.mc} …`),
          h('button.btn.btn-sm.pressable', { onclick: () => {
            modalRef.close(null);
            window.Toast.info('任务已转入后台，进度见右下角');
          } }, '后台运行'),
        ),
        h('div.progress', null, h('div.progress-bar', { id: 'createWizBar', style: { width: '0%' } })),
        h('div.progress-meta', null, h('span', { id: 'createWizMsg' }, '准备中…'), h('span', { id: 'createWizPct' }, '')),
      ),
    );
    const onLoaderSub = window.smcl.onLoader((p) => {
      const bar = document.getElementById('createWizBar');
      if (!bar) return;
      bar.style.width = (p.percent || 0) + '%';
      document.getElementById('createWizMsg').textContent = p.message || '';
      document.getElementById('createWizPct').textContent = p.percent != null ? p.percent + '%' : '';
    });
    const onInstallSub = window.smcl.onInstall((p) => {
      const bar = document.getElementById('createWizBar');
      if (!bar) return;
      bar.style.width = (p.percent || 0) + '%';
      document.getElementById('createWizMsg').textContent = p.message || '';
      document.getElementById('createWizPct').textContent = p.percent != null ? p.percent + '%' : '';
    });
    try {
      if (sel.loader === 'vanilla') {
        const r = await window.smcl.install(sel.mc, sel.mcEntry.url);
        if (!r.ok) throw new Error(r.error || '安装失败');
      } else {
        await window.smcl.installLoader(sel.loader, sel.mc, sel.loaderVer, sel.name || '');
      }
      if (sel.isolate !== 'auto') {
        const inst = (window.Store.get('installed') || []).find((x) => x.id === (sel.name || sel.mc));
        if (inst) await window.smcl.instanceSaveSettings(inst.dir, inst.id, { isolate: sel.isolate === 'true' }).catch(() => {});
      }
      window.Toast.success('实例创建成功：' + (sel.name || sel.mc));
      onLoaderSub(); onInstallSub();
      modalRef.close(true);
      window.__sizesAt = 0;
      window.app.refreshInstalled();
      window.app.goto('versions');
    } catch (e) {
      onLoaderSub(); onInstallSub();
      const errMsg = String(e.message || e).replace(/^Error: /, '');
      if (/取消/.test(errMsg)) {
        window.Tasks && window.Tasks.fail('创建实例 ' + (sel.name || sel.mc), '已取消');
        try { modalRef.close(false); } catch {}
        window.Toast.info('已取消创建实例');
        return;
      }
      window.Tasks && window.Tasks.fail('创建实例 ' + (sel.name || sel.mc), e.message);
      if (!document.body.contains(el)) {
        window.TaskCard.finish(false, '实例创建失败');
        window.Toast.error(e.message.replace(/^Error: /, ''));
        return;
      }
      window.Dom.clear(el).append(
        h('div.empty', null, h('div.empty-icon', null, '⚠'), e.message.replace(/^Error: /, '')),
        h('div.row', { style: { justifyContent: 'center' } },
          h('button.btn.btn-primary.pressable', { onclick: () => { creating = false; step = 1; draw(); } }, '返回重试'),
        ),
      );
    }
  }
  }
  window.Pages = window.Pages || {};
  window.Pages.download = window.Pages.download || {};
  window.Pages.download.openCreateWizard = openCreateWizard;
})();