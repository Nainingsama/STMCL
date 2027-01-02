'use strict';
/**
 * 星启 STMCL — 主进程入口。
 *
 * 安全模型：
 *   - contextIsolation: true，nodeIntegration: false，sandbox: true；
 *   - 渲染层只能通过 preload 暴露的白名单 API 调用主进程；
 *   - 所有 IPC 参数在 core/safe.js 与各 handler 里二次校验；
 *   - smcl-wall:// 协议只读 userData/wallpapers/ 白名单文件。
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, clipboard, Tray, Menu, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ------------------------------------------------------------ 管理员内存优化模式（--memory）
// 普通模式点击「内存优化」时用 UAC 重新拉起当前 STMCL.exe --memory；此模式不创建窗口、
// 不占用单实例锁，直接让原生小工具执行内存清理并写入进度/结果文件后退出。
if (process.argv.includes('--memory')) {
  try {
    const cp = require('child_process');
    const jobFile = path.join(path.dirname(process.execPath), 'userdata', 'mem-optimize-job.json');
    let outPath = '';
    try {
      const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
      outPath = String((job && job.out) || '');
    } catch {}
    if (outPath) {
      let helper = path.join(__dirname, 'bin', 'stmcl-mem.exe');
      if (helper.includes('app.asar')) helper = helper.replace('app.asar', 'app.asar.unpacked');
      cp.spawnSync(helper, ['--optimize', '--out', outPath], { windowsHide: true, timeout: 90000 });
    }
  } catch {}
  try { app.exit(0); } catch {}
  process.exit(0);
}

// ------------------------------------------------------------ 便携模式（先于一切）
// 免安装发行版把全部数据（配置/缓存/密钥/壁纸）放在 exe 旁的 userdata/，
// 不碰 %APPDATA% —— 部分机器对 AppData 存在系统级写保护（Chromium 网络沙箱
// 会报 0x5 并导致启动失败），且便携应用本就该"删目录即卸载"。
if (app.isPackaged) {
  app.setPath('userData', path.join(path.dirname(app.getPath('exe')), 'userdata'));
}

// ------------------------------------------------------------ 旧版数据迁移（先于 settings.init）
// 早期版本把配置/账号存在 %APPDATA%\SWUSTMCL；便携模式改用安装目录\userdata 后，
// 跨版本手动安装不会自动带过去。这里做一次性补全：
//   - 配置/服务器/域/游戏历史：新目录缺什么补什么
//   - 账号密钥：必须连同 Chromium 的 Local State（DPAPI 加密密钥）一起复制，
//     只复制 secrets.bin 会解不开，表现为账号仍然丢失
if (app.isPackaged) {
  try {
    const ud = app.getPath('userData');
    const appdata = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
    const legacy = ['SWUSTMCL', 'STMCL', 'swustmcl']
      .map((n) => path.join(appdata, n))
      .filter((d) => path.resolve(d) !== path.resolve(ud))
      .filter((d) => fs.existsSync(path.join(d, 'swustmcl-config.json')))
      .sort((a, b) => {
        try {
          return fs.statSync(path.join(b, 'swustmcl-config.json')).mtimeMs
            - fs.statSync(path.join(a, 'swustmcl-config.json')).mtimeMs;
        } catch { return 0; }
      })[0];
    if (legacy) {
      fs.mkdirSync(ud, { recursive: true });
      const cfg = path.join(ud, 'swustmcl-config.json');
      const secrets = path.join(ud, 'secrets.bin');
      const secretsMissing = !fs.existsSync(secrets)
        || (() => { try { return fs.statSync(secrets).size < 128; } catch { return true; } })();
      if (!fs.existsSync(cfg)) {
        fs.copyFileSync(path.join(legacy, 'swustmcl-config.json'), cfg);
      }
      for (const f of ['servers.json', 'domains.json', 'version_manifest_cache.json', 'mod-names-user.json', 'play-history.json']) {
        const src = path.join(legacy, f);
        const dest = path.join(ud, f);
        if (fs.existsSync(src) && !fs.existsSync(dest)) fs.copyFileSync(src, dest);
      }
      const legacySecrets = path.join(legacy, 'secrets.bin');
      const legacyState = path.join(legacy, 'Local State');
      if (secretsMissing && fs.existsSync(legacySecrets)) {
        fs.copyFileSync(legacySecrets, secrets);
        // 加密密钥跟着一起换，否则旧 secrets.bin 无法解密
        if (fs.existsSync(legacyState)) fs.copyFileSync(legacyState, path.join(ud, 'Local State'));
      }
      for (const d of ['domain-resources', 'wallpapers']) {
        const src = path.join(legacy, d);
        if (fs.existsSync(src)) {
          fs.cpSync(src, path.join(ud, d), { recursive: true, force: false, errorOnExist: false });
        }
      }
      console.log('[boot] 已迁移旧版用户数据：' + legacy + ' → ' + ud);
    }
  } catch (e) {
    console.warn('[boot] 旧版用户数据迁移失败：' + (e && e.message));
  }
}

// ------------------------------------------------------------ GPU 兜底（先于 ready）
const FALLBACK_ARGS = ['--no-sandbox', '--disable-gpu-sandbox', '--disable-gpu-compositing'];
const MARKER_ARG = '--swustmcl-gpu-fallback';
const isFallbackLaunch = process.argv.includes(MARKER_ARG);

const fsSelf = require('fs');
// userData 可写性自检：缓存目录 ACL 损坏（常见于曾被安全软件拦截后残留）会让
// Chromium 网络沙箱全部报 0x5 拒绝访问，表现为启动即退。改名让框架原样重建。
try {
  const ud = app.getPath('userData');
  fsSelf.mkdirSync(ud, { recursive: true });
  const probe = path.join(ud, '.write-test');
  fsSelf.writeFileSync(probe, 'ok');
  fsSelf.unlinkSync(probe);
} catch (e) {
  try {
    const ud = app.getPath('userData');
    // 只清理导致网络沙箱 0x5 的缓存子目录，绝不动配置/密钥/皮肤
    for (const sub of ['Cache', 'Cache Data', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Network', 'blob_storage', 'Shared Dictionary', 'Session Storage']) {
      fsSelf.rmSync(path.join(ud, sub), { recursive: true, force: true });
    }
    console.warn('[boot] userData 写入失败，已清理缓存子目录:', e.message);
  } catch {}
}

const settingsLib = require('./core/settings');
settingsLib.init();
const bootSettings = settingsLib.all();
function speedLimitBytes(settings) {
  if (!settings || !settings.downloadSpeedLimitEnabled) return 0;
  const mb = Number(settings.downloadSpeedLimit);
  if (!Number.isFinite(mb) || mb <= 0) return 4 * 1024 * 1024;
  return Math.max(64 * 1024, Math.min(1024 * 1024 * 1024, mb * 1024 * 1024));
}
const netLib = require('./core/net');
netLib.setDoh(bootSettings.doh);
netLib.setSpeedLimit(speedLimitBytes(bootSettings));
try { netLib.configureProxy(bootSettings); } catch {}

function proxySettingsForNetwork(settings) {
  const out = { ...(settings || settingsLib.all()) };
  try { out.proxyPassword = settingsLib.getSecret('proxyPassword') || ''; } catch { out.proxyPassword = ''; }
  return out;
}

function applyRuntimeProxy(settings) {
  const current = proxySettingsForNetwork(settings);
  let info = null;
  try { info = netLib.configureProxy(current); } catch (e) { try { log.warn('应用代理设置失败：' + e.message); } catch {} }
  try {
    if (app.isReady()) {
      const sess = require('electron').session.defaultSession;
      const mode = current.proxyMode === 'system' ? 'system' : current.proxyMode === 'custom' ? 'custom' : 'direct';
      if (mode === 'system') {
        sess.setProxy({ mode: 'system' }).catch(() => {});
      } else if (mode === 'custom' && current.proxyUrl) {
        let hostPort = '';
        try {
          const u = new URL(current.proxyUrl);
          if (u.hostname && /^https?:$/.test(u.protocol)) {
            const host = u.hostname.includes(':') ? '[' + u.hostname + ']' : u.hostname;
            hostPort = host + ':' + (u.port || (u.protocol === 'https:' ? '443' : '80'));
          }
        } catch {}
        if (hostPort) {
          sess.setProxy({
            mode: 'fixed_servers',
            proxyRules: 'http=' + hostPort + ';https=' + hostPort,
            proxyBypassRules: 'localhost;127.0.0.1;::1;<local>',
          }).catch(() => {});
        } else {
          sess.setProxy({ mode: 'direct' }).catch(() => {});
        }
      } else {
        sess.setProxy({ mode: 'direct' }).catch(() => {});
      }
    }
  } catch {}
  return info;
}

app.on('login', (event, _webContents, _details, authInfo, callback) => {
  if (!authInfo || !authInfo.isProxy) return;
  try {
    const s = settingsLib.all();
    if (s.proxyMode !== 'custom') return;
    event.preventDefault();
    callback(String(s.proxyUsername || ''), String(settingsLib.getSecret('proxyPassword') || ''));
  } catch {}
});

function relaunchCompat() {
  const args = process.argv.slice(1).concat(FALLBACK_ARGS, MARKER_ARG);
  app.relaunch({ args });
  app.exit(0);
}

// 标记存在：本次直接以兼容模式启动（且禁用硬件加速），不再二次重启
if (bootSettings.gpuFallback) {
  console.log('[gpu] 检测到 GPU 兼容标记，本次以兼容模式启动');
  app.disableHardwareAcceleration();
}

// 主进程未捕获异常落盘（便携：写在 exe 旁，不依赖 userData 可写性）
process.on('uncaughtException', (e) => {
  try {
    const dir = path.dirname(app.getPath('exe'));
    fs.appendFileSync(
      path.join(dir, 'crash.log'),
      `\n[${new Date().toISOString()}] ${e.stack || e.message}\n`
    );
  } catch {}
});

const core = {
  log: require('./core/log'),
  net: require('./core/net'),
  nettest: require('./core/nettest'),
  mirror: require('./core/mirror'),
  safe: require('./core/safe'),
  dirs: require('./core/dirs'),
  nbt: require('./core/nbt'),
  saves: require('./core/saves'),
  versions: require('./core/versions'),
  rules: require('./core/rules'),
  install: require('./core/install'),
  repair: require('./core/repair'),
  loaders: require('./core/loaders'),
  launch: require('./core/launch'),
  java: require('./core/java'),
  auth: require('./core/auth'),
  account: require('./core/account'),
  modpack: require('./core/modpack'),
  content: require('./core/content'),
  mcnews: require('./core/mcnews'),
  updater: require('./core/updater'),
  wallpaper: require('./core/wallpaper'),
  gpu: require('./core/gpu'),
  compat: require('./core/compat'),
  memory: require('./core/memory'),
  releasenotes: require('./core/releasenotes'),
  javainstall: require('./core/javainstall'),
  accountstore: require('./core/accountstore'),
  instances: require('./core/instances'),
  authlib: require('./core/authlib'),
  servers: require('./core/servers'),
  domains: require('./core/domains'),
  domainpacks: require('./core/domainpacks'),
  domaincontent: require('./core/domaincontent'),
  history: require('./core/history'),
  instancelog: require('./core/instancelog'),
  instanceassets: require('./core/instanceassets'),
  storage: require('./core/storage'),
};

const log = core.log;

/** 当前站点型域的 authlib 根地址；个人域返回空串。 */
function normalizeDomainRoot(value) {
  return String(value || '').replace(/\/+$/, '');
}
function activeSiteDomain() {
  try {
    const domain = core.domains.active();
    return domain && !domain.personal ? domain : null;
  } catch {
    return null;
  }
}
function activeDomainRoot() {
  const domain = activeSiteDomain();
  if (!domain) return '';
  const manifest = domain.manifest || {};
  return normalizeDomainRoot((manifest.auth && manifest.auth.yggdrasilUrl) || manifest.yggdrasilUrl || '');
}
/** 域内账号必须且只能来自该域对应的皮肤站。 */
function assertAccountAllowedInDomain(entry) {
  const domain = activeSiteDomain();
  if (!domain) return;
  const root = activeDomainRoot();
  if (!root || !entry || entry.type !== 'authlib' || normalizeDomainRoot(entry.payload && entry.payload.root) !== root) {
    throw new Error('当前处于「' + (domain.name || '站点域') + '」，只能使用该域对应皮肤站的账号');
  }
}
/** 离开个人域前记住当前账户，回来时恢复。 */
function rememberPersonalAccount() {
  const current = core.domains.active();
  if (!current || !current.personal) return;
  const currentId = core.accountstore.activeId();
  if (currentId) settingsLib.save({ personalAccountId: currentId });
}
const wall = core.wallpaper;
wall.registerScheme(); // 必须在 app ready 前

let win = null; // 主窗口引用（日志转发与 compat 检查都可能早于窗口创建触发）

// 游戏与主进程日志实时推给渲染层（底部日志抽屉）
// 游戏行同时写入「当前实例」自己的日志文件，实例之间互不串行
log.onLine((line) => send('game:log', line));
log.onCleared(() => send('game:log:cleared'));

// ------------------------------------------------------------ 第三方软件兼容
// 搜狗等输入法的云组件会向新进程注入 DLL，令 Electron 在窗口创建前就崩溃。
// 必须赶在 Chromium 初始化完成前同步处理（此处阻塞最多 ~200ms，值得）。
if (settingsLib.all().autoFixInjectors !== false) {
  const r = core.compat.stopKnownInjectorsSync((msg) => log.warn(msg));
  if (r.stopped.length) console.log('[compat] 已结束第三方注入组件:', r.stopped.join(', '));
}


const gameProcs = new Map(); // 多开：sessionId -> { id, dir, start, proc }
let busy = { install: null, modpack: null, loader: null, content: null, update: null };
const taskControllers = new Map(); // key -> AbortController
function startTask(key) {
  const previous = taskControllers.get(key);
  if (previous) { try { previous.abort(); } catch {} }
  const ctl = new AbortController();
  taskControllers.set(key, ctl);
  return ctl;
}
function endTask(key, ctl) {
  // 旧任务收尾时不能误删刚刚启动的新任务控制器。
  if (!ctl || taskControllers.get(key) === ctl) taskControllers.delete(key);
}
ipcMain.handle('task:cancel', (_e, payload) => {
  const key = String((payload && payload.key) || '');
  const ctl = taskControllers.get(key);
  if (!ctl) return { ok: false };
  try { ctl.abort(); } catch {}
  log.info('已请求取消任务：' + key);
  return { ok: true };
});
let latestReleaseCache = null;

const isDev = !app.isPackaged || process.argv.includes('--dev');

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ------------------------------------------------------------ 单实例锁 / 域邀请协议
function protocolUrlFromArgs(argv) {
  return core.domains.inviteFromArgs(argv);
}

/** 切换域并同步账号/登录方式；协议邀请与渲染层共用同一套逻辑。 */
async function activateDomain(target) {
  const id = String(target || 'personal');
  const before = core.domains.active();
  if (before.id === 'personal') {
    const currentId = core.accountstore.activeId();
    if (currentId) settingsLib.save({ personalAccountId: currentId });
  }
  const state = core.domains.setActive(id);
  const domain = core.domains.active();
  const normalizeRoot = (value) => String(value || '').replace(/\/+$/, '');
  let accountEntry = null;
  if (domain.personal) {
    const savedId = settingsLib.all().personalAccountId || '';
    accountEntry = core.accountstore.list().find((a) => a.uid === savedId) || null;
  } else {
    const root = normalizeRoot(domain.manifest && domain.manifest.auth && domain.manifest.auth.yggdrasilUrl);
    accountEntry = core.accountstore.list().find(
      (a) => a.type === 'authlib' && normalizeRoot(a.payload && a.payload.root) === root
    ) || null;
  }
  if (accountEntry) {
    const current = settingsLib.all();
    if (accountEntry.type === 'offline') {
      if (current.loginMode !== 'offline' || current.playerName !== accountEntry.name) {
        settingsLib.save({ loginMode: 'offline', playerName: accountEntry.name });
      }
    } else if (accountEntry.type === 'msa') {
      settingsLib.setSecret('msa', accountEntry.payload);
      if (current.loginMode !== 'msa' || current.playerName !== accountEntry.name) {
        settingsLib.save({ loginMode: 'msa', playerName: accountEntry.name });
      }
    } else if (accountEntry.type === 'authlib') {
      settingsLib.setSecret('authlib', accountEntry.payload);
      if (current.loginMode !== 'authlib') settingsLib.save({ loginMode: 'authlib' });
    }
    core.accountstore.setActive(accountEntry.uid);
  } else {
    core.accountstore.setActive('');
    settingsLib.setSecret('authlib', null);
    settingsLib.setSecret('msa', null);
    const mode = domain.personal ? 'offline' : 'authlib';
    if (settingsLib.all().loginMode !== mode) settingsLib.save({ loginMode: mode });
  }
  log.info('已切换域：' + (domain.name || domain.id));
  return { state, account: core.account.accountState(), cfReady: core.content.hasCfKey() };
}

async function handleProtocolUrl(raw) {
  try {
    // open-url 会收到所有 swustmcl:// 链接，非域邀请直接忽略
    if (!core.domains.inviteFromArgs([raw])) return;
    const target = core.domains.normalizeBase(raw);
    rememberPersonalAccount();
    const item = await core.domains.add(target);
    // 窗口还没加载完时 domains:added 会丢失，这里先完成账号切换，保证状态一致
    try { await activateDomain(item.id); } catch (e) { log.warn('域已添加，但自动切换失败：' + (e && e.message)); }
    send('domains:added', item);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    log.info('已添加域：' + item.name);
  } catch (e) {
    log.warn('域邀请处理失败：' + (e && e.message));
    send('domains:error', { message: (e && e.message) || '域邀请处理失败' });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow();
    const invite = protocolUrlFromArgs(argv);
    if (invite) handleProtocolUrl(invite);
  });
}

// ------------------------------------------------------------ 窗口
let tray = null;
let autoHiddenForGame = false;
function appIconPath() {
  const dir = path.dirname(process.execPath);
  const versioned = path.join(dir, `icon-${app.getVersion()}.ico`);
  if (fs.existsSync(versioned)) return versioned;
  const ico = path.join(dir, 'icon.ico');
  return fs.existsSync(ico) ? ico : process.execPath;
}
function showMainWindow() {
  autoHiddenForGame = false;
  if (!win) createWindow();
  if (!win) return;
  try { win.setSkipTaskbar(false); } catch {}
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function hideToTray() {
  if (!win) return;
  try { win.hide(); win.setSkipTaskbar(true); } catch {}
}
function setupTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(appIconPath());
    tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 }));
    tray.setToolTip('STMCL');
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: showMainWindow },
      { label: '重新加载界面', click: () => { showMainWindow(); try { win.webContents.reload(); } catch {} } },
      { type: 'separator' },
      { label: '退出 STMCL', click: () => { mwState.allowClose = true; app.quit(); } },
    ]));
  } catch (e) {
    log.warn('托盘图标创建失败：' + e.message);
  }
}
/** 去掉 Windows 11 为窗口绘制的浅色外边框（保留圆角、阴影与拉伸边框功能）。 */
function stripNativeWindowBorder(target) {
  if (process.platform !== 'win32' || !target || target.isDestroyed()) return;
  let hwnd = '';
  try {
    const buf = target.getNativeWindowHandle();
    hwnd = (process.arch === 'x64' || process.arch === 'arm64')
      ? buf.readBigUInt64LE(0).toString()
      : String(buf.readUInt32LE(0));
  } catch { return; }
  if (!hwnd || hwnd === '0') return;
  const script = [
    "Add-Type -TypeDefinition @\"",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class SmclWinFrame {",
    "  [DllImport(\"dwmapi.dll\")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);",
    "  public static int RemoveBorder(IntPtr hwnd) {",
    "    int none = unchecked((int)0xFFFFFFFE);",
    "    return DwmSetWindowAttribute(hwnd, 34, ref none, 4);",
    "  }",
    "}",
    "\"@",
    "$h=[IntPtr][long]$env:SMCL_WIN_HWND",
    "[void][SmclWinFrame]::RemoveBorder($h)",
  ].join('\n');
  try {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 8000,
      env: { ...process.env, SMCL_WIN_HWND: hwnd },
    }, () => {});
  } catch {}
}

