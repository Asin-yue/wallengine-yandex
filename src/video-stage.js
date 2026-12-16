import { ObjectUrlPool } from './db.js';

/**
 * Manages fullscreen <video> wallpaper playback, visibility auto-pause,
 * object URL cleanup, and playback controls.
 */
export class VideoStage {
  constructor(container, onStateChange = () => {}) {
    this.container = container;
    this.onStateChange = onStateChange;
    this.urlPool = new ObjectUrlPool();
    this.video = null;
    this.manualPaused = false;
    this.autoPauseOnHidden = true;
    this._playRetryTimer = null;
    this.settings = {
      fitMode: 'cover',
      muted: true,
      volume: 0.5,
      playbackRate: 1.0
    };
  }

  async mount(blob, settings = {}) {
    this.destroy();
    this.settings = { ...this.settings, ...settings };
    this.manualPaused = false;

    const video = document.createElement('video');
    video.className = 'stage-video';
    video.autoplay = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = Boolean(this.settings.muted);
    video.volume = this._clampVolume(this.settings.volume);
    video.playbackRate = this._clampRate(this.settings.playbackRate);
    video.style.objectFit = this.settings.fitMode === 'contain' ? 'contain' : 'cover';

    const objectUrl = this.urlPool.create(blob);
    video.src = objectUrl;

    this.video = video;
    this.container.appendChild(video);

    if (document.visibilityState === 'hidden' && this.autoPauseOnHidden) {
      video.pause();
      this.onStateChange(this.getState());
      return;
    }

    await this._safePlay();
    this.onStateChange(this.getState());
  }

  async _safePlay() {
    if (this._playRetryTimer !== null) {
      clearTimeout(this._playRetryTimer);
      this._playRetryTimer = null;
    }
    if (!this.video) return;
    try {
      await this.video.play();
    } catch (_) {
      // Browser autoplay policy blocked unmuted playback before user gesture
      if (this.video && !this.video.muted) {
        this.video.muted = true;
        this.settings.muted = true;
      }
      try {
        if (this.video) await this.video.play();
      } catch (__) {
        // Firefox may transiently suspend media decode right while restoring a minimized window
        if (this.video && document.visibilityState === 'visible' && !this.manualPaused && this.video.paused) {
          this._playRetryTimer = window.setTimeout(() => {
            this._playRetryTimer = null;
            if (this.video && document.visibilityState === 'visible' && !this.manualPaused && this.video.paused) {
              this.video.play().catch(() => {});
            }
          }, 250);
        }
      }
    }
  }

  applySettings(next) {
    this.settings = { ...this.settings, ...next };
    if (!this.video) return;

    if ('fitMode' in next) {
      this.video.style.objectFit = next.fitMode === 'contain' ? 'contain' : 'cover';
    }
    if ('muted' in next) {
      this.video.muted = Boolean(next.muted);
    }
    if ('volume' in next) {
      this.video.volume = this._clampVolume(next.volume);
    }
    if ('playbackRate' in next) {
      this.video.playbackRate = this._clampRate(next.playbackRate);
    }
    this.onStateChange(this.getState());
  }

  async toggleManualPause() {
    if (!this.video) return false;
    this.manualPaused = !this.manualPaused;
    if (this.manualPaused) {
      this.video.pause();
    } else if (document.visibilityState === 'visible' || !this.autoPauseOnHidden) {
      await this._safePlay();
    }
    this.onStateChange(this.getState());
    return this.manualPaused;
  }

  async setAutoPauseOnHidden(enabled) {
    this.autoPauseOnHidden = Boolean(enabled);
    await this.handleVisibilityChange();
  }

  async handleVisibilityChange() {
    if (!this.video) return;
    if (!this.autoPauseOnHidden) return;

    if (document.visibilityState === 'hidden') {
      this.video.pause();
    } else if (!this.manualPaused) {
      await this._safePlay();
    }
    this.onStateChange(this.getState());
  }

  getState() {
    return {
      active: Boolean(this.video),
      paused: this.video ? this.video.paused : false,
      manualPaused: this.manualPaused,
      muted: this.video ? this.video.muted : this.settings.muted,
      volume: this.settings.volume,
      playbackRate: this.settings.playbackRate,
      fitMode: this.settings.fitMode
    };
  }

  _clampVolume(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5;
  }

  _clampRate(r) {
    const n = Number(r);
    return Number.isFinite(n) ? Math.min(2.5, Math.max(0.25, n)) : 1.0;
  }

  destroy() {
    if (this._playRetryTimer !== null) {
      clearTimeout(this._playRetryTimer);
      this._playRetryTimer = null;
    }
    if (this.video) {
      try {
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
      } catch (_) {}
      this.video.remove();
      this.video = null;
    }
    this.urlPool.revokeAll();
    this.manualPaused = false;
  }
}
