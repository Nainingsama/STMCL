'use strict';
/** 壁纸层级 / 主题来源单测：用假 DOM + 假定时器驱动 renderer/js/theme.js。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const THEME_JS = path.join(__dirname, '..', 'renderer', 'js', 'theme.js');

function makeFakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const schedule = (fn, ms, interval) => {
    const id = ++seq;
    timers.set(id, { fn, at: now + Math.max(0, ms), interval: interval ? Math.max(1, ms) : 0 });
    return id;
  };
  return {
    setTimeout: (fn, ms) => schedule(fn, ms, false),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => schedule(fn, ms, true),
    clearInterval: (id) => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let nextId = null;
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= end && (!next || timer.at < next.at)) {
            nextId = id;
            next = timer;
          }
        }
        if (!next) break;
        now = next.at;
        if (next.interval) timers.set(nextId, { ...next, at: now + next.interval });
        else timers.delete(nextId);
        next.fn();
      }
      now = end;
    },
    clear() { timers.clear(); },
  };
}

function createHarness() {
  const timers = makeFakeTimers();
  const layers = {
    wallpaper: { hidden: true },
    wallpaperImg: { style: {}, className: 'wallpaper-img', dataset: {}, offsetWidth: 0 },
    wallpaperImg2: { style: {}, className: 'wallpaper-img', dataset: {}, offsetWidth: 0 },
    wallpaperMask: { className: '' },
  };
  const css = new Map();
  const bodyClasses = new Set();
  const localStorageData = new Map();
  const listeners = new Map();
  const state = {};
  const calls = [];

  const Store = {
    state,
    get(key) { return state[key]; },
    set(patch) {
      for (const [key, value] of Object.entries(patch)) {
        state[key] = value;
        const subs = listeners.get(key);
        if (subs) for (const fn of subs) fn(value);
      }
    },
    on(key, fn) {
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
      return () => listeners.get(key)?.delete(fn);
    },
  };

  const paletteFor = (source) => ({
    source,
    sampled: true,
    hue: source.includes('light') ? 80 : 220,
    sat: 0.7,
    lum: 0.4,
    scene: 'generic',
    confidence: 0.8,
    theme_source: 'primary',
    dark: { base: '#112233', base2: '#223344', soft: 'rgba(17,34,51,.18)' },
    light: { base: '#334455', base2: '#445566', soft: 'rgba(51,68,85,.13)' },
  });

  const window = {
    Store,
    smcl: {
      wallpaperPalette(source) {
        calls.push(source);
        return Promise.resolve(paletteFor(source));
      },
    },
    matchMedia: () => ({ matches: false }),
  };

  const document = {
    getElementById(id) { return layers[id] || null; },
    documentElement: {
      style: {
        setProperty(name, value) { css.set(name, value); },
      },
    },
    body: {
      classList: {
        toggle(name, on) { if (on) bodyClasses.add(name); else bodyClasses.delete(name); },
      },
    },
  };

  const localStorage = {
    setItem(key, value) { localStorageData.set(key, value); },
  };

  const context = {
    window,
    document,
    localStorage,
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    Date,
    Math,
    Promise,
    JSON,
    Object,
    Number,
    String,
    Array,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
  };
  vm.runInNewContext(fs.readFileSync(THEME_JS, 'utf8'), context, { filename: THEME_JS });

  return {
    window,
    document,
    layers,
    css,
    calls,
    timers,
    localStorageData,
    bodyClasses,
    State: state,
    Store,
  };
}

function settings(patch = {}) {
  return {
    rev: 1,
    theme: 'dark',
    accent: 'wallpaper',
    ...patch,
    wallpaper: {
      enabled: true,
      mode: 'daynight',
      fit: 'cover',
      mask: 'soft',
      opacity: 0.6,
      blur: 0,
      dim: 0.35,
      ui: 0.78,
      image: '',
      imageLight: '',
      dayImage: '',
      nightImage: '',
      images: [],
      ...(patch.wallpaper || {}),
    },
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function activeLayer(harness) {
  return harness.layers.wallpaperImg.style.opacity !== '0'
    ? harness.layers.wallpaperImg
    : harness.layers.wallpaperImg2;
}

async function testPresetGetsTheme() {
  const h = createHarness();
  const s = settings({ theme: 'light' });
  h.window.Theme.applyAll(s, null);
  await flush();
  assert.strictEqual(h.calls.length > 0, true, 'preset should request palette');
  assert(/^assets\/default-wallpaper(?:-day|-light)?\.png$/.test(h.calls[0]), `unexpected preset source ${h.calls[0]}`);
  assert.strictEqual(h.State.wallpaperTheme.source, h.calls[0]);
  assert.strictEqual(h.css.get('--accent'), '#334455', 'light accent should come from preset theme');
  assert.strictEqual(h.layers.wallpaper.hidden, false);
  h.timers.clear();
}

async function testFitClassUpdatesWithoutSourceChange() {
  const h = createHarness();
  const s = settings({ theme: 'light' });
  h.window.Theme.applyAll(s, null);
  await flush();
  h.window.Theme.applyAll(settings({ theme: 'light', wallpaper: { fit: 'contain' } }), h.State.wallpaperTheme);
  const active = activeLayer(h);
  assert(active.className.includes('fit-contain'), `fit class not updated: ${active.className}`);
  h.window.Theme.applyAll(settings({ theme: 'light', wallpaper: { fit: 'stretch' } }), h.State.wallpaperTheme);
  assert(active.className.includes('fit-stretch'), `fit class not updated: ${active.className}`);
  h.timers.clear();
}

async function testRapidThemeToggleDoesNotClearActiveLayer() {
  const h = createHarness();
  const dark = settings({
    theme: 'dark',
    wallpaper: { nightImage: 'wall-1000000001.png', dayImage: 'wall-1000000002.png' },
  });
  const light = settings({
    theme: 'light',
    wallpaper: { imageLight: 'wall-1000000003.png' },
  });
  h.window.Theme.applyAll(dark, null);
  h.window.Theme.applyAll(light, null);
  h.window.Theme.applyAll(dark, null);
  h.window.Theme.applyAll(light, null);
  h.timers.advance(1100);
  await flush();
  const active = activeLayer(h);
  assert(active.style.backgroundImage && active.style.backgroundImage !== 'none', 'active layer was cleared');
  assert(active.style.backgroundImage.includes('wall-1000000003.png'), `unexpected active image ${active.style.backgroundImage}`);
  h.timers.clear();
}

async function testClearFallsBackToPresetTheme() {
  const h = createHarness();
  const withUser = settings({
    theme: 'dark',
    wallpaper: { nightImage: 'wall-1000000009.png', dayImage: 'wall-1000000010.png' },
  });
  h.window.Theme.applyAll(withUser, null);
  await flush();
  const userKey = h.calls[h.calls.length - 1];
  assert(userKey.includes('wall-'), `expected user wallpaper source, got ${userKey}`);

  const cleared = settings({ theme: 'dark' });
  h.window.Theme.applyAll(cleared, null);
  await flush();
  const finalKey = h.calls[h.calls.length - 1];
  assert(/^assets\/default-wallpaper/.test(finalKey), `should fall back to preset, got ${finalKey}`);
  assert.strictEqual(h.State.wallpaperTheme.source, finalKey);
  assert.notStrictEqual(h.State.wallpaperTheme.source, userKey);

  h.window.Theme.applyAll(settings({ wallpaper: { enabled: false } }), null);
  assert.strictEqual(h.layers.wallpaper.hidden, true);
  assert.strictEqual(h.State.wallpaperTheme, null);
  assert.strictEqual(h.css.get('--accent'), '#1668dc');
  h.timers.clear();
}

async function testLiquidGlassAndContrastClasses() {
  const h = createHarness();
  h.window.Theme.applyAll(settings({ liquidGlass: true, enhanceContrast: true }), null);
  assert.strictEqual(h.bodyClasses.has('liquid-glass'), true, 'liquid-glass class should be enabled');
  assert.strictEqual(h.bodyClasses.has('enhance-contrast'), true, 'enhance-contrast class should be enabled');
  h.window.Theme.applyAll(settings({ liquidGlass: false, enhanceContrast: false }), null);
  assert.strictEqual(h.bodyClasses.has('liquid-glass'), false, 'liquid-glass class should be disabled');
  assert.strictEqual(h.bodyClasses.has('enhance-contrast'), false, 'enhance-contrast class should be disabled');
  h.timers.clear();
}

const tests = [
  ['preset gets theme', testPresetGetsTheme],
  ['fit class updates', testFitClassUpdatesWithoutSourceChange],
  ['rapid theme toggle keeps active layer', testRapidThemeToggleDoesNotClearActiveLayer],
  ['clear falls back to preset theme', testClearFallsBackToPresetTheme],
  ['liquid glass and contrast classes', testLiquidGlassAndContrastClasses],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  ✓ theme: ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ theme: ${name}\n    ${error.stack || error.message}`);
    }
  }
  if (failed) {
    console.error(`theme tests failed: ${failed}/${tests.length}`);
    process.exit(1);
  }
  console.log(`theme tests passed: ${tests.length}/${tests.length}`);
})();