function createWindow() {
  // 开发辅助：SMCL_SHOT=1 截图自测时不显示窗口，避免干扰正在使用的启动器
  const shotMode = !app.isPackaged && (process.env.SMCL_SHOT === '1' || process.argv.includes('--shot'));
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1209,
    // 最小窗口保持 16:9：当前最小高度 680 × 16 / 9 ≈ 1209
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#0b0e14',
    icon: appIconPath(),
    title: 'STMCL',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  stripNativeWindowBorder(win);

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  setupTray();
  // 最大化/还原/全屏状态变化时同步右上角按钮图标，页面重载后也补发一次当前状态。
  const sendWinState = () => {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
    win.webContents.send('win:maximized', Boolean(win.isMaximized() || win.isFullScreen()));
  };
  for (const eventName of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(eventName, sendWinState);
  }
  win.webContents.on('did-finish-load', sendWinState);
  if (shotMode) {
    try { win.setSkipTaskbar(true); win.webContents.setBackgroundThrottling(false); } catch {}
  }

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('[renderer]', message);
  });

  // 右键菜单：输入框支持剪切/复制/粘贴，选中文本支持复制（Electron 默认没有）
  win.webContents.on('context-menu', (_event, params) => {
    const editable = Boolean(params.isEditable);
    const hasSelection = Boolean(params.selectionText && params.selectionText.trim());
    if (!editable && !hasSelection) return;
    const template = editable
      ? [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切', enabled: hasSelection },
        { role: 'copy', label: '复制', enabled: hasSelection },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ]
      : [
        { role: 'copy', label: '复制' },
        { role: 'selectAll', label: '全选' },
      ];
    Menu.buildFromTemplate(template).popup({ window: win });
  });

  // 阻断一切导航：拖入链接 / window.location 跳转都会重新注入 preload
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://') && !url.startsWith(`${wall.SCHEME}://`)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (core.safe.isHttpUrl(url, core.safe.PAGE_HOSTS)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 关闭启动器：按设置询问 / 最小化 / 直接退出（游戏窗口不受影响）
  // 询问时由渲染层弹出主题化确认框（原生 MessageBox 与界面风格不符）
  mwState.allowClose = false;
  win.on('close', (e) => {
    if (mwState.allowClose) return;
    const action = settingsLib.all().closeAction || 'ask';
    if (action === 'minimize') {
      e.preventDefault();
      hideToTray();
      return;
    }
    if (action === 'close') return;
    e.preventDefault();
    // 再次点关闭（30 秒内）视为确认退出，避免弹窗异常时窗口关不掉
    if (Date.now() - (mwState.promptAt || 0) < 30000) {
      mwState.allowClose = true;
      win.close();
      return;
    }
    mwState.promptAt = Date.now();
    try { send('app:close-prompt'); } catch {}
  });

  win.once('ready-to-show', () => {
    win.__paintReady = true;
    const show = () => {
      if (!win || win.isDestroyed() || win.__shown) return;
      win.__shown = true;
      if (shotMode) return; // 截图测试保持隐藏，只在后台渲染
      win.show();
      if (isDev) win.webContents.openDevTools({ mode: 'detach' });
    };
    win.__showWhenReady = show;
    setTimeout(show, 16);
    // 渲染层异常时兜底显示，避免窗口一直隐藏
    if (!shotMode) setTimeout(() => { if (win && !win.isDestroyed() && !win.__shown) { win.__shown = true; win.show(); } }, 5000);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log.error(`渲染进程退出：${details && details.reason}，尝试重新加载界面`);
    if (!win || win.isDestroyed()) return;
    setTimeout(() => { try { win.webContents.reload(); } catch {} }, 400);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    log.error(`界面加载失败：${code} ${desc} ${url}`);
  });
  win.on('closed', () => {
    win = null;
  });
  // 渲染进程卡死检测：写 crash.log 便于远程定位（不自动杀进程，给用户恢复机会）
  win.webContents.on('unresponsive', () => {
    const msg = `渲染进程无响应 ${new Date().toISOString()}（可能是某个同步操作耗时过长）`;
    log.error(msg);
    try { fs.appendFileSync(path.join(__dirname, '..', 'crash.log'), msg + '\n'); } catch {}
  });
  win.webContents.on('responsive', () => {
    log.info('渲染进程已恢复响应');
  });

  // 开发辅助：SMCL_SHOT=1 [SMCL_SHOT_VIEW=<view>|all] 自动截图后退出（自测 UI 用）。
  // 仅开发模式可用：它会执行 SMCL_SHOT_JS 里的任意脚本，不能留给正式版本。
  if (shotMode) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const fsx = require('fs');
          const outDir = path.join(__dirname, '..', 'build', 'shots');
          fsx.mkdirSync(outDir, { recursive: true });
          const views = ['home', 'versions', 'download', 'packs', 'content', 'saves', 'settings'];
          const only = process.env.SMCL_SHOT_VIEW;
          if (process.env.SMCL_SHOT_JS) {
            await win.webContents.executeJavaScript(process.env.SMCL_SHOT_JS);
            await new Promise((r) => setTimeout(r, 2000));
          }
          const list = only && only !== 'all' ? [only] : views;
          for (const v of list) {
            await win.webContents.executeJavaScript(
              `document.querySelector('[data-view="${v}"]')?.click(); true`
            );
            await new Promise((r) => setTimeout(r, v === 'saves' ? 4000 : 2200));
            const img = await win.webContents.capturePage();
            fsx.writeFileSync(path.join(outDir, `${v}.png`), img.toPNG());
            console.log('[shot] saved', v);
          }
        } catch (e) {
          console.error('[shot] failed', e);
        }
        app.quit();
      }, 3500);
    });
  }
}

app.on('child-process-gone', (_e, details) => {
  if (!details || details.type !== 'GPU' || isFallbackLaunch) return;
  if (details.reason === 'clean-exit' || details.reason === 'killed') return;
  if (settingsLib.all().gpuFallback) return;
  console.log('[gpu] GPU 进程异常退出，写入兼容标记并带参数重启：', details.reason);
  log.warn(`GPU 进程异常退出（${details.reason}），已写入兼容标记，即将以兼容模式重启`);
  settingsLib.save({ gpuFallback: true });
  relaunchCompat();
});

/** 用户导入的壁纸若与内置默认图完全相同，清空自定义槽位，让昼夜自动切换生效 */
function migrateBuiltinWallpaperDupes() {
  try {
    const assetsDir = path.join(__dirname, '..', 'renderer', 'assets');
    const builtin = ['default-wallpaper.png', 'default-wallpaper-day.png', 'default-wallpaper-light.png'];
    const hashes = new Set();
    for (const name of builtin) {
      try {
        hashes.add(crypto.createHash('sha256').update(fs.readFileSync(path.join(assetsDir, name))).digest('hex'));
      } catch {}
    }
    if (!hashes.size) return;
    const sameAsBuiltin = (name) => {
      if (!name) return false;
      try {
        const file = path.join(wall.root(), name);
        const size = fs.statSync(file).size;
        if (size > 40 * 1024 * 1024) return false;
        return hashes.has(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
      } catch {
        return false;
      }
    };
    const wp = settingsLib.all().wallpaper || {};
    const patch = {};
    if (sameAsBuiltin(wp.image)) patch.image = '';
    if (sameAsBuiltin(wp.imageLight)) patch.imageLight = '';
    if (Object.keys(patch).length) {
      settingsLib.save({ wallpaper: { ...wp, ...patch } });
      log.info('壁纸迁移：自定义图与内置默认图相同，已恢复按时间段自动切换');
    }
  } catch {}
}

function cleanupStaleImportDirs() {
  try {
    for (const d of core.dirs.all(settingsLib.all())) {
      const vroot = path.join(d.path, 'versions');
      let names = [];
      try { names = fs.readdirSync(vroot).slice(0, 500); } catch { continue; }
      for (const name of names) {
        const inst = path.join(vroot, name);
        if (!fs.existsSync(path.join(inst, '.swustmcl-importing'))) continue;
        try {
          const age = Date.now() - fs.statSync(path.join(inst, '.swustmcl-importing')).mtimeMs;
          if (age < 3 * 24 * 3600 * 1000) continue; // 3 天内保留，允许续传
          fs.rmSync(inst, { recursive: true, force: true });
          log.info('已清理过期的未完成导入目录：' + inst);
        } catch (e) { log.warn('清理未完成的导入目录失败：' + inst + ' — ' + e.message); }
      }
      // 清理以前取消/失败导入残留的临时原版底座（只删除带导入标记且没有其它实例继承的目录）
      if (busy.modpack) continue; // 正在导入时不能动它正在使用的底座
      for (const name of names) {
        const baseDir = path.join(vroot, name);
        try {
          if (!fs.statSync(baseDir).isDirectory()) continue;
          const marked = fs.existsSync(path.join(baseDir, '.swustmcl-import-base'))
            || fs.existsSync(path.join(baseDir, '.swustmcl-prism-base'));
          if (!marked) continue;
          let inheritedByOther = false;
          for (const other of names) {
            if (other === name) continue;
            try {
              const j = JSON.parse(fs.readFileSync(path.join(vroot, other, `${other}.json`), 'utf8'));
              if (j && j.inheritsFrom === name) { inheritedByOther = true; break; }
            } catch {}
          }
          if (inheritedByOther) continue;
          fs.rmSync(baseDir, { recursive: true, force: true });
          log.info('已清理导入残留的临时底座：' + baseDir);
        } catch (e) { log.warn('清理导入残留底座失败：' + baseDir + ' — ' + e.message); }
      }
    }
  } catch {}
}

app.setAppUserModelId('cn.swust.stmcl');

// swustmcl:// 域邀请协议：网页拖拽/点击可把域直接加进启动器
try {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('swustmcl', process.execPath, [path.resolve(process.argv[1])]);
    }
  } else if (app.isPackaged) {
    app.setAsDefaultProtocolClient('swustmcl');
  }
} catch (e) {
  log.warn('域邀请协议注册失败：' + (e && e.message));
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleProtocolUrl(url);
});

app.whenReady().then(async () => {
  // 清理历史版本累积的 icon-<version>.ico，只保留当前版本图标
  try {
    const cleaned = core.updater.cleanupLegacyIcons(path.dirname(process.execPath), app.getVersion());
    if (cleaned && cleaned.removed) log.info(`已清理旧版本图标文件 ${cleaned.removed} 个`);
  } catch {}
  // 应用启动器代理设置（Chromium 会话 + 主进程网络）
  try { applyRuntimeProxy(settingsLib.all()); } catch (e) { log.warn('初始化代理设置失败：' + e.message); }
  // 上次已下载但未确认的更新：启动后直接恢复「确认更新」入口
  try {
    const cached = core.updater.cachedPrepared();
    if (cached) {
      bgUpdate = { status: 'ready', version: cached.version, percent: 100, message: '更新包已下载', asset: null, publishedAt: cached.publishedAt || cached.preparedAt || '' };
      log.info('发现已下载的更新包：v' + cached.version);
    }
  } catch {}
  // 上次未完成导入目录的清理需要扫描游戏目录，延后到窗口显示后再做，避免阻塞启动。
  // 一次性清理旧版按「玩家名」命名的头像缓存（同名账户会互相串皮肤）
  try {
    const flag = path.join(app.getPath('userData'), 'avatar-clean-v3.flag');
    if (!fs.existsSync(flag)) {
      const dir = path.join(app.getPath('userData'), 'avatars');
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.png')) {
          try { fs.unlinkSync(path.join(dir, f)); } catch {}
        }
      }
      fs.writeFileSync(flag, new Date().toISOString(), 'utf8');
      log.info('已清空头像缓存（重新按账户拉取皮肤）');
    }
  } catch {}
  wall.registerHandler();
  // 游戏目录：只有在“当前目录是空的、旧版 %APPDATA%\.minecraft 有内容”时才回退，
  // 绝不强行把已有游戏数据改到空目录，避免升级后版本/存档看起来消失。
  try {
    const APPDATA = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
    const legacy = path.join(APPDATA, '.minecraft');
    const hasContent = (dir) => {
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        if (entries.some((e) => e.name !== 'versions')) return true;
        const versions = path.join(dir, 'versions');
        return fs.existsSync(versions) && fs.readdirSync(versions).length > 0;
      } catch {
        return false;
      }
    };
    const cur = settingsLib.all().mcDir || '';
    if (app.isPackaged && cur && path.resolve(cur) !== path.resolve(legacy)
        && !hasContent(cur) && hasContent(legacy)) {
      settingsLib.save({ mcDir: legacy });
      log.info('游戏目录回退到旧版位置：' + cur + ' → ' + legacy);
    }
    const finalDir = settingsLib.all().mcDir;
    if (finalDir) {
      fs.mkdirSync(path.join(finalDir, 'versions'), { recursive: true });
      fs.mkdirSync(finalDir, { recursive: true });
    }
  } catch (e) {
    log.warn('游戏目录初始化失败：' + e.message);
  }
  // 内置图查重要读 3 张大图并做 SHA-256，不必卡在窗口出现前；窗口首帧后再做。
  setTimeout(migrateBuiltinWallpaperDupes, 6000);
  // 壁纸模式迁移：补默认值；旧 image 视作夜间壁纸
  try {
    const wp0 = settingsLib.all().wallpaper || {};
    // 一次性自愈：早期版本保存壁纸参数时会把 enabled 误写成 false（无自定义图时）
    try {
      const healFlag = path.join(app.getPath('userData'), 'wallpaper-heal.flag');
      const wpH = settingsLib.all().wallpaper || {};
      const noImgs = !wpH.image && !wpH.imageLight && !wpH.dayImage && !wpH.nightImage && !(wpH.images || []).length;
      if (wpH.enabled === false && noImgs && !fs.existsSync(healFlag)) {
        settingsLib.save({ wallpaper: { ...wpH, enabled: true } });
        fs.writeFileSync(healFlag, new Date().toISOString(), 'utf8');
        log.info('壁纸设置自愈：恢复内置默认壁纸显示');
      }
    } catch {}
    if (wp0.mode !== 'daynight' && wp0.mode !== 'slideshow') {
      const next = { ...wp0, mode: 'daynight', intervalMin: wp0.intervalMin || 10, images: Array.isArray(wp0.images) ? wp0.images : [], dayImage: wp0.dayImage || '', nightImage: wp0.nightImage || wp0.image || '' };
      settingsLib.save({ wallpaper: next });
      log.info('壁纸设置迁移：补全壁纸模式与昼夜槽位');
    }
  } catch {}
  // 首次运行：在桌面创建快捷方式（便携版/安装版都适用）
  // 放到窗口首帧之后再扫描桌面/开始菜单，避免阻塞启动。
  setTimeout(() => {
  try {
    if (app.isPackaged) {
      const exe = process.execPath;
      // 清理旧品牌文件（不影响当前 STMCL.exe / Uninstall STMCL.exe）
      for (const legacy of ['SWUSTMCL.exe', 'Uninstall SWUSTMCL.exe']) {
        try { fs.unlinkSync(path.join(path.dirname(exe), legacy)); } catch {}
      }
      const lnk = path.join(app.getPath('desktop'), 'STMCL.lnk');
      // 清理旧品牌 / 指向旧 exe 的历史快捷方式（桌面含子文件夹）
      let removedLegacy = false;
      try {
        const desks = [app.getPath('desktop'), process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : ''].filter(Boolean);
        const walk = (dir, depth) => {
          if (depth < 0) return;
          let ents = [];
          try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
          for (const ent of ents) {
            const p = path.join(dir, ent.name);
            if (ent.isDirectory()) { walk(p, depth - 1); continue; }
            if (!/\.lnk$/i.test(ent.name)) continue;
            let legacy = /SWUSTMCL/i.test(ent.name) || (/星启/.test(ent.name) && /STMCL/i.test(ent.name));
            if (!legacy) {
              try { const sc = shell.readShortcutLink(p); legacy = /\\SWUSTMCL\.exe$/i.test(String((sc && sc.target) || '')); } catch {}
            }
            if (legacy) { try { fs.unlinkSync(p); removedLegacy = true; log.info('已删除旧快捷方式：' + p); } catch {} }
          }
        };
        for (const desk of desks) walk(desk, 3);
      } catch {}
      if (removedLegacy) {
        try { require('child_process').execFile('ie4uinit.exe', ['-show'], { windowsHide: true }, () => {}); } catch {}
      }
      // 开始菜单里的旧快捷方式同样清理
      try {
        const sm = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
        for (const f of fs.readdirSync(sm)) {
          if ((/SWUSTMCL/i.test(f) || (/星启/.test(f) && /STMCL/i.test(f))) && /\.lnk$/i.test(f)) {
            try { fs.unlinkSync(path.join(sm, f)); log.info('已删除旧开始菜单项：' + f); } catch {}
          }
        }
      } catch {}
      const ico = appIconPath();
      // 只维护“属于自己”的快捷方式：已有安装器的快捷方式指向别的有效 exe 时不要覆盖，
      // 否则运行仓库里的打包产物会把用户桌面快捷方式改到测试版。
      const shortcutFlag = path.join(app.getPath('userData'), 'desktop-shortcut.flag');
      let shouldWrite = false;
      try {
        if (!fs.existsSync(lnk)) {
          shouldWrite = !fs.existsSync(shortcutFlag);
        } else {
          const current = shell.readShortcutLink(lnk);
          const target = String((current && current.target) || '');
          shouldWrite = !target || !fs.existsSync(target) || path.resolve(target) === path.resolve(exe);
        }
      } catch {
        shouldWrite = true;
      }
      try {
        if (shouldWrite) {
          shell.writeShortcutLink(lnk, 'create', {
            target: exe,
            cwd: path.dirname(exe),
            description: 'STMCL · Minecraft 启动器',
            icon: fs.existsSync(ico) ? ico : exe,
            iconIndex: 0,
          });
          log.info('已创建桌面快捷方式');
          try { require('child_process').execFile('ie4uinit.exe', ['-show'], { windowsHide: true }, () => {}); } catch {}
        }
        if (!fs.existsSync(shortcutFlag)) fs.writeFileSync(shortcutFlag, new Date().toISOString(), 'utf8');
      } catch (e) { log.warn('创建桌面快捷方式失败：' + e.message); }
    }
  } catch {}
  }, 6000);

  createWindow();
  setTimeout(cleanupStaleImportDirs, 4500);
  setTimeout(() => {
    try {
      core.updater.cleanupStaleUpdates().then((r) => {
        if (!r || !r.removed) return;
        // 旧更新包清理后，后台重算一次存储缓存，避免存储页仍显示清理前的占用
        core.storage.invalidate();
        setTimeout(() => {
          try { core.storage.overview({ force: true }).catch(() => {}); } catch {}
        }, 500);
      }).catch((e) => log.warn('清理旧更新缓存失败：' + e.message));
    } catch {}
  }, 1200);
  // 实例日志超过 30 天自动清理（启动后执行一次，此后每 12 小时检查；可在设置中关闭）
  const runLogCleanup = () => {
    try {
      if (settingsLib.all().autoCleanLogs === false) return;
      core.instancelog.cleanupOldLogs({ days: 30 }).then((r) => {
        if (r && r.removed) log.info(`已自动清理超过 30 天的日志文件 ${r.removed} 个`);
      }).catch(() => {});
    } catch {}
  };
  setTimeout(() => {
    runLogCleanup();
    try {
      const timer = setInterval(runLogCleanup, 12 * 60 * 60 * 1000);
      if (timer.unref) timer.unref();
    } catch {}
  }, 3500);
  const initialInvite = protocolUrlFromArgs(process.argv);
  if (initialInvite) setTimeout(() => handleProtocolUrl(initialInvite), 600);
  startManifestWatch();
  startUpdateWatch();

  // 显卡偏好：开启过后每次启动重新写入（注册表项会被驱动更新/系统清理抹掉）
  if (settingsLib.all().gpuHighPerf) {
    setTimeout(async () => {
      try {
        const javas = await core.java.detect({ mcDirs: gameDirs().map((d) => d.path) });
        if (!javas.length) return log.info('显卡偏好：未检测到 Java 运行时，暂不写入');
        const r = await core.gpu.applyAll(javas.map((j) => j.path), 'high');
        log.info('显卡偏好：写入 ' + r.applied.length + ' 个 javaw，失败 ' + r.failed.length);
      } catch (e) {
        log.warn('显卡偏好写入失败：' + e.message);
      }
    }, 10000);
  }
});

