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

  await test('发布扫描包含 NeoForge 本地生成库，安装后恢复到共享 libraries', async () => {
    const domainpacks = require('../main/core/domainpacks');
    const id = 'NeoForge Local Libs Test';
    const inst = path.join(mcDir, 'versions', id);
    fs.mkdirSync(path.join(inst, 'mods'), { recursive: true });
    fs.writeFileSync(path.join(inst, 'mods', 'test.jar'), smallJar());
    fs.writeFileSync(path.join(inst, `${id}.json`), JSON.stringify({
      id,
      type: 'release',
      mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
      arguments: {
        game: [
          '--fml.mcVersion', '1.21.1',
          '--fml.neoFormVersion', '20240808.144430',
          '--fml.neoForgeVersion', '21.1.248',
        ],
        jvm: [],
      },
      libraries: [],
    }));
    const localLibs = {
      'net/neoforged/neoforge/21.1.248/neoforge-21.1.248-client.jar': Buffer.from('neo-client'),
      'net/neoforged/neoforge/21.1.248/neoforge-21.1.248-universal.jar': Buffer.from('neo-universal'),
      'net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar': Buffer.from('neo-srg'),
      'net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-extra.jar': Buffer.from('neo-extra'),
    };
    for (const [rel, data] of Object.entries(localLibs)) {
      const p = path.join(mcDir, 'libraries', rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
    }
    const scan = await domainpacks.scanInstance(mcDir, id);
    for (const rel of Object.keys(localLibs)) {
      assert.ok(scan.files.some((item) => item.path === `libraries/${rel}`), '发布扫描应包含 ' + rel);
    }
    // 模拟玩家下载：包内 libraries/ 落到实例目录，共享 libraries 里还没有这些文件
    for (const [rel, data] of Object.entries(localLibs)) {
      const packed = path.join(inst, 'libraries', rel);
      fs.mkdirSync(path.dirname(packed), { recursive: true });
      fs.writeFileSync(packed, data);
      fs.unlinkSync(path.join(mcDir, 'libraries', rel));
    }
    const meta = JSON.parse(fs.readFileSync(path.join(inst, `${id}.json`), 'utf8'));
    const copied = await domainpacks.materializeLocalLibraries(mcDir, inst, meta);
    assert.equal(copied, 4, '应恢复 4 个 NeoForge 本地库到共享 libraries');
    for (const [rel, data] of Object.entries(localLibs)) {
      assert.deepEqual(fs.readFileSync(path.join(mcDir, 'libraries', rel)), data, '恢复内容应一致：' + rel);
    }
  });

  await test('分片上传遇到 409 后从文件头重发正确分片', async () => {
    const http = require('http');
    const crypto = require('crypto');
    const domainpacks = require('../main/core/domainpacks');
    const CHUNK = 8 * 1024 * 1024;
    const data = Buffer.alloc(CHUNK + 1024);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
    const file = path.join(tmpRoot, 'retry-blob.bin');
    fs.writeFileSync(file, data);
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    const requests = [];
    let failedOnce = false;
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const url = new URL(req.url, 'http://127.0.0.1');
        const offset = Number(url.searchParams.get('offset'));
        requests.push({ offset, body });
        res.setHeader('Content-Type', 'application/json');
        if (offset === CHUNK && !failedOnce) {
          failedOnce = true;
          res.statusCode = 409;
          res.end(JSON.stringify({ ok: false, error: { code: 'upload_gap', message: '上传分片不连续，请重新上传' } }));
          return;
        }
        if (failedOnce && offset === 0) {
          res.end(JSON.stringify({ ok: true, data: { done: true, size: data.length } }));
          return;
        }
        res.end(JSON.stringify({ ok: true, data: { done: false, received: offset + body.length } }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await domainpacks._internal.uploadBlob(
        { url: `http://127.0.0.1:${server.address().port}` },
        'spt_test_token',
        hash,
        file,
        data.length,
        () => {}
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.equal(requests.length, 3, '第一块 + 第二块失败 + 重新上传第一块');
    assert.equal(requests[0].offset, 0);
    assert.equal(requests[1].offset, CHUNK);
    assert.equal(requests[2].offset, 0, '失败后应从 offset=0 重试');
    assert.deepEqual(requests[2].body, data.subarray(0, CHUNK), '重试必须发送第一块而不是上一块的内容');
  });

  await test('分片上传可被信号取消', async () => {
    const http = require('http');
    const crypto = require('crypto');
    const domainpacks = require('../main/core/domainpacks');
    const data = Buffer.from('cancel-me');
    const file = path.join(tmpRoot, 'cancel-blob.bin');
    fs.writeFileSync(file, data);
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    let seenResolve;
    const seen = new Promise((resolve) => { seenResolve = resolve; });
    const server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        seenResolve();
        // 故意不结束响应，模拟正在上传中的请求
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const controller = new AbortController();
    let uploadError = null;
    try {
      const task = domainpacks._internal.uploadBlob(
        { url: `http://127.0.0.1:${server.address().port}` },
        'spt_test_token',
        hash,
        file,
        data.length,
        () => {},
        controller.signal
      );
      await seen;
      controller.abort();
      try { await task; } catch (e) { uploadError = e; }
    } finally {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    assert.ok(uploadError, '取消后上传应拒绝');
    assert.equal(uploadError.aborted, true, '应标记为 aborted');
    assert.ok(/已取消上传/.test(String(uploadError.message)), '错误信息应说明已取消上传');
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
    const progressEvents = [];
    try {
      await domainpacks.syncPackFiles({ url: 'http://127.0.0.1:9' }, { files: packFiles }, instDir, oldMarker, (p) => progressEvents.push(p));
    } finally {
      net.download = origDownload;
    }
    assert.ok(progressEvents.length > 0, '同步文件应上报进度');
    const lastProgress = progressEvents[progressEvents.length - 1];
    assert.equal(lastProgress.percent, 100, '同步结束应上报 100%');
    assert.ok(/%/.test(lastProgress.message) && /B\/s/.test(lastProgress.message), '进度文案应包含百分比和速率');
    assert.equal(typeof lastProgress.speed, 'number');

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

  await test('单层目录包裹的 CurseForge 整合包可识别并正确解包 overrides', async () => {
    const z = new AdmZip();
    const mc = '1.20.1-nested';
    const packRoot = 'NestedPack_Beta_1.2.3/';
    z.addFile(packRoot + 'manifest.json', Buffer.from(JSON.stringify({
      manifestType: 'minecraftModpack',
      name: 'Nested Pack',
      version: '1.2.3',
      minecraft: { version: mc, modLoaders: [{ id: 'forge-47.4.10', primary: true }] },
      overrides: 'overrides',
      files: [],
    })));
    z.addFile(packRoot + 'modlist.html', Buffer.from('<ul></ul>'));
    z.addFile(packRoot + 'overrides/config/nested.cfg', Buffer.from('nested=1\n'));
    z.addFile(packRoot + 'overrides/mods/local-in-override.jar', smallJar());
    z.addFile(packRoot + 'overrides/options.txt', Buffer.from('fov:0.5\n'));
    z.addFile('__MACOSX/' + packRoot + '._manifest.json', Buffer.from('junk'));
    const zipNested = path.join(tmpRoot, 'nested-pack.zip');
    z.writeZip(zipNested);

    const info = modpack.inspect(zipNested);
    assert.equal(info.format, 'curseforge');
    assert.equal(info.rootPrefix, packRoot);
    assert.equal(info.name, 'Nested Pack');
    assert.equal(info.version, '1.2.3');
    assert.equal(info.mcVersion, mc);
    assert.equal(info.loader, 'Forge');
    assert.equal(info.loaderVersion, '47.4.10');
    assert.equal(info.modCount, 1, 'overrides/mods 下的 jar 应计入模组数');

    const nestedProgress = [];
    const result = await modpack.importPack(zipNested, info, {
      onProgress: (p) => nestedProgress.push(p),
      installVanilla: async (ver) => {
        const baseDir = path.join(mcDir, 'versions', ver);
        fs.mkdirSync(baseDir, { recursive: true });
        fs.writeFileSync(path.join(baseDir, `${ver}.jar`), smallJar());
        fs.writeFileSync(path.join(baseDir, `${ver}.json`), JSON.stringify({
          id: ver, type: 'release', mainClass: 'net.minecraft.client.main.Main',
          arguments: { game: [], jvm: [] }, libraries: [],
        }));
        return { ok: true };
      },
      installLoader: async (loader, ver, lv, instanceId) => {
        const instDir = path.join(mcDir, 'versions', instanceId);
        fs.mkdirSync(instDir, { recursive: true });
        fs.writeFileSync(path.join(instDir, `${instanceId}.json`), JSON.stringify({
          id: instanceId, inheritsFrom: ver, mainClass: 'net.minecraft.client.main.Main',
          arguments: { game: [], jvm: [] }, libraries: [],
        }));
      },
    });
    const overrideEvents = nestedProgress.filter((p) => p.stage === 'overrides');
    assert.ok(overrideEvents.length >= 2, '解包 overrides 应持续上报进度');
    assert.ok(overrideEvents.some((p) => /%/.test(p.message) && /B\/s/.test(p.message)), '解包进度应包含百分比与速率');
    assert.ok(overrideEvents.every((p) => typeof p.percent === 'number'));
    assert.equal(result.id, 'Nested Pack');
    const instDir = path.join(mcDir, 'versions', 'Nested Pack');
    assert.ok(fs.existsSync(path.join(instDir, 'config', 'nested.cfg')), 'overrides 应解到实例根目录');
    assert.ok(fs.existsSync(path.join(instDir, 'mods', 'local-in-override.jar')), 'overrides 里的 mods 应保留');
    assert.ok(fs.existsSync(path.join(instDir, 'options.txt')), 'overrides 根文件应解出');
    assert.ok(!fs.existsSync(path.join(instDir, 'NestedPack_Beta_1.2.3')), '不应把包裹目录解进实例');
    assert.ok(!fs.existsSync(path.join(mcDir, 'versions', mc)), '导入完成后应清理临时底座');
  });

  await test('单层目录包裹的裸目录整合包可识别并去掉包裹层解包', async () => {
    const z = new AdmZip();
    z.addFile('RawPack/mods/raw.jar', smallJar());
    z.addFile('RawPack/config/raw.cfg', Buffer.from('raw=1\n'));
    z.addFile('RawPack/stmcl-pack.json', Buffer.from(JSON.stringify({ name: 'Raw Nested' })));
    const rawZip = path.join(tmpRoot, 'raw-nested.zip');
    z.writeZip(rawZip);

    const info = modpack.inspect(rawZip);
    assert.equal(info.format, 'raw');
    assert.equal(info.rootPrefix, 'RawPack/');
    assert.equal(info.name, 'Raw Nested');
    assert.equal(info.modCount, 1);

    const result = await modpack.importPack(rawZip, info, { onProgress() {} });
    assert.equal(result.id, 'Raw Nested');
    const instDir = path.join(mcDir, 'versions', 'Raw Nested');
    assert.ok(fs.existsSync(path.join(instDir, 'mods', 'raw.jar')), '裸目录包的 mods 应解到实例根目录');
    assert.ok(fs.existsSync(path.join(instDir, 'config', 'raw.cfg')));
    assert.ok(!fs.existsSync(path.join(instDir, 'RawPack')), '不应残留包裹层目录');
    assert.ok(!fs.existsSync(path.join(instDir, '.swustmcl-importing')), '导入完成应移除进行中标记');
  });

  await test('整合包下载阶段上报百分比与下载速率', async () => {
    const http = require('http');
    const crypto = require('crypto');
    const jar = smallJar();
    const sha1 = crypto.createHash('sha1').update(jar).digest('hex');
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Length': jar.length });
      res.end(jar);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      const z = new AdmZip();
      z.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
        formatVersion: 1,
        name: 'Progress Pack',
        versionId: '1.0.0',
        dependencies: {},
        files: [{
          path: 'mods/hello.jar',
          hashes: { sha1 },
          fileSize: jar.length,
          downloads: [`http://127.0.0.1:${port}/hello.jar`],
        }],
      })));
      const mrpack = path.join(tmpRoot, 'progress-pack.mrpack');
      z.writeZip(mrpack);
      const info = modpack.inspect(mrpack);
      assert.equal(info.format, 'modrinth');
      const events = [];
      const result = await modpack.importPack(mrpack, info, { onProgress: (p) => events.push(p) });
      assert.equal(result.id, 'Progress Pack');
      assert.ok(fs.existsSync(path.join(mcDir, 'versions', 'Progress Pack', 'mods', 'hello.jar')));
      const downloadEvents = events.filter((p) => p.stage === 'files');
      assert.ok(downloadEvents.length >= 2, '下载开始与结束都应上报进度');
      assert.ok(downloadEvents.some((p) => /%/.test(p.message) && /\/s/.test(p.message)), '下载进度应包含百分比与速率');
      const last = downloadEvents[downloadEvents.length - 1];
      assert.equal(last.percent, 96, '下载完成后应进入收尾进度');
      assert.ok(last.speedText, '应带下载速率字段');
      assert.equal(last.stagePercent, 100, '应带当前阶段百分比');
      assert.equal(last.remaining, 0, '应带剩余文件数量');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('整合包导入并发执行：解包/Mod 下载/底座/加载器同时进行并合并进度', async () => {
    const http = require('http');
    const crypto = require('crypto');
    const jar = smallJar();
    const sha1 = crypto.createHash('sha1').update(jar).digest('hex');
    let modRequestedResolve;
    const modRequested = new Promise((resolve) => { modRequestedResolve = resolve; });
    const server = http.createServer((req, res) => {
      modRequestedResolve();
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Length': jar.length });
        res.end(jar);
      }, 120);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      const mc = '1.99.1-concurrent';
      const z = new AdmZip();
      z.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
        formatVersion: 1,
        name: 'Concurrent Pack',
        versionId: '1.0.0',
        dependencies: { minecraft: mc, forge: '47.4.10' },
        files: [{
          path: 'mods/concurrent-mod.jar',
          hashes: { sha1 },
          fileSize: jar.length,
          downloads: [`http://127.0.0.1:${port}/concurrent.jar`],
        }],
      })));
      z.addFile('overrides/config/concurrent.cfg', Buffer.from('a=1\n'));
      const zip = path.join(tmpRoot, 'concurrent-pack.mrpack');
      z.writeZip(zip);
      const info = modpack.inspect(zip);
      assert.equal(info.mcVersion, mc);
      assert.equal(info.loader, 'Forge');

      const events = [];
      let vanillaRunning = false;
      let modRequestedDuringBase = false;
      let loaderStartedWhileBaseRunning = false;
      const result = await modpack.importPack(zip, info, {
        onProgress: (p) => events.push({ t: Date.now(), ...p }),
        installVanilla: async (ver, onProgress) => {
          vanillaRunning = true;
          const vdir = path.join(mcDir, 'versions', ver);
          fs.mkdirSync(vdir, { recursive: true });
          fs.writeFileSync(path.join(vdir, `${ver}.jar`), smallJar());
          fs.writeFileSync(path.join(vdir, `${ver}.json`), JSON.stringify({
            id: ver, type: 'release', mainClass: 'net.minecraft.client.main.Main',
            arguments: { game: [], jvm: [] }, libraries: [],
          }));
          if (onProgress) onProgress({ stage: 'download', percent: 20, message: 'base downloading', done: 1, total: 4, speed: 100032, speedText: '100 KB/s' });
          modRequestedDuringBase = await Promise.race([
            modRequested.then(() => true),
            new Promise((resolve) => setTimeout(() => resolve(false), 2500)),
          ]);
          // 底座还在继续下其它文件时，加载器与 Mod 下载应已并行开始
          await new Promise((resolve) => setTimeout(resolve, 180));
          vanillaRunning = false;
          if (onProgress) onProgress({ stage: 'done', percent: 100, message: 'base done' });
          return { ok: true };
        },
        installLoader: async (loader, ver, lv, instanceId) => {
          loaderStartedWhileBaseRunning = vanillaRunning;
          await new Promise((resolve) => setTimeout(resolve, 160));
          const instDir = path.join(mcDir, 'versions', instanceId);
          fs.mkdirSync(instDir, { recursive: true });
          fs.writeFileSync(path.join(instDir, `${instanceId}.json`), JSON.stringify({
            id: instanceId, inheritsFrom: ver, mainClass: 'net.minecraft.client.main.Main',
            arguments: { game: [], jvm: [] }, libraries: [],
          }));
        },
      });
      assert.equal(result.id, 'Concurrent Pack');
      assert.ok(fs.existsSync(path.join(mcDir, 'versions', 'Concurrent Pack', 'mods', 'concurrent-mod.jar')));
      assert.ok(fs.existsSync(path.join(mcDir, 'versions', 'Concurrent Pack', 'config', 'concurrent.cfg')));
      assert.equal(modRequestedDuringBase, true, '底座安装期间 Mod 文件下载应已开始');
      assert.equal(loaderStartedWhileBaseRunning, true, '底座还在安装时加载器应已开始安装');

      const baseDoneIdx = events.findIndex((p) => p.stage === 'base' && p.stageDone);
      const fileStartIdx = events.findIndex((p) => p.stage === 'files');
      const loaderStartIdx = events.findIndex((p) => p.stage === 'loader');
      assert.ok(baseDoneIdx > 0, '应上报底座完成事件');
      assert.ok(fileStartIdx >= 0 && fileStartIdx < baseDoneIdx, 'Mod 下载应早于底座完成');
      assert.ok(loaderStartIdx >= 0 && loaderStartIdx < baseDoneIdx, '加载器安装应早于底座完成');
      const fileDone = events.filter((p) => p.stage === 'files').pop();
      assert.equal(fileDone.stageDone, true, '下载完成应标记 stageDone');
      assert.ok(fileDone.percent < 97, '导入阶段总进度封顶 96，收尾由校验阶段衔接');
      assert.ok(events.some((p) => p.stage === 'files' && Number.isFinite(Number(p.speed)) && /\/s$/.test(p.speedText || '')), '并发的每个事件应带合并速度');
      assert.ok(events.some((p) => p.stage === 'overrides' && Number.isFinite(Number(p.remaining))), '解包阶段应上报剩余数量');
      const verify = events.find((p) => p.stage === 'verify');
      assert.ok(verify && verify.percent === 97, '全部分线收尾后进入 97% 校验阶段');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('取消导入会清理未完成实例目录与本次安装的临时底座', async () => {
    const z = new AdmZip();
    const mc = '1.20.1-cancel-test';
    z.addFile('CancelPack/manifest.json', Buffer.from(JSON.stringify({
      manifestType: 'minecraftModpack',
      name: 'Cancel Pack',
      version: '1.0',
      minecraft: { version: mc, modLoaders: [{ id: 'forge-47.4.10', primary: true }] },
      overrides: 'overrides',
      files: [],
    })));
    z.addFile('CancelPack/overrides/config/a.cfg', Buffer.from('a=1\n'));
    const cancelZip = path.join(tmpRoot, 'cancel-pack.zip');
    z.writeZip(cancelZip);
    const info = modpack.inspect(cancelZip);

    const ctl = new AbortController();
    let thrown = null;
    try {
      await modpack.importPack(cancelZip, info, {
        signal: ctl.signal,
        onProgress() {},
        installVanilla: async (ver) => {
          const baseDir = path.join(mcDir, 'versions', ver);
          fs.mkdirSync(path.join(baseDir, 'natives'), { recursive: true });
          fs.writeFileSync(path.join(baseDir, `${ver}.jar`), smallJar());
          fs.writeFileSync(path.join(baseDir, `${ver}.json`), JSON.stringify({
            id: ver, type: 'release', mainClass: 'net.minecraft.client.main.Main',
            libraries: [],
          }));
          fs.writeFileSync(path.join(baseDir, 'natives', 'lwjgl.dll'), 'native');
          return { ok: true };
        },
        installLoader: async (loader, ver, lv, instanceId) => {
          const instDir = path.join(mcDir, 'versions', instanceId);
          fs.mkdirSync(path.join(instDir, 'mods'), { recursive: true });
          fs.writeFileSync(path.join(instDir, `${instanceId}.json`), JSON.stringify({
            id: instanceId, inheritsFrom: ver, libraries: [],
          }));
          fs.writeFileSync(path.join(instDir, 'mods', 'partial.jar.part'), 'partial');
          ctl.abort();
        },
      });
    } catch (e) { thrown = e; }
    assert.ok(thrown && thrown.aborted, '取消导入应抛出 cancelled/aborted 错误');
    assert.ok(!fs.existsSync(path.join(mcDir, 'versions', 'Cancel Pack')), '应删除未完成的实例目录及文件');
    assert.ok(!fs.existsSync(path.join(mcDir, 'versions', mc)), '应删除本次导入创建的临时底座');
    assert.ok(!fs.existsSync(path.join(mcDir, 'versions', mc, '.swustmcl-import-base')), '不应残留底座标记');
  });

  await test('发布批量上传：多个小文件合并为一个请求并校验协议', async () => {
    const http = require('http');
    const crypto = require('crypto');
    const domainpacks = require('../main/core/domainpacks');
    const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
    const srcDir = path.join(tmpRoot, 'batch-files');
    fs.mkdirSync(srcDir, { recursive: true });
    const entries = [
      { path: 'config/a.txt', data: Buffer.from('alpha') },
      { path: 'config/b.txt', data: Buffer.from('bravo-bravo') },
    ].map((item) => {
      const file = path.join(srcDir, item.path.replace(/\//g, '_'));
      fs.writeFileSync(file, item.data);
      return { ...item, file, size: item.data.length, hash: sha256(item.data) };
    });
    const planned = domainpacks._internal.planBlobBatches(entries);
    assert.equal(planned.length, 1, '小文件应合并为一批');
    const bigItems = Array.from({ length: 5 }, () => ({ size: 1024 * 1024, hash: 'x' }));
    assert.equal(domainpacks._internal.planBlobBatches(bigItems).length, 2, '超过 4MB 应拆批');

    let seen = null;
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen = {
          method: req.method,
          url: req.url,
          token: req.headers['x-swustmcl-publish-token'],
          body: Buffer.concat(chunks),
        };
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { done: true, stored: entries.length, count: entries.length } }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await domainpacks._internal.uploadBlobBatch(
        { url: `http://127.0.0.1:${server.address().port}` },
        'spt_test_token',
        entries
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.ok(seen, '服务端应收到批量上传请求');
    assert.equal(seen.method, 'PUT');
    assert.equal(seen.url, '/api/plugins/launcher-domain/admin/pack/blob-batch');
    assert.equal(seen.token, 'spt_test_token');
    assert.equal(seen.body.subarray(0, 4).toString('ascii'), 'SMBL');
    assert.equal(seen.body.readUInt32BE(4), 2);
    let pos = 8;
    for (const item of entries) {
      assert.equal(seen.body.subarray(pos, pos + 64).toString('ascii'), item.hash);
      pos += 64;
      const size = seen.body.readUInt32BE(pos);
      pos += 4;
      assert.equal(size, item.size);
      assert.deepEqual(seen.body.subarray(pos, pos + size), item.data);
      pos += size;
    }
    assert.equal(pos, seen.body.length);
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  summary();
}

run().catch((e) => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  console.error(e);
  process.exit(1);
});
