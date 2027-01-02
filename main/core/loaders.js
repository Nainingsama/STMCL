'use strict';
/**
 * 加载器在线安装：Fabric / Quilt / NeoForge / Forge。
 *
 * - Fabric / Quilt：meta 服务直接给 profile JSON（继承原版），写进 versions/ 即可，
 *   缺失的原版底座自动补装。
 * - NeoForge / Forge：下载 installer.jar，调用本机 Java 以命令行静默安装
 *   （--installClient <游戏目录>）。安装器会自己生成版本 JSON 与库。
 *   Forge 的 ADQLS 需要较新 Java（1.17+ 用 Java 16+，1.13~1.16 用 Java 8~11）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const AdmZip = require('adm-zip');
const net = require('./net');
const safe = require('./safe');
const settingsLib = require('./settings');
const versionLib = require('./versions');
const javaLib = require('./java');
const progressUtil = require('./progress');
const repairLib = require('./repair');
const log = require('./log');

const FABRIC_META = (mc, loader) => `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}/${encodeURIComponent(loader)}/profile/json`;
const FABRIC_LOADERS = (mc) => `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}`;
const QUILT_META = (mc, loader) => `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mc)}/${encodeURIComponent(loader)}/profile/json`;
const QUILT_LOADERS = (mc) => `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mc)}`;
const FORGE_PROMO = 'https://bmclapi2.bangbang93.com/forge/minecraft/${mc}'; // eslint-disable-line no-template-curly-in-string
const FORGE_META = (mc) => `https://bmclapi2.bangbang93.com/forge/minecraft/${encodeURIComponent(mc)}`;
const NEOFORGE_META = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';
const NEOFORGE_META_MIRROR = 'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/maven-metadata.xml';
const NEOFORGE_INSTALLER_MIRROR = (lv) => `https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/${lv}/neoforge-${lv}-installer.jar`;
const FORGE_INSTALLER = (mc, lv) => `https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/${mc}-${lv}/forge-${mc}-${lv}-installer.jar`;
const FORGE_INSTALLER_OFFICIAL = (mc, lv) => `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${lv}/forge-${mc}-${lv}-installer.jar`;
const NEOFORGE_INSTALLER = (lv) => `https://maven.neoforged.net/releases/net/neoforged/neoforge/${lv}/neoforge-${lv}-installer.jar`;

const loaderListCache = new Map(); // key: loader|mc -> {time, data}（60 秒缓存）

function ensureMcDir() {
  return settingsLib.ensureGameDir();
}

// ---------------------------------------------------------------- Fabric / Quilt
async function listLoaderVersionsCached(loader, mc) {
  const cacheKey = loader + '|' + mc;
  const cached = loaderListCache.get(cacheKey);
  if (cached && Date.now() - cached.time < 60000) return cached.data;
  if (loader === 'fabric') {
    // meta.fabricmc.net 国内经常不可达：官方失败自动切 BMCLAPI 的 fabric-meta 反代
    // 官方与 BMCLAPI 反代竞速：谁先返回用谁（国内官方常挂，镜像秒回）
    let data;
    try {
      data = await Promise.any([
      net.fetchJson(FABRIC_LOADERS(mc), { timeout: 8000 }),
      net.fetchJson(FABRIC_LOADERS(mc).replace('meta.fabricmc.net/v2', 'bmclapi2.bangbang93.com/fabric-meta/v2'), { timeout: 8000 }).catch(() => {
        throw new Error('Fabric 官方与镜像均不可达');
      }),
    ]);
    } catch (e1) {
      // 瞬态网络：1.5 秒后自动重试一轮
      await new Promise((r) => setTimeout(r, 1500));
      data = await Promise.any([
        net.fetchJson(FABRIC_LOADERS(mc), { timeout: 8000 }),
        net.fetchJson(FABRIC_LOADERS(mc).replace('meta.fabricmc.net/v2', 'bmclapi2.bangbang93.com/fabric-meta/v2'), { timeout: 8000 }),
      ]);
    }
    return (data || []).map((x) => ({
      version: (x.loader && x.loader.version) || x.version || '',
      stable: Boolean(x.loader && x.loader.stable),
    })).filter((x) => x.version);
  }
  if (loader === 'quilt') {
    const data = await net.fetchJson(QUILT_LOADERS(mc), { timeout: 15000 });
    return (data || []).map((x) => ({
      version: (x.loader && x.loader.version) || '',
      stable: Boolean(x.loader && x.loader.stable),
    })).filter((x) => x.version);
  }
  if (loader === 'forge') {
    const data = await net.fetchJson(FORGE_META(mc), { timeout: 10000 });
    const arr = Array.isArray(data) ? data : [];
    return arr.map((x) => ({
      version: String(x.version || ''),
      branch: x.branch || '',
      stable: x.type === 'recommended' || Boolean(x.recommended),
    })).filter((x) => x.version);
  }
  if (loader === 'neoforge') {
    let arr = [];
    // 镜像优先：BMCLAPI 的 maven-metadata 国内秒回；官方 API 仅兜底
    try {
      const xml = await net.fetchJson(NEOFORGE_META_MIRROR, { timeout: 12000, raw: true });
      const m = String(xml).match(/<version>([^<]+)<\/version>/g);
      arr = m ? m.map((x) => x.replace(/<\/?version>/g, '')) : [];
    } catch {
      const data = await net.fetchJson(NEOFORGE_META, { timeout: 15000 });
      arr = (data && data.versions) || [];
    }
    // 只保留与目标 MC 版本匹配的 NeoForge（20.x 对 1.20.x，21.x 对 1.21 …）
    const mm = String(mc || '').match(/^1\.(\d+)/);
    const minor = mm ? Number(mm[1]) : 0;
    return arr
      .filter((v) => {
        const m = String(v).match(/^(\d+)\./);
        return m && Number(m[1]) === minor;
      })
      .map((v) => ({ version: String(v), stable: !String(v).includes('-beta') }))
      .reverse();
  }
  loaderListCache.set(cacheKey, { time: Date.now(), data: [] });
  return [];
}

async function listLoaderVersions(loader, mc) {
  const cacheKey = loader + '|' + mc;
  const cached = loaderListCache.get(cacheKey);
  if (cached && Date.now() - cached.time < 60000) return cached.data;
  const result = await listLoaderVersionsCached(loader, mc);
  loaderListCache.set(cacheKey, { time: Date.now(), data: result });
  return result;
}

/** Maven 坐标 → libraries/ 下的相对路径 */
function mavenPathOf(name) {
  const [group, artifact, version, classifier] = String(name).split(':');
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

/**
 * 下载 profile JSON 里的加载器库。
 * Fabric/Quilt 的库条目只有 maven 坐标 + 仓库 url（没有 downloads.artifact），
 * 之前只写 JSON 不下载库，装出来的实例一启动就 ClassNotFoundException。
 */
async function downloadProfileLibraries(profile, mcDir, report, from = 62, to = 96, signal) {
  const libRoot = path.join(mcDir, 'libraries');
  const list = (profile.libraries || []).filter((l) => l && /^[\w.-]+:[\w.-]+:[^:]+/.test(String(l.name || '')));
  if (!list.length) return;
  let done = 0;
  await net.pool(list, net.effectiveDownloadConcurrency({ taskCount: list.length, smallFileRatio: 0.2 }), async (lib) => {
    const art = lib.downloads && lib.downloads.artifact;
    const rel = (art && art.path) || mavenPathOf(lib.name);
    const dest = safe.safeJoin(libRoot, rel);
    const url = (art && art.url) || `${String(lib.url || 'https://maven.fabricmc.net').replace(/\/+$/, '')}/${rel}`;
    if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    const opts = {
      expectZip: true,
      retries: 1,
      timeout: 60000,
      signal,
      expectedSize: (art && art.size) || 0,
      expectedSha1: (art && art.sha1) || lib.sha1 || '',
    };
    try {
      await net.download(url, dest, opts);
    } catch {
      // BMCLAPI maven 反代兜底
      const alt = url
        .replace('https://maven.fabricmc.net', 'https://bmclapi2.bangbang93.com/maven')
        .replace('https://maven.quiltmc.org/repository/release', 'https://bmclapi2.bangbang93.com/maven');
      await net.download(alt, dest, opts);
    }
    done += 1;
    if (report) report({ stage: 'libraries', message: `下载加载器库 ${done}/${list.length}`, percent: Math.round(from + (done / list.length) * (to - from)) });
  });
}

async function installFromProfileJson(profileJson, instanceId, source, opts = {}) {
  const mcDir = ensureMcDir();
  // 整合包导入时目录可能已提前创建：exact 模式直接用传入的名字，不再自动加 (2)
  if (!opts.exact) instanceId = versionLib.uniqueInstanceId(mcDir, instanceId);
  safe.assertVersionId(instanceId);
  const dir = safe.safeJoin(path.join(mcDir, 'versions'), instanceId);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${instanceId}.json`), JSON.stringify(profileJson, null, 2), 'utf8');
  return { id: instanceId, dir };
}

/**
 * 安装 Fabric / Quilt：拉 profile JSON（含继承原版），写入 versions/<实例名>/。
 * 原版底座缺失时返回 needsVanilla，让上层先装官方版本。
 */
async function installFabricQuilt(loader, mc, loaderVersion, instanceId, source, onProgress, opts = {}) {
  const report = (p) => onProgress && onProgress(p);
  report({ stage: 'meta', message: `获取 ${loader} 配置`, percent: 10 });

  // 整合包可能只写 "latest" 或不写加载器版本：先查可用列表取最新，再请求 profile
  let lv = String(loaderVersion || '');
  if (!lv || lv === 'latest') {
    const listUrl = loader === 'fabric'
      ? 'https://meta.fabricmc.net/v2/versions/loader/' + encodeURIComponent(mc)
      : 'https://meta.quiltmc.org/v3/versions/loader/' + encodeURIComponent(mc);
    let list = null;
    try { list = await net.fetchJson(listUrl, { timeout: 12000 }); } catch {
      const alt = loader === 'fabric'
        ? listUrl.replace('meta.fabricmc.net', 'bmclapi2.bangbang93.com/fabric-meta')
        : listUrl.replace('meta.quiltmc.org', 'bmclapi2.bangbang93.com/quilt-meta');
      try { list = await net.fetchJson(alt, { timeout: 20000 }); } catch {}
    }
    lv = (Array.isArray(list) && list[0] && list[0].loader && list[0].loader.version) || '';
    if (!lv) throw new Error('无法获取 ' + loader + ' 针对 ' + mc + ' 的可用版本');
    report({ stage: 'meta', message: '使用 ' + loader + ' ' + lv, percent: 15 });
  }
  const metaUrl = loader === 'fabric' ? FABRIC_META(mc, lv) : QUILT_META(mc, loaderVersion);
  let profile;
  try {
    profile = await net.fetchJson(metaUrl, { timeout: 12000 });
  } catch {
    // 官方 meta 不可达：fabric 走 BMCLAPI 反代重试
    profile = await net.fetchJson(metaUrl.replace('meta.fabricmc.net/v2', 'bmclapi2.bangbang93.com/fabric-meta/v2'), { timeout: 20000 });
  }
  if (!profile || !profile.mainClass || !Array.isArray(profile.libraries)) {
    throw new Error('加载器配置格式异常');
  }

  // 原版底座检查
  report({ stage: 'vanilla', message: '检查原版底座', percent: 25 });
  let needsVanilla = false;
  try {
    versionLib.loadVersionJson(ensureMcDir(), mc);
  } catch {
    needsVanilla = true;
  }

  report({ stage: 'write', message: '写入实例', percent: 60 });
  if (opts.signal && opts.signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
  const r = await installFromProfileJson(profile, instanceId || `${loader}-${loaderVersion}-${mc}`, source, opts);
  // 关键：把加载器自身的库（fabric-loader / asm / sponge-mixin…）下载到位
  await downloadProfileLibraries(profile, ensureMcDir(), report, 62, 96, opts.signal);
  report({ stage: 'done', message: '安装完成', percent: 100 });
  return { ok: true, id: r.id, needsVanilla };
}

/**
 * 安装 Forge / NeoForge：下载 installer.jar → 用本机 Java 静默安装。
 * @returns {Promise<{ok:boolean, id:string, needsVanilla:boolean, log:string[]}>}
 */
function readInstallerLibraries(jarPath) {
  const out = [];
  try {
    const zip = new AdmZip(jarPath);
    const take = (list) => {
      if (!Array.isArray(list)) return;
      for (const lib of list) {
        if (lib && typeof lib === 'object' && lib.name) out.push(lib);
      }
    };
    for (const name of ['version.json', 'install_profile.json']) {
      let j = null;
      try { j = JSON.parse(zip.readAsText(name) || 'null'); } catch {}
      if (!j) continue;
      take(j.libraries);
      if (j.version) take(j.version.libraries);
      if (j.versionInfo) take(j.versionInfo.libraries);
    }
  } catch {}
  return out;
}

/**
 * 把安装器内嵌 JSON 里的官方 Maven 地址改写到 BMCLAPI。
 * 配合启动前的依赖库预下载：正常情况下安装器只会校验本地文件跳过联网；
 * 万一仍有漏网/损坏文件需要下载，也不会再卡在不可达的 maven.neoforged.net 上逐个超时。
 */
function patchInstallerJar(jarPath) {
  let changed = false;
  try {
    const zip = new AdmZip(jarPath);
    for (const name of ['version.json', 'install_profile.json']) {
      let txt = '';
      try { txt = zip.readAsText(name); } catch { continue; }
      if (!txt) continue;
      const next = txt
        .replace(/https:\/\/maven\.neoforged\.net\/(?:releases|snapshots)\//g, 'https://bmclapi2.bangbang93.com/maven/')
        .replace(/https:\/\/maven\.minecraftforge\.net\//g, 'https://bmclapi2.bangbang93.com/maven/')
        .replace(/https:\/\/files\.minecraftforge\.net\/maven\//g, 'https://bmclapi2.bangbang93.com/maven/')
        .replace(/https:\/\/mirrors\.neoforged\.net/g, 'https://bmclapi2.bangbang93.com/maven');
      if (next !== txt) {
        zip.updateFile(name, Buffer.from(next, 'utf8'));
        changed = true;
      }
    }
    if (changed) {
      const patched = `${jarPath}.patch`;
      zip.writeZip(patched);
      fs.renameSync(patched, jarPath);
    }
  } catch {}
}

async function installForgeLike(loader, mc, loaderVersion, instanceId, source, onProgress, opts = {}) {
  const report = (p) => onProgress && onProgress(p);
  const mcDir = opts.mcDir ? path.resolve(String(opts.mcDir)) : ensureMcDir();
  const tmp = path.join(appTmp(), `installer-${Date.now()}.jar`);
  const steps = [];

  // 原版底座检查
  report({ stage: 'vanilla', message: '检查原版底座', percent: 5 });
  let needsVanilla = false;
  try {
    versionLib.loadVersionJson(mcDir, mc);
  } catch {
    needsVanilla = true;
  }

  // 国内直连 maven.neoforged.net 常常连不上（之前要先等超时才切镜像）；安装器一律先走 BMCLAPI 镜像，
  // 失败再回退官方源。下载过程上报字节数与速率，长任务不会看起来卡死。
  const mirrorUrl = loader === 'neoforge' ? NEOFORGE_INSTALLER_MIRROR(loaderVersion) : FORGE_INSTALLER(mc, loaderVersion);
  const officialUrl = loader === 'neoforge' ? NEOFORGE_INSTALLER(loaderVersion) : FORGE_INSTALLER_OFFICIAL(mc, loaderVersion);
  const installerUrls = [mirrorUrl, officialUrl];
  report({ stage: 'download', message: '下载安装器…', percent: 15 });
  let gotBytes = 0;
  const installerMeter = progressUtil.createRateMeter();
  let lastInstallerEmit = 0;
  let installerErr = null;
  for (const u of installerUrls) {
    if (opts.signal && opts.signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    try {
      gotBytes = 0;
      installerMeter.reset(0);
      await net.download(u, tmp, {
        expectZip: true,
        retries: 0,
        timeout: 10000,
        idleTimeout: 10000,
        signal: opts.signal,
        onBytes: (n) => {
          gotBytes = Math.max(0, gotBytes + (Number(n) || 0));
          const now = Date.now();
          installerMeter.update(gotBytes, now);
          if (now - lastInstallerEmit < 150) return;
          lastInstallerEmit = now;
          const p = 15 + Math.min(20, Math.round(gotBytes / 1048576) * 3);
          report({
            stage: 'download',
            message: `下载安装器 · ${progressUtil.formatBytes(gotBytes)} · ${installerMeter.text()}`,
            percent: p,
            stagePercent: Math.max(0, Math.min(100, Math.round(((p - 15) / 20) * 100))),
            speed: installerMeter.speed,
            speedText: installerMeter.text(),
            bytes: gotBytes,
          });
        },
      });
      installerErr = null;
      break;
    } catch (e1) {
      if (e1 && (e1.aborted || (opts.signal && opts.signal.aborted))) throw e1;
      installerErr = e1;
      steps.push('安装器下载失败，切换源: ' + e1.message);
    }
  }
  if (installerErr) throw installerErr;
  steps.push(`安装器已下载：${(net.fileSize(tmp) / 1048576).toFixed(1)} MB`);

  // 安装器（Forge/NeoForge）自身会按内嵌 JSON 逐个下载依赖库，国内直连 maven.neoforged.net 时
  // 每个库都要等连接超时，几十个库能耗上十分钟。先用并发 + BMCLAPI 把库预下载好，
  // 安装器检测到本地文件校验通过后会直接跳过联网；同时把内嵌地址改写为 BMCLAPI 兜底。
  try {
    const libs = readInstallerLibraries(tmp);
    if (libs.length) {
      report({ stage: 'prefetch', message: `下载 ${loader} 依赖库…`, percent: 35, done: 0, total: 0, stagePercent: 0 });
      const pre = await repairLib.downloadLibraries(mcDir, libs, (p) => {
        const total = Number(p.total) || 0;
        const done = total ? Math.min(Number(p.done) || 0, total) : (Number(p.done) || 0);
        const pct = p.percent != null ? Number(p.percent) : (total ? Math.round((done / total) * 100) : 0);
        const clamped = Math.max(0, Math.min(100, pct));
        report({
          stage: 'prefetch',
          message: p.message || `下载 ${loader} 依赖库 ${done}/${total}`,
          percent: 35 + Math.round((clamped / 100) * 10),
          done,
          total,
          remaining: p.remaining,
          bytes: p.bytes,
          totalBytes: p.totalBytes,
          speed: p.speed,
          speedText: p.speedText,
          stagePercent: Math.round(clamped),
        });
      }, source, { signal: opts.signal, label: `下载 ${loader} 依赖库`, concurrency: 16 });
      if (pre.remaining && pre.remaining.length) {
        steps.push(`加载器依赖库预下载未完成 ${pre.remaining.length} 个，安装器将重试`);
      } else {
        steps.push(`已预下载加载器依赖库 ${pre.total || 0} 个`);
      }
    }
  } catch (e) {
    if (e && (e.aborted || (opts.signal && opts.signal.aborted))) throw e;
    steps.push('预下载加载器依赖库失败（继续运行安装器）：' + ((e && e.message) || e));
    log.warn('预下载加载器依赖库失败：' + ((e && e.message) || e));
  }
  // 无论预下载是否完全成功，都把安装器内的官方 Maven 地址改写为 BMCLAPI，兜底剩余下载
  patchInstallerJar(tmp);

  report({ stage: 'run', message: '运行安装器（可能需要几分钟）', percent: 45, stagePercent: 0 });

  // Forge 安装器需要的 Java 版本：1.17+ 需要 16+，1.13~1.16 需要 8~11
  const s = settingsLib.all();
  const javas = await javaLib.detect({ mcDirs: [mcDir], preferred: s.javaPath || '', deep: true });
  const needMajor = pickInstallerJavaMajor(mc);
  const jvm = (opts.javaPath ? { java: String(opts.javaPath) } : null)
    || javaLib.pick(javas, needMajor) || javas[0];
  if (!jvm) throw new Error('未找到可用的 Java，请先在设置里指定 java.exe（支持 D 盘等非系统盘）');

  // Forge/NeoForge 安装器要求存在 launcher_profiles.json（纯净目录里没有）
  try {
    fs.mkdirSync(mcDir, { recursive: true });
    fs.mkdirSync(path.join(mcDir, 'versions'), { recursive: true });
    const lp = path.join(mcDir, 'launcher_profiles.json');
    if (!fs.existsSync(lp)) {
      fs.writeFileSync(lp, JSON.stringify({ profiles: {}, settings: {}, version: 3 }, null, 2), 'utf8');
      steps.push('已补齐 launcher_profiles.json');
    }
  } catch (e) {
    steps.push('写入 launcher_profiles.json 失败：' + e.message);
  }

  // 记录安装器运行前已有的版本目录，避免清理时误删用户原本就有的同名实例
  const preexistingDirs = new Set();
  try {
    const vr = path.join(mcDir, 'versions');
    for (const ent of fs.readdirSync(vr, { withFileTypes: true })) {
      if (ent.isDirectory()) preexistingDirs.add(ent.name);
    }
  } catch {}

  const result = await new Promise((resolve) => {
    const { spawn } = require('child_process');
    // 安装器处理器会用 java.io.tmpdir 创建临时目录；指向启动器自己的 tmp，避免系统 TEMP 权限异常
    const installerTmp = path.dirname(tmp);
    const childEnv = { ...process.env, TEMP: installerTmp, TMP: installerTmp, TMPDIR: installerTmp };
    const child = spawn(jvm.java, ['-jar', tmp, '--installClient', mcDir], {
      cwd: mcDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
    });
    let out = '';
    let settled = false;
    let timer = null;
    let timeout = null;
    let onAbort = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      clearTimeout(timeout);
      if (opts.signal && onAbort) {
        try { opts.signal.removeEventListener('abort', onAbort); } catch {}
      }
      resolve(value);
    };
    const pipe = (s) => {
      if (!s) return;
      s.setEncoding('utf8');
      s.on('data', (c) => {
        out += c;
        if (out.length > 100000) out = out.slice(-50000);
      });
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on('error', (err) => finish({ code: -1, out: `${out}\n${err.message}` }));
    child.on('close', (code) => finish({ code, out }));
    // 安装器有时长时间不退出：定时报告状态，让任务卡显示仍在工作
    const startedAt = Date.now();
    timer = setInterval(() => {
      const sec = Math.round((Date.now() - startedAt) / 1000);
      report({
        stage: 'run',
        message: `安装器运行中 ${sec}s（首次安装可能需要几分钟）`,
        percent: Math.min(85, 45 + Math.round(sec / 3)),
        stagePercent: Math.min(95, Math.round(sec * 2)),
      });
    }, 5000);
    // 用户点取消：立即结束 Java 安装器进程，不能只等 10 分钟超时
    onAbort = () => {
      try { child.kill(); } catch {}
      finish({ code: -1, out, aborted: true });
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    // 安装器有时不退出，超时强杀并按产物判断成败
    if (!settled) {
      timeout = setTimeout(() => {
        try { child.kill(); } catch {}
        finish({ code: child.exitCode ?? 0, out, timeout: true });
      }, 10 * 60 * 1000);
    }
  });

  // Forge/NeoForge 安装器会在工作目录（.minecraft）写出 installer-<时间戳>.jar.log；
  // 每次安装都保留会让游戏目录堆积大量日志，读取失败日志尾部后清理本次及历史安装器日志。
  const installerLogPath = path.join(mcDir, `${path.basename(tmp)}.log`);
  const installerLogTail = [];
  try {
    const text = await fsp.readFile(installerLogPath, 'utf8');
    installerLogTail.push(...text.split(/\r?\n/).filter(Boolean).slice(-6));
  } catch {}
  try { await fsp.unlink(installerLogPath); } catch {}
  try {
    const entries = await fsp.readdir(mcDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !/^installer-\d+\.jar\.log$/i.test(ent.name)) continue;
      const full = path.join(mcDir, ent.name);
      if (full === installerLogPath) continue;
      try { await fsp.unlink(full); } catch {}
    }
  } catch {}

  const cleanupCanceledVersionDirs = async () => {
    try {
      const versionsRoot = path.join(mcDir, 'versions');
      const tempHint = loader === 'neoforge' ? loaderVersion : `${mc}-${loaderVersion}`;
      for (const ent of await fsp.readdir(versionsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || preexistingDirs.has(ent.name)) continue;
        if (ent.name !== tempHint && !ent.name.includes(loaderVersion)) continue;
        let referenced = false;
        for (const other of await fsp.readdir(versionsRoot, { withFileTypes: true })) {
          if (!other.isDirectory() || other.name === ent.name) continue;
          try {
            const j = JSON.parse(await fsp.readFile(path.join(versionsRoot, other.name, `${other.name}.json`), 'utf8'));
            if (j && j.inheritsFrom === ent.name) { referenced = true; break; }
          } catch {}
        }
        if (!referenced) {
          await fsp.rm(path.join(versionsRoot, ent.name), { recursive: true, force: true });
          log.info(`取消安装后清理临时加载器目录：${ent.name}`);
        }
      }
    } catch {}
  };

  if (result.aborted || (opts.signal && opts.signal.aborted)) {
    try { await fsp.unlink(tmp); } catch {}
    await cleanupCanceledVersionDirs();
    const err = new Error('已取消安装');
    err.aborted = true;
    throw err;
  }

  if (result.code !== 0 && installerLogTail.length) steps.push(...installerLogTail);
  steps.push(...result.out.split(/\r?\n/).filter(Boolean).slice(-12));

  // 按「产物是否存在」判断成败，不依赖退出码（部分版本安装器退出码不可靠）
  let installedId = '';
  try {
    const versionsRoot = path.join(mcDir, 'versions');
    const candidates = fs.readdirSync(versionsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    const want = loader === 'neoforge' ? loaderVersion : `${mc}-${loaderVersion}`;
    installedId = candidates.find((n) => n === want)
      || candidates.filter((n) => n.includes(loaderVersion)).slice(-1)[0]
      || '';
  } catch {}

  try { await fsp.unlink(tmp); } catch {}

  if (!installedId) {
    throw new Error(`安装器未能生成版本（退出码 ${result.code}）：\n${steps.slice(-4).join('\n')}`);
  }

  if (instanceId && instanceId !== installedId) {
    // 整合包导入会预先创建实例目录并写入 .swustmcl-importing；
    // 此时必须直接写入这个目录，不能再加序号（否则 modpack.js 找不到 <实例名>.json）
    const targetDir = path.join(mcDir, 'versions', instanceId);
    const importing = fs.existsSync(path.join(targetDir, '.swustmcl-importing'));
    if (!opts.exact && !importing) {
      // 普通加载器安装：用户指定的实例名已存在时自动加序号，避免覆盖已有实例
      instanceId = versionLib.uniqueInstanceId(mcDir, instanceId);
    }
    safe.assertVersionId(instanceId);
    const sourceId = installedId;
    const from = path.join(mcDir, 'versions', sourceId);
    const to = path.join(mcDir, 'versions', instanceId);
    await copyDir(from, to);
    // 安装器生成的 JSON 以 Forge/NeoForge 版本号命名，复制后必须改成实例名，
    // 否则 loadVersionJson / modpack 都会报「没有生成实例配置」
    const oldJson = path.join(to, `${sourceId}.json`);
    const newJson = path.join(to, `${instanceId}.json`);
    if (sourceId !== instanceId && oldJson !== newJson && fs.existsSync(oldJson)) {
      try { await fsp.rename(oldJson, newJson); } catch {
        try { await fsp.copyFile(oldJson, newJson); await fsp.unlink(oldJson); } catch {}
      }
    }
    // 清理安装器产生的临时版本目录（如 1.20.1-forge-47.4.21），只保留复制后的实例目录；
    // 若其它版本仍继承该临时版本，或它是用户原本就有的同名实例，则保留。
    if (sourceId !== instanceId) {
      const cleanupTemp = importing || Boolean(opts.exact) || !preexistingDirs.has(sourceId);
      let inheritedByOther = false;
      if (cleanupTemp) {
        try {
          const vr = path.join(mcDir, 'versions');
          for (const ent of fs.readdirSync(vr, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name === sourceId || ent.name === instanceId) continue;
            try {
              const j = JSON.parse(fs.readFileSync(path.join(vr, ent.name, `${ent.name}.json`), 'utf8'));
              if (j && j.inheritsFrom === sourceId) { inheritedByOther = true; break; }
            } catch {}
          }
        } catch {}
      }
      if (cleanupTemp && !inheritedByOther) {
        try {
          await fsp.rm(from, { recursive: true, force: true });
          steps.push(`已清理临时加载器目录：${sourceId}`);
          log.info(`加载器安装后清理临时目录：${sourceId}`);
        } catch (e) {
          steps.push(`清理临时加载器目录失败：${sourceId}（${e.message}）`);
        }
      }
    }
    installedId = instanceId;
  }

  // 安装器从 maven.neoforged.net 拉取运行库，国内直连常超时：JSON 已生成但库还缺 21 个。
  // 安装器退出后用带 BMCLAPI 镜像的补全流程把缺失库补齐，避免整合包导入完还报依赖缺失。
  try {
    const check = repairLib.check(mcDir, installedId);
    if (!check.ok && check.missing.length) {
      const missingCount = check.missing.length;
      report({ stage: 'libraries', message: `补全加载器库（缺 ${missingCount} 个）…`, percent: 90, done: 0, total: missingCount, remaining: missingCount, stagePercent: 0 });
      const r = await repairLib.fix(mcDir, installedId, (p) => {
        const isApiBytes = p.bytes === true;
        const done = isApiBytes ? 0 : Math.min(Number(p.done) || 0, missingCount);
        const pct = p.percent != null ? Number(p.percent) : (isApiBytes ? 0 : Math.round((done / Math.max(1, missingCount)) * 100));
        report({
          stage: 'libraries',
          message: p.message || `补全加载器库 ${done}/${missingCount}`,
          percent: 90 + Math.round((done / Math.max(1, missingCount)) * 8),
          done,
          total: isApiBytes ? missingCount : (Number(p.total) || missingCount),
          remaining: !isApiBytes && p.remaining != null ? Number(p.remaining) : Math.max(0, missingCount - done),
          speed: p.speed,
          speedText: p.speedText,
          bytes: isApiBytes ? p.done : p.bytes,
          totalBytes: p.totalBytes,
          stagePercent: Math.max(0, Math.min(100, Math.round(pct))),
        });
      }, source, { signal: opts.signal, skipFabricApi: Boolean(opts.exact) });
      if (r.remaining.length) {
        steps.push(`仍有 ${r.remaining.length} 个加载器库未补齐`);
        log.warn(`加载器库补全未完成：仍缺 ${r.remaining.length} 个`);
      } else {
        steps.push(`已补齐 ${missingCount} 个加载器库`);
        log.info(`已补齐 ${missingCount} 个加载器库：${installedId}`);
      }
    }
  } catch (e) {
    if (e && (e.aborted || (opts.signal && opts.signal.aborted))) {
      const err = new Error('已取消安装');
      err.aborted = true;
      throw err;
    }
    steps.push('补全加载器库失败：' + ((e && e.message) || e));
    log.warn('补全加载器库失败：' + ((e && e.message) || e));
  }

  report({ stage: 'done', message: '安装完成', percent: 100 });
  log.info(`加载器安装完成：${loader} ${loaderVersion} → ${installedId}`);
  return { ok: true, id: installedId, needsVanilla, log: steps };
}

function pickInstallerJavaMajor(mc) {
  const m = String(mc).match(/^1\.(\d+)/);
  const minor = m ? Number(m[1]) : 0;
  if (minor >= 17) return 21;
  if (minor >= 13) return 8; // 1.13~1.16 用 Java 8 装最稳
  return 8;
}

function appTmp() {
  const { app } = require('electron');
  const dir = path.join(app.getPath('userData'), 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function copyDir(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  for (const ent of await fsp.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) await copyDir(s, d);
    else await fsp.copyFile(s, d);
  }
}

function gameArg(meta, key) {
  const args = (meta && meta.arguments && meta.arguments.game) || [];
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === key && typeof args[i + 1] === 'string') return args[i + 1];
  }
  return '';
}

/**
 * Forge 的 client srg / extra / forge-client 三个产物由安装器本地生成，
 * 不能直接从 Maven 下载。一些从服务端导出的整合包版本 JSON 缺少它们，
 * 导致 Forge 启动时报 “contained no existing paths”。
 */
function forgeClientPaths(mcDir, meta) {
  const clean = (v) => (/^[0-9A-Za-z._-]+$/.test(String(v || '')) ? String(v) : '');
  const mc = clean((meta && meta.clientVersion) || gameArg(meta, '--fml.mcVersion'));
  const mcp = clean(gameArg(meta, '--fml.mcpVersion'));
  const lv = clean(gameArg(meta, '--fml.forgeVersion'));
  if (!mc || !mcp || !lv) return null;
  const root = path.join(mcDir, 'libraries');
  const client = `${mc}-${mcp}`;
  const forge = `${mc}-${lv}`;
  try {
    return {
      mc,
      mcp,
      loaderVersion: lv,
      paths: [
        safe.safeJoin(root, 'net', 'minecraft', 'client', client, `client-${client}-srg.jar`),
        safe.safeJoin(root, 'net', 'minecraft', 'client', client, `client-${client}-extra.jar`),
        safe.safeJoin(root, 'net', 'minecraftforge', 'forge', forge, `forge-${forge}-client.jar`),
      ],
    };
  } catch {
    return null;
  }
}

function missingForgeClient(mcDir, meta) {
  const info = forgeClientPaths(mcDir, meta);
  if (!info) return null;
  // 完整版本 JSON 已经包含这三个库时，交给正常的安装/修复流程下载
  const names = ((meta && meta.libraries) || []).map((l) => String((l && l.name) || ''));
  const hasSrg = names.some((n) => n.startsWith('net.minecraft:client:') && n.endsWith(':srg'));
  const hasExtra = names.some((n) => n.startsWith('net.minecraft:client:') && n.endsWith(':extra'));
  const hasForgeClient = names.some((n) => n.startsWith('net.minecraftforge:forge:') && n.endsWith(':client'));
  if (hasSrg && hasExtra && hasForgeClient) return null;
  const missing = info.paths.filter((p) => {
    try {
      const st = fs.statSync(p);
      return st.size < 1024 || !net.isZipFile(p);
    } catch {
      return true;
    }
  });
  if (!missing.length) return null;
  return { ...info, missing };
}

async function ensureForgeClient(meta, mcDir, source, onProgress, opts = {}) {
  const missing = missingForgeClient(mcDir, meta);
  if (!missing) return { ok: true, skipped: true };
  const id = `${missing.mc}-forge-${missing.loaderVersion}`;
  return install('forge', missing.mc, missing.loaderVersion, id, source, onProgress, { ...opts, mcDir });
}

/**
 * 加载器统一入口。原版底座缺失时自动先装原版再装加载器。
 */
async function install(loader, mc, loaderVersion, instanceId, source, onProgress, opts = {}) {
  const signal = opts.signal || null;
  const abortIf = () => { if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; } };
  const report = (p) => onProgress && onProgress(p);
  const mcDir = opts.mcDir ? path.resolve(String(opts.mcDir)) : ensureMcDir();

  // 底座缺失自动补装
  let hasVanilla = true;
  try {
    versionLib.loadVersionJson(mcDir, mc);
  } catch {
    hasVanilla = false;
  }
  if (!hasVanilla && (loader === 'fabric' || loader === 'quilt' || loader === 'forge' || loader === 'neoforge')) {
    report({ stage: 'vanilla', message: `自动补装原版 ${mc}`, percent: 2 });
    const manifest = await versionLib.getManifest();
    const entry = (manifest.versions || []).find((v) => v.id === mc);
    if (!entry) throw new Error(`版本清单里找不到 ${mc}`);
    const { install: installVanilla } = require('./install');
    const r = await installVanilla(mc, { ...entry, mcDir }, source || 'bmcl', (p) =>
      report({ ...p, message: `原版底座：${p.message}`, percent: Math.round((p.percent || 0) * 0.6) }), { signal }
    );
    if (!r.ok) throw new Error(`原版底座安装失败：${r.error}`);
  }

  if (loader === 'fabric' || loader === 'quilt') {
    abortIf();
    const r = await installFabricQuilt(loader, mc, loaderVersion, instanceId, source, onProgress, opts);
  r.requestedId = instanceId;
  return r;
  }
  abortIf();
  return installForgeLike(loader, mc, loaderVersion, instanceId, source, onProgress, opts);
}

module.exports = { install, listLoaderVersions, missingForgeClient, ensureForgeClient, FORGE_PROMO };
