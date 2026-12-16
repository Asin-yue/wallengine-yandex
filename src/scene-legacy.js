import { ObjectUrlPool } from './db.js';

function unwrapVal(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
    return v.value;
  }
  return v;
}

function parseVec(raw, fallback = [0, 0, 0]) {
  const v = unwrapVal(raw);
  if (typeof v !== 'string') return fallback.slice();
  const parts = v.trim().split(/\s+/).map(Number);
  return fallback.map((fb, idx) => (Number.isFinite(parts[idx]) ? parts[idx] : fb));
}

function parseScalarOrVec2(raw, fallback = [0, 0]) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return [raw, raw];
  }
  if (typeof raw === 'string') {
    const parts = raw.trim().split(/\s+/).map(Number).filter(Number.isFinite);
    if (parts.length === 1) return [parts[0], parts[0]];
    if (parts.length >= 2) return [parts[0], parts[1]];
  }
  return fallback.slice();
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function evalUserVisibility(prop, userProperties, defaultVal = true) {
  if (prop == null || prop === '') return defaultVal;
  if (typeof prop === 'object' && !Array.isArray(prop) && prop.user) {
    if (typeof prop.user === 'string') {
      if (userProperties && prop.user in userProperties) {
        return Boolean(userProperties[prop.user]);
      }
    } else if (typeof prop.user === 'object' && prop.user.name) {
      const name = prop.user.name;
      if (userProperties && name in userProperties) {
        return String(userProperties[name]) === String(prop.user.condition ?? '');
      }
    }
  }
  const raw = unwrapVal(prop);
  if (raw === false || raw === 'false') return false;
  if (raw === true || raw === 'true') return true;
  return defaultVal;
}

function evalUserNumber(prop, userProperties, fallback = 1) {
  if (prop == null || prop === '') return fallback;
  if (typeof prop === 'object' && !Array.isArray(prop) && prop.user) {
    const key = typeof prop.user === 'string' ? prop.user : prop.user?.name;
    if (key && userProperties && key in userProperties) {
      const n = Number(userProperties[key]);
      if (Number.isFinite(n)) return n;
    }
  }
  const n = Number(unwrapVal(prop));
  return Number.isFinite(n) ? n : fallback;
}

function resolveWorldTransform(obj, nodeMap, projW, projH, userProperties) {
  const chain = [];
  const visited = new Set();
  let cur = obj;

  while (cur) {
    const curId = cur.id != null ? String(cur.id) : null;
    if (curId) {
      if (visited.has(curId)) break;
      visited.add(curId);
    }
    chain.push(cur);
    if (cur.parent == null || cur.parent === '' || !nodeMap) break;
    cur = nodeMap.get(String(cur.parent)) || null;
  }

  chain.reverse();

  let wx = 0;
  let wy = 0;
  let sx = 1;
  let sy = 1;
  let rotZ = 0;
  let flipX = false;
  let alpha = 1;

  for (let i = 0; i < chain.length; i++) {
    const n = chain[i];
    if (!evalUserVisibility(n.visible, userProperties, true)) {
      return { visible: false };
    }
    const a = n.alpha !== undefined && n.alpha !== null ? evalUserNumber(n.alpha, userProperties, 1) : 1;
    if (!Number.isFinite(a) || a <= 0) {
      return { visible: false };
    }
    alpha *= Math.max(0, Math.min(1, a));

    const isRoot = i === 0 && (n.parent == null || n.parent === '');
    const locOrigin = parseVec(n.origin, isRoot ? [projW / 2, projH / 2, 0] : [0, 0, 0]);
    const locScale = parseVec(n.scale, [1, 1, 1]);
    const locAngles = parseVec(n.angles, [0, 0, 0]);

    const lx = locOrigin[0] * sx;
    const ly = locOrigin[1] * sy;
    const cos = Math.cos(rotZ);
    const sin = Math.sin(rotZ);
    wx += lx * cos - ly * sin;
    wy += lx * sin + ly * cos;

    sx *= Number.isFinite(locScale[0]) ? locScale[0] : 1;
    sy *= Number.isFinite(locScale[1]) ? locScale[1] : 1;
    rotZ += Number.isFinite(locAngles[2]) ? locAngles[2] : 0;

    if (Math.abs(Math.abs(locAngles[1] || 0) - Math.PI) < 0.35) {
      flipX = !flipX;
    }
  }

  return {
    visible: true,
    x: wx,
    y: wy,
    scaleX: sx,
    scaleY: sy,
    rotZ,
    flipX,
    alpha: Math.max(0, Math.min(1, alpha))
  };
}

