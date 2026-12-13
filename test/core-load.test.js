'use strict';
/**
 * 主进程核心模块加载测试。
 * 防止清理/重构后 module.exports 仍引用已删除的符号，导致启动即崩溃。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stmcl-core-load-'));
const electronMock = {
  app: {
    isPackaged: false,
    getVersion: () => '1.2.33',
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
  BrowserWindow: class BrowserWindow {
    constructor() {
      this.webContents = { on() {}, send() {} };
    }
    loadFile() {}
    on() {}
    show() {}
  },
  ipcMain: { handle() {}, on() {} },
  dialog: {},
  shell: {},
  Notification: class Notification { static isSupported() { return false; } },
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

async function run() {
  console.log('—— 核心模块加载');
  const dir = path.join(__dirname, '..', 'main', 'core');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.js')).sort();
  for (const name of files) {
    await test(`加载 ${name}`, () => {
      require(path.join(dir, name));
    });
  }

  await test('auth 导出 sleep 且可调用', async () => {
    const auth = require('../main/core/auth');
    assert.equal(typeof auth.sleep, 'function', 'auth.sleep 应为函数');
    await auth.sleep(1);
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  summary();
}

run();
