'use strict';
/**
 * 依赖修复测试：继承底座的 client.jar 不重复下载、下载源顺序、进度字段与本地 HTTP 下载。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { test, assert, summary } = require('./lib');

const tmpRoot = fs.mkdtempSync(path.join(path.join(__dirname, '.tmp'), 'smcl-repair-'));
const electronMock = {
  app: {
    isPackaged: false,
    getVersion: () => '1.0.0',
    getPath: () => tmpRoot,
  },
  safeStorage: { isEncryptionAvailable: () => false },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};

const settings = require('../main/core/settings');
settings.init();

const repair = require('../main/core/repair');

const ZIP_HEAD = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);
const baseJar = Buffer.concat([ZIP_HEAD, Buffer.alloc(56)]);
const libJar = Buffer.concat([ZIP_HEAD, crypto.randomBytes(128)]);

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}

(async () => {
  console.log('—— 依赖修复');
  const mcDir = path.join(tmpRoot, 'game');
  const baseId = '1.21.1';
  const loaderId = 'neoforge-21.1.248';
  const baseDir = path.join(mcDir, 'versions', baseId);
  const loaderDir = path.join(mcDir, 'versions', loaderId);
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, `${baseId}.jar`), baseJar);
  writeJson(path.join(baseDir, `${baseId}.json`), {
    id: baseId,
    mainClass: 'net.minecraft.client.main.Main',
    downloads: {
      client: {
        url: 'https://piston-data.mojang.com/v1/objects/abc/client.jar',
        size: baseJar.length,
        sha1: '',
      },
    },
    libraries: [],
  });

  const libSha1 = crypto.createHash('sha1').update(libJar).digest('hex');
  const { server, port } = await serve((req, res) => {
    if (req.url === '/net/example/lib/1.0/lib-1.0.jar') {
      res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Length': libJar.length });
      res.end(libJar);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  writeJson(path.join(loaderDir, `${loaderId}.json`), {
    id: loaderId,
    inheritsFrom: baseId,
    mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
    libraries: [
      {
        name: 'net.example:lib:1.0',
        downloads: {
          artifact: {
            path: 'net/example/lib/1.0/lib-1.0.jar',
            url: `http://127.0.0.1:${port}/net/example/lib/1.0/lib-1.0.jar`,
            size: libJar.length,
            sha1: libSha1,
          },
        },
      },
    ],
  });

  await test('继承底座已有 client.jar 时不再把临时加载器版本判为缺 client.jar', () => {
    const r = repair.check(mcDir, loaderId);
    // 只缺新加载器的 1 个库；不应该多出 1 个 neoforge-21.1.248.jar
    assert.equal(r.missing.length, 1, `缺失项: ${r.missing.map((x) => x.name).join(', ')}`);
    assert.equal(r.missing[0].name, 'net.example:lib:1.0');
    assert.ok(!r.missing.some((x) => x.name === `${loaderId}.jar`), '不应要求临时版本自己的 client.jar');
  });

  await test('继承底座 client.jar 真的缺失时才要求补下', () => {
    const jarPath = path.join(baseDir, `${baseId}.jar`);
    const saved = fs.readFileSync(jarPath);
    fs.unlinkSync(jarPath);
    const r = repair.check(mcDir, loaderId);
    assert.ok(r.missing.some((x) => x.name === `${loaderId}.jar`), '父版本 jar 不存在时应补 client.jar');
    fs.writeFileSync(jarPath, saved);
  });

  await test('补全库时上报进度、速率、剩余文件数量并成功下载', async () => {
    const events = [];
    const r = await repair.fix(mcDir, loaderId, (p) => events.push(p), 'mojang');
    assert.equal(r.remaining.length, 0, `未补齐: ${JSON.stringify(r.remaining)}`);
    const dest = path.join(mcDir, 'libraries', 'net', 'example', 'lib', '1.0', 'lib-1.0.jar');
    assert.ok(fs.existsSync(dest), '库文件应下载到 libraries');
    assert.equal(crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex'), libSha1);
    assert.ok(events.length >= 1, '应至少上报一次进度');
    const last = events[events.length - 1];
    assert.equal(last.done, 1, '当前完成 1 个文件');
    assert.equal(last.total, 1, '总共 1 个任务');
    assert.equal(last.remaining, 0, '剩余 0 个文件');
    assert.equal(typeof last.speedText, 'string');
    assert.ok(/\/s$/.test(last.speedText), `speedText 应为速率: ${last.speedText}`);
    assert.ok(typeof last.message === 'string' && last.message.includes('下载缺失文件'), `message: ${last.message}`);
    assert.equal(last.percent, 100);
  });

  await test('下载源顺序：NeoForge Maven 自家库优先镜像，通用库优先 Maven Central，Mojang 资源优先官方', () => {
    const neo = repair.urlCandidates('https://maven.neoforged.net/releases/net/neoforged/bus/8.0.5/bus-8.0.5.jar', 'mojang');
    assert.ok(neo[0].startsWith('https://bmclapi2.bangbang93.com/maven/'), 'NeoForge 自家库应优先 BMCLAPI');
    assert.ok(neo[1].startsWith('https://maven.neoforged.net/'), '官方源作为兜底');

    const asm = repair.urlCandidates('https://maven.neoforged.net/releases/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar', 'mojang');
    assert.ok(asm[0].startsWith('https://repo1.maven.org/maven2/org/ow2/asm/'), '通用库优先 Maven Central 避免 BMCLAPI 节点慢速');
    assert.ok(asm[1].startsWith('https://bmclapi2.bangbang93.com/maven/'), 'Maven Central 失败后回退 BMCLAPI');

    const piston = repair.urlCandidates('https://piston-data.mojang.com/v1/objects/abc/client.jar', 'mojang');
    assert.equal(piston[0], 'https://piston-data.mojang.com/v1/objects/abc/client.jar', '默认优先官方');
    assert.equal(piston[1], 'https://bmclapi2.bangbang93.com/v1/objects/abc/client.jar');

    const pistonMirror = repair.urlCandidates('https://piston-data.mojang.com/v1/objects/abc/client.jar', 'bmcl');
    assert.ok(pistonMirror[0].startsWith('https://bmclapi2.bangbang93.com/'), '显式选镜像时优先 BMCLAPI');

    const lib = repair.urlCandidates('https://libraries.minecraft.net/net/x/y.jar', 'mojang');
    assert.equal(lib[0], 'https://libraries.minecraft.net/net/x/y.jar');
  });

  server.close();
  summary();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
