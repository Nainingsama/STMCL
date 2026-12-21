'use strict';
/**
 * 启动器网络连接测试：对常用 API / CDN 发起轻量请求，返回延迟、HTTP 状态、
 * 解析地址和诊断详情，供「设置 → 下载资源 → 连接测试」展示与复制报告。
 */
const dns = require('dns').promises;
const net = require('./net');

const TARGETS = [
  {
    id: 'curseforge',
    name: 'CurseForge API',
    host: 'api.curseforge.com',
    url: 'https://api.curseforge.com/v1/games?index=0&pageSize=1',
    headers: (settings) => {
      const key = String((settings && settings.cfApiKey) || '').trim();
      return {
        Accept: 'application/json',
        ...(key ? { 'x-api-key': key } : {}),
      };
    },
  },
  {
    id: 'modrinth',
    name: 'Modrinth API',
    host: 'api.modrinth.com',
    url: 'https://api.modrinth.com/v2/search?limit=1',
    headers: () => ({ Accept: 'application/json' }),
  },
  {
    id: 'modrinth-cdn',
    name: 'Modrinth CDN',
    host: 'cdn.modrinth.com',
    url: 'https://cdn.modrinth.com/data/P7dR8mSH/icon.png',
    headers: () => ({ Accept: 'image/*,*/*;q=0.8' }),
  },
  {
    id: 'mojang',
    name: 'Mojang API',
    host: 'api.mojang.com',
    url: 'https://api.mojang.com/users/profiles/minecraft/Notch',
    headers: () => ({ Accept: 'application/json' }),
  },
  {
    id: 'minecraft-services',
    name: 'Minecraft Services API',
    host: 'api.minecraftservices.com',
    url: 'https://api.minecraftservices.com/minecraft/profile',
    headers: () => ({ Accept: 'application/json' }),
  },
];

function errorText(e) {
  if (!e) return '未知错误';
  const cause = e.cause && (e.cause.code || e.cause.message);
  return String(cause || e.message || e).replace(/^Error:\s*/, '').replace(/\s+/g, ' ').slice(0, 300);
}

async function resolveIp(host) {
  try {
    const lookup = dns.lookup(host, { family: 4 });
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 2500));
    const r = await Promise.race([lookup, timeout]);
    return r && r.address ? r.address : '';
  } catch {
    return '';
  }
}

function detailText(result) {
  const lines = [
    `请求地址：${result.url}`,
    `HTTP 状态：${result.httpStatus ? 'HTTP ' + result.httpStatus : '未收到响应'}`,
    `解析 IP：${result.ip || '未解析到 IPv4 地址'}`,
    `响应耗时：${result.latency} ms`,
    `连接方式：${result.methodLabel}`,
    `代理设置：${result.proxyLabel || '不使用代理（直连）'}`,
  ];
  if (result.error) lines.push(`错误信息：${result.error}`);
  return lines.join('\n');
}

async function testTarget(target, settings, method, signal) {
  const started = Date.now();
  const methodLabel = method === 'direct' ? '不使用代理（直连）' : '使用启动器代理设置';
  const result = {
    id: target.id,
    name: target.name,
    host: target.host,
    url: target.url,
    status: 'fail',
    ok: false,
    latency: 0,
    httpStatus: 0,
    ip: '',
    error: '',
    detail: '',
    method,
    methodLabel,
    proxyLabel: '',
    proxyMode: '',
  };
  let timedOut = false;
  let timer = null;
  let onAbort = null;
  try {
    const ds = net.createTestDispatcher(settings, method);
    const info = ds.info || {};
    result.proxyLabel = info.label || '';
    result.proxyMode = info.mode || '';
    if (ds.error) throw new Error(ds.error);

    result.ip = await resolveIp(target.host);
    if (signal && signal.aborted) {
      const e = new Error('测试已取消');
      e.name = 'AbortError';
      throw e;
    }
    const timeoutCtrl = new AbortController();
    timer = setTimeout(() => { timedOut = true; timeoutCtrl.abort(); }, 15000);
    onAbort = () => timeoutCtrl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    let res;
    try {
      const headers = { 'User-Agent': net.UA, ...(target.headers ? target.headers(settings) : {}) };
      const init = { method: 'GET', headers, signal: timeoutCtrl.signal };
      if (ds.dispatcher) init.dispatcher = ds.dispatcher;
      res = await net.undiciRequest(target.url, init);
      result.httpStatus = Number(res.status) || 0;
      try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch {}
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }

    result.latency = Math.max(1, Date.now() - started);
    if (result.httpStatus > 0 && result.httpStatus < 500) {
      result.ok = true;
      result.status = 'ok';
    } else {
      result.error = `服务返回 HTTP ${result.httpStatus || '无响应'}`;
    }
  } catch (e) {
    result.latency = Math.max(1, Date.now() - started);
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    const aborted = net.isAbortError(e) || (signal && signal.aborted);
    if (aborted && !timedOut) {
      result.status = 'cancelled';
      result.error = '测试已取消';
    } else if (timedOut) {
      result.status = 'fail';
      result.error = '连接超时（15 秒）';
    } else {
      result.status = 'fail';
      result.error = errorText(e);
    }
  }
  result.detail = detailText(result);
  return result;
}

async function runTests(targetIds, settings, method, opts = {}) {
  const wantedIds = Array.isArray(targetIds) && targetIds.length ? targetIds.map(String) : null;
  const list = wantedIds ? TARGETS.filter((t) => wantedIds.includes(t.id)) : TARGETS.slice();
  const results = [];
  for (const target of list) {
    if (opts.signal && opts.signal.aborted) {
      const cancelled = {
        id: target.id,
        name: target.name,
        host: target.host,
        url: target.url,
        status: 'cancelled',
        ok: false,
        latency: 0,
        httpStatus: 0,
        ip: '',
        error: '测试已取消',
        detail: '',
        method,
        methodLabel: method === 'direct' ? '不使用代理（直连）' : '使用启动器代理设置',
        proxyLabel: '',
        proxyMode: '',
      };
      cancelled.detail = detailText(cancelled);
      results.push(cancelled);
      if (opts.onResult) {
        try { opts.onResult(cancelled); } catch {}
      }
      continue;
    }
    const r = await testTarget(target, settings, method, opts.signal || null);
    results.push(r);
    if (opts.onResult) {
      try { opts.onResult(r); } catch {}
    }
  }
  return results;
}

module.exports = { TARGETS, testTarget, runTests };
