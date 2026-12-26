'use strict';
/**
 * 启动参数构建与游戏进程管理。
 *
 * - 兼容新版 arguments 与旧版 minecraftArguments 两种格式；
 * - 版本隔离：实例内有独立 mods/config/saves 时，--gameDir 与工作目录都指向实例目录；
 * - natives 优先复用 <实例>/natives 里已解压内容；
 * - JVM 参数消毒：版本 JSON 是远端数据，剔除 -javaagent 一类可在启动瞬间
 *   执行任意代码的参数；
 * - classpath 去重（Windows 大小写不敏感）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const versionLib = require('./versions');
const rules = require('./rules');
const settingsLib = require('./settings');
const safe = require('./safe');
const dirsLib = require('./dirs');

const OS_NAME = rules.OS_NAME;

/** 版本 JSON 里的 JVM 参数会被原样传给 java，等同于命令行执行，剔除危险项 */
const FORBIDDEN_JVM_ARG = /^(-javaagent:|-agentlib:|-agentpath:|-Xbootclasspath:|-Xbootclasspath\/[ap]:|-XX:OnError=|-XX:OnOutOfMemoryError=|-XX:+?UnlockDiagnosticVMOptions$)/i;

function sanitizeJvmArgs(args) {
  const out = [];
  for (const arg of args || []) {
    if (typeof arg !== 'string') continue;
    if (FORBIDDEN_JVM_ARG.test(arg.trim())) continue;
    out.push(arg);
  }
  return out;
}

/** 离线 UUID：与主流启动器一致的 v3 规范写法 */
function offlineUuid(name) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 客户端 jar 可能落在父版本目录（整合包实例 → 加载器 → 原版） */
function resolveClientJar(mcDir, id, meta) {
  const own = versionLib.clientJarPath(mcDir, id, meta);
  if (fs.existsSync(own)) return own;
  let cur = meta && meta.inheritsFrom;
  for (let i = 0; cur && i < 5; i++) {
    const jar = versionLib.clientJarPath(mcDir, cur, null);
    if (fs.existsSync(jar)) return jar;
    let next = null;
    try {
      next = JSON.parse(fs.readFileSync(path.join(versionLib.instanceDir(mcDir, cur), `${cur}.json`), 'utf8')).inheritsFrom || null;
    } catch {
      next = null;
    }
    cur = next;
  }
  try {
    const idir = versionLib.instanceDir(mcDir, id);
    const jar = fs.readdirSync(idir).find((f) => f.endsWith('.jar'));
    if (jar) return path.join(idir, jar);
  } catch {}
  return own;
}

// 版本 JSON 的 natives 分类器常只写 os.name 不写 arch，按当前架构再筛一遍
function nativesAllowed(name) {
  const cls = String(name || '').split(':')[3];
  if (!cls || !cls.startsWith('natives-')) return true;
  const body = cls.slice('natives-'.length);
  if (OS_NAME === 'windows') {
    if (!body.startsWith('windows')) return false;
    const arch = body.slice('windows'.length).replace(/^-/, '');
    if (!arch) return process.arch === 'x64';
    if (arch === 'x86') return process.arch === 'ia32';
    if (arch === 'arm64') return process.arch === 'arm64';
    return false;
  }
  return true;
}

function dedupePaths(list) {
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const key = p.toLowerCase(); // Windows 路径大小写不敏感
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** 同 group:artifact[:classifier] 的不同版本只保留最高版本（与 PCL 一致） */
function libraryCoordinate(lib) {
  const parts = String((lib && lib.name) || '').split(':');
  if (parts.length < 3) return '';
  return `${parts[0]}:${parts[1]}:${parts[3] || ''}`;
}

function libraryVersion(lib) {
  const parts = String((lib && lib.name) || '').split(':');
  return parts.length >= 3 ? parts[2] : '';
}

function compareLibraryVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[^0-9A-Za-z]+/).filter(Boolean);
  const pb = String(b || '').replace(/^v/i, '').split(/[^0-9A-Za-z]+/).filter(Boolean);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] === undefined ? '0' : pa[i];
    const y = pb[i] === undefined ? '0' : pb[i];
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else {
      const d = x.localeCompare(y);
      if (d) return d;
    }
  }
  return 0;
}