function isIgnoredRuntimeLayer(obj, media) {
  const img = String(obj.image || '').toLowerCase();
  if (
    img.includes('models/util/') ||
    img.includes('solidlayer') ||
    img.includes('composelayer') ||
    img.includes('projectlayer') ||
    img.includes('fullscreenlayer') ||
    img.includes('solid_instance_model_')
  ) {
    return true;
  }
  const mw = media?.videoWidth || media?.naturalWidth || 0;
  const mh = media?.videoHeight || media?.naturalHeight || 0;
  if (mw > 0 && mw <= 8 && mh > 0 && mh <= 8) return true;
  return false;
}

function extractColorkeyEffect(obj) {
  const effects = Array.isArray(obj.effects) ? obj.effects : [];
  for (const eff of effects) {
    if (!eff || eff.visible === false) continue;
    const tag = `${eff.file || ''} ${eff.name || ''}`.toLowerCase();
    const vals = eff.passes?.[0]?.constantshadervalues;
    if (tag.includes('colorkey') || (vals && vals.color && vals.tolerance !== undefined)) {
      const rgb = parseVec(vals?.color, [0, 0.85, 0]).map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255));
      const tolRaw = Number(unwrapVal(vals?.tolerance));
      const fuzzRaw = Number(unwrapVal(vals?.fuzziness));
      return {
        rgb,
        tolerance: Number.isFinite(tolRaw) ? Math.max(0.05, tolRaw) : 0.2,
        fuzziness: Number.isFinite(fuzzRaw) ? Math.max(0.05, fuzzRaw) : 0.35
      };
    }
  }
  return null;
}

