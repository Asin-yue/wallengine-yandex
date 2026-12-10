let cachedShimCodePromise = null;

function getWeApiShimCode() {
  if (!cachedShimCodePromise) {
    const shimUrl =
      typeof browser !== 'undefined' && browser.runtime?.getURL
        ? browser.runtime.getURL('src/we-api-shim.js')
        : 'src/we-api-shim.js';
    cachedShimCodePromise = fetch(shimUrl).then((r) => r.text());
  }
  return cachedShimCodePromise;
}

/**
 * Manages the isolated sandboxed <iframe> lifecycle for Web wallpapers.
 */
export class WebStage {
  constructor(container, onAudioRegistered = null) {
    this.container = container;
    this.onAudioRegistered = onAudioRegistered;
    this.iframe = null;
    this.currentPayload = null;
    this.interactive = true;
    this.dragShielded = false;
    this.hiddenBehavior = 'pause'; // 'pause' | 'unload' | 'keep'
    this.manualPaused = false;
    this.unloadedDueToHidden = false;
    this.hasAudioListener = false;
    this._stageMsgHandler = null;
  }

  async mount(payload) {
    this.destroyIframeOnly();
    this.currentPayload = payload;
    this.unloadedDueToHidden = false;
    this.hasAudioListener = false;

    if (document.visibilityState === 'hidden' && this.hiddenBehavior === 'unload') {
      this.unloadedDueToHidden = true;
      return;
    }

    await this._spawnIframe(payload);
  }

  async _spawnIframe(payload) {
    const shimCode = await getWeApiShimCode().catch(() => '');
    const iframe = document.createElement('iframe');
    iframe.className = 'stage-web';
    iframe.setAttribute('title', payload.title || 'Web Wallpaper');
    iframe.style.pointerEvents = this.interactive && !this.dragShielded ? 'auto' : 'none';
    iframe.src =
      typeof browser !== 'undefined' && browser.runtime?.getURL
        ? browser.runtime.getURL('sandbox.html')
        : 'sandbox.html';

    this.iframe = iframe;

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMsg);
        resolve();
      };

      const onMsg = (ev) => {
        if (ev.source === iframe.contentWindow && ev.data?.type === 'we:sandbox-booted') {
          finish();
        }
      };

      window.addEventListener('message', onMsg);
      iframe.addEventListener('load', () => {
        setTimeout(finish, 40);
      });

      this.container.appendChild(iframe);
    });

    if (this.iframe !== iframe || !iframe.contentWindow) return;

    this._stageMsgHandler = (ev) => {
      if (this.iframe === iframe && ev.source === iframe.contentWindow && ev.data?.type === 'we:audio-registered') {
        this.hasAudioListener = true;
        if (typeof this.onAudioRegistered === 'function') {
          this.onAudioRegistered();
        }
      }
    };
    window.addEventListener('message', this._stageMsgHandler);

    const isPaused = this._computeEffectivePaused();
    iframe.contentWindow.postMessage(
      {
        type: 'we:load',
        entryFile: payload.entryFile,
        assets: payload.assets,
        userProperties: payload.userProperties || {},
        paused: isPaused,
        shimCode
      },
      '*'
    );
  }

  _computeEffectivePaused() {
    if (this.manualPaused) return true;
    if (this.hiddenBehavior === 'pause' && document.visibilityState === 'hidden') return true;
    return false;
  }

  _postMessage(msg) {
    if (this.iframe?.contentWindow) {
      this.iframe.contentWindow.postMessage(msg, '*');
    }
  }

  setInteractive(enabled) {
    this.interactive = Boolean(enabled);
    if (this.iframe) {
      this.iframe.style.pointerEvents = this.interactive && !this.dragShielded ? 'auto' : 'none';
    }
  }

  /**
   * Temporarily blocks iframe pointer capture while dragging foreground widgets.
   */
  setDragShield(blocked) {
    this.dragShielded = Boolean(blocked);
    if (this.iframe) {
      this.iframe.style.pointerEvents = this.interactive && !this.dragShielded ? 'auto' : 'none';
    }
  }

  setHiddenBehavior(behavior) {
    this.hiddenBehavior = behavior || 'pause';
    this.handleVisibilityChange();
  }

  setManualPaused(paused) {
    this.manualPaused = Boolean(paused);
    this._syncPauseState();
  }

  updateProperties(properties) {
    if (this.currentPayload) {
      this.currentPayload.userProperties = {
        ...(this.currentPayload.userProperties || {}),
        ...properties
      };
    }
    this._postMessage({ type: 'we:properties', properties });
  }

  updateGeneralProperties(properties) {
    this._postMessage({ type: 'we:general-properties', properties });
  }

  sendAudioFrame(data) {
    this._postMessage({ type: 'we:audio', data });
  }

  sendMediaProperties(payload) {
    this._postMessage({ type: 'we:media-properties', payload });
  }

  sendMediaThumbnail(payload) {
    this._postMessage({ type: 'we:media-thumbnail', payload });
  }

  sendMediaPlayback(payload) {
    this._postMessage({ type: 'we:media-playback', payload });
  }

  sendMediaTimeline(payload) {
    this._postMessage({ type: 'we:media-timeline', payload });
  }

  async reload() {
    if (this.currentPayload) {
      await this.mount(this.currentPayload);
    }
  }

  async handleVisibilityChange() {
    if (!this.currentPayload) return;
    const isHidden = document.visibilityState === 'hidden';

    if (this.hiddenBehavior === 'unload') {
      if (isHidden) {
        if (this.iframe) {
          this.destroyIframeOnly();
          this.unloadedDueToHidden = true;
        }
      } else if (this.unloadedDueToHidden) {
        this.unloadedDueToHidden = false;
        await this._spawnIframe(this.currentPayload);
      }
      return;
    }

    this._syncPauseState();
  }

  _syncPauseState() {
    this._postMessage({ type: 'we:pause', paused: this._computeEffectivePaused() });
  }

  destroyIframeOnly() {
    if (this._stageMsgHandler) {
      window.removeEventListener('message', this._stageMsgHandler);
      this._stageMsgHandler = null;
    }
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
  }

  destroy() {
    this.destroyIframeOnly();
    this.currentPayload = null;
    this.unloadedDueToHidden = false;
    this.hasAudioListener = false;
  }
}
