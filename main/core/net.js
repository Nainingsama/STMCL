'use strict';
/**
 * 网络层：JSON 拉取 + 单文件下载（哈希校验 / zip 头校验）+ 并发池。
 * 只依赖 Node 内置 fetch，全部请求可被上层换源重试。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const log = require('./log');

// ---- 代理（直连 / 系统代理 / 自定义 HTTP(S) 代理）----
// Node 原生 fetch 不读取系统代理，这里在需要时把全局 fetch 切到 undici，
// 并设置全局 dispatcher，使整个主进程的网络请求统一走代理。
const nativeFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
let undiciLib = null;
let undiciFetch = null;
let proxyState = { mode: 'direct', label: '不使用代理（直连）', proxyUrl: '', active: false };

function ensureUndici() {
  if (undiciLib) return undiciLib;
  try {
    undiciLib = require('undici');
    undiciFetch = undiciLib.fetch.bind(undiciLib);
  } catch (e) {
    try { log.warn('undici 不可用，代理功能受限：' + e.message); } catch {}
    undiciLib = null;
    undiciFetch = null;
  }
  return undiciLib;
}

function getSystemProxyUrl() {
  if (process.platform === 'win32') {
    try {
      const { execFileSync } = require('child_process');
      const key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings';
      const out = execFileSync('reg', ['query', key], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out);
      if (enabled) {
        const m = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
        if (m) {
          const raw = m[1].trim();
          let val = raw;
          if (raw.includes('=')) {
            const parts = raw.split(';').map((x) => x.trim()).filter(Boolean);
            const pick = (k) => {
              const hit = parts.find((x) => x.toLowerCase().startsWith(k + '='));
              return hit ? hit.slice(k.length + 1) : '';
            };
            val = pick('https') || pick('http') || '';
          }
          if (val && !/^[a-z]+:\/\//i.test(val)) val = 'http://' + val;
          if (/^https?:\/\//i.test(val)) return val;
        }
      }
    } catch {}
  }
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  return /^https?:\/\//i.test(env) ? env : '';
}

function buildProxyInfo(settings) {
  const src = settings || {};
  const mode = ['direct', 'system', 'custom'].includes(src.proxyMode) ? src.proxyMode : 'direct';
  if (mode === 'direct') {
    return { mode, label: '不使用代理（直连）', proxyUrl: '', active: false, error: '' };
  }
  if (mode === 'system') {
    const url = getSystemProxyUrl();
    if (!url) return { mode, label: '使用系统代理（未检测到代理，按直连）', proxyUrl: '', active: false, error: '' };
    let host = url;
    try { host = new URL(url).host; } catch {}
    return { mode, label: '使用系统代理（' + host + '）', proxyUrl: url, active: true, error: '' };
  }
  const raw = String(src.proxyUrl || '').trim();
  if (!raw) return { mode, label: '自定义代理（未填写地址）', proxyUrl: '', active: false, error: '已选择自定义代理，但尚未填写代理地址' };
  let u;
  try { u = new URL(raw); } catch {
    return { mode, label: '自定义代理（地址无效）', proxyUrl: '', active: false, error: '代理地址格式无效，请填写如 http://127.0.0.1:7890' };
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) {
    return { mode, label: '自定义代理（地址无效）', proxyUrl: '', active: false, error: '仅支持 HTTP / HTTPS 代理地址' };
  }
  return { mode, label: '自定义代理（' + u.host + '）', proxyUrl: u.toString(), active: true, error: '' };
}

function makeDispatcher(info, settings) {
  const u = ensureUndici();
  if (!u) throw new Error('当前环境不支持代理');
  if (!info.proxyUrl) return new u.Agent();
  const opts = { uri: info.proxyUrl };
  const user = String((settings && settings.proxyUsername) || '');
  const pass = String((settings && settings.proxyPassword) || '');
  if (user || pass) opts.token = 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
  return new u.ProxyAgent(opts);
}

/** 应用全局代理设置（同步）；返回当前生效信息。 */
function configureProxy(settings) {
  const info = buildProxyInfo(settings);
  const u = ensureUndici();
  if (!u) {
    if (nativeFetch) globalThis.fetch = nativeFetch;
    proxyState = { ...info, active: false };
    return proxyState;
  }
  if (info.error) {
    try { log.warn(info.error + '，已按直连处理'); } catch {}
    try { u.setGlobalDispatcher(new u.Agent()); } catch {}
    if (nativeFetch) globalThis.fetch = nativeFetch;
    proxyState = { ...info, active: false };
    return proxyState;
  }
  try {
    const dispatcher = makeDispatcher(info, settings);
    u.setGlobalDispatcher(dispatcher);
    globalThis.fetch = (input, init) => undiciFetch(input, init);
    proxyState = { ...info, active: Boolean(info.proxyUrl) };
  } catch (e) {
    try { log.warn('代理初始化失败，已回退直连：' + e.message); } catch {}
    try { u.setGlobalDispatcher(new u.Agent()); } catch {}
    if (nativeFetch) globalThis.fetch = nativeFetch;
    proxyState = { ...info, active: false, error: '代理初始化失败：' + e.message };
  }
  return proxyState;
}

