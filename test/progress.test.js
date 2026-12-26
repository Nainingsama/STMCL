'use strict';
/** 进度速率格式化测试。 */
const { test, assert, summary } = require('./lib');
const progress = require('../main/core/progress');

(async () => {
  console.log('—— 进度与速率');
  await test('速率与字节格式化', () => {
    assert.equal(progress.formatSpeed(0), '0 B/s');
    assert.equal(progress.formatSpeed(900), '900 B/s');
    assert.equal(progress.formatSpeed(1024), '1 KB/s');
    assert.equal(progress.formatSpeed(1536 * 1024), '1.50 MB/s');
    assert.equal(progress.formatBytes(0), '0 B');
    assert.equal(progress.formatBytes(1024), '1 KB');
    assert.equal(progress.formatBytes(1536 * 1024), '1.5 MB');
  });

  await test('滑动窗口测速按时间差计算速率', () => {
    const meter = progress.createRateMeter(500);
    meter.reset(0, 1000);
    assert.equal(meter.speed, 0);
    meter.update(1024, 1200);
    assert.equal(meter.speed, 0, '未满窗口不更新');
    meter.update(1024 * 1024 * 2, 1600);
    assert.equal(Math.round(meter.speed), Math.round((1024 * 1024 * 2) / 0.6), '2MB / 0.6s');
    assert.ok(/MB\/s$/.test(meter.text()));
    meter.update(1024 * 1024 * 2, 2200);
    assert.equal(meter.speed, 0, '窗口内无新增字节时速率归零');
  });

  summary();
})();
