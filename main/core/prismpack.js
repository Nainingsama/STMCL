'use strict';
/**
 * Prism / MultiMC 实例导出包导入支持。
 *
 * 官方整合包（例如 GTNH）常见结构：
 *   <实例名>/instance.cfg
 *   <实例名>/mmc-pack.json
 *   <实例名>/patches/*.json     自定义版本组件（LWJGL3ify / RetroFuturaBootstrap 等）
 *   <实例名>/libraries/*.jar    实例自带的本地依赖库
 *   <实例名>/.minecraft/mods|config|... 游戏目录文件
 *
 * 导入时按 patches 合成一个自包含的版本 JSON（加载器库、启动参数、JVM 参数、
 * 资源索引与客户端 jar），把 .minecraft 内容解到实例目录，并把依赖库装到 libraries。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const net = require('./net');
const safe = require('./safe');
const rules = require('./rules');
const mirror = require('./mirror');
const versionLib = require('./versions');
const log = require('./log');
const progressUtil = require('./progress');

const SKIP_TOP = new Set([
  'launcher_profiles.json', 'launcher_accounts.json', 'logs', 'crash-reports', 'screenshots',
  '.fabric', 'CACHE', 'usercache.json', '.swustmcl-importing',
]);

function normName(name) {
  return String(name || '').replace(/\\/g, '/');
}

function parseInstanceCfg(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i <= 0) continue;
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}

function isDirEntry(e) {
  return !e || e.isDirectory;
}

/**
 * 识别 Prism/MultiMC 实例包并读取元数据。
 * @returns {{info:object, pkg:object}|null}
 */