function getProxyState() {
  return { ...proxyState };
}

/** 连接测试用：按指定方式创建独立 dispatcher（不改全局设置） */
function createTestDispatcher(settings, method) {
  const u = ensureUndici();
  const directInfo = { mode: 'direct', label: '不使用代理（直连）', proxyUrl: '', active: false, error: '' };
  if (!u) return { dispatcher: null, info: method === 'direct' ? directInfo : buildProxyInfo(settings), error: '当前环境不支持网络测试' };
  if (method === 'direct') return { dispatcher: new u.Agent(), info: directInfo, error: '' };
  const info = buildProxyInfo(settings);
  if (info.error) return { dispatcher: new u.Agent(), info, error: info.error };
  if (!info.proxyUrl) return { dispatcher: new u.Agent(), info, error: '' };
  try {
    return { dispatcher: makeDispatcher(info, settings), info, error: '' };
  } catch (e) {
    return { dispatcher: new u.Agent(), info, error: '代理初始化失败：' + e.message };
  }
}

function undiciRequest(url, opts = {}) {
  const u = ensureUndici();
  if (!u) {
    if (!nativeFetch) return Promise.reject(new Error('当前环境不支持网络请求'));
    return nativeFetch(url, opts);
  }
  return undiciFetch(url, opts);
}

function isAbortError(e) {
  return Boolean(e && (e.name === 'AbortError' || e.code === 'ABORT_ERR' || /aborted|cancelled/i.test(String(e.message || ''))));
}

// HTTP 头只能是 ByteString：UA 不能带中文（星启 → XingQi）
const UA = 'SWUSTMCL/1.0 (XingQi; Electron)';

// ---- 下载源健康度（智能选择用）----
// 每个 source 记录：慢速次数（TTFB>2.5s）、失败次数、最近成功时间。
// auto 模式下按「失败少 + 不慢」挑主源；一次明显变慢/失败即降权。
const sourceHealth = {
  mojang: { slow: 0, fail: 0, ok: 0 },
  bmcl: { slow: 0, fail: 0, ok: 0 },
};
function recordSource(src, kind) {
  const h = sourceHealth[src];
  if (!h) return;
  h[kind] = (h[kind] || 0) + 1;
  if (kind === 'ok') { h.slow = Math.max(0, h.slow - 0.5); h.fail = Math.max(0, h.fail - 1); }
}
function betterSource() {
  const score = (s) => sourceHealth[s].fail * 3 + sourceHealth[s].slow * 1;
  return score('mojang') <= score('bmcl') ? 'mojang' : 'bmcl';
}

// ---- DoH（DNS over HTTPS，阿里公共 DNS）----
// 域名被污染/解析失败时：DoH 拿到真实 IP → https 模块用 IP 连接但 SNI/Host 仍用域名
let dohEnabled = false;
function setDoh(v) { dohEnabled = Boolean(v); }
const dohCache = new Map(); // host -> {ip, time}
async function dohResolve(host) {
  const hit = dohCache.get(host);
  if (hit && Date.now() - hit.time < 300000) return hit.ip;
  const r = await fetch(`https://dns.alidns.com/resolve?name=${encodeURIComponent(host)}&type=A`, {
    headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000),
  });
  const j = await r.json();
  const ans = (j.Answer || []).filter((a) => a.type === 1).map((a) => a.data);
  const ip = ans.length ? ans[ans.length - 1] : null;
  dohCache.set(host, { ip, time: Date.now() });
  return ip;
}