function renderChromaKeyed(mediaEl, isVideo, keyCfg, cache) {
  const srcW = isVideo ? mediaEl.videoWidth : mediaEl.naturalWidth;
  const srcH = isVideo ? mediaEl.videoHeight : mediaEl.naturalHeight;
  if (!srcW || !srcH) return null;

  if (!isVideo && cache.staticCanvas) {
    return cache.staticCanvas;
  }

  const maxDim = isVideo ? 640 : 1280;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  if (!cache.canvas) {
    cache.canvas = document.createElement('canvas');
    cache.ctx = cache.canvas.getContext('2d', { willReadFrequently: true });
  }
  if (cache.canvas.width !== w || cache.canvas.height !== h) {
    cache.canvas.width = w;
    cache.canvas.height = h;
  }

  const ctx = cache.ctx;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(mediaEl, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const [kr, kg, kb] = keyCfg.rgb;
  const hardCut = keyCfg.tolerance * 0.95;
  const softEnd = hardCut + Math.max(0.08, Math.min(0.45, keyCfg.fuzziness * 0.25));
  const softSpan = Math.max(0.01, softEnd - hardCut);
  const invNorm = 1 / 441.67295593;
  const isGreenKey = kg > kr + 35 && kg > kb + 35;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dr = r - kr;
    const dg = g - kg;
    const db = b - kb;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db) * invNorm;

    if (dist <= hardCut) {
      data[i + 3] = 0;
    } else if (dist < softEnd) {
      const k = (dist - hardCut) / softSpan;
      data[i + 3] = Math.round(data[i + 3] * k * k);
      if (isGreenKey && g > Math.max(r, b)) {
        data[i + 1] = Math.max(r, b);
      }
    } else if (isGreenKey && dist < softEnd + 0.14 && g > Math.max(r, b)) {
      data[i + 1] = Math.round((g + Math.max(r, b)) * 0.5);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  if (!isVideo) {
    cache.staticCanvas = cache.canvas;
  }
  return cache.canvas;
}

function createSoftGlowSprite(rgbTuple) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const [r, g, b] = rgbTuple;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.72)`);
  grad.addColorStop(0.35, `rgba(${r}, ${g}, ${b}, 0.26)`);
  grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return c;
}

class ParticleEmitterInstance {
  constructor(pDesc, texImg, projW, projH) {
    const def = pDesc.particleJson || {};
    const sceneObj = pDesc.sceneObj || {};
    this.def = def;
    this.texImg = texImg;
    this.sceneObj = sceneObj;
    this.projW = projW;
    this.projH = projH;

    const matPath = String(def.material || '').toLowerCase();
    this.isRefractive = Boolean(pDesc.materialCombos?.REFRACT) || /refract|rain_screen/i.test(matPath);
    const trailRenderer = (def.renderer || []).find((r) => r.name === 'spritetrail');
    this.isTrail = Boolean(trailRenderer);
    this.trailLengthScale = Number(trailRenderer?.length) || 0.015;
    this.trailMaxLen = Number(trailRenderer?.maxlength) || 90;

    const ovr = sceneObj.instanceoverride || {};
    const countMult = Number.isFinite(Number(ovr.count)) && Number(ovr.count) > 0 ? Number(ovr.count) : 1;
    const rateMult = Number.isFinite(Number(ovr.rate)) && Number(ovr.rate) > 0 ? Number(ovr.rate) : 1;
    const speedMult = Number.isFinite(Number(ovr.speed)) && Number(ovr.speed) > 0 ? Number(ovr.speed) : 1;
    const lifeMult = Number.isFinite(Number(ovr.lifetime)) && Number(ovr.lifetime) > 0 ? Number(ovr.lifetime) : 1;
    this.overrideAlpha = Number.isFinite(Number(ovr.alpha)) ? Math.max(0, Math.min(1, Number(ovr.alpha))) : 1;
    this.sizeScale = Number.isFinite(Number(ovr.size)) && Number(ovr.size) > 0 ? Number(ovr.size) : 1;
    this.speedMult = speedMult;

    this.maxCount = Math.min(420, Math.max(8, Math.round((Number(def.maxcount) || 120) * Math.min(2, countMult))));
    const emitter = Array.isArray(def.emitter) ? def.emitter[0] : null;
    this.emitterName = String(emitter?.name || 'sphererandom').toLowerCase();
    this.rate = Math.min(180, Math.max(1, (Number(emitter?.rate) || 20) * rateMult));
    this.emitterOrigin = parseVec(emitter?.origin, [0, 0, 0]);
    this.distMin = parseScalarOrVec2(emitter?.distancemin, [0, 0]);
    this.distMax = parseScalarOrVec2(emitter?.distancemax, [projW * 0.45, projH * 0.45]);
    this.directions = parseVec(emitter?.directions, [1, 1, 0]);

    this.lifeMin = 3;
    this.lifeMax = 8;
    this.sizeMin = 4;
    this.sizeMax = 18;
    this.velMin = [-20, -40, 0];
    this.velMax = [20, 40, 0];
    this.colMin = [220, 230, 255];
    this.colMax = [255, 255, 255];
    this.alphaMin = 1;
    this.alphaMax = 1;

    for (const init of def.initializer || []) {
      if (init.name === 'lifetimerandom') {
        this.lifeMin = Math.max(0.15, (Number(init.min) || 3) * lifeMult);
        this.lifeMax = Math.max(this.lifeMin, (Number(init.max) || 8) * lifeMult);
      } else if (init.name === 'sizerandom') {
        this.sizeMin = Math.max(1, Number(init.min) || 3);
        this.sizeMax = Math.max(this.sizeMin, Number(init.max) || 12);
      } else if (init.name === 'velocityrandom') {
        this.velMin = parseVec(init.min, this.velMin);
        this.velMax = parseVec(init.max, init.min ? this.velMin : this.velMax);
      } else if (init.name === 'colorrandom') {
        this.colMin = parseVec(init.min, this.colMin);
        this.colMax = parseVec(init.max, init.min ? this.colMin : this.colMax);
      } else if (init.name === 'alpharandom') {
        const aMin = Number.isFinite(Number(init.min)) ? Number(init.min) : 0.15;
        const aMax = Number.isFinite(Number(init.max)) ? Number(init.max) : Math.max(aMin, 0.5);
        this.alphaMin = Math.max(0.02, Math.min(1, aMin));
        this.alphaMax = Math.max(this.alphaMin, Math.min(1, aMax));
      }
    }

    this.overrideColor = ovr.colorn
      ? parseVec(ovr.colorn, [1, 1, 1]).map((v) => Math.round(v * 255))
      : null;

    this.gravity = [0, 0, 0];
    this.oscillate = null;
    this.fadeIn = 0.15;
    this.fadeOut = 0.85;
    for (const op of def.operator || []) {
      if (op.name === 'movement') {
        this.gravity = parseVec(op.gravity, [0, 0, 0]);
      } else if (op.name === 'oscillateposition') {
        this.oscillate = {
          freqMin: Number(op.frequencymin) || 0.5,
          freqMax: Number(op.frequencymax) || 1.2,
          scaleMin: Number(op.scalemin) || 10,
          scaleMax: Number(op.scalemax) || 30,
          mask: parseVec(op.mask, [1, 0.5, 0])
        };
      } else if (op.name === 'alphafade') {
        if (Number.isFinite(Number(op.fadeintime))) this.fadeIn = Number(op.fadeintime);
        if (Number.isFinite(Number(op.fadeouttime))) this.fadeOut = Number(op.fadeouttime);
      }
    }

    this.particles = [];
    this.emitAccum = 0;

    const avgRgb = this.overrideColor || [
      Math.round((this.colMin[0] + this.colMax[0]) / 2),
      Math.round((this.colMin[1] + this.colMax[1]) / 2),
      Math.round((this.colMin[2] + this.colMax[2]) / 2)
    ];
    this.isFog = /fog|smoke|mist|cloud/i.test(matPath) || (this.sizeMax * this.sizeScale > 160 && !this.isTrail);
    this.glowSprite = createSoftGlowSprite(avgRgb);
    this.skipUntexturedOversized = !this.texImg && this.isFog && this.sizeMax * this.sizeScale > 450;

    if (!this.skipUntexturedOversized) {
      const warmSec = Math.min(5, Number(def.starttime) || 1.5);
      for (let t = 0; t < warmSec; t += 0.1) {
        this.step(0.1);
      }
    }
  }

  _spawnOne() {
    let lx;
    let ly;
    if (this.emitterName === 'boxrandom') {
      lx = this.emitterOrigin[0] + randRange(-this.distMax[0], this.distMax[0]);
      ly = this.emitterOrigin[1] + randRange(-this.distMax[1], this.distMax[1]);
    } else {
      const angle = Math.random() * Math.PI * 2;
      const dx = randRange(this.distMin[0], this.distMax[0]);
      const dy = randRange(this.distMin[1], this.distMax[1]);
      lx = this.emitterOrigin[0] + Math.cos(angle) * dx * (this.directions[0] ?? 1);
      ly = this.emitterOrigin[1] + Math.sin(angle) * dy * (this.directions[1] ?? 1);
    }

    const col = this.overrideColor || [
      Math.round(randRange(this.colMin[0], this.colMax[0])),
      Math.round(randRange(this.colMin[1], this.colMax[1])),
      Math.round(randRange(this.colMin[2], this.colMax[2]))
    ];

    this.particles.push({
      x: lx,
      y: ly,
      vx: randRange(this.velMin[0], this.velMax[0]) * this.speedMult,
      vy: randRange(this.velMin[1], this.velMax[1]) * this.speedMult,
      life: 0,
      maxLife: randRange(this.lifeMin, this.lifeMax),
      size: randRange(this.sizeMin, this.sizeMax) * this.sizeScale,
      alpha: randRange(this.alphaMin, this.alphaMax) * this.overrideAlpha,
      rgb: col,
      oscPhase: Math.random() * Math.PI * 2,
      oscFreq: this.oscillate ? randRange(this.oscillate.freqMin, this.oscillate.freqMax) : 1,
      oscAmp: this.oscillate ? randRange(this.oscillate.scaleMin, this.oscillate.scaleMax) : 0
    });
  }

  step(dt) {
    if (this.skipUntexturedOversized) return;
    this.emitAccum += this.rate * dt;
    while (this.emitAccum >= 1 && this.particles.length < this.maxCount) {
      this._spawnOne();
      this.emitAccum -= 1;
    }
    if (this.emitAccum > 2) this.emitAccum = 0;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vx += this.gravity[0] * dt;
      p.vy += this.gravity[1] * dt;

      let ox = 0;
      let oy = 0;
      if (this.oscillate) {
        const w = Math.sin(p.life * p.oscFreq + p.oscPhase) * p.oscAmp * dt;
        ox = w * this.oscillate.mask[0];
        oy = w * this.oscillate.mask[1];
      }
      p.x += p.vx * dt + ox;
      p.y += p.vy * dt + oy;
    }
  }

  draw(ctx, nodeMap, userProperties, fitScale, offsetX, offsetY, pxShiftX, pxShiftY) {
    if (this.skipUntexturedOversized) return;
    const xf = resolveWorldTransform(this.sceneObj, nodeMap, this.projW, this.projH, userProperties);
    if (!xf.visible || xf.alpha <= 0) return;

    const pDepth = parseVec(this.sceneObj.parallaxDepth, [1, 1]);
    const sxAbs = Math.max(0.15, Math.min(4, Math.abs(xf.scaleX || 1)));
    const syAbs = Math.max(0.15, Math.min(4, Math.abs(xf.scaleY || 1)));
    const sAvg = (sxAbs + syAbs) * 0.5;

    for (const p of this.particles) {
      const t = p.life / p.maxLife;
      let fade = 1;
      if (t < this.fadeIn && this.fadeIn > 0) fade = t / this.fadeIn;
      else if (t > this.fadeOut && this.fadeOut < 1) fade = Math.max(0, (1 - t) / (1 - this.fadeOut));

      const wx = xf.x + p.x * (xf.scaleX || 1);
      const wy = xf.y + p.y * (xf.scaleY || 1);
      const cx = wx * fitScale + offsetX + pxShiftX * pDepth[0];
      const cy = (this.projH - wy) * fitScale + offsetY + pxShiftY * pDepth[1];
      const effAlpha = Math.max(0, Math.min(1, fade * p.alpha * xf.alpha));
      if (effAlpha <= 0.005) continue;

      ctx.save();
      if (this.isTrail) {
        const speedMag = Math.hypot(p.vx, p.vy);
        if (speedMag < 5) {
          ctx.restore();
          continue;
        }
        const lenPx = Math.min(
          this.trailMaxLen * fitScale,
          Math.max(8 * fitScale, speedMag * this.trailLengthScale * sAvg * fitScale)
        );
        const dx = (p.vx * (xf.scaleX >= 0 ? 1 : -1)) / speedMag;
        const dy = (-p.vy * (xf.scaleY >= 0 ? 1 : -1)) / speedMag;
        const [r, g, b] = p.rgb;
        const strokeAlpha = this.isRefractive ? Math.min(0.24, effAlpha * 0.45) : Math.min(0.6, effAlpha * 0.8);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${strokeAlpha})`;
        ctx.lineWidth = Math.max(1, Math.min(2.6, p.size * 0.14 * fitScale));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx - dx * lenPx, cy - dy * lenPx);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (this.isRefractive) {
        // Refractive screen droplets don't have opaque diffuse color; draw subtle glass glint only
        const dropR = Math.max(3, Math.min(18, p.size * sAvg * fitScale * 0.28));
        ctx.globalAlpha = Math.min(0.09, effAlpha * 0.14);
        ctx.strokeStyle = 'rgba(220, 238, 255, 0.9)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, dropR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (this.isFog) {
        const fogSize = Math.min(this.projW * 0.65 * fitScale, Math.max(24, p.size * sAvg * fitScale));
        ctx.globalAlpha = Math.min(0.14, effAlpha * 0.35);
        ctx.globalCompositeOperation = 'screen';
        ctx.drawImage(this.texImg || this.glowSprite, cx - fogSize / 2, cy - fogSize / 2, fogSize, fogSize);
        ctx.restore();
        continue;
      }

      if (this.texImg) {
        const r = Math.max(2, Math.min(96 * fitScale, p.size * sAvg * fitScale));
        ctx.globalAlpha = Math.min(0.85, effAlpha * 0.8);
        ctx.globalCompositeOperation = 'screen';
        ctx.drawImage(this.texImg, cx - r / 2, cy - r / 2, r, r);
      } else {
        const r = Math.max(2, Math.min(28 * fitScale, p.size * sAvg * fitScale));
        ctx.globalAlpha = Math.min(0.65, effAlpha * 0.5);
        ctx.globalCompositeOperation = 'screen';
        ctx.drawImage(this.glowSprite, cx - r / 2, cy - r / 2, r, r);
      }
      ctx.restore();
    }
  }
}

