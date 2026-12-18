'use strict';
/**
 * 前景优先的壁纸取色。
 *
 * 旧实现（48×48 全图饱和度加权色相平均）会把大面积背景算进主题色：
 * 白底商品会取到白、蓝墙人像会取到蓝。这里改成：
 *   1. 边框中位色估计背景；
 *   2. 用「与背景色差 + 居中程度 + 饱和度」构造前景权重，纯色底直接压掉背景；
 *   3. 在 Lab 空间做加权 K-means，按面积/显著性/居中/背景差打分；
 *   4. 主体色不可用时，回退到整图占比最大的颜色簇；
 *   5. 纯灰图返回 sampled=false，由上层回落校徽蓝。
 *
 * 该模块不依赖 Electron / canvas，便于 Node 单测。
 */

const D65 = [0.95047, 1.0, 1.08883];
const RGB_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];
const XYZ_TO_RGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function srgbToLinear(value) {
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

function linearToSrgb(value) {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(Math.max(value, 0), 1 / 2.4) - 0.055;
}

function rgbToLab(r8, g8, b8) {
  const r = srgbToLinear(r8 / 255);
  const g = srgbToLinear(g8 / 255);
  const b = srgbToLinear(b8 / 255);
  let x = (RGB_TO_XYZ[0][0] * r + RGB_TO_XYZ[0][1] * g + RGB_TO_XYZ[0][2] * b) / D65[0];
  let y = (RGB_TO_XYZ[1][0] * r + RGB_TO_XYZ[1][1] * g + RGB_TO_XYZ[1][2] * b) / D65[1];
  let z = (RGB_TO_XYZ[2][0] * r + RGB_TO_XYZ[2][1] * g + RGB_TO_XYZ[2][2] * b) / D65[2];
  const delta = 6 / 29;
  const f = (t) => (t > delta ** 3 ? Math.cbrt(t) : t / (3 * delta ** 2) + 4 / 29);
  x = f(x);
  y = f(y);
  z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const delta = 6 / 29;
  const inv = (t) => (t > delta ? t ** 3 : 3 * delta ** 2 * (t - 4 / 29));
  const x = inv(fx) * D65[0];
  const y = inv(fy) * D65[1];
  const z = inv(fz) * D65[2];
  const r = linearToSrgb(XYZ_TO_RGB[0][0] * x + XYZ_TO_RGB[0][1] * y + XYZ_TO_RGB[0][2] * z);
  const g = linearToSrgb(XYZ_TO_RGB[1][0] * x + XYZ_TO_RGB[1][1] * y + XYZ_TO_RGB[1][2] * z);
  const bb = linearToSrgb(XYZ_TO_RGB[2][0] * x + XYZ_TO_RGB[2][1] * y + XYZ_TO_RGB[2][2] * z);
  return [Math.round(clamp(r, 0, 1) * 255), Math.round(clamp(g, 0, 1) * 255), Math.round(clamp(bb, 0, 1) * 255)];
}

function rgbToHsv(r8, g8, b8) {
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-9) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-9 ? delta / max : 0;
  return [h, s, max];
}