/** 用解析出的 IP 直连（TLS SNI/证书校验仍用原域名） */
function httpsViaIp(url, ip, timeout = 30000) {
  const https = require('https');
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: ip, servername: u.hostname,
      path: u.pathname + u.search,
      method: 'GET',
      headers: { Host: u.hostname, 'User-Agent': UA, Accept: '*/*' },
      timeout,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const loc = new URL(res.headers.location, url).href;
        httpsViaIp(loc, ip, timeout).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

/** 常规请求失败后的 DoH 兜底：返回 Buffer 或抛错 */
async function fetchViaDoh(url) {
  const host = new URL(url).hostname;
  const ip = await dohResolve(host);
  if (!ip) throw new Error('DoH 无解析结果');
  return httpsViaIp(url, ip);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---- 全局下载限速（所有 net.download / downloadLarge 共用，单位 byte/s）----
let speedLimitBytesPerSec = 0;
let speedNextAt = 0;
function setSpeedLimit(bytesPerSec) {
  speedLimitBytesPerSec = Math.max(0, Number(bytesPerSec) || 0);
  speedNextAt = Date.now();
}
function getSpeedLimit() {
  return speedLimitBytesPerSec;
}
async function throttleBytes(bytes) {
  const n = Number(bytes) || 0;
  if (!speedLimitBytesPerSec || n <= 0) return;
  const now = Date.now();
  if (speedNextAt < now) speedNextAt = now;
  const duration = (n / speedLimitBytesPerSec) * 1000;
  speedNextAt += duration;
  const wait = Math.max(0, speedNextAt - now);
  if (wait > 0) await sleep(Math.min(30000, wait));
}

/** 下载并发数：自动模式按 CPU/任务数/小文件占比决定；手动模式读取设置里的线程数 */
function effectiveDownloadConcurrency(meta = {}) {
  let s = {};
  try { s = require('./settings').all(); } catch {}
  const taskCount = Math.max(1, Number(meta.taskCount) || 1);
  const smallRatio = Math.max(0, Math.min(1, Number(meta.smallFileRatio) || 0));
  let n;
  if (s.autoDownloadThreads !== false) {
    const cores = (os.cpus() && os.cpus().length) || 4;
    n = smallRatio > 0.5
      ? Math.max(24, Math.min(64, cores * 4))
      : Math.max(6, Math.min(24, cores * 2));
  } else {
    n = Math.max(1, Math.min(32, Number(s.downloadThreads) || 16));
    if (smallRatio > 0.5) n = Math.min(32, n * 2);
  }
  return Math.max(1, Math.min(64, taskCount, Math.round(n)));
}

/** 边读边算哈希，不把整个文件读进内存 */
function hashFile(file, algo = 'sha1') {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algo);
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
const sha1File = (f) => hashFile(f, 'sha1');
const sha256File = (f) => hashFile(f, 'sha256');

async function fetchJson(url, { timeout = 25000, retries = 2, raw = false, headers = {} } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: raw ? '*/*' : 'application/json', ...headers },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) {
        const e = new Error(`HTTP ${res.status}`);
        e.status = res.status;
        // 5xx 只重试一次，之后立即放弃这个地址，让上层换镜像/跳过，避免长时间卡住
        if (res.status >= 500 && i >= 1) e.noRetry = true;
        throw e;
      }
      return raw ? await res.text() : await res.json();
    } catch (e) {
      lastErr = e;
      if (i < retries) await sleep(400 * (i + 1));
    }
  }
  // DoH 兜底（JSON）
  if (dohEnabled) {
    try {
      const buf = await fetchViaDoh(url);
      const text = buf.toString('utf8');
      return raw ? text : JSON.parse(text);
    } catch (e2) {
      lastErr = e2;
    }
  }
  throw new Error(`请求失败 ${url} — ${lastErr && lastErr.message}`);
}

