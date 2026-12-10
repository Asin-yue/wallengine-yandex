import { canvasToPngBuffer, encodeApngDataUrl } from './apng-encoder.js';
import { getAsset, setSetting } from './db.js';

export const DEFAULT_CHROME_THEME_SETTINGS = {
  enabled: true,
  mode: 'adaptive-frame', // 'adaptive-frame' | 'aurora-apng' | 'video-apng'
  scrimOpacity: 0.55,
  blurPx: 14,
  toolbarOpacity: 0.45
};

let syncGeneration = 0;
let cachedVideoSample = {
  wallpaperId: null,
  frames: [] // Array<HTMLCanvasElement>
};
let cachedPreview = {
  wallpaperId: null,
  palette: null,
  img: null
};

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex([r, g, b]) {
  return (
    '#' +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
  );
}

function parseWeColorTriplet(val) {
  if (typeof val !== 'string') return null;
  const parts = val.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [clampByte(parts[0] * 255), clampByte(parts[1] * 255), clampByte(parts[2] * 255)];
}

function boostAccent([r, g, b]) {
  const max = Math.max(r, g, b, 1);
  const min = Math.min(r, g, b);
  const scale = max < 110 ? 150 / max : 1;
  let nr = clampByte(r * scale);
  let ng = clampByte(g * scale);
  let nb = clampByte(b * scale);
  if (max - min < 20) {
    nr = clampByte(nr * 0.7 + 56);
    ng = clampByte(ng * 0.85 + 140);
    nb = clampByte(nb * 1.0 + 220);
  }
  return [nr, ng, nb];
}

function darkenBase([r, g, b], factor = 0.22) {
  return [clampByte(r * factor + 6), clampByte(g * factor + 9), clampByte(b * factor + 18)];
}

async function loadImageFromBlob(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function extractPaletteFromImage(img) {
  const w = 48;
  const h = 27;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  let bestSatScore = -1;
  let bestSatRgb = [56, 189, 248];
  let secondRgb = [129, 140, 248];

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 32) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    rSum += r;
    gSum += g;
    bSum += b;
    count++;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max - min;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const score = sat * (luma > 35 && luma < 235 ? 1.35 : 0.7);
    if (score > bestSatScore) {
      secondRgb = bestSatRgb;
      bestSatScore = score;
      bestSatRgb = [r, g, b];
    }
  }

  const avg = count > 0 ? [rSum / count, gSum / count, bSum / count] : [20, 32, 68];
  const primary = boostAccent(bestSatScore > 22 ? bestSatRgb : avg);
  const secondary = boostAccent(secondRgb);

  return {
    primary,
    secondary,
    base1: darkenBase(avg, 0.25),
    base2: darkenBase(primary, 0.18)
  };
}

function extractPaletteFromProperties(userProps, schema = null) {
  if (!userProps || typeof userProps !== 'object') return null;
  const candidates = [];
  for (const key of ['color1', 'color2', 'schemecolor', 'accentcolor']) {
    if (userProps[key]) {
      const rgb = parseWeColorTriplet(userProps[key]);
      if (rgb) candidates.push(rgb);
    }
  }
  if (!candidates.length && schema && typeof schema === 'object') {
    for (const [k, def] of Object.entries(schema)) {
      if (def?.type === 'color' && userProps[k]) {
        const rgb = parseWeColorTriplet(userProps[k]);
        if (rgb) candidates.push(rgb);
      }
    }
  }
  if (!candidates.length) return null;
  const primary = boostAccent(candidates[0]);
  const secondary = boostAccent(candidates[1] || candidates[0]);
  return {
    primary,
    secondary,
    base1: darkenBase(primary, 0.2),
    base2: darkenBase(secondary, 0.16)
  };
}

