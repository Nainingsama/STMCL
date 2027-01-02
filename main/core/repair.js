'use strict';
/**
 * 依赖修复：按版本 JSON（含继承链）核对 client.jar / libraries / natives，
 * 列出缺失与损坏文件并补齐。重复调用是安全的（增量逻辑在 net.download 里）。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const net = require('./net');
const mirror = require('./mirror');
const versionLib = require('./versions');
const rules = require('./rules');
const safe = require('./safe');
const { isZipFile } = require('./net');
const progressUtil = require('./progress');

const osName = rules.OS_NAME;

/** 继承版本（如安装器临时生成的 neoforge-21.1.248）可以直接使用父版本的原版 client.jar */
function inheritedClientJarExists(mcDir, meta) {
  let cur = meta && meta.inheritsFrom;
  for (let i = 0; cur && i < 5; i += 1) {
    try {
      const jar = versionLib.clientJarPath(mcDir, cur, null);
      if (fs.existsSync(jar) && fs.statSync(jar).size > 0 && isZipFile(jar)) return true;
      const jp = path.join(versionLib.instanceDir(mcDir, cur), `${cur}.json`);
      const json = JSON.parse(fs.readFileSync(jp, 'utf8'));
      cur = (json && json.inheritsFrom) || null;
    } catch {
      break;
    }
  }
  return false;
}

function collectLibraryFiles(mcDir, libraries, out = []) {
  const resourceDir = versionLib.resourceDirOf(mcDir);
  const libRoot = path.join(resourceDir, 'libraries');
  const osArch = process.arch === 'x64' ? '64' : process.arch === 'arm64' ? '64' : '32';
  for (const lib of libraries || []) {
    if (!rules.allowed(lib.rules, {})) continue;
    const name = String(lib.name || '');
    if (!/^[\w.-]+:[\w.-]+:[^:]+/.test(name)) continue;
    const dl = lib.downloads && typeof lib.downloads === 'object' ? lib.downloads : null;
    const art = dl && dl.artifact;
    const classifiers = dl && dl.classifiers && typeof dl.classifiers === 'object' ? dl.classifiers : null;
    // 1.7.10 等旧版权限清单里，twitch-platform / jinput-platform / lwjgl-platform
    // 只有 natives classifiers，没有主 artifact jar；不能凭空向 libraries 找主 jar。
    if (dl && !art && (classifiers || lib.natives)) {
      const nativeKey = lib.natives && lib.natives[osName];
      if (nativeKey && classifiers) {
        const cls = String(nativeKey).replace('${arch}', osArch);
        const c = classifiers[cls];
        if (c && c.url) {
          let nativeDest;
          try {
            nativeDest = safe.safeJoin(libRoot, c.path || install_mavenPath(`${name}:${cls}`));
          } catch {
            nativeDest = null;
          }
          if (nativeDest) {
            out.push({
              url: c.url,
              dest: nativeDest,
              size: c.size || 0,
              sha1: c.sha1 || '',
              expectZip: true,
              name: `${name}:${cls}`,
            });
          }
        }
      }
      continue;
    }
    const rel = (art && art.path) || install_mavenPath(name);
    // Fabric/Quilt 的元数据只有 Maven 坐标 + 仓库 url（没有 downloads.artifact），
    // 漏掉它们会导致缺库检不出来、启动报 ClassNotFoundException
    let url = art && art.url;
    if (!url) {
      const base = String(lib.url || 'https://libraries.minecraft.net/').replace(/\/+$/, '');
      url = `${base}/${rel}`;
    }
    let libDest;
    try {
      libDest = safe.safeJoin(libRoot, rel);
    } catch {
      continue; // 元数据里的路径非法，跳过
    }
    out.push({
      url,
      dest: libDest,
      size: (art && art.size) || 0,
      sha1: (art && art.sha1) || lib.sha1 || '',
      expectZip: true,
      name,
    });
    // 同时校验旧版 natives 分类器（launch.build 会从 libraries 里解压）
    const nativeKey = lib.natives && lib.natives[osName];
    if (nativeKey && classifiers) {
      const cls = String(nativeKey).replace('${arch}', osArch);
      const c = classifiers[cls];
      if (c && c.url) {
        try {
          out.push({
            url: c.url,
            dest: safe.safeJoin(libRoot, c.path || install_mavenPath(`${name}:${cls}`)),
            size: c.size || 0,
            sha1: c.sha1 || '',
            expectZip: true,
            name: `${name}:${cls}`,
          });
        } catch {}
      }
    }
  }
  return out;
}

