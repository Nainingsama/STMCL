'use strict';
/**
 * 公告版本选择回归：0.x 当前版本不能被旧的 1.2.x 语义版本号压过去。
 */
const path = require('path');
const Module = require('module');
const { test, assert, summary } = require('./lib');

let version = '0.1.7';
const electronMock = { app: { getVersion: () => version } };
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};

const notes = require('../main/core/releasenotes');

(async () => {
  console.log('—— 公告版本选择');
  await test('当前 0.x 版本显示自己的更新日志', () => {
    version = '0.1.7';
    const r = notes.latest();
    assert.equal(r.ok, true);
    assert.equal(r.version, '0.1.7');
  });

  await test('旧 1.2.x 版本仍显示自己的历史日志', () => {
    version = '1.2.38';
    const r = notes.latest();
    assert.equal(r.ok, true);
    assert.equal(r.version, '1.2.38');
  });

  await test('未知版本回退到日志首条', () => {
    version = '9.9.9';
    const r = notes.latest();
    const first = require('fs').readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8')
      .match(/^## \[([^\]]+)\]/m)[1];
    assert.equal(r.ok, true);
    assert.equal(r.version, first);
  });

  summary();
})();