// ---------- 实例目录监听：外部删除/新增版本后自动刷新列表 ----------
let versionWatchers = [];
let versionWatchTimer = null;
function watchVersionDirs() {
  for (const w of versionWatchers) { try { w.close(); } catch {} }
  versionWatchers = [];
  try {
    for (const d of gameDirs()) {
      const vroot = path.join(d.path, 'versions');
      try {
        const w = fs.watch(vroot, { persistent: false }, () => {
          if (versionWatchTimer) clearTimeout(versionWatchTimer);
          versionWatchTimer = setTimeout(() => {
            versionWatchTimer = null;
            try { send('versions:changed'); } catch {}
          }, 400);
        });
        versionWatchers.push(w);
      } catch {}
    }
  } catch {}
}

app.on('window-all-closed', () => {
  // 关闭启动器不结束正在运行的游戏窗口
  app.quit();
});
app.on('before-quit', () => {
  mwState.allowClose = true;
  if (tray) { try { tray.destroy(); } catch {} tray = null; }
});

// ------------------------------------------------------------ 5 分钟版本巡查
async function startManifestWatch() {
  const CHECK_MS = 5 * 60 * 1000;
  let known = settingsLib.all().lastSeenRelease || '';

  const checkOnce = async () => {
    try {
      const manifest = await core.versions.getManifest({ force: true });
      const latest = (manifest && manifest.latest && manifest.latest.release) || '';
      if (!latest) return;
      latestReleaseCache = manifest;
      if (known && latest !== known) {
        log.info(`检测到新的正式版：${latest}`);
        send('manifest:latest', { version: latest, previous: known });
        // 系统通知（可被设置关闭）
        if (settingsLib.all().autoCheck && Notification.isSupported()) {
          const n = new Notification({
            title: 'STMCL',
            body: `Minecraft ${latest} 已发布，点击前往安装`,
            silent: false,
          });
          n.on('click', () => {
            if (win) {
              win.show();
              win.focus();
              send('manifest:latest', { version: latest, previous: known, gotoInstall: true });
            }
          });
          n.show();
        }
      }
      known = latest;
      settingsLib.save({ lastSeenRelease: latest });
    } catch {
      /* 断网时静默，下个周期再试 */
    }
  };

  setTimeout(checkOnce, 4000);
  setInterval(checkOnce, CHECK_MS);
}

// ------------------------------------------------------------ 启动器自更新巡查 + 后台预下载
let bgUpdate = { status: 'idle', version: '', percent: 0, message: '', asset: null };
let bgPreparePromise = null;
let bgUpdateAbort = null;
let updatePromptedThisRun = false; // 每次启动只自动弹一次更新提醒

function updateStatePayload() {
  return {
    status: bgUpdate.status,
    version: bgUpdate.version,
    percent: bgUpdate.percent,
    message: bgUpdate.message,
  };
}

/** 清掉旧版本方案留下的已下载状态（例如 1.2.38 在 0.1.0 上仍显示可更新）。 */
function clearStaleUpdateState() {
  if (bgUpdate.status !== 'ready') return false;
  if (core.updater.isNewerVersion(bgUpdate.version, app.getVersion(), bgUpdate.publishedAt || (bgUpdate.asset && bgUpdate.asset.publishedAt) || '')) return false;
  bgUpdate = { status: 'idle', version: '', percent: 0, message: '', asset: null };
  send('update:state', updateStatePayload());
  return true;
}

/**
 * 后台下载并校验更新包；下载完成后只进入 ready 状态，
 * 真正换装要等用户在顶栏点“确认更新”。
 */
function prepareUpdate(version, asset, notes) {
  if (!asset || !core.updater.isAllowedUpdateUrl(asset.url)) {
    return Promise.reject(new Error('更新地址无效'));
  }
  if (bgUpdate.status === 'ready' && bgUpdate.version === version) {
    return Promise.resolve(updateStatePayload());
  }
  if (bgPreparePromise) return bgPreparePromise;
  bgUpdate = { status: 'downloading', version, percent: 0, message: '准备下载…', asset };
  send('update:state', updateStatePayload());
  const ctl = new AbortController();
  bgUpdateAbort = ctl;
  let task = null;
  task = (async () => {
    try {
      await core.updater.prepare({ ...asset, notes: notes || '' }, (p) => {
        if (p && typeof p.percent === 'number') bgUpdate.percent = p.percent;
        if (p && p.message) bgUpdate.message = p.message;
        send('update:progress', p);
        send('update:state', updateStatePayload());
      }, ctl.signal);
      bgUpdate = { status: 'ready', version, percent: 100, message: '更新包已下载', asset };
      send('update:state', updateStatePayload());
      send('update:ready', { version, asset });
      return updateStatePayload();
    } catch (e) {
      if (ctl.signal.aborted) {
        bgUpdate = { status: 'idle', version: '', percent: 0, message: '', asset: null };
        send('update:state', updateStatePayload());
        throw new Error('已取消更新下载');
      }
      bgUpdate = { status: 'error', version, percent: 0, message: String((e && e.message) || e), asset };
      send('update:state', updateStatePayload());
      throw e;
    } finally {
      if (bgPreparePromise === task) bgPreparePromise = null;
      if (bgUpdateAbort === ctl) bgUpdateAbort = null;
    }
  })();
  bgPreparePromise = task;
  return task;
}

function startUpdateWatch() {
  if (!app.isPackaged || !settingsLib.all().autoUpdateCheck) return;
  const run = async (allowPrompt = false) => {
    try {
      const r = await core.updater.check({ silent: true, channel: settingsLib.all().updateChannel });
      if (!r.available) clearStaleUpdateState();
      if (r.available && r.asset) {
        // 先后台下载更新包，再把可用事件发给渲染层；弹窗首次出现时就能显示真实下载状态
        prepareUpdate(r.version, r.asset, r.notes).catch((e) => {
          log.warn('后台下载更新失败：' + (e && e.message));
        });
        const prompt = Boolean(allowPrompt && !updatePromptedThisRun);
        if (prompt) updatePromptedThisRun = true;
        send('update:available', prompt ? { ...r, prompt: true } : r);
      }
    } catch {}
  };
  const startupCheck = () => {
    // 冷启动较慢时等渲染层就绪再检查，避免首次弹窗事件丢失
    if (!win || win.isDestroyed() || !win.__rendererReady) {
      setTimeout(startupCheck, 300);
      return;
    }
    run(true);
  };
  setTimeout(startupCheck, 5000);
  setInterval(() => run(false), 5 * 60 * 1000);
}

// ================================================================ IPC
function gameDirs() {
  return core.dirs.all(settingsLib.all());
}

function requireIdle(field, label) {
  if (busy[field]) throw new Error(`已有${label}任务在进行，请等待完成`);
}

// 安装/修复串行队列：多次点击不再报「已有安装任务在进行」，而是自动排队
let installTail = Promise.resolve();
function enqueueInstallTask(fn) {
  const p = installTail.then(fn, fn);
  installTail = p.catch(() => {});
  return p;
}
const abortedError = () => { const e = new Error('已取消'); e.aborted = true; return e; };

// ---------- 应用 / 窗口 ----------
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  packaged: app.isPackaged,
  platform: process.platform,
  electron: process.versions.electron,
  node: process.versions.node,
}));

ipcMain.handle('app:state', async () => {
  const s = settingsLib.all();
  return {
    settings: s,
    account: core.account.accountState(),
    authlib: (() => { try { const al = settingsLib.getSecret('authlib'); return al ? { root: al.root, profiles: al.profiles, selected: al.selected } : null; } catch { return null; } })(),
    // 渲染层首屏不使用目录列表；不要在启动关键路径上扫描 C/D/E 盘。
    dirs: [],
    gameRunning: gameProcs.size > 0,
    latestRelease: (latestReleaseCache && latestReleaseCache.latest && latestReleaseCache.latest.release) || '',
    version: app.getVersion(),
    gpuFallback: Boolean(s.gpuFallback),
    sysMemory: require('os').totalmem(),
    cfReady: core.content.hasCfKey(),
    accounts: core.accountstore.read(),
  };
});

ipcMain.on('win:minimize', () => { if (win) win.minimize(); });
ipcMain.on('app:ui-ready', () => {
  if (!win || win.isDestroyed()) return;
  win.__rendererReady = true;
  // 开发截图模式保持隐藏，避免测试窗口弹到用户桌面
  if (!app.isPackaged && (process.env.SMCL_SHOT === '1' || process.argv.includes('--shot'))) return;
  if (win.__paintReady && !win.__shown) {
    win.__shown = true;
    win.show();
  }
});
ipcMain.on('win:maximize', () => {
  if (!win) return;
  if (win.isFullScreen()) {
    win.setFullScreen(false);
  } else if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
});
ipcMain.handle('win:is-maximized', () => Boolean(win && !win.isDestroyed() && (win.isMaximized() || win.isFullScreen())));
ipcMain.on('win:close', () => win && win.close());

// ---------- 设置 ----------
ipcMain.handle('settings:save', (_e, patch) => {
  if (!patch || typeof patch !== 'object') throw new Error('参数无效');
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'mcDir': {
        const p = path.resolve(String(value || ''));
        if (!fs.existsSync(p)) {
          // 目标目录不存在时自动创建（支持选到任意盘符的新路径）
          fs.mkdirSync(p, { recursive: true });
        }
        if (p === path.resolve(String(settingsLib.all().mcDir))) { out.mcDir = p; break; } // 未变化
        // 防呆：不允许指向启动器自身目录/其子目录（会与 userdata 混套）
        if (p === app.getPath('exe') && false) { /* placeholder */ }
        out.mcDir = p;
        settingsLib.ensureGameDir(); // 立即建好 versions/libraries/assets
        log.info('游戏存储位置已更改：' + p);
        break;
      }
      case 'memory': {
        const n = Number(value);
        const totalMB = Math.floor(require('os').totalmem() / 1048576);
        const cap = Math.max(2048, Math.min(65536, Math.floor((totalMB * 0.9) / 512) * 512));
        if (!Number.isFinite(n) || n < 256 || n > cap) {
          throw new Error('内存分配无效：请填 256~' + cap + ' MB（本机物理内存约 ' + Math.round(totalMB / 1024) + ' GB）');
        }
        out.memory = Math.round(n);
        break;
      }
      case 'downloadThreads': {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 1 || n > 32) throw new Error('并发数无效');
        out.downloadThreads = Math.round(n);
        break;
      }
      case 'autoDownloadThreads':
        out.autoDownloadThreads = Boolean(value);
        break;
      case 'downloadSpeedLimitEnabled':
        out.downloadSpeedLimitEnabled = Boolean(value);
        break;
      case 'downloadSpeedLimit': {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0.1 || n > 1024) throw new Error('下载限速无效：请输入 0.1~1024 MB/s');
        out.downloadSpeedLimit = Math.round(n * 10) / 10;
        break;
      }
      case 'onboardingDone':
        out.onboardingDone = Boolean(value);
        break;
      case 'domainOnboardingDone':
        out.domainOnboardingDone = Boolean(value);
        break;
      case 'autoCleanLogs':
        out.autoCleanLogs = value !== false;
        break;
      case 'downloadSource':
        out.downloadSource = ['auto', 'bmcl', 'mojang'].includes(value) ? value : 'auto';
        break;
      case 'theme':
        out.theme = ['dark', 'light', 'oled', 'system'].includes(value) ? value : 'dark';
        break;
      case 'accent':
        out.accent = ['brand', 'wallpaper', 'pink', 'orange', 'green', 'purple', 'cyan', 'red', 'gold', 'mint', 'indigo', 'lime', 'cocoa', 'slate'].includes(value)
          ? value
          : 'brand';
        break;
      case 'liquidGlass':
        out.liquidGlass = Boolean(value);
        break;
      case 'enhanceContrast':
        out.enhanceContrast = Boolean(value);
        break;
      case 'quickSwitch':
        out.quickSwitch = Boolean(value);
        break;
      case 'playerName': {
        const v = String(value || '').trim();
        if (!v || v.length > 32 || /[\\/:*?"<>|]/.test(v)) throw new Error('玩家名无效');
        out.playerName = v;
        break;
      }
      case 'jvmArgs': {
        const v = String(value || '');
        if (v.length > 2000) throw new Error('JVM 参数过长');
        // 只拦截明显危险的前缀，保留用户自由度
        if (/-javaagent:|-agentlib:/i.test(v)) throw new Error('JVM 参数包含不允许的代理注入');
        out.jvmArgs = v;
        break;
      }
      case 'closeAction':
        if (!['ask', 'minimize', 'close'].includes(value)) throw new Error('关闭行为无效');
        out.closeAction = value;
        break;
      case 'autoHideOnGame':
        out.autoHideOnGame = Boolean(value);
        break;
      case 'defaultGameLanguage': {
        const v = String(value || 'follow');
        if (v !== 'follow' && !/^[a-z]{2,3}_[a-z]{2,4}$/i.test(v)) throw new Error('默认游戏语言无效');
        out.defaultGameLanguage = v;
        break;
      }
      case 'maximizeWindow':
        out.maximizeWindow = Boolean(value);
        break;
      case 'autoInstallPrerequisites':
        out.autoInstallPrerequisites = value !== false;
        break;
      case 'resolution': {
        const src = value && typeof value === 'object' ? value : {};
        const w = Math.round(Number(src.width));
        const h = Math.round(Number(src.height));
        if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || w > 7680 || h < 240 || h > 4320) {
          throw new Error('窗口尺寸无效：宽度需为 320~7680，高度需为 240~4320');
        }
        out.resolution = { enabled: src.enabled !== false, width: w, height: h };
        break;
      }
      case 'proxyMode':
        if (!['direct', 'system', 'custom'].includes(value)) throw new Error('代理模式无效');
        out.proxyMode = value;
        break;
      case 'proxyUrl': {
        const v = String(value || '').trim();
        if (v.length > 300) throw new Error('代理地址过长');
        if (v) {
          let u;
          try { u = new URL(v); } catch { throw new Error('代理地址格式无效，例如 http://127.0.0.1:7890'); }
          if (!/^https?:$/.test(u.protocol) || !u.hostname) throw new Error('代理地址仅支持 http:// 或 https://');
        }
        out.proxyUrl = v;
        break;
      }
      case 'proxyUsername': {
        const v = String(value || '').trim();
        if (v.length > 100) throw new Error('代理用户名过长');
        out.proxyUsername = v;
        break;
      }
      case 'proxyPassword': {
        const v = value === null || value === undefined ? '' : String(value);
        if (v.length > 200) throw new Error('代理密码过长');
        settingsLib.setSecret('proxyPassword', v || null);
        out.proxyPasswordSet = Boolean(v);
        break;
      }
      case 'javaPath': {
        const v = String(value || '').trim();
        if (v && !fs.existsSync(v)) throw new Error('Java 路径不存在：' + v);
        out.javaPath = v;
        break;
      }
      case 'removedDirs': {
        out.removedDirs = Array.isArray(value)
          ? [...new Set(value.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 300)
          : [];
        break;
      }
      case 'dirNames': {
        const src = value && typeof value === 'object' ? value : {};
        const names = {};
        for (const [k, v] of Object.entries(src)) {
          if (typeof k !== 'string' || k.length > 400) continue;
          if (typeof v !== 'string' || !v.trim()) continue;
          names[k] = v.trim().slice(0, 40);
        }
        out.dirNames = names;
        break;
      }
      case 'authlibNames': {
        const src = value && typeof value === 'object' ? value : {};
        const names = {};
        for (const [k, v] of Object.entries(src)) {
          if (typeof k !== 'string' || k.length > 300) continue;
          if (typeof v !== 'string') continue;
          names[k] = v.trim().slice(0, 40);
        }
        out.authlibNames = names;
        break;
      }
      case 'wallpaper': {
        const value0 = value || {};
        const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
        const image = wall.exists(value0.image) ? String(value0.image) : '';
        const imageLight = wall.exists(value0.imageLight) ? String(value0.imageLight) : '';
        const dayImage = wall.exists(value0.dayImage) ? String(value0.dayImage) : '';
        const nightImage = wall.exists(value0.nightImage) ? String(value0.nightImage) : '';
        const images = Array.isArray(value0.images) ? value0.images.filter((n) => wall.exists(n)).slice(0, 30) : [];
        out.wallpaper = {
          enabled: Boolean(value0.enabled), // 未设置自定义图时使用内置默认壁纸，同样应视为启用
          mode: value0.mode === 'slideshow' ? 'slideshow' : 'daynight',
          intervalMin: Math.min(120, Math.max(1, num(value0.intervalMin, 10))),
          images,
          dayImage,
          nightImage,
          image,
          imageLight,
          fit: ['cover', 'contain', 'stretch'].includes(value0.fit) ? value0.fit : 'cover',
          mask: ['none', 'soft', 'top', 'bottom', 'vignette'].includes(value0.mask) ? value0.mask : 'soft',
          opacity: Math.min(1, Math.max(0.05, num(value0.opacity, 0.6))),
          blur: Math.min(40, Math.max(0, Math.round(num(value0.blur, 0)))),
          dim: Math.min(0.85, Math.max(0, num(value0.dim, 0.35))),
          ui: Math.min(1, Math.max(0.35, num(value0.ui, 0.78))),
        };
        break;
      }
      case 'saveGroup':
        if (!['folder', 'version', 'time'].includes(value)) throw new Error('存档分组方式无效');
        out.saveGroup = value;
        break;
      case 'cfApiKey': {
        const v = String(value || '').trim();
        if (v.length > 200) throw new Error('API Key 过长');
        out.cfApiKey = v;
        break;
      }
      case 'msClientId': {
        const v = String(value || '').trim();
        if (v && !/^[0-9a-fA-F-]{8,64}$/.test(v)) throw new Error('客户端 ID 格式无效');
        out.msClientId = v;
        break;
      }
      case 'loginMode':
        out.loginMode = value === 'msa' ? 'msa' : 'offline';
        break;
      case 'updateChannel':
        out.updateChannel = value === 'beta' ? 'beta' : 'stable';
        break;
      case 'startView':
        out.startView = ['home', 'versions', 'download', 'account'].includes(value)
          ? value
          : 'home';
        break;
      case 'homeMode':
        out.homeMode = value === 'minimal' ? 'minimal' : 'info';
        break;
      case 'homeMinimalStyle':
        out.homeMinimalStyle = ['classic', 'floating', 'panel'].includes(value) ? value : 'floating';
        break;
      case 'homeMinimalWallpaper':
        out.homeMinimalWallpaper = Boolean(value);
        break;
      case 'downloadCacheDir': {
        const v = String(value || '').trim();
        if (!v) { out.downloadCacheDir = ''; break; }
        const p = path.resolve(v);
        if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
        if (!fs.statSync(p).isDirectory()) throw new Error('下载缓存目录必须是文件夹');
        if (!core.content.isSafeCacheDir(p)) throw new Error('不能把该目录设为下载缓存目录');
        out.downloadCacheDir = p;
        break;
      }
      case 'hiddenNavViews': {
        const allowedNav = new Set(['account', 'versions', 'download']);
        out.hiddenNavViews = Array.isArray(value)
          ? Array.from(new Set(value.map(String).filter((v) => allowedNav.has(v))))
          : [];
        break;
      }
      case 'lastSeenVersion':
        out.lastSeenVersion = String(value || '').slice(0, 32);
        break;
      default:
        out[key] = Boolean(value);
    }
  }
  const next = settingsLib.save(out);
  const netMod = require('./core/net');
  netMod.setDoh(next.doh);
  netMod.setSpeedLimit(speedLimitBytes(next));
  applyRuntimeProxy(next);
  send('settings:changed', next);
  if (patch && patch.autoCleanLogs === true) {
    try { core.instancelog.cleanupOldLogs({ days: 30 }).catch(() => {}); } catch {}
  }
  return next;
});

let networkTestAbort = null;
ipcMain.handle('network:test', async (_e, payload) => {
  const method = payload && payload.method === 'direct' ? 'direct' : 'settings';
  const targets = payload && Array.isArray(payload.targets) ? payload.targets.map(String) : null;
  if (networkTestAbort) { try { networkTestAbort.abort(); } catch {} }
  const ac = new AbortController();
  networkTestAbort = ac;
  try {
    const settings = proxySettingsForNetwork(settingsLib.all());
    const results = await core.nettest.runTests(targets, settings, method, {
      signal: ac.signal,
      onResult: (r) => { try { send('network:test-progress', r); } catch {} },
    });
    return { ok: true, cancelled: ac.signal.aborted, results };
  } catch (e) {
    return { ok: false, cancelled: ac.signal.aborted, error: String((e && e.message) || e), results: [] };
  } finally {
    if (networkTestAbort === ac) networkTestAbort = null;
  }
});
ipcMain.handle('network:testCancel', () => {
  if (!networkTestAbort) return { ok: false };
  try { networkTestAbort.abort(); } catch {}
  return { ok: true };
});