function deltaE76(labA, labB) {
  const dL = labA[0] - labB[0];
  const da = labA[1] - labB[1];
  const db = labA[2] - labB[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

function chroma(lab) {
  return Math.hypot(lab[1], lab[2]);
}

function toHex(rgb) {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function relativeLuminance(r8, g8, b8) {
  return 0.2126 * srgbToLinear(r8 / 255) + 0.7152 * srgbToLinear(g8 / 255) + 0.0722 * srgbToLinear(b8 / 255);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function pickWeighted(indices, weights, rng) {
  let total = 0;
  for (const idx of indices) total += weights[idx];
  if (total <= 1e-12) return indices[Math.floor(rng() * indices.length)];
  let target = rng() * total;
  for (const idx of indices) {
    target -= weights[idx];
    if (target <= 0) return idx;
  }
  return indices[indices.length - 1];
}

function weightedKMeans(data, weights, indices, requestedK, seed, maxIterations) {
  const k = Math.max(1, Math.min(requestedK, indices.length));
  const rng = makeRng(seed);
  const centers = [];
  const first = pickWeighted(indices, weights, rng);
  centers.push([data.L[first], data.a[first], data.b[first]]);

  const minDist2 = new Float64Array(indices.length).fill(Infinity);
  while (centers.length < k) {
    const last = centers[centers.length - 1];
    let total = 0;
    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i];
      const dL = data.L[idx] - last[0];
      const da = data.a[idx] - last[1];
      const db = data.b[idx] - last[2];
      const dist2 = dL * dL + da * da + db * db;
      if (dist2 < minDist2[i]) minDist2[i] = dist2;
      total += weights[idx] * minDist2[i];
    }
    if (total <= 1e-12) break;
    let target = rng() * total;
    let picked = indices[indices.length - 1];
    for (let i = 0; i < indices.length; i += 1) {
      target -= weights[indices[i]] * minDist2[i];
      if (target <= 0) {
        picked = indices[i];
        break;
      }
    }
    centers.push([data.L[picked], data.a[picked], data.b[picked]]);
  }

  const actualK = centers.length;
  const assignments = new Int16Array(indices.length).fill(-1);
  let changed = true;
  for (let iter = 0; iter < maxIterations && changed; iter += 1) {
    const sums = Array.from({ length: actualK }, () => [0, 0, 0]);
    const weightSums = new Float64Array(actualK);
    changed = false;
    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i];
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < actualK; c += 1) {
        const center = centers[c];
        const dL = data.L[idx] - center[0];
        const da = data.a[idx] - center[1];
        const db = data.b[idx] - center[2];
        const dist = dL * dL + da * da + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      if (assignments[i] !== best) changed = true;
      assignments[i] = best;
      const w = weights[idx];
      sums[best][0] += w * data.L[idx];
      sums[best][1] += w * data.a[idx];
      sums[best][2] += w * data.b[idx];
      weightSums[best] += w;
    }
    for (let c = 0; c < actualK; c += 1) {
      if (weightSums[c] > 1e-12) {
        centers[c][0] = sums[c][0] / weightSums[c];
        centers[c][1] = sums[c][1] / weightSums[c];
        centers[c][2] = sums[c][2] / weightSums[c];
      }
    }
  }
  return { centers, assignments, indices, k: actualK };
}

function clusterFeatures(data, weights, result, scene, options) {
  const { centers, assignments, indices } = result;
  const totalWeight = indices.reduce((sum, idx) => sum + weights[idx], 0) || 1;
  const accum = centers.map(() => ({
    weight: 0,
    count: 0,
    L: 0,
    a: 0,
    b: 0,
    objectness: 0,
    center: 0,
    bg: 0,
    saturation: 0,
  }));

  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    const c = assignments[i];
    if (c < 0) continue;
    const w = weights[idx];
    const item = accum[c];
    item.weight += w;
    item.count += 1;
    item.L += w * data.L[idx];
    item.a += w * data.a[idx];
    item.b += w * data.b[idx];
    item.objectness += w * data.objectness[idx];
    item.center += w * data.centerPrior[idx];
    item.bg += w * data.bgNorm[idx];
    item.saturation += w * data.saturation[idx];
  }

  const clusters = [];
  for (let c = 0; c < centers.length; c += 1) {
    const item = accum[c];
    if (item.count === 0 || item.weight <= 1e-12) continue;
    const lab = [item.L / item.weight, item.a / item.weight, item.b / item.weight];
    const rgb = labToRgb(lab[0], lab[1], lab[2]);
    const hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
    const ratio = item.weight / totalWeight;
    const avgObjectness = item.objectness / item.weight;
    const avgCenter = item.center / item.weight;
    const avgBgNorm = item.bg / item.weight;
    const bgDelta = options.hasBackground ? deltaE76(lab, options.backgroundLab) : null;
    const grayish = chroma(lab) <= options.grayChroma || hsv[1] <= options.graySaturation;
    const bgScore = bgDelta === null ? 0.5 : clamp(bgDelta / options.bgContrastScale, 0, 1);
    let score =
      0.42 * ratio +
      0.24 * avgObjectness +
      0.16 * avgCenter +
      0.18 * bgScore;
    if (grayish && scene !== 'product') score -= options.grayPenalty;
    score = clamp(score, 0, 1);
    clusters.push({
      index: c,
      hex: toHex(rgb),
      rgb,
      hsv,
      lab,
      ratio,
      pixelRatio: item.count / Math.max(1, indices.length),
      score,
      count: item.count,
      weight: item.weight,
      avgObjectness,
      avgCenter,
      avgBgNorm,
      bgDelta,
      grayish,
      backgroundLike: bgDelta !== null && bgDelta < options.backgroundDelta && avgBgNorm < 0.35,
    });
  }
  clusters.sort((a, b) => b.score - a.score || b.ratio - a.ratio || a.hex.localeCompare(b.hex));
  return clusters;
}

