'use strict';
/** 域邀请解析测试：协议链接 / 拖拽文本 / 粘贴地址都要归一到同一个站点根。 */
const Module = require('module');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { test, assert, summary } = require('./lib');

// ---- electron 桩（domains.js 只用 app.getPath）----
fs.mkdirSync(path.join(__dirname, '.tmp'), { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(__dirname, '.tmp', 'smcl-domains-'));
const electronStub = { app: { getPath: () => path.join(tmpRoot, 'userdata') } };
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const domains = require('../main/core/domains');
const domaincontent = require('../main/core/domaincontent');

async function run() {
  console.log('—— 域邀请');

  await test('四种邀请格式都解析到站点根', () => {
    const cases = [
      ['swustmcl:domain:' + encodeURIComponent('https://www.swustmc.com'), 'https://www.swustmc.com'],
      ['SWUSTMCL:DOMAIN:' + encodeURIComponent('https://www.swustmc.com/'), 'https://www.swustmc.com'],
      ['ymcl:site:' + encodeURIComponent('https://www.swustmc.com'), 'https://www.swustmc.com'],
      ['swustmcl://add-domain?url=' + encodeURIComponent('https://www.swustmc.com'), 'https://www.swustmc.com'],
      ['swustmcl://add-domain/?url=' + encodeURIComponent('https://www.swustmc.com/'), 'https://www.swustmc.com'],
      ['swustmcl://domain?url=' + encodeURIComponent('https://www.swustmc.com/path/'), 'https://www.swustmc.com/path'],
    ];
    for (const [input, expected] of cases) assert.equal(domains.normalizeBase(input), expected, input);
  });

  await test('纯地址与 manifest 地址归一化', () => {
    assert.equal(domains.normalizeBase('www.swustmc.com'), 'https://www.swustmc.com');
    assert.equal(
      domains.normalizeBase('https://www.swustmc.com/api/plugins/launcher-domain/manifest'),
      'https://www.swustmc.com'
    );
    assert.equal(domains.normalizeBase('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  });

  await test('添加域：拉取并归一化站点 manifest', async () => {
    const manifest = {
      version: 1,
      id: 'demo',
      name: '测试社团域',
      description: 'demo',
      icon: '/assets/brand/badge.png',
      yggdrasilUrl: '/api/yggdrasil',
      announcement: { text: 'hi', updatedAt: '2026-01-01T00:00:00Z' },
      servers: [{ id: 's1', name: '生存服', host: 'mc.example.com', port: 25565, online: true, onlineCount: 3, version: 'Velocity 1.7.2-26.3' }],
      resources: [{ id: 'r1', name: '资源包', type: 'resourcepack', url: '/files/pack.zip', sha256: 'a'.repeat(64), size: 10 }],
      packs: [],
      auth: { yggdrasilUrl: '/api/yggdrasil', loginUrl: '/api/auth/login', playersUrl: '/api/players', browserLogin: true },
      curseforge: { relayUrl: '/api/plugins/launcher-domain/curseforge', configured: true },
      homeLayout: { cards: { launch: { visible: true, col: 1, width: 7, row: 1, height: 7 } } },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, data: manifest }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const item = await domains.add(base);
      assert.equal(item.url, base);
      assert.equal(item.manifest.auth.yggdrasilUrl, `${base}/api/yggdrasil`);
      assert.equal(item.manifest.servers[0].host, 'mc.example.com');
      assert.equal(item.manifest.servers[0].online, true);
      assert.equal(item.manifest.servers[0].mcVersion, '26.3');
      assert.equal(item.manifest.resources[0].url, `${base}/files/pack.zip`);
      assert.equal(item.manifest.icon, `${base}/assets/brand/badge.png`);
      assert.equal(item.manifest.auth.browserLogin, true);
      assert.equal(domains.state().activeId, item.id);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('启动参数只挑出域邀请', () => {
    const a = 'swustmcl://add-domain?url=' + encodeURIComponent('https://www.swustmc.com');
    const b = 'swustmcl:domain:' + encodeURIComponent('https://www.swustmc.com');
    assert.equal(domains.inviteFromArgs(['STMCL.exe', '--dev', a]), a);
    assert.equal(domains.inviteFromArgs(['STMCL.exe', b]), b);
    assert.equal(domains.inviteFromArgs(['STMCL.exe', '--dev']), '');
    assert.equal(domains.inviteFromArgs(['swustmcl://other?x=1']), '');
  });

  await test('非法邀请给出明确错误', () => {
    assert.throws(() => domains.normalizeBase('swustmcl://other?url=x'), /不支持的启动器邀请/);
    assert.throws(() => domains.normalizeBase('swustmcl://add-domain'), /邀请中没有域地址/);
    assert.throws(() => domains.normalizeBase('swustmcl:domain:%E0%A4%A'), /编码不正确/);
    assert.throws(() => domains.normalizeBase(''), /请填写域地址或邀请内容/);
  });

  await test('活动插件 1.3.23 字段：不限名额、截止后不可取消', () => {
    const normalize = domaincontent._internal.normalizeActivity;
    const site = 'https://www.swustmc.com';
    const closed = normalize({
      id: 'act_closed',
      status: 'CLOSED',
      endTime: '2099-12-21T00:00',
      signupEnd: '2099-12-21T00:00',
      capacity: 0,
      joinedCount: 16,
      passedCount: 14,
      spotsLeft: -1,
      signupOpen: false,
      cancelOpen: false,
      mine: { status: 'JOINED', verify: 'PASSED' },
    }, site);
    assert.equal(closed.spotsLeft, null);
    assert.equal(closed.passedCount, 14);
    assert.equal(closed.signupOpen, false);
    assert.equal(closed.cancelOpen, false);
    assert.equal(closed.ended, true);

    const open = normalize({
      id: 'act_open',
      status: 'OPEN',
      endTime: '2099-12-21T00:00',
      signupEnd: '2099-12-21T00:00',
      capacity: 20,
      joinedCount: 3,
      spotsLeft: 17,
      signupOpen: true,
      cancelOpen: true,
      mine: { status: 'JOINED', cancelOpen: true },
    }, site);
    assert.equal(open.spotsLeft, 17);
    assert.equal(open.cancelOpen, true);
    assert.equal(open.joined, true);

    const legacy = normalize({
      id: 'act_legacy',
      status: 'OPEN',
      endTime: '2099-12-21T00:00',
      signupEnd: '2020-01-01T00:00',
      capacity: 0,
      joinedCount: 1,
      signupOpen: true,
    }, site);
    assert.equal(legacy.spotsLeft, null);
    assert.equal(legacy.cancelOpen, false);
  });

  summary();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