function detect(zip, entries) {
  const files = new Map();
  for (const e of entries) {
    if (isDirEntry(e)) continue;
    files.set(normName(e.entryName), e);
  }
  const candidates = [];
  for (const name of files.keys()) {
    const m = name.match(/^(.*?)(mmc-pack\.json)$/i);
    if (m) candidates.push({ prefix: m[1], name });
  }
  candidates.sort((a, b) => a.prefix.length - b.prefix.length);
  for (const cand of candidates) {
    const prefix = cand.prefix;
    let mmc = null;
    try { mmc = JSON.parse(zip.readAsText(files.get(cand.name))); } catch { continue; }
    if (!mmc || !Array.isArray(mmc.components) || !mmc.components.length) continue;
    const cfgEntry = files.get(prefix + 'instance.cfg') || files.get(prefix + 'instance.cfg.txt');
    const cfg = cfgEntry ? parseInstanceCfg(zip.readAsText(cfgEntry)) : {};

    // 游戏目录：Prism/MultiMC 默认 .minecraft（也兼容 minecraft/）
    let gameDirPrefix = '';
    for (const name of files.keys()) {
      if (name.startsWith(prefix + '.minecraft/')) { gameDirPrefix = '.minecraft/'; break; }
      if (name.startsWith(prefix + 'minecraft/')) { gameDirPrefix = 'minecraft/'; break; }
    }

    // patches/*.json：每个组件一份补丁 JSON
    const patchPrefix = prefix + 'patches/';
    const patches = [];
    for (const [name, e] of files) {
      if (!name.startsWith(patchPrefix)) continue;
      const rel = name.slice(patchPrefix.length);
      if (!rel || rel.includes('/') || !/\.json$/i.test(rel)) continue;
      try {
        const patch = JSON.parse(zip.readAsText(e));
        if (patch && typeof patch === 'object') {
          if (!patch.uid) patch.uid = rel.replace(/\.json$/i, '');
          patches.push(patch);
        }
      } catch {}
    }

    const components = mmc.components
      .filter((c) => c && typeof c === 'object' && c.uid)
      .map((c) => ({
        uid: String(c.uid),
        version: c.version != null ? String(c.version) : '',
        order: c.order != null ? Number(c.order) : 0,
      }));
    const compMap = new Map(components.map((c, i) => [c.uid, { ...c, index: i }]));
    const used = patches
      .filter((p) => compMap.has(String(p.uid || '')))
      .sort((a, b) => {
        const ao = Number.isFinite(Number(a.order)) ? Number(a.order) : 0;
        const bo = Number.isFinite(Number(b.order)) ? Number(b.order) : 0;
        if (ao !== bo) return ao - bo;
        return (compMap.get(String(a.uid || ''))?.index || 0) - (compMap.get(String(b.uid || ''))?.index || 0);
      });

    const basePatch = used.find((p) => p.uid === 'net.minecraft')
      || used.find((p) => p.minecraftArguments || p.assetIndex || p.mainJar)
      || null;
    const mcComponent = compMap.get('net.minecraft');
    const mcVersion = String((basePatch && basePatch.version) || (mcComponent && mcComponent.version) || '');

    let loader = '';
    let loaderVersion = '';
    const pickLoader = (uid, name) => {
      const c = compMap.get(uid);
      if (!c) return false;
      loader = name;
      loaderVersion = String(c.version || '');
      if (!loaderVersion) {
        const p = used.find((x) => x.uid === uid);
        loaderVersion = String((p && p.version) || '');
      }
      return true;
    };
    if (!pickLoader('net.minecraftforge', 'Forge')) {
      if (!pickLoader('net.fabricmc.fabric-loader', 'Fabric')) {
        if (!pickLoader('org.quiltmc.quilt-loader', 'Quilt')) {
          if (!pickLoader('net.neoforged', 'NeoForge')) {
            pickLoader('net.neoforged.neoforge', 'NeoForge');
          }
        }
      }
    }
    // 某些导出只保留 patch，不写组件版本
    if (!loader) {
      const fp = used.find((p) => /minecraftforge/i.test(String(p.uid || '')));
      if (fp) { loader = 'Forge'; loaderVersion = String(fp.version || ''); }
      const ff = used.find((p) => /fabric-loader/i.test(String(p.uid || '')));
      if (ff) { loader = 'Fabric'; loaderVersion = String(ff.version || ''); }
      const fq = used.find((p) => /quilt-loader/i.test(String(p.uid || '')));
      if (fq) { loader = 'Quilt'; loaderVersion = String(fq.version || ''); }
    }

    let modCount = 0;
    const modsPrefix = prefix + (gameDirPrefix || '.minecraft/') + 'mods/';
    for (const name of files.keys()) {
      if (name.startsWith(modsPrefix) && /\.jar$/i.test(name)) modCount += 1;
    }

    let rootName = prefix.replace(/\/+$/, '');
    rootName = rootName.split('/').pop() || '';
    const name = String(cfg.name || rootName || '').trim();
    const info = {
      format: 'prism',
      name,
      version: '',
      author: '',
      description: cfg.notes || '',
      mcVersion,
      loader,
      loaderVersion,
      modCount,
      files: [],
      overridesDir: '',
      entryCount: entries.length,
      prismRoot: prefix,
      gameDirPrefix: gameDirPrefix || '.minecraft/',
      iconKey: String(cfg.iconKey || ''),
    };
    const pkg = {
      rootPrefix: prefix,
      gameDirPrefix: gameDirPrefix || '.minecraft/',
      cfg,
      components,
      patches: used,
      basePatch,
      mcVersion,
      loader,
      loaderVersion,
      name,
    };
    return { info, pkg };
  }
  return null;
}