function fileSize(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return -1;
  }
}

/**
 * 读文件头判断是不是 zip/jar。镜像偶尔用 200 回一个 HTML 错误页，
 * 字节数看着正常，存下来的「jar」一解就炸，表现为游戏启动十秒后崩溃。
 */
function isZipFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    const n = fs.readSync(fd, head, 0, 4, 0);
    if (n < 4) return false;
    return (
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) ||
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x05 && head[3] === 0x06) ||
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x07 && head[3] === 0x08)
    );
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

/**
 * 下载单个文件。已存在且大小一致则跳过（增量安装的关键）。
 * - expectedSha1 / expectedSha256：大小一致也要比哈希，不一致删掉重下
 * - expectZip：目标是 jar/zip 时必须真的是 zip 头，挡镜像错误页
 * - .part 临时文件先校验再改名，避免把损坏内容写进正式路径
 * - 内容层面的错误（错误页 / 坏 zip）标记 noRetry，直接抛给上层换源
 */
async function downloadUnlocked(url, dest, opts = {}) {
  const {
    expectedSize = 0,
    expectedSha1 = '',
    expectedSha256 = '',
    retries = 3,
    onBytes = null,
    timeout = 30000,
    expectZip = false,
    minBytes = 0,
    headers = {},
  } = opts;
  const extSignal = opts.signal || null;
  const throwIfAborted = () => {
    if (extSignal && extSignal.aborted) {
      const e = new Error('已取消');
      e.aborted = true;
      e.noRetry = true;
      throw e;
    }
  };
  const want1 = String(expectedSha1 || '').toLowerCase();
  const want256 = String(expectedSha256 || '').toLowerCase();

  const existing = fileSize(dest);
  if (existing > 0 && (!expectedSize || existing === expectedSize) && (!minBytes || existing >= minBytes)) {
    let trust = true;
    if (want1 && /^[0-9a-f]{40}$/.test(want1)) trust = (await sha1File(dest).catch(() => '')) === want1;
    if (trust && want256 && /^[0-9a-f]{64}$/.test(want256)) trust = (await sha256File(dest).catch(() => '')) === want256;
    if (trust && expectZip && !isZipFile(dest)) trust = false;
    if (trust) {
      if (onBytes) onBytes(existing);
      return { size: existing, skipped: true };
    }
    try { await fsp.unlink(dest); } catch {}
  }

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;

  // 断点续传：已有 .part 就先接着下（慢速 CDN 卡顿后不用从头来）
  let resumeFrom = 0;
  try {
    const st = await fsp.stat(tmp);
    if (st.isFile() && st.size > 0 && (!expectedSize || st.size < expectedSize)) resumeFrom = st.size;
  } catch {}

  if (resumeFrom > 0 && onBytes) { try { onBytes(resumeFrom); } catch {} }
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    throwIfAborted();
    // 超时模型：timeout 只管「建立连接 + 等到响应头」；传输阶段改用「空闲超时」
    // （X 秒没有任何数据到达才中断），大文件慢速下载不再被整体超时反复掐断。
    const controller = new AbortController();
    if (extSignal) {
      const onAbort = () => controller.abort(new Error('已取消'));
      if (extSignal.aborted) onAbort(); else extSignal.addEventListener('abort', onAbort, { once: true });
    }
    let connectTimer = setTimeout(() => controller.abort(new Error('connect timeout')), timeout);
    let idleTimer = null;
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(new Error('stall (no data)')), Number(opts.idleTimeout) || Math.max(timeout, 20000));
    };
    try {
      const t0 = Date.now();
      const reqHeaders = { 'User-Agent': UA, ...headers };
      if (resumeFrom > 0) reqHeaders.Range = `bytes=${resumeFrom}-`;
      const res = await fetch(url, { headers: reqHeaders, signal: controller.signal });
      if (opts.ttfbTo) opts.ttfbTo(Date.now() - t0);
      clearTimeout(connectTimer);
      connectTimer = null;
      if (!res.ok) {
        const e = new Error(`HTTP ${res.status}`);
        // 4xx 重试同一地址通常也不会好（408/429 除外）；尽快把错误交给上层换源/提示
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) e.noRetry = true;
        throw e;
      }
      armIdle(); // 响应头已到，切到空闲超时

      const append = resumeFrom > 0 && res.status === 206;
      if (!append && resumeFrom > 0) {
        // 服务器不支持 Range 返回了 200 全量：重置续传计数，避免进度重复累加
        if (onBytes) { try { onBytes(-resumeFrom); } catch {} }
        resumeFrom = 0;
      }
      const handle = await fsp.open(tmp, append ? 'a' : 'w');
      let received = append ? resumeFrom : 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          throwIfAborted();
          const { done, value } = await reader.read();
          armIdle(); // 每收到数据重置空闲计时
          if (done) break;
          await handle.write(value);
          received += value.length;
          if (onBytes) onBytes(value.length);
          await throttleBytes(value.length);
        }
      } finally {
        await handle.close();
      }

      if (want1 && /^[0-9a-f]{40}$/.test(want1) && (await sha1File(tmp)) !== want1) {
        const e = new Error('SHA1 校验失败'); e.contentError = true; e.noRetry = true; throw e;
      }
      if (want256 && /^[0-9a-f]{64}$/.test(want256) && (await sha256File(tmp)) !== want256) {
        const e = new Error('SHA256 校验失败'); e.contentError = true; e.noRetry = true; throw e;
      }
      if (minBytes && received < minBytes) {
        const e = new Error(`内容过小（${received} 字节），可能是错误页`);
        e.noRetry = true; e.contentError = true;
        throw e;
      }
      if (expectZip && !isZipFile(tmp)) {
        const e = new Error('下载到的不是有效的 jar/zip，多半是镜像返回了错误页');
        e.noRetry = true; e.contentError = true;
        throw e;
      }
      await fsp.rename(tmp, dest);
      if (opts.onOk) opts.onOk();
      return { size: received, skipped: false };
    } catch (e) {
      // 外部取消：不要包成下载失败，保留 aborted 标记供上层清理
      if (e && (e.aborted || (extSignal && extSignal.aborted))) {
        try { await fsp.unlink(tmp); } catch {}
        const e2 = new Error('已取消');
        e2.aborted = true;
        throw e2;
      }
      lastErr = e;
      // 保留已下载部分用于续传；只有内容级错误才删除
      try {
        if (e && (e.noRetry || e.contentError)) { await fsp.unlink(tmp); resumeFrom = 0; }
        else { const st = await fsp.stat(tmp); resumeFrom = st.size || 0; }
      } catch {}
      if (e && e.noRetry) break; // 4xx / 内容级错误：重试同一地址无意义
      if (attempt < retries) await sleep(500 * (attempt + 1));
    } finally {
      if (connectTimer) clearTimeout(connectTimer);
      if (idleTimer) clearTimeout(idleTimer);
    }
  }
  // 全部重试失败：DoH 开启时用 IP 直连再试一次（应对 DNS 污染）
  if (dohEnabled) {
    try {
      const buf = await fetchViaDoh(url);
      await fsp.writeFile(`${dest}.part`, buf);
      await fsp.rename(`${dest}.part`, dest);
      return { size: buf.length, skipped: false };
    } catch (e2) {
      lastErr = e2;
    }
  }
  throw new Error(`下载失败 ${path.basename(dest)} — ${lastErr && lastErr.message}`);
}