/**
 * Renders basic 2D Wallpaper Engine Scenes (unpacked or from .pkg) onto a fullscreen Canvas,
 * supporting image/video layers, parent transforms, colorkey chroma-keying, parallax, and particles.
 */
export class LegacySceneStage {
  constructor(container) {
    this.container = container;
    this.urlPool = new ObjectUrlPool();
    this.canvas = null;
    this.ctx = null;
    this.rafId = null;
    this.videos = [];

    this.manifest = null;
    this.nodeMap = new Map();
    this.layers = [];
    this.particleSystems = [];

    this.parallaxEnabled = true;
    this.particlesEnabled = true;
    this.hiddenBehavior = 'pause';
    this.manualPaused = false;
    this.unloadedDueToHidden = false;
    this.cachedMountArgs = null;

    this.mouseX = 0.5;
    this.mouseY = 0.5;
    this.targetMouseX = 0.5;
    this.targetMouseY = 0.5;
    this.elapsed = 0;
    this.lastTime = 0;

    this._onPointerMove = (e) => {
      if (!this.parallaxEnabled) return;
      this.targetMouseX = e.clientX / Math.max(1, window.innerWidth);
      this.targetMouseY = e.clientY / Math.max(1, window.innerHeight);
    };
    this._onResize = () => this._resizeCanvas();
  }