function collectExpected(mcDir, id, opts = {}) {
  const meta = versionLib.loadVersionJson(mcDir, id);
  const out = [];

  // 原版 client.jar 只应补到真正需要它的版本上：Forge/NeoForge 的临时版本继承了原版底座，
  // 启动/合并时用的是父版本目录里的 client.jar，之前这里会多出一个 26MB 的假缺失任务。
  const parentJarOk = inheritedClientJarExists(mcDir, meta);
  if (!opts.skipClientJar && !parentJarOk && meta.downloads && meta.downloads.client && meta.downloads.client.url) {
    const c = meta.downloads.client;
    out.push({
      url: c.url,
      dest: versionLib.clientJarPath(mcDir, id, meta),
      size: c.size || 0,
      sha1: c.sha1 || '',
      expectZip: true,
      name: `${id}.jar`,
    });
  }

  collectLibraryFiles(mcDir, meta.libraries || [], out);

  const logFile = meta.logging && meta.logging.client && meta.logging.client.file;
  if (logFile && logFile.url) {
    const candidate = String(logFile.id || 'client.xml');
    if (safe.safeEntryName(candidate) !== candidate) {
      // 文件名非法则跳过，不参与修复
    } else {
      out.push({
        url: logFile.url,
        dest: safe.safeJoin(versionLib.logConfigDirOf(mcDir), candidate),
        size: logFile.size || 0,
        sha1: logFile.sha1 || '',
        expectZip: false,
        name: 'log4j config',
      });
    }
  }

  return { meta, files: out };
}