function libraryEntries(meta, mcDir) {
  const nativeJars = [];
  const classpathCandidates = [];
  for (const lib of meta.libraries || []) {
    if (!rules.allowed(lib.rules, {})) continue;
    const name = lib.name || '';
    if (!nativesAllowed(name)) continue;
    const classifier = String(name).split(':')[3] || '';
    const art = lib.downloads && lib.downloads.artifact;
    if (art && art.path) {
      const p = path.join(mcDir, 'libraries', art.path);
      if (classifier.startsWith('natives-')) nativeJars.push(p);
      else classpathCandidates.push({ lib, path: p });
    } else if (!lib.downloads && name) {
      const parts = name.split(':');
      const file = `${parts[1]}-${parts[2]}${parts[3] ? `-${parts[3]}` : ''}.jar`;
      classpathCandidates.push({
        lib,
        path: path.join(mcDir, 'libraries', parts[0].replace(/\./g, '/'), parts[1], parts[2], file),
      });
    }
    const nativeKey = lib.natives && lib.natives[OS_NAME];
    if (nativeKey) {
      const cls = nativeKey.replace('${arch}', process.arch === 'ia32' ? '32' : '64');
      const d = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[cls];
      if (d && d.path) nativeJars.push(path.join(mcDir, 'libraries', d.path));
    }
  }
  // 合并后的版本 JSON（尤其是 PCL 导出的整合包/实例）可能同时包含原版与 Fabric 的两个 ASM 版本，
  // 仅按路径去重不够：Fabric Loader 会检测 classpath 上重复的 org.objectweb.asm 类并直接崩溃。
  const chosen = new Map();
  for (const item of classpathCandidates) {
    if (!fs.existsSync(item.path)) continue;
    const coord = libraryCoordinate(item.lib);
    if (!coord) {
      chosen.set(`path:${item.path.toLowerCase()}`, item);
      continue;
    }
    const key = coord.toLowerCase();
    const prev = chosen.get(key);
    if (!prev) {
      chosen.set(key, item);
      continue;
    }
    const cmp = compareLibraryVersions(libraryVersion(item.lib), libraryVersion(prev.lib));
    if (cmp > 0) chosen.set(key, item);
  }
  return {
    classpath: dedupePaths([...chosen.values()].map((item) => item.path)),
    nativeJars: dedupePaths(nativeJars.filter((p) => fs.existsSync(p))),
  };
}

/** natives 平铺解压到 <实例>/natives，已有同名且同大小的 dll 直接复用 */
function extractNatives(nativeJars, nativesDir) {
  if (!nativeJars.length) return;
  try {
    fs.mkdirSync(nativesDir, { recursive: true });
  } catch {
    return;
  }
  for (const jar of nativeJars) {
    let zip;
    try {
      zip = new AdmZip(jar);
    } catch {
      continue;
    }
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory || !/\.(dll|so|dylib)$/i.test(entry.entryName)) continue;
      const dest = path.join(nativesDir, path.basename(entry.entryName));
      try {
        if (fs.existsSync(dest) && fs.statSync(dest).size === entry.header.size) continue;
        fs.writeFileSync(dest, entry.getData());
      } catch {}
    }
  }
}

function findLoggingConfig(gameDir, meta) {
  const id = meta.logging && meta.logging.client && meta.logging.client.file && meta.logging.client.file.id;
  if (!id) return null;
  const p = path.join(versionLib.logConfigDirOf(gameDir), id);
  return fs.existsSync(p) ? p : null;
}