function asColor(feature, role) {
  return {
    hex: feature.hex,
    rgb: feature.rgb,
    hsv: feature.hsv.map((v) => Math.round(v * 10000) / 10000),
    ratio: Math.round(feature.ratio * 10000) / 10000,
    score: Math.round(feature.score * 10000) / 10000,
    role,
    grayish: Boolean(feature.grayish),
    delta_e_background: feature.bgDelta === null ? null : Math.round(feature.bgDelta * 100) / 100,
  };
}

/**
 * 参考壁纸取色：整图按 24 色相桶，按「饱和度 × 明度」累计权重，
 * 选出彼此至少相隔 30° 的多枚主色，并在颜色偏少时补出深浅色阶。
 * 用于「跟随壁纸取色」的主色选择与界面配色，不会把整张图平均成灰色。
 */
function extractHuePalette(bgra, width, height) {
  const BUCKETS = 24;
  const buckets = Array.from({ length: BUCKETS }, () => ({ weight: 0, r: 0, g: 0, b: 0, sat: 0, val: 0, count: 0 }));
  const neutral = { weight: 0, r: 0, g: 0, b: 0, count: 0 };
  let totalWeight = 0;
  for (let i = 0; i < width * height; i += 1) {
    const p = i * 4;
    const a = bgra[p + 3];
    if (a < 16) continue;
    const b = bgra[p];
    const g = bgra[p + 1];
    const r = bgra[p + 2];
    const hsv = rgbToHsv(r, g, b);
    const sat = hsv[1];
    const val = hsv[2];
    if (val < 0.05) continue;
    if (sat > 0.06) {
      const idx = Math.round(hsv[0] / 15) % BUCKETS;
      const w = sat * val * (0.72 + 0.28 * Math.sqrt(val));
      const k = buckets[idx];
      k.weight += w;
      k.r += r * w;
      k.g += g * w;
      k.b += b * w;
      k.sat += sat * w;
      k.val += val * w;
      k.count += 1;
      totalWeight += w;
    } else if (val > 0.06 && val < 0.96) {
      // 中性色只作兜底，不让大面积白底 / 灰墙抢走主色
      const w = 0.012 * val;
      neutral.weight += w;
      neutral.r += r * w;
      neutral.g += g * w;
      neutral.b += b * w;
      neutral.count += 1;
    }
  }
  const list = buckets
    .map((k, index) => {
      if (k.weight <= 1e-9) return null;
      const rgb = [k.r / k.weight, k.g / k.weight, k.b / k.weight];
      const hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
      return {
        index,
        weight: k.weight,
        ratio: k.weight / Math.max(1e-9, totalWeight),
        rgb,
        rgbInt: rgb.map((v) => Math.round(v)),
        hsv,
      };
    })
    .filter(Boolean)
    .sort((x, y) => y.weight - x.weight || x.index - y.index);

  const chosen = [];
  if (list.length) {
    const topWeight = list[0].weight;
    for (const item of list) {
      if (chosen.length >= 6) break;
      if (item.weight < topWeight * 0.035) break;
      if (item.hsv[1] < 0.07) continue;
      const near = chosen.some((c) => {
        const d = Math.abs(c.index - item.index);
        return Math.min(d, BUCKETS - d) < 2;
      });
      if (near) continue;
      chosen.push(item);
    }
  }

  const mixRgb = (rgb, target, amount) => rgb.map((v, i) => v + (target[i] - v) * amount);
  const swatches = chosen.map((item, i) => ({
    hex: toHex(item.rgbInt),
    rgb: item.rgbInt,
    hsv: item.hsv,
    ratio: Math.round(item.ratio * 10000) / 10000,
    weight: Math.round(item.weight * 1000) / 1000,
    role: i === 0 ? 'dominant' : 'supporting',
  }));

  // 壁纸色相太少时补出明暗色阶（参考壁纸取色的做法），保证主题色有层次
  const shadeSpecs = [
    { target: [255, 255, 255], amount: 0.36 },
    { target: [12, 16, 24], amount: 0.26 },
    { target: [255, 255, 255], amount: 0.56 },
    { target: [12, 16, 24], amount: 0.44 },
  ];
  for (let i = 0; swatches.length > 0 && swatches.length < 4 && i < shadeSpecs.length; i += 1) {
    const base = swatches[i % Math.min(swatches.length, chosen.length || 1)] || swatches[0];
    const spec = shadeSpecs[i];
    const rgb = mixRgb(base.rgb, spec.target, spec.amount);
    const rgbInt = rgb.map((v) => Math.round(clamp(v, 0, 255)));
    const hex = toHex(rgbInt);
    if (swatches.some((x) => x.hex === hex)) continue;
    swatches.push({
      hex,
      rgb: rgbInt,
      hsv: rgbToHsv(rgbInt[0], rgbInt[1], rgbInt[2]),
      ratio: 0,
      weight: 0,
      role: 'shade',
    });
  }
  if (!swatches.length && neutral.weight > 0) {
    const rgb = [neutral.r / neutral.weight, neutral.g / neutral.weight, neutral.b / neutral.weight];
    const rgbInt = rgb.map((v) => Math.round(v));
    swatches.push({
      hex: toHex(rgbInt),
      rgb: rgbInt,
      hsv: rgbToHsv(rgbInt[0], rgbInt[1], rgbInt[2]),
      ratio: 1,
      weight: Math.round(neutral.weight * 1000) / 1000,
      role: 'neutral',
    });
  }
  return swatches;
}