ipcMain.handle('log:dir', async () => {
  const dir = path.join(app.getPath('userData'), 'logs');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  let size = 0;
  let files = 0;
  try {
    const st = await require('./core/storage').walkStats(dir, { maxDepth: 8 });
    size = st.bytes || 0;
    files = st.files || 0;
  } catch {}
  return { dir, size, files };
});

ipcMain.handle('settings:reset', () => {
  try { settingsLib.setSecret('proxyPassword', null); } catch {}
  const next = settingsLib.reset();
  const netMod = require('./core/net');
  netMod.setDoh(next.doh);
  netMod.setSpeedLimit(speedLimitBytes(next));
  applyRuntimeProxy(next);
  invalidateInstalledPacksCache();
  send('settings:changed', next);
  log.info('已重置所有启动器设置');
  return next;
});

// ---------- 游戏目录 ----------
ipcMain.handle('dirs:list', async () => {
  const s = settingsLib.all();
  const dirs = gameDirs();
  const extraNorm = new Set((s.extraDirs || []).map((x) => core.dirs.norm(x)));
  const protectedKinds = new Set(['primary', 'official', 'PCL', 'HMCL', 'BakaXL']);
  return dirs.map((d) => ({
    ...d,
    instances: core.versions.listInstalled([d]).length,
    removable: extraNorm.has(core.dirs.norm(d.path)) && !protectedKinds.has(d.kind),
  }));
});