function mavenPathOf(name) {
  const parts = String(name || '').split(':');
  if (parts.length < 3 || parts.length > 4) return '';
  const [group, artifact, version, classifier] = parts;
  if (!group || !artifact || !version) return '';
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

function libraryKeyOf(name) {
  const parts = String(name || '').split(':');
  if (parts.length < 2) return String(name || '');
  return `${parts[0]}:${parts[1]}${parts[3] ? `:${parts[3]}` : ''}`;
}

/** 按当前系统/架构过滤 Prism 的 natives 库（支持 maven classifier 与 `xxx-natives-windows` 式 artifact） */
function classifierAllowed(name) {
  const parts = String(name || '').split(':');
  const candidates = [];
  if (parts[3]) candidates.push(parts[3]);
  const m = String(parts[1] || '').match(/-natives-(.+)$/);
  if (m) candidates.push(`natives-${m[1]}`);
  for (const cls of candidates) {
    if (!cls.startsWith('natives-')) continue;
    const body = cls.slice('natives-'.length);
    const am = body.match(/-(x86|arm64|arm32|arm|ppc64le)$/);
    const archTag = am ? am[1] : '';
    const base = am ? body.slice(0, -am[0].length) : body;
    if (base !== rules.OS_NAME) return false;
    if (!archTag) return process.arch === 'x64';
    if (archTag === 'x86') return process.arch === 'ia32';
    if (archTag === 'arm64') return process.arch === 'arm64';
    return false;
  }
  return true;
}

function normalizePrismLibrary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim();
  if (!/^[A-Za-z0-9_.+-]+:[A-Za-z0-9_.+-]+:[A-Za-z0-9_.+-]+(?::[A-Za-z0-9_.+-]+)?$/.test(name)) return null;
  const rel = mavenPathOf(name);
  if (!rel) return null;
  const lib = { ...raw, name };
  lib.downloads = { ...(raw.downloads && typeof raw.downloads === 'object' ? raw.downloads : {}) };
  if (lib.downloads.artifact && typeof lib.downloads.artifact === 'object') {
    const art = { ...lib.downloads.artifact };
    art.path = rel; // 不信任远端 path，统一按 Maven 坐标计算
    if (art.url && !safe.isHttpUrl(art.url)) delete art.url;
    lib.downloads.artifact = art;
  }
  if (lib.downloads.classifiers && typeof lib.downloads.classifiers === 'object') {
    const clsMap = {};
    for (const [cls, info] of Object.entries(lib.downloads.classifiers)) {
      if (!info || typeof info !== 'object') continue;
      const c = { ...info };
      c.path = mavenPathOf(`${name}:${cls}`);
      if (c.url && !safe.isHttpUrl(c.url)) delete c.url;
      clsMap[cls] = c;
    }
    lib.downloads.classifiers = clsMap;
  }
  return lib;
}

/**
 * 把 patches 合成为自包含版本 JSON，并准备需要从实例包内复制的本地库。
 */
