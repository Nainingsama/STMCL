'use strict';
/**
 * 进度文案辅助：速率格式化与滑动窗口测速。
 * 下载/解包/上传等长任务共用，让用户能看到任务是否还在推进。
 */
function formatSpeed(bytesPerSec) {
  const n = Math.max(0, Number(bytesPerSec) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 1 : 2)} MB/s`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB/s`;
  return `${Math.round(n)} B/s`;
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return Math.round(bytes) + ' B';
}

/** 按时间窗口计算平均速率（bytes/s）；进度事件稀疏时只在窗口过去后更新。 */
function createRateMeter(windowMs = 500) {
  let lastAt = Date.now();
  let lastBytes = 0;
  let speed = 0;
  const span = Math.max(100, Number(windowMs) || 500);
  return {
    update(bytes, now = Date.now(), force = false) {
      const value = Math.max(0, Number(bytes) || 0);
      if (force || now - lastAt >= span) {
        const dt = (now - lastAt) / 1000;
        if (dt > 0) speed = Math.max(0, (value - lastBytes) / dt);
        lastAt = now;
        lastBytes = value;
      } else if (value < lastBytes) {
        lastBytes = value;
      }
      return speed;
    },
    reset(bytes = 0, now = Date.now()) {
      lastAt = now;
      lastBytes = Math.max(0, Number(bytes) || 0);
      speed = 0;
    },
    get speed() { return speed; },
    text() { return formatSpeed(speed); },
  };
}

module.exports = { formatSpeed, formatBytes, createRateMeter };
