import {
  bytesSource,
  createMediaSource,
  mediaColor,
  mount as mountWebWallGL
} from '../vendor/webwallgl/webwallgl-scene.js';
import { LegacySceneStage } from './scene-legacy.js';

const VALID_FITS = new Set(['cover', 'contain', 'stretch']);
const VALID_PARTICLES = new Set(['off', 'low', 'medium', 'high']);
const VALID_POST = new Set(['off', 'low', 'medium', 'high']);
const VALID_AA = new Set(['off', 'fxaa', 'msaa2', 'msaa4']);

function parseHexToMediaColor(hex, fallbackRgb) {
  if (typeof hex === 'string') {
    const clean = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
      const r = parseInt(clean.slice(0, 2), 16) / 255;
      const g = parseInt(clean.slice(2, 4), 16) / 255;
      const b = parseInt(clean.slice(4, 6), 16) / 255;
      return mediaColor(r, g, b);
    }
  }
  return mediaColor(fallbackRgb);
}

function normalizeParticlesQuality(settings = {}) {
  if (typeof settings.particlesQuality === 'string' && VALID_PARTICLES.has(settings.particlesQuality)) {
    return settings.particlesQuality;
  }
  if (typeof settings.particlesEnabled === 'boolean') {
    return settings.particlesEnabled ? 'high' : 'off';
  }
  return 'high';
}

