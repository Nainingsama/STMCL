'use strict';
/**
 * 内存优化：参考 PCL 的清理流程，使用随启动器附带的原生小工具（main/bin/stmcl-mem.exe）
 * 直接调用 Windows API（不经过 PowerShell）：
 *   1. 逐个进程调用 PSAPI EmptyWorkingSet，把可访问进程的工作集换出；
 *   2. 清理系统文件缓存；
 *   3. 通过 NtSetSystemInformation(SystemMemoryListInformation) 清空系统工作集、
 *      刷新已修改页面列表、释放普通与低优先级待机列表。
 * 手动“内存优化”会用 UAC 重新拉起启动器自身（STMCL.exe --memory）以管理员身份运行，
 * 由管理员进程执行上述原生清理，并通过临时输出文件回报实时进度；启动前优化默认不弹
 * UAC，若启动器本身已以管理员身份运行仍会执行完整的系统级清理。全程不结束任何进程。
 */
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const PHASE_LABELS = {
  elevate: '等待管理员授权',
  prepare: '准备内存优化',
  processes: '整理进程工作集',
  filecache: '清理系统文件缓存',
  system: '整理系统工作集与已修改内存',
  standby: '释放待机内存',
  done: '优化完成',
};

function helperExePath() {
  let p = path.join(__dirname, '..', 'bin', 'stmcl-mem.exe');
  if (p.includes('app.asar')) p = p.replace('app.asar', 'app.asar.unpacked');
  return p;
}

function usage() {
  const total = os.totalmem();
  const free = os.freemem();
  return { total, free, used: Math.max(0, total - free) };
}

/**
 * 执行内存优化。
 * @param {{ timeoutMs?: number, signal?: AbortSignal, onProgress?: Function, tmpDir?: string, elevate?: boolean, exePath?: string }|number} [options]
 * @param {AbortSignal} [legacySignal]
 */
