'use strict';
/** Prism/MultiMC 实例包（GTNH 等）识别与导入测试 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const AdmZip = require('adm-zip');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stmcl-prism-'));
const electronMock = {
  app: {
    isPackaged: false,
    getVersion: () => '1.0.1-beta.1',
    getPath: (key) => (key === 'exe' ? path.join(tmpRoot, 'STMCL.exe') : tmpRoot),
    relaunch() {}, exit() {}, disableHardwareAcceleration() {}, whenReady: () => Promise.resolve(),
    on() {}, requestSingleInstanceLock: () => true, setPath() {},
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (v) => Buffer.from(v),
    decryptString: (v) => v.toString(),
  },
  BrowserWindow: class { constructor() { this.webContents = { on() {}, send() {} }; } loadFile() {} on() {} show() {} },
  ipcMain: { handle() {}, on() {} },
  dialog: {}, shell: {},
  Notification: class { static isSupported() { return false; } },
  clipboard: {}, protocol: {}, nativeImage: {}, net: {},
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return origLoad.call(this, request, parent, isMain);
};

const settingsLib = require('../main/core/settings');
const mcDir = path.join(tmpRoot, '.minecraft');
settingsLib.save({ mcDir });

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZR0sAAAAASUVORK5CYII=', 'base64');

function smallJar() {
  const z = new AdmZip();
  z.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\r\n'));
  return z.toBuffer();
}

const zipPath = path.join(tmpRoot, 'Test_Prism.zip');
function buildFixture() {
  const z = new AdmZip();
  z.addFile('Test Prism/instance.cfg', Buffer.from('InstanceType=OneSix\nname=Test GTNH\niconKey=packicon\n'));
  z.addFile('Test Prism/icons/packicon.png', PNG_1X1);
  z.addFile('Test Prism/mmc-pack.json', Buffer.from(JSON.stringify({
    formatVersion: 1,
    components: [
      { uid: 'net.minecraft', version: '1.7.10' },
      { uid: 'net.minecraftforge', version: '10.13.4.1614' },
      { uid: 'com.example.local', version: '1.0' },
    ],
  })));
  z.addFile('Test Prism/patches/net.minecraft.json', Buffer.from(JSON.stringify({
    uid: 'net.minecraft', version: '1.7.10', order: -2,
    mainClass: 'net.minecraft.client.main.Main',
    assetIndex: { id: '1.7.10' },
    minecraftArguments: '--username ${auth_player_name} --version ${version_name} --gameDir ${game_directory}',
    compatibleJavaMajors: [17, 21],
    libraries: [],
  })));
  z.addFile('Test Prism/patches/net.minecraftforge.json', Buffer.from(JSON.stringify({
    uid: 'net.minecraftforge', version: '10.13.4.1614', order: 5,
    mainClass: 'com.gtnewhorizons.retrofuturabootstrap.Main',
    '+tweakers': ['cpw.mods.fml.common.launcher.FMLTweaker'],
    libraries: [{ name: 'com.example:local:1.0:patches', 'MMC-hint': 'local' }],
  })));
  z.addFile('Test Prism/patches/com.example.local.json', Buffer.from(JSON.stringify({
    uid: 'com.example.local', version: '1.0', order: 100,
    mainClass: 'com.gtnewhorizons.retrofuturabootstrap.MainStartOnFirstThread',
    '+jvmArgs': ['-Dfoo=bar'],
    '+traits': ['FirstThreadOnMacOS'],
  })));
  z.addFile('Test Prism/libraries/local-1.0-patches.jar', smallJar());
  z.addFile('Test Prism/.minecraft/mods/test.jar', smallJar());
  z.addFile('Test Prism/.minecraft/config/a.cfg', Buffer.from('hello=1\n'));
  z.addFile('Test Prism/.minecraft/logs/skip.log', Buffer.from('skip'));
  z.writeZip(zipPath);
}

async function run() {
  console.log('—— Prism/MultiMC 实例包');
  buildFixture();
  const modpack = require('../main/core/modpack');
  const prismpack = require('../main/core/prismpack');

  await test('识别 Prism 实例包元数据', () => {
    const info = modpack.inspect(zipPath);
    assert.equal(info.format, 'prism');
    assert.equal(info.name, 'Test GTNH');
    assert.equal(info.mcVersion, '1.7.10');
    assert.equal(info.loader, 'Forge');
    assert.equal(info.loaderVersion, '10.13.4.1614');
    assert.equal(info.modCount, 1);
    assert.ok(String(info.icon || '').startsWith('data:image/png;base64,'), '应读取 Prism iconKey 自定义图标');
  });

  await test('Modrinth 整合包读取自定义图标', () => {
    const z = new AdmZip();
    z.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
      formatVersion: 1, name: 'Icon Pack', versionId: '1.0', dependencies: { minecraft: '1.20.1' }, files: [],
    })));
    z.addFile('icon.png', PNG_1X1);
    const p = path.join(tmpRoot, 'icon-pack.mrpack');
    z.writeZip(p);
    const info = modpack.inspect(p);
    assert.equal(info.format, 'modrinth');
    assert.ok(String(info.icon || '').startsWith('data:image/png;base64,'), '应读取根目录 icon.png');
  });

  await test('按 patches 合成自定义版本 JSON', () => {
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries();
    const found = prismpack.detect(zip, entries);
    const prep = prismpack.prepare(found.pkg, entries, { instanceId: 'Test GTNH', baseMeta: {} });
    const meta = prep.meta;
    assert.equal(meta.mainClass, 'com.gtnewhorizons.retrofuturabootstrap.MainStartOnFirstThread');
    assert.ok(meta.arguments.game.includes('--tweakClass'), '应带 tweaker');
    assert.ok(meta.arguments.game.includes('cpw.mods.fml.common.launcher.FMLTweaker'), 'tweaker 名称');
    assert.ok(meta.arguments.jvm.includes('-Dfoo=bar'), '应合并 +jvmArgs');
    assert.ok(meta.arguments.jvm.includes('${classpath}'), '应带 classpath');
    assert.equal(meta.javaVersion.majorVersion, 17);
    assert.deepEqual(meta.javaVersion.compatibleMajors, [17, 21]);
    assert.deepEqual(prep.localCopies.map((x) => x.destRel), ['com/example/local/1.0/local-1.0-patches.jar']);
  });

  await test('Java 选择支持兼容主版本列表', () => {
    const java = require('../main/core/java');
    const picked21 = java.pick([{ major: 21, path: 'j21' }], 17, [17, 21, 25, 26]);
    assert.equal(picked21.path, 'j21');
    const picked26 = java.pick([{ major: 8, path: 'j8' }, { major: 26, path: 'j26' }], 17, [17, 21, 25, 26]);
    assert.equal(picked26.path, 'j26');
  });

  await test('纯 natives 分类器库不误报主 jar 缺失', () => {
    const repair = require('../main/core/repair');
    const id = '1.7.10-old-libs';
    const vdir = path.join(mcDir, 'versions', id);
    fs.mkdirSync(vdir, { recursive: true });
    const clsRel = 'org/lwjgl/lwjgl/lwjgl-platform/2.9.1/lwjgl-platform-2.9.1-natives-windows.jar';
    fs.mkdirSync(path.dirname(path.join(mcDir, 'libraries', clsRel)), { recursive: true });
    fs.writeFileSync(path.join(mcDir, 'libraries', clsRel), smallJar());
    fs.writeFileSync(path.join(vdir, `${id}.json`), JSON.stringify({
      id, type: 'release', mainClass: 'net.minecraft.client.main.Main',
      minecraftArguments: '--username ${auth_player_name}',
      libraries: [{
        name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.1',
        downloads: { classifiers: { 'natives-windows': { path: clsRel, url: 'https://libraries.minecraft.net/' + clsRel, size: 0, sha1: '' } } },
        natives: { windows: 'natives-windows' },
      }],
    }));
    const pre = repair.check(mcDir, id);
    assert.ok(pre.ok, '不应把仅有 classifiers 的库当主 jar 检查：' + pre.missing.map((x) => x.name).join(','));
  });

  await test('依赖库下载国内镜像优先', () => {
    const prismpack = require('../main/core/prismpack');
    const forgeUrl = 'https://maven.minecraftforge.net/net/minecraftforge/forge/1.7.10-10.13.4.1614-1.7.10/forge-1.7.10-10.13.4.1614-1.7.10-universal.jar';
    const scalaUrl = 'https://maven.minecraftforge.net/org/scala-lang/scala-library/2.11.1/scala-library-2.11.1.jar';
    const forgeUrls = prismpack._internal.candidateUrls(forgeUrl, 'bmcl');
    const scalaUrls = prismpack._internal.candidateUrls(scalaUrl, 'bmcl');
    assert.equal(forgeUrls[0], 'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.7.10-10.13.4.1614-1.7.10/forge-1.7.10-10.13.4.1614-1.7.10-universal.jar');
    assert.ok(scalaUrls[0].startsWith('https://maven.aliyun.com/repository/public/org/scala-lang/'), 'Scala 走阿里云镜像');
  });

  await test('导入 Prism 实例并生成可通过体检的实例', async () => {
    const info = modpack.inspect(zipPath);
    let vanillaCalled = false;
    const result = await modpack.importPack(zipPath, info, {
      onProgress() {},
      installVanilla: async (mc, onProgress) => {
        vanillaCalled = true;
        const vdir = path.join(mcDir, 'versions', mc);
        fs.mkdirSync(vdir, { recursive: true });
        fs.writeFileSync(path.join(vdir, `${mc}.jar`), smallJar());
        fs.writeFileSync(path.join(vdir, `${mc}.json`), JSON.stringify({
          id: mc, type: 'release', mainClass: 'net.minecraft.client.main.Main',
          minecraftArguments: '--username ${auth_player_name}',
          assetIndex: { id: mc }, assets: mc,
          downloads: { client: { url: 'https://launcher.mojang.com/v1/objects/x/client.jar', sha1: '', size: 0 } },
          libraries: [],
        }));
        if (onProgress) onProgress({ percent: 50, message: 'base' });
        return { ok: true };
      },
    });
    assert.equal(result.id, 'Test GTNH');
    assert.ok(vanillaCalled, '应自动安装缺失的原版底座');
    const inst = path.join(mcDir, 'versions', 'Test GTNH');
    const meta = JSON.parse(fs.readFileSync(path.join(inst, 'Test GTNH.json'), 'utf8'));
    assert.equal(meta.mainClass, 'com.gtnewhorizons.retrofuturabootstrap.MainStartOnFirstThread');
    assert.ok(fs.existsSync(path.join(mcDir, 'libraries', 'com', 'example', 'local', '1.0', 'local-1.0-patches.jar')), '本地库应复制到 libraries');
    assert.ok(fs.existsSync(path.join(inst, 'mods', 'test.jar')), 'mods 应解包');
    assert.ok(fs.existsSync(path.join(inst, 'config', 'a.cfg')), 'config 应解包');
    assert.ok(!fs.existsSync(path.join(inst, 'logs', 'skip.log')), 'logs 应跳过');
    assert.ok(!fs.existsSync(path.join(mcDir, 'versions', '1.7.10')), '临时原版底座应清理');
    const instMeta = JSON.parse(fs.readFileSync(path.join(inst, 'swustmcl-instance.json'), 'utf8'));
    assert.equal(instMeta.packIcon, 'swustmcl-pack-icon.png', '应记录整合包图标文件');
    assert.ok(fs.existsSync(path.join(inst, 'swustmcl-pack-icon.png')), '应落盘整合包图标');
    const versions = require('../main/core/versions');
    const listed = versions.listInstalled([{ path: mcDir, name: '主目录', kind: 'primary' }]);
    const foundInst = listed.find((v) => v.id === 'Test GTNH');
    assert.ok(foundInst && String(foundInst.icon || '').startsWith('data:image/png;base64,'), '实例列表应返回自定义图标');
    const repair = require('../main/core/repair');
    const pre = repair.check(mcDir, 'Test GTNH');
    assert.ok(pre.ok, '导入后依赖体检应通过：' + pre.missing.map((x) => x.name).join(','));
  });

  await test('发布扫描包含 Prism 本地依赖库，安装后恢复到共享 libraries', async () => {
    const domainpacks = require('../main/core/domainpacks');
    const inst = path.join(mcDir, 'versions', 'Test GTNH');
    const scan = await domainpacks.scanInstance(mcDir, 'Test GTNH');
    const rel = 'libraries/com/example/local/1.0/local-1.0-patches.jar';
    const found = scan.files.find((item) => item.path === rel);
    assert.ok(found, '实例扫描应包含共享 libraries 中的本地依赖库');
    assert.ok(found.size > 0 && /^[0-9a-f]{64}$/.test(found.hash), '本地库应有大小和 SHA-256');
    const libPath = path.join(mcDir, 'libraries', 'com', 'example', 'local', '1.0', 'local-1.0-patches.jar');
    const sourceBytes = fs.readFileSync(libPath);
    // 模拟其他玩家安装：包内 libraries/ 被解到实例目录，共享 libraries 还没有该文件
    const packedPath = path.join(inst, 'libraries', 'com', 'example', 'local', '1.0', 'local-1.0-patches.jar');
    fs.mkdirSync(path.dirname(packedPath), { recursive: true });
    fs.writeFileSync(packedPath, sourceBytes);
    fs.unlinkSync(libPath);
    const meta = JSON.parse(fs.readFileSync(path.join(inst, 'Test GTNH.json'), 'utf8'));
    const copied = await domainpacks.materializeLocalLibraries(mcDir, inst, meta);
    assert.equal(copied, 1);
    assert.deepEqual(fs.readFileSync(libPath), sourceBytes, '应恢复到共享 libraries 且内容一致');
    const repair = require('../main/core/repair');
    assert.ok(repair.check(mcDir, 'Test GTNH').ok, '恢复后依赖体检应通过');
  });

  await test('整合包更新只替换必要文件并保留玩家光影、地图与投影', async () => {
    const crypto = require('crypto');
    const net = require('../main/core/net');
    const domainpacks = require('../main/core/domainpacks');
    const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
    const instDir = path.join(tmpRoot, 'sync-update-inst');
    fs.mkdirSync(instDir, { recursive: true });
    const put = (rel, buf) => {
      const p = path.join(instDir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buf);
    };
    const read = (rel) => fs.readFileSync(path.join(instDir, rel));

    const oldKeepMod = Buffer.from('old-keep-mod');
    const newKeepMod = Buffer.from('new-keep-mod');
    const oldRemovedMod = Buffer.from('old-removed-mod');
    const addedMod = Buffer.from('added-mod');
    const oldPackCfg = Buffer.from('pack-cfg-old');
    const newPackCfg = Buffer.from('pack-cfg-new');
    const oldUserCfg = Buffer.from('user-cfg-old');
    const userCfg = Buffer.from('user-cfg-local-edit');
    const oldPackShader = Buffer.from('pack-shader-old');
    const playerShader = Buffer.from('player-shader-local');
    const newPackShader = Buffer.from('pack-shader-new');
    const playerMap = Buffer.from('player-map-data');
    const playerProjection = Buffer.from('player-litematica');
    const oldScript = Buffer.from('old-kubejs-script');
    const newShaderAdded = Buffer.from('pack-new-shader');
    const playerOptions = Buffer.from('options.txt player keybinds');
    const packOptions = Buffer.from('options.txt pack default');
    const playerConflux = Buffer.from('player-waypoint-data');
    const oldConflux = Buffer.from('player-old-annotation');
    const newConflux = Buffer.from('pack-waypoint-new');
    const newConfluxAdded = Buffer.from('pack-annotation-added');
    const playerExtraMod = Buffer.from('player-added-mod');
    const playerExtraCfg = Buffer.from('player-added-config');

    put('mods/keep.jar', oldKeepMod);
    put('mods/old.jar', oldRemovedMod);
    put('mods/player-extra.jar', playerExtraMod);
    put('config/pack.cfg', oldPackCfg);
    put('config/user.cfg', userCfg);
    put('config/player-addon.toml', playerExtraCfg);
    put('options.txt', playerOptions);
    put('shaderpacks/mine.zip', playerShader);
    put('xaero/map.dat', playerMap);
    put('schematics/build.litematic', playerProjection);
    put('confluxmap/waypoints/player.json', playerConflux);
    put('confluxmap/old-annotation.json', oldConflux);
    put('kubejs/old.js', oldScript);

    const oldMarker = { files: [
      { path: 'mods/keep.jar', hash: sha(oldKeepMod), size: oldKeepMod.length },
      { path: 'mods/old.jar', hash: sha(oldRemovedMod), size: oldRemovedMod.length },
      { path: 'config/pack.cfg', hash: sha(oldPackCfg), size: oldPackCfg.length },
      { path: 'config/user.cfg', hash: sha(oldUserCfg), size: oldUserCfg.length },
      { path: 'shaderpacks/mine.zip', hash: sha(oldPackShader), size: oldPackShader.length },
      { path: 'schematics/build.litematic', hash: sha(playerProjection), size: playerProjection.length },
      { path: 'confluxmap/waypoints/player.json', hash: sha(playerConflux), size: playerConflux.length },
      { path: 'confluxmap/old-annotation.json', hash: sha(oldConflux), size: oldConflux.length },
      { path: 'kubejs/old.js', hash: sha(oldScript), size: oldScript.length },
    ] };
    const packContents = new Map([
      ['mods/keep.jar', newKeepMod],
      ['mods/added.jar', addedMod],
      ['config/pack.cfg', newPackCfg],
      ['config/user.cfg', Buffer.from('pack-user-cfg-new')],
      ['options.txt', packOptions],
      ['shaderpacks/mine.zip', newPackShader],
      ['shaderpacks/newpack.zip', newShaderAdded],
      ['xaero/map.dat', Buffer.from('pack-map-new')],
      ['schematics/build.litematic', Buffer.from('pack-projection-new')],
      ['confluxmap/waypoints/player.json', newConflux],
      ['confluxmap/new-annotation.json', newConfluxAdded],
    ]);
    const packFiles = [...packContents.entries()].map(([rel, buf]) => ({ path: rel, hash: sha(buf), size: buf.length }));
    const byHash = new Map([...packContents.entries()].map(([rel, buf]) => [sha(buf), buf]));
    const downloads = [];
    const origDownload = net.download;
    net.download = async (url, dest, opts = {}) => {
      const hash = new URL(url).searchParams.get('hash');
      downloads.push(hash);
      const buf = byHash.get(hash);
      if (!buf) throw new Error('unexpected blob ' + hash);
      if (opts.expectedSha256 && opts.expectedSha256 !== sha(buf)) throw new Error('hash mismatch');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    };
    try {
      await domainpacks.syncPackFiles({ url: 'http://127.0.0.1:9' }, { files: packFiles }, instDir, oldMarker, null);
    } finally {
      net.download = origDownload;
    }

    assert.deepEqual(read('mods/keep.jar'), newKeepMod, '模组版本变化应替换');
    assert.deepEqual(read('mods/added.jar'), addedMod, '新增模组应下载');
    assert.ok(!fs.existsSync(path.join(instDir, 'mods', 'old.jar')), '整合包移除的模组应删除');
    assert.deepEqual(read('mods/player-extra.jar'), playerExtraMod, '玩家自己添加的模组应保留');
    assert.deepEqual(read('config/pack.cfg'), newPackCfg, '玩家未修改的旧配置应随更新');
    assert.deepEqual(read('config/user.cfg'), userCfg, '玩家修改过的配置应保留');
    assert.deepEqual(read('config/player-addon.toml'), playerExtraCfg, '玩家自行新增的配置/数据文件应保留');
    assert.deepEqual(read('options.txt'), playerOptions, '玩家设置与快捷键文件应保留，不被包覆盖');
    assert.deepEqual(read('shaderpacks/mine.zip'), playerShader, '玩家光影文件应保留，不被包覆盖');
    assert.deepEqual(read('shaderpacks/newpack.zip'), newShaderAdded, '本地缺失的新增光影应补入');
    assert.deepEqual(read('xaero/map.dat'), playerMap, '玩家地图数据不应被覆盖');
    assert.deepEqual(read('schematics/build.litematic'), playerProjection, '玩家投影文件不应被覆盖');
    assert.deepEqual(read('confluxmap/waypoints/player.json'), playerConflux, '玩家路径点/地图数据不应被覆盖');
    assert.deepEqual(read('confluxmap/old-annotation.json'), oldConflux, '玩家旧地图标注文件即使不在新包也应保留');
    assert.deepEqual(read('confluxmap/new-annotation.json'), newConfluxAdded, '本地缺失的新增地图文件应补入');
    assert.ok(!fs.existsSync(path.join(instDir, 'kubejs', 'old.js')), '未修改的旧包脚本应随更新移除');
    const keepHash = sha(newKeepMod);
    assert.ok(downloads.includes(keepHash), '变化的模组应实际下载');
    assert.ok(!downloads.includes(sha(newPackShader)), '已有玩家光影不应下载替换');
    assert.ok(!downloads.includes(sha(packOptions)), '已有玩家设置/快捷键不应下载替换');
    assert.ok(!downloads.includes(sha(newConflux)), '已有玩家路径点数据不应下载替换');
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  summary();
}

run().catch((e) => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  console.error(e);
  process.exit(1);
});