/**
 * @param {Uint8ClampedArray|Uint8Array|Buffer} bgra Electron nativeImage.getBitmap() 的 BGRA
 * @param {number} width
 * @param {number} height
 * @param {object} [overrides]
 */
function analyzeBGRA(bgra, width, height, overrides = {}) {
  const options = {
    k: 6,
    globalK: 5,
    seed: 20240601,
    borderRatio: 0.06,
    borderUniformity: 0.78,
    backgroundDelta: 10,
    bgContrastScale: 30,
    grayChroma: 8,
    graySaturation: 0.08,
    grayPenalty: 0.12,
    maxIterations: 14,
    solidBgWeightCutoff: 0.10,
    ...overrides,
  };
  if (!bgra || !width || !height || bgra.length < width * height * 4) return null;

  const n = width * height;
  const data = {
    L: new Float32Array(n),
    a: new Float32Array(n),
    b: new Float32Array(n),
    saturation: new Float32Array(n),
    value: new Float32Array(n),
    bgNorm: new Float32Array(n),
    centerPrior: new Float32Array(n),
    objectness: new Float32Array(n),
  };
  const validIndices = [];
  const borderL = [];
  const borderA = [];
  const borderB = [];
  const validL = [];
  const validA = [];
  const validB = [];
  const borderWidth = Math.max(1, Math.round(Math.min(width, height) * options.borderRatio));
  let lumSum = 0;
  let skinCount = 0;
  let centralSkinCount = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const p = i * 4;
      const alpha = bgra[p + 3];
      if (alpha < 16) continue;
      const r = bgra[p + 2];
      const g = bgra[p + 1];
      const b = bgra[p];
      const lab = rgbToLab(r, g, b);
      const hsv = rgbToHsv(r, g, b);
      data.L[i] = lab[0];
      data.a[i] = lab[1];
      data.b[i] = lab[2];
      data.saturation[i] = hsv[1];
      data.value[i] = hsv[2];
      validIndices.push(i);
      validL.push(lab[0]);
      validA.push(lab[1]);
      validB.push(lab[2]);
      lumSum += (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;

      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const Cr = (r - Y) * 0.713 + 128;
      const Cb = (b - Y) * 0.564 + 128;
      if (
        Y >= 35 &&
        Cr >= 133 &&
        Cr <= 180 &&
        Cb >= 77 &&
        Cb <= 135 &&
        hsv[1] >= 0.1 &&
        hsv[1] <= 0.82 &&
        (hsv[0] <= 25 || hsv[0] >= 335)
      ) {
        skinCount += 1;
        if (x >= width * 0.2 && x <= width * 0.8 && y >= height * 0.03 && y <= height * 0.65) {
          centralSkinCount += 1;
        }
      }

      if (x < borderWidth || x >= width - borderWidth || y < borderWidth || y >= height - borderWidth) {
        borderL.push(lab[0]);
        borderA.push(lab[1]);
        borderB.push(lab[2]);
      }
    }
  }

  if (!validIndices.length) {
    return { sampled: false, lum: null, hue: null, sat: null, scene: 'empty', confidence: 0, primary: null, mainTone: null };
  }

  const bgL = median(borderL.length ? borderL : validL);
  const bgA = median(borderA.length ? borderA : validA);
  const bgB = median(borderB.length ? borderB : validB);
  const backgroundLab = [bgL, bgA, bgB];

  let uniformCount = 0;
  let borderSamples = 0;
  for (let i = 0; i < borderL.length; i += 1) {
    const d = deltaE76([borderL[i], borderA[i], borderB[i]], backgroundLab);
    borderSamples += 1;
    if (d <= options.backgroundDelta) uniformCount += 1;
  }
  const borderUniformity = borderSamples ? uniformCount / borderSamples : 0;
  const solidBg = borderSamples >= 8 && borderUniformity >= options.borderUniformity;
  const hasBackground = borderSamples > 0;

  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const maxCenterDist = Math.hypot(cx, cy) || 1;
  let objectnessTotal = 0;

  for (const idx of validIndices) {
    const y = Math.floor(idx / width);
    const x = idx % width;
    const bgDelta = deltaE76([data.L[idx], data.a[idx], data.b[idx]], backgroundLab);
    const bgNorm = clamp(bgDelta / 40, 0, 1);
    const centerPrior = 1 - Math.hypot(x - cx, y - cy) / maxCenterDist;
    const sat = data.saturation[idx];
    const value = data.value[idx];
    let objectness = 0.62 * bgNorm + 0.23 * centerPrior + 0.15 * sat;
    if (value < 0.05 || value > 0.985) objectness *= 0.35;
    if (sat < 0.04) objectness *= 0.35;
    data.bgNorm[idx] = bgNorm;
    data.centerPrior[idx] = centerPrior;
    data.objectness[idx] = objectness;
    objectnessTotal += objectness;
  }

  const sortedObjectness = Array.from({ length: validIndices.length }, (_, i) => data.objectness[validIndices[i]]).sort((a, b) => b - a);
  const topCount = Math.max(1, Math.floor(sortedObjectness.length * 0.1));
  const objectnessConcentration = objectnessTotal > 0 ? sortedObjectness.slice(0, topCount).reduce((a, b) => a + b, 0) / objectnessTotal : 0;

  const weights = new Float32Array(n);
  for (const idx of validIndices) {
    let w = data.objectness[idx];
    if (solidBg && data.bgNorm[idx] < options.solidBgWeightCutoff) {
      w = 0;
    } else {
      w = Math.pow(w, 1.15) + 0.004;
    }
    weights[idx] = w;
  }
  const totalWeight = validIndices.reduce((sum, idx) => sum + weights[idx], 0);
  if (totalWeight <= 1e-9) {
    return { sampled: false, lum: lumSum / validIndices.length, hue: null, sat: null, scene: 'gray', confidence: 0, primary: null, mainTone: null };
  }

  const skinRatio = skinCount / validIndices.length;
  const centralSkinRatio = centralSkinCount / Math.max(1, validIndices.length * 0.15);
  let scene = 'generic';
  if (solidBg) scene = 'product';
  else if (skinRatio >= 0.008 && centralSkinCount >= Math.max(8, validIndices.length * 0.01) && centralSkinRatio >= 0.35) scene = 'portrait';
  else if (objectnessConcentration < 0.24 && borderUniformity < options.borderUniformity) scene = 'landscape';

  const subjectKMeans = weightedKMeans(data, weights, validIndices, options.k, options.seed, options.maxIterations);
  const subjectClusters = clusterFeatures(data, weights, subjectKMeans, scene, {
    ...options,
    backgroundLab,
    hasBackground,
  });
  const usable = subjectClusters.filter((item) => !item.backgroundLike);
  const candidates = (usable.length ? usable : subjectClusters).slice();

  // 整图主色调：等权重聚类，取占比最大的簇（不受主体 mask 影响）
  const ones = new Float32Array(n);
  for (const idx of validIndices) ones[idx] = 1;
  const globalKMeans = weightedKMeans(data, ones, validIndices, options.globalK, options.seed + 17, options.maxIterations);
  const globalClusters = clusterFeatures(data, ones, globalKMeans, 'global', {
    ...options,
    backgroundLab,
    hasBackground,
    grayPenalty: 0,
  });
  globalClusters.sort((a, b) => b.ratio - a.ratio || b.score - a.score);
  const mainTone = globalClusters[0];

  let primary = candidates[0] || null;
  let themeSource = null;
  let fallbackUsed = false;
  if (primary && primary.hsv[1] > options.graySaturation) {
    themeSource = primary;
  } else if (mainTone && mainTone.hsv[1] > options.graySaturation) {
    themeSource = mainTone;
    fallbackUsed = true;
  } else {
    const chromatic = subjectClusters
      .slice()
      .sort((a, b) => b.hsv[1] - a.hsv[1] || b.ratio - a.ratio)
      .find((item) => item.hsv[1] > options.graySaturation && item.ratio >= 0.03);
    if (chromatic) {
      themeSource = chromatic;
      fallbackUsed = true;
    }
  }

  const runnerUp = candidates[1];
  const gap = runnerUp ? Math.max(0, primary.score - runnerUp.score) : primary ? primary.score : 0;
  const sceneFactor = { product: 1, portrait: 0.92, generic: 0.8, landscape: 0.45 }[scene] || 0.8;
  let confidence = clamp((gap / 0.12) * sceneFactor, 0, 1);
  if (primary && primary.ratio > 0.5) confidence = Math.min(1, confidence + 0.08);
  if (fallbackUsed) confidence *= 0.6;
  if (scene === 'landscape') confidence = Math.min(confidence, 0.4);

  const sampled = Boolean(themeSource && themeSource.hsv[1] > options.graySaturation);
  const lum = validIndices.length ? lumSum / validIndices.length : null;
  const colorPalette = extractHuePalette(bgra, width, height);

  return {
    sampled,
    lum,
    hue: sampled ? themeSource.hsv[0] : null,
    sat: sampled ? themeSource.hsv[1] : null,
    scene,
    confidence: Math.round(confidence * 1000) / 1000,
    fallback_used: fallbackUsed,
    primary: primary ? asColor(primary, 'primary') : null,
    main_tone: mainTone ? asColor(mainTone, 'main_tone') : null,
    palette: colorPalette,
    theme_source: sampled ? (fallbackUsed ? 'main_tone' : 'primary') : null,
    diagnostics: {
      solid_background: solidBg,
      border_uniformity: Math.round(borderUniformity * 1000) / 1000,
      background_hex: hasBackground ? toHex(labToRgb(bgL, bgA, bgB)) : null,
      skin_ratio: Math.round(skinRatio * 1000) / 1000,
      objectness_concentration: Math.round(objectnessConcentration * 1000) / 1000,
      valid_pixels: validIndices.length,
      subject_clusters: subjectClusters.map((item) => asColor(item, 'candidate')),
      global_clusters: globalClusters.map((item) => asColor(item, 'candidate')),
    },
  };
}

module.exports = {
  analyzeBGRA,
  extractHuePalette,
  rgbToLab,
  labToRgb,
  rgbToHsv,
  deltaE76,
  relativeLuminance,
  toHex,
};
