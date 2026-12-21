'use strict';
/**
 * 配置持久化 + 加密密钥存储。
 *
 * - settings：明文 JSON（不含任何令牌），userData/swustmcl-config.json
 * - secrets：令牌等敏感数据用 Electron safeStorage（Windows 上走 DPAPI，
 *   绑定当前系统用户）加密后写入 userData/secrets.bin，读不到密文时静默作废。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, safeStorage } = require('electron');

const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');

const BRAND_BLUE = '#1668dc'; // 校徽蓝（可被设置覆盖为跟随壁纸取色）

// 便携模式：默认游戏目录放在启动器同目录（与 PCL 一致，首次启动自动创建）
function portableMcDir() {
  try {
    const exeDir = path.dirname(app.getPath('exe'));
    if (exeDir && !/[\\/]node_modules[\\/]/.test(exeDir)) return path.join(exeDir, '.minecraft');
  } catch {}
  return path.join(APPDATA, '.minecraft');
}

const DEFAULTS = {
  rev: 0, // 设置写版本：渲染层用它丢弃迟到的旧 settings 事件/回包
  mcDir: portableMcDir(),
  extraDirs: [],
  removedDirs: [], // 用户从列表中移除的目录（即使被自动发现也隐藏，重新添加会恢复）
  autoCleanLogs: true, // 自动清理 30 天及以前的启动器日志文件
  dirNames: {}, // 自定义启动器/目录显示名：{ 'D:\\PCL\\.minecraft': 'PCL' }
  javaPath: '',
  memory: 4096,
  autoMemory: false, // 自动分配内存（物理内存 35%，2048~8192）
  autoFreeMemory: true, // 启动游戏前自动优化内存（整理工作集）
  downloadSource: 'auto', // auto（官方优先） | bmcl | mojang
  downloadThreads: 16,
  autoDownloadThreads: true, // 自动选择下载并发数（关闭后使用 downloadThreads）
  downloadSpeedLimitEnabled: false, // 限制下载速度
  downloadSpeedLimit: 4, // 下载限速（MB/s）
  doh: false, // DoH（DNS over HTTPS）：域名被污染/解析异常时开启
  playerName: 'Steve',
  jvmArgs: '',
  fullscreen: false,
  maximizeWindow: false,
  defaultGameLanguage: 'follow', // follow = 跟随启动器语言；否则为 Minecraft 语言代码（如 zh_cn / en_us）
  resolution: { enabled: true, width: 854, height: 480 },
  autoInstallPrerequisites: true, // 安装 Mod/资源时自动下载所需前置
  proxyMode: 'direct', // direct = 直连 | system = 系统代理 | custom = 自定义代理
  proxyUrl: '', // 自定义代理地址（http://host:port）
  proxyUsername: '', // 自定义代理认证用户名（密码保存在加密 secrets 中）
  proxyPasswordSet: false, // 是否已保存代理密码（仅标记，密码本身在加密 secrets 中）
  autoCheck: true, // 每 5 分钟后台检查新正式版
  autoUpdateCheck: true, // 检查启动器自身更新
  updateChannel: 'stable', // stable = 正式版 | beta = 测试版（设置页可切换）
  startView: 'home', // 启动时默认打开的页面
  hiddenNavViews: [], // 侧边栏隐藏的页面（首页与设置始终显示）
  onboardingDone: false, // 首次安装引导是否已完成
  domainOnboardingDone: false, // 首次切换到站点域后的域内容引导是否已完成
  homeMode: 'info', // info = 信息主页 | minimal = 极简主页
  homeMinimalStyle: 'floating', // 极简主页样式：panel = 侧栏面板 | classic = 经典居中 | floating = 右下悬浮
  homeMinimalWallpaper: false, // 极简模式是否显示壁纸（默认关闭）
  downloadCacheDir: '', // 下载缓存目录，留空 = userData/stmcl-cache
  gpuFallback: false, // GPU 进程崩溃后的兼容模式标记
  autoHideOnGame: true, // 启动游戏后隐藏到托盘，所有游戏退出后自动恢复
  autoFixInjectors: true, // 自动结束搜狗等输入法的注入型附加组件（防启动闪退）
  isolateByDefault: true, // 版本隔离：新安装默认每个实例的 gameDir 指向各自目录
  autoDownloadJava: true, // 新建实例与启动游戏时缺对应版本 Java 自动下载运行时
  theme: 'dark', // dark | light | oled | system
  liquidGlass: false, // 液态玻璃效果（半透明模糊玻璃界面）
  enhanceContrast: false, // 增强对比度（提高文字、边框与控件对比度）
  quickSwitch: true, // 首页启动卡片快捷切换实例与账户
  accent: 'brand', // brand | wallpaper | pink | orange | green | purple | cyan | red | gold | mint | indigo | lime | cocoa | slate
  wallpaper: {
    enabled: true,
    image: '', // 空 = 出厂默认壁纸（随包内置） // wallpapers/ 下的文件名
    fit: 'cover', // cover 铺满 | contain 完整 | stretch 拉伸
    mask: 'soft', // none | soft | top | bottom | vignette
    opacity: 0.6,
    blur: 0,
    dim: 0.35,
    ui: 0.78, // 卡片/侧栏玻璃不透明度
  },
  saveGroup: 'folder', // folder | version | time
  cfApiKey: '',
  msClientId: '', // 可选：自注册 Azure 应用 ID；留空走免注册 Live 通道
  loginMode: 'offline', // offline | msa
  lastSeenVersion: '',
  gpuHighPerf: false,
};

let configPath = null;
let secretsPath = null;
let cache = null;
// DPAPI 解密不便宜，启动阶段账户/令牌会被读取很多次；解密一次后常驻内存。
let secretsCache = null;

function init() {
  configPath = path.join(app.getPath('userData'), 'swustmcl-config.json');
  secretsPath = path.join(app.getPath('userData'), 'secrets.bin');
  cache = null;
  secretsCache = null;
  return load();
}

function load() {
  if (cache) return cache;
  let disk = {};
  try {
    if (configPath && fs.existsSync(configPath)) {
      disk = JSON.parse(fs.readFileSync(configPath, 'utf8')) || {};
    }
  } catch (e) {
    console.warn('[settings] 读取失败，使用默认值:', e.message);
    disk = {};
  }
  // 旧版默认并发是 8，静默升到 16（用户没主动改过的场景）
  if (disk.downloadThreads === 8) disk.downloadThreads = 16;
  cache = {
    ...DEFAULTS,
    ...disk,
    rev: Number.isFinite(Number(disk.rev)) ? Number(disk.rev) : 0,
    resolution: { ...DEFAULTS.resolution, ...(disk.resolution || {}) },
    wallpaper: { ...DEFAULTS.wallpaper, ...(disk.wallpaper || {}) },
  };
  // 旧版把未白名单字段按布尔值保存，javaPath 可能被写成 true
  if (typeof cache.javaPath !== 'string') cache.javaPath = '';
  if (typeof cache.autoHideOnGame !== 'boolean') cache.autoHideOnGame = true;
  return cache;
}

function all() {
  return load();
}

function save(patch = {}) {
  const prev = load();
  const next = { ...prev, ...patch, rev: (Number(prev.rev) || 0) + 1 };
  if (patch.resolution) next.resolution = { ...prev.resolution, ...patch.resolution };
  if (patch.wallpaper) next.wallpaper = { ...prev.wallpaper, ...patch.wallpaper };
  if (patch.extraDirs && !Array.isArray(patch.extraDirs)) next.extraDirs = load().extraDirs;
  cache = next;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    console.error('[settings] 写入失败:', e.message);
  }
  return next;
}

// ---------------------------------------------------------------- 加密存储
function readSecrets() {
  if (secretsCache) return secretsCache;
  try {
    if (!secretsPath || !fs.existsSync(secretsPath) || !safeStorage) {
      secretsCache = {};
      return secretsCache;
    }
    const raw = fs.readFileSync(secretsPath);
    if (!safeStorage.isEncryptionAvailable()) {
      secretsCache = {};
      return secretsCache;
    }
    const json = safeStorage.decryptString(raw);
    secretsCache = JSON.parse(json) || {};
    return secretsCache;
  } catch {
    // 密文损坏 / 换了系统用户：静默作废，要求重新登录
    secretsCache = {};
    return secretsCache;
  }
}

function writeSecrets(obj) {
  secretsCache = obj || {};
  try {
    if (!secretsPath) return;
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
      // 理论上 Windows 一定可用；不可用就不落盘，只留在内存
      return;
    }
    fs.mkdirSync(path.dirname(secretsPath), { recursive: true });
    fs.writeFileSync(secretsPath, safeStorage.encryptString(JSON.stringify(secretsCache)));
  } catch (e) {
    console.error('[settings] 密钥写入失败:', e.message);
  }
}

function getSecret(key) {
  return readSecrets()[key] || null;
}

function setSecret(key, value) {
  const all = readSecrets();
  const had = Object.prototype.hasOwnProperty.call(all, key);
  if (value === null || value === undefined) {
    if (!had) return;
    delete all[key];
  } else {
    // 启动时会反复“写回”同一个账户/令牌；值没变就不要触发 DPAPI 加密和磁盘写入。
    try {
      if (had && JSON.stringify(all[key]) === JSON.stringify(value)) return;
    } catch {}
    all[key] = value;
  }
  writeSecrets(all);
}

/** 确保游戏目录结构存在，返回绝对路径 */
function ensureGameDir() {
  const dir = load().mcDir;
  for (const sub of ['', 'versions', 'libraries', 'assets']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  return dir;
}

/** 重置所有启动器设置到默认值（保留 rev 递增；不触碰账号密钥、域、游戏与日志文件） */
function reset() {
  const prev = load();
  const next = {
    ...DEFAULTS,
    resolution: { ...DEFAULTS.resolution },
    wallpaper: { ...DEFAULTS.wallpaper },
    // 引导状态与已见版本属于内部进度，重置设置时保留，避免重置后又弹首次引导
    onboardingDone: prev.onboardingDone === true,
    domainOnboardingDone: prev.domainOnboardingDone === true,
    lastSeenVersion: prev.lastSeenVersion || '',
    rev: (Number(prev.rev) || 0) + 1,
  };
  cache = next;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    console.error('[settings] 重置写入失败:', e.message);
  }
  return next;
}

module.exports = { init, all, save, reset, ensureGameDir, getSecret, setSecret, DEFAULTS, BRAND_BLUE };