/**
 * java.library.path 不递归子目录，而 PCL 留下的 <实例>-natives 是分层的
 * （lwjgl/lwjgl.dll），直接指过去 JVM 找不到 dll，所以统一平铺到 <实例>/natives。
 */
function resolveNativesDir(instanceDir) {
  const dir = path.join(instanceDir, 'natives');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 构建完整启动命令
 * @returns {{java:string, args:string[], cwd:string, meta:object, playerName:string, gameDir:string, isolated:boolean}}
 */
function build(id, options = {}) {
  safe.assertVersionId(id);
  const settings = settingsLib.all();
  const mcDir = options.sourceDir || settings.mcDir;
  const resourceDir = versionLib.resourceDirOf(mcDir);
  const meta = versionLib.loadVersionJson(mcDir, id);
  // 旧版导入合并 bug：实例 JSON 没有继承链也丢了原版 classpath/游戏参数，直接启动会 CNFE
  if (!meta.inheritsFrom && !meta.minecraftArguments) {
    const jvmStr = JSON.stringify((meta.arguments && meta.arguments.jvm) || '');
    if (!jvmStr.includes('classpath')) {
      throw new Error('实例缺少启动参数（旧版整合包合并问题），请到「整合包」用同一个实例名重新导入一次来修复');
    }
  }

  // 实例级设置（swustmcl-instance.json）覆盖全局：Java / 内存 / JVM 参数
  const instances = require('./instances');
  const merged = instances.mergedLaunchOptions(
    versionLib.instanceDir(mcDir, id),
    { javaPath: options.javaPath || settings.javaPath, memory: options.memory || settings.memory || 4096, jvmArgs: options.jvmArgs || settings.jvmArgs || '' }
  );

  const playerName = (options.playerName || settings.playerName || 'Steve').trim() || 'Steve';
  const acc = options.account && options.account.accessToken ? options.account : null;
  const memory = Math.max(1024, Number(merged.memory || 4096));
  const javaPath = merged.javaPath;
  const instanceDir = versionLib.instanceDir(mcDir, id);

  // 版本隔离：实例内有独立数据时强制隔离；否则跟随实例设置/全局设置
  let isolated = dirsLib.isIsolatedInstance(instanceDir);
  if (!isolated) {
    const instCfg = instances.mergedLaunchOptions(instanceDir, {});
    if (instCfg.isolate === true) isolated = true;
    else if (instCfg.isolate === false) isolated = false;
    else if (settings.isolateByDefault) isolated = true;
  }
  const gameDir = (versionLib.ymclLayout(mcDir) || isolated) ? instanceDir : mcDir;
  const nativesDir = resolveNativesDir(instanceDir);

  const clientJar = resolveClientJar(mcDir, id, meta);
  const { classpath: libs, nativeJars } = libraryEntries(meta, resourceDir);
  const classpath = [clientJar, ...libs].join(path.delimiter);
  extractNatives(nativeJars, nativesDir);

  const joinServer = options.server && options.server.host
    ? { host: String(options.server.host), port: Number(options.server.port) || 25565 }
    : null;
  const joinAddress = joinServer ? `${joinServer.host}:${joinServer.port}` : '';
  // 1.20+ 使用 Quick Play 参数直连服务器；旧版本仍用 --server/--port。
  const quickPlaySupported = Boolean(
    joinServer &&
    meta.arguments &&
    Array.isArray(meta.arguments.game) &&
    JSON.stringify(meta.arguments.game).includes('quickPlayMultiplayer')
  );

  const features = {
    is_demo_user: false,
    has_custom_resolution: Boolean(options.resolution && options.resolution.enabled),
    has_quick_plays_support: quickPlaySupported,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: quickPlaySupported,
    is_quick_play_realms: false,
  };

  const assetsName = (meta.assetIndex && meta.assetIndex.id) || meta.assets || 'legacy';
  const legacyAssetsRoot = assetsName === 'pre-1.6'
    ? path.join(resourceDir, 'resources')
    : path.join(resourceDir, 'assets', 'virtual', assetsName);

  const authlibMode = acc && acc.mode === 'authlib' && options.authlibJar;
  const replacements = {
    '${auth_player_name}': acc ? acc.name : playerName,
    '${version_name}': id,
    '${game_directory}': gameDir,
    '${assets_root}': path.join(resourceDir, 'assets'),
    '${game_assets}': legacyAssetsRoot,
    '${assets_index_name}': assetsName,
    '${auth_uuid}': acc ? acc.uuid : offlineUuid(playerName),
    '${auth_access_token}': acc ? acc.accessToken : '0',
    '${auth_session}': acc ? acc.accessToken : '0',
    '${clientid}': 'swustmcl',
    '${auth_xuid}': acc && acc.xuid ? acc.xuid : '0',
    '${user_type}': acc ? (authlibMode ? 'mojang' : 'msa') : 'mojang',
    '${version_type}': meta.type || 'release',
    '${natives_directory}': nativesDir,
    '${library_directory}': path.join(resourceDir, 'libraries'),
    '${classpath_separator}': path.delimiter,
    '${classpath}': classpath,
    '${launcher_name}': 'SWUSTMCL',
    '${launcher_version}': require('../../package.json').version,
    '${user_properties}': '{}',
    '${resolution_width}': String((options.resolution && options.resolution.width) || 925),
    '${resolution_height}': String((options.resolution && options.resolution.height) || 530),
    '${quickPlayPath}': '',
    '${quickPlaySingleplayer}': '',
    '${quickPlayMultiplayer}': quickPlaySupported ? joinAddress : '',
    '${quickPlayRealms}': '',
  };

  const apply = (s) => {
    let out = s;
    for (const [k, v] of Object.entries(replacements)) {
      if (out.includes(k)) out = out.split(k).join(v);
    }
    return out;
  };

  // ---- JVM 参数 ----
  const jvm = [];
  const loggingConfig = findLoggingConfig(mcDir, meta);
  const minMem = Math.min(1024, Math.floor(memory / 2));

  if (meta.arguments && Array.isArray(meta.arguments.jvm)) {
    const raw = sanitizeJvmArgs(rules.flatten(meta.arguments.jvm, features));
    if (!raw.some((a) => a.startsWith('-Xmx'))) {
      jvm.push(`-Xmx${memory}M`, `-Xms${minMem}M`);
    }
    jvm.push(...raw.map(apply));
  } else {
    jvm.push(`-Xmx${memory}M`, `-Xms${minMem}M`);
    jvm.push(`-Djava.library.path=${nativesDir}`);
    jvm.push('-cp', classpath);
  }

  // 不强制 -Dfile.encoding=UTF-8：Java 8 在 Windows 下会按该编码把 java.library.path
  // 转给 LWJGL 的原生加载器，中文游戏路径会导致 OpenAL64.dll 找不到（游戏无声）。
  // 保留 stdout/stderr 编码参数，日志仍按 UTF-8 输出与采集。
  if (!jvm.some((a) => a.startsWith('-Dstdout.encoding='))) jvm.push('-Dstdout.encoding=UTF-8');
  if (!jvm.some((a) => a.startsWith('-Dstderr.encoding='))) jvm.push('-Dstderr.encoding=UTF-8');
  if (loggingConfig) {
    jvm.push(`-Dlog4j.configurationFile=${loggingConfig}`);
    jvm.push('-Dlog4j2.formatMsgNoLookups=true');
  }
  // 皮肤站（authlib-injector）注入：javaagent 指向 api root
  if (authlibMode) {
    jvm.push(`-javaagent:${options.authlibJar}=${acc.root}`);
    jvm.push('-Dauthlibinjector.side=client');
  }

  const extra = (merged.jvmArgs || '').trim();
  if (extra) jvm.push(...extra.split(/\s+/).filter(Boolean));

  // 版本 JSON 里的 library.path 常指向不存在的分层目录，统一改指平铺目录
  const libPathIndex = jvm.findIndex((a) => a.startsWith('-Djava.library.path='));
  if (libPathIndex >= 0) jvm[libPathIndex] = `-Djava.library.path=${nativesDir}`;
  else jvm.push(`-Djava.library.path=${nativesDir}`);

  // ---- 游戏参数 ----
  let game = [];
  if (meta.arguments && Array.isArray(meta.arguments.game)) {
    game = rules.flatten(meta.arguments.game, features).map(apply);
  } else if (meta.minecraftArguments) {
    game = meta.minecraftArguments.split(/\s+/).filter(Boolean).map(apply);
  }

  if (options.fullscreen && !game.includes('--fullscreen')) game.push('--fullscreen');
  // 服务器一键加入：新版本用 Quick Play，旧版本回退 --server/--port
  if (joinServer && !quickPlaySupported) {
    game.push('--server', joinServer.host);
    if (joinServer.port) game.push('--port', String(joinServer.port));
  }

  return {
    java: javaPath || 'javaw.exe',
    args: [...jvm, meta.mainClass, ...game],
    cwd: gameDir,
    meta,
    playerName,
    gameDir,
    isolated,
    command: `${javaPath || 'javaw.exe'} ${[...jvm, meta.mainClass, ...game].join(' ')}`,
  };
}

/** 启动前确认 java 路径确实是 javaw/java，而不是任意程序 */
function assertJavaPath(java) {
  if (!java || typeof java !== 'string') throw new Error('未指定 Java 运行时');
  if (!/^javaw?(\.exe)?$/.test(path.basename(java).toLowerCase())) {
    throw new Error('Java 路径必须是 javaw.exe 或 java.exe');
  }
  let st;
  try {
    st = fs.statSync(java);
  } catch {
    throw new Error('Java 路径不存在');
  }
  if (!st.isFile()) throw new Error('Java 路径不是文件');
  return java;
}

/**
 * 游戏进程 spawn 参数。
 * Windows 不能设置 windowsHide: true：STARTUPINFO 的 SW_HIDE 会覆盖 Java AWT/LWJGL2
 * 首次 ShowWindow，导致旧版（如 1.8.9 Forge）进程正常运行但游戏窗口一直被隐藏。
 */
function gameSpawnOptions(cwd) {
  return { cwd, windowsHide: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] };
}