  async mount(manifest, assetMap, userProperties = {}) {
    this.destroy();
    this.cachedMountArgs = { manifest, assetMap, userProperties };
    this.manifest = manifest;

    if (document.visibilityState === 'hidden' && this.hiddenBehavior === 'unload') {
      this.unloadedDueToHidden = true;
      return;
    }

    await this._buildAndStart(manifest, assetMap, userProperties);
  }

  async _buildAndStart(manifest, assetMap, userProperties) {
    const canvas = document.createElement('canvas');
    canvas.className = 'stage-web';
    canvas.style.pointerEvents = 'none';
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.container.appendChild(canvas);

    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('resize', this._onResize);
    this._resizeCanvas();

    const scene = manifest.sceneJson || {};
    const proj = scene.general?.orthogonalprojection;
    this.projW = Number(proj?.width) || Number(manifest.inferredWidth) || 1920;
    this.projH = Number(proj?.height) || Number(manifest.inferredHeight) || 1080;

    const clearRgb = parseVec(scene.general?.clearcolor, [0.03, 0.04, 0.08]).map((c) => Math.round(c * 255));
    this.clearColor = `rgb(${clearRgb[0]}, ${clearRgb[1]}, ${clearRgb[2]})`;
    this.userProperties = userProperties || {};

    this.nodeMap = new Map();
    for (const [id, node] of Object.entries(manifest.nodes || {})) {
      this.nodeMap.set(String(id), node);
    }

    this.layers = [];
    this.particleSystems = [];

    for (const layerDesc of manifest.layers || []) {
      const asset = layerDesc.textureAssetPath ? assetMap.get(layerDesc.textureAssetPath) : null;
      if (!asset) continue;

      const colorkeyCfg = extractColorkeyEffect(layerDesc.sceneObj || {});
      if (asset.mimeType.startsWith('video/')) {
        const video = document.createElement('video');
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.src = this.urlPool.create(asset.blob);
        video.play().catch(() => {});
        this.videos.push(video);
        this.layers.push({
          ...layerDesc,
          mediaEl: video,
          isVideo: true,
          colorkeyCfg,
          keyCache: colorkeyCfg ? {} : null
        });
      } else {
        const img = await this._loadImg(asset.blob);
        if (img) {
          this.layers.push({
            ...layerDesc,
            mediaEl: img,
            isVideo: false,
            colorkeyCfg,
            keyCache: colorkeyCfg ? {} : null
          });
        }
      }
    }

    for (const pDesc of manifest.particles || []) {
      const asset = pDesc.textureAssetPath ? assetMap.get(pDesc.textureAssetPath) : null;
      const texImg = asset ? await this._loadImg(asset.blob) : null;
      this.particleSystems.push(new ParticleEmitterInstance(pDesc, texImg, this.projW, this.projH));
    }

    this.lastTime = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      const paused = this.manualPaused || (this.hiddenBehavior === 'pause' && document.visibilityState === 'hidden');
      if (!paused) {
        this.elapsed += dt;
        this._renderFrame(dt);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _loadImg(blob) {
    return new Promise((resolve) => {
      const img = new Image();
      const url = this.urlPool.create(blob);
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  _resizeCanvas() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    this.canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
  }

  _renderFrame(dt) {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;
    const cw = this.canvas.width;
    const ch = this.canvas.height;

    ctx.fillStyle = this.clearColor || '#050814';
    ctx.fillRect(0, 0, cw, ch);

    this.mouseX += (this.targetMouseX - this.mouseX) * 0.08;
    this.mouseY += (this.targetMouseY - this.mouseY) * 0.08;

    const fitScale = Math.max(cw / this.projW, ch / this.projH);
    const drawnProjW = this.projW * fitScale;
    const drawnProjH = this.projH * fitScale;
    const offsetX = (cw - drawnProjW) / 2;
    const offsetY = (ch - drawnProjH) / 2;

    const parallaxAmp = this.parallaxEnabled ? Math.min(cw, ch) * 0.025 : 0;
    const pxShiftX = (0.5 - this.mouseX) * parallaxAmp;
    const pxShiftY = (0.5 - this.mouseY) * parallaxAmp;

    for (const layer of this.layers) {
      const obj = layer.sceneObj || {};
      const media = layer.mediaEl;
      if (isIgnoredRuntimeLayer(obj, media)) continue;
      if (layer.isVideo && media.readyState < 2) continue;

      const xf = resolveWorldTransform(obj, this.nodeMap, this.projW, this.projH, this.userProperties);
      if (!xf.visible || xf.alpha <= 0) continue;

      const size = parseVec(obj.size, [
        media.videoWidth || media.naturalWidth || this.projW,
        media.videoHeight || media.naturalHeight || this.projH
      ]);
      const pDepth = parseVec(obj.parallaxDepth, [1, 1]);

      const cx = xf.x * fitScale + offsetX + pxShiftX * pDepth[0];
      const cy = (this.projH - xf.y) * fitScale + offsetY + pxShiftY * pDepth[1];
      const dw = size[0] * Math.abs(xf.scaleX) * fitScale;
      const dh = size[1] * Math.abs(xf.scaleY) * fitScale;

      let drawTarget = media;
      if (layer.colorkeyCfg && layer.keyCache) {
        drawTarget = renderChromaKeyed(media, layer.isVideo, layer.colorkeyCfg, layer.keyCache);
        if (!drawTarget) continue;
      }

      ctx.save();
      ctx.globalAlpha = xf.alpha;
      if (layer.blending === 'additive' || obj.colorBlendMode === 1 || obj.colorBlendMode === 11) {
        ctx.globalCompositeOperation = 'lighter';
      }
      ctx.translate(cx, cy);
      if (xf.rotZ) ctx.rotate(-xf.rotZ);
      if (xf.flipX || xf.scaleX < 0 || xf.scaleY < 0) {
        ctx.scale((xf.flipX ? -1 : 1) * (xf.scaleX < 0 ? -1 : 1), xf.scaleY < 0 ? -1 : 1);
      }

      const effects = Array.isArray(obj.effects) ? obj.effects : [];
      const hasWater = effects.some((e) => /waterwaves|ripple/i.test(e.file || ''));
      const hasVhs = effects.some((e) => /vhs/i.test(e.file || ''));
      const hasScroll = effects.find((e) => /scroll/i.test(e.file || ''));

      if (hasWater) {
        const waveScale = 1 + 0.008 * Math.sin(this.elapsed * 1.4);
        ctx.scale(waveScale, waveScale);
      }

      if (hasScroll) {
        const sx = Number(hasScroll.passes?.[0]?.constantshadervalues?.speedx?.value ?? hasScroll.passes?.[0]?.constantshadervalues?.speedx ?? 0.2);
        const shift = (this.elapsed * sx * 120) % dw;
        ctx.drawImage(drawTarget, -dw / 2 + shift, -dh / 2, dw, dh);
        ctx.drawImage(drawTarget, -dw / 2 + shift - dw, -dh / 2, dw, dh);
      } else {
        ctx.drawImage(drawTarget, -dw / 2, -dh / 2, dw, dh);
      }

      if (hasVhs) {
        ctx.globalAlpha = 0.09 * xf.alpha;
        ctx.fillStyle = '#000000';
        const step = Math.max(4, Math.round(ch / 180));
        const phase = Math.floor(this.elapsed * 24) % step;
        for (let y = -dh / 2 + phase; y < dh / 2; y += step * 2) {
          ctx.fillRect(-dw / 2, y, dw, 1.5);
        }
      }
      ctx.restore();
    }

    if (this.particlesEnabled) {
      for (const ps of this.particleSystems) {
        ps.step(dt);
        ps.draw(ctx, this.nodeMap, this.userProperties, fitScale, offsetX, offsetY, pxShiftX, pxShiftY);
      }
    }
  }

  setParallaxEnabled(enabled) {
    this.parallaxEnabled = Boolean(enabled);
  }

  setParticlesEnabled(enabled) {
    this.particlesEnabled = Boolean(enabled);
  }

  setHiddenBehavior(behavior) {
    this.hiddenBehavior = behavior || 'pause';
    this.handleVisibilityChange();
  }

  setManualPaused(paused) {
    this.manualPaused = Boolean(paused);
    this._syncVideosPlayback();
  }

  updateProperties(props) {
    this.userProperties = { ...(this.userProperties || {}), ...(props || {}) };
    if (this.cachedMountArgs) {
      this.cachedMountArgs.userProperties = this.userProperties;
    }
  }

  getBoundPropertyKeys() {
    const keys = new Set();
    const scanProp = (prop) => {
      if (prop && typeof prop === 'object' && !Array.isArray(prop) && prop.user) {
        const name = typeof prop.user === 'string' ? prop.user : prop.user?.name;
        if (name) keys.add(name);
      }
    };
    const scanObj = (o) => {
      if (!o || typeof o !== 'object') return;
      scanProp(o.visible);
      scanProp(o.alpha);
    };
    for (const l of this.layers) scanObj(l.sceneObj);
    for (const p of this.particleSystems) scanObj(p.sceneObj);
    for (const n of this.nodeMap.values()) scanObj(n);
    return keys;
  }

  _syncVideosPlayback() {
    const paused = this.manualPaused || (this.hiddenBehavior === 'pause' && document.visibilityState === 'hidden');
    for (const v of this.videos) {
      if (paused) v.pause();
      else v.play().catch(() => {});
    }
  }

  async handleVisibilityChange() {
    if (!this.cachedMountArgs) return;
    const isHidden = document.visibilityState === 'hidden';

    if (this.hiddenBehavior === 'unload') {
      if (isHidden && this.canvas) {
        const saved = this.cachedMountArgs;
        this.destroy();
        this.cachedMountArgs = saved;
        this.unloadedDueToHidden = true;
      } else if (!isHidden && this.unloadedDueToHidden) {
        this.unloadedDueToHidden = false;
        const { manifest, assetMap, userProperties } = this.cachedMountArgs;
        await this._buildAndStart(manifest, assetMap, userProperties);
      }
      return;
    }

    this._syncVideosPlayback();
  }

  destroy() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('resize', this._onResize);
    for (const v of this.videos) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch (_) {}
    }
    this.videos = [];
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
      this.ctx = null;
    }
    this.urlPool.revokeAll();
    this.nodeMap.clear();
    this.layers = [];
    this.particleSystems = [];
    this.unloadedDueToHidden = false;
  }
}