function drawReadabilityScrim(ctx, width, height, scrimOpacity) {
  const topAlpha = Math.max(0.0, Math.min(0.95, Number(scrimOpacity) || 0));
  if (topAlpha <= 0.005) return;
  const botAlpha = Math.min(0.96, topAlpha + 0.1);
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, `rgba(5, 8, 18, ${topAlpha.toFixed(2)})`);
  grad.addColorStop(1, `rgba(7, 11, 22, ${botAlpha.toFixed(2)})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

/**
 * Generates a smooth looping APNG with ambient aurora waves in the active palette.
 */
async function buildAuroraApngDataUrl(palette, scrimOpacity) {
  const width = 320;
  const height = 180;
  const frameCount = 18;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const [r1, g1, b1] = palette.primary;
  const [r2, g2, b2] = palette.secondary;
  const base1Hex = rgbToHex(palette.base1);
  const base2Hex = rgbToHex(palette.base2);

  const buffers = [];

  for (let f = 0; f < frameCount; f++) {
    const phase = (f / frameCount) * Math.PI * 2;

    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, base1Hex);
    bg.addColorStop(0.5, '#080e1f');
    bg.addColorStop(1, base2Hex);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const ox1 = width * (0.28 + 0.18 * Math.sin(phase));
    const oy1 = height * (0.36 + 0.22 * Math.cos(phase));
    const gA = ctx.createRadialGradient(ox1, oy1, 4, ox1, oy1, width * 0.48);
    gA.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, 0.56)`);
    gA.addColorStop(1, `rgba(${r1}, ${g1}, ${b1}, 0)`);
    ctx.fillStyle = gA;
    ctx.fillRect(0, 0, width, height);

    const ox2 = width * (0.72 + 0.18 * Math.cos(phase));
    const oy2 = height * (0.64 + 0.22 * Math.sin(phase));
    const gB = ctx.createRadialGradient(ox2, oy2, 4, ox2, oy2, width * 0.5);
    gB.addColorStop(0, `rgba(${r2}, ${g2}, ${b2}, 0.52)`);
    gB.addColorStop(1, `rgba(${r2}, ${g2}, ${b2}, 0)`);
    ctx.fillStyle = gB;
    ctx.fillRect(0, 0, width, height);

    for (let layer = 0; layer < 2; layer++) {
      ctx.beginPath();
      const baseY = height * (layer === 0 ? 0.44 : 0.64);
      const amp = height * (layer === 0 ? 0.16 : 0.14);
      const dir = layer === 0 ? 1 : -1;
      for (let x = 0; x <= width; x += 12) {
        const nx = (x / width) * Math.PI * 2;
        const y =
          baseY +
          Math.sin(nx + phase * dir) * amp +
          Math.cos(nx * 2 - phase * dir) * (amp * 0.42);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fillStyle =
        layer === 0
          ? `rgba(${r1}, ${g1}, ${b1}, 0.36)`
          : `rgba(${r2}, ${g2}, ${b2}, 0.32)`;
      ctx.fill();
    }

    drawReadabilityScrim(ctx, width, height, scrimOpacity);
    buffers.push(await canvasToPngBuffer(canvas));
  }

  return encodeApngDataUrl(buffers, width, height, 90);
}

async function getOrSampleVideoFrames(wallpaperId, videoBlob) {
  if (cachedVideoSample.wallpaperId === wallpaperId && cachedVideoSample.frames.length > 0) {
    return cachedVideoSample.frames;
  }

  const width = 320;
  const height = 180;
  const sampleCount = 9;

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  const url = URL.createObjectURL(videoBlob);
  const rawFrames = [];

  try {
    video.src = url;
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Video metadata timeout')), 3500);
      video.onloadeddata = () => {
        clearTimeout(t);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(t);
        reject(new Error('Video load failed'));
      };
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0.3 ? video.duration : 2.0;
    const span = Math.min(duration * 0.85, 3.6);
    const startOffset = duration > 1.0 ? Math.min(0.4, duration * 0.08) : 0;

    for (let i = 0; i < sampleCount; i++) {
      const targetTime = startOffset + (span * i) / Math.max(1, sampleCount - 1);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 600);
        video.onseeked = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          video.currentTime = targetTime;
        } catch (_) {
          clearTimeout(timer);
          resolve();
        }
      });

      const fc = document.createElement('canvas');
      fc.width = width;
      fc.height = height;
      const fctx = fc.getContext('2d');
      const vw = video.videoWidth || width;
      const vh = video.videoHeight || height;
      const scale = Math.max(width / vw, height / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      fctx.drawImage(video, (width - dw) / 2, (height - dh) / 2, dw, dh);
      rawFrames.push(fc);
    }

    cachedVideoSample = { wallpaperId, frames: rawFrames };
    return rawFrames;
  } finally {
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch (_) {}
    URL.revokeObjectURL(url);
  }
}