function prepare(pkg, entries, options = {}) {
  const warnings = [];
  const archiveLibPrefix = pkg.rootPrefix + 'libraries/';
  const archiveFiles = [];
  for (const e of entries) {
    if (isDirEntry(e)) continue;
    const n = normName(e.entryName);
    if (!n.startsWith(archiveLibPrefix)) continue;
    const rel = n.slice(archiveLibPrefix.length);
    if (!rel || !safe.safeEntryName(rel)) continue;
    archiveFiles.push({
      entry: e,
      entryName: n,
      rel,
      base: path.posix.basename(rel).toLowerCase(),
    });
  }
  const byBase = new Map();
  for (const f of archiveFiles) {
    if (!byBase.has(f.base)) byBase.set(f.base, []);
    byBase.get(f.base).push(f);
  }

  let mainClass = '';
  let basePatch = pkg.basePatch || null;
  let assetIndex = null;
  let logging = null;
  const extraJvm = [];
  const extraGame = [];
  const tweakers = [];
  const traits = [];
  const compatibleMajors = [];
  const libMap = new Map();
  let seq = 0;

  for (const patch of pkg.patches) {
    if (!patch || typeof patch !== 'object') continue;
    if (patch.uid === 'net.minecraft') basePatch = patch;
    if (patch.mainClass) mainClass = String(patch.mainClass);
    if (Array.isArray(patch['+jvmArgs'])) {
      for (const a of patch['+jvmArgs']) if (typeof a === 'string') extraJvm.push(a);
    }
    if (Array.isArray(patch['+gameArgs'])) {
      for (const a of patch['+gameArgs']) if (typeof a === 'string') extraGame.push(a);
    }
    if (Array.isArray(patch['+tweakers'])) {
      for (const t of patch['+tweakers']) {
        if (typeof t === 'string' && /^[A-Za-z0-9_.$]+$/.test(t)) tweakers.push(t);
      }
    }
    if (Array.isArray(patch['+traits'])) {
      for (const t of patch['+traits']) if (typeof t === 'string') traits.push(t);
    }
    if (Array.isArray(patch.compatibleJavaMajors)) {
      for (const v of patch.compatibleJavaMajors) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) compatibleMajors.push(n);
      }
    }
    if (patch.assetIndex && !assetIndex) assetIndex = patch.assetIndex;
    if (patch.logging && !logging) logging = patch.logging;
    for (const rawLib of patch.libraries || []) {
      const lib = normalizePrismLibrary(rawLib);
      if (!lib) continue;
      if (!classifierAllowed(lib.name)) continue;
      if (lib.rules && !rules.allowed(lib.rules, {})) continue;
      const key = libraryKeyOf(lib.name);
      const prev = libMap.get(key);
      if (prev) prev.lib = lib;
      else { libMap.set(key, { lib, seq: seq++ }); }
    }
  }

  const base = basePatch || {};
  const mcVersion = String(
    base.version
    || (pkg.components.find((c) => c.uid === 'net.minecraft') || {}).version
    || pkg.mcVersion
    || ''
  );
  const libs = [...libMap.values()].sort((a, b) => a.seq - b.seq).map((x) => x.lib);
  const localCopies = [];
  const usedArchive = new Set();

  for (const lib of libs) {
    const rel = mavenPathOf(lib.name);
    const baseName = path.posix.basename(rel).toLowerCase();
    const art = lib.downloads.artifact;
    const classifiers = lib.downloads.classifiers && typeof lib.downloads.classifiers === 'object'
      ? lib.downloads.classifiers : null;
    const classifierUrls = classifiers
      ? Object.values(classifiers).some((c) => c && c.url)
      : false;
    const hintLocal = String(lib['MMC-hint'] || '').toLowerCase() === 'local';
    const needsLocal = hintLocal || !((art && art.url) || classifierUrls);

    if (needsLocal) {
      const candidates = byBase.get(baseName) || [];
      const found = candidates.find((c) => !usedArchive.has(c.entryName)) || null;
      if (found) {
        usedArchive.add(found.entryName);
        const data = found.entry.getData();
        const sha1 = crypto.createHash('sha1').update(data).digest('hex');
        lib.downloads.artifact = {
          ...(art || {}),
          path: rel,
          size: data.length,
          sha1,
        };
        delete lib.downloads.artifact.url;
        localCopies.push({ entry: found.entry, entryName: found.entryName, destRel: rel, size: data.length, sha1 });
        continue;
      }
      if (classifiers && Object.keys(classifiers).length) {
        // 只有 natives 分类器的旧版库（如 jinput-platform），无需主 jar
        if (art && !art.url) {
          warnings.push(`实例包缺少本地依赖库：${baseName}`);
        }
        continue;
      }
      if (hintLocal) {
        lib.downloads.artifact = { ...(art || {}), path: rel };
        warnings.push(`实例包缺少本地依赖库：${baseName}`);
        continue;
      }
      const baseUrl = String(lib.url || 'https://libraries.minecraft.net/').replace(/\/+$/, '');
      lib.downloads.artifact = {
        ...(art || {}),
        path: rel,
        size: (art && Number(art.size)) || 0,
        sha1: (art && art.sha1) || '',
        url: lib.url ? `${baseUrl}/${rel}` : `https://libraries.minecraft.net/${rel}`,
      };
      continue;
    }
    // 有下载地址但缺 artifact 对象（少见）
    if (!art && !classifiers) {
      const baseUrl = String(lib.url || 'https://libraries.minecraft.net/').replace(/\/+$/, '');
      lib.downloads.artifact = { path: rel, size: 0, sha1: '', url: `${baseUrl}/${rel}` };
    }
  }

  // 未匹配任何坐标的实例包 libraries 文件：嵌套路径按原样复制，平铺文件给出警告
  for (const f of archiveFiles) {
    if (usedArchive.has(f.entryName)) continue;
    if (f.rel.includes('/')) {
      localCopies.push({ entry: f.entry, entryName: f.entryName, destRel: f.rel, size: f.entry.header.size, sha1: '' });
    } else {
      warnings.push(`实例包内有未匹配坐标的本地库文件：libraries/${f.rel}`);
    }
  }

  const gameArgs = String(base.minecraftArguments || '').trim()
    ? String(base.minecraftArguments).trim().split(/\s+/).filter(Boolean)
    : [];
  for (const t of tweakers) {
    // 避免与补丁自带的 --tweakClass 重复
    let exists = false;
    for (let i = 0; i < gameArgs.length - 1; i += 1) {
      if (gameArgs[i] === '--tweakClass' && gameArgs[i + 1] === t) { exists = true; break; }
    }
    if (!exists) gameArgs.push('--tweakClass', t);
  }
  if (extraGame.length) gameArgs.push(...extraGame);

  const jvmArgs = [...extraJvm];
  if (process.platform === 'darwin' && traits.includes('FirstThreadOnMacOS') && !jvmArgs.includes('-XstartOnFirstThread')) {
    jvmArgs.push('-XstartOnFirstThread');
  }

  const baseClient = base.mainJar && base.mainJar.downloads && base.mainJar.downloads.artifact;
  const fallbackClient = options.baseMeta && options.baseMeta.downloads && options.baseMeta.downloads.client;
  let client = null;
  if (baseClient && baseClient.url && safe.isHttpUrl(baseClient.url)) {
    client = { url: baseClient.url, sha1: baseClient.sha1 || '', size: Number(baseClient.size) || 0 };
  } else if (fallbackClient && fallbackClient.url) {
    client = { url: fallbackClient.url, sha1: fallbackClient.sha1 || '', size: Number(fallbackClient.size) || 0 };
  } else if (base.downloads && base.downloads.client && base.downloads.client.url) {
    const c = base.downloads.client;
    client = { url: c.url, sha1: c.sha1 || '', size: Number(c.size) || 0 };
  }

  const majors = [...new Set(compatibleMajors)].filter((n) => n >= 8).sort((a, b) => a - b);
  const meta = {
    id: options.instanceId || '',
    type: base.type || 'release',
    ...(base.releaseTime ? { releaseTime: base.releaseTime } : {}),
    mainClass: mainClass || base.mainClass || 'net.minecraft.client.main.Main',
    clientVersion: mcVersion,
    minecraftArguments: gameArgs.join(' '),
    assetIndex: assetIndex || (options.baseMeta && options.baseMeta.assetIndex) || { id: 'legacy' },
    assets: base.assets || (assetIndex && assetIndex.id) || (options.baseMeta && options.baseMeta.assets) || 'legacy',
    downloads: client ? { client } : {},
    libraries: libs,
    javaVersion: majors.length
      ? { majorVersion: majors[0], compatibleMajors: majors }
      : ((options.baseMeta && options.baseMeta.javaVersion) || { majorVersion: 8 }),
    ...(logging ? { logging } : {}),
  };
  if (gameArgs.length) {
    meta.arguments = { game: gameArgs };
    if (jvmArgs.length) {
      meta.arguments.jvm = [
        '-Djava.library.path=${natives_directory}',
        '-cp',
        '${classpath}',
        ...jvmArgs,
      ];
    }
  } else if (jvmArgs.length) {
    meta.arguments = {
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}', ...jvmArgs],
    };
  }
  if (majors.length) meta.compatibleJavaMajors = majors;

  return { meta, localCopies, warnings };
}

