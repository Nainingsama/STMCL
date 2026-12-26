'use strict';
/** 资源搜索中文处理、MC百科译名与前置依赖计划测试 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stmcl-content-'));
const electronMock = {
  app: {
    isPackaged: false,
    getVersion: () => '1.0.1',
    getPath: (key) => (key === 'exe' ? path.join(tmpRoot, 'STMCL.exe') : tmpRoot),
    relaunch() {},
    exit() {},
    disableHardwareAcceleration() {},
    whenReady: () => Promise.resolve(),
    on() {},
    requestSingleInstanceLock: () => true,
    setPath() {},
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  },
  BrowserWindow: class { constructor() { this.webContents = { on() {}, send() {} }; } loadFile() {} on() {} show() {} },
  ipcMain: { handle() {}, on() {} },
  dialog: {},
  shell: {},
  Notification: class { static isSupported() { return false; } },
  clipboard: {},
  protocol: {},
  nativeImage: {},
  net: {},
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};

const settings = require('../main/core/settings');
settings.init();
const mcDir = path.join(tmpRoot, '.minecraft');
settings.save({ mcDir, cfApiKey: '' });
const net = require('../main/core/net');
const content = require('../main/core/content');
const translation = require('../main/core/translation');

function modrinthHit(id, title) {
  return {
    project_id: id,
    slug: id,
    title,
    description: `${title} desc`,
    author: 'auth',
    downloads: 1,
    follows: 1,
    icon_url: '',
    date_modified: '2026-01-01T00:00:00Z',
    versions: ['1.0'],
    categories: ['optimization'],
  };
}

function makeInstance() {
  const inst = 'fabric-loader-0.15.11-1.20.1';
  const dir = path.join(mcDir, 'versions', inst);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${inst}.json`), JSON.stringify({
    id: inst, clientVersion: '1.20.1', mainClass: 'net.minecraft.client.main.Main', libraries: [],
  }));
  return inst;
}

async function run() {
  console.log('—— 资源搜索与前置依赖');
  const origFetchJson = net.fetchJson;
  const origDownload = net.download;

  await test('离线译名可反向显示中文，跳过不合格条目', () => {
    assert.equal(translation.reverseLookup('Sodium'), '钠');
    assert.equal(translation.reverseLookup('Create'), '机械动力');
    assert.equal(translation.reverseLookup('Ferrous Grass'), null);
  });

  await test('中文搜索保留原词并合并译名结果', async () => {
    const urls = [];
    net.fetchJson = async (url) => {
      urls.push(String(url));
      const decoded = decodeURIComponent(String(url));
      if (String(url).includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.includes('key=Create')) {
          return [{ data: { mcmod_id: '2021', chinese_name: '机械动力', sub_name: 'Create' }, description: '机械动力简介' }];
        }
        return [];
      }
      if (String(url).includes('search.mcmod.cn')) return '<html></html>';
      if (decoded.includes('query=机械动力')) {
        return { total_hits: 1, hits: [modrinthHit('base1', '中文匹配模组')] };
      }
      if (decoded.includes('query=Create')) {
        return { total_hits: 1, hits: [modrinthHit('create1', 'Create')] };
      }
      throw new Error('unexpected url ' + decoded);
    };
    const payload = { source: 'modrinth', type: 'mod', query: '机械动力', gameVersion: '', loader: '', limit: 10, offset: 0 };
    const result = await content.search(payload);
    assert.equal(payload.query, '机械动力', '后端不应改写调用方 query');
    assert.equal(result.hits.length, 2);
    assert.equal(result.hits[0].title, 'Create', '译名结果应排在前面');
    assert.equal(result.hits[0].titleZh, '机械动力', '搜索结果应直接携带 MC百科中文名');
    assert.equal(result.hits[0].mcmodId, '2021');
    assert.equal(result.hits[0].localized, true);
    assert.ok(result.alias && /机械动力 → Create/.test(result.alias.to), '应返回译名提示');
    assert.ok(urls.some((u) => decodeURIComponent(u).includes('query=机械动力')), '应直接搜索中文原词');
    assert.ok(urls.some((u) => decodeURIComponent(u).includes('query=Create')), '应追加译名搜索');
  });

  await test('纯中文有效搜索不触发额外别名改写', async () => {
    const urls = [];
    net.fetchJson = async (url) => {
      urls.push(String(url));
      const decoded = decodeURIComponent(String(url));
      if (String(url).includes('mcmod-api.zkitefly.eu.org')) return [];
      if (String(url).includes('search.mcmod.cn')) return '<html></html>';
      if (decoded.includes('query=红石测试')) {
        return { total_hits: 1, hits: [modrinthHit('red1', '红石测试模组')] };
      }
      throw new Error('unexpected url ' + decoded);
    };
    const result = await content.search({
      source: 'modrinth', type: 'mod', query: '红石测试', gameVersion: '', loader: '', limit: 10, offset: 0,
    });
    const searchUrls = urls.filter((u) => u.includes('api.modrinth.com'));
    assert.equal(searchUrls.length, 1, '有结果时不应改写或额外查询其他关键词');
    assert.equal(result.hits[0].title, '红石测试模组');
    assert.equal(result.alias, undefined);
  });

  await test('中文搜索用内置 MC百科译名合并英文结果', async () => {
    content.clearCache();
    translation.learn('时装盔甲', 'CosmeticArmor');
    const urls = [];
    net.fetchJson = async (url) => {
      urls.push(String(url));
      const decoded = decodeURIComponent(String(url)).replace(/\+/g, ' ');
      if (String(url).includes('mcmod-api.zkitefly.eu.org')) return [];
      if (String(url).includes('search.mcmod.cn')) return '<html></html>';
      if (decoded.includes('query=时装盔甲')) {
        return { total_hits: 1, hits: [modrinthHit('m1', '秘银工艺')] };
      }
      if (decoded.includes('query=Cosmetic Armor')) {
        return { total_hits: 2, hits: [modrinthHit('ca', 'Cosmetic Armor'), modrinthHit('ca2', 'Cosmetic Armor Reworked')] };
      }
      throw new Error('unexpected url ' + decoded);
    };
    const result = await content.search({
      source: 'modrinth', type: 'mod', query: '时装盔甲', gameVersion: '', loader: '', limit: 24, offset: 0,
    });
    assert.ok(result.alias && result.alias.to.includes('Cosmetic Armor'));
    assert.equal(result.hits[0].title, 'Cosmetic Armor');
    assert.equal(result.hits[0].titleZh, '时装盔甲');
    assert.equal(result.hits[0].mcmodId, '5528');
    assert.ok(result.hits.some((h) => h.title === '秘银工艺'), '原中文搜索结果仍应保留');
    assert.ok(!urls.some((u) => decodeURIComponent(u).includes('s/key=时装盔甲')), '内置译名不应再查 MC百科');
  });

  await test('中文原词有结果时仍合并 MC百科译名', async () => {
    content.clearCache();
    net.fetchJson = async (url) => {
      const text = String(url);
      const decoded = decodeURIComponent(text).replace(/\+/g, ' ');
      if (text.includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.includes('key=测试译名')) {
          return [{ data: { mcmod_id: '9001', chinese_name: '测试译名', sub_name: 'Test Alias Mod' } }];
        }
        return [];
      }
      if (text.includes('search.mcmod.cn')) {
        if (decoded.includes('key=测试译名')) {
          return '<div class="head"><a href="https://www.mcmod.cn/class/9001.html">测试译名 (Test Alias Mod)</a></div>';
        }
        return '';
      }
      if (decoded.includes('query=测试译名')) {
        return { total_hits: 1, hits: [modrinthHit('base1', '无关结果')] };
      }
      if (decoded.includes('query=Test Alias Mod')) {
        return { total_hits: 1, hits: [modrinthHit('alias1', 'Test Alias Mod')] };
      }
      throw new Error('unexpected url ' + decoded);
    };
    const result = await content.search({
      source: 'modrinth', type: 'mod', query: '测试译名', gameVersion: '', loader: '', limit: 10, offset: 0,
    });
    assert.ok(result.alias && result.alias.to.includes('Test Alias Mod'));
    assert.equal(result.hits[0].title, 'Test Alias Mod', '译名结果应排在前');
    assert.ok(result.hits.some((h) => h.title === '无关结果'), '原词结果应保留');
  });

  await test('驼峰标题 MC百科搜索变体解析直链', async () => {
    content.clearCache();
    const queries = [];
    net.fetchJson = async (url) => {
      const text = String(url);
      const decoded = decodeURIComponent(text);
      queries.push(decoded);
      if (text.includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.endsWith('key=TestCamelMod')) return [];
        if (decoded.endsWith('key=test')) {
          return [{ data: { mcmod_id: '7777', chinese_name: '测试驼峰模组', sub_name: 'TestCamelMod' } }];
        }
        return [];
      }
      throw new Error('fast 模式不应抓取官方搜索页: ' + decoded);
    };
    const loc = await content.localizeProjects({ titles: ['TestCamelMod'], fast: true });
    assert.equal(loc.TestCamelMod.zh, '测试驼峰模组');
    assert.equal(loc.TestCamelMod.mcmodId, '7777');
    assert.equal(queries.length, 2, '先查原词，再查驼峰首词变体');
  });

  await test('搜索后自动预取并翻译下一页', async () => {
    content.clearCache();
    net.fetchJson = async (url) => {
      const text = String(url);
      const decoded = decodeURIComponent(text).replace(/\+/g, ' ');
      if (text.includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.includes('key=Prefetch Mod')) {
          return [{ data: { mcmod_id: '8888', chinese_name: '预取模组', sub_name: 'Prefetch Mod' } }];
        }
        return [];
      }
      if (text.includes('search.mcmod.cn')) return '';
      if (decoded.includes('offset=0')) {
        return { total_hits: 40, hits: [modrinthHit('p1', 'Prefetch Mod')] };
      }
      if (decoded.includes('offset=24')) {
        return { total_hits: 40, hits: [modrinthHit('p2', 'Prefetch Mod')] };
      }
      throw new Error('unexpected url ' + decoded);
    };
    const first = await content.search({
      source: 'modrinth', type: 'mod', query: '', gameVersion: '', loader: '', limit: 24, offset: 0,
    }, { autoPrefetch: true });
    assert.equal(first.hits[0].title, 'Prefetch Mod');
    let cached = null;
    for (let i = 0; i < 80 && !cached; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      cached = content.searchCached({
        source: 'modrinth', type: 'mod', query: '', gameVersion: '', loader: '', limit: 24, offset: 24,
      });
    }
    assert.ok(cached, '下一页应被后台预取进缓存');
    assert.equal(cached.hits[0].titleZh, '预取模组');
    assert.equal(cached.hits[0].mcmodId, '8888');
  });

  await test('MC百科查询移除 filter=mod 并解析中英标题与简介', async () => {
    const queries = [];
    net.fetchJson = async (url) => {
      const text = String(url);
      const decoded = decodeURIComponent(text);
      queries.push(text);
      if (text.includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.includes('key=TestModZZ')) {
          return [{
            address: 'https://www.mcmod.cn/class/9999.html',
            data: { mcmod_id: '9999', chinese_name: '[测试] 测试模组ZZ', sub_name: 'TestModZZ' },
            description: '[h1=概述]这是一个&nbsp;中文简介，用于测试。',
          }];
        }
        if (decoded.includes('key=红石测试')) return [];
        return [];
      }
      if (decoded.includes('key=TestModZZ')) {
        return '<div class="result-item"><div class="head"><a target="_blank" href="https://www.mcmod.cn/class/9999.html">[测试] 测试模组ZZ (<em>TestModZZ</em>)</a></div><div class="body">[h1=概述]这是一个&nbsp;中文简介，用于测试。</div></div>';
      }
      if (decoded.endsWith('key=红石测试')) {
        return '<div class="result-item"><div class="head"><a href="https://www.mcmod.cn/class/123.html">红石测试 (<em>Redstone Test</em>)</a></div><div class="body">红石测试简介</div></div>';
      }
      return '';
    };
    const loc = await content.localizeProjects({ titles: ['TestModZZ', 'TestModZZ'] });
    assert.equal(loc.TestModZZ.zh, '测试模组ZZ');
    assert.ok(loc.TestModZZ.desc.includes('中文简介'), '应解析结果简介');
    assert.equal(queries.length, 1, '重复标题只请求一次');

    const alias = await content.chineseAlias('红石测试别名');
    assert.equal(alias.length, 0);
    const alias2 = await content.chineseAlias('红石测试');
    assert.equal(alias2[0].en, 'Redstone Test');
    assert.ok(queries.every((q) => !/[?&]filter=mod/.test(q)), 'MC百科查询不应带 filter=mod');
  });

  await test('译名以 MC百科 为准，不混用离线内置译名', async () => {
    content.clearCache();
    const queries = [];
    net.fetchJson = async (url) => {
      const text = String(url);
      const decoded = decodeURIComponent(text);
      queries.push(decoded);
      if (text.includes('mcmod-api.zkitefly.eu.org')) {
        if (decoded.includes('key=Iris Test Shaders')) {
          return [{ data: { mcmod_id: '3697', chinese_name: 'Iris光影', sub_name: 'Iris Test Shaders' }, description: '光影模组简介' }];
        }
        if (decoded.includes('key=Just Enough Test')) {
          return [{ data: { mcmod_id: '459', chinese_name: '[JEI] JEI测试管理器', sub_name: 'Just Enough Test' }, description: '物品管理器简介' }];
        }
        if (decoded.includes('key=Create Test')) {
          return [{ data: { mcmod_id: '2021', chinese_name: 'Create Test', sub_name: 'Create Test' }, description: '纯英文标题' }];
        }
        return [];
      }
      if (decoded.includes('key=Iris Test Shaders')) {
        return '<div class="result-item"><div class="head"><a href="https://www.mcmod.cn/class/3697.html">Iris光影 (<em>Iris Test Shaders</em>)</a></div><div class="body">光影模组简介</div></div>';
      }
      if (decoded.includes('key=Just Enough Test')) {
        return '<div class="result-item"><div class="head"><a href="https://www.mcmod.cn/class/459.html">[JEI] JEI测试管理器 (<em>Just</em><em>Enough</em><em>Test</em>)</a></div><div class="body">物品管理器简介</div></div>';
      }
      if (decoded.includes('key=Create Test')) {
        return '<div class="result-item"><div class="head"><a href="https://www.mcmod.cn/class/2021.html"><em>Create Test</em></a></div><div class="body">纯英文标题</div></div>';
      }
      return '';
    };
    const loc = await content.localizeProjects({ titles: ['Iris Test Shaders', 'Just Enough Test (JET)', 'Create Test'] });
    assert.equal(loc['Iris Test Shaders'].zh, 'Iris光影', '不能优先使用内置离线译名');
    assert.equal(loc['Iris Test Shaders'].mcmodId, '3697', '应保留 MC百科条目 ID');
    assert.equal(loc['Just Enough Test (JET)'].zh, 'JEI测试管理器', '应去掉 MC百科标题前缀并兼容缩写括号');
    assert.equal(loc['Just Enough Test (JET)'].mcmodId, '459');
    assert.ok(queries.some((q) => q.includes('key=Just Enough Test') && !q.includes('(JET)')), '查询 MC百科时应去掉标题末尾缩写');
    assert.equal(loc['Create Test'].zh, '', 'MC百科仅有英文名时不回退内置译名');
    assert.equal(loc['Create Test'].mcmodId, '2021', '无中文名但有 MC百科页面时仍需保留条目 ID');
  });

  await test('内置 MC百科词典无需网络即可立即返回中文', async () => {
    content.clearCache();
    net.fetchJson = async () => { throw new Error('should not call network'); };
    const loc = await content.localizeProjects({ titles: ['Just Enough Items (JEI)', 'JourneyMap', 'I18nUpdateMod', 'Cosmetic Armor'] });
    assert.equal(loc['Just Enough Items (JEI)'].zh, 'JEI物品管理器');
    assert.equal(loc['Just Enough Items (JEI)'].mcmodId, '459');
    assert.equal(loc['JourneyMap'].zh, '旅行地图');
    assert.equal(loc['JourneyMap'].mcmodId, '198');
    assert.equal(loc.I18nUpdateMod.zh, '自动汉化更新');
    assert.equal(loc.I18nUpdateMod.mcmodId, '1188');
    assert.equal(loc['Cosmetic Armor'].zh, '时装盔甲');
    assert.equal(loc['Cosmetic Armor'].mcmodId, '5528');
  });

  await test('项目详情信息与 CurseForge 版本前置', async () => {
    settings.save({ cfApiKey: 'test-key' });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('mcmod-api.zkitefly.eu.org')) return [];
      if (text.includes('search.mcmod.cn')) return '<html></html>';
      if (text.includes('/mods/555/files')) {
        return {
          data: [{
            id: 1, fileName: 'demo.jar', displayName: 'Demo 1', fileDate: '2026-01-01T00:00:00Z',
            gameVersions: ['26.4.1', 'NeoForge'], fileLength: 10, downloadUrl: 'https://x/demo.jar',
            releaseType: 1, dependencies: [
              { modId: 777, relationType: 3 },
              { modId: 888, relationType: 2 },
              { modId: 306612, relationType: 3 },
            ],
          }],
        };
      }
      if (text.includes('/mods/555')) {
        return {
          data: {
            id: 555, name: 'CF Demo', slug: 'cf-demo', summary: '摘要', authors: [{ name: 'Author' }],
            downloadCount: 10, thumbsUpCount: 2, logo: { thumbnailUrl: 'https://img/logo.png' },
            dateModified: '2026-01-01T00:00:00Z', categories: [{ name: 'Library' }],
            latestFilesIndexes: [
              { gameVersion: '26.4.1', modLoader: 6 },
              { gameVersion: '26.4.1', modLoader: 4 },
              { gameVersion: '1.20.1', modLoader: 1 },
              { gameVersion: '1.20.1', modLoader: 1 },
            ],
          },
        };
      }
      throw new Error('unexpected url ' + text);
    };
    const meta = await content.projectMeta('curseforge', '555');
    assert.equal(meta.title, 'CF Demo');
    assert.equal(meta.description, '摘要');
    assert.equal(meta.iconUrl, 'https://img/logo.png');
    assert.ok(meta.gameVersions.includes('26.4.1'));
    assert.deepEqual(
      meta.fileGroups.map((g) => `${g.loader}|${g.gameVersion}`).sort(),
      ['fabric|26.4.1', 'forge|1.20.1', 'neoforge|26.4.1'],
      '应返回去重后的版本/加载器分组供详情页按需加载'
    );
    const vers = await content.versions('curseforge', '555', { type: 'mod', offset: 0, limit: 50 });
    assert.equal(vers[0].dependencies.length, 1);
    assert.equal(vers[0].dependencies[0].projectId, '777');
    assert.equal(vers[0].dependencies[0].type, 'required');
  });

  await test('Modrinth 前置计划区分普通前置与 Fabric API，并按选择安装', async () => {
    const inst = makeInstance();
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('/version/ver1')) {
        return {
          id: 'ver1', loaders: ['fabric'],
          files: [{ url: 'https://cdn.example/main.jar', filename: 'main.jar', size: 10, hashes: { sha1: 'a' } }],
          dependencies: [
            { dependency_type: 'required', project_id: 'P_red' },
            { dependency_type: 'required', project_id: 'P_fabric' },
            { dependency_type: 'optional', project_id: 'P_opt' },
          ],
        };
      }
      if (text.endsWith('/project/P_red')) return { title: 'Redstone Lib', slug: 'redstone-lib' };
      if (text.endsWith('/project/P_fabric')) return { title: 'Fabric API', slug: 'fabric-api' };
      if (text.includes('/project/P_red/version')) {
        return [{ id: 'dv1', version_number: '1.0', files: [{ url: 'https://cdn.example/redstone.jar', filename: 'redstone.jar', size: 5, hashes: { sha1: 'b' } }] }];
      }
      if (text.includes('/project/P_fabric/version')) {
        return [{ id: 'dv2', version_number: '0.1', files: [{ url: 'https://cdn.example/fabric-api.jar', filename: 'fabric-api.jar', size: 5, hashes: { sha1: 'c' } }] }];
      }
      throw new Error('unexpected url ' + text);
    };
    const base = { source: 'modrinth', projectId: 'P_main', versionId: 'ver1', instance: inst, dir: mcDir, type: 'mod' };
    const plan = await content.planInstall(base);
    assert.equal(plan.main.filename, 'main.jar');
    assert.equal(plan.dependencies.length, 1);
    assert.equal(plan.dependencies[0].title, 'Redstone Lib');
    assert.equal(plan.autoDependencies.length, 0, 'Fabric API 应完全忽略');
    assert.equal(plan.items.length, 2);
    assert.ok(!plan.items.some((x) => /fabric-api/i.test(x.filename)), '不应下载 Fabric API');

    const downloads = [];
    net.download = async (url, dest) => { downloads.push(path.basename(dest)); };
    const r0 = await content.install(base);
    assert.deepEqual(downloads, ['main.jar'], '默认安装不应自动下载任何前置');
    assert.equal(r0.files.filter((f) => f.dep).length, 0);

    downloads.length = 0;
    const r1 = await content.install({ ...base, selectedDependencies: [] });
    assert.deepEqual(downloads, ['main.jar'], '未选择时不下载前置');
    assert.equal(r1.files.filter((f) => f.dep).length, 0);

    downloads.length = 0;
    const r2 = await content.install({ ...base, selectedDependencies: [plan.dependencies[0].key] });
    assert.deepEqual(downloads, ['main.jar', 'redstone.jar']);
    assert.equal(r2.files.filter((f) => f.dep).length, 1);
  });

  await test('CurseForge 前置计划解析普通前置与 Fabric API', async () => {
    settings.save({ cfApiKey: 'test-key' });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('/mods/100/files/200')) {
        return {
          data: {
            id: 200, fileName: 'cf-main.jar', fileLength: 10, downloadUrl: 'https://cf.example/main.jar',
            gameVersions: ['1.20.1', 'Fabric'],
            dependencies: [{ modId: 300, relationType: 3 }, { modId: 400, relationType: 3 }],
          },
        };
      }
      if (text.endsWith('/mods/300')) return { data: { id: 300, name: 'CF Lib', slug: 'cf-lib' } };
      if (text.endsWith('/mods/400')) return { data: { id: 400, name: 'Fabric API', slug: 'fabric-api' } };
      if (text.includes('/mods/300/files')) {
        return { data: [{ id: 301, fileName: 'cf-lib.jar', fileLength: 3, downloadUrl: 'https://cf.example/lib.jar', fileDate: '2026-01-01T00:00:00Z' }] };
      }
      if (text.includes('/mods/400/files')) {
        return { data: [{ id: 401, fileName: 'fabric-api.jar', fileLength: 3, downloadUrl: 'https://cf.example/fabric.jar', fileDate: '2026-01-02T00:00:00Z' }] };
      }
      throw new Error('unexpected url ' + text);
    };
    const plan = await content.planInstall({
      source: 'curseforge', projectId: '100', versionId: '200', instance: makeInstance(), dir: mcDir, type: 'mod',
    });
    assert.equal(plan.main.filename, 'cf-main.jar');
    assert.deepEqual(plan.dependencies.map((d) => d.title), ['CF Lib']);
    assert.deepEqual(plan.autoDependencies, [], 'Fabric API 不应进入安装/展示列表');
  });

  await test('应用能源2：词典直链与 CurseForge 原图回退', async () => {
    content.clearCache();
    settings.save({ cfApiKey: 'test-key' });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('mcmod-api.zkitefly.eu.org') || text.includes('search.mcmod.cn')) {
        throw new Error('内置词典命中时不应查询 MC百科网络');
      }
      if (text.includes('/mods/search')) {
        return {
          data: [{
            id: 223794,
            name: 'Applied Energistics 2',
            slug: 'applied-energistics-2',
            summary: 'A Mod about Matter, Energy and using them to conquer the world..',
            authors: [{ name: 'thetechnici4n' }],
            downloadCount: 234789048,
            thumbsUpCount: 5000,
            logo: {
              id: 1025127,
              thumbnailUrl: '',
              url: 'https://media.forgecdn.net/avatars/1025/127/638548475358792693.webp',
            },
            dateModified: '2026-12-20T12:39:18.687Z',
            latestFilesIndexes: [],
            categories: [],
          }],
          pagination: { totalCount: 1 },
        };
      }
      throw new Error('unexpected url ' + text);
    };
    const result = await content.search({
      source: 'curseforge', type: 'mod', query: 'Applied Energistics 2', gameVersion: '', loader: '', limit: 10, offset: 0,
    });
    const hit = result.hits.find((h) => h.id === '223794');
    assert.ok(hit, '应返回应用能源2');
    assert.equal(hit.titleZh, '应用能源2');
    assert.equal(hit.mcmodId, '260', '应保存 MC百科条目 ID 以便直链跳转');
    assert.equal(hit.iconUrl, 'https://media.forgecdn.net/avatars/1025/127/638548475358792693.webp', '缩略图缺失时应回退原图 URL');
  });

  await test('未填写个人 API Key 时通过公共 CurseForge 镜像访问（不走皮肤站中转）', async () => {
    content.clearCache();
    settings.save({ cfApiKey: '' });
    const calls = [];
    const origFetchJson = net.fetchJson;
    net.fetchJson = async (url, opts = {}) => {
      const text = String(url);
      calls.push({ url: text, headers: opts.headers || {} });
      if (text.startsWith('https://mod.mcimirror.top/curseforge/v1/mods/search')) {
        assert.ok(!opts.headers || !opts.headers['x-api-key'], '公共镜像请求不应携带本地 API Key');
        return {
          data: [{
            id: 9001, name: 'CF Public Mod', slug: 'cf-public', summary: '公共镜像测试',
            authors: [{ name: 'Author' }], downloadCount: 123, thumbsUpCount: 4,
            latestFilesIndexes: [], categories: [],
          }],
          pagination: { totalCount: 1 },
        };
      }
      throw new Error('unexpected url ' + text);
    };
    try {
      assert.equal(content.hasCfKey(), true, '没有个人 Key 也应可用（公共镜像）');
      const r = await content.search({
        source: 'curseforge', type: 'mod', query: 'cf public', gameVersion: '', loader: '', limit: 5, offset: 0,
      });
      assert.equal(r.total, 1);
      assert.equal(r.hits[0].title, 'CF Public Mod');
      assert.ok(calls.length >= 1, '应实际请求公共镜像');
      assert.ok(calls.length >= 1 && calls[0].url.startsWith('https://mod.mcimirror.top/curseforge/v1/mods/search'), '应直连公共 CurseForge 镜像');
      assert.ok(!calls.some((c) => c.url.includes('www.swustmc.com')), '个人域不应走皮肤站中转');
    } finally {
      net.fetchJson = origFetchJson;
    }
  });

  await test('全部来源同时搜索 Modrinth 与 CurseForge 并交替分页', async () => {
    content.clearCache();
    settings.save({ cfApiKey: 'test-key' });
    const cfItem = (id, name) => ({
      id, name, slug: `cf-${id}`, summary: `${name} summary`, authors: [{ name: 'CF Author' }],
      downloadCount: 100, thumbsUpCount: 10, logo: { thumbnailUrl: '', url: '' },
      dateModified: '2026-12-20T00:00:00Z', latestFilesIndexes: [], categories: [],
    });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('mcmod-api.zkitefly.eu.org')) return [];
      if (text.includes('search.mcmod.cn')) return '';
      if (text.includes('api.modrinth.com/v2/search')) {
        const u = new URL(text);
        const off = Number(u.searchParams.get('offset')) || 0;
        const lim = Number(u.searchParams.get('limit')) || 20;
        const hits = [];
        for (let i = 0; i < lim && off + i < 10; i += 1) hits.push(modrinthHit(`m${off + i}`, `Mod ${off + i}`));
        return { total_hits: 10, hits };
      }
      if (text.includes('api.curseforge.com/v1/mods/search')) {
        const u = new URL(text);
        const off = Number(u.searchParams.get('index')) || 0;
        const lim = Number(u.searchParams.get('pageSize')) || 20;
        const data = [];
        for (let i = 0; i < lim && off + i < 10; i += 1) data.push(cfItem(1000 + off + i, `CF ${off + i}`));
        return { data, pagination: { totalCount: 10 } };
      }
      throw new Error('unexpected url ' + text);
    };
    const first = await content.search({
      source: 'all', type: 'mod', query: '', gameVersion: '', loader: '', limit: 6, offset: 0,
    });
    assert.equal(first.source, 'all');
    assert.equal(first.total, 20);
    assert.deepEqual(first.sources, ['modrinth', 'curseforge']);
    assert.deepEqual(
      first.hits.map((h) => `${h.source}:${h.id}`),
      ['modrinth:m0', 'curseforge:1000', 'modrinth:m1', 'curseforge:1001', 'modrinth:m2', 'curseforge:1002'],
      '应同时包含两个来源并交替合并'
    );
    const cached = content.searchCached({
      source: 'all', type: 'mod', query: '', gameVersion: '', loader: '', limit: 6, offset: 0,
    });
    assert.ok(cached && cached.hits.length === 6, '全部来源搜索应写入缓存');
    const second = await content.search({
      source: 'all', type: 'mod', query: '', gameVersion: '', loader: '', limit: 6, offset: 6,
    });
    assert.deepEqual(
      second.hits.map((h) => `${h.source}:${h.id}`),
      ['modrinth:m3', 'curseforge:1003', 'modrinth:m4', 'curseforge:1004', 'modrinth:m5', 'curseforge:1005'],
      '翻页应继续交替合并两个来源'
    );
  });

  await test('全部来源分页在单边结果不足时补齐另一来源', async () => {
    content.clearCache();
    settings.save({ cfApiKey: 'test-key' });
    const cfItem = (id, name) => ({
      id, name, slug: `cf-${id}`, summary: `${name} summary`, authors: [{ name: 'CF Author' }],
      downloadCount: 100, thumbsUpCount: 10, logo: { thumbnailUrl: '', url: '' },
      dateModified: '2026-12-20T00:00:00Z', latestFilesIndexes: [], categories: [],
    });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('mcmod-api.zkitefly.eu.org')) return [];
      if (text.includes('search.mcmod.cn')) return '';
      if (text.includes('api.modrinth.com/v2/search')) {
        const u = new URL(text);
        const off = Number(u.searchParams.get('offset')) || 0;
        const lim = Number(u.searchParams.get('limit')) || 20;
        const hits = [];
        for (let i = 0; i < lim && off + i < 2; i += 1) hits.push(modrinthHit(`m${off + i}`, `Mod ${off + i}`));
        return { total_hits: 2, hits };
      }
      if (text.includes('api.curseforge.com/v1/mods/search')) {
        const u = new URL(text);
        const off = Number(u.searchParams.get('index')) || 0;
        const lim = Number(u.searchParams.get('pageSize')) || 20;
        const data = [];
        for (let i = 0; i < lim && off + i < 12; i += 1) data.push(cfItem(`c${off + i}`, `CF ${off + i}`));
        return { data, pagination: { totalCount: 12 } };
      }
      throw new Error('unexpected url ' + text);
    };
    const page1 = await content.search({
      source: 'all', type: 'mod', query: '', gameVersion: '', loader: '', limit: 6, offset: 0,
    });
    assert.equal(page1.total, 14);
    assert.deepEqual(page1.hits.map((h) => h.id), ['m0', 'c0', 'm1', 'c1', 'c2', 'c3']);
    const page2 = await content.search({
      source: 'all', type: 'mod', query: '', gameVersion: '', loader: '', limit: 6, offset: 6,
    });
    assert.deepEqual(page2.hits.map((h) => h.id), ['c4', 'c5', 'c6', 'c7', 'c8', 'c9'], '应补齐尾部 CurseForge 结果');
  });

  await test('全部来源在 CurseForge 不可用时自动回退 Modrinth', async () => {
    content.clearCache();
    settings.save({ cfApiKey: 'test-key' });
    net.fetchJson = async (url) => {
      const text = String(url);
      if (text.includes('mcmod-api.zkitefly.eu.org')) return [];
      if (text.includes('search.mcmod.cn')) return '';
      if (text.includes('api.modrinth.com/v2/search')) {
        const u = new URL(text);
        const off = Number(u.searchParams.get('offset')) || 0;
        return { total_hits: 3, hits: off < 3 ? [modrinthHit('m0', 'Mod 0'), modrinthHit('m1', 'Mod 1'), modrinthHit('m2', 'Mod 2')] : [] };
      }
      if (text.includes('api.curseforge.com/v1/mods/search')) throw new Error('CurseForge 暂不可用');
      throw new Error('unexpected url ' + text);
    };
    const result = await content.search({
      source: 'all', type: 'mod', query: 'fallback', gameVersion: '', loader: '', limit: 6, offset: 0,
    });
    assert.equal(result.source, 'all');
    assert.equal(result.total, 3);
    assert.deepEqual(result.sources, ['modrinth']);
    assert.deepEqual(result.hits.map((h) => h.source), ['modrinth', 'modrinth', 'modrinth']);
  });

  await test('CurseForge 批量解析文件信息：一次请求解析多个模组并上报进度', async () => {
    settings.save({ cfApiKey: '' }); // 个人域默认走公开镜像
    const origFetch = global.fetch;
    const requests = [];
    const sha = 'a'.repeat(40);
    global.fetch = async (url, opts = {}) => {
      requests.push({ url: String(url), opts });
      const body = JSON.parse(String(opts.body || '{}'));
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            data: body.fileIds.map((id) => ({
              id,
              modId: id + 10,
              fileName: `mod-${id}.jar`,
              fileLength: 1234 + id,
              downloadUrl: `https://edge.forgecdn.net/files/${id}/mod-${id}.jar`,
              hashes: [{ value: sha, algo: 1 }],
            })),
          });
        },
      };
    };
    try {
      const progressEvents = [];
      const resolved = await content.resolveCurseforgeFiles([
        { projectID: 881001, fileID: 991001 },
        { projectID: 881002, fileID: 991002 },
      ], { onProgress: (p) => progressEvents.push(p) });
      assert.equal(requests.length, 1, '多个文件应合并为一次批量请求');
      assert.ok(requests[0].url.endsWith('/mods/files'), '应调用 CurseForge 批量文件接口');
      assert.equal(requests[0].opts.method, 'POST');
      assert.deepEqual(JSON.parse(requests[0].opts.body).fileIds, [991001, 991002]);
      assert.equal(resolved.size, 2);
      const one = resolved.get('881001/991001');
      assert.equal(one.fileName, 'mod-991001.jar');
      assert.equal(one.dir, 'mods');
      assert.equal(one.size, 1234 + 991001);
      assert.equal(one.hashes.sha1, sha);
      assert.ok(one.urls[0].includes('mod-991001.jar'));
      assert.ok(progressEvents.length >= 2);
      const last = progressEvents[progressEvents.length - 1];
      assert.equal(last.done, 2);
      assert.equal(last.total, 2);
      assert.equal(last.percent, 100);

      // 再次解析应命中内存缓存，不再发起请求
      const again = await content.resolveCurseforgeFiles([
        { projectID: 881001, fileID: 991001 },
        { projectID: 881002, fileID: 991002 },
      ]);
      assert.equal(requests.length, 1, '缓存命中不应重复请求');
      assert.equal(again.size, 2);
    } finally {
      global.fetch = origFetch;
    }
  });

  net.fetchJson = origFetchJson;
  net.download = origDownload;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  summary();
}

run().catch((e) => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  console.error(e);
  process.exit(1);
});
