'use strict';
/**
 * 启动器更新核心逻辑回归测试（不联网）。
 * 通过 mock electron 让 updater 可以在纯 Node 下加载。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stmcl-updater-test-'));
const userData = path.join(tmpRoot, 'userdata');
fs.mkdirSync(userData, { recursive: true });

const electronMock = {
  app: {
    isPackaged: false,
    getVersion: () => '1.2.0',
    getPath: (name) => {
      if (name === 'userData') return userData;
      if (name === 'exe') return path.join(tmpRoot, 'STMCL.exe');
      return tmpRoot;
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(String(s), 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8'),
  },
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};

const updater = require('../main/core/updater');
const AdmZip = require('adm-zip');

(async () => {
  await test('版本比较', () => {
    assert.equal(updater.compareVersion('1.2.3', '1.2.2'), 1);
    assert.equal(updater.compareVersion('1.2.3', '1.2.3'), 0);
    assert.equal(updater.compareVersion('1.2.3', '1.3.0'), -1);
    // 旧 1.x 属于测试阶段；0.x 测试版优先；0.1.0 之后发布的 1.x 才是正式版阶段。
    assert.equal(updater.isNewerVersion('0.1.0', '1.2.38'), true);
    assert.equal(updater.isNewerVersion('1.2.38', '0.1.0', '2026-12-14T01:00:00Z'), false);
    assert.equal(updater.isNewerVersion('1.0.0', '0.1.0', '2026-12-14T03:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.0.0', '1.2.38', '2026-12-16T00:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.0.0', '0.1.9', '2026-12-16T00:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.2.38', '1.2.37'), true);
    // 1.0.x / 1.1.x 的测试版与正式版共用正式版阶段，按语义化版本区分先后。
    assert.equal(updater.compareVersion('1.0.1-beta.2', '1.0.1-beta.1'), 1);
    assert.equal(updater.compareVersion('1.0.1-beta.10', '1.0.1-beta.2'), 1);
    assert.equal(updater.compareVersion('1.0.1', '1.0.1-beta.1'), 1);
    assert.equal(updater.compareVersion('1.0.1-beta.1', '1.0.1'), -1);
    assert.equal(updater.isNewerVersion('1.0.1-beta.1', '1.0.0', '2026-12-17T00:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.0.1-beta.2', '1.0.1-beta.1', '2026-12-17T00:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.0.1', '1.0.1-beta.1', '2026-12-17T00:00:00Z'), true);
    assert.equal(updater.isNewerVersion('1.0.1-beta.1', '1.0.1', '2026-12-17T00:00:00Z'), false);
  });

  await test('测试版通道取 beta/stable 中较新版本', async () => {
    const beta = (version) => ({ schema: 1, version, channel: 'beta' });
    const stable = (version) => ({ schema: 1, version, channel: 'stable' });
    const load = (b, s) => async (channel) => (channel === 'beta' ? b : s);

    assert.equal((await updater.fetchPreferredManifest('beta', load(beta('1.2.27'), stable('1.2.28')))).version, '1.2.28');
    assert.equal((await updater.fetchPreferredManifest('beta', load(beta('1.2.29'), stable('1.2.28')))).version, '1.2.29');
    assert.equal((await updater.fetchPreferredManifest('beta', load(beta('1.2.28'), stable('1.2.28')))).channel, 'beta');

    const betaMissing = async (channel) => {
      if (channel === 'beta') throw new Error('404');
      return stable('1.2.28');
    };
    assert.equal((await updater.fetchPreferredManifest('beta', betaMissing)).version, '1.2.28');

    const stableMissing = async (channel) => {
      if (channel === 'stable') throw new Error('404');
      return beta('1.2.29');
    };
    assert.equal((await updater.fetchPreferredManifest('beta', stableMissing)).version, '1.2.29');

    const calls = [];
    await updater.fetchPreferredManifest('stable', async (channel) => {
      calls.push(channel);
      return stable('1.2.28');
    });
    assert.deepEqual(calls, ['stable']);

    let error = null;
    try {
      await updater.fetchPreferredManifest('beta', async () => { throw new Error('离线'); });
    } catch (e) {
      error = e;
    }
    assert(error && /离线/.test(error.message));
    assert.equal(updater.selectNewestManifest([beta('1.2.28'), stable('1.2.28')]).channel, 'beta');
    // 测试版带 -beta.N：beta 通道可收到新的测试版；同一主版本的正式版发布后优先正式版。
    assert.equal(updater.selectNewestManifest([beta('1.0.1-beta.1'), stable('1.0.0')]).version, '1.0.1-beta.1');
    assert.equal(updater.selectNewestManifest([beta('1.0.1-beta.2'), stable('1.0.0')]).version, '1.0.1-beta.2');
    assert.equal(updater.selectNewestManifest([beta('1.0.1-beta.2'), stable('1.0.1')]).version, '1.0.1');
    assert.equal(updater.selectNewestManifest([beta('1.0.2-beta.1'), stable('1.0.1')]).version, '1.0.2-beta.1');
  });

  await test('通道卡片最新版本：分别读取 stable/beta 清单并允许单通道失败', async () => {
    const partial = await updater.latestChannels({
      loader: async (channel) => {
        if (channel === 'beta') throw new Error('404');
        return { schema: 1, version: '1.0.3', channel: 'stable' };
      },
    });
    assert.equal(partial.stable, '1.0.3');
    assert.equal(partial.beta, '');
    const both = await updater.latestChannels({
      loader: async (channel) => ({
        schema: 1,
        version: channel === 'beta' ? 'v1.0.4-beta.2' : '1.0.3',
        channel,
      }),
    });
    assert.equal(both.stable, '1.0.3');
    assert.equal(both.beta, '1.0.4-beta.2');
  });

  await test('更新地址只允许皮肤站 HTTPS 域名', () => {
    assert.equal(updater.isAllowedUpdateUrl('https://www.swustmc.com/launcher-updates/1.2.3/app.zip'), true);
    assert.equal(updater.isAllowedUpdateUrl('https://github.com/a/b.zip'), false);
    assert.equal(updater.isAllowedUpdateUrl('http://www.swustmc.com/a.zip'), false);
    assert.equal(updater.isAllowedUpdateUrl('https://evil.example/swustmc.com/a.zip'), false);
  });

  await test('zip 结构校验', () => {
    const good = path.join(tmpRoot, 'good.zip');
    const zip = new AdmZip();
    zip.addFile('STMCL.exe', Buffer.from('x'));
    zip.addFile('resources/app.asar', Buffer.from('x'));
    zip.writeZip(good);
    const info = updater.explain(good);
    assert.equal(info.hasExe, true);
    assert.equal(info.hasResources, true);

    const bad = path.join(tmpRoot, 'bad.zip');
    const badZip = new AdmZip();
    badZip.addFile('readme.txt', Buffer.from('x'));
    badZip.writeZip(bad);
    assert.throws(() => updater.explain(bad), /结构不完整/);
  });

  await test('已下载缓存：版本更新才恢复，且必须有完整解压标记', () => {
    const updates = path.join(userData, 'updates');
    const staged = path.join(updates, 'staged-9.9.9');
    fs.mkdirSync(staged, { recursive: true });
    const sha = 'a'.repeat(64);
    fs.writeFileSync(path.join(staged, '.ready'), sha, 'utf8');
    fs.writeFileSync(path.join(updates, 'prepared.json'), JSON.stringify({
      version: '9.9.9',
      name: 'app-9.9.9.zip',
      size: 1,
      sha256: sha,
      notes: 'test',
      stagedDir: staged,
    }), 'utf8');

    const cached = updater.cachedPrepared();
    assert(cached && cached.version === '9.9.9', '应恢复到 9.9.9');

    fs.unlinkSync(path.join(staged, '.ready'));
    assert.equal(updater.cachedPrepared(), null, '缺少 .ready 不应恢复');
  });

  await test('清理旧版本 icon-<version>.ico，仅保留当前版本与 icon.ico', () => {
    const dir = path.join(tmpRoot, 'icon-cleanup');
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['icon.ico', 'icon-1.0.0.ico', 'icon-1.0.4-beta.5.ico', 'other.ico']) {
      fs.writeFileSync(path.join(dir, name), 'x', 'utf8');
    }
    const result = updater.cleanupLegacyIcons(dir, '1.0.4-beta.5');
    assert.equal(result.removed, 1, '应只删除 1 个旧版本图标');
    assert.equal(fs.existsSync(path.join(dir, 'icon-1.0.0.ico')), false);
    assert.equal(fs.existsSync(path.join(dir, 'icon-1.0.4-beta.5.ico')), true);
    assert.equal(fs.existsSync(path.join(dir, 'icon.ico')), true);
    assert.equal(fs.existsSync(path.join(dir, 'other.ico')), true);
  });

  summary();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
