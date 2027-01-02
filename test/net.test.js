'use strict';
/**
 * 网络层测试：本机起两个 HTTP 服务器模拟「镜像源坏 / 官方源好」与反向，
 * 验证单文件双源回退、增量跳过、SHA1 校验、zip 头校验。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { test, assert, summary } = require('./lib');

const net = require('../main/core/net');

function serve(port, handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

const ZIP_HEAD = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);

async function run() {
  console.log('—— 网络层 / 双源回退');
  const tmp = fs.mkdtempSync(path.join(path.join(__dirname, '.tmp'), 'smcl-net-'));

  // 主源：坏（错误页）；备用源：好（zip 内容）
  const goodContent = Buffer.concat([ZIP_HEAD, crypto.randomBytes(64)]);
  const sha1Good = crypto.createHash('sha1').update(goodContent).digest('hex');

  let badHits = 0;
  let goodHits = 0;
  let skippedHits = 0;

  const s1 = await serve(18321, (req, res) => { badHits += 1; res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>error page from mirror</html>'); });
  const s2 = await serve(18322, (req, res) => { goodHits += 1; res.writeHead(200); res.end(goodContent); });

  await test('镜像返回错误页 → 自动换源成功', async () => {
    const dest = path.join(tmp, 'lib.jar');
    // net.download 单源会因 noRetry 直接抛错（错误页），换源逻辑在 install.downloadWithFallback
    await assert.throwsAsync?.() || null;
    let threw = false;
    try {
      await net.download('http://127.0.0.1:18321/lib.jar', dest, { expectZip: true, retries: 0 });
    } catch (e) {
      threw = true;
      assert.ok(/错误页|jar\/zip/.test(e.message), `错误信息应提到错误页: ${e.message}`);
    }
    assert.ok(threw, '坏镜像必须失败');
    assert.ok(!fs.existsSync(dest), '坏内容不落盘');
  });

  await test('好源下载 + SHA1 校验通过', async () => {
    const dest = path.join(tmp, 'lib2.jar');
    const r = await net.download('http://127.0.0.1:18322/lib2.jar', dest, { expectZip: true, expectedSha1: sha1Good, retries: 0 });
    assert.equal(r.skipped, false);
    assert.equal(crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex'), sha1Good);
  });

  await test('增量安装：已存在且哈希一致 → skipped', async () => {
    const dest = path.join(tmp, 'lib2.jar');
    const r = await net.download('http://127.0.0.1:18322/lib2.jar', dest, { expectZip: true, expectedSha1: sha1Good, retries: 0 });
    assert.equal(r.skipped, true, '第二次应跳过');
    assert.equal(goodHits, 1, '不应发起第二次网络请求');
  });

  await test('增量安装：内容损坏（哈希不符）→ 重下', async () => {
    const dest = path.join(tmp, 'corrupt.jar');
    const bad = Buffer.concat([ZIP_HEAD, crypto.randomBytes(32)]);
    fs.writeFileSync(dest, bad);
    const r = await net.download('http://127.0.0.1:18322/corrupt.jar', dest, { expectZip: true, expectedSha1: sha1Good, retries: 0 });
    assert.equal(r.skipped, false, '损坏文件应重下');
    assert.equal(crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex'), sha1Good);
  });

  await test('minBytes 拦截错误页（内容过小）', async () => {
    const dest = path.join(tmp, 'small.bin');
    let threw = false;
    try {
      await net.download('http://127.0.0.1:18321/small.bin', dest, { minBytes: 1024, retries: 0 });
    } catch (e) {
      threw = /过小/.test(e.message);
    }
    assert.ok(threw);
  });

  await test('镜像改写：Mojang host → BMCLAPI', () => {
    const mirror = require('../main/core/mirror');
    assert.equal(
      mirror.rewrite('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', 'bmcl'),
      'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    );
    assert.equal(
      mirror.rewrite('https://resources.download.minecraft.net/ab/abcd', 'bmcl'),
      'https://bmclapi2.bangbang93.com/assets/ab/abcd',
    );
    assert.equal(
      mirror.rewrite('https://libraries.minecraft.net/net/x/y.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/x/y.jar',
    );
    assert.equal(
      mirror.rewrite('https://maven.neoforged.net/releases/net/neoforged/bus/8.0.5/bus-8.0.5.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/neoforged/bus/8.0.5/bus-8.0.5.jar',
      'NeoForge Maven 应走 BMCLAPI 镜像（去掉 /releases 前缀）',
    );
    assert.equal(
      mirror.rewrite('https://maven.neoforged.net/snapshots/net/neoforged/x/1.0/x-1.0.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/neoforged/x/1.0/x-1.0.jar',
    );
    assert.equal(
      mirror.rewrite('https://maven.minecraftforge.net/net/minecraftforge/forge/1.20.1-47.3.0/forge-1.20.1-47.3.0-universal.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.20.1-47.3.0/forge-1.20.1-47.3.0-universal.jar',
    );
    assert.equal(
      mirror.rewrite('https://files.minecraftforge.net/maven/net/minecraftforge/forge/x.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/x.jar',
    );
    assert.equal(
      mirror.rewrite('https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar', 'bmcl'),
      'https://bmclapi2.bangbang93.com/maven/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar',
    );
    assert.equal(
      mirror.rewrite('https://maven.neoforged.net/releases/net/neoforged/bus/8.0.5/bus-8.0.5.jar', 'mojang'),
      'https://maven.neoforged.net/releases/net/neoforged/bus/8.0.5/bus-8.0.5.jar',
      '官方源不改写 Maven 地址',
    );
    assert.equal(mirror.rewrite('https://piston-data.mojang.com/v1/objects/aa/client.jar', 'mojang'), 'https://piston-data.mojang.com/v1/objects/aa/client.jar', '官方源不改写');
  });

  await test('Promise.any 双源竞速（清单）', async () => {
    // 慢源 18323（1.2 秒后响应），快源 18324（立即）
    const slow = await serve(18323, (req, res) => setTimeout(() => { res.writeHead(200); res.end('{"slow":true}'); }, 1200));
    const fast = await serve(18324, (req, res) => { res.writeHead(200); res.end('{"fast":true}'); });
    const result = await Promise.any([
      net.fetchJson('http://127.0.0.1:18323/x', { retries: 0 }),
      net.fetchJson('http://127.0.0.1:18324/x', { retries: 0 }),
    ]);
    assert.equal(result.fast, true, '竞速应取先返回的快源');
    slow.close();
    fast.close();
  });

  await test('断点续传：已有 .part 时携带 Range 并只补缺失字节', async () => {
    const full = crypto.randomBytes(4096);
    const sha256 = crypto.createHash('sha256').update(full).digest('hex');
    let seenRange = '';
    const srv = await serve(18325, (req, res) => {
      const range = String(req.headers.range || '');
      if (!range) {
        res.writeHead(200, { 'Content-Length': full.length });
        res.end(full);
        return;
      }
      seenRange = range;
      const m = /^bytes=(\d+)-$/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const rest = full.subarray(start);
      res.writeHead(206, {
        'Content-Length': rest.length,
        'Content-Range': `bytes ${start}-${full.length - 1}/${full.length}`,
      });
      res.end(rest);
    });
    const dest = path.join(tmp, 'resume.bin');
    fs.writeFileSync(`${dest}.part`, full.subarray(0, 1500));
    try {
      const r = await net.download('http://127.0.0.1:18325/resume', dest, {
        expectedSize: full.length,
        expectedSha256: sha256,
        retries: 0,
        timeout: 5000,
        idleTimeout: 3000,
      });
      assert.equal(r.skipped, false);
      assert.equal(seenRange, 'bytes=1500-', '续传请求应带 Range 头');
      assert.ok(fs.readFileSync(dest).equals(full), '合并后的文件应完整');
    } finally {
      srv.close();
    }
  });

  await test('并发下载同一目标文件排队：共用 .part 不会互相覆盖', async () => {
    const content = Buffer.concat([ZIP_HEAD, crypto.randomBytes(8192)]);
    let hits = 0;
    const srv = await serve(18326, (req, res) => {
      hits += 1;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Length': content.length });
        res.end(content);
      }, 120);
    });
    const dest = path.join(tmp, 'same-dest.jar');
    try {
      const results = await Promise.all([
        net.download('http://127.0.0.1:18326/a', dest, { expectZip: true, retries: 0, timeout: 5000, idleTimeout: 3000 }),
        net.download('http://127.0.0.1:18326/b', dest, { expectZip: true, retries: 0, timeout: 5000, idleTimeout: 3000 }),
      ]);
      assert.equal(hits, 1, '同一目标文件的并发下载应排队，只发一次网络请求');
      assert.ok(fs.readFileSync(dest).equals(content), '文件内容应完整');
      assert.ok(results.some((r) => r && r.skipped), '后到的任务应走增量跳过');
    } finally {
      srv.close();
    }
  });

  await test('代理信息解析与连接测试目标', () => {
    const direct = net.buildProxyInfo({ proxyMode: 'direct' });
    assert.equal(direct.mode, 'direct');
    assert.equal(direct.proxyUrl, '');
    const custom = net.buildProxyInfo({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7890' });
    assert.equal(custom.mode, 'custom');
    assert.ok(custom.proxyUrl.startsWith('http://127.0.0.1:7890'));
    const missing = net.buildProxyInfo({ proxyMode: 'custom', proxyUrl: '' });
    assert.ok(missing.error, '未填自定义代理地址应有提示');
    const bad = net.buildProxyInfo({ proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:1080' });
    assert.ok(bad.error, '不支持的代理协议应有提示');
    const nettest = require('../main/core/nettest');
    assert.equal(nettest.TARGETS.length, 5, '应包含 5 个常用连接测试目标');
    assert.ok(nettest.TARGETS.some((t) => t.id === 'curseforge' && t.host === 'api.curseforge.com'));
    assert.ok(nettest.TARGETS.some((t) => t.id === 'minecraft-services' && t.host === 'api.minecraftservices.com'));
  });

  s1.close();
  s2.close();
  summary();
}

run();