function collectDownloadTasks(meta, mcDir) {
  const libRoot = path.join(mcDir, 'libraries');
  const tasks = [];
  const seen = new Set();
  const add = (url, rel, size, sha1, name) => {
    if (!url || !safe.isHttpUrl(url) || !rel) return;
    let dest;
    try { dest = safe.safeJoin(libRoot, rel); } catch { return; }
    if (seen.has(dest)) return;
    seen.add(dest);
    tasks.push({ url, dest, size: Number(size) || 0, sha1: String(sha1 || ''), name });
  };
  for (const lib of meta.libraries || []) {
    if (lib.rules && !rules.allowed(lib.rules, {})) continue;
    const art = lib.downloads && lib.downloads.artifact;
    if (art && art.path && art.url) add(art.url, art.path, art.size, art.sha1, lib.name);
    const nativeKey = lib.natives && lib.natives[rules.OS_NAME];
    if (nativeKey && lib.downloads && lib.downloads.classifiers) {
      const cls = String(nativeKey).replace('${arch}', process.arch === 'ia32' ? '32' : '64');
      const c = lib.downloads.classifiers[cls];
      if (c && c.path && c.url) add(c.url, c.path, c.size, c.sha1, `${lib.name}:${cls}`);
    }
  }
  return tasks;
}

