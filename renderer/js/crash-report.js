'use strict';
/**
 * 游戏启动失败 / 崩溃 / 冲突错误弹窗：
 * 提取可读原因，提供「复制错误信息」「导出失败日志」「关闭」。
 */
(function () {
  const { h } = window.Dom;
  let activeModal = null;
  let lastKey = '';
  let lastAt = 0;

  function cleanError(error) {
    return String((error && error.message) || error || '')
      .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
      .replace(/^Error:\s*/, '')
      .trim();
  }

  function stripLogPrefix(line) {
    return String(line || '')
      .replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '')
      .replace(/\s+$/, '');
  }

  function currentSessionLines(lines) {
    const list = Array.isArray(lines) ? lines.map(String) : [];
    let start = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (/\[启动器\]\s*启动游戏[:：]/.test(list[i])) { start = i; break; }
    }
    if (start >= 0) return list.slice(start);
    return list;
  }

  const RULES = [
    {
      kind: 'config',
      title: '模组冲突 / 缺少依赖',
      block: 7,
      re: /Incompatible mods? found|Missing or unsupported mandatory dependencies|Mod resolution failed|Mod .* requires|requires (?:mod|version|any version of)|Incompatible mod set|Mod file .* needs|依赖不完整|缺少.*(?:前置|依赖|模组)|模组冲突|模组不兼容|版本不兼容/i,
    },
    {
      kind: 'config',
      title: '模组重复安装',
      block: 4,
      re: /Duplicate mods?|duplicated mod|duplicate mod|重复安装|重复的模组/i,
    },
    {
      kind: 'config',
      title: '模组 Mixin 冲突',
      block: 4,
      re: /MixinTransformerError|Mixin apply failed|InvalidInjectionException|Mixin.*(?:Exception|Error)|Mixin config .* failed/i,
    },
    {
      kind: 'memory',
      title: '内存不足',
      block: 2,
      re: /OutOfMemoryError|Java heap space|Direct buffer memory|GC overhead limit|insufficient memory|内存不足/i,
    },
    {
      kind: 'java',
      title: 'Java / 模组版本不兼容',
      block: 4,
      re: /UnsupportedClassVersionError|Unsupported major\.minor|NoClassDefFoundError|ClassNotFoundException|NoSuchMethodError|NoSuchFieldError|AbstractMethodError|IncompatibleClassChangeError|LinkageError/i,
    },
    {
      kind: 'graphics',
      title: '显卡 / 图形驱动异常',
      block: 3,
      re: /EXCEPTION_ACCESS_VIOLATION|EXCEPTION_STACK_OVERFLOW|A fatal error has been detected by the Java Runtime|SIGSEGV|OpenGL|GLFW|WGL|Pixel format not accelerated|Failed to create window|显卡驱动/i,
    },
    {
      kind: 'crash',
      title: '游戏运行异常',
      block: 3,
      re: /Exception in thread|Caused by:|java\.lang\.[\w.$]*(?:Exception|Error)|\[(?:main|Render thread|Server thread|modloading-worker-\d+)\/(?:ERROR|FATAL)\]|\bFATAL\b|A crash occurred|游戏崩溃/i,
    },
  ];

  function classify(message, lines) {
    const cleanMsg = cleanError(message);
    const textLines = (lines || []).map(stripLogPrefix);
    for (const rule of RULES) {
      if (cleanMsg && rule.re.test(cleanMsg)) {
        return { kind: rule.kind, title: rule.title, reason: cleanMsg, excerpt: cleanMsg };
      }
      let idx = -1;
      for (let i = textLines.length - 1; i >= 0; i--) {
        if (rule.re.test(textLines[i])) { idx = i; break; }
      }
      if (idx >= 0) {
        const block = [];
        const max = Math.min(textLines.length, idx + (rule.block || 2));
        for (let i = idx; i < max; i++) {
          const line = textLines[i].trim();
          if (!line) break;
          if (i > idx && /^\s+at\s+/.test(textLines[i])) break;
          block.push(line);
          if (block.length >= 7) break;
        }
        const reason = block.join('\n').slice(0, 800) || textLines[idx];
        return { kind: rule.kind, title: rule.title, reason, excerpt: reason };
      }
    }

    // 兜底：取最近一条像错误/异常的日志；没有则使用传入的退出信息
    for (let i = textLines.length - 1; i >= 0; i--) {
      const line = textLines[i].trim();
      if (!line) continue;
      if (/游戏进程退出|\bINFO\]|^\s*at\s+/i.test(line)) continue;
      if (/ERROR|FATAL|Exception|Error|崩溃|失败|conflict|incompatible/i.test(line)) {
        return { kind: 'crash', title: '游戏运行异常', reason: line.slice(0, 800), excerpt: line.slice(0, 800) };
      }
    }
    const fallback = cleanMsg || textLines.slice(-1)[0] || '游戏进程异常退出';
    return { kind: 'crash', title: '游戏异常退出', reason: fallback, excerpt: fallback };
  }

  function launchTargetFromStorage() {
    try {
      const t = JSON.parse(localStorage.getItem('swustmcl.launchTarget') || 'null');
      return t && t.id ? t : {};
    } catch { return {}; }
  }

  function buildCopyText(report) {
    const time = new Date().toLocaleString('zh-CN', { hour12: false });
    const rows = [
      '星启 STMCL 错误报告',
      '时间：' + time,
    ];
    if (report.id) rows.push('实例：' + report.id);
    if (report.dir) rows.push('实例目录：' + report.dir);
    if (report.exitCode !== null && report.exitCode !== undefined) rows.push('退出码：' + report.exitCode);
    rows.push('类型：' + report.title);
    rows.push('原因：' + (report.reason || '未知'));
    rows.push('');
    rows.push('── 最近日志（最后 ' + Math.min(150, report.lines.length || 0) + ' 行）──');
    const logTail = report.lines && report.lines.length
      ? report.lines.slice(-150)
      : ['（本次启动尚未生成游戏日志，可能在校验/准备阶段就已失败）'];
    rows.push(...logTail);
    return rows.join('\n');
  }

  function showDialog(report) {
    if (activeModal) {
      try { activeModal.close(null); } catch {}
      activeModal = null;
    }
    const copyText = buildCopyText(report);
    const logText = report.lines && report.lines.length
      ? report.lines.slice(-80).join('\n')
      : '';
    const dialogTitle = report.dialogTitle || (report.kind === 'launch' ? '游戏启动失败' : '游戏崩溃');
    let copyBtn = null;
    let exportBtn = null;
    let closeBtn = null;
    let exporting = false;
    const exportLabel = '导出失败日志';

    const body = (el) => {
      el.append(
        h('div.crash-reason', null,
          h('div.crash-reason-icon', { 'aria-hidden': 'true' }, '!'),
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('div.crash-reason-title', null, report.title || '游戏运行异常'),
            h('div.crash-reason-text', null, report.reason || '未知错误'),
          ),
        ),
      );
      const metaBits = [];
      if (report.id) metaBits.push('实例：' + report.id);
      if (report.exitCode !== null && report.exitCode !== undefined) metaBits.push('退出码：' + report.exitCode);
      metaBits.push('时间：' + new Date().toLocaleString('zh-CN', { hour12: false }));
      el.append(h('div.crash-meta', null, metaBits.map((t) => h('span.badge', null, t))));
      if (logText) {
        el.append(
          h('div.crash-log-label', null, '最近日志'),
          h('pre.crash-log', null, logText),
        );
      } else {
        el.append(h('div.crash-log-empty', null,
          '这次失败发生在启动预检阶段，尚未生成游戏进程日志；导出时会把本次错误摘要和启动器最近记录一并写入文件。'));
      }
    };

    const modal = window.Modal.open({
      title: dialogTitle,
      size: 'lg',
      dismissible: true,
      body,
      footer: [
        closeBtn = h('button.btn.pressable', {
          type: 'button',
          onclick: () => modal.close(false),
        }, '关闭'),
        copyBtn = h('button.btn.pressable', {
          type: 'button',
          onclick: async () => {
            try {
              await window.smcl.clipboardWrite(copyText);
              window.Toast.success('错误信息已复制');
            } catch (e) {
              window.Toast.error('复制失败：' + cleanError(e));
            }
          },
        }, '复制错误信息'),
        exportBtn = h('button.btn.btn-primary.pressable', {
          type: 'button',
          onclick: async () => {
            if (exporting) return;
            exporting = true;
            const old = exportBtn.textContent;
            exportBtn.disabled = true;
            exportBtn.textContent = '正在导出…';
            try {
              let r = null;
              if (window.smcl.exportCrashLog) {
                r = await window.smcl.exportCrashLog({
                  id: report.id || '',
                  dir: report.dir || '',
                  exitCode: report.exitCode === undefined ? null : report.exitCode,
                  title: report.title || '',
                  reason: report.reason || '',
                  report: copyText,
                  lines: report.lines || [],
                });
              } else if (window.smcl.instanceLogExport && report.id && report.dir) {
                r = await window.smcl.instanceLogExport(report.dir, report.id);
              } else {
                throw new Error('当前环境不支持导出日志');
              }
              if (r && r.ok) {
                window.Toast.success('失败日志已导出：' + r.file, 6500);
              } else if (r && r.canceled) {
                // 用户取消了保存
              } else {
                throw new Error((r && r.error) || '导出未完成');
              }
            } catch (e) {
              window.Toast.error('导出失败：' + cleanError(e));
            } finally {
              exporting = false;
              exportBtn.disabled = false;
              exportBtn.textContent = old || exportLabel;
            }
          },
        }, exportLabel),
      ],
    });
    activeModal = modal;
    modal.then(() => { if (activeModal === modal) activeModal = null; });
    return modal;
  }

  function openReport(opts) {
    const raw = opts || {};
    const lines = Array.isArray(raw.lines) ? raw.lines : [];
    const analysis = classify(raw.message || raw.reason, lines);
    const title = raw.title || (raw.kind === 'launch' && analysis.title === '游戏异常退出' ? '启动失败' : analysis.title);
    const report = {
      kind: raw.kind || 'crash',
      dialogTitle: raw.dialogTitle || '',
      title,
      reason: raw.reason || analysis.reason,
      lines,
      id: raw.id || '',
      dir: raw.dir || '',
      exitCode: raw.exitCode === undefined ? null : raw.exitCode,
    };
    const key = report.id + '|' + report.exitCode + '|' + report.reason.slice(0, 80);
    const now = Date.now();
    if (key === lastKey && now - lastAt < 2500) return null;
    lastKey = key;
    lastAt = now;
    return showDialog(report);
  }

  function showError(error, opts = {}) {
    const message = cleanError(error);
    if (!message || /已取消启动/.test(message)) return null;
    const target = launchTargetFromStorage();
    const id = opts.id || target.id || '';
    const dir = opts.dir || target.dir || '';
    return openReport({
      kind: opts.kind || 'launch',
      dialogTitle: opts.dialogTitle || '游戏启动失败',
      title: opts.title || '',
      message,
      lines: opts.lines || [],
      id,
      dir,
      exitCode: opts.exitCode,
    });
  }

  async function fetchSessionLines(id, dir) {
    if (!id || !window.smcl || !window.smcl.instanceLog) return [];
    try {
      const r = await window.smcl.instanceLog(dir || '', id, 320);
      const lines = r && Array.isArray(r.lines) ? r.lines : [];
      return currentSessionLines(lines).slice(-300);
    } catch { return []; }
  }

  async function handleExit(payload = {}) {
    const id = String(payload.id || '');
    const dir = String(payload.dir || '');
    const code = payload.code;
    const signal = payload.signal || '';
    const why = '游戏进程异常退出（退出码 ' + (code === null || code === undefined ? (signal || '未知') : code) + '）';
    const lines = await fetchSessionLines(id, dir);
    const modal = openReport({
      kind: 'crash',
      dialogTitle: '游戏崩溃',
      message: why,
      lines,
      id,
      dir,
      exitCode: code === undefined ? null : code,
    });
    return Boolean(modal);
  }

  async function handleGameError(payload = {}) {
    const id = String(payload.id || '');
    const dir = String(payload.dir || '');
    const message = cleanError(payload.message || '游戏进程错误');
    const lines = await fetchSessionLines(id, dir);
    const modal = openReport({
      kind: 'crash',
      dialogTitle: '游戏进程错误',
      message,
      lines,
      id,
      dir,
      exitCode: null,
    });
    return Boolean(modal);
  }

  window.CrashReport = { showError, handleExit, handleGameError, openReport, classify };
})();