/**
 * 启动游戏进程
 * @param {string} id
 * @param {object} options
 * @param {{onLog:(s:string, isError?:boolean)=>void, onExit:(code:number|null)=>void, onError:(e:Error)=>void}} handlers
 */
function launch(id, options, handlers = {}) {
  const built = build(id, options);
  const { java, args, cwd } = built;
  assertJavaPath(java);

  // detached：关闭启动器后游戏继续运行（Windows 上子进程默认随父进程退出）
  const child = spawn(java, args, gameSpawnOptions(cwd));
  try { child.unref(); } catch {}

  const pipe = (stream, isError) => {
    if (!stream) return;
    stream.setEncoding('utf8');
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.trim() && handlers.onLog) handlers.onLog(line, isError);
      }
    });
  };

  pipe(child.stdout, false);
  pipe(child.stderr, true);

  child.on('error', (err) => handlers.onError && handlers.onError(err));
  child.on('close', (code, signal) => handlers.onExit && handlers.onExit(code, signal));

  return { child, pid: child.pid, command: built.command, gameDir: built.gameDir, isolated: built.isolated };
}

module.exports = {
  launch, build, offlineUuid, extractNatives, sanitizeJvmArgs, assertJavaPath,
  libraryEntries, resolveClientJar, nativesAllowed,
  _internal: { gameSpawnOptions },
};