ipcMain.handle('dirs:add', async () => {
  const r = await dialog.showOpenDialog(win, { title: '选择 .minecraft 或实例根目录', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  const p = path.resolve(r.filePaths[0]);
  const s = settingsLib.all();
  const pNorm = core.dirs.norm(p);
  if (gameDirs().some((d) => core.dirs.norm(d.path) === pNorm)) {
    return { ok: true, already: true, added: p, dirs: gameDirs(), settings: s };
  }
  const extra = Array.from(new Set([...(s.extraDirs || []), p]));
  const removedDirs = (s.removedDirs || []).filter((x) => core.dirs.norm(x) !== pNorm);
  const next = settingsLib.save({ extraDirs: extra, removedDirs });
  invalidateInstalledPacksCache();
  send('settings:changed', next);
  return { ok: true, added: p, dirs: gameDirs(), settings: next };
});

ipcMain.handle('dirs:remove', (_e, payload) => {
  const targetRaw = String((payload && payload.path) || '').trim();
  if (!targetRaw) throw new Error('缺少要移除的目录');
  const target = path.resolve(targetRaw);
  const targetNorm = core.dirs.norm(target);
  const s = settingsLib.all();
  const inExtra = (s.extraDirs || []).some((x) => core.dirs.norm(x) === targetNorm);
  if (!inExtra) throw new Error('只能移除通过「添加与导入」添加的目录');
  const current = core.dirs.all(s).find((d) => core.dirs.norm(d.path) === targetNorm);
  const protectedKinds = new Set(['primary', 'official', 'PCL', 'HMCL', 'BakaXL']);
  if (current && protectedKinds.has(current.kind)) throw new Error('默认目录不能移除');
  const extraDirs = (s.extraDirs || []).filter((x) => core.dirs.norm(x) !== targetNorm);
  const removedDirs = Array.from(new Set([...(s.removedDirs || []), target]));
  const dirNames = { ...(s.dirNames || {}) };
  for (const key of Object.keys(dirNames)) {
    if (core.dirs.norm(key) === targetNorm) delete dirNames[key];
  }
  const next = settingsLib.save({ extraDirs, removedDirs, dirNames });
  invalidateInstalledPacksCache();
  send('settings:changed', next);
  log.info('已从实例列表移除目录：' + target);
  return { ok: true, dirs: gameDirs(), settings: next };
});

// ---------- Java ----------
ipcMain.handle('java:detect', async () => {
  const dirs = gameDirs();
  const s = settingsLib.all();
  const list = await core.java.detect({
    mcDirs: dirs.map((d) => d.path),
    extraDirs: s.extraDirs || [],
    preferred: s.javaPath,
  });
  return list;
});

ipcMain.handle('java:install', async (_e, payload = {}) => {
  const vendor = payload && payload.vendor === 'mojang' ? 'mojang' : 'adoptium';
  const kind = vendor === 'mojang' ? 'jre' : (payload && payload.kind === 'jdk' ? 'jdk' : 'jre');
  const major = Number(payload && payload.major);
  if (!Number.isInteger(major) || major < 8 || major > 30) throw new Error('Java 版本无效');
  try {
    const r = await core.javainstall.installJava({
      vendor,
      major,
      kind,
      onProgress: (p) => send('java:progress', { ...p, vendor, major, kind }),
    });
    return { ok: true, ...r };
  } catch (e) {
    send('java:progress', { stage: 'failed', message: String((e && e.message) || e), percent: 0, vendor, major, kind });
    throw e;
  }
});

// ---------- 版本清单 / 已安装 ----------
ipcMain.handle('versions:manifest', async (_e, opts = {}) => {
  const manifest = await core.versions.getManifest({ force: Boolean(opts.force) });
  const type = String(opts.type || 'release');
  let list = manifest.versions || [];
  if (type === 'old') list = list.filter((v) => v.type === 'old_beta' || v.type === 'old_alpha');
  else if (type !== 'all') list = list.filter((v) => v.type === type);
  return {
    latest: manifest.latest || {},
    source: manifest.__source || '',
    versions: list.slice(0, 2000).map((v) => ({ id: v.id, type: v.type, releaseTime: v.releaseTime, url: v.url })),
  };
});

ipcMain.handle('versions:installed', async () => {
  const list = core.versions.listInstalled(gameDirs());
  return list;
});

let sizesRunning = false;
ipcMain.handle('versions:sizes', async () => {
  // 后台补齐体积：串行 + 异步遍历（不阻塞主进程），进行中跳过重复请求
  if (sizesRunning) return true;
  sizesRunning = true;
  try {
    const list = core.versions.listInstalled(gameDirs());
    for (const v of list) {
      try {
        const size = await core.versions.dirSize(v.instDir || path.join(v.dir, 'versions', v.id));
        send('versions:size', { dir: v.dir, id: v.id, size });
      } catch {} // 单个实例失败不能中断整轮推送
      await new Promise((r) => setTimeout(r, 30)); // 给其它 IPC 让路
    }
  } finally {
    sizesRunning = false;
  }
  return true;
});

ipcMain.handle('version:command', (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const built = core.launch.build(id, { sourceDir: dir });
  return built.command;
});

ipcMain.handle('version:exportCommand', async (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  let built;
  try {
    built = core.launch.build(id, { sourceDir: dir });
  } catch (e) {
    throw new Error('生成启动命令失败：' + String((e && e.message) || e));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeId = String(id).replace(/[<>:"/\\|?*]/g, '_').slice(0, 60) || 'instance';
  const save = await dialog.showSaveDialog(win, {
    title: '导出启动脚本',
    defaultPath: path.join(app.getPath('desktop'), `${safeId}-启动脚本-${stamp}.bat`),
    filters: [{ name: 'Windows 批处理脚本', extensions: ['bat', 'cmd'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };
  const quote = (v) => {
    const s = String(v === null || v === undefined ? '' : v).replace(/[\r\n]/g, ' ');
    if (!s) return '""';
    if (!/[\s"&|<>^()%!]/.test(s)) return s;
    return '"' + s.replace(/"/g, '\\"') + '"';
  };
  const line = [quote(built.java), ...(built.args || []).map(quote)].join(' ');
  const content = [
    '@echo off',
    'chcp 65001 >nul',
    'cd /d ' + quote(built.cwd || dir),
    line,
    'echo.',
    'pause',
    '',
  ].join('\r\n');
  try {
    fs.writeFileSync(save.filePath, content, 'utf8');
    log.info(`启动脚本已导出：${id} → ${save.filePath}`);
    return { ok: true, file: save.filePath };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipcMain.handle('version:delete', async (_e, payload) => {
  invalidateInstalledPacksCache();
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || '');
  if (!dir) throw new Error('缺少游戏目录');
  const instDir = core.versions.instanceDir(dir, id);
  if (!fs.existsSync(instDir)) {
    // 已被删除（例如上一次其实成功但回报失败）：清掉历史记录并让列表刷新
    try { core.history.remove(id, dir); } catch {}
    return { ok: true, alreadyGone: true };
  }
  try {
    // Electron 的 shell.trashItem 成功时 resolve(undefined)，失败才抛异常
    await shell.trashItem(instDir);
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/ENOENT|找不到|does not exist/i.test(msg)) return { ok: true, alreadyGone: true };
    throw new Error('移入回收站失败：文件可能被游戏、杀毒软件或资源管理器占用，关闭后重试');
  }
  try { core.history.remove(id, dir); } catch {}
  log.info('实例已移入回收站：' + id);
  return { ok: true };
});

// ---------- 安装 ----------
/**
 * 新建实例后检查所需 Java 版本；若开启「自动下载可用版本 Java 运行时」且本机没有兼容运行时，
 * 自动下载 Adoptium JRE 到游戏目录 runtime 文件夹。失败不阻塞实例创建。
 */
async function autoEnsureJavaForInstance(mcDir, id, { onProgress, signal } = {}) {
  const s = settingsLib.all();
  if (s.autoDownloadJava === false) return { ok: true, skipped: true };
  let meta;
  try {
    meta = core.versions.loadVersionJson(mcDir, id);
  } catch (e) {
    log.warn(`检查实例 ${id} 的 Java 需求失败：${e.message}`);
    return { ok: true, skipped: true };
  }
  const metaJava = (meta && meta.javaVersion) || {};
  const compatible = Array.isArray(metaJava.compatibleMajors)
    ? [...new Set(metaJava.compatibleMajors.map(Number).filter((n) => Number.isFinite(n) && n >= 8))].sort((a, b) => a - b)
    : [];
  const major = Math.max(Number(metaJava.majorVersion) || 8, compatible.length ? compatible[0] : 0);
  const report = (p) => { if (onProgress) onProgress(p); };
  try {
    const javas = await core.java.detect({ mcDirs: gameDirs().map((d) => d.path), preferred: s.javaPath || '' });
    const picked = core.java.pick(javas, major, compatible);
    if (picked) return { ok: true, existing: true, major, path: picked.path };
    log.info(`未找到兼容的 Java ${major}（实例 ${id}），自动下载运行时…`);
    report({ stage: 'java', message: `未找到 Java ${major}，正在自动下载运行时…`, percent: 0 });
    const exe = await core.javainstall.ensureJava(major, (p) => {
      report({ stage: 'java', message: p.message || `下载 Java ${major} 运行时…`, percent: p.percent != null ? p.percent : 0 });
    }, { signal });
    if (!exe) throw new Error('未找到下载后的 javaw.exe');
    log.info(`Java ${major} 运行时已自动安装：${exe}`);
    report({ stage: 'done', message: `Java ${major} 运行时已自动安装`, percent: 100 });
    return { ok: true, existing: false, major, path: exe };
  } catch (e) {
    if (e && e.aborted) throw e;
    const msg = String((e && e.message) || e);
    log.warn(`新建实例 ${id} 自动下载 Java ${major} 失败（不阻塞创建）：${msg}`);
    report({ stage: 'done', message: `实例已创建，Java ${major} 自动下载失败，可稍后在设置中手动下载`, percent: 100 });
    return { ok: false, major, error: msg };
  }
}

ipcMain.handle('install:start', async (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const url = String((payload && payload.url) || '');
  if (!core.safe.isHttpUrl(url)) throw new Error('版本元数据地址无效');
  const key = 'install:' + id;
  const versionDir = path.join(settingsLib.all().mcDir, 'versions', id);
  const existedBefore = fs.existsSync(versionDir);
  const ctl = startTask(key);
  const report = (p) => send('install:progress', { id, cancelKey: key, ...p });
  report({ stage: 'queued', message: '排队中…', percent: 0 });
  try {
    return await enqueueInstallTask(async () => {
      if (ctl.signal.aborted) throw abortedError();
      busy.install = id;
      const source = settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang';
      try {
        const r = await core.install.install(id, { url }, source, report, { signal: ctl.signal });
        if (!r || r.ok === false) return r;
        const java = await autoEnsureJavaForInstance(settingsLib.ensureGameDir(), (r && r.id) || id, {
          onProgress: report,
          signal: ctl.signal,
        });
        return { ...r, java };
      } finally {
        busy.install = null;
      }
    });
  } catch (e) {
    // 取消新安装：删除本次新建的版本目录，避免留下 26.3 这类空底座
    if (e && e.aborted && !existedBefore) {
      try { fs.rmSync(versionDir, { recursive: true, force: true }); } catch {}
    }
    report({ stage: e && e.aborted ? 'cancelled' : 'failed', message: String((e && e.message) || e), percent: 100 });
    throw e;
  } finally {
    endTask(key, ctl);
  }
});

// ---------- 修复 ----------
ipcMain.handle('game:repair', async (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const key = 'repair:' + id;
  const ctl = startTask(key);
  const report = (p) => send('install:progress', { id, cancelKey: key, stage: 'repair', ...p });
  try {
    return await enqueueInstallTask(async () => {
      if (ctl.signal.aborted) throw abortedError();
      busy.install = `repair:${id}`;
      try {
        report({ message: '正在体检…', percent: 5 });
        const c = core.repair.check(dir, id);
        const mod = core.repair.modCheck(dir, id);
        if (c.ok && !mod.missing.length) {
          report({ stage: 'done', message: '依赖完整，无需修复', percent: 100 });
          return { ok: true, fixed: 0, remaining: [] };
        }
        const missingCount = c.missing.length + mod.missing.length;
        report({ message: `发现 ${missingCount} 个缺失/损坏文件或前置模组`, percent: 15 });
        const r = await core.repair.fix(dir, id, (p) => report({ message: p.message || `补全文件 ${p.done}/${p.total}`, percent: 15 + Math.round((p.done / Math.max(1, p.total)) * 85) }), undefined, { signal: ctl.signal });
        report({ stage: 'done', message: r.remaining.length ? `仍有 ${r.remaining.length} 个未补齐` : '修复完成', percent: 100 });
        return { ok: r.remaining.length === 0, fixed: r.fixed, remaining: r.remaining };
      } finally {
        busy.install = null;
      }
    });
  } catch (e) {
    report({ stage: e && e.aborted ? 'cancelled' : 'failed', message: String((e && e.message) || e), percent: 100 });
    throw e;
  } finally {
    endTask(key, ctl);
  }
});

// ---------- 启动 ----------
/** 解析默认游戏语言：follow = 跟随启动器界面语言（简体中文） */
function resolveDefaultGameLanguage(s) {
  const v = String((s && s.defaultGameLanguage) || 'follow');
  if (v === 'follow' || !v) return 'zh_cn';
  return /^[a-z]{2,3}_[a-z]{2,4}$/i.test(v) ? v : 'zh_cn';
}

/** 仅在新实例（尚无 lang 设置）时写入默认游戏语言；已有存档保留游戏内语言。 */
function ensureGameLanguage(gameDir, language) {
  try {
    const f = path.join(gameDir, 'options.txt');
    let text = '';
    let exists = true;
    try { text = fs.readFileSync(f, 'utf8'); } catch { exists = false; }
    if (exists) {
      const m = text.match(/^lang:(.+)$/m);
      if (m && String(m[1]).trim()) return; // 已有明确语言，保留游戏内设置
      const next = (text ? text.replace(/\r?\n?$/, '\n') : '') + 'lang:' + language + '\n';
      fs.writeFileSync(f, next, 'utf8');
      return;
    }
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(f, 'lang:' + language + '\n', 'utf8');
  } catch {}
}

/** 游戏窗口出现后拉到前台：只激活本次启动的 PID，绝不能抢其它实例的窗口。 */
function focusGameWindow(pid, tries = 12, maximize = false) {
  const cp = require('child_process');
  const target = Math.max(0, Number(pid) || 0);
  if (!target) return;
  const maximizePart = maximize
    ? "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class SmclWin { [DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr h, int n); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); }' -ErrorAction SilentlyContinue; [SmclWin]::ShowWindowAsync($p.MainWindowHandle, 3) | Out-Null; [SmclWin]::SetForegroundWindow($p.MainWindowHandle) | Out-Null; "
    : '';
  const script = "$p = Get-Process -Id " + target + " -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { " + maximizePart + "(New-Object -ComObject WScript.Shell).AppActivate($p.Id) | Out-Null; Write-Output 'ok' } else { Write-Output 'no' }";
  let n = 0;
  const tick = () => {
    n += 1;
    cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 }, (_err, stdout) => {
      if (String(stdout || '').includes('ok') && win && !win.isDestroyed() && !win.isMinimized()) {
        setTimeout(() => { try { win.minimize(); } catch {} }, 400);
      }
    });
    if (n < tries) setTimeout(tick, 1500);
  };
  setTimeout(tick, 1200);
}

ipcMain.handle('game:launch', async (_e, payload) => {
  const ctl = startTask('launch');
  try {
    return await launchGame(payload, ctl.signal);
  } finally {
    endTask('launch', ctl);
  }
});

async function launchGame(payload, signal) {
  if (signal && signal.aborted) throw abortedError();
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || '');
  const joinServer = payload && payload.server && payload.server.host ? { host: String(payload.server.host), port: Number(payload.server.port) || 25565 } : null;
  // 允许多开：不同实例、甚至同一实例都可以再启动一个窗口
  const s = settingsLib.all();
  const launchDomain = activeSiteDomain();
  const launchDomainRoot = activeDomainRoot();
  if (launchDomain) {
    const al = settingsLib.getSecret('authlib');
    if (!launchDomainRoot || !al || !al.selected || normalizeDomainRoot(al.root) !== launchDomainRoot) {
      throw new Error('当前处于「' + (launchDomain.name || '站点域') + '」，请先在账户页登录该域对应的皮肤站账号再启动游戏');
    }
  }
  const meta = core.versions.loadVersionJson(dir, id);
  // 兼容修复：ExtendedAE 1.4.17 + assembler_matrix_max_size=16 会导致配置事件失败
  try {
    await core.domainpacks.applyPackCompat(core.versions.instanceDir(dir || settingsLib.ensureGameDir(), id));
  } catch (e) {
    log.warn('应用整合包兼容修复失败（不阻塞启动）：' + (e && e.message ? e.message : e));
  }
  let packMinJava = 0;
  try {
    const marker = core.domainpacks.readMarker(core.versions.instanceDir(dir || settingsLib.ensureGameDir(), id));
    const active = core.domainpacks.markerPacks(marker).find((entry) => entry.packId === marker.activePackId);
    packMinJava = Number(active && active.minJava) || 0;
  } catch {}

  // 启动前体检：库/资源缺失会自动补全（否则 Fabric 等加载器会 ClassNotFoundException）
  try {
    const pre = core.repair.check(dir, id);
    const mod = core.repair.modCheck(dir, id);
    if (!pre.ok || mod.missing.length) {
      log.info(`启动前体检：缺 ${pre.missing.length} 个文件、${mod.missing.length} 个模组前置，自动补全…`);
      send('install:progress', { id, stage: 'preflight', cancelKey: 'launch', message: mod.missing.length ? '正在补齐 Fabric API…' : '启动前补全缺失依赖…', percent: 1 });
      await core.repair.fix(dir, id, (p) => {
        const pct = Math.max(1, Math.min(99, Math.round((p.done / Math.max(1, p.total)) * 100)));
        send('install:progress', { id, stage: 'preflight', cancelKey: 'launch', message: p.message || `补全依赖 ${p.done}/${p.total}`, percent: pct });
      }, s.downloadSource === 'mojang' ? 'mojang' : 'bmcl', { signal });
      const after = core.repair.check(dir, id);
      const modAfter = core.repair.modCheck(dir, id);
      if (!after.ok || modAfter.missing.length) {
        const extra = modAfter.missing.length ? '，仍缺 Fabric API' : '';
        throw new Error(`实例依赖不完整（仍缺 ${after.missing.length} 个文件${extra}），自动补全未成功——请到「版本管理 → 体检」检查网络后重试`);
      }
      send('install:progress', { id, stage: 'done', message: '依赖已补全', percent: 100 });
    }
  } catch (e) {
    if (e && e.aborted) throw new Error('已取消启动');
    if (String(e.message).includes('实例依赖不完整')) throw e;
    log.warn('启动前体检失败（不阻塞启动）：' + e.message);
  }

  // Java：按版本要求自动挑选（支持版本元数据声明多个兼容 Java 主版本，如 GTNH 17/21/25/26）
  let javaPath = s.javaPath;
  const metaJava = meta.javaVersion || {};
  const compatibleMajors = Array.isArray(metaJava.compatibleMajors)
    ? metaJava.compatibleMajors.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const minJava = Math.max(Number(metaJava.majorVersion) || 8, packMinJava, compatibleMajors.length ? Math.min(...compatibleMajors) : 0);
  if (javaPath && (packMinJava || compatibleMajors.length)) {
    const info = await core.java.runJavaVersion(javaPath).catch(() => null);
    if (!info || info.major < minJava) {
      throw new Error(`该整合包要求 Java ${minJava}+，当前指定的 Java 版本过低，请到实例设置或「设置 → Java」更换`);
    }
  }
  if (!javaPath) {
    const javas = await core.java.detect({ mcDirs: gameDirs().map((d) => d.path), preferred: '' });
    const required = Math.max((meta.javaVersion && meta.javaVersion.majorVersion) || 8, packMinJava);
    const picked = core.java.pick(javas, required, compatibleMajors);
    if (!picked) {
      // 自动下载缺失的 Java 运行时（清华 Adoptium 镜像优先，任务卡可见）
      if (settingsLib.all().autoDownloadJava !== false) {
        log.info(`未找到 Java ${required}，自动下载运行时…`);
        send('java:progress', { stage: 'download', message: `下载 Java ${required} 运行时…`, percent: 0 });
        const exe = await core.javainstall.ensureJava(required, (p) => send('java:progress', { ...p, major: required }));
        javaPath = exe;
        log.info(`Java ${required} 就绪：${exe}`);
      } else {
        throw new Error(`未找到 Java ${required}。请在「设置 → Java」里确认检测结果或手动指定路径（也可开启「自动下载缺失 Java」）。`);
      }
    } else {
      javaPath = picked.path;
    }
  }
  if (signal && signal.aborted) throw abortedError();

  // Forge 客户端库补全：从服务端导出的整合包可能缺少安装器本地生成的三个库
  try {
    const forgeRoot = dir || settingsLib.ensureGameDir();
    const forgeMiss = core.loaders.missingForgeClient(forgeRoot, meta);
    if (forgeMiss) {
      log.info(`启动前检测到 Forge ${forgeMiss.loaderVersion} 客户端库缺失，正在补全…`);
      send('install:progress', {
        id, stage: 'preflight', cancelKey: 'launch',
        message: `正在生成 Forge ${forgeMiss.loaderVersion} 客户端库…`, percent: 1,
      });
      await core.loaders.ensureForgeClient(
        meta, forgeRoot, s.downloadSource === 'bmcl' ? 'bmcl' : 'mojang',
        (p) => {
          send('install:progress', {
            id, stage: 'preflight', cancelKey: 'launch',
            message: p.message || '正在补全 Forge 客户端库…',
            percent: Math.max(1, Math.min(99, Math.round(p.percent || 0))),
          });
        },
        { signal, javaPath },
      );
      log.info('Forge 客户端库补全完成');
    }
  } catch (e) {
    if (e && e.aborted) throw new Error('已取消启动');
    throw new Error('Forge 客户端库补全失败：' + ((e && e.message) || e));
  }
  if (signal && signal.aborted) throw abortedError();

  // 账号：正版续期 / 皮肤站注入
  let account = null;
  let authlibJar = '';
  if (!launchDomainRoot && s.loginMode === 'msa') {
    account = await core.account.ensureFreshToken();
  } else if (launchDomainRoot || s.loginMode === 'authlib') {
    let al = settingsLib.getSecret('authlib');
    if (!al || !al.selected || !al.accessToken) {
      throw new Error('皮肤站账号未登录或未选择角色，请到账号管理重新登录');
    }
    // 皮肤站令牌可能已经过期；每次启动前 refresh 一次，避免进服时提示无效会话。
    try {
      const refreshed = await core.authlib.selectProfile(
        al.root, al.accessToken, al.selected.id, al.clientToken,
      );
      if (refreshed && refreshed.accessToken) {
        al = {
          ...al,
          accessToken: refreshed.accessToken,
          clientToken: refreshed.clientToken || al.clientToken,
          selected: refreshed.selected || al.selected,
        };
        settingsLib.setSecret('authlib', al);
      }
    } catch (e) {
      throw new Error('皮肤站登录已失效，请重新登录后再启动：'
        + String((e && e.message) || e).replace(/^选择角色失败：?\s*/, ''));
    }
    authlibJar = await core.authlib.ensureInjector();
    account = {
      mode: 'authlib',
      accessToken: al.accessToken,
      name: al.selected.name,
      uuid: al.selected.id,
      root: al.root,
    };
  }

  if (signal && signal.aborted) throw abortedError();

  // 内存：实例可单独选择 跟随全局 / 自动配置 / 自定义；启动前优化也可按实例覆盖
  let launchModCount = 0;
  const instDirMem = core.versions.instanceDir(dir || settingsLib.ensureGameDir(), id);
  try {
    const countMods = (d) => {
      try {
        return fs.readdirSync(d).filter((f) => /\.jar$/i.test(f)).length;
      } catch {
        return 0;
      }
    };
    launchModCount = countMods(path.join(instDirMem, 'mods'));
    if (!launchModCount) launchModCount = countMods(path.join(dir, 'mods'));
  } catch {}
  const instMemCfg = core.instances.getSettings(instDirMem);
  const instMemMode = ['global', 'auto', 'custom'].includes(instMemCfg.memoryMode)
    ? instMemCfg.memoryMode
    : (Number(instMemCfg.memory) > 0 ? 'custom' : 'global');
  let memoryMB;
  if (instMemMode === 'auto') memoryMB = core.memory.autoMemoryFromUsage(launchModCount);
  else if (instMemMode === 'custom') memoryMB = Math.max(256, Math.round(Number(instMemCfg.memory) || 4096));
  else memoryMB = s.autoMemory ? core.memory.autoMemoryFromUsage(launchModCount) : s.memory;
  const memoryModeDesc = instMemMode === 'auto' ? '，实例自动配置' : instMemMode === 'custom' ? '，实例自定义' : (s.autoMemory ? '，自动分配' : '');
  const optimizeBeforeLaunch = instMemCfg.memoryOptimize === 'on'
    ? true
    : instMemCfg.memoryOptimize === 'off'
      ? false
      : s.autoFreeMemory !== false;
  // 启动前自动优化内存（整理工作集/缓存/待机内存，失败不阻塞启动；取消时立即结束 PowerShell）
  if (optimizeBeforeLaunch) {
    try {
      log.info('启动前内存优化：整理中…');
      const fr = await core.memory.freeWorkingSets({
        timeoutMs: 25000,
        signal,
        tmpDir: app.getPath('userData'),
        onProgress: (p) => send('memory:optimize-progress', { ...p, source: 'launch' }),
      });
      if (fr && fr.ok) {
        const freedText = fr.freed > 0 ? `，释放约 ${fr.freed >= 1073741824 ? (fr.freed / 1073741824).toFixed(2) + ' GB' : (fr.freed / 1048576).toFixed(1) + ' MB'}` : '';
        log.info('启动前内存优化完成：整理 ' + fr.processes + ' / ' + (fr.total || fr.processes) + ' 个进程工作集' + freedText);
      } else {
        log.warn('启动前内存优化未完成（' + ((fr && fr.error) || '超时') + '），继续启动');
      }
    } catch (e) {
      log.warn('启动前内存优化失败：' + e.message + '，继续启动');
    }
  }
  if (signal && signal.aborted) throw abortedError();
  const resCfg = s.resolution || {};
  const launchResolution = {
    enabled: !s.fullscreen,
    width: Math.max(320, Math.min(7680, Math.round(Number(resCfg.width) || 854))),
    height: Math.max(240, Math.min(4320, Math.round(Number(resCfg.height) || 480))),
  };
  const options = {
    sourceDir: dir,
    memory: memoryMB,
    authlibJar,
    playerName: s.playerName,
    javaPath,
    account,
    jvmArgs: s.jvmArgs,
    fullscreen: Boolean(s.fullscreen),
    resolution: launchResolution,
    ...(joinServer ? { server: joinServer } : {}),
  };

  log.info(`启动游戏：${id}（隔离=${(core.versions.ymclLayout(dir) || core.dirs.isIsolatedInstance(core.versions.instanceDir(dir, id))) ? '是' : '否'}，内存 ${memoryMB}M${memoryModeDesc}）`);

  // 启动前确保中文（MC 只在启动时读 options.txt）
  // 注意：gameDir 可能因「默认版本隔离」或实例设置而指向 versions/<id>，不能只看目录特征
  try {
    const instDir0 = core.versions.instanceDir(dir, id);
    let isolated0 = Boolean(core.versions.ymclLayout(dir)) || core.dirs.isIsolatedInstance(instDir0);
    if (!isolated0) {
      const cfg0 = core.instances.mergedLaunchOptions(instDir0, {});
      if (cfg0.isolate === true) isolated0 = true;
      else if (cfg0.isolate === false) isolated0 = false;
      else if (settingsLib.all().isolateByDefault) isolated0 = true;
    }
    ensureGameLanguage(isolated0 ? instDir0 : dir, resolveDefaultGameLanguage(s));
  } catch {}

  if (signal && signal.aborted) throw abortedError();
  const sessionId = id + '#' + Date.now();
  const sessionStart = Date.now();
  // 日志按「实际启动实例目录」分文件，不同目录同名实例也不会共用
  const logInstanceDir = core.versions.instanceDir(dir || settingsLib.ensureGameDir(), id);
  core.instancelog.append(logInstanceDir, `[启动器] 启动游戏：${id}（内存 ${memoryMB}M${memoryModeDesc.replace('，', ' · ')}）`);
  let processErrorNotified = false;
  let sessionRec = null;
  const proc = core.launch.launch(id, options, {
    onLog: (line, isErr) => {
      log.game(line, isErr);
      core.instancelog.append(logInstanceDir, line);
    },
    onExit: (code, exitSignal) => {
      log.info(`游戏进程退出：${id}，退出码 ${code}${exitSignal ? '，信号 ' + exitSignal : ''}`);
      core.instancelog.append(logInstanceDir, `[启动器] 游戏进程退出，退出码 ${code}${exitSignal ? '，信号 ' + exitSignal : ''}`);
      core.history.record({ id, dir, start: sessionStart, end: Date.now() });
      gameProcs.delete(sessionId);
      send('game:exit', {
        id, pid: proc.pid || 0, code, signal: exitSignal || '', dir,
        manual: Boolean(sessionRec && sessionRec.killed),
        errorNotified: processErrorNotified,
        running: gameProcs.size,
      });
      if (autoHiddenForGame && gameProcs.size === 0) showMainWindow();
    },
    onError: (err) => {
      processErrorNotified = true;
      log.error(`游戏进程错误（${id}）：${err.message}`);
      core.instancelog.append(logInstanceDir, `[启动器] 游戏进程错误：${err.message}`);
      gameProcs.delete(sessionId);
      send('game:error', {
        message: err.message, id, pid: proc.pid || 0, dir,
        manual: Boolean(sessionRec && sessionRec.killed),
        running: gameProcs.size,
      });
      if (autoHiddenForGame && gameProcs.size === 0) showMainWindow();
    },
  });
  sessionRec = { id, dir, start: sessionStart, proc, killed: false };
  gameProcs.set(sessionId, sessionRec);

  // 取消可能发生在下载/补全/Java 检测阶段；进程刚创建后也要立即撤销。
  if (signal && signal.aborted) {
    sessionRec.killed = true;
    try { proc.child.kill(); } catch {}
    gameProcs.delete(sessionId);
    throw abortedError();
  }

  send('game:started', { id, pid: proc.pid, gameDir: proc.gameDir, isolated: proc.isolated, running: gameProcs.size });
  if (settingsLib.all().autoHideOnGame && win && !win.isDestroyed()) {
    try { win.hide(); win.setSkipTaskbar(true); autoHiddenForGame = true; } catch {}
  }
  try { focusGameWindow(proc.pid, 12, Boolean(s.maximizeWindow)); } catch {}
  return { ok: true, pid: proc.pid, isolated: proc.isolated };
}

ipcMain.handle('game:kill', async (_e, payload) => {
  const wantPid = Number(payload && payload.pid) || 0;
  if (!gameProcs.size) return { ok: false };
  let killed = 0;
  for (const [sid, rec] of gameProcs.entries()) {
    if (wantPid && rec.proc.pid !== wantPid) continue;
    try { rec.killed = true; rec.proc.child.kill(); killed += 1; gameProcs.delete(sid); } catch {}
  }
  if (autoHiddenForGame && gameProcs.size === 0) showMainWindow();
  return { ok: killed > 0, killed };
});

// ---------- 存档 ----------
ipcMain.handle('saves:list', async () => {
  const dirs = gameDirs();
  const result = await core.saves.scan(dirs, (done, total) => send('saves:progress', { done, total }));
  return result;
});

ipcMain.handle('saves:reveal', async (_e, payload) => {
  const p = String((payload && payload.path) || '');
  const st = fs.statSync(p); // 不存在会抛错
  if (!st.isDirectory()) throw new Error('路径无效');
  shell.openPath(p);
  return true;
});

async function trashItemRetry(target) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // Electron 的 shell.trashItem 成功时 resolve(undefined)，失败才抛异常
      await shell.trashItem(target);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  const detail = String((lastErr && lastErr.message) || '').trim();
  throw new Error('移入回收站失败——文件可能被占用，请关闭相关程序后重试' + (detail ? '（' + detail + '）' : ''));
}

ipcMain.handle('saves:trash', async (_e, payload) => {
  const p = String((payload && payload.path) || '');
  const st = fs.statSync(p);
  if (!st.isDirectory()) throw new Error('路径无效');
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '移至回收站',
    message: '确定把这个存档移至回收站吗？',
    detail: p,
    buttons: ['移入回收站', '取消'],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return { ok: false };
  await trashItemRetry(p);
  log.info(`存档已移入回收站：${path.basename(p)}`);
  return { ok: true };
});

// ---------- 加载器 ----------
ipcMain.handle('loader:list', async (_e, payload) => {
  const loader = String((payload && payload.loader) || '');
  const mc = core.safe.assertVersionId(String((payload && payload.mc) || ''), '游戏版本');
  return core.loaders.listLoaderVersions(loader, mc);
});

ipcMain.handle('loader:install', async (_e, payload) => {
  const loader = String((payload && payload.loader) || '');
  const mc = core.safe.assertVersionId(String((payload && payload.mc) || ''), '游戏版本');
  const loaderVersion = String((payload && payload.loaderVersion) || '');
  const instanceId = payload && payload.instanceId ? core.safe.assertVersionId(String(payload.instanceId)) : '';
  const key = 'loader:' + (instanceId || mc) + ':' + loader;
  const ctl = startTask(key);
  const report = (p) => send('loader:progress', { loader, cancelKey: key, ...p });
  report({ stage: 'queued', message: '排队中…', percent: 0 });
  try {
    return await enqueueInstallTask(async () => {
      if (ctl.signal.aborted) throw abortedError();
      busy.loader = loader;
      const source = settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang';
      try {
        const r = await core.loaders.install(loader, mc, loaderVersion, instanceId, source, report, { signal: ctl.signal });
        if (!r || r.ok === false) return r;
        const java = await autoEnsureJavaForInstance(settingsLib.ensureGameDir(), (r && r.id) || instanceId || mc, {
          onProgress: report,
          signal: ctl.signal,
        });
        return { ...r, java };
      } finally {
        busy.loader = null;
      }
    });
  } catch (e) {
    report({ stage: e && e.aborted ? 'cancelled' : 'failed', message: String((e && e.message) || e), percent: 100 });
    throw e;
  } finally {
    endTask(key, ctl);
  }
});

// ---------- 整合包 ----------
ipcMain.handle('modpack:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择整合包（.mrpack / .zip）',
    properties: ['openFile'],
    filters: [
      { name: '整合包', extensions: ['mrpack', 'zip'] },
      { name: 'Modrinth 整合包', extensions: ['mrpack'] },
      { name: '压缩包', extensions: ['zip'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('modpack:inspect', (_e, payload) => {
  const file = String((payload && payload.file) || '');
  return core.modpack.inspect(file);
});

ipcMain.handle('modpack:install', async (_e, payload) => {
  const file = String((payload && payload.file) || '');
  const info = core.modpack.inspect(file);
  const customName = String((payload && payload.name) || '').trim();
  if (customName) info.name = customName; // 预览里改的实例名要生效
  requireIdle('modpack', '整合包导入');
  busy.modpack = info.name;
  const ctl = startTask('modpack');
  let createdDir = '';
  let imported = false;
  try {
    const r = await core.modpack.importPack(file, info, {
      signal: ctl.signal,
      onInstance: (_id, dir) => { createdDir = dir; },
      onProgress: (p) => send('modpack:progress', { name: info.name, cancelKey: 'modpack', ...p }),
      installVanilla: async (mc, onProgress, hopts = {}) => {
        const manifest = await core.versions.getManifest();
        const entry = (manifest.versions || []).find((v) => v.id === mc);
        if (!entry) throw new Error(`版本清单里找不到 ${mc}`);
        return core.install.install(mc, entry, (settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang'), onProgress, { signal: (hopts && hopts.signal) || ctl.signal });
      },
      installLoader: async (loader, mc, lv, instanceId, onProgress, hopts = {}) => {
        await core.loaders.install(loader, mc, lv, instanceId, (settingsLib.all().downloadSource === 'bmcl' ? 'bmcl' : 'mojang'), onProgress, { signal: (hopts && hopts.signal) || ctl.signal, exact: true });
      },
      resolveCurseforgeFile: (projectId, fileId) => core.content.resolveCurseforgeFile(projectId, fileId),
      resolveCurseforgeFiles: (items, opts) => core.content.resolveCurseforgeFiles(items, opts),
    });
    imported = true;
    // 校验依赖完整性（含 Fabric 模组前置）
    if (r.id) {
      send('modpack:progress', { name: info.name, cancelKey: 'modpack', stage: 'verify', message: '正在校验依赖完整性…', percent: 97, stagePercent: 100 });
      const c = core.repair.check(settingsLib.all().mcDir, r.id);
      let modMissing = 0;
      try {
        const api = await core.repair.ensureFabricApi(settingsLib.all().mcDir, r.id, (p) => {
          const sub = Math.max(0, Math.min(100, Number(p.percent) || 0));
          send('modpack:progress', {
            name: info.name,
            cancelKey: 'modpack',
            stage: 'repair',
            message: p.message || '正在补齐 Fabric API…',
            percent: Math.round((97 + (sub / 100) * 1.5) * 100) / 100,
            stagePercent: sub,
            speed: p.speed,
            speedText: p.speedText,
          });
        }, ctl.signal);
        modMissing = (api.remaining || []).length;
      } catch (e) {
        if (e && e.aborted) throw e;
        modMissing = 1;
      }
      r.dependencies = { ok: c.ok && !modMissing, missing: c.missing.length + modMissing };
    }
    if (r && r.ok !== false && r.id) {
      r.java = await autoEnsureJavaForInstance(settingsLib.ensureGameDir(), r.id, {
        onProgress: (p) => {
          const sub = Math.max(0, Math.min(100, Number(p.percent) || 0));
          send('modpack:progress', {
            name: info.name,
            cancelKey: 'modpack',
            stage: 'java',
            message: p.message || '正在检查 Java 运行时…',
            percent: Math.round((98.5 + (sub / 100)) * 100) / 100,
            stagePercent: sub,
            speed: p.speed,
            speedText: p.speedText,
          });
        },
        signal: ctl.signal,
      });
    }
    try {
      send('modpack:progress', { name: info.name, cancelKey: 'modpack', stage: 'done', message: '导入完成', percent: 100, stagePercent: 100 });
    } catch {}
    return r;
  } catch (e) {
    // 导入阶段失败/取消已在 importPack 内清理实例与临时底座；这里只记录导入后处理中断的情况。
    if (createdDir && imported) log.info('导入后处理中断，保留已导入实例：' + createdDir);
    try { send('modpack:progress', { name: info.name, cancelKey: 'modpack', stage: e && e.aborted ? 'cancelled' : 'failed', message: String((e && e.message) || e), percent: 100 }); } catch {}
    if (e && e.aborted) throw new Error('已取消导入');
    throw e;
  } finally {
    busy.modpack = null;
    endTask('modpack', ctl);
  }
});

// ---------- 整合包导出 ----------
ipcMain.handle('pack:pickExportConfig', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择 PCL 导出配置文件',
    properties: ['openFile'],
    filters: [{ name: '导出配置', extensions: ['txt'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  const cfg = core.modpack.parseExportConfig(fs.readFileSync(file, 'utf8'));
  return { file, ...cfg };
});

ipcMain.handle('pack:exportPlan', (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || '');
  return core.modpack.exportPlan(settingsLib.all().mcDir, id, dir, (payload && payload.options) || {});
});

ipcMain.handle('pack:exportPick', async (_e, payload) => {
  const r = await dialog.showSaveDialog(win, {
    title: (payload && payload.format === 'pcl') ? '导出 PCL 兼容整合包' : '导出 Modrinth 整合包',
    defaultPath: `${(payload && payload.defaultName) || 'modpack'}${payload && payload.format === 'mrpack' ? '.mrpack' : '.zip'}`,
    filters: payload && payload.format === 'mrpack'
      ? [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }]
      : [{ name: '整合包', extensions: ['zip'] }],
  });
  if (r.canceled) return null;
  return r.filePath;
});

ipcMain.handle('pack:export', async (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dest = String((payload && payload.dest) || '');
  const format = payload && payload.format === 'pcl' ? 'pcl' : 'mrpack';
  if (!dest.toLowerCase().endsWith('.zip') && !(format === 'mrpack' && dest.toLowerCase().endsWith('.mrpack'))) {
    throw new Error(format === 'mrpack' ? 'Modrinth 整合包必须是 .mrpack 或 .zip' : '导出文件必须是 zip');
  }
  const dir = String((payload && payload.dir) || '');
  // dir = payload.dir（游戏根，与计划阶段一致）；exportPack 内部拼 versions
  const root = String((payload && payload.dir) || '') || settingsLib.all().mcDir;
  const r = await core.modpack.exportPack(root, id, dest, (p) => send('pack:exportProgress', { id, ...p }), dir, format, (payload && payload.options) || {});

  try {
    const info = core.modpack.inspect(dest);
    r.detected = { format: info.format, name: info.name, mcVersion: info.mcVersion || '', loader: info.loader || '', loaderVersion: info.loaderVersion || '', modCount: info.modCount || 0 };
  } catch (e) {
    r.detected = null;
    r.detectError = e.message;
  }
  log.info(`整合包已导出：${dest}（识别：${r.detected ? r.detected.format : '失败'}）`);
  return r;
});

// ---------- 资源（Modrinth / CurseForge） ----------
ipcMain.handle('translation:stats', () => core.translation.stats());

ipcMain.handle('content:chineseAlias', async (_e, payload) => {
  const q = String((payload && payload.query) || '').trim();
  if (!/[\u4e00-\u9fa5]/.test(q)) return [];
  try { return await core.content.chineseAlias(q); } catch (e) { log.warn('MC百科 译名查询失败: ' + e.message); return []; }
});

ipcMain.handle('content:search', (_e, payload) => core.content.search(payload || {}, {
  autoPrefetch: !(payload && payload.__noAutoPrefetch),
}));
ipcMain.handle('content:searchCached', (_e, payload) => core.content.searchCached(payload || {}));
ipcMain.handle('content:prefetch', () => core.content.prefetchDefaultSearch());
ipcMain.handle('content:versions', (_e, payload) => core.content.versions(payload.source || 'modrinth', payload.projectId, payload || {}));
ipcMain.handle('content:projectMeta', (_e, payload) => core.content.projectMeta(payload.source || 'modrinth', payload.projectId));
ipcMain.handle('content:plan', (_e, payload) => core.content.planInstall(payload || {}));
ipcMain.handle('content:localize', (_e, payload) => core.content.localizeProjects(payload || {}));

ipcMain.handle('content:install', async (_e, payload) => {
  const key = 'content:' + String(payload.projectId || '') + ':' + Date.now().toString(36);
  const ctl = startTask(key);
  const report = (p) => send('content:progress', { projectId: payload.projectId, source: payload.source, cancelKey: key, ...p });
  report({ stage: 'queued', message: '排队中…', percent: 0 });
  try {
    return await enqueueInstallTask(async () => {
      if (ctl.signal.aborted) throw abortedError();
      busy.content = payload.projectId;
      try {
        return await core.content.install(payload, report, { signal: ctl.signal });
      } finally {
        busy.content = null;
      }
    });
  } catch (e) {
    report({ stage: e && e.aborted ? 'cancelled' : 'failed', message: String((e && e.message) || e), percent: 100 });
    throw e;
  } finally {
    endTask(key, ctl);
  }
});

// ---------- 账号 ----------
ipcMain.handle('auth:status', () => core.account.accountState());

ipcMain.handle('auth:login', async () => {
  try {
    const r = await core.account.loginDeviceCode((stage) => send('auth:stage', stage));
    send('auth:done', r);
    return r;
  } catch (e) {
    send('auth:failed', { message: e.message });
    throw e;
  }
});

ipcMain.on('auth:cancel', () => core.account.cancelLogin());

ipcMain.on('auth:logout', () => {
  core.account.logout();
  send('auth:done', { name: null });
});

// ---------- 多账户管理 ----------
ipcMain.handle('accounts:list', async () => {
  const store = core.accountstore.read();
  const s = settingsLib.all();
  const list = store.list.slice();
  // 兜底：激活的是离线模式但列表里还没有对应条目（旧配置迁移）时补一个
  if (s.loginMode === 'offline') {
    const uid = 'offline-' + (s.playerName || 'Steve').toLowerCase();
    if (!list.some((a) => a.uid === uid)) {
      list.push({ uid, type: 'offline', name: s.playerName || 'Steve', uuid: core.launch.offlineUuid(s.playerName || 'Steve'), payload: {} });
    }
  }
  return { list, activeId: store.activeId || (s.loginMode === 'offline' ? 'offline-' + (s.playerName || 'Steve').toLowerCase() : '') };
});

ipcMain.handle('accounts:addOffline', async (_e, payload) => {
  assertAccountAllowedInDomain(null);
  const name = String((payload && payload.name) || '').trim();
  if (!name || name.length > 32 || /[\\/:*?"<>|]/.test(name)) throw new Error('玩家名无效');
  const uid = 'offline-' + name.toLowerCase();
  core.accountstore.upsert({ uid, type: 'offline', name, uuid: core.launch.offlineUuid(name), payload: {} });
  core.accountstore.setActive(uid);
  settingsLib.save({ loginMode: 'offline', playerName: name });
  log.info('已添加离线账户：' + name);
  return core.account.accountState();
});

ipcMain.handle('accounts:switch', async (_e, payload) => {
  const uid = String((payload && payload.uid) || '');
  const store = core.accountstore.read();
  const entry = store.list.find((a) => a.uid === uid);
  if (!entry) throw new Error('账户不存在');
  assertAccountAllowedInDomain(entry);
  if (entry.type === 'offline') {
    settingsLib.save({ loginMode: 'offline', playerName: entry.name });
  } else if (entry.type === 'msa') {
    settingsLib.setSecret('msa', entry.payload);
    settingsLib.save({ loginMode: 'msa', playerName: entry.name });
  } else if (entry.type === 'authlib') {
    settingsLib.setSecret('authlib', entry.payload);
    settingsLib.save({ loginMode: 'authlib' });
    // 旧账户没有保存皮肤直链：切换时后台 refresh 一次，从 textures 属性补全
    if (!entry.payload.skinUrl && entry.payload.root && entry.payload.accessToken && entry.payload.selected) {
      try {
        const rr = await core.authlib.selectProfile(entry.payload.root, entry.payload.accessToken, entry.payload.selected.id);
        const np = { ...entry.payload, accessToken: rr.accessToken, selected: rr.selected, skinUrl: (rr.selected && rr.selected.skinUrl) || '' };
        core.accountstore.upsert({ ...entry, payload: np });
        settingsLib.setSecret('authlib', np);
        core.account.clearAvatarCache(entry.uuid, entry.name, entry.uid);
      } catch {}
    }
  }
  core.accountstore.setActive(uid);
  // 切换时清掉该账户的头像缓存，确保新皮肤立刻生效（缓存键可能是 uid / uuid / name）
  try {
    core.account.clearAvatarCache(entry.uuid, entry.name, entry.uid);
    if (entry.uuid) core.account.clearAvatarCache(entry.uuid, entry.name);
  } catch {}
  log.info('已切换账户：' + entry.name);
  return core.account.accountState();
});

ipcMain.handle('accounts:remove', async (_e, payload) => {
  const uid = String((payload && payload.uid) || '');
  const store = core.accountstore.read();
  const entry = store.list.find((a) => a.uid === uid);
  const wasActive = store.activeId === uid;
  const inDomain = Boolean(activeSiteDomain());
  const domainRoot = activeDomainRoot();
  const nextActive = core.accountstore.remove(uid);
  // 若删除的是激活账户：域内优先回落到同一皮肤站账户，个人域回落到列表下一个
  if (wasActive) {
    const remaining = core.accountstore.list();
    const next = inDomain
      ? remaining.find((a) => a.type === 'authlib' && domainRoot && normalizeDomainRoot(a.payload && a.payload.root) === domainRoot)
      : remaining.find((a) => a.uid === nextActive);
    if (!next) {
      core.accountstore.setActive('');
      settingsLib.save({ loginMode: inDomain ? 'authlib' : 'offline' });
      if (inDomain) {
        settingsLib.setSecret('authlib', null);
        settingsLib.setSecret('msa', null);
      }
    } else if (next.type === 'msa') {
      core.accountstore.setActive(next.uid);
      settingsLib.setSecret('msa', next.payload);
      settingsLib.save({ loginMode: 'msa', playerName: next.name });
    } else if (next.type === 'authlib') {
      core.accountstore.setActive(next.uid);
      settingsLib.setSecret('authlib', next.payload);
      settingsLib.save({ loginMode: 'authlib' });
    } else {
      core.accountstore.setActive(next.uid);
      settingsLib.save({ loginMode: 'offline', playerName: next.name });
    }
  }
  if (entry && entry.type === 'msa') { /* 令牌随 safeStorage 覆盖自然失效 */ }
  log.info('已移除账户：' + (entry ? entry.name : uid));
  return { activeId: core.accountstore.activeId() || '' };
});

ipcMain.handle('avatar:get', async (_e, payload) => {
  const uuid = String((payload && payload.uuid) || '');
  const name = String((payload && payload.name) || '');
  const force = Boolean(payload && payload.force);
  const uid = String((payload && payload.uid) || '');
  // 找到对应账户条目：皮肤直链 + 缓存键 + 是否允许本地皮肤
  let hintSkinUrl = '';
  let entry = null;
  try {
    const list = core.accountstore.read().list;
    const profileOf = (a) => {
      if (!a || a.type !== 'authlib' || !a.payload || !Array.isArray(a.payload.profiles)) return null;
      return a.payload.profiles.find((p) => p && ((uuid && p.id === uuid) || (!uuid && name && p.name === name))) || null;
    };
    entry = (uid && list.find((a) => a.uid === uid))
      || list.find((a) => (a.uuid && a.uuid === uuid) || (a.name && a.name === name))
      || list.find((a) => profileOf(a))
      || null;
    const requestedProfile = profileOf(entry);
    hintSkinUrl = (requestedProfile && requestedProfile.skinUrl)
      || (entry && entry.payload && (entry.payload.skinUrl || (entry.payload.selected && entry.payload.selected.skinUrl)))
      || '';
    // 微软账户：令牌临近过期时自动续期，并用新令牌里的皮肤地址
    if (entry && entry.type === 'msa' && entry.payload) {
      const exp = Number(entry.payload.expiresAt) || 0;
      if (exp && exp < Date.now() + 60000) {
        try {
          const token = await core.account.ensureFreshToken();
          if (token) {
            hintSkinUrl = (token.skins && token.skins[0] && token.skins[0].url) || hintSkinUrl;
            core.accountstore.upsert({ ...entry, payload: { ...entry.payload, ...token } });
            force = true;
          }
        } catch (e) { log.warn('微软令牌续期失败（头像）：' + e.message); }
      } else if (entry.payload.skins && entry.payload.skins[0]) {
        hintSkinUrl = hintSkinUrl || entry.payload.skins[0].url || '';
      }
    }

    // 皮肤站账户：老数据没有保存 skinUrl，用该账户自己的 accessToken 解析一次并回写
    if (!hintSkinUrl && entry && entry.type === 'authlib' && entry.payload) {
      const p = entry.payload;
      const sel = requestedProfile || p.selected || (uuid ? { id: uuid, name } : null);
      if (sel && sel.skinUrl) hintSkinUrl = sel.skinUrl;
      // sessionserver 是公开资料，不需要 token，也能避免换皮肤后拿到旧直链
      if (!hintSkinUrl && p.root && uuid) {
        try {
          const base = String(p.root).replace(/\/+$/, '');
          const res = await fetch(`${base}/sessionserver/session/minecraft/profile/${encodeURIComponent(uuid)}`, { signal: AbortSignal.timeout(12000) });
          if (res.ok) {
            const j = await res.json();
            const prop = (j.properties || []).find((x) => x && x.name === 'textures');
            if (prop && prop.value) {
              const data = JSON.parse(Buffer.from(String(prop.value), 'base64').toString('utf8'));
              hintSkinUrl = (data && data.textures && data.textures.SKIN && data.textures.SKIN.url) || '';
            }
          }
        } catch {}
      }
      // 只有请求的正是当前选中角色时才刷新令牌；否则会把服务端角色切走
      if (!hintSkinUrl && p.root && p.accessToken && sel && sel.id && (!p.selected || sel.id === p.selected.id)) {
        try {
          const rr = await core.authlib.selectProfile(p.root, p.accessToken, sel.id, p.clientToken);
          hintSkinUrl = (rr && rr.selected && rr.selected.skinUrl) || '';
          if (hintSkinUrl) {
            core.accountstore.upsert({ ...entry, payload: { ...p, accessToken: rr.accessToken || p.accessToken, selected: rr.selected, skinUrl: hintSkinUrl } });
          }
        } catch {}
      }
    }
  } catch {}
  if (entry && entry.type === 'authlib' && !hintSkinUrl && !global.__avatarWarned) global.__avatarWarned = new Map();
  if (entry && entry.type === 'authlib' && !hintSkinUrl) {
    const wkey = String(uid || name);
    const last = global.__avatarWarned.get(wkey) || 0;
    if (Date.now() - last > 10 * 60 * 1000) {
      global.__avatarWarned.set(wkey, Date.now());
      log.warn('皮肤站头像缺少直链：uid=' + uid + ' root=' + ((entry.payload && entry.payload.root) || '-') + ' 有token=' + Boolean(entry.payload && entry.payload.accessToken) + ' 有selected=' + Boolean(entry.payload && entry.payload.selected));
    }
  }
  const fallbackKey = entry && entry.type === 'authlib'
    ? 'authlib-' + crypto.createHash('sha1').update(String(entry.uid || uuid || name)).digest('hex').slice(0, 16)
    : '';
  const r = await core.account.fetchSkinTexture(uuid, name, force, hintSkinUrl, {
    key: uuid || fallbackKey || (entry && entry.uid) || '',
    allowLocalSkin: !entry || entry.type === 'offline',
    authlibRoot: (entry && entry.type === 'authlib' && entry.payload && entry.payload.root) || '',
  });
  return { file: r.file, dataUrl: r.dataUrl, cached: r.cached };
});

ipcMain.handle('skin:import', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择皮肤 PNG',
    properties: ['openFile'],
    filters: [{ name: '皮肤', extensions: ['png'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const state = core.account.accountState();
  return core.account.importLocalSkin(state.name, r.filePaths[0]);
});

ipcMain.handle('skin:clear', () => {
  const state = core.account.accountState();
  const f = core.account.localSkinFile(state.name);
  if (f) fs.unlinkSync(f);
  core.account.clearAvatarCache(state.uuid, state.name);
  return true;
});

ipcMain.handle('skin:local', (_e, payload) => {
  const name = String((payload && payload.name) || settingsLib.all().playerName);
  return core.account.localSkinFile(name);
});

// ---------- 对话框 / 打开 ----------
ipcMain.handle('dialog:pickDir', async () => {
  const r = await dialog.showOpenDialog(win, { title: '选择目录', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('dialog:pickDirNew', async () => {
  const r = await dialog.showOpenDialog(win, { title: '选择或新建游戏存储目录', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('cache:info', () => core.content.cacheInfo());
ipcMain.handle('cache:pickDir', async () => {
  let defaultPath;
  try { defaultPath = core.content.cacheInfo().dir; } catch {}
  const r = await dialog.showOpenDialog(win, { title: '选择下载缓存目录', defaultPath, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});
ipcMain.handle('cache:clear', async () => {
  const r = await core.content.clearCache();
  core.storage.invalidate();
  return r;
});
ipcMain.handle('update:cacheInfo', () => core.updater.updateCacheInfo());
ipcMain.handle('update:cacheClear', async () => {
  if (bgUpdateAbort) {
    try { bgUpdateAbort.abort(); } catch {}
  }
  bgPreparePromise = null;
  if (bgUpdate.status === 'downloading' || bgUpdate.status === 'ready') {
    bgUpdate = { status: 'idle', version: '', percent: 0, message: '', asset: null };
    send('update:state', updateStatePayload());
  }
  const r = await core.updater.clearUpdateCache();
  core.storage.invalidate();
  return r;
});
ipcMain.handle('storage:overview', (_e, opts = {}) => core.storage.overview({ force: Boolean(opts && opts.force) }));

ipcMain.handle('dialog:pickJava', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择 javaw.exe',
    properties: ['openFile'],
    filters: [{ name: 'Java', extensions: ['exe'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  if (!/(javaw?\.exe)$/i.test(p)) throw new Error('请选择 java.exe 或 javaw.exe');
  return p;
});

ipcMain.handle('clipboard:write', (_e, payload) => {
  const text = typeof payload === 'string' ? payload : String((payload && payload.text) || '');
  clipboard.writeText(text);
  return true;
});

ipcMain.handle('clipboard:read', () => { const t = clipboard.readText() || ''; return t; });

ipcMain.handle('open:path', (_e, payload) => {
  const target = String((payload && payload.target) || '');
  const st = fs.existsSync(target) ? fs.statSync(target) : null;
  if (!st) throw new Error('路径不存在');
  // 只允许打开目录（或目录内的文件所在目录），避免被当成任意文件执行器
  const dir = st.isDirectory() ? target : path.dirname(target);
  shell.openPath(dir);
  return true;
});

ipcMain.handle('open:url', (_e, payload) => {
  const url = String((payload && payload.url) || '');
  if (!core.safe.isHttpUrl(url, core.safe.PAGE_HOSTS)) throw new Error('链接不在允许范围内');
  shell.openExternal(url);
  return true;
});

// ---------- 实例资源（资源包 / 光影 / 截图） ----------
ipcMain.handle('instance:assets', async (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  return core.instanceassets.list(dir, id, String((payload && payload.kind) || ''), true);
});

ipcMain.handle('instance:asset:count', async (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  return core.instanceassets.count(dir, id, String((payload && payload.kind) || ''));
});

ipcMain.handle('instance:asset:trash', async (_e, payload) => {
  const p = core.instanceassets.assertTrashable(String((payload && payload.path) || ''));
  await trashItemRetry(p);
  log.info('资源已移入回收站：' + path.basename(p));
  return true;
});

ipcMain.handle('instance:asset:preview', async (_e, payload) => core.instanceassets.preview(String((payload && payload.path) || '')));

// ---------- 服务器列表（首页） ----------
ipcMain.handle('servers:list', () => core.servers.list());
ipcMain.handle('servers:ping', (_e, payload) => core.servers.ping(String((payload && payload.host) || ''), Number((payload && payload.port) || 25565), 4500, Boolean(payload && payload.force)));
ipcMain.handle('servers:save', (_e, payload) => core.servers.saveOne(payload || {}));
ipcMain.handle('servers:remove', (_e, id) => core.servers.remove(String(id || '')));

// ---------- 启动器域 ----------
ipcMain.handle('domains:list', () => core.domains.list());
ipcMain.handle('domains:state', async () => {
  const current = core.domains.state();
  const active = current.items.find((item) => item.id === current.activeId);
  const layout = active && active.manifest && active.manifest.homeLayout;
  // 旧缓存可能还保存着错误的 12 列布局或缺少新卡片，启动时先拉取一次最新清单再交给渲染层。
  const staleLayout = layout && (Number(layout.version) < 2 || !layout.cards || !layout.cards.activity);
  if (active && !active.personal && staleLayout) {
    try {
      await Promise.race([
        core.domains.refresh(active.id),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1800)),
      ]);
    } catch {}
  }
  return core.domains.state();
});
ipcMain.handle('domains:setActive', async (_e, payload) => activateDomain(String((payload && payload.id) || 'personal')));
ipcMain.handle('domains:add', async (_e, payload) => {
  rememberPersonalAccount();
  const item = await core.domains.add(String((payload && payload.input) || ''));
  // 与协议邀请保持一致：添加后立即同步账号，避免渲染层切换失败时账号还停在旧域
  try { await activateDomain(item.id); } catch (e) { log.warn('域已添加，但自动切换失败：' + (e && e.message)); }
  return item;
});
ipcMain.handle('domains:remove', (_e, payload) => core.domains.remove(String((payload && payload.id) || '')));
ipcMain.handle('domains:refresh', (_e, payload) => core.domains.refresh(String((payload && payload.id) || '')));
ipcMain.handle('domainpacks:scan', async (_e, payload) => {
  const scan = await core.domainpacks.scanInstance(
    String((payload && payload.dir) || ''),
    String((payload && payload.id) || '')
  );
  const { versionJson, ...instance } = scan.instance;
  const instanceDir = core.versions.instanceDir(String((payload && payload.dir) || ''), String((payload && payload.id) || ''));
  const marker = core.domainpacks.readMarker(instanceDir);
  const activeDomain = core.domains.active();
  const packs = core.domainpacks.markerPacks(marker).filter((entry) => entry.domainId === activeDomain.id);
  return {
    instance,
    files: scan.files.map(({ path, hash, size }) => ({ path, hash, size })),
    fileCount: scan.files.length,
    totalSize: scan.totalSize,
    marker: packs.length ? {
      packs,
      activePackId: marker.activePackId || '',
      activeVersion: Number(marker.activeVersion) || 0,
    } : null,
  };
});
let installedPacksCache = { at: 0, data: null };
function invalidateInstalledPacksCache() { installedPacksCache = { at: 0, data: null }; }
ipcMain.handle('domainpacks:publish', async (_e, payload) => {
  const domainId = String((payload && payload.domainId) || '');
  const serverId = String((payload && payload.serverId) || '');
  const cancelKey = String((payload && payload.cancelKey) || 'domainpacks:publish');
  const ctl = startTask(cancelKey);
  try {
    const result = await core.domainpacks.publish({
      domainId,
      dir: String((payload && payload.dir) || ''),
      instanceId: String((payload && payload.instanceId) || ''),
      serverId,
      policy: String((payload && payload.policy) || 'optional'),
      minJava: Number((payload && payload.minJava) || 0),
      notes: String((payload && payload.notes) || ''),
      name: String((payload && payload.name) || ''),
      description: String((payload && payload.description) || ''),
      selectedFiles: Array.isArray(payload && payload.files) ? payload.files.map(String) : undefined,
      manifestFiles: Array.isArray(payload && payload.manifestFiles)
        ? payload.manifestFiles.map((file) => ({
          path: String((file && file.path) || ''),
          hash: String((file && file.hash) || ''),
          size: Number((file && file.size) || 0),
        }))
        : undefined,
      packId: String((payload && payload.packId) || ''),
      includeSettings: Boolean(payload && payload.includeSettings),
      signal: ctl.signal,
      onProgress: (progress) => send('domainpacks:progress', {
        ...progress,
        task: 'publish',
        cancelKey,
        domainId,
        serverId,
      }),
    });
    invalidateInstalledPacksCache();
    return result;
  } catch (e) {
    if (ctl.signal.aborted || (e && e.aborted)) {
      const error = new Error('已取消上传');
      error.aborted = true;
      throw error;
    }
    throw e;
  } finally {
    endTask(cancelKey, ctl);
  }
});
ipcMain.handle('domainpacks:published', (_e, payload) => core.domainpacks.publishedPack(
  String((payload && payload.domainId) || ''),
  {
    packId: String((payload && payload.packId) || ''),
    serverId: String((payload && payload.serverId) || ''),
  }
));
ipcMain.handle('domainpacks:versions', (_e, payload) => core.domainpacks.packVersions(
  String((payload && payload.domainId) || ''),
  String((payload && payload.packId) || '')
));
ipcMain.handle('domainpacks:withdraw', (_e, payload) => core.domainpacks.withdrawPackVersion({
  domainId: String((payload && payload.domainId) || ''),
  packId: String((payload && payload.packId) || ''),
  version: Number((payload && payload.version) || 0),
}));
ipcMain.handle('domainpacks:install', async (_e, payload) => {
  const mode = String((payload && payload.mode) || 'pack');
  const onProgress = (progress) => send('domainpacks:progress', { ...progress, task: 'install' });
  if (mode === 'vanilla') {
    return core.domainpacks.installVanilla({
      mcVersion: String((payload && payload.mcVersion) || ''),
      onProgress,
    });
  }
  const result = await core.domainpacks.installPack({
    domainId: String((payload && payload.domainId) || ''),
    packId: String((payload && payload.packId) || ''),
    serverId: String((payload && payload.serverId) || ''),
    mcDir: String((payload && payload.mcDir) || ''),
    instanceId: String((payload && payload.instanceId) || ''),
    onProgress,
  });
  invalidateInstalledPacksCache();
  return result;
});
ipcMain.handle('domainpacks:tokenStatus', (_e, payload) => ({
  configured: Boolean(core.domainpacks.publishToken(String((payload && payload.domainId) || ''))),
}));
ipcMain.handle('domainpacks:setToken', (_e, payload) => ({
  configured: core.domainpacks.setPublishToken(
    String((payload && payload.domainId) || ''),
    String((payload && payload.token) || '')
  ),
}));
ipcMain.handle('domainpacks:installed', () => {
  if (installedPacksCache.data && Date.now() - installedPacksCache.at < 2000) return installedPacksCache.data;
  const out = [];
  for (const inst of core.versions.listInstalled(gameDirs())) {
    const instanceDir = inst.instDir || core.versions.instanceDir(inst.dir, inst.id);
    const marker = core.domainpacks.readMarker(instanceDir);
    for (const entry of core.domainpacks.markerPacks(marker)) {
      out.push({
        id: inst.id,
        dir: inst.dir,
        mcVersion: inst.mcVersion,
        loader: inst.loader,
        isolated: inst.isolated,
        domainId: entry.domainId,
        packId: entry.packId,
        packName: entry.packName || '',
        version: entry.version,
        minJava: entry.minJava,
        policy: entry.policy || '',
        serverId: entry.serverId || '',
        origin: entry.origin || 'install',
        active: marker.activePackId === entry.packId,
      });
    }
  }
  installedPacksCache = { at: Date.now(), data: out };
  return out;
});
ipcMain.handle('domainpacks:playtime', async (_e, payload) => {
  const domainId = String((payload && payload.domainId) || '');
  const domain = domainId ? core.domains.find(domainId) : core.domains.active();
  if (!domain || domain.personal || !domain.url) return null;
  const authlib = settingsLib.getSecret('authlib');
  if (!authlib || !authlib.accessToken) return null;
  const manifest = domain.manifest || {};
  const root = normalizeDomainRoot((manifest.auth && manifest.auth.yggdrasilUrl) || manifest.yggdrasilUrl || '');
  if (root && normalizeDomainRoot(authlib.root) !== root) return null;
  try {
    const response = await fetch(String(domain.url).replace(/\/+$/, '') + '/api/plugins/minecraft-server/me', {
      headers: { Authorization: 'Bearer ' + authlib.accessToken, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return null;
    const json = await response.json();
    return json && json.ok && json.data ? json.data : null;
  } catch {
    return null;
  }
});
// ---------- 域内容（活动 / 绑定状态 / 玩家衣柜）----------
function domainContentSafe(fn, fallback = {}) {
  return async (_e, payload) => {
    try {
      return await fn(payload || {});
    } catch (e) {
      return {
        ok: false,
        ...fallback,
        error: String((e && e.message) || e || '请求失败'),
        status: Number(e && e.status) || 0,
      };
    }
  };
}
ipcMain.handle('domaincontent:context', domainContentSafe((p) => core.domaincontent.context(String(p.domainId || ''))));
ipcMain.handle('domaincontent:activities', domainContentSafe(
  (p) => core.domaincontent.activities(String(p.domainId || '')),
  { items: [] }
));
ipcMain.handle('domaincontent:activity', domainContentSafe(
  (p) => core.domaincontent.activity(String(p.domainId || ''), String(p.activityId || '')),
  { activity: null, stats: null, playtimeServerNames: [] }
));
ipcMain.handle('domaincontent:binding', domainContentSafe(
  (p) => core.domaincontent.binding(String(p.domainId || '')),
  { bound: false }
));
ipcMain.handle('domaincontent:signup', domainContentSafe(
  (p) => core.domaincontent.signup(String(p.domainId || ''), String(p.activityId || ''))
));
ipcMain.handle('domaincontent:cancel', domainContentSafe(
  (p) => core.domaincontent.cancel(String(p.domainId || ''), String(p.activityId || ''))
));
ipcMain.handle('domaincontent:wardrobe', domainContentSafe(
  (p) => core.domaincontent.wardrobe(String(p.domainId || ''), String(p.type || '')),
  { personal: { items: [], error: '' }, library: { items: [], error: '' } }
));
ipcMain.handle('domaincontent:equip', domainContentSafe(
  (p) => core.domaincontent.equip(String(p.domainId || ''), {
    textureId: Number(p.textureId) || 0,
    type: String(p.type || 'skin'),
    playerId: Number(p.playerId) || 0,
  })
));
ipcMain.handle('domaincontent:asset', domainContentSafe(
  (p) => core.domaincontent.asset(String(p.domainId || ''), String(p.url || ''))
));
ipcMain.handle('domaincontent:open', async (_e, payload) => {
  const domainId = String((payload && payload.domainId) || '');
  const domain = domainId ? core.domains.find(domainId) : core.domains.active();
  if (!domain || domain.personal || !domain.url) throw new Error('请先切换到站点型域');
  let target;
  try { target = new URL(String((payload && payload.url) || '')); } catch { throw new Error('链接地址无效'); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('链接地址无效');
  const site = String((domain.manifest && domain.manifest.siteUrl) || domain.url || '');
  let siteOrigin = '';
  try { siteOrigin = new URL(site).origin; } catch {}
  if (!siteOrigin || target.origin !== siteOrigin) throw new Error('链接不属于当前皮肤站');
  await shell.openExternal(target.toString());
  return true;
});
ipcMain.handle('domains:downloadResource', async (_e, payload) => {
  const id = String((payload && payload.domainId) || '');
  const resourceId = String((payload && payload.resourceId) || '');
  return core.domains.downloadResource(id, resourceId, (received, total) => {
    send('domains:resourceProgress', { domainId: id, resourceId, received, total });
  });
});
ipcMain.handle('domains:installResource', async (_e, payload) => {
  const id = String((payload && payload.domainId) || '');
  const resourceId = String((payload && payload.resourceId) || '');
  const instanceDir = String((payload && payload.instanceDir) || '');
  return core.domains.installResource(id, resourceId, instanceDir, (received, total) => {
    send('domains:resourceProgress', { domainId: id, resourceId, received, total });
  });
});

// ---------- 游玩历史 / 每实例日志 ----------
ipcMain.handle('history:list', () => core.history.read());
function instanceLogDirOf(payload) {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir || settingsLib.ensureGameDir());
  return core.versions.instanceDir(dir, id);
}
ipcMain.handle('log:instance', (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const instanceDir = instanceLogDirOf(payload);
  return core.instancelog.tail(instanceDir, Number((payload && payload.lines) || 500));
});
ipcMain.handle('log:instance:clear', (_e, payload) => core.instancelog.clear(instanceLogDirOf(payload)));
ipcMain.handle('log:instance:export', async (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const instanceDir = instanceLogDirOf(payload);
  const src = core.instancelog.fileOf(instanceDir);
  if (!fs.existsSync(src)) return { ok: false, error: '这个实例还没有日志文件' };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeId = String(id).replace(/[<>:"/\\|?*]/g, '_').slice(0, 60) || 'instance';
  const save = await dialog.showSaveDialog(win, {
    title: '导出实例日志',
    defaultPath: path.join(app.getPath('desktop'), `${safeId}-logs-${stamp}.log`),
    filters: [{ name: '日志文件', extensions: ['log', 'txt'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };
  try {
    fs.copyFileSync(src, save.filePath);
    log.info(`实例日志已导出：${id} → ${save.filePath}`);
    return { ok: true, file: save.filePath };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('log:crash:export', async (_e, payload = {}) => {
  let report = String(payload.report || '').slice(0, 3 * 1024 * 1024);
  const lines = Array.isArray(payload.lines) ? payload.lines.map(String) : [];
  if (!report) {
    const rows = ['星启 STMCL 错误报告', '时间：' + new Date().toLocaleString('zh-CN', { hour12: false })];
    if (payload.id) rows.push('实例：' + payload.id);
    if (payload.dir) rows.push('实例目录：' + payload.dir);
    if (payload.exitCode !== null && payload.exitCode !== undefined) rows.push('退出码：' + payload.exitCode);
    if (payload.title) rows.push('类型：' + payload.title);
    if (payload.reason) rows.push('原因：' + payload.reason);
    rows.push('', '── 最近日志 ──');
    rows.push(...(lines.length ? lines.slice(-150) : ['（没有可用的日志内容）']));
    report = rows.join('\n');
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeId = String(payload.id || 'game').replace(/[<>:"/\\|?*]/g, '_').slice(0, 60) || 'game';
  const save = await dialog.showSaveDialog(win, {
    title: '导出失败日志',
    defaultPath: path.join(app.getPath('desktop'), `${safeId}-crash-${stamp}.log`),
    filters: [{ name: '日志文件', extensions: ['log', 'txt'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(save.filePath, report, 'utf8');
    log.info(`失败日志已导出：${payload.id || ''} → ${save.filePath}`);
    return { ok: true, file: save.filePath };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

// ---------- 更新日志（公告卡片）----------
ipcMain.handle('app:release-notes', () => core.releasenotes.latest());
ipcMain.handle('app:release-notes-all', () => core.releasenotes.all());
ipcMain.handle('minecraft:news', () => core.mcnews.list());

// ---------- 关闭确认（渲染层主题化弹窗）
const mwState = { allowClose: false, promptAt: 0 };
ipcMain.handle('app:close-choice', (_e, payload) => {
  const action = String((payload && payload.action) || '');
  const remember = Boolean(payload && payload.remember);
  if (action === 'cancel' || !action) return { ok: true };
  const act = action === 'minimize' ? 'minimize' : 'close';
  if (remember) {
    try {
      const s = settingsLib.save({ closeAction: act });
      send('settings:changed', s);
    } catch {}
  }
  if (!win || win.isDestroyed()) return { ok: false };
  if (act === 'minimize') hideToTray();
  else { mwState.allowClose = true; win.close(); }
  return { ok: true };
});

// ---------- 壁纸（浅色 / 深色主题各一个槽位，导入与清除只作用于传入的槽位） ----------
ipcMain.handle('wallpaper:pick', async (_e, slot) => {
  const cur = settingsLib.all().wallpaper || {};
  const keepList = [cur.image, cur.imageLight, cur.dayImage, cur.nightImage, ...(cur.images || [])].filter(Boolean);
  const r = await wall.pick(win, keepList);
  if (!r) return null;
  let patch;
  if (slot === 'list') {
    patch = { images: [...new Set([...(cur.images || []), r.name])].slice(0, 30) };
  } else if (slot === 'day') {
    patch = { dayImage: r.name };
  } else if (slot === 'night') {
    patch = { nightImage: r.name };
  } else {
    patch = { imageLight: r.name };
  }
  const s = settingsLib.save({ wallpaper: { ...cur, enabled: true, ...patch } });
  const theme = wall.theme(r.name);
  send('settings:changed', s);
  return { ...r, settings: s, theme, url: wall.urlFor(r.name) };
});

// 从轮换列表移除一张（并删除文件）
ipcMain.handle('wallpaper:remove', (_e, name) => {
  const n = String(name || '');
  const cur = settingsLib.all().wallpaper || {};
  const images = (cur.images || []).filter((x) => x !== n);
  // 轮换列表清空且没有其它槽位时，旧版单图 image 也一起清掉，避免它继续作为
  // 夜间 fallback 使用户以为“所有导入图都删了，配色却还在”。
  const clearLegacy = images.length === 0 && !cur.imageLight && !cur.dayImage && !cur.nightImage;
  const next = { ...cur, images, image: clearLegacy ? '' : cur.image };
  // 其他槽位仍在引用时不删文件
  const stillUsed = [next.image, next.imageLight, next.dayImage, next.nightImage, ...images].includes(n);
  if (wall.isManaged(n) && !stillUsed) {
    try { fs.unlinkSync(path.join(wall.root(), n)); } catch {}
  }
  const s = settingsLib.save({ wallpaper: next });
  send('settings:changed', s);
  return s;
});

ipcMain.handle('wallpaper:clear', (_e, slot) => {
  const cur = settingsLib.all().wallpaper || {};
  const fieldOf = { day: 'dayImage', night: 'nightImage', light: 'imageLight', image: 'image' };
  const field = fieldOf[slot] || 'imageLight';
  const patch = { [field]: '' };
  const affected = [cur[field]].filter(Boolean);
  const next = { ...cur, ...patch };
  // 旧版本只有 image 字段；夜间槽实际显示的是它。清夜间时必须一并清掉，
  // 否则 image 会作为 fallback 继续生效（表现为“清了还保留最后一张配色”）。
  if (slot === 'night') {
    if (cur.image) affected.push(cur.image);
    next.image = '';
  }
  // 所有导入图都清空后，别让历史 image 字段继续冒充用户壁纸。
  const anyUserImage = [next.image, next.imageLight, next.dayImage, next.nightImage, ...(next.images || [])]
    .some(Boolean);
  if (!anyUserImage) next.image = '';
  // 仅删除不再被任何槽位引用的文件
  const keep = [next.image, next.imageLight, next.dayImage, next.nightImage, ...(next.images || [])]
    .filter(Boolean);
  const removeNames = [...new Set(affected)];
  if (removeNames.length && removeNames.every((name) => !keep.includes(name))) {
    if (keep.length) wall.prune(keep);
    else wall.clearAll();
  }
  // 清除导入图后应回落到内置预设壁纸，而不是把整个壁纸层关掉。
  const s = settingsLib.save({ wallpaper: { ...next, enabled: Boolean(cur.enabled) } });
  send('settings:changed', s);
  return s;
});

ipcMain.handle('wallpaper:palette', (_e, payload) => {
  // image 兼容旧调用；source 可传导入文件名，或 assets/default-wallpaper*.png 预设路径
  const source = String((payload && (payload.source || payload.image)) || '');
  return wall.theme(source);
});
ipcMain.handle('wallpaper:framePalette', (_e, payload) => wall.themeForFrame(payload || {}));

// ---------- 显卡偏好 ----------
// ---------- 实例级管理 ----------
ipcMain.handle('instance:settings:get', (_e, payload) => {
  const dir = String((payload && payload.dir) || '');
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  return core.instances.getSettings(core.versions.instanceDir(dir, id));
});

ipcMain.handle('instance:settings:save', (_e, payload) => {
  const dir = String((payload && payload.dir) || '');
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const patch = (payload && payload.patch) || {};
  const instDir = core.versions.instanceDir(dir, id);
  return core.instances.saveSettings(instDir, patch);
});

/** 用图片文件替换实例图标（写到实例目录的 swustmcl-pack-icon.*，优先于 PCL 图标） */
ipcMain.handle('instance:icon:pick', async (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const instDir = core.versions.instanceDir(dir, id);
  if (!fs.existsSync(instDir)) throw new Error('实例目录不存在');
  const picked = await dialog.showOpenDialog(win, {
    title: '选择实例图标',
    properties: ['openFile'],
    filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'ico', 'gif'] }],
  });
  if (picked.canceled || !picked.filePaths.length) return { ok: false, canceled: true };
  const src = picked.filePaths[0];
  const ext = path.extname(src).toLowerCase();
  const normalized = ext === '.jpeg' ? '.jpg' : ext;
  if (!['.png', '.jpg', '.webp', '.ico', '.gif'].includes(normalized)) {
    throw new Error('仅支持 PNG / JPG / WebP / ICO / GIF 图片');
  }
  let st;
  try { st = fs.statSync(src); } catch { throw new Error('图标文件不存在'); }
  if (!st.isFile()) throw new Error('请选择图片文件');
  if (st.size > 2 * 1024 * 1024) throw new Error('图标图片不能超过 2MB');
  const buf = fs.readFileSync(src);
  const head = (n) => buf.subarray(0, n);
  let magicOk = false;
  if (normalized === '.png') magicOk = buf.length >= 8 && head(8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  else if (normalized === '.jpg') magicOk = buf.length >= 3 && head(3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  else if (normalized === '.gif') magicOk = buf.length >= 4 && ['GIF8'].includes(head(4).toString('ascii'));
  else if (normalized === '.webp') magicOk = buf.length >= 12 && head(4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  else if (normalized === '.ico') magicOk = buf.length >= 4 && head(4).equals(Buffer.from([0x00, 0x00, 0x01, 0x00]));
  if (!magicOk) throw new Error('图标文件内容不是有效的图片');
  try {
    for (const ent of fs.readdirSync(instDir, { withFileTypes: true })) {
      if (ent.isFile() && /^swustmcl-pack-icon\./i.test(ent.name)) {
        try { fs.unlinkSync(path.join(instDir, ent.name)); } catch {}
      }
    }
    const dest = path.join(instDir, 'swustmcl-pack-icon' + normalized);
    fs.writeFileSync(dest, buf);
    log.info(`实例图标已更新：${id}（${normalized}）`);
    return { ok: true, file: dest };
  } catch (e) {
    throw new Error('保存图标失败：' + String((e && e.message) || e));
  }
});

ipcMain.handle('instance:icon:reset', (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const instDir = core.versions.instanceDir(dir, id);
  let removed = 0;
  try {
    for (const ent of fs.readdirSync(instDir, { withFileTypes: true })) {
      if (ent.isFile() && /^swustmcl-pack-icon\./i.test(ent.name)) {
        try { fs.unlinkSync(path.join(instDir, ent.name)); removed += 1; } catch {}
      }
    }
  } catch {}
  return { ok: true, removed };
});

/** 快捷打开实例目录（版本 / 存档 / Mod / 截图等），不存在时自动创建 */
const INSTANCE_FOLDER_MAP = { version: '', saves: 'saves', mods: 'mods', screenshots: 'screenshots', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
ipcMain.handle('instance:folder', async (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const kind = String((payload && payload.kind) || '');
  if (!Object.prototype.hasOwnProperty.call(INSTANCE_FOLDER_MAP, kind)) throw new Error('不支持的目录类型');
  const instDir = core.versions.instanceDir(dir, id);
  if (!fs.existsSync(instDir)) throw new Error('实例目录不存在');
  const base = kind === 'version' ? instDir : ((payload && payload.isolated === false) ? dir : instDir);
  const target = kind === 'version' ? base : path.join(base, INSTANCE_FOLDER_MAP[kind]);
  try {
    fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
    return true;
  } catch (e) {
    throw new Error('打开目录失败：' + String((e && e.message) || e));
  }
});

ipcMain.handle('instance:rename', async (_e, payload) => {
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const oldId = core.safe.assertVersionId(String((payload && payload.oldId) || ''));
  const newId = core.safe.assertVersionId(String((payload && payload.newId) || ''));
  const oldInstanceDir = core.versions.instanceDir(dir, oldId);
  const result = await core.instances.renameInstance(dir, oldId, newId);
  try {
    const newInstanceDir = core.versions.instanceDir(dir, newId);
    core.instancelog.rename(oldInstanceDir, newInstanceDir);
  } catch {}
  invalidateInstalledPacksCache();
  return result;
});

ipcMain.handle('mods:list', async (_e, payload) => {
  const dir = String((payload && payload.dir) || '');
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  return core.instances.listMods(core.versions.instanceDir(dir, id));
});

ipcMain.handle('mods:toggle', async (_e, payload) => {
  return core.instances.setModEnabled(String(payload.file), Boolean(payload.enabled));
});

ipcMain.handle('mods:delete', async (_e, payload) => {
  return core.instances.deleteMod(String(payload.file));
});

ipcMain.handle('mods:reveal', async (_e, payload) => {
  const p = path.resolve(String((payload && payload.file) || ''));
  if (!/.(jar|disabled)$/i.test(p) || path.basename(path.dirname(p)).toLowerCase() !== 'mods') {
    throw new Error('模组路径无效');
  }
  let st;
  try { st = fs.statSync(p); } catch { throw new Error('模组文件不存在'); }
  if (!st.isFile()) throw new Error('模组文件不存在');
  shell.showItemInFolder(p);
  return true;
});

ipcMain.handle('mods:checkUpdate', async (_e, payload) => {
  const gv = String((payload && payload.gameVersion) || '');
  return core.instances.checkModUpdate(String(payload.file), gv);
});

ipcMain.handle('mods:applyUpdate', async (_e, payload) => {
  const url = String((payload && payload.url) || '');
  if (!core.safe.isHttpUrl(url, ['modrinth.com', 'cdn.modrinth.com'])) throw new Error('下载地址不在允许范围内');
  return core.instances.applyModUpdate(String(payload.file), url, String(payload.filename || ''));
});

// ---------- 第三方皮肤站（authlib-injector）----------
ipcMain.handle('authlib:meta', async (_e, payload) => {
  return core.authlib.fetchMeta(String((payload && payload.url) || ''));
});

/** 把一次 authlib 登录结果写入账户库；密码登录与浏览器授权共用。 */
async function storeAuthlibSession(r, username) {
  const domain = activeSiteDomain();
  const domainRoot = activeDomainRoot();
  if (domain && (!domainRoot || normalizeDomainRoot(r.root) !== domainRoot)) {
    throw new Error('当前处于「' + (domain.name || '站点域') + '」，只能登录该域对应的皮肤站' + (domainRoot ? '：' + domainRoot : ''));
  }
  let selected = r.selected;
  let accessToken = r.accessToken;
  let clientToken = r.clientToken || '';
  if (!selected && r.profiles.length) {
    const pick = await core.authlib.selectProfile(r.root, accessToken, r.profiles[0].id, clientToken);
    accessToken = pick.accessToken;
    clientToken = pick.clientToken || clientToken;
    selected = pick.selected;
  }
  const accountName = String(username || (selected && selected.name) || r.root);
  const payload = {
    root: r.root, serverName: r.serverName || '', accessToken, clientToken,
    profiles: r.profiles, selected, skinUrl: (selected && selected.skinUrl) || '',
    username: accountName,
  };
  settingsLib.setSecret('authlib', payload);
  const alUid = core.accountstore.upsert({
    uid: 'authlib-' + r.root + '-' + (selected ? selected.id : ''),
    type: 'authlib',
    name: selected ? selected.name : r.root,
    uuid: selected ? selected.id : '',
    payload,
  });
  if (selected) core.account.clearAvatarCache(selected.id, selected.name);
  core.accountstore.setActive(alUid);
  settingsLib.save({ loginMode: 'authlib' });
  log.info('皮肤站登录成功：' + (selected ? selected.name : '?') + ' @ ' + r.root);
  return { serverName: r.serverName, profiles: r.profiles, selected };
}

let browserAuthAbort = null;
let lastBrowserAuthUrl = '';

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('已取消浏览器登录'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('已取消浏览器登录'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

ipcMain.handle('authlib:login', async (_e, payload) => {
  const r = await core.authlib.login(String(payload.url), String(payload.username), String(payload.password));
  return storeAuthlibSession(r, String(payload.username || ''));
});

ipcMain.handle('authlib:browserLogin', async (_e, payload) => {
  const domain = activeSiteDomain();
  if (!domain) throw new Error('浏览器登录仅支持站点型域');
  const domainRoot = activeDomainRoot();
  const requestedRoot = normalizeDomainRoot((payload && payload.root) || domainRoot);
  if (!domainRoot || requestedRoot !== domainRoot) {
    throw new Error('当前域未配置对应的皮肤站认证地址');
  }
  const manifest = domain.manifest || {};
  if (!(manifest.auth && manifest.auth.browserLogin)) {
    throw new Error('该皮肤站未启用浏览器登录，请使用账号密码登录');
  }
  const base = String(domain.url || '').replace(/\/+$/, '');
  if (!base) throw new Error('域地址为空，请刷新域清单');

  if (browserAuthAbort) browserAuthAbort.abort();
  const ctl = new AbortController();
  browserAuthAbort = ctl;
  try {
    const device = await core.authlib.browserStart(base, '星启启动器');
    const url = base + '/#/launcher-login?code=' + encodeURIComponent(device.userCode);
    lastBrowserAuthUrl = url;
    send('authlib:browserStage', {
      stage: 'waiting',
      userCode: device.userCode,
      url,
      expiresIn: device.expiresIn,
    });
    try { await shell.openExternal(url); } catch {}
    log.info('浏览器登录已发起，等待网页授权：' + device.userCode);

    const deadline = Date.now() + device.expiresIn * 1000;
    let networkErrors = 0;
    while (Date.now() < deadline) {
      await abortableSleep(device.interval * 1000, ctl.signal);
      if (ctl.signal.aborted) throw new Error('已取消浏览器登录');
      let data;
      try {
        data = await core.authlib.browserPoll(base, device.deviceCode);
        networkErrors = 0;
      } catch (e) {
        if (e.status === 410 || e.status === 403 || e.status === 401 || e.status === 400) throw e;
        networkErrors += 1;
        if (networkErrors >= 3) throw e;
        continue;
      }
      if (!data || data.status === 'pending') continue;
      if (data.status !== 'approved' || !data.accessToken) {
        throw new Error('浏览器授权未完成，请重新发起登录');
      }
      const { profiles, selected } = core.authlib.profilesFromToken(data);
      return await storeAuthlibSession({
        root: domainRoot,
        serverName: data.serverName || domain.name || '',
        accessToken: data.accessToken,
        clientToken: data.clientToken || '',
        profiles,
        selected,
      }, data.username || '');
    }
    throw new Error('浏览器授权超时，请重新发起登录');
  } finally {
    if (browserAuthAbort === ctl) browserAuthAbort = null;
  }
});

ipcMain.on('authlib:browserCancel', () => {
  if (browserAuthAbort) browserAuthAbort.abort();
});

ipcMain.handle('authlib:browserOpen', async () => {
  if (!lastBrowserAuthUrl) throw new Error('没有待授权的浏览器登录');
  await shell.openExternal(lastBrowserAuthUrl);
  return true;
});

ipcMain.handle('accounts:selectProfile', async (_e, payload) => {
  const uid = String((payload && payload.uid) || '');
  const profileId = String((payload && payload.profileId) || '');
  const entry = core.accountstore.read().list.find((a) => a.uid === uid);
  if (!entry || entry.type !== 'authlib') throw new Error('该账户不是皮肤站账户');
  assertAccountAllowedInDomain(entry);
  const pl = entry.payload || {};
  if (!pl.root || !pl.accessToken) throw new Error('缺少皮肤站令牌，请重新登录');
  const r = await core.authlib.selectProfile(pl.root, pl.accessToken, profileId);
  const newPayload = { ...pl, accessToken: r.accessToken, selected: r.selected, skinUrl: (r.selected && r.selected.skinUrl) || pl.skinUrl || '' };
  if (r.selected) core.account.clearAvatarCache(r.selected.id, r.selected.name);
  core.accountstore.upsert({ uid, type: 'authlib', name: r.selected ? r.selected.name : entry.name, uuid: r.selected ? r.selected.id : entry.uuid, payload: newPayload });
  core.accountstore.setActive(uid);
  settingsLib.setSecret('authlib', {
    root: pl.root, serverName: pl.serverName || '', accessToken: r.accessToken,
    clientToken: pl.clientToken, profiles: pl.profiles, selected: r.selected,
  });
  settingsLib.save({ loginMode: 'authlib' });
  log.info('皮肤站角色已切换：' + (r.selected ? r.selected.name : '?'));
  return core.account.accountState();
});

ipcMain.handle('authlib:selectProfile', async (_e, payload) => {
  const al = settingsLib.getSecret('authlib');
  if (!al) throw new Error('尚未登录皮肤站');
  assertAccountAllowedInDomain({ type: 'authlib', payload: al });
  const r = await core.authlib.selectProfile(al.root, al.accessToken, String(payload.profileId));
  al.accessToken = r.accessToken;
  al.selected = r.selected;
  settingsLib.setSecret('authlib', al);
  return { selected: r.selected };
});

ipcMain.on('authlib:logout', () => {
  settingsLib.setSecret('authlib', null);
  if (settingsLib.all().loginMode === 'authlib') settingsLib.save({ loginMode: 'offline' });
  log.info('已退出皮肤站登录');
});

ipcMain.handle('memory:usage', () => core.memory.usage());

ipcMain.handle('memory:auto', (_e, payload = {}) => {
  const mods = payload && typeof payload === 'object' ? (Number(payload.mods) || 0) : (Number(payload) || 0);
  return core.memory.autoMemoryFromUsage(mods);
});

ipcMain.handle('memory:free', async () => core.memory.freeWorkingSets({
  timeoutMs: 90000,
  elevate: app.isPackaged,
  exePath: process.execPath,
  tmpDir: app.getPath('userData'),
  onProgress: (p) => send('memory:optimize-progress', { ...p, source: 'manual' }),
}));

ipcMain.handle('gpu:status', async () => {
  if (!core.gpu.supported()) return { supported: false, total: 0, high: 0 };
  const javas = await core.java.detect({ mcDirs: gameDirs().map((d) => d.path) });
  const prefs = await core.gpu.readAll();
  const rows = javas.map((j) => {
    const v = prefs.get(core.gpu.toJavaw(j.path).toLowerCase()) || '';
    return { path: j.path, high: v.includes('GpuPreference=2') };
  });
  return { supported: true, total: rows.length, high: rows.filter((r) => r.high).length };
});

ipcMain.handle('gpu:applyAll', async (_e, payload) => {
  const mode = String((payload && payload.mode) || 'auto');
  const javas = await core.java.detect({ mcDirs: gameDirs().map((d) => d.path) });
  const r = await core.gpu.applyAll(javas.map((j) => j.path), mode);
  settingsLib.save({ gpuHighPerf: mode === 'high' });
  return r;
});

// ---------- 启动器更新 ----------
ipcMain.handle('update:check', async (_e, opts = {}) => {
  const channel = opts.channel || settingsLib.all().updateChannel || 'stable';
  const r = await core.updater.check({ ...opts, channel });
  if (r.available) {
    updatePromptedThisRun = true; // 手动检查已弹过窗，本次启动的自动提醒不再重复弹
    send('update:available', r);
  } else clearStaleUpdateState();
  return r;
});

ipcMain.handle('update:state', () => updateStatePayload());

ipcMain.handle('update:channels', () => core.updater.latestChannels());

ipcMain.handle('update:cancel', () => {
  if (bgUpdateAbort) {
    try { bgUpdateAbort.abort(); } catch {}
  }
  bgPreparePromise = null;
  if (bgUpdate.status === 'downloading') {
    bgUpdate = { status: 'idle', version: '', percent: 0, message: '', asset: null };
    send('update:state', updateStatePayload());
  }
  return { ok: true };
});

ipcMain.handle('update:prepare', async (_e, payload) => {
  const asset = payload && payload.asset;
  const version = String((payload && payload.version) || '');
  return prepareUpdate(version, asset, payload && payload.notes);
});

let updateApplyPromise = null;
ipcMain.handle('update:apply', async () => {
  if (updateApplyPromise) return updateApplyPromise;
  busy.update = true;
  updateApplyPromise = (async () => {
    try {
      const r = await core.updater.apply();
      setTimeout(() => app.exit(0), 1200);
      return r;
    } finally {
      busy.update = null;
      updateApplyPromise = null;
    }
  })();
  return updateApplyPromise;
});

let updateInstallPromise = null;
ipcMain.handle('update:install', async (_e, payload) => {
  const asset = payload && payload.asset;
  if (!asset || !core.updater.isAllowedUpdateUrl(asset.url)) {
    throw new Error('更新地址无效');
  }
  const version = (String(asset.name || '').match(/app-(.+)\.zip/i) || [])[1] || '';
  // 重复点击复用同一个下载任务，不再报「已有更新任务在进行」
  if (updateInstallPromise) return updateInstallPromise;
  updateInstallPromise = (async () => {
    try {
      await prepareUpdate(version, asset, asset.notes);
      busy.update = true;
      const r = await core.updater.apply();
      setTimeout(() => app.exit(0), 1200);
      return r;
    } finally {
      busy.update = null;
      updateInstallPromise = null;
    }
  })();
  return updateInstallPromise;
});

// ---------- 日志 ----------
ipcMain.handle('log:recent', () => log.recent(400));
ipcMain.on('log:clear', () => log.clear());
ipcMain.handle('log:export', async (_e, payload) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const save = await dialog.showSaveDialog(win, {
    title: '导出诊断日志',
    defaultPath: path.join(app.getPath('desktop'), `STMCL-logs-${stamp}.zip`),
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  const s = settingsLib.all();
  const summary = [
    'STMCL 诊断日志',
    `导出时间：${new Date().toISOString()}`,
    `启动器版本：${app.getVersion()}`,
    `系统：${process.platform} ${process.arch}`,
    `Electron：${process.versions.electron} / Chromium：${process.versions.chrome} / Node：${process.versions.node}`,
    `游戏目录：${s.mcDir || ''}`,
    `Java：${s.javaPath || '(自动检测)'}`,
    `下载源：${s.downloadSource || 'auto'}`,
    `系统语言：${app.getLocale()}`,
    '',
    '说明：本包包含启动器最近日志、崩溃记录和实例日志，不包含账号密码或访问令牌。',
  ].join('\n');
  zip.addFile('summary.txt', Buffer.from(summary, 'utf8'));
  const recent = log.recent(2000)
    .map((line) => `${new Date(line.t).toISOString()} [${line.level}] ${line.text}`)
    .join('\n');
  zip.addFile('launcher.log', Buffer.from(recent, 'utf8'));
  const taskHistory = payload && payload.taskHistory;
  if (typeof taskHistory === 'string' && taskHistory.length > 2 && taskHistory.length < 2 * 1024 * 1024) {
    try { JSON.parse(taskHistory); zip.addFile('task-history.json', Buffer.from(taskHistory, 'utf8')); } catch {}
  }
  for (const crash of [path.join(__dirname, '..', 'crash.log'), path.join(path.dirname(app.getPath('exe')), 'crash.log')]) {
    try {
      if (fs.existsSync(crash)) { zip.addLocalFile(crash, '', 'crash.log'); break; }
    } catch {}
  }
  try {
    const dir = path.join(app.getPath('userData'), 'logs', 'instances');
    const files = fs.readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.log'))
      .map((name) => { try { return { name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }; } catch { return null; } })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 20);
    for (const file of files) {
      try { zip.addLocalFile(path.join(dir, file.name), 'instances'); } catch {}
    }
  } catch {}
  zip.writeZip(save.filePath);
  try { shell.showItemInFolder(save.filePath); } catch {}
  return { ok: true, file: save.filePath };
});
ipcMain.handle('game:openLog', async () => {
  // 游戏日志文件在实例目录 logs/ 下；打开最近运行的实例目录
  const dirs = gameDirs();
  if (dirs.length) shell.openPath(dirs[0].path);
  return true;
});
ipcMain.handle('game:copyCommand', (_e, payload) => {
  const id = core.safe.assertVersionId(String((payload && payload.id) || ''));
  const dir = String((payload && payload.dir) || settingsLib.all().mcDir);
  const built = core.launch.build(id, { sourceDir: dir });
  clipboard.writeText(built.command);
  return true;
});

log.info(`STMCL ${app.getVersion()} 启动（GPU 兼容标记：${settingsLib.all().gpuFallback ? '开' : '关'}）`);