function normLoosePath(raw) {
  return String(raw || '')
    .replace(/\\/g, '/')
    .replace(/^scene_files\//i, '')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

/**
 * Full WebGL2 Wallpaper Engine Scene renderer powered by WebWallGL (MIT),
 * supporting HLSL->GLSL shaders, multi-pass FBO effects, .mdl puppet skeletons,
 * particle systems, bloom, 128-band audio reactivity, and user properties.
 * Falls back cleanly to LegacySceneStage for older pre-1.4.1 manifest-only imports.
 */
export class SceneStage {
  constructor(container) {
    this.container = container;
    this.stageHost = null;
    this.player = null;
    this.legacy = null;

    this.parallaxEnabled = true;
    this.particlesEnabled = true;
    this.particlesQuality = 'high';
    this.postProcessing = 'high';
    this.antiAliasing = 'off';
    this.fitMode = 'cover';
    this.fpsLimit = 60;
    this.renderScale = 0;
    this.bakeCache = true;
    this.soundMuted = true;
    this.soundVolume = 0.5;
    this.hiddenBehavior = 'pause';
    this.manualPaused = false;
    this.unloadedDueToHidden = false;
    this.cachedMountArgs = null;
    this.userProperties = {};
    this.propertiesSchema = null;
    this.workshopId = null;
    this._watchdogTimer = null;
    this._recoveryTimer = null;
    this._contextLost = false;
    this._recovering = false;

    this._mediaControls = {};
    this._mediaSource = createMediaSource(
      { hasMedia: false, state: 0 },
      {
        play: () => this._mediaControls.play?.(),
        pause: () => this._mediaControls.pause?.(),
        playPause: () => this._mediaControls.playPause?.(),
        skipNext: () => this._mediaControls.skipNext?.(),
        skipPrevious: () => this._mediaControls.skipPrevious?.()
      }
    );

    this.latestAudio = {
      left: new Float32Array(64),
      right: new Float32Array(64)
    };

    this._onPointerMove = (e) => {
      if (!this.player || !this.parallaxEnabled) return;
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      const u = Math.max(0, Math.min(1, e.clientX / w));
      const v = Math.max(0, Math.min(1, e.clientY / h));
      try {
        this.player.pushPointer(u, v, e.buttons || 0);
      } catch (_) {}
    };
  }

  sendAudioFrame(frame) {
    if (this.legacy) return;
    if (!frame || frame.length < 128) {
      this.latestAudio.left.fill(0);
      this.latestAudio.right.fill(0);
      return;
    }
    for (let i = 0; i < 64; i++) {
      this.latestAudio.left[i] = Math.max(0, Math.min(1, Number(frame[i]) || 0));
      this.latestAudio.right[i] = Math.max(0, Math.min(1, Number(frame[64 + i]) || 0));
    }
  }

  async mount(manifestOrNull, assetMap, userProperties = {}, options = {}) {
    this.destroy();
    this.cachedMountArgs = { manifestOrNull, assetMap, userProperties, options };
    this.userProperties = { ...(userProperties || {}) };
    this.propertiesSchema = options.propertiesSchema || null;
    this.workshopId = options.workshopId || null;

    if (document.visibilityState === 'hidden' && this.hiddenBehavior !== 'keep') {
      this.unloadedDueToHidden = true;
      return;
    }

    await this._buildAndStart(manifestOrNull, assetMap, this.userProperties, options);
  }

  async _buildAndStart(manifestOrNull, assetMap, userProperties, options = {}) {
    const pkgAsset = assetMap.get('__scene_pkg.pkg');
    const looseFiles = [];
    if (!pkgAsset) {
      for (const [k, v] of assetMap.entries()) {
        if (k.startsWith('scene_files/')) {
          looseFiles.push([normLoosePath(k).toLowerCase(), v]);
        }
      }
    }

    if (!pkgAsset && looseFiles.length === 0) {
      // Legacy pre-WebWallGL scene entry stored with __scene_manifest.json
      if (!manifestOrNull) return;
      this.legacy = new LegacySceneStage(this.container);
      this.legacy.setParallaxEnabled(this.parallaxEnabled);
      this.legacy.setParticlesEnabled(this.particlesEnabled);
      this.legacy.setHiddenBehavior(this.hiddenBehavior);
      this.legacy.setManualPaused(this.manualPaused);
      await this.legacy.mount(manifestOrNull, assetMap, userProperties);
      return;
    }

    let projectJson = null;
    const projAsset = assetMap.get('__project.json');
    if (projAsset?.blob) {
      try {
        projectJson = JSON.parse(await projAsset.blob.text());
      } catch (_) {
        projectJson = null;
      }
    }

    const sourceKey = this.workshopId ? `wallengine/${this.workshopId}` : 'wallengine/local';
    let source;

    if (pkgAsset) {
      const pkgBuf = await pkgAsset.blob.arrayBuffer();
      source = bytesSource(pkgBuf, projectJson, sourceKey);
    } else {
      const fileByLower = new Map(looseFiles);
      const byteCache = new Map();
      const entryRel = normLoosePath(options.entryFile || 'scene.json') || 'scene.json';

      source = {
        key: sourceKey,
        async project() {
          return projectJson;
        },
        async scenePkg() {
          throw new Error('Loose directory scene has no .pkg container');
        },
        async sceneDir() {
          return {
            entry: entryRel,
            async read(name) {
              const norm = normLoosePath(name).toLowerCase();
              if (!norm) return null;
              if (byteCache.has(norm)) return byteCache.get(norm);
              const asset = fileByLower.get(norm);
              if (!asset?.blob) return null;
              const bytes = new Uint8Array(await asset.blob.arrayBuffer());
              byteCache.set(norm, bytes);
              return bytes;
            }
          };
        }
      };
    }

    const host = document.createElement('div');
    host.className = 'stage-web';
    host.style.pointerEvents = 'none';
    this.stageHost = host;
    this.container.appendChild(host);

    window.addEventListener('pointermove', this._onPointerMove);

    const effectiveParticles = this.particlesEnabled ? this.particlesQuality : 'off';
    const effectiveVolume = this.soundMuted ? 0 : Math.max(0, Math.min(1, Number(this.soundVolume) || 0));

    let instance = null;
    try {
      instance = await mountWebWallGL(host, {
        source,
        fit: VALID_FITS.has(this.fitMode) ? this.fitMode : 'cover',
        scripts: true,
        autoQuality: true,
        fadeIn: false,
        bake: Boolean(this.bakeCache),
        fps: Number(this.fpsLimit) || 60,
        renderDpr: Number(this.renderScale) > 0 ? Number(this.renderScale) : 0,
        muted: effectiveVolume <= 0,
        volume: effectiveVolume,
        media: this._mediaSource,
        properties: userProperties || {},
        quality: {
          antiAliasing: VALID_AA.has(this.antiAliasing) ? this.antiAliasing : 'off',
          particles: VALID_PARTICLES.has(effectiveParticles) ? effectiveParticles : 'high',
          postProcessing: VALID_POST.has(this.postProcessing) ? this.postProcessing : 'high'
        },
        audio: {
          snapshot: () => this.latestAudio
        },
        onError: (err) => {
          console.warn('[WallEngine] WebWallGL error:', err);
          const msg = String(err?.name || '') + ' ' + String(err?.message || err || '');
          if (/ContextLost|webgl/i.test(msg)) {
            this._contextLost = true;
            this._scheduleContextRecovery();
          }
        },
        onDiagnostic: (msg, level) => {
          if (level === 'error' || level === 'warn') {
            console.warn(`[WallEngine] WebWallGL (${level}):`, msg);
          }
        }
      });
    } catch (err) {
      if (host.parentElement) host.remove();
      if (this.stageHost === host) this.stageHost = null;
      throw err;
    }

    // If destroy() or another mount() happened while awaiting mountWebWallGL
    if (this.stageHost !== host) {
      try {
        instance.destroy({ releasePkgCache: true });
      } catch (_) {}
      return;
    }

    this.player = instance;
    this._contextLost = false;
    this._recovering = false;
    if (instance?.canvas) {
      instance.canvas.addEventListener('webglcontextlost', () => {
        this._contextLost = true;
        this._scheduleContextRecovery();
      });
      instance.canvas.addEventListener('webglcontextrestored', () => {
        this._contextLost = false;
        this._scheduleContextRecovery(50);
      });
    }
    this._syncVolume();
    this._syncPausedState();
    this._syncQuality();
    this._startWatchdog();
  }

  _syncQuality() {
    if (!this.player) return;
    const effectiveParticles = this.particlesEnabled ? this.particlesQuality : 'off';
    try {
      this.player.setQuality({
        antiAliasing: VALID_AA.has(this.antiAliasing) ? this.antiAliasing : 'off',
        particles: VALID_PARTICLES.has(effectiveParticles) ? effectiveParticles : 'high',
        postProcessing: VALID_POST.has(this.postProcessing) ? this.postProcessing : 'high'
      });
    } catch (_) {}
  }

  _syncVolume() {
    if (!this.player) return;
    const effectiveVolume = this.soundMuted ? 0 : Math.max(0, Math.min(1, Number(this.soundVolume) || 0));
    try {
      this.player.setVolume(effectiveVolume);
    } catch (_) {}
  }

  applySettings(settings = {}) {
    if (!settings || typeof settings !== 'object') return;
    if ('parallaxEnabled' in settings) {
      this.setParallaxEnabled(settings.parallaxEnabled);
    }
    if ('particlesQuality' in settings || 'particlesEnabled' in settings) {
      const nextPq = normalizeParticlesQuality(settings);
      this.particlesQuality = nextPq;
      this.particlesEnabled = nextPq !== 'off';
      if (this.legacy) this.legacy.setParticlesEnabled(this.particlesEnabled);
      this._syncQuality();
    }
    if ('postProcessing' in settings && VALID_POST.has(settings.postProcessing)) {
      this.postProcessing = settings.postProcessing;
      this._syncQuality();
    }
    if ('antiAliasing' in settings && VALID_AA.has(settings.antiAliasing)) {
      this.antiAliasing = settings.antiAliasing;
      this._syncQuality();
    }
    if ('fitMode' in settings && VALID_FITS.has(settings.fitMode)) {
      this.fitMode = settings.fitMode;
      try { this.player?.setFit?.(this.fitMode); } catch (_) {}
    }
    if ('fpsLimit' in settings) {
      const nextFps = Math.max(15, Math.min(144, Number(settings.fpsLimit) || 60));
      this.fpsLimit = nextFps;
      try { this.player?.setFps?.(nextFps); } catch (_) {}
    }
    if ('bakeCache' in settings) {
      this.bakeCache = Boolean(settings.bakeCache);
    }
    if ('renderScale' in settings) {
      const nextDpr = Number(settings.renderScale) > 0 ? Number(settings.renderScale) : 0;
      const changed = Math.abs(nextDpr - this.renderScale) > 0.001;
      this.renderScale = nextDpr;
      if (changed && this.player) {
        try { this.player.setRenderDpr(nextDpr); } catch (_) {}
      }
    }
    if ('soundMuted' in settings || 'soundVolume' in settings) {
      if ('soundMuted' in settings) this.soundMuted = Boolean(settings.soundMuted);
      if ('soundVolume' in settings) this.soundVolume = Math.max(0, Math.min(1, Number(settings.soundVolume) || 0));
      this._syncVolume();
    }
    if ('hiddenBehavior' in settings) {
      this.setHiddenBehavior(settings.hiddenBehavior);
    }
  }

  setMediaControls(controls = {}) {
    this._mediaControls = { ...(controls || {}) };
  }

  setMediaState(snap) {
    if (!snap || !snap.hasMedia) {
      this._mediaSource.set({
        hasMedia: false,
        state: 0,
        title: '',
        artist: '',
        album: '',
        albumArtist: '',
        position: 0,
        duration: 0,
        hasThumbnail: false,
        thumbnail: ''
      });
    } else {
      const thumbUrl = snap.thumbnail || '';
      this._mediaSource.set({
        hasMedia: true,
        state: Number(snap.state ?? 0),
        title: snap.title || '',
        artist: snap.artist || '',
        album: snap.album || '',
        albumArtist: snap.albumArtist || snap.artist || '',
        position: Number(snap.position) || 0,
        duration: Number(snap.duration) || 0,
        hasThumbnail: Boolean(thumbUrl),
        thumbnail: thumbUrl,
        primaryColor: parseHexToMediaColor(snap.primaryColor, [0.22, 0.74, 0.97]),
        secondaryColor: parseHexToMediaColor(snap.secondaryColor, [0.51, 0.55, 0.97]),
        tertiaryColor: parseHexToMediaColor(snap.tertiaryColor, [0.12, 0.16, 0.23]),
        textColor: parseHexToMediaColor(snap.textColor, [0.97, 0.98, 0.99]),
        highContrastColor: parseHexToMediaColor(snap.highContrastColor, [1, 1, 1]),
        ...(typeof snap.trackIndex === 'number' ? { trackIndex: snap.trackIndex } : {})
      });
    }
    if (this.player) {
      try { this.player.setMedia(this._mediaSource); } catch (_) {}
    }
  }

  getStats() {
    if (!this.player) return null;
    try {
      return {
        frame: this.player.stats || null,
        quality: this.player.getQuality?.() || null
      };
    } catch (_) {
      return null;
    }
  }

  _syncPausedState() {
    const paused =
      this.manualPaused || (this.hiddenBehavior === 'pause' && document.visibilityState === 'hidden');
    if (this.legacy) {
      this.legacy.setManualPaused(this.manualPaused);
      return;
    }
    if (!this.player) return;
    try {
      const wantPaused = Boolean(paused);
      if (wantPaused) {
        if (!this.player.paused) this.player.pause();
      } else {
        const st = this.player.stats;
        if (this.player.paused || (st && !st.running && !st.idle)) {
          this.player.resume();
        }
      }
    } catch (_) {}
  }

  _startWatchdog() {
    this._stopWatchdog();
    this._watchdogTimer = window.setInterval(() => {
      if (!this.cachedMountArgs || this.manualPaused) return;
      if (document.visibilityState !== 'visible') return;
      if (this.unloadedDueToHidden) {
        this.handleVisibilityChange().catch(() => {});
        return;
      }
      if (this.legacy) return;
      if (this._contextLost) {
        this._scheduleContextRecovery(50);
        return;
      }
      if (!this.player) return;
      try {
        const gl = this.player.canvas?.getContext?.('webgl2');
        if (gl && gl.isContextLost()) {
          this._contextLost = true;
          this._scheduleContextRecovery(50);
          return;
        }
        const st = this.player.stats;
        if (this.player.paused || (st && !st.running && !st.idle && !st.occluded)) {
          this.player.resume();
        }
      } catch (_) {}
    }, 1500);
  }

  _stopWatchdog() {
    if (this._watchdogTimer !== null) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
  }

  _scheduleContextRecovery(delayMs = 300) {
    if (this._recoveryTimer !== null || this._recovering) return;
    if (!this.cachedMountArgs || this.unloadedDueToHidden) return;
    this._recoveryTimer = window.setTimeout(async () => {
      this._recoveryTimer = null;
      if (this._recovering || !this.cachedMountArgs || this.unloadedDueToHidden) return;
      if (document.visibilityState !== 'visible') return;
      const saved = this.cachedMountArgs;
      this._recovering = true;
      try {
        this.destroy();
        this._recovering = true;
        this.cachedMountArgs = saved;
        await this._buildAndStart(saved.manifestOrNull, saved.assetMap, saved.userProperties, saved.options);
      } catch (e) {
        console.warn('[WallEngine] WebGL context recovery failed:', e);
      } finally {
        this._recovering = false;
      }
    }, delayMs);
  }

  setParallaxEnabled(enabled) {
    this.parallaxEnabled = Boolean(enabled);
    if (this.legacy) {
      this.legacy.setParallaxEnabled(this.parallaxEnabled);
      return;
    }
    if (!this.parallaxEnabled && this.player) {
      try {
        this.player.pushPointer(0.5, 0.5, 0);
      } catch (_) {}
    }
  }

  setParticlesEnabled(enabled) {
    this.particlesEnabled = Boolean(enabled);
    if (!this.particlesEnabled) {
      this.particlesQuality = 'off';
    } else if (this.particlesQuality === 'off') {
      this.particlesQuality = 'high';
    }
    if (this.legacy) {
      this.legacy.setParticlesEnabled(this.particlesEnabled);
      return;
    }
    this._syncQuality();
  }

  setHiddenBehavior(behavior) {
    this.hiddenBehavior = behavior || 'pause';
    if (this.legacy) {
      this.legacy.setHiddenBehavior(this.hiddenBehavior);
      return;
    }
    this.handleVisibilityChange();
  }

  setManualPaused(paused) {
    this.manualPaused = Boolean(paused);
    if (this.legacy) {
      this.legacy.setManualPaused(this.manualPaused);
      return;
    }
    this._syncPausedState();
  }

  updateProperties(props) {
    this.userProperties = { ...(this.userProperties || {}), ...(props || {}) };
    if (this.cachedMountArgs) {
      this.cachedMountArgs.userProperties = this.userProperties;
    }
    if (this.legacy) {
      this.legacy.updateProperties(props);
      return;
    }
    if (this.player) {
      try {
        this.player.setProperties(props || {});
      } catch (_) {}
    }
  }

  getBoundPropertyKeys(schema = null) {
    if (this.legacy) {
      return this.legacy.getBoundPropertyKeys();
    }
    const targetSchema = schema || this.propertiesSchema;
    if (targetSchema && typeof targetSchema === 'object') {
      return new Set(Object.keys(targetSchema));
    }
    return new Set();
  }

  async handleVisibilityChange() {
    if (!this.cachedMountArgs) return;
    if (this.legacy) {
      await this.legacy.handleVisibilityChange();
      return;
    }
    const isHidden = document.visibilityState === 'hidden';

    if (this.hiddenBehavior === 'unload') {
      if (isHidden && this.stageHost) {
        const saved = this.cachedMountArgs;
        this.destroy();
        this.cachedMountArgs = saved;
        this.unloadedDueToHidden = true;
      } else if (!isHidden && this.unloadedDueToHidden) {
        this.unloadedDueToHidden = false;
        const { manifestOrNull, assetMap, userProperties, options } = this.cachedMountArgs;
        await this._buildAndStart(manifestOrNull, assetMap, userProperties, options);
      }
      return;
    }

    if (!isHidden && this.unloadedDueToHidden) {
      this.unloadedDueToHidden = false;
      const { manifestOrNull, assetMap, userProperties, options } = this.cachedMountArgs;
      await this._buildAndStart(manifestOrNull, assetMap, userProperties, options);
      return;
    }

    if (!isHidden && this._contextLost) {
      this._scheduleContextRecovery(50);
      return;
    }

    this._syncPausedState();
  }

  destroy() {
    window.removeEventListener('pointermove', this._onPointerMove);
    this._stopWatchdog();
    if (this._recoveryTimer !== null) {
      clearTimeout(this._recoveryTimer);
      this._recoveryTimer = null;
    }
    this._contextLost = false;
    this._recovering = false;
    this.cachedMountArgs = null;
    if (this.legacy) {
      this.legacy.destroy();
      this.legacy = null;
    }
    if (this.player) {
      try {
        this.player.destroy({ releasePkgCache: true });
      } catch (_) {}
      this.player = null;
    }
    if (this.stageHost) {
      this.stageHost.remove();
      this.stageHost = null;
    }
    this.latestAudio.left.fill(0);
    this.latestAudio.right.fill(0);
    this.unloadedDueToHidden = false;
  }
}
