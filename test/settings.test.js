'use strict';
/**
 * 设置默认值：新安装默认开启版本隔离；旧配置里用户已保存的开关不被覆盖，
 * 避免升级后已有实例的存档/模组目录突然变化。
 */
const Module = require('module');
const fs = require('fs');
const path = require('path');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(path.join(__dirname, '.tmp'), 'settings-'));
let userData = path.join(tmpRoot, 'userdata');

const electronStub = {
  app: { getPath: (key) => (key === 'exe' ? path.join(tmpRoot, 'app') : userData), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString('utf8') },
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

function loadSettings(config) {
  userData = path.join(tmpRoot, 'userdata-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(userData, { recursive: true });
  if (config) fs.writeFileSync(path.join(userData, 'swustmcl-config.json'), JSON.stringify(config));
  const file = require.resolve('../main/core/settings');
  delete require.cache[file];
  const settings = require(file);
  settings.init();
  return settings;
}

async function run() {
  console.log('—— 设置默认值');

  await test('新配置默认开启版本隔离', () => {
    const settings = loadSettings(null);
    assert.equal(settings.all().isolateByDefault, true, '新安装默认隔离');
  });

  await test('旧配置保留用户已保存的隔离开关', () => {
    const settings = loadSettings({ isolateByDefault: false, memory: 2048 });
    assert.equal(settings.all().isolateByDefault, false, '不应覆盖已有配置');
  });

  await test('旧配置没有该字段时使用新默认值', () => {
    const settings = loadSettings({ memory: 2048 });
    assert.equal(settings.all().isolateByDefault, true, '缺省字段应使用新默认值');
  });

  await test('更新通道默认正式版，可切换到测试版', () => {
    const settings = loadSettings(null);
    assert.equal(settings.all().updateChannel, 'stable', '默认正式版');
    settings.save({ updateChannel: 'beta' });
    assert.equal(settings.all().updateChannel, 'beta', '保存后为测试版');
  });

  await test('首页与导航默认使用首页启动且不隐藏导航项', () => {
    const settings = loadSettings(null);
    assert.equal(settings.all().startView, 'home', '默认启动首页');
    assert.equal(Array.isArray(settings.all().hiddenNavViews), true, '隐藏列表为数组');
    assert.equal(settings.all().hiddenNavViews.length, 0, '默认不隐藏导航');
  });

  await test('启动默认值、自动安装前置与代理默认配置', () => {
    const settings = loadSettings(null);
    assert.equal(settings.all().defaultGameLanguage, 'follow', '默认跟随启动器语言');
    assert.equal(settings.all().maximizeWindow, false, '默认不最大化窗口');
    assert.equal(settings.all().resolution.width, 854, '默认窗口宽度');
    assert.equal(settings.all().resolution.height, 480, '默认窗口高度');
    assert.equal(settings.all().autoInstallPrerequisites, true, '默认自动安装前置');
    assert.equal(settings.all().proxyMode, 'direct', '默认网络直连');
    assert.equal(settings.all().proxyPasswordSet, false, '默认未保存代理密码');
  });

  await test('界面效果默认关闭液态玻璃与增强对比度，快捷切换与自动下载 Java 默认开启', () => {
    const settings = loadSettings(null);
    assert.equal(settings.all().liquidGlass, false, '默认关闭液态玻璃');
    assert.equal(settings.all().enhanceContrast, false, '默认关闭增强对比度');
    assert.equal(settings.all().quickSwitch, true, '默认开启快捷切换');
    assert.equal(settings.all().autoDownloadJava, true, '默认开启自动下载 Java');
  });

  summary();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