// 同一目标文件的并发下载排队：整合包导入时原版安装与加载器补全可能同时下载同一库，
// 两个连接共用 dest.part 会互相覆盖/改名报错；后到的请求等前一个结束后再走增量跳过逻辑。
const inflightDownloads = new Map();
async function download(url, dest, opts = {}) {
  let key;
  try { key = path.resolve(dest).toLowerCase(); } catch { key = String(dest); }
  const prev = inflightDownloads.get(key);
  let release;
  const done = new Promise((resolve) => { release = resolve; });
  const current = { done };
  inflightDownloads.set(key, current);
  try {
    if (prev) {
      try { await prev.done; } catch {}
    }
    return await downloadUnlocked(url, dest, opts);
  } finally {
    try { release(); } catch {}
    if (inflightDownloads.get(key) === current) inflightDownloads.delete(key);
  }
}

/**
 * ForgeCDN 的 edge 域名会先 302 到媒体域名，但直接带 Range 请求 edge 会返回 404；
 * 分片前先用不带 Range 的 HEAD 跟随重定向，拿到真正支持 Range 的最终地址。
 */
async function resolveRangeTarget(url) {
  try {
    const u = new URL(String(url));
    if (u.hostname.toLowerCase() !== 'edge.forgecdn.net') return url;
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(8000),
    });
    if (res && /^https?:\/\//i.test(res.url || '')) return res.url;
  } catch {}
  return url;
}