async function buildVideoApngDataUrl(wallpaperId, videoBlob, blurPx, scrimOpacity) {
  const sampled = await getOrSampleVideoFrames(wallpaperId, videoBlob);
  const width = 320;
  const height = 180;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const blurScale = Math.max(0, Math.round((Number(blurPx) || 0) * 0.5));
  const renderedPngs = [];

  for (const srcCanvas of sampled) {
    ctx.fillStyle = '#060913';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    if (blurScale > 0) {
      ctx.filter = `blur(${blurScale}px) saturate(1.18)`;
    }
    const pad = blurScale * 2;
    ctx.drawImage(srcCanvas, -pad, -pad, width + pad * 2, height + pad * 2);
    ctx.restore();

    drawReadabilityScrim(ctx, width, height, scrimOpacity);
    renderedPngs.push(await canvasToPngBuffer(canvas));
  }

  const loopFrames = renderedPngs.slice();
  for (let i = renderedPngs.length - 2; i >= 1; i--) {
    loopFrames.push(renderedPngs[i]);
  }

  return encodeApngDataUrl(loopFrames, width, height, 100);
}

function buildAdaptiveFrameDataUrl(img, palette, blurPx, scrimOpacity, options = {}) {
  const width = 960;
  const height = 540;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const [r1, g1, b1] = palette.primary;
  const [r2, g2, b2] = palette.secondary;
  const blur = Math.max(0, Number(blurPx) || 0);

  if (options.useDynamicAurora || !img) {
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, rgbToHex(palette.base1));
    bg.addColorStop(0.55, '#070b18');
    bg.addColorStop(1, rgbToHex(palette.base2));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    if (blur > 0) {
      ctx.filter = `blur(${Math.max(10, Math.round(blur * 1.4))}px)`;
    }

    const g1Grad = ctx.createRadialGradient(width * 0.3, height * 0.42, 16, width * 0.3, height * 0.42, width * 0.56);
    g1Grad.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, 0.72)`);
    g1Grad.addColorStop(0.5, `rgba(${r1}, ${g1}, ${b1}, 0.28)`);
    g1Grad.addColorStop(1, `rgba(${r1}, ${g1}, ${b1}, 0)`);
    ctx.fillStyle = g1Grad;
    ctx.fillRect(0, 0, width, height);

    const g2Grad = ctx.createRadialGradient(width * 0.74, height * 0.38, 16, width * 0.74, height * 0.38, width * 0.54);
    g2Grad.addColorStop(0, `rgba(${r2}, ${g2}, ${b2}, 0.68)`);
    g2Grad.addColorStop(0.52, `rgba(${r2}, ${g2}, ${b2}, 0.24)`);
    g2Grad.addColorStop(1, `rgba(${r2}, ${g2}, ${b2}, 0)`);
    ctx.fillStyle = g2Grad;
    ctx.fillRect(0, 0, width, height);

    ctx.beginPath();
    ctx.moveTo(0, height * 0.62);
    ctx.bezierCurveTo(width * 0.28, height * 0.34, width * 0.64, height * 0.74, width, height * 0.42);
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    const ribbon = ctx.createLinearGradient(0, height * 0.35, width, height);
    ribbon.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, 0.46)`);
    ribbon.addColorStop(1, `rgba(${r2}, ${g2}, ${b2}, 0.44)`);
    ctx.fillStyle = ribbon;
    ctx.fill();

    ctx.restore();
  } else {
    ctx.fillStyle = '#060913';
    ctx.fillRect(0, 0, width, height);

    const imgW = img.naturalWidth || img.width || width;
    const imgH = img.naturalHeight || img.height || height;
    const pad = blur * 2.2;
    const scale = Math.max((width + pad * 2) / imgW, (height + pad * 2) / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;

    ctx.save();
    if (blur > 0) {
      ctx.filter = `blur(${blur}px) saturate(1.22)`;
    }
    ctx.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
    ctx.restore();

    if (options.tintCustomProps) {
      ctx.save();
      ctx.globalCompositeOperation = 'color';
      ctx.globalAlpha = 0.65;
      const tintGrad = ctx.createLinearGradient(0, 0, width, height);
      tintGrad.addColorStop(0, rgbToHex(palette.primary));
      tintGrad.addColorStop(1, rgbToHex(palette.secondary));
      ctx.fillStyle = tintGrad;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  drawReadabilityScrim(ctx, width, height, scrimOpacity);
  return canvas.toDataURL('image/png');
}

export async function extractWallpaperPalette(wallpaper) {
  const wpId = wallpaper?.id || null;
  const propPalette = extractPaletteFromProperties(wallpaper?.userProperties, wallpaper?.propertiesSchema);

  if (wpId && cachedPreview.wallpaperId === wpId && cachedPreview.palette && !propPalette) {
    return { palette: cachedPreview.palette, previewImg: cachedPreview.img, hasCustomProps: false };
  }

  let palette = propPalette || {
    primary: [56, 189, 248],
    secondary: [129, 140, 248],
    base1: [11, 18, 36],
    base2: [16, 20, 44]
  };

  let previewImg = wpId && cachedPreview.wallpaperId === wpId ? cachedPreview.img : null;
  if (!previewImg && wpId && wallpaper?.previewPath) {
    try {
      const asset = await getAsset(wpId, wallpaper.previewPath);
      if (asset?.blob) {
        previewImg = await loadImageFromBlob(asset.blob);
      }
    } catch (_) {
      previewImg = null;
    }
  }

  if (previewImg && !propPalette) {
    palette = extractPaletteFromImage(previewImg);
  }

  cachedPreview = { wallpaperId: wpId, palette, img: previewImg };
  return { palette, previewImg, hasCustomProps: Boolean(propPalette) };
}

/**
 * Generates and applies a readable Firefox browser chrome theme across the top
 * toolbar and vertical tabs sidebar, with race protection and cached frame reuse.
 */
export async function syncBrowserChromeTheme(wallpaper, settings) {
  const myGen = ++syncGeneration;
  const rawCfg = { ...DEFAULT_CHROME_THEME_SETTINGS, ...(settings || {}) };

  let mode = rawCfg.mode;
  if (mode === 'animated-svg' || mode === 'animated-apng') {
    mode = 'aurora-apng';
  }
  if (!['adaptive-frame', 'aurora-apng', 'video-apng'].includes(mode)) {
    mode = 'adaptive-frame';
  }
  const cfg = { ...rawCfg, mode };

  const { palette, previewImg, hasCustomProps } = await extractWallpaperPalette(wallpaper);
  if (myGen !== syncGeneration) return { superseded: true };

  const palettePayload = {
    primaryHex: rgbToHex(palette.primary),
    secondaryHex: rgbToHex(palette.secondary),
    base1Hex: rgbToHex(palette.base1),
    base2Hex: rgbToHex(palette.base2)
  };
  await setSetting('lastThemePalette', palettePayload);

  if (!cfg.enabled) {
    await setSetting('lastBuiltTheme', null);
    if (typeof browser !== 'undefined' && browser.theme) {
      await browser.theme.reset();
    }
    return {
      supported: typeof browser !== 'undefined' && Boolean(browser.theme),
      applied: false,
      palette: palettePayload
    };
  }

  const accentHex = palettePayload.primaryHex;
  const frameBgHex = palettePayload.base1Hex;
  const toolbarAlpha = Math.max(0.05, Math.min(0.95, Number(cfg.toolbarOpacity) ?? 0.45));
  const sidebarAlpha = Math.max(0.0, Math.min(0.88, toolbarAlpha * 0.85));

  let windowBgUrl = null;
  if (cfg.mode === 'video-apng' && wallpaper?.type === 'video' && wallpaper?.id && wallpaper?.entryFile) {
    try {
      const videoAsset = await getAsset(wallpaper.id, wallpaper.entryFile);
      if (myGen !== syncGeneration) return { superseded: true };
      if (videoAsset?.blob) {
        windowBgUrl = await buildVideoApngDataUrl(
          wallpaper.id,
          videoAsset.blob,
          cfg.blurPx,
          cfg.scrimOpacity
        );
      }
    } catch (err) {
      console.warn('[WallEngine] Video APNG generation failed, falling back to Aurora APNG:', err);
    }
  }

  if (myGen !== syncGeneration) return { superseded: true };

  if (cfg.mode === 'aurora-apng' || (cfg.mode === 'video-apng' && !windowBgUrl)) {
    windowBgUrl = await buildAuroraApngDataUrl(palette, cfg.scrimOpacity);
  } else if (!windowBgUrl) {
    windowBgUrl = buildAdaptiveFrameDataUrl(previewImg, palette, cfg.blurPx, cfg.scrimOpacity, {
      useDynamicAurora: Boolean(wallpaper?.isBuiltIn || wallpaper?.id === 'builtin-aurora-webgl'),
      tintCustomProps: hasCustomProps
    });
  }

  if (myGen !== syncGeneration) return { superseded: true };

  const colors = {
    frame: frameBgHex,
    frame_inactive: '#090d1a',
    tab_background_text: '#e2e8f0',
    tab_text: '#ffffff',
    tab_selected: `rgba(13, 19, 36, ${Math.max(0.45, toolbarAlpha).toFixed(2)})`,
    tab_line: accentHex,
    tab_loading: accentHex,
    sidebar: `rgba(8, 12, 24, ${sidebarAlpha.toFixed(2)})`,
    sidebar_text: '#f1f5f9',
    sidebar_border: 'rgba(255, 255, 255, 0.12)',
    sidebar_highlight: 'rgba(56, 189, 248, 0.24)',
    sidebar_highlight_text: '#ffffff',
    toolbar: `rgba(10, 15, 29, ${toolbarAlpha.toFixed(2)})`,
    toolbar_text: '#f1f5f9',
    toolbar_top_separator: 'rgba(255, 255, 255, 0.08)',
    toolbar_bottom_separator: 'rgba(255, 255, 255, 0.09)',
    toolbar_field: 'rgba(7, 10, 20, 0.86)',
    toolbar_field_text: '#f8fafc',
    toolbar_field_border: 'rgba(255, 255, 255, 0.14)',
    toolbar_field_focus: 'rgba(11, 16, 32, 0.96)',
    toolbar_field_text_focus: '#ffffff',
    toolbar_field_border_focus: accentHex,
    popup: '#0f172a',
    popup_text: '#f1f5f9',
    popup_border: 'rgba(255, 255, 255, 0.14)',
    icons: '#e2e8f0',
    icons_attention: accentHex,
    ntp_background: '#040712',
    ntp_text: '#f1f5f9'
  };

  const fullPayload = {
    images: {
      additional_backgrounds: [windowBgUrl]
    },
    properties: {
      backgrounds_area: 'window',
      additional_backgrounds_alignment: ['left top'],
      additional_backgrounds_tiling: ['no-repeat'],
      additional_backgrounds_size: ['cover']
    },
    colors
  };

  if (typeof browser === 'undefined' || !browser.theme) {
    await setSetting('lastBuiltTheme', fullPayload);
    return { supported: false, applied: false, palette: palettePayload };
  }

  try {
    await browser.theme.update(fullPayload);
    if (myGen !== syncGeneration) return { superseded: true };
    await setSetting('lastBuiltTheme', fullPayload);
    return { supported: true, applied: true, mode: cfg.mode, palette: palettePayload, windowBg: true };
  } catch (err) {
    const fallbackPayload = {
      images: {
        theme_frame: windowBgUrl
      },
      colors
    };
    await browser.theme.update(fallbackPayload);
    if (myGen !== syncGeneration) return { superseded: true };
    await setSetting('lastBuiltTheme', fallbackPayload);
    return {
      supported: true,
      applied: true,
      mode: cfg.mode,
      palette: palettePayload,
      windowBg: false,
      fallbackReason: err?.message || String(err)
    };
  }
}