// 避免与 repair 循环依赖：内联一份 mavenPath
function install_mavenPath(name) {
  const parts = String(name).split(':');
  const [group, artifact, version, classifier] = parts;
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

/**
 * 体检：client.jar 是否存在且真的是 zip（jar 损坏检测），库文件是否缺失。
 * @returns {{ok:boolean, missing:Array, brokenJar:boolean, meta:object}}
 */
function check(mcDir, id) {
  const missing = [];
  let brokenJar = false;
  let meta = null;
  try {
    const { meta: m, files } = collectExpected(mcDir, id);
    meta = m;
    for (const f of files) {
      let st;
      try {
        st = fs.statSync(f.dest);
      } catch {
        missing.push(f);
        continue;
      }
      if (f.size && st.size !== f.size) {
        // 大小不符：有 sha1 的等修复时再核哈希，无 sha1 的直接标记
        missing.push(f);
        continue;
      }
      if (f.expectZip && st.size > 0 && !isZipFile(f.dest)) {
        brokenJar = true;
        missing.push(f);
      }
    }
  } catch {
    // 版本 JSON 都读不到，交给上层报错
  }
  return { ok: missing.length === 0, missing, brokenJar, meta };
}

/** 读取模组 jar 的 fabric.mod.json，判断是否依赖 Fabric API 提供的模块 */
function jarNeedsFabricApi(file) {
  try {
    const zip = new AdmZip(file);
    const txt = zip.readAsText('fabric.mod.json');
    if (!txt) return false;
    const meta = JSON.parse(txt);
    const deps = meta && meta.depends && typeof meta.depends === 'object' ? meta.depends : {};
    const standalone = new Set(['fabric', 'fabric-loader', 'fabric-language-kotlin', 'fabric-permissions-api', 'fabric-placeholder-api']);
    return Object.keys(deps).some((k) => k === 'fabric-api' || ((k.startsWith('fabric-') || k === 'fabric-resource-loader-v0') && !standalone.has(k)));
  } catch {
    return false;
  }
}

/**
 * 模组前置检查：Fabric 实例装了模组却没有 Fabric API 时，很多整合包会直接
 * 报「fabric-api / fabric-resource-loader-v0 未安装」。返回需要补的模组。
 */
function modCheck(mcDir, id) {
  try {
    const meta = versionLib.loadVersionJson(mcDir, id);
    const loader = versionLib.loaderOf(id, meta);
    if (loader !== 'Fabric') return { missing: [] };
    const modsDir = path.join(versionLib.instanceDir(mcDir, id), 'mods');
    let jars = [];
    try { jars = fs.readdirSync(modsDir).filter((f) => /\.jar$/i.test(f)); } catch {}
    if (!jars.length) return { missing: [] };
    if (jars.some((f) => /^fabric[-_]api(?:[-_.]|$)/i.test(f))) return { missing: [] };
    // 只有确实有模组声明依赖 Fabric API 时才补，避免给普通 Fabric 实例多装前置
    if (!jars.some((f) => jarNeedsFabricApi(path.join(modsDir, f)))) return { missing: [] };
    const mc = versionLib.guessMcVersion(id, meta) || versionLib.guessMcVersion(meta.inheritsFrom, null) || (() => {
      // 合并导入实例的版本号保存在 swustmcl-instance.json 的 mergedFrom（如 1.21.1）
      try { return JSON.parse(fs.readFileSync(path.join(versionLib.instanceDir(mcDir, id), 'swustmcl-instance.json'), 'utf8')).mergedFrom || ''; } catch { return ''; }
    })();
    return { missing: [{ name: 'fabric-api', kind: 'mod', mcVersion: mc }] };
  } catch {
    return { missing: [] };
  }
}

/** 从 Modrinth 下载与实例游戏版本匹配的 Fabric API */
async function ensureFabricApi(mcDir, id, onProgress, signal) {
  const abortIf = () => { if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; } };
  const check = modCheck(mcDir, id);
  if (!check.missing.length) return { added: 0, remaining: [] };
  const mc = check.missing[0].mcVersion;
  if (!mc) return { added: 0, remaining: [{ name: 'fabric-api', error: '无法确定游戏版本' }] };
  const qs = 'loaders=' + encodeURIComponent('["fabric"]') + '&game_versions=' + encodeURIComponent(JSON.stringify([mc]));
  const apis = [
    'https://api.modrinth.com/v2/project/fabric-api/version?' + qs,
    'https://mod.mcimirror.top/modrinth/v2/project/fabric-api/version?' + qs,
  ];
  let list = null;
  for (const url of apis) {
    try {
      const r = await net.fetchJson(url, { timeout: 8000, retries: 0 });
      if (Array.isArray(r) && r.length) { list = r; break; }
    } catch (e) {
      if (e && e.aborted) throw e;
    }
  }
  if (!list) return { added: 0, remaining: [{ name: 'fabric-api', error: '查询失败（Modrinth / MCIM 均不可用）' }] };
  list = list.slice().sort((a, b) => String(b.date_published || '').localeCompare(String(a.date_published || '')));
  const pick = list.find((v) => v.version_type === 'release') || list[0];
  const file = (pick.files || []).find((f) => f.primary) || (pick.files || [])[0];
  if (!file || !file.url) return { added: 0, remaining: [{ name: 'fabric-api', error: '下载地址为空' }] };
  const ver = String(pick.version_number || '');
  const maven = ver
    ? 'https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/' + encodeURIComponent(ver) + '/fabric-api-' + encodeURIComponent(ver) + '.jar'
    : '';
  const urls = [...new Set([maven, file.url].filter(Boolean))];
  const dest = path.join(versionLib.instanceDir(mcDir, id), 'mods', file.filename || 'fabric-api.jar');
  const total = Number(file.size) || 0;
  let received = 0;
  let lastEmit = 0;
  const meter = progressUtil.createRateMeter();
  const reportBytes = (n) => {
    received += Number(n) || 0;
    if (!onProgress) return;
    const now = Date.now();
    meter.update(received, now);
    if (now - lastEmit < 140 && (!total || received < total)) return;
    lastEmit = now;
    const pct = total ? Math.min(99, Math.round((received / total) * 100)) : 0;
    const msg = total
      ? `正在补齐 Fabric API… ${pct}% · ${meter.text()}`
      : `正在补齐 Fabric API… ${(received / 1048576).toFixed(1)} MB · ${meter.text()}`;
    onProgress({ done: received, total: total || 0, bytes: true, message: msg, percent: pct, speed: meter.speed, speedText: meter.text() });
  };
  let lastErr = null;
  for (const url of urls) {
    try {
      abortIf();
      await net.download(url, dest, {
        expectedSize: total,
        expectedSha1: (file.hashes && file.hashes.sha1) || '',
        expectZip: true,
        retries: 1,
        onBytes: reportBytes,
        signal,
      });
      if (onProgress) onProgress({ done: total || 1, total: total || 1, message: 'Fabric API 已补齐' });
      return { added: 1, remaining: [] };
    } catch (e) {
      if (e && e.aborted) throw e;
      lastErr = e;
    }
  }
  return { added: 0, remaining: [{ name: 'fabric-api', error: lastErr ? lastErr.message : '下载失败' }] };
}

/**
 * 候选下载地址顺序：
 * - 加载器 Maven（NeoForge / Forge）直连域名在国内常不可达：自家产物优先 BMCLAPI 镜像，
 *   ASM / Guava / Commons 等通用库优先 Maven Central（稳定且快），最后才回退官方源；
 * - Mojang 资源（库、client.jar）官方源通常很快，优先官方；用户显式选“尽量镜像”时才优先 BMCLAPI；
 * - 其它地址尊重传入的 source，并自动附上镜像/原地址兜底。
 */
function mavenCentralUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    const host = u.hostname.toLowerCase();
    if (!/(^|\.)(neoforged\.net|minecraftforge\.net)$/.test(host)) return '';
    let p = u.pathname;
    if (host.includes('neoforged.net')) p = p.replace(/^\/(?:releases|snapshots)\//, '/');
    else if (host === 'files.minecraftforge.net') p = p.replace(/^\/maven\//, '/');
    // NeoForge / Forge / ModLauncher 自己的产物不在 Maven Central，跳过以免白等 404
    if (!p || p === '/' || /^\/(?:net\/neoforged|cpw\/mods|net\/minecraftforge)\//.test(p)) return '';
    return `https://repo1.maven.org/maven2${p}`;
  } catch {
    return '';
  }
}

function urlCandidates(rawUrl, source) {
  const out = [];
  const add = (u) => { if (u && !out.includes(String(u))) out.push(String(u)); };
  let host = '';
  let pathname = '';
  try {
    const u = new URL(String(rawUrl));
    host = u.hostname.toLowerCase();
    pathname = u.pathname;
  } catch {}
  const loaderMaven = /(^|\.)(neoforged\.net|minecraftforge\.net)$/.test(host);
  const official = mirror.rewrite(rawUrl, 'mojang') || rawUrl;
  const mirrored = mirror.rewrite(rawUrl, 'bmcl');
  const central = mavenCentralUrl(rawUrl);
  if (loaderMaven) {
    // NeoForge / Forge / ModLauncher 自家产物只有 BMCLAPI 镜像可靠；其余坐标（ASM、Guava、Commons…）
    // Maven Central 稳定且快，直接优先 Central，失败再回退 BMCLAPI。
    let normPath = pathname.replace(/^\/(?:releases|snapshots)\//, '/');
    if (host === 'files.minecraftforge.net') normPath = normPath.replace(/^\/maven\//, '/');
    const ownArtifact = /^\/(?:net\/neoforged|cpw\/mods|net\/minecraftforge)\//.test(normPath);
    if (!ownArtifact && central) {
      add(central);
      add(mirrored);
    } else {
      add(mirrored);
      if (central) add(central);
    }
    add(official);
  } else if (source === 'bmcl') {
    add(mirrored);
    add(official);
  } else {
    add(official);
    add(mirrored);
  }
  return out;
}

/** 单个任务依次尝试候选源；每个源都有独立超时，瞬断会在同源重试一次，慢/卡死的源不会拖住整个补全任务 */
async function downloadTask(t, source, signal, onBytes, onAttemptStart) {
  const candidates = urlCandidates(t.url, source);
  let lastErr = null;
  for (const url of candidates) {
    // BMCLAPI 每次请求会分到不同镜像节点，失败/超时时换节点重试往往立刻恢复；
    // 其它源重试一次只针对瞬断。
    const maxAttempts = /bmclapi/i.test(url) ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
      if (onAttemptStart) onAttemptStart();
      const ctrl = new AbortController();
      const onOuterAbort = () => { try { ctrl.abort(); } catch {} };
      if (signal) {
        if (signal.aborted) onOuterAbort();
        else signal.addEventListener('abort', onOuterAbort, { once: true });
      }
      const size = Number(t.size) || 0;
      const deadlineMs = size > 8 * 1024 * 1024 ? 45000 : size > 1024 * 1024 ? 15000 : 6000;
      const timer = setTimeout(onOuterAbort, deadlineMs);
      let retryable = false;
      try {
        await net.download(url, t.dest, {
          expectedSize: t.size || 0,
          expectedSha1: t.sha1 || '',
          expectZip: t.expectZip,
          retries: 0,
          timeout: 8000,
          idleTimeout: 6000,
          signal: ctrl.signal,
          onBytes,
        });
        return;
      } catch (e) {
        if (signal && signal.aborted) { const e2 = new Error('已取消'); e2.aborted = true; throw e2; }
        lastErr = (e && e.aborted) ? new Error('下载超时') : e;
        // 404/内容错误不值得重试；超时、连接重置、429 等换节点再试
        retryable = !(e && (e.noRetry || e.contentError));
      } finally {
        clearTimeout(timer);
        if (signal) { try { signal.removeEventListener('abort', onOuterAbort); } catch {} }
      }
      if (!retryable || attempt + 1 >= maxAttempts) break;
      await new Promise((resolve) => setTimeout(resolve, 200 + attempt * 250));
    }
  }
  throw lastErr || new Error('下载失败');
}

function missingFiles(files) {
  return files.filter((f) => {
    let st;
    try {
      st = fs.statSync(f.dest);
    } catch {
      return true;
    }
    if (f.expectZip && st.size > 0 && !isZipFile(f.dest)) {
      try { fs.unlinkSync(f.dest); } catch {}
      return true;
    }
    if (f.size && st.size !== f.size) return true;
    return false;
  });
}

async function runDownloadTasks(tasks, onProgress, source, opts = {}) {
  const signal = opts.signal || null;
  const abortIf = () => { if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; } };
  const remaining = [];
  const total = tasks.length;
  const totalBytes = tasks.reduce((sum, t) => sum + (Number(t.size) || 0), 0);
  let done = 0;
  let bytes = 0;
  const meter = progressUtil.createRateMeter();
  let lastEmit = 0;
  const src = source || 'auto';
  const label = opts.label || '下载缺失文件';
  const emit = (force = false, current = '') => {
    const now = Date.now();
    meter.update(bytes, now, force);
    if (!force && now - lastEmit < 140) return;
    lastEmit = now;
    const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 100;
    const msg = current
      ? `${label} ${done}/${total} · ${pct}% · ${meter.text()} · ${current}`
      : `${label} ${done}/${total} · ${pct}% · ${meter.text()}`;
    if (onProgress) onProgress({
      done,
      total,
      remaining: Math.max(0, total - done),
      bytes,
      totalBytes,
      speed: meter.speed,
      speedText: meter.text(),
      percent: pct,
      current,
      message: msg,
    });
  };
  if (total) emit(true);
  const maxWorkers = Number(opts.concurrency) > 0 ? Math.floor(Number(opts.concurrency)) : 64;
  const workers = Math.min(
    maxWorkers,
    net.effectiveDownloadConcurrency({ taskCount: total, smallFileRatio: 0.7 }),
  );
  await net.pool(tasks, workers, async (t) => {
    abortIf();
    let taskCounted = 0;
    const setTaskBytes = (n) => {
      const next = Math.max(0, Number(n) || 0);
      bytes = Math.max(0, bytes + (next - taskCounted));
      taskCounted = next;
    };
    try {
      await downloadTask(t, src, signal, (n) => {
        setTaskBytes(taskCounted + (Number(n) || 0));
        emit(false, t.name || path.basename(t.dest));
      }, () => setTaskBytes(0));
      if (Number(t.size) > 0) setTaskBytes(Number(t.size));
    } catch (e) {
      if (e && e.aborted) throw e;
      remaining.push({ name: t.name, error: e.message });
    }
    done += 1;
    emit(true);
  });
  return { total, remaining };
}

/**
 * 修复缺失依赖。jar 头损坏的文件先删再补。
 * @param {(p:{done:number,total:number,speedText?:string,remaining?:number,message?:string})=>void} [onProgress]
 */
async function fix(mcDir, id, onProgress, source, opts = {}) {
  const signal = opts.signal || null;
  const { files } = collectExpected(mcDir, id, { skipClientJar: opts.skipClientJar });
  const tasks = missingFiles(files);
  const { total, remaining } = await runDownloadTasks(tasks, onProgress, source, opts);

  let added = 0;
  if (!opts.skipFabricApi) {
    try {
      const api = await ensureFabricApi(mcDir, id, onProgress, signal);
      added = api.added || 0;
      if (api.remaining && api.remaining.length) remaining.push(...api.remaining);
    } catch (e) {
      if (e && e.aborted) throw e;
      remaining.push({ name: 'fabric-api', error: e.message });
    }
  }
  return { fixed: total - remaining.length + added, remaining };
}

/**
 * 预下载安装器内嵌元数据里的依赖库（Forge/NeoForge 安装器启动前调用）。
 * 安装器检测到目标库已存在且校验通过后会直接跳过联网下载，避免逐个 maven.neoforged.net 超时。
 */
async function downloadLibraries(mcDir, libraries, onProgress, source, opts = {}) {
  const all = collectLibraryFiles(mcDir, libraries, []);
  const seen = new Set();
  const unique = all.filter((f) => {
    const k = String(f.dest || '').toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const tasks = missingFiles(unique);
  const { total, remaining } = await runDownloadTasks(tasks, onProgress, source, opts);
  return { fixed: total - remaining.length, total, remaining };
}

module.exports = { check, fix, modCheck, ensureFabricApi, urlCandidates, downloadLibraries };
