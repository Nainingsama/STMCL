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
  await test('当前正式版版本显示自己的更新日志', () => {
    version = '1.0.4';
    const r = notes.latest();
    assert.equal(r.ok, true);
    assert.equal(r.version, '1.0.4');
  });

  await test('当前测试版版本显示自己的更新日志', () => {
    version = '1.0.5-beta.2';
    const r = notes.latest();
    assert.equal(r.ok, true);
    assert.equal(r.version, '1.0.5-beta.2');
  });

  await test('旧测试版版本仍显示自己的历史日志', () => {
    version = '1.0.0-beta.41';
    const r = notes.latest();
    assert.equal(r.ok, true);
    assert.equal(r.version, '1.0.0-beta.41');
  });

  await test('未知版本回退到日志首条', () => {
    version = '9.9.9';
    const r = notes.latest();
    const first = require('fs').readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8')
      .match(/^## \[([^\]]+)\]/m)[1];
    assert.equal(r.ok, true);
    assert.equal(r.version, first);
  });

  await test('全部更新日志按顺序返回当前版本与往期版本', () => {
    const r = notes.all();
    assert.equal(r.ok, true);
    assert.equal(r.entries[0].version, '1.0.5-beta.2');
    const versions = new Set(r.entries.map((x) => x.version));
    assert.equal(versions.has('1.0.5-beta.2'), true);
    assert.equal(versions.has('1.0.5-beta.1'), true);
    assert.equal(versions.has('1.0.4'), true);
    assert.equal(versions.has('1.0.4-beta.10'), true);
    assert.equal(versions.has('1.0.4-beta.7'), true);
    assert.equal(versions.has('1.0.4-beta.6'), true);
    assert.equal(versions.has('1.0.4-beta.5'), true);
    assert.equal(versions.has('1.0.4-beta.4'), true);
    assert.equal(versions.has('1.0.4-beta.3'), true);
    assert.equal(versions.has('1.0.4-beta.2'), true);
    assert.equal(versions.has('1.0.4-beta.1'), true);
    assert.equal(versions.has('1.0.3'), true);
    assert.equal(versions.has('1.0.3-beta.10'), true);
    assert.equal(versions.has('1.0.3-beta.9'), true);
    assert.equal(versions.has('1.0.3-beta.8'), true);
    assert.equal(versions.has('1.0.3-beta.7'), true);
    assert.equal(versions.has('1.0.3-beta.6'), true);
    assert.equal(versions.has('1.0.3-beta.5'), true);
    assert.equal(versions.has('1.0.3-beta.4'), true);
    assert.equal(versions.has('1.0.3-beta.3'), true);
    assert.equal(versions.has('1.0.3-beta.2'), true);
    assert.equal(versions.has('1.0.3-beta.1'), true);
    assert.equal(versions.has('1.0.2'), true);
    assert.equal(versions.has('1.0.2-beta.3'), true);
    assert.equal(versions.has('1.0.2-beta.2'), true);
    assert.equal(versions.has('1.0.2-beta.1'), true);
    assert.equal(versions.has('1.0.1'), true);
    assert.equal(versions.has('1.0.1-beta.5'), true);
    assert.equal(versions.has('1.0.1-beta.4'), true);
    assert.equal(versions.has('1.0.1-beta.3'), true);
    assert.equal(versions.has('1.0.1-beta.2'), true);
    assert.equal(versions.has('1.0.1-beta.1'), true);
    assert.equal(versions.has('1.0.0'), true);
    assert.equal(versions.has('1.0.0-beta.51'), true);
    assert.equal(versions.has('1.0.0-beta.41'), true);
    assert.equal(r.entries.length, 86);
  });

  summary();
})();
