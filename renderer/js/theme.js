'use strict';
/**
 * 主题联动：把设置（壁纸 + 主题色 + 玻璃参数）应用到 DOM。
 *
 * 壁纸来源有两类：
 *   - 导入壁纸：wall-*.png 文件名，经 smcl-wall:// 协议显示；
 *   - 内置预设：assets/default-wallpaper*.png。
 * 两者都参与“跟随壁纸取色”。主题按“当前实际显示的壁纸”缓存与切换，
 * 轮换、昼夜切换、清除导入图后都会自动重算，不会残留上一张图的配色。
 */
(function () {
  const BRAND_BLUE = '#1668dc';
  const DEFAULT_WALLPAPER = 'assets/default-wallpaper.png'; // 深色夜间出厂背景（19:00-08:00）
  const DEFAULT_WALLPAPER_DAY = 'assets/default-wallpaper-day.png'; // 深色白天出厂背景（08:00-19:00）
  const DEFAULT_WALLPAPER_LIGHT = 'assets/default-wallpaper-light.png'; // 浅色出厂背景（篝火草原）
  const PRESET_RE = /^assets\/default-wallpaper(?:-day|-light)?\.png$/;
  const LOCAL_PREFIX = 'smcl-wall://local/';
  const VIDEO_RE = /\.(mp4|webm|mov|m4v|ogv)(?:$|[?#])/i;
  const isVideoSrc = (src) => VIDEO_RE.test(String(src || ''));

  const ACCENT_PRESETS = {
    brand: { dark: ['#1668dc', '#4b8df0'], light: ['#0f56bb', '#3a7de0'], textDark: '#dbe8ff', textLight: '#0f56bb' },
    wallpaper: { dark: ['#1668dc', '#4b8df0'], light: ['#0f56bb', '#3a7de0'], textDark: '#dbe8ff', textLight: '#0f56bb' },
    pink: { dark: ['#d94f95', '#f07fb3'], light: ['#b8387a', '#d9649f'], textDark: '#ffd7ea', textLight: '#b8387a' },
    orange: { dark: ['#e8822d', '#f8a85c'], light: ['#bb6418', '#d98232'], textDark: '#ffe1c6', textLight: '#a85a16' },
    green: { dark: ['#249f68', '#4fcf8f'], light: ['#197f52', '#2ea86e'], textDark: '#c9f4de', textLight: '#127a4d' },
    purple: { dark: ['#8b5cf6', '#b08cff'], light: ['#6e45cf', '#8f66e8'], textDark: '#e2d4ff', textLight: '#613ab8' },
    cyan: { dark: ['#12a4b8', '#42c9dc'], light: ['#0d8394', '#22adbf'], textDark: '#c7f4fb', textLight: '#0b6f7d' },
    red: { dark: ['#d94b52', '#f2767c'], light: ['#b3383e', '#c9575d'], textDark: '#ffd5d7', textLight: '#9c2e34' },
    gold: { dark: ['#c99526', '#e7b955'], light: ['#9a7112', '#bc8f2d'], textDark: '#f8e8bd', textLight: '#7b5a0e' },
    mint: { dark: ['#1fa99a', '#58dccb'], light: ['#118778', '#2bb3a2'], textDark: '#c6f7f0', textLight: '#0b6e61' },
    indigo: { dark: ['#5566e8', '#8c98ff'], light: ['#3c4bcc', '#6271e4'], textDark: '#dfe3ff', textLight: '#3440b2' },
    lime: { dark: ['#6fa52d', '#a7d85c'], light: ['#547f1b', '#74a637'], textDark: '#e6f7c9', textLight: '#456913' },
    cocoa: { dark: ['#a96a3f', '#d39a6d'], light: ['#87512f', '#ac7250'], textDark: '#f8e3d2', textLight: '#6e4024' },
    slate: { dark: ['#5b6b82', '#8796ad'], light: ['#445268', '#62728a'], textDark: '#e3e9f2', textLight: '#334155' },
  };

  function effectiveTheme(theme) {
    const mode = String(theme || 'dark');
    if (mode === 'system') {
      try {
        return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      } catch {
        return 'dark';
      }
    }
    return mode === 'light' ? 'light' : 'dark';
  }

  /** 夜间：19:00 - 次日 08:00 */
  function isNightTime(now = new Date()) {
    const h = now.getHours();
    return h >= 19 || h < 8;
  }

  /** 深色主题的出厂默认壁纸：白天/夜间自动切换 */
  function defaultDarkWallpaper() {
    return isNightTime() ? DEFAULT_WALLPAPER : DEFAULT_WALLPAPER_DAY;
  }

  let activeIsA = true; // 双层交叉淡入：当前前台层
  let currentSrc = '';
  let currentThemeKey = '';
  let rotationTimer = null;
  let latestSettings = null;
  const themeCache = new Map();        // source key -> theme | null
  const inflightThemes = new Set();    // 正在请求的主题 key
  const cleanupTimers = new WeakMap(); // 旧前台层延时清空，避免误清当前层
  let videoSampleTimer = null;          // 动态壁纸（视频）取色定时器
  let videoSampleKey = '';
  let videoSampling = false;

  function stopVideoPalette() {
    if (videoSampleTimer) {
      clearInterval(videoSampleTimer);
      videoSampleTimer = null;
    }
    videoSampleKey = '';
    const video = document.getElementById('wallpaperVideo');
    if (video) video.__smclPaletteSample = null;
  }

  function hideVideoWallpaper(video) {
    if (!video) return;
    stopVideoPalette();
    try { if (!video.paused && typeof video.pause === 'function') video.pause(); } catch {}
    video.hidden = true;
    if (video.classList && typeof video.classList.remove === 'function') video.classList.remove('show');
    if (video.dataset && video.dataset.src) {
      video.dataset.src = '';
      try {
        if (typeof video.removeAttribute === 'function') video.removeAttribute('src');
        if (typeof video.load === 'function') video.load();
      } catch {}
    }
  }

  function showVideoWallpaper(video, src, wp) {
    if (!video) return;
    const fit = ['cover', 'contain', 'stretch'].includes(wp.fit) ? wp.fit : 'cover';
    const blur = Number(wp.blur) || 0;
    video.className = `wallpaper-video show fit-${fit}${blur > 0 ? ' wall-blurred' : ''}`;
    video.hidden = false;
    try {
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.autoplay = true;
      if (video.crossOrigin !== 'anonymous') video.crossOrigin = 'anonymous';
      video.style.opacity = String(wp.opacity ?? 0.6);
    } catch {}
    if (!video.dataset || video.dataset.src !== src) {
      if (video.dataset) video.dataset.src = src;
      video.src = src;
      try { if (typeof video.load === 'function') video.load(); } catch {}
    }
    const play = () => {
      if (!video || video.hidden) return;
      try {
        const p = video.play && video.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {}
    };
    if (!document.hidden) play();
  }

  function ensureVideoTheme(key, video, settings) {
    if (settings) latestSettings = settings;
    const st = latestSettings;
    if (!st) return;
    if (!key) {
      stopVideoPalette();
      ensureTheme('', st);
      return;
    }
    if (currentThemeKey !== key) {
      currentThemeKey = key;
      if (themeCache.has(key) && themeCache.get(key)) {
        window.Store.set({ wallpaperTheme: themeCache.get(key) });
      } else {
        window.Store.set({ wallpaperTheme: null });
      }
    }
    const cached = themeCache.has(key) ? themeCache.get(key) : null;
    if (currentThemeKey === key) applyAccent(st, cached);
    if (videoSampleKey === key && videoSampleTimer) return;
    stopVideoPalette();
    videoSampleKey = key;

    const sample = async () => {
      if (videoSampling || !video || video.hidden || document.hidden || currentThemeKey !== key) return;
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      if (typeof document.createElement !== 'function') return;
      videoSampling = true;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 96;
        canvas.height = 96;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, 96, 96);
        const frame = ctx.getImageData(0, 0, 96, 96).data;
        const bgra = new Uint8Array(96 * 96 * 4);
        for (let i = 0, j = 0; i < frame.length; i += 4, j += 4) {
          bgra[j] = frame[i + 2];
          bgra[j + 1] = frame[i + 1];
          bgra[j + 2] = frame[i];
          bgra[j + 3] = frame[i + 3];
        }
        const theme = await window.smcl.wallpaperFramePalette({ width: 96, height: 96, data: bgra, source: key });
        if (!theme || currentThemeKey !== key) return;
        const value = {
          ...theme,
          source: key,
          video: true,
          sampled: Boolean(theme.sampled),
        };
        const prev = themeCache.get(key);
        const sig = (t) => t ? `${t.sampled}|${t.hue}|${t.dark && t.dark.base}|${(t.palette || []).join(',')}` : '';
        if (prev && sig(prev) === sig(value)) return;
        themeCache.set(key, value);
        window.Store.set({ wallpaperTheme: value });
        if (latestSettings) applyAccent(latestSettings, value);
      } catch {
        // 视频帧跨域/解码异常时保留上次主题色，不影响壁纸播放
      } finally {
        videoSampling = false;
      }
    };
    video.__smclPaletteSample = sample;
    if (!video.__smclPaletteBound) {
      video.__smclPaletteBound = true;
      const trigger = () => { if (video.__smclPaletteSample) video.__smclPaletteSample(); };
      if (typeof video.addEventListener === 'function') {
        video.addEventListener('loadeddata', () => setTimeout(trigger, 60));
        video.addEventListener('seeked', trigger);
        video.addEventListener('playing', () => setTimeout(trigger, 120));
      }
    }
    videoSampleTimer = setInterval(sample, 2600);
    setTimeout(sample, 140);
  }

  function userSrc(name) {
    return name ? `${LOCAL_PREFIX}${encodeURIComponent(name)}` : '';
  }

  /** 解析当前应显示的壁纸：轮换模式按时间取第 N 张；昼夜模式按时间取白天/夜间 */
  function resolveWallpaperSrc(wp, theme) {
    const isLight = effectiveTheme(theme) === 'light';
    const mode = wp.mode === 'slideshow' ? 'slideshow' : 'daynight';
    if (mode === 'slideshow') {
      const imgs = (wp.images || []).filter(Boolean);
      if (imgs.length) {
        const interval = Math.max(1, Number(wp.intervalMin) || 10) * 60000;
        const idx = Math.floor(Date.now() / interval) % imgs.length;
        return userSrc(imgs[idx]);
      }
    }
    if (isLight) return userSrc(wp.imageLight || '') || DEFAULT_WALLPAPER_LIGHT;
    if (mode === 'daynight') {
      const night = isNightTime();
      const u = userSrc(night ? (wp.nightImage || wp.image || '') : (wp.dayImage || ''));
      return u || (night ? DEFAULT_WALLPAPER : DEFAULT_WALLPAPER_DAY);
    }
    return userSrc(wp.image || '') || DEFAULT_WALLPAPER;
  }

  /** 显示地址 -> 主进程取色所需的 source（导入文件名或预设 assets 路径） */
  function themeKeyFor(src) {
    if (!src) return '';
    if (src.startsWith(LOCAL_PREFIX)) {
      try {
        return decodeURIComponent(src.slice(LOCAL_PREFIX.length));
      } catch {
        return '';
      }
    }
    return PRESET_RE.test(src) ? src : '';
  }

  /** 如果调用方刚拿到同一来源的 theme，先放入缓存，省一次 IPC。 */
  function seedTheme(settings, wallpaperTheme) {
    if (!settings || settings.theme === 'oled' || !wallpaperTheme || !wallpaperTheme.source) return;
    const wp = settings.wallpaper || {};
    if (!wp.enabled) return;
    const key = themeKeyFor(resolveWallpaperSrc(wp, settings.theme));
    if (key && wallpaperTheme.source === key) themeCache.set(key, wallpaperTheme);
  }

  function cancelCleanup(layer) {
    const timer = cleanupTimers.get(layer);
    if (timer) {
      clearTimeout(timer);
      cleanupTimers.delete(layer);
    }
  }

  function scheduleCleanup(layer, activeLayer) {
    cancelCleanup(layer);
    const timer = setTimeout(() => {
      cleanupTimers.delete(layer);
      // 只有“不再是当前前台层”时才清空；快速来回切换时不会清掉正在显示的图
      if (layer !== activeLayer) {
        layer.style.backgroundImage = 'none';
        delete layer.dataset.src;
      }
    }, 1000);
    cleanupTimers.set(layer, timer);
  }

  function ensureTheme(key, settings) {
    if (settings) latestSettings = settings;
    const st = latestSettings;
    if (!st) return;

    if (!key) {
      currentThemeKey = '';
      window.Store.set({ wallpaperTheme: null });
      applyAccent(st, null);
      return;
    }

    if (currentThemeKey !== key) {
      currentThemeKey = key;
      if (themeCache.has(key)) {
        const cached = themeCache.get(key);
        window.Store.set({ wallpaperTheme: cached });
        applyAccent(st, cached);
        return;
      }
      // 换壁纸先清掉上一张图的配色，避免清除/轮换后仍显示旧主题
      window.Store.set({ wallpaperTheme: null });
      applyAccent(st, null);
    } else if (themeCache.has(key)) {
      applyAccent(st, themeCache.get(key));
      return;
    }

    if (inflightThemes.has(key)) return;
    const loader = window.smcl && window.smcl.wallpaperPalette;
    if (typeof loader !== 'function') {
      themeCache.set(key, null);
      return;
    }
    inflightThemes.add(key);
    Promise.resolve(loader(key))
      .then((theme) => {
        const value = theme && typeof theme === 'object' ? theme : null;
        themeCache.set(key, value);
        if (currentThemeKey === key) {
          window.Store.set({ wallpaperTheme: value });
          if (latestSettings) applyAccent(latestSettings, value);
        }
      })
      .catch(() => {
        themeCache.set(key, null);
        if (currentThemeKey === key) {
          window.Store.set({ wallpaperTheme: null });
          if (latestSettings) applyAccent(latestSettings, null);
        }
      })
      .finally(() => inflightThemes.delete(key));
  }

  function scheduleRotation(wp, theme) {
    if (rotationTimer) { clearInterval(rotationTimer); rotationTimer = null; }
    if (!wp || !wp.enabled || wp.mode !== 'slideshow' || !(wp.images || []).length) return;
    rotationTimer = setInterval(() => {
      const st = window.Store && window.Store.state && window.Store.state.settings;
      if (!st) return;
      const next = resolveWallpaperSrc(st.wallpaper || {}, st.theme);
      if (next !== currentSrc) applyWallpaper(st.wallpaper || {}, st.theme, st);
    }, 30000);
  }

  function applyWallpaper(wp, theme, settings) {
    if (settings) latestSettings = settings;
    const layer = document.getElementById('wallpaper');
    const imgA = document.getElementById('wallpaperImg');
    const imgB = document.getElementById('wallpaperImg2');
    const video = document.getElementById('wallpaperVideo');
    const mask = document.getElementById('wallpaperMask');
    if (!layer || !imgA) return;
    const effective = effectiveTheme(theme);
    const isLight = effective === 'light';

    // OLED 纯黑主题：关闭壁纸显示，避免亮色背景破坏纯黑效果
    if (theme === 'oled') {
      layer.hidden = true;
      hideVideoWallpaper(video);
      if (rotationTimer) { clearInterval(rotationTimer); rotationTimer = null; }
      document.body.classList.toggle('has-wallpaper', false);
      ensureTheme('', latestSettings);
      return;
    }

    // “启用背景壁纸”关闭时，预设图也不显示；主题回落校徽蓝。
    if (!wp || !wp.enabled) {
      layer.hidden = true;
      hideVideoWallpaper(video);
      if (rotationTimer) { clearInterval(rotationTimer); rotationTimer = null; }
      document.body.classList.toggle('has-wallpaper', false);
      ensureTheme('', latestSettings);
      return;
    }

    layer.hidden = false;
    document.body.classList.toggle('has-wallpaper', true);
    const src = resolveWallpaperSrc(wp, theme);
    const blurPx = Number(wp.blur) || 0;
    // 0 模糊时不再挂 filter/will-change，避免两个全屏层长期占用合成资源导致光标发钝
    const fit = ['cover', 'contain', 'stretch'].includes(wp.fit) ? wp.fit : 'cover';
    const fitCls = `wallpaper-img fit-${fit}${blurPx > 0 ? ' wall-blurred' : ''}`;
    const opacity = String(wp.opacity ?? 0.6);
    const themeKey = themeKeyFor(src);
    const isVideo = isVideoSrc(src) && Boolean(video);

    if (isVideo) {
      cancelCleanup(imgA);
      cancelCleanup(imgB);
      imgA.style.opacity = '0';
      imgB.style.opacity = '0';
      currentSrc = src;
      showVideoWallpaper(video, src, wp);
    } else {
      hideVideoWallpaper(video);
      if (!imgB) {
        // 兼容旧结构：单层直接替换
        cancelCleanup(imgA);
        imgA.style.backgroundImage = `url("${src}")`;
        imgA.dataset.src = src;
        imgA.className = fitCls;
        imgA.style.opacity = opacity;
        currentSrc = src;
      } else if (src !== currentSrc) {
        const front = activeIsA ? imgA : imgB;
        const back = activeIsA ? imgB : imgA;
        cancelCleanup(front);
        cancelCleanup(back);

        back.style.transition = 'none';
        back.style.opacity = '0';
        back.style.backgroundImage = `url("${src}")`;
        back.dataset.src = src;
        back.className = fitCls;
        void back.offsetWidth; // 强制回流，确保从 0 开始淡入

        back.style.transition = '';
        back.style.opacity = opacity;
        front.style.transition = '';
        front.style.opacity = '0';

        currentSrc = src;
        activeIsA = !activeIsA;
        const active = activeIsA ? imgA : imgB;
        active.className = fitCls;
        active.style.opacity = opacity;
        scheduleCleanup(front, active);
      } else {
        // 来源没变（例如只改填充方式/不透明度）也要更新 active 层的 class
        const active = activeIsA ? imgA : imgB;
        const inactive = activeIsA ? imgB : imgA;
        active.className = fitCls;
        active.style.opacity = opacity;
        if (active.dataset.src !== src) {
          active.style.backgroundImage = `url("${src}")`;
          active.dataset.src = src;
        }
        cancelCleanup(active);
        if (inactive.style.opacity && inactive.style.opacity !== '0') inactive.style.opacity = '0';
      }
    }

    try {
      const key = isLight ? 'swustmcl.wallpaper.light' : 'swustmcl.wallpaper.dark';
      localStorage.setItem(key, src); // 秒显缓存：上次实际显示的图
      localStorage.setItem('swustmcl.theme', isLight ? 'light' : 'dark');
    } catch {}

    if (mask) {
      mask.className = `wallpaper-mask mask-${['none', 'soft', 'top', 'bottom', 'vignette'].includes(wp.mask) ? wp.mask : 'soft'}`;
    }
    // blur 时放大图片边缘防白边
    document.documentElement.style.setProperty('--wall-opacity', String(wp.opacity ?? 0.6));
    document.documentElement.style.setProperty('--wall-blur', `${wp.blur ?? 0}px`);
    document.documentElement.style.setProperty('--wall-blur-scale', wp.blur > 0 ? String(wp.blur / 40 + 0.02) : '0');
    document.documentElement.style.setProperty('--wall-dim', String(wp.dim ?? 0.35));
    document.documentElement.style.setProperty('--glass-ui', String(wp.ui ?? 0.78));
    // 浅色主题的内容区轻纱跟随不透明度反向伸缩：图片越实，纱越薄，滑杆才有直观效果
    const veil = 0.13 + (1 - Math.min(1, Math.max(0, Number(wp.opacity) || 0.6))) * 0.3;
    document.documentElement.style.setProperty('--wall-veil', String(veil));

    scheduleRotation(wp, theme);
    if (isVideo) ensureVideoTheme(themeKey, video, latestSettings);
    else {
      stopVideoPalette();
      ensureTheme(themeKey, latestSettings);
    }
  }

  function _srgbToLinear(v) {
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function hexLuminance(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    const r = _srgbToLinear(((n >> 16) & 255) / 255);
    const g = _srgbToLinear(((n >> 8) & 255) / 255);
    const b = _srgbToLinear((n & 255) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function applyAccent(settings, wallpaperTheme) {
    if (!settings) return;
    const mode = String(settings.theme || 'dark');
    const eff = effectiveTheme(mode);
    const lightTheme = eff === 'light';
    const presetKey = ACCENT_PRESETS[settings.accent] ? settings.accent : 'brand';
    const preset = ACCENT_PRESETS[presetKey];
    let accent = lightTheme ? preset.light[0] : preset.dark[0];
    let accent2 = lightTheme ? preset.light[1] : preset.dark[1];
    let accentText = lightTheme ? preset.textLight : preset.textDark;
    const followWallpaper = presetKey === 'wallpaper';

    if (followWallpaper && wallpaperTheme && wallpaperTheme.dark && wallpaperTheme.light) {
      const pal = lightTheme ? wallpaperTheme.light : wallpaperTheme.dark;
      accent = pal.base;
      accent2 = pal.base2;
      if (wallpaperTheme.text && wallpaperTheme.text[lightTheme ? 'light' : 'dark']) {
        accentText = wallpaperTheme.text[lightTheme ? 'light' : 'dark'];
      } else {
        accentText = lightTheme ? accent : '#dbe8ff';
      }
    }

    const root = document.documentElement.style;
    root.setProperty('--accent', accent);
    root.setProperty('--accent-2', accent2);
    // 按实际对比度在深/浅文字中择优，保证浅色强调色与渐变按钮上的文字都清晰
    const contrastRatio = (fg, bg) => {
      const a = hexLuminance(fg), b = hexLuminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const mixHex = (h1, h2, t) => {
      if (!/^#[0-9a-f]{6}$/i.test(h1) || !/^#[0-9a-f]{6}$/i.test(h2)) return h1;
      const a = parseInt(h1.slice(1), 16), b = parseInt(h2.slice(1), 16);
      const part = (shift) => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
      return '#' + [16, 8, 0].map((shift) => part(shift).toString(16).padStart(2, '0')).join('');
    };
    // 普通强调色按钮使用主色，渐变主按钮文字大致落在主色与提亮色的中间
    const buttonMid = mixHex(accent, '#7ab0ff', 0.14);
    const minContrast = (fg) => Math.min(contrastRatio(fg, accent), contrastRatio(fg, buttonMid));
    const darkInk = '#101828', lightInk = '#ffffff';
    root.setProperty('--accent-contrast', minContrast(darkInk) >= minContrast(lightInk) ? darkInk : lightInk);
    const n = parseInt(accent.slice(1), 16);
    root.setProperty('--accent-soft', `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.18)`);
    root.setProperty('--accent-text', accentText);
    document.body.classList.toggle('theme-light', lightTheme);
    document.body.classList.toggle('theme-oled', mode === 'oled');
    document.body.classList.toggle('accent-from-wallpaper', followWallpaper && Boolean(wallpaperTheme));
    try { localStorage.setItem('swustmcl.theme', lightTheme ? 'light' : 'dark'); } catch {}

    // 顶栏 / 底部日志条文字：跟随主题；若壁纸可测亮度，则按壁纸明暗选深/浅字
    const wp = settings.wallpaper || {};
    const lum = wallpaperTheme && wallpaperTheme.lum != null ? wallpaperTheme.lum : null;
    const brightBg = mode !== 'oled' && wp.enabled && lum != null ? lum > 0.5 : lightTheme;
    const chromeText = brightBg ? '#141a24' : '#f2f5fa';
    root.setProperty('--chrome-text', chromeText);
    root.setProperty('--chrome-text-dim', brightBg ? 'rgba(20, 26, 36, 0.68)' : 'rgba(232, 237, 245, 0.66)');
    root.setProperty('--chrome-bg', brightBg ? 'rgba(255, 255, 255, 0.62)' : 'rgba(10, 14, 22, 0.55)');
    root.setProperty('--chrome-bg-strong', brightBg ? 'rgba(255, 255, 255, 0.84)' : 'rgba(10, 14, 22, 0.8)');
  }

  function applyAll(settings, wallpaperTheme) {
    if (!settings) return;
    latestSettings = settings;
    seedTheme(settings, wallpaperTheme);
    document.body.classList.toggle('liquid-glass', Boolean(settings.liquidGlass));
    document.body.classList.toggle('enhance-contrast', Boolean(settings.enhanceContrast));
    applyWallpaper(settings.wallpaper, settings.theme, settings);
    document.body.classList.toggle('reduce-motion', window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 到 08:00 / 19:00 自动换默认壁纸（有自定义壁纸时也走一遍，逻辑无副作用）
  let dayNightTimer = null;
  function scheduleDayNight() {
    if (dayNightTimer) clearTimeout(dayNightTimer);
    const now = new Date();
    const next = new Date(now);
    if (now.getHours() < 8) next.setHours(8, 0, 0, 0);
    else if (now.getHours() < 19) next.setHours(19, 0, 0, 0);
    else { next.setDate(now.getDate() + 1); next.setHours(8, 0, 0, 0); }
    dayNightTimer = setTimeout(() => {
      try {
        const st = window.Store && window.Store.state && window.Store.state.settings;
        if (st) applyAll(st, window.Store.get('wallpaperTheme'));
      } catch {}
      scheduleDayNight();
    }, Math.max(5000, next.getTime() - now.getTime() + 1500));
  }
  scheduleDayNight();

  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      try {
        const st = window.Store && window.Store.state && window.Store.state.settings;
        if (st && st.theme === 'system') applyAll(st, null);
      } catch {}
    };
    if (mq.addEventListener) mq.addEventListener('change', onSystemThemeChange);
    else if (mq.addListener) mq.addListener(onSystemThemeChange);
  } catch {}

  function previewInfo(settings) {
    const st = settings || latestSettings || {};
    const mode = String(st.theme || 'dark');
    const eff = effectiveTheme(mode);
    const wp = st.wallpaper || {};
    const enabled = Boolean(wp && wp.enabled) && mode !== 'oled';
    const src = enabled ? resolveWallpaperSrc(wp, mode) : '';
    return {
      src,
      enabled,
      isLight: eff === 'light',
      isOled: mode === 'oled',
      fit: ['cover', 'contain', 'stretch'].includes(wp.fit) ? wp.fit : 'cover',
      isVideo: isVideoSrc(src),
      blur: Math.max(0, Math.min(40, Number(wp.blur) || 0)),
      opacity: Math.min(1, Math.max(0.05, Number(wp.opacity ?? 0.6))),
      dim: Math.min(0.85, Math.max(0, Number(wp.dim ?? 0.35))),
      ui: Math.min(1, Math.max(0.35, Number(wp.ui ?? 0.78))),
      mask: ['none', 'soft', 'top', 'bottom', 'vignette'].includes(wp.mask) ? wp.mask : 'soft',
      mode: wp.mode === 'slideshow' ? 'slideshow' : 'daynight',
    };
  }

  // 窗口最小化/隐藏时暂停动态壁纸，回到前台后继续播放并刷新取色
  try {
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        const video = document.getElementById('wallpaperVideo');
        if (!video) return;
        if (document.hidden) {
          try { if (!video.paused && typeof video.pause === 'function') video.pause(); } catch {}
        } else if (!video.hidden && video.dataset && video.dataset.src) {
          try {
            const p = video.play && video.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
          const sample = video.__smclPaletteSample;
          if (typeof sample === 'function') setTimeout(sample, 160);
        }
      });
    }
  } catch {}

  window.Theme = { applyAll, applyAccent, applyWallpaper, previewInfo };
  // defaultDarkWallpaper 保留给旧调用方/调试
  window.Theme.defaultDarkWallpaper = defaultDarkWallpaper;
})();