const ALIYUN_MAVEN = 'https://maven.aliyun.com/repository/public/';
const BMCL_MAVEN = 'https://bmclapi2.bangbang93.com/maven/';

/** 为实例依赖库生成下载地址顺序：国内镜像优先，官方源兜底 */
function candidateUrls(rawUrl, downloadSource) {
  const urls = [];
  const push = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  const preferMirror = downloadSource !== 'mojang';
  const forgeBase = 'https://maven.minecraftforge.net/';
  if (rawUrl.startsWith(forgeBase)) {
    const rel = rawUrl.slice(forgeBase.length);
    const ali = ALIYUN_MAVEN + rel;
    const bmcl = BMCL_MAVEN + rel;
    if (preferMirror) {
      // Forge 仓库的 Scala 依赖实际来自 Maven Central，阿里云镜像最快；
      // Forge 本体走 BMCLAPI Maven 镜像，官方 maven.minecraftforge.net 在国内常卡住/断流。
      if (/^org\/scala-lang\//.test(rel)) { push(ali); push(bmcl); }
      else { push(bmcl); push(ali); }
    }
    push(rawUrl);
    if (!preferMirror) { push(bmcl); push(ali); }
    return urls;
  }
  for (const base of ['https://repo1.maven.org/maven2/', 'https://repo.maven.apache.org/maven2/']) {
    if (!rawUrl.startsWith(base)) continue;
    const rel = rawUrl.slice(base.length);
    const ali = ALIYUN_MAVEN + rel;
    const bmcl = BMCL_MAVEN + rel;
    if (preferMirror) { push(ali); push(bmcl); }
    push(rawUrl);
    if (!preferMirror) { push(ali); push(bmcl); }
    return urls;
  }
  const mirrored = mirror.rewrite(rawUrl, 'bmcl');
  if (preferMirror && mirrored !== rawUrl) push(mirrored);
  push(rawUrl);
  if (mirrored !== rawUrl) push(mirrored);
  return urls;
}

async function downloadOne(task, downloadSource, signal, onBytes) {
  const urls = candidateUrls(task.url, downloadSource);
  let lastErr = null;
  for (const url of urls) {
    try {
      if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
      const opts = {
        expectedSize: task.size || 0,
        expectedSha1: task.sha1 || '',
        expectZip: true,
        retries: 1,
        timeout: 60000,
        idleTimeout: 15000,
        signal,
        ...(onBytes ? { onBytes } : {}),
      };
      if ((task.size || 0) > 8 * 1024 * 1024) await net.downloadLarge(url, task.dest, opts);
      else await net.download(url, task.dest, opts);
      return;
    } catch (e) {
      if (e && e.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('无可用下载地址');
}

async function extractGameDir(pkg, entries, instanceDir, report, signal) {
  const prefix = pkg.rootPrefix + pkg.gameDirPrefix;
  const list = [];
  for (const e of entries) {
    if (isDirEntry(e)) continue;
    const n = normName(e.entryName);
    if (!n.startsWith(prefix)) continue;
    const rel = n.slice(prefix.length);
    if (!rel) continue;
    const safeRel = safe.safeEntryName(rel);
    if (!safeRel) continue;
    if (SKIP_TOP.has(safeRel.split('/')[0])) continue;
    list.push({ e, rel: safeRel, size: Number(e.header && e.header.size) || 0 });
  }
  const totalBytes = list.reduce((sum, item) => sum + item.size, 0);
  let done = 0;
  let doneBytes = 0;
  let lastEmit = 0;
  const meter = progressUtil.createRateMeter();
  const emit = (force = false, complete = false) => {
    const now = Date.now();
    meter.update(doneBytes, now, force);
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;
    const allDone = complete || list.length === 0 || done >= list.length;
    const countPct = allDone ? 100 : Math.round((done / list.length) * 100);
    const fraction = allDone ? 1 : done / list.length;
    report({
      stage: 'overrides',
      message: `解包实例文件 ${done}/${list.length} · ${countPct}% · ${meter.text()}`,
      percent: Math.min(98, 86 + Math.round(fraction * 12)),
      done,
      total: list.length,
      remaining: Math.max(0, list.length - done),
      stagePercent: countPct,
      stageDone: allDone,
      bytes: doneBytes,
      totalBytes,
      speed: meter.speed,
      speedText: meter.text(),
    });
  };
  emit(true, false);
  if (list.length) {
    const ensuredDirs = new Map();
    const ensureDir = (dir) => {
      let task = ensuredDirs.get(dir);
      if (!task) {
        task = fsp.mkdir(dir, { recursive: true });
        ensuredDirs.set(dir, task);
        task.catch(() => ensuredDirs.delete(dir));
      }
      return task;
    };
    const threads = Math.max(4, Math.min(16, ((os.cpus() || []).length || 4) * 2));
    await net.pool(list, Math.min(threads, list.length), async (item) => {
      if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
      const dest = safe.safeJoin(instanceDir, item.rel);
      await ensureDir(path.dirname(dest));
      await fsp.writeFile(dest, item.e.getData());
      done += 1;
      doneBytes += item.size;
      emit();
    });
    emit(true, true);
  }
  return done;
}

/**
 * 安装 Prism/MultiMC 实例内容（原版底座需已由上层安装）。
 */
async function install({ zip, entries, pkg, instanceId, instanceDir, mcDir, baseMeta, downloadSource, report, signal, warnings }) {
  const prepared = prepare(pkg, entries, { instanceId, baseMeta });
  const allWarnings = warnings || [];
  for (const w of prepared.warnings || []) allWarnings.push(w);
  const meta = prepared.meta;
  if (!meta.clientVersion) throw new Error('Prism/MultiMC 实例包缺少 Minecraft 版本信息');

  // 1. 客户端 jar：复制原版底座 jar，避免再下 5MB
  const instJar = path.join(instanceDir, `${instanceId}.jar`);
  let needJar = true;
  try { needJar = fs.statSync(instJar).size === 0; } catch {}
  if (needJar) {
    const baseJar = versionLib.clientJarPath(mcDir, pkg.mcVersion, baseMeta);
    if (!fs.existsSync(baseJar)) throw new Error(`缺少原版 ${pkg.mcVersion} 客户端 jar，无法完成实例导入`);
    await fsp.mkdir(instanceDir, { recursive: true });
    await fsp.copyFile(baseJar, instJar);
  }

  // 2. 写入版本 JSON（id 用实例名）
  await fsp.writeFile(path.join(instanceDir, `${instanceId}.json`), JSON.stringify(meta, null, 2), 'utf8');
  try {
    await fsp.writeFile(path.join(instanceDir, 'swustmcl-instance.json'), JSON.stringify({
      mergedFrom: pkg.mcVersion,
      prism: true,
      importedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
  } catch {}

  // 3. 实例包内本地依赖库（如 lwjgl3ify forgePatches）
  const libRoot = path.join(mcDir, 'libraries');
  for (const item of prepared.localCopies) {
    if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    const dest = safe.safeJoin(libRoot, item.destRel);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, item.entry.getData());
  }

  // 4. 下载依赖库与 natives
  const tasks = collectDownloadTasks(meta, mcDir);
  const totalBytes = tasks.reduce((sum, task) => sum + (Number(task.size) || 0), 0);
  let done = 0;
  let received = 0;
  let lastEmit = 0;
  const errors = [];
  const meter = progressUtil.createRateMeter();
  const emit = (force = false, complete = false) => {
    const now = Date.now();
    meter.update(received, now, force);
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;
    const rawFraction = tokensFraction(done, tasks.length, received, totalBytes);
    const fraction = complete ? 1 : rawFraction;
    const allDone = complete || rawFraction >= 1;
    const stagePct = Math.round(fraction * 100);
    report({
      stage: 'files',
      message: `下载实例依赖库 ${done}/${tasks.length} · ${stagePct}% · ${meter.text()} · ${progressUtil.formatBytes(received)}${totalBytes ? '/' + progressUtil.formatBytes(totalBytes) : ''}`,
      percent: Math.min(84, 50 + Math.round(fraction * 34)),
      done,
      total: tasks.length,
      remaining: Math.max(0, tasks.length - done),
      stagePercent: stagePct,
      stageDone: allDone,
      bytes: received,
      totalBytes,
      speed: meter.speed,
      speedText: meter.text(),
    });
  };
  const tokensFraction = (completed, count, bytes, bytesTotal) => {
    if (bytesTotal > 0) return Math.min(1, bytes / bytesTotal);
    return count ? Math.min(1, completed / count) : 1;
  };
  emit(true, false);
  const smallRatio = totalBytes > 0 ? tasks.filter((t) => (Number(t.size) || 0) <= 512 * 1024).length / Math.max(1, tasks.length) : 0.7;
  await net.pool(tasks, net.effectiveDownloadConcurrency({ taskCount: tasks.length, smallFileRatio: smallRatio }), async (task) => {
    if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
    let taskBytes = 0;
    const size = Number(task.size) || 0;
    const onBytes = (n) => {
      const prev = taskBytes;
      if (n > 0) taskBytes += n;
      else taskBytes = Math.max(0, taskBytes + n);
      if (size > 0) taskBytes = Math.min(size, taskBytes);
      received += Math.max(0, taskBytes - prev);
      emit();
    };
    try {
      await downloadOne(task, downloadSource, signal, onBytes);
    } catch (e) {
      if (e && e.aborted) throw e;
      errors.push(`${task.name}：${e.message}`);
    }
    if (size > 0 && taskBytes < size) received += size - taskBytes;
    done += 1;
    emit();
  });
  emit(true, true);
  if (signal && signal.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
  if (errors.length) {
    throw new Error(`实例依赖库下载失败 ${errors.length} 个：${errors.slice(0, 4).join('；')}`);
  }

  // 5. 解包 .minecraft 游戏目录
  const count = await extractGameDir(pkg, entries, instanceDir, report, signal);
  log.info(`Prism/MultiMC 实例解包 ${count} 个游戏文件，依赖库 ${meta.libraries.length} 个 → ${instanceId}`);
  return { warnings: allWarnings };
}

module.exports = {
  detect,
  prepare,
  collectDownloadTasks,
  install,
  _internal: { parseInstanceCfg, mavenPathOf, libraryKeyOf, classifierAllowed, normalizePrismLibrary, candidateUrls },
};