function freeWorkingSets(options = {}, legacySignal) {
  let opts = options;
  if (typeof options === 'number' || options === undefined) {
    opts = { timeoutMs: options, signal: legacySignal };
  } else if (!options || typeof options !== 'object') {
    opts = {};
  }
  const useElevated = Boolean(opts.elevate);
  const defaultTimeout = useElevated ? 90000 : 30000;
  const timeoutMs = Math.max(3000, Number(opts.timeoutMs) || defaultTimeout);
  const signal = opts.signal || null;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const tmpDir = opts.tmpDir ? String(opts.tmpDir) : os.tmpdir();
  const before = usage();
  const startedAt = Date.now();

  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({
        ok: false, processes: 0, total: 0, before, after: before, freed: 0, freedMB: 0,
        durationMs: 0, error: '已取消',
      });
      return;
    }

    const stamp = `${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const outPath = path.join(tmpDir, `stmcl-mem-out-${stamp}.log`);
    const jobPath = path.join(tmpDir, 'mem-optimize-job.json');
    const tempFiles = useElevated ? [outPath, jobPath] : [outPath];
    const removeTemp = () => {
      for (const file of tempFiles) {
        try { fs.unlinkSync(file); } catch {}
      }
    };

    let settled = false;
    let child = null;
    let timer = null;
    let ticker = null;
    let onAbort = null;
    let lineBuffer = '';
    let resultLine = null;
    let phase = useElevated ? 'elevate' : 'prepare';
    let percent = 0;
    let compiled = true;
    let stderr = '';
    let fileSeen = 0;

    const emitProgress = (payload) => {
      if (!onProgress) return;
      try { onProgress(payload); } catch {}
    };
    const emitLive = () => {
      if (!onProgress) return;
      emitProgress({
        phase,
        label: PHASE_LABELS[phase] || PHASE_LABELS.prepare,
        percent,
        before,
        usage: usage(),
      });
    };
    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (ticker) { clearInterval(ticker); ticker = null; }
      if (onAbort && signal) {
        try { signal.removeEventListener('abort', onAbort); } catch {}
      }
      onAbort = null;
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      removeTemp();
      resolve(result);
    };
    const handleLine = (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line) return;
      if (line.startsWith('STAGE|')) {
        const parts = line.split('|');
        if (parts[1] && PHASE_LABELS[parts[1]]) {
          phase = parts[1];
          emitLive();
        }
        return;
      }
      if (line.startsWith('PROGRESS|')) {
        const parts = line.split('|');
        if (parts[1] && PHASE_LABELS[parts[1]]) phase = parts[1];
        const pct = Number(parts[2]);
        if (Number.isFinite(pct)) percent = Math.min(100, Math.max(percent, pct));
        emitLive();
        return;
      }
      if (line.startsWith('RESULT|') || line.startsWith('COMPILE_FAIL')) {
        resultLine = line;
      }
    };
    const pollOutputFile = () => {
      let content = '';
      try { content = fs.readFileSync(outPath, 'utf8'); } catch { return; }
      if (content.length <= fileSeen) return;
      lineBuffer += content.slice(fileSeen);
      fileSeen = content.length;
      let idx;
      while ((idx = lineBuffer.indexOf('\n')) >= 0) {
        const line = lineBuffer.slice(0, idx);
        lineBuffer = lineBuffer.slice(idx + 1);
        handleLine(line);
      }
    };

    const finishFromState = (code) => {
      if (resultLine && resultLine.startsWith('COMPILE_FAIL')) compiled = false;
      const after = usage();
      const freed = Math.max(0, after.free - before.free);
      const parts = resultLine && resultLine.startsWith('RESULT|') ? resultLine.split('|') : [];
      const num = (i) => Math.max(0, parseInt(parts[i] || '0', 10) || 0);
      const flag = (i) => parts[i] === '1';
      const ok = compiled && parts.length >= 10;
      let error = '';
      if (!ok) {
        if (code === 1223) error = '已取消管理员授权';
        else if (!compiled) error = '优化脚本初始化失败';
        else if (!resultLine && useElevated) error = '未获得管理员权限，已取消优化';
        else error = `内存优化未能完成` + (code ? `（退出码 ${code}）` : '');
      }
      const result = {
        ok,
        processes: num(1),
        total: num(2),
        before,
        after,
        freed,
        freedMB: Math.round(freed / 1048576),
        durationMs: Date.now() - startedAt,
        elevated: useElevated,
        privileges: { profile: flag(3), quota: flag(4) },
        system: {
          fileCache: flag(5),
          emptyWorkingSets: flag(6),
          flushModified: flag(7),
          purgeStandby: flag(8),
          purgeLowStandby: flag(9),
        },
        error,
      };
      if (result.error && stderr.trim() && !result.error.includes(stderr.trim().slice(0, 80))) {
        result.detail = stderr.trim().slice(0, 300);
      }
      phase = 'done';
      percent = 100;
      emitProgress({
        phase, label: PHASE_LABELS.done, percent: 100, before, usage: after, freed, result,
      });
      finish(result);
    };

    try {
      try { fs.mkdirSync(tmpDir, { recursive: true }); } catch {}
      const helper = helperExePath();
      if (!fs.existsSync(helper)) throw new Error('内存优化组件缺失：' + helper);
      if (useElevated) {
        fs.writeFileSync(jobPath, JSON.stringify({ out: outPath, createdAt: Date.now() }), 'utf8');
        const exePath = opts.exePath || process.execPath;
        child = spawn(helper, ['--elevate', '--exe', exePath, '--params', '--memory'], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } else {
        child = spawn(helper, ['--optimize', '--out', outPath], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      }
    } catch (e) {
      removeTemp();
      finish({
        ok: false, processes: 0, total: 0, before, after: usage(), freed: 0, freedMB: 0,
        durationMs: Date.now() - startedAt, error: String((e && e.message) || e),
      });
      return;
    }

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      const after = usage();
      finish({
        ok: false, processes: 0, total: 0, before, after, freed: 0, freedMB: 0,
        durationMs: Date.now() - startedAt, error: String((err && err.message) || err),
      });
    });
    child.on('close', (code) => {
      pollOutputFile();
      if (lineBuffer.trim()) {
        handleLine(lineBuffer);
        lineBuffer = '';
      }
      finishFromState(code);
    });

    ticker = setInterval(() => {
      pollOutputFile();
      emitLive();
    }, 140);
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      const after = usage();
      finish({
        ok: false, processes: 0, total: 0, before, after,
        freed: Math.max(0, after.free - before.free),
        freedMB: Math.round(Math.max(0, after.free - before.free) / 1048576),
        durationMs: Date.now() - startedAt,
        error: useElevated && !resultLine ? '等待管理员授权超时' : '内存优化超时',
      });
    }, timeoutMs);

    if (signal) {
      onAbort = () => {
        try { child.kill(); } catch {}
        const after = usage();
        finish({
          ok: false, processes: 0, total: 0, before, after,
          freed: Math.max(0, after.free - before.free),
          freedMB: Math.round(Math.max(0, after.free - before.free) / 1048576),
          durationMs: Date.now() - startedAt, error: '已取消',
        });
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** 按物理内存自动计算游戏分配量（MB）：物理内存的 35%，2G ~ 8G 之间取整到 512 */
function autoMemoryMB(totalBytes) {
  const totalMB = Math.floor(totalBytes / 1048576);
  const raw = Math.round((totalMB * 0.35) / 512) * 512;
  return Math.min(8192, Math.max(2048, raw));
}

/**
 * 实时自动分配：结合物理内存、当前可用内存和已安装模组数量动态计算。
 *   基础目标 = 物理内存 35%；模组越多额外加一点（256MB 起，按模组数每 8 个 +128MB，最多 +2GB）；
 *   同时不超过「可用内存 − 系统预留」，1024 ~ 8192 取整到 512。
 * 可用内存充足时贴近目标上限；内存紧张时自动让路，避免系统和游戏互相挤压。
 */
function autoMemoryFromUsage(modsCount = 0) {
  const total = os.totalmem();
  const free = os.freemem();
  const mods = Math.max(0, Math.floor(Number(modsCount) || 0));
  const baseByTotal = (total * 0.35) / 1048576;
  const modBoost = mods > 0 ? Math.min(2048, 256 + Math.ceil(mods / 8) * 128) : 0;
  const reserve = (mods > 0 ? 1.5 : 1.2) * 1024;
  const byFree = free / 1048576 - reserve;
  const raw = Math.min(baseByTotal + modBoost, Math.max(1024, byFree));
  const rec = Math.round(raw / 512) * 512;
  return Math.min(8192, Math.max(1024, rec));
}

module.exports = { freeWorkingSets, autoMemoryMB, autoMemoryFromUsage, usage, PHASE_LABELS, helperExePath };