/**
 * 大文件分片下载：>8MB 时按 Range 并行拉取再合并，突破单连接限速。
 * 依赖 expectedSize（版本元数据里有）；任一分片失败整体抛错交给上层换源。
 */
async function downloadLarge(url, dest, opts = {}) {
  const total = Number(opts.expectedSize) || 0;
  const extSignal = opts.signal || null;
  if (total < 8 * 1024 * 1024) return download(url, dest, opts);
  if (extSignal && extSignal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }

  await fsp.mkdir(path.dirname(dest), { recursive: true }); // 目录可能还不存在（新库目录）
  const targetUrl = await resolveRangeTarget(url);
  if (extSignal && extSignal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }

  const parts = Math.min(6, Math.max(2, Math.ceil(total / (4 * 1024 * 1024))));
  const slice = Math.ceil(total / parts);
  const tmpParts = [];
  const errors = [];
  let receivedBytes = 0;
  let rangeUnsupported = false;

  const cleanup = async () => {
    for (const p of tmpParts) { try { await fsp.unlink(p); } catch {} }
  };
  // 续传：已存在的分片计入进度（否则界面会显示 0.0 MB）
  try {
    for (let i = 0; i < parts; i++) {
      const p = `${dest}.part${i}`;
      const st = await fsp.stat(p).catch(() => null);
      if (st && st.size > 0 && opts.onBytes) opts.onBytes(st.size);
    }
  } catch {}

  try {
  await pool(Array.from({ length: parts }, (_, i) => i), parts, async (i) => {
    if (extSignal && extSignal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    if (rangeUnsupported) return;
    const start = i * slice;
    const end = Math.min(total, start + slice) - 1;
    const need = end - start + 1;
    const partPath = `${dest}.part${i}`;
    tmpParts[i] = partPath;
    let got = 0;
    let lastErr = null;
    await new Promise((r) => setTimeout(r, i * 120)); // 错峰建连，避免一次性打满被 CDN 排队
    for (let attempt = 0; attempt < 14 && got < need; attempt++) {
      let connectTimer = null;
      try {
        const controller = new AbortController();
        if (extSignal) { const onAbort = () => controller.abort(new Error('已取消')); if (extSignal.aborted) onAbort(); else extSignal.addEventListener('abort', onAbort, { once: true }); }
        const idleMs = Math.max(8000, Number(opts.idleTimeout) || 0); // 单分片 8 秒无数据即重连（已收字节会保留）
        let idle = null;
        connectTimer = setTimeout(() => controller.abort(new Error('connect timeout')), 15000);
        const from = start + got;
        const res = await fetch(targetUrl, {
          headers: { 'User-Agent': UA, Range: `bytes=${from}-${end}`, ...(opts.headers || {}) },
          signal: controller.signal,
        });
        clearTimeout(connectTimer);
        idle = setTimeout(() => controller.abort(new Error('stall')), idleMs);
        // 服务器不支持 Range（返回 200 全量）：放弃分片，整体重下
        if (res.status === 200) { rangeUnsupported = true; throw new Error('服务器不支持 Range'); }
        if (res.status === 416) break; // 已下完
        // 部分 CDN 对 Range 请求直接返回 403/404/405/501（普通整文件 GET 正常）：立即退回单连接
        if ([403, 404, 405, 410, 501].includes(res.status)) {
          rangeUnsupported = true;
          throw new Error(`HTTP ${res.status}`);
        }
        if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        const handle = await fsp.open(partPath, got > 0 ? 'a' : 'w');
        try {
          for (;;) {
            const { done, value } = await reader.read();
            idle = setTimeout(() => controller.abort(new Error('stall')), idleMs);
            if (done) break;
            await handle.write(value);
            got += value.length;
            receivedBytes += value.length;
            if (opts.onBytes) opts.onBytes(value.length);
            await throttleBytes(value.length);
          }
        } finally {
          clearTimeout(idle);
          await handle.close();
        }
      } catch (e) {
        if (connectTimer) clearTimeout(connectTimer);
        if ((e && /已取消/.test(e.message)) || (extSignal && extSignal.aborted)) { const e2 = new Error('已取消'); e2.aborted = true; throw e2; }
        if (rangeUnsupported) return;
        lastErr = e;
        // 分片失败只重试本片（保留已收字节）；连续 5 次一个字节都没收到视为死链
        if (got === 0 && attempt >= 4 && /stall|timeout|abort/i.test(String(e.message))) break;
        await new Promise((r) => setTimeout(r, Math.min(4000, 300 * (attempt + 1))));
      }
    }
    if (got < need) errors.push(`分片${i}: ${lastErr ? lastErr.message : '未完成'}`);
  });

  } catch (e) {
    await cleanup();
    throw e;
  }

  if (rangeUnsupported) {
    await cleanup();
    try {
      return await download(targetUrl, dest, opts);
    } catch (e) {
      if (targetUrl !== url) return download(url, dest, opts);
      throw e;
    }
  }
  if (errors.length) {
    await cleanup();
    // 只有确实收到过数据（说明线路只是慢）才退回单连接；全 0 字节说明地址坏/卡死，直接失败
    if (receivedBytes > 0) {
      try { log.warn('分片下载失败，退回单连接重试：' + errors[0]); } catch {}
      return download(url, dest, { ...opts, signal: extSignal });
    }
    throw new Error('分片下载失败 — ' + errors.join('; '));
  }

  // 合并
  const out = await fsp.open(`${dest}.part`, 'w');
  try {
    for (const p of tmpParts) {
      const buf = await fsp.readFile(p);
      await out.write(buf);
      await fsp.unlink(p);
    }
  } finally {
    await out.close();
  }
  const tmp = `${dest}.part`;

  // 哈希校验
  if (opts.expectedSha1 && /^[0-9a-f]{40}$/.test(opts.expectedSha1)) {
    const sum = await sha1File(tmp);
    if (sum !== opts.expectedSha1) {
      await fsp.unlink(tmp).catch(() => {});
      throw new Error('SHA1 校验失败');
    }
  }
  await fsp.rename(tmp, dest);
  return { size: total, skipped: false };
}

/**
 * 受控并发执行，避免把带宽和句柄打满。
 * 任一任务失败后不再派发新任务，并等待已在执行的任务收尾后再抛错，
 * 这样上层取消/回滚目录时不会还有后台写入。
 */
async function pool(items, limit, worker) {
  const queue = items.slice();
  let firstErr = null;
  const count = Math.min(Math.max(1, Number(limit) || 1), queue.length);
  const runners = new Array(count).fill(0).map(async () => {
    for (;;) {
      if (firstErr) return;
      const item = queue.shift();
      if (item === undefined) return;
      try {
        await worker(item);
      } catch (e) {
        if (!firstErr) firstErr = e;
        return;
      }
    }
  });
  await Promise.all(runners);
  if (firstErr) throw firstErr;
}

module.exports = { fetchJson, download, downloadLarge, pool, fileSize, sleep, sha1File, sha256File, isZipFile, UA, setDoh, dohResolve, fetchViaDoh, setSpeedLimit, getSpeedLimit, effectiveDownloadConcurrency, sourceHealth, betterSource, recordSource, configureProxy, getProxyState, buildProxyInfo, getSystemProxyUrl, createTestDispatcher, undiciRequest, isAbortError };
