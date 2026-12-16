import { t } from './i18n.js';

const STORAGE_KEYS = {
  config: 'newtabWidgetsConfig',
  pins: 'newtabPinnedSites'
};

const MEDIA_ORIGINS = [
  '*://*.youtube.com/*',
  '*://music.youtube.com/*',
  '*://open.spotify.com/*',
  '*://*.soundcloud.com/*',
  '*://vk.com/*',
  '*://vk.ru/*',
  '*://*.twitch.tv/*'
];

const DEFAULT_CONFIG = {
  search: {
    enabled: true,
    opacity: 0.72,
    locked: false,
    xPct: 50,
    yPct: 24
  },
  pins: {
    enabled: true,
    opacity: 0.25,
    locked: false,
    xPct: 50,
    yPct: 56,
    showSystemPinned: false
  },
  media: {
    enabled: true,
    opacity: 0.78,
    locked: false,
    hideWhenIdle: false,
    xPct: 50,
    yPct: 82
  }
};

const FALLBACK_COLORS = [
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#059669',
  '#d97706',
  '#0891b2',
  '#4f46e5',
  '#dc2626'
];

function cloneDefaultConfig() {
  return {
    search: { ...DEFAULT_CONFIG.search },
    pins: { ...DEFAULT_CONFIG.pins },
    media: { ...DEFAULT_CONFIG.media }
  };
}

function mergeConfig(raw) {
  const base = cloneDefaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  if (raw.search && typeof raw.search === 'object') {
    base.search = { ...base.search, ...raw.search };
  }
  if (raw.pins && typeof raw.pins === 'object') {
    base.pins = { ...base.pins, ...raw.pins };
  }
  if (raw.media && typeof raw.media === 'object') {
    base.media = { ...base.media, ...raw.media };
  }
  return base;
}

function formatRemainingClock(position, duration) {
  const dur = Number(duration) || 0;
  if (dur <= 0 || !Number.isFinite(dur)) return '-00:00';
  const pos = Math.max(0, Math.min(dur, Number(position) || 0));
  const left = Math.max(0, Math.ceil(dur - pos));
  const hrs = Math.floor(left / 3600);
  const mins = Math.floor((left % 3600) / 60);
  const secs = Math.floor(left % 60);
  if (hrs > 0) {
    return `-${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `-${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

async function hasMediaHostPermission() {
  if (typeof browser === 'undefined' || !browser.permissions?.contains) return false;
  try {
    return await browser.permissions.contains({ origins: MEDIA_ORIGINS });
  } catch (_) {
    return false;
  }
}

async function requestMediaHostPermission() {
  if (typeof browser === 'undefined' || !browser.permissions?.request) return false;
  const granted = await browser.permissions.request({ origins: MEDIA_ORIGINS });
  if (granted) {
    browser.runtime?.sendMessage({ type: 'we:sync-content-scripts' }).catch(() => {});
  }
  return granted;
}

function createPinId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `pin-${crypto.randomUUID()}`;
  }
  return `pin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeUrlInput(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s);
    s = `${isLocal ? 'http://' : 'https://'}${s}`;
  }
  try {
    const parsed = new URL(s);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.href;
  } catch (_) {
    return null;
  }
}

function isLikelyDirectUrl(query) {
  const q = String(query || '').trim();
  if (!q || /\s/.test(q)) return false;
  if (/^https?:\/\//i.test(q)) return true;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(q)) return true;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(q);
}

function deriveFaviconFromUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}/favicon.ico`;
  } catch (_) {
    return '';
  }
}

function deriveHostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch (_) {
    return url;
  }
}

function pickBadgeColor(seed) {
  const str = String(seed || 'W');
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length];
}

function createIconElement(faviconUrl, title, url, isSystemPinned = false) {
  const box = document.createElement('div');
  box.className = 'pin-icon-box';

  const makeFallback = () => {
    const fb = document.createElement('div');
    fb.className = 'pin-icon-fallback';
    const label = (title || deriveHostLabel(url) || '?').trim();
    fb.textContent = label.charAt(0).toUpperCase() || '?';
    fb.style.background = pickBadgeColor(url || label);
    return fb;
  };

  if (faviconUrl && /^(https?:|data:|moz-extension:)/i.test(faviconUrl)) {
    const img = document.createElement('img');
    img.className = 'pin-icon-img';
    img.alt = '';
    img.loading = 'lazy';
    img.src = faviconUrl;
    img.addEventListener('error', () => {
      if (img.isConnected) img.replaceWith(makeFallback());
    });
    box.appendChild(img);
  } else {
    box.appendChild(makeFallback());
  }

  if (isSystemPinned) {
    const badge = document.createElement('span');
    badge.className = 'pin-sys-badge';
    badge.textContent = '📌';
    badge.title = t('pinSysBadgeTitle');
    box.appendChild(badge);
  }

  return box;
}

async function readStorage(keys, fallbacks) {
  if (typeof browser !== 'undefined' && browser.storage?.local) {
    const res = await browser.storage.local.get(keys);
    return res || {};
  }
  const out = {};
  for (const k of keys) {
    try {
      const raw = localStorage.getItem(`we_${k}`);
      out[k] = raw ? JSON.parse(raw) : fallbacks[k];
    } catch (_) {
      out[k] = fallbacks[k];
    }
  }
  return out;
}

async function writeStorage(obj) {
  if (typeof browser !== 'undefined' && browser.storage?.local) {
    await browser.storage.local.set(obj);
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    try {
      localStorage.setItem(`we_${k}`, JSON.stringify(v));
    } catch (_) {}
  }
}

export class NewTabWidgetsController {
  constructor(options = {}) {
    this.onDragStateChange = options.onDragStateChange || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.onMediaControl = options.onMediaControl || (() => {});
    this.onSectionBadge = options.onSectionBadge || (() => {});

    this.searchWidget = document.getElementById('search-widget');
    this.searchDragHandle = document.getElementById('search-drag-handle');
    this.searchForm = document.getElementById('widget-search-form');
    this.searchInput = document.getElementById('widget-search-input');
    this.searchSubmit = document.getElementById('widget-search-submit');

    this.pinsWidget = document.getElementById('pins-widget');
    this.pinsDragHandle = document.getElementById('pins-drag-handle');
    this.pinsGrid = document.getElementById('pins-grid');

    this.mediaWidget = document.getElementById('media-widget');
    this.mediaDragHandle = document.getElementById('media-drag-handle');
    this.mediaCoverBtn = document.getElementById('media-cover-btn');
    this.mediaCoverImg = document.getElementById('media-cover-img');
    this.mediaCoverFallback = document.getElementById('media-cover-fallback');
    this.mediaTitleEl = document.getElementById('media-title');
    this.mediaArtistEl = document.getElementById('media-artist');
    this.mediaAlbumEl = document.getElementById('media-album');
    this.mediaBtnPrev = document.getElementById('media-btn-prev');
    this.mediaBtnPlayPause = document.getElementById('media-btn-playpause');
    this.mediaBtnNext = document.getElementById('media-btn-next');
    this.mediaProgressTrack = document.getElementById('media-progress-track');
    this.mediaTimeLeftEl = document.getElementById('media-time-left');

    this.searchSettingsSection = document.getElementById('search-widget-section');
    this.pinsSettingsSection = document.getElementById('pins-widget-section');
    this.mediaSettingsSection = document.getElementById('media-widget-section');

    this.pinModal = document.getElementById('pin-modal');
    this.pinModalTitle = document.getElementById('pin-modal-title');
    this.pinModalClose = document.getElementById('pin-modal-close');
    this.pinModalTabsBar = document.getElementById('pin-modal-tabs-bar');
    this.pinModalLinkPane = document.getElementById('pin-modal-link-pane');
    this.pinModalOpenTabsPane = document.getElementById('pin-modal-open-tabs-pane');
    this.pinInputUrl = document.getElementById('pin-input-url');
    this.pinInputTitle = document.getElementById('pin-input-title');
    this.pinModalError = document.getElementById('pin-modal-error');
    this.pinModalCancel = document.getElementById('pin-modal-cancel');
    this.pinOpenTabsList = document.getElementById('pin-open-tabs-list');

    this.config = cloneDefaultConfig();
    this.pinnedSites = [];
    this.systemPinnedTabs = [];
    this.mediaState = null;
    this.mediaHostGranted = null;
    this.isScrubbingMedia = false;
    this.seekGraceUntil = 0;
    this.mediaTickerTimer = null;
    this.editingPinId = null;
    this.modalMode = 'link';
    this.tabRefreshTimer = null;
    this.storageSaveTimer = null;
  }

  async init() {
    const stored = await readStorage([STORAGE_KEYS.config, STORAGE_KEYS.pins], {
      [STORAGE_KEYS.config]: null,
      [STORAGE_KEYS.pins]: []
    });

    this.config = mergeConfig(stored[STORAGE_KEYS.config]);
    this.pinnedSites = Array.isArray(stored[STORAGE_KEYS.pins])
      ? stored[STORAGE_KEYS.pins].slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      : [];

    this._bindEvents();
    await this._refreshSystemPinnedTabs();
    this.mediaHostGranted = await hasMediaHostPermission();
    this.renderAll();
  }

  renderAll() {
    this._renderSearchWidget();
    this._renderPinsWidget();
    this._renderMediaWidget();
    this.renderSettings();
  }

  renderSettings() {
    this._renderSearchSettingsSection();
    this._renderPinsSettingsSection();
    this._renderMediaSettingsSection();
  }

  setMediaState(snapshot) {
    if (!snapshot || !snapshot.title) {
      this.mediaState = null;
    } else if (Date.now() < this.seekGraceUntil && this.mediaState && snapshot.title === this.mediaState.title) {
      // Preserve freshly scrubbed position briefly while source tab commits seek
      this.mediaState = {
        ...snapshot,
        position: this.mediaState.position,
        updatedAt: this.mediaState.updatedAt
      };
    } else {
      this.mediaState = { ...snapshot };
    }
    this._renderMediaWidget();
  }

  _bindEvents() {
    if (this.searchInput) {
      this.searchInput.addEventListener('input', () => {
        if (this.searchSubmit) {
          this.searchSubmit.classList.toggle('hidden', !this.searchInput.value.trim());
        }
      });
    }

    if (this.searchForm) {
      this.searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this._executeSearch(this.searchInput?.value || '');
      });
    }

    this._attachDrag(this.searchWidget, 'search', (e) => {
      if (e.button !== 0) return false;
      if (e.target === this.searchDragHandle) return true;
      if (e.target === this.searchInput || e.target === this.searchSubmit) return false;
      return !e.target.closest('button');
    });

    this._attachDrag(this.pinsWidget, 'pins', (e) => {
      if (e.button !== 0) return false;
      if (e.target === this.pinsDragHandle) return true;
      return !e.target.closest('.pin-tile, button, a, input');
    });

    this._attachDrag(this.mediaWidget, 'media', (e) => {
      if (e.button !== 0) return false;
      if (e.target === this.mediaDragHandle) return true;
      return !e.target.closest('button, input, .media-progress-track');
    });

    this.mediaCoverBtn?.addEventListener('click', () => {
      if (this.mediaState?.sourceTabId != null) {
        this.onMediaControl('focusTab', null, this.mediaState);
      }
    });
    this.mediaBtnPrev?.addEventListener('click', () => this.onMediaControl('prev', null, this.mediaState));
    this.mediaBtnPlayPause?.addEventListener('click', () => this.onMediaControl('toggle', null, this.mediaState));
    this.mediaBtnNext?.addEventListener('click', () => this.onMediaControl('next', null, this.mediaState));

    if (this.mediaProgressTrack) {
      const computeSeekRatio = (clientX) => {
        const rect = this.mediaProgressTrack.getBoundingClientRect();
        if (!rect.width) return 0;
        return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      };
      this.mediaProgressTrack.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const dur = Number(this.mediaState?.duration) || 0;
        if (dur <= 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.isScrubbingMedia = true;
        this.mediaProgressTrack.classList.add('scrubbing');
        this.onDragStateChange(true);
        let latestRatio = computeSeekRatio(e.clientX);
        let lastLiveSeekAt = 0;
        const previewAt = (ratio) => {
          const pct = `${(ratio * 100).toFixed(2)}%`;
          this.mediaProgressTrack.style.setProperty('--media-pct', pct);
          if (this.mediaTimeLeftEl) {
            this.mediaTimeLeftEl.textContent = formatRemainingClock(ratio * dur, dur);
          }
        };
        previewAt(latestRatio);

        const onMove = (ev) => {
          latestRatio = computeSeekRatio(ev.clientX);
          previewAt(latestRatio);
          const now = Date.now();
          if (now - lastLiveSeekAt >= 180) {
            lastLiveSeekAt = now;
            const liveSec = latestRatio * dur;
            if (this.mediaState) {
              this.mediaState.position = liveSec;
              this.mediaState.updatedAt = now;
            }
            this.onMediaControl('seek', liveSec, this.mediaState);
          }
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          this.isScrubbingMedia = false;
          this.mediaProgressTrack.classList.remove('scrubbing');
          this.onDragStateChange(false);
          const targetSec = latestRatio * dur;
          this.seekGraceUntil = Date.now() + 750;
          if (this.mediaState) {
            this.mediaState.position = targetSec;
            this.mediaState.updatedAt = Date.now();
          }
          this.onMediaControl('seek', targetSec, this.mediaState);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      this.mediaProgressTrack.addEventListener('keydown', (e) => {
        const dur = Number(this.mediaState?.duration) || 0;
        if (dur <= 0 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 5 : -5;
        const elapsed = this.mediaState.state === 1 && this.mediaState.updatedAt
          ? Math.max(0, (Date.now() - this.mediaState.updatedAt) / 1000) * (this.mediaState.playbackRate || 1)
          : 0;
        const cur = Math.max(0, Math.min(dur, (Number(this.mediaState.position) || 0) + elapsed));
        const nextSec = Math.max(0, Math.min(dur, cur + delta));
        this.seekGraceUntil = Date.now() + 750;
        this.mediaState.position = nextSec;
        this.mediaState.updatedAt = Date.now();
        this._updateMediaProgressDom();
        this.onMediaControl('seek', nextSec, this.mediaState);
      });
    }

    window.addEventListener('resize', () => {
      this._applyWidgetPosition(this.searchWidget, 'search');
      this._applyWidgetPosition(this.pinsWidget, 'pins');
      this._applyWidgetPosition(this.mediaWidget, 'media');
    });

    // Modal wiring
    this.pinModalClose?.addEventListener('click', () => this.closeModal());
    this.pinModalCancel?.addEventListener('click', () => this.closeModal());
    this.pinModal?.addEventListener('click', (e) => {
      if (e.target === this.pinModal) this.closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.pinModal && !this.pinModal.classList.contains('hidden')) {
        this.closeModal();
      }
    });

    this.pinModalTabsBar?.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setModalMode(btn.dataset.mode || 'link');
      });
    });

    this.pinModalLinkPane?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this._submitLinkModal();
    });

    // Cross-tab synchronization via browser.storage.onChanged
    if (typeof browser !== 'undefined' && browser.storage?.onChanged) {
      browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        let touched = false;
        if (changes[STORAGE_KEYS.config]) {
          const nextCfg = mergeConfig(changes[STORAGE_KEYS.config].newValue);
          if (JSON.stringify(nextCfg) !== JSON.stringify(this.config)) {
            this.config = nextCfg;
            touched = true;
          }
        }
        if (changes[STORAGE_KEYS.pins]) {
          const next = changes[STORAGE_KEYS.pins].newValue;
          const nextPins = Array.isArray(next)
            ? next.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
            : [];
          if (JSON.stringify(nextPins) !== JSON.stringify(this.pinnedSites)) {
            this.pinnedSites = nextPins;
            touched = true;
          }
        }
        if (touched) {
          this._refreshSystemPinnedTabs().then(() => this.renderAll());
        }
      });
    }

    // Live updates when Firefox pinned tabs change
    if (typeof browser !== 'undefined' && browser.tabs) {
      const scheduleTabSync = () => {
        if (!this.config.pins.showSystemPinned) return;
        clearTimeout(this.tabRefreshTimer);
        this.tabRefreshTimer = setTimeout(async () => {
          await this._refreshSystemPinnedTabs();
          this._renderPinsWidget();
        }, 120);
      };
      browser.tabs.onCreated?.addListener(scheduleTabSync);
      browser.tabs.onRemoved?.addListener(scheduleTabSync);
      browser.tabs.onMoved?.addListener(scheduleTabSync);
      browser.tabs.onUpdated?.addListener((_id, info) => {
        if ('pinned' in info || 'title' in info || 'favIconUrl' in info || 'url' in info) {
          scheduleTabSync();
        }
      });
    }
  }

  _attachDrag(el, key, canStartFn) {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      if (this.config[key].locked) return;
      if (!canStartFn(e)) return;

      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const startCenterX = rect.left + rect.width / 2;
      const startCenterY = rect.top + rect.height / 2;
      const startPointerX = e.clientX;
      const startPointerY = e.clientY;

      el.classList.add('dragging');
      this.onDragStateChange(true);

      const onMove = (ev) => {
        const vw = Math.max(1, window.innerWidth);
        const vh = Math.max(1, window.innerHeight);
        const nextCenterX = startCenterX + (ev.clientX - startPointerX);
        const nextCenterY = startCenterY + (ev.clientY - startPointerY);
        this.config[key].xPct = (nextCenterX / vw) * 100;
        this.config[key].yPct = (nextCenterY / vh) * 100;
        this._applyWidgetPosition(el, key);
      };

      const finish = async () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        el.classList.remove('dragging');
        this.onDragStateChange(false);
        await this._saveConfig();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });
  }

  _applyWidgetPosition(el, key) {
    if (!el || el.classList.contains('hidden')) return;
    const cfg = this.config[key];
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const rect = el.getBoundingClientRect();

    const halfW = Math.min(48, ((rect.width || 240) / 2 / vw) * 100);
    const halfH = Math.min(48, ((rect.height || 48) / 2 / vh) * 100);
    const minX = halfW + 1;
    const maxX = Math.max(minX, 100 - halfW - 1);
    const minY = halfH + 1;
    const maxY = Math.max(minY, 100 - halfH - 1);

    cfg.xPct = Math.max(minX, Math.min(maxX, Number(cfg.xPct) || DEFAULT_CONFIG[key].xPct));
    cfg.yPct = Math.max(minY, Math.min(maxY, Number(cfg.yPct) || DEFAULT_CONFIG[key].yPct));

    el.style.left = `${cfg.xPct.toFixed(2)}%`;
    el.style.top = `${cfg.yPct.toFixed(2)}%`;

    if (key === 'media') {
      const approxBottomPx = (cfg.yPct / 100) * vh + (rect.height || 100) / 2;
      el.classList.toggle('controls-top', approxBottomPx > vh - 52);
    }
  }

  async _executeSearch(rawText) {
    const q = String(rawText || '').trim();
    if (!q) return;

    if (isLikelyDirectUrl(q)) {
      const target = normalizeUrlInput(q);
      if (target) {
        window.location.href = target;
        return;
      }
    }

    if (typeof browser !== 'undefined' && browser.search) {
      try {
        if (typeof browser.search.query === 'function') {
          await browser.search.query({ text: q, disposition: 'CURRENT_TAB' });
          return;
        }
        if (typeof browser.search.search === 'function') {
          await browser.search.search({ query: q, disposition: 'CURRENT_TAB' });
          return;
        }
      } catch (err) {
        console.warn('[WallEngine] browser.search failed, using URL fallback:', err);
      }
    }

    window.location.href = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  }

  _renderSearchWidget() {
    if (!this.searchWidget) return;
    const cfg = this.config.search;
    this.onSectionBadge('searchWidget', cfg.enabled ? 'ON' : '');
    this.searchWidget.classList.toggle('hidden', !cfg.enabled);
    this.searchWidget.classList.toggle('locked', Boolean(cfg.locked));

    const op = Math.max(0, Math.min(1, Number(cfg.opacity ?? 0.72)));
    this.searchWidget.style.setProperty('--search-bg-alpha', (op * 0.88).toFixed(2));
    this.searchWidget.style.setProperty('--search-border-alpha', (op * 0.24).toFixed(2));
    this.searchWidget.style.setProperty('--search-shadow-alpha', (op * 0.42).toFixed(2));
    this.searchWidget.style.setProperty('--search-blur', `${Math.round(op * 18)}px`);

    if (cfg.enabled) {
      requestAnimationFrame(() => this._applyWidgetPosition(this.searchWidget, 'search'));
    }
  }

  async _refreshSystemPinnedTabs() {
    if (!this.config.pins.showSystemPinned || typeof browser === 'undefined' || !browser.tabs?.query) {
      this.systemPinnedTabs = [];
      return;
    }
    try {
      const tabs = await browser.tabs.query({ pinned: true, currentWindow: true });
      this.systemPinnedTabs = (tabs || []).filter((tab) => tab.url && !tab.url.startsWith('about:blank'));
    } catch (_) {
      this.systemPinnedTabs = [];
    }
  }

  _renderPinsWidget() {
    if (!this.pinsWidget || !this.pinsGrid) return;
    const cfg = this.config.pins;
    this.onSectionBadge('pinsWidget', cfg.enabled ? String(this.pinnedSites.length) : '');
    this.pinsWidget.classList.toggle('hidden', !cfg.enabled);
    this.pinsWidget.classList.toggle('locked', Boolean(cfg.locked));

    const op = Math.max(0, Math.min(1, Number(cfg.opacity ?? 0.25)));
    this.pinsWidget.style.setProperty('--pins-bg-alpha', (op * 0.62).toFixed(2));
    this.pinsWidget.style.setProperty('--pins-border-alpha', (op * 0.16).toFixed(2));
    this.pinsWidget.style.setProperty('--pins-blur', `${Math.round(op * 16)}px`);
    this.pinsWidget.style.setProperty('--pins-tile-alpha', (0.28 + op * 0.62).toFixed(2));
    this.pinsWidget.style.setProperty('--pins-tile-border', (0.08 + op * 0.16).toFixed(2));

    this.pinsGrid.replaceChildren();

    // 1. User-pinned sites (no topSites/history)
    this.pinnedSites.forEach((pin, idx) => {
      const link = document.createElement('a');
      link.className = 'pin-tile';
      link.href = pin.url;
      link.title = `${pin.title}\n${pin.url}`;

      const iconEl = createIconElement(pin.favicon || deriveFaviconFromUrl(pin.url), pin.title, pin.url, false);
      const label = document.createElement('span');
      label.className = 'pin-label';
      label.textContent = pin.title || deriveHostLabel(pin.url);

      const actions = document.createElement('div');
      actions.className = 'pin-tile-actions';

      if (idx > 0) {
        const leftBtn = document.createElement('button');
        leftBtn.type = 'button';
        leftBtn.className = 'pin-mini-btn';
        leftBtn.textContent = '‹';
        leftBtn.title = t('pinMoveLeftTitle');
        leftBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._movePin(idx, -1);
        });
        actions.appendChild(leftBtn);
      }

      if (idx < this.pinnedSites.length - 1) {
        const rightBtn = document.createElement('button');
        rightBtn.type = 'button';
        rightBtn.className = 'pin-mini-btn';
        rightBtn.textContent = '›';
        rightBtn.title = t('pinMoveRightTitle');
        rightBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._movePin(idx, 1);
        });
        actions.appendChild(rightBtn);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'pin-mini-btn';
      editBtn.textContent = '✎';
      editBtn.title = t('pinEditTitle');
      editBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openEditModal(pin);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'pin-mini-btn danger';
      delBtn.textContent = '✕';
      delBtn.title = t('pinDeleteTitle');
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._removePin(pin.id);
      });

      actions.append(editBtn, delBtn);
      link.append(iconEl, label, actions);
      this.pinsGrid.appendChild(link);
    });

    // 2. Optional Firefox system pinned tabs
    if (cfg.showSystemPinned && this.systemPinnedTabs.length > 0) {
      for (const tab of this.systemPinnedTabs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pin-tile';
        btn.title = `${tab.title || tab.url}\n${tab.url}`;
        const iconEl = createIconElement(tab.favIconUrl || deriveFaviconFromUrl(tab.url), tab.title, tab.url, true);
        const label = document.createElement('span');
        label.className = 'pin-label';
        label.textContent = tab.title || deriveHostLabel(tab.url);
        btn.addEventListener('click', async () => {
          if (typeof browser !== 'undefined' && browser.tabs?.update) {
            try {
              await browser.tabs.update(tab.id, { active: true });
              if (browser.windows?.update && tab.windowId != null) {
                await browser.windows.update(tab.windowId, { focused: true });
              }
            } catch (_) {}
          }
        });
        btn.append(iconEl, label);
        this.pinsGrid.appendChild(btn);
      }
    }

    // 3. "+ Pin" button tile
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'pin-tile pin-tile-add';
    addBtn.title = t('widgetAddPinBtn');
    const addBox = document.createElement('div');
    addBox.className = 'pin-icon-box';
    addBox.textContent = '+';
    const addLabel = document.createElement('span');
    addLabel.className = 'pin-label';
    addLabel.textContent = t('pinTileAddLabel');
    addBtn.append(addBox, addLabel);
    addBtn.addEventListener('click', () => this.openAddModal());
    this.pinsGrid.appendChild(addBtn);

    if (cfg.enabled) {
      requestAnimationFrame(() => this._applyWidgetPosition(this.pinsWidget, 'pins'));
    }
  }

  async _saveConfig(immediate = true) {
    if (immediate) {
      clearTimeout(this.storageSaveTimer);
      await writeStorage({ [STORAGE_KEYS.config]: this.config });
      return;
    }
    clearTimeout(this.storageSaveTimer);
    this.storageSaveTimer = setTimeout(() => {
      writeStorage({ [STORAGE_KEYS.config]: this.config }).catch(() => {});
    }, 80);
  }

  async _savePins() {
    this.pinnedSites.forEach((p, i) => {
      p.order = i;
    });
    await writeStorage({ [STORAGE_KEYS.pins]: this.pinnedSites });
  }

  async _movePin(idx, delta) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= this.pinnedSites.length) return;
    const [moved] = this.pinnedSites.splice(idx, 1);
    this.pinnedSites.splice(nextIdx, 0, moved);
    this._renderPinsWidget();
    await this._savePins();
  }

  async _removePin(id) {
    this.pinnedSites = this.pinnedSites.filter((p) => p.id !== id);
    this._renderPinsWidget();
    await this._savePins();
  }

  openAddModal() {
    this.editingPinId = null;
    if (this.pinModalTitle) this.pinModalTitle.textContent = t('pinModalAddTitle');
    if (this.pinModalTabsBar) this.pinModalTabsBar.classList.remove('hidden');
    if (this.pinInputUrl) this.pinInputUrl.value = '';
    if (this.pinInputTitle) this.pinInputTitle.value = '';
    if (this.pinModalError) this.pinModalError.classList.add('hidden');
    this._setModalMode('link');
    this.pinModal?.classList.remove('hidden');
    setTimeout(() => this.pinInputUrl?.focus(), 20);
  }

  openEditModal(pin) {
    this.editingPinId = pin.id;
    if (this.pinModalTitle) this.pinModalTitle.textContent = t('pinModalEditTitle');
    if (this.pinModalTabsBar) this.pinModalTabsBar.classList.add('hidden');
    if (this.pinInputUrl) this.pinInputUrl.value = pin.url || '';
    if (this.pinInputTitle) this.pinInputTitle.value = pin.title || '';
    if (this.pinModalError) this.pinModalError.classList.add('hidden');
    this._setModalMode('link');
    this.pinModal?.classList.remove('hidden');
    setTimeout(() => this.pinInputTitle?.focus(), 20);
  }

  closeModal() {
    this.pinModal?.classList.add('hidden');
    this.editingPinId = null;
  }

  _setModalMode(mode) {
    this.modalMode = mode === 'tabs' ? 'tabs' : 'link';
    this.pinModalTabsBar?.querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === this.modalMode);
    });
    this.pinModalLinkPane?.classList.toggle('hidden', this.modalMode !== 'link');
    this.pinModalOpenTabsPane?.classList.toggle('hidden', this.modalMode !== 'tabs');
    if (this.modalMode === 'tabs') {
      this._populateOpenTabsList().catch(() => {});
    }
  }

  async _submitLinkModal() {
    const normalized = normalizeUrlInput(this.pinInputUrl?.value || '');
    if (!normalized) {
      if (this.pinModalError) {
        this.pinModalError.textContent = t('pinModalUrlInvalid');
        this.pinModalError.classList.remove('hidden');
      }
      return;
    }

    const title = (this.pinInputTitle?.value || '').trim() || deriveHostLabel(normalized);
    if (this.editingPinId) {
      const target = this.pinnedSites.find((p) => p.id === this.editingPinId);
      if (target) {
        target.title = title;
        if (target.url !== normalized) {
          target.url = normalized;
          target.favicon = deriveFaviconFromUrl(normalized);
        }
      }
    } else {
      this.pinnedSites.push({
        id: createPinId(),
        title,
        url: normalized,
        favicon: deriveFaviconFromUrl(normalized),
        order: this.pinnedSites.length
      });
    }

    this._renderPinsWidget();
    await this._savePins();
    this.closeModal();
  }

  async _populateOpenTabsList() {
    if (!this.pinOpenTabsList) return;
    this.pinOpenTabsList.replaceChildren();

    let tabs = [];
    if (typeof browser !== 'undefined' && browser.tabs?.query) {
      try {
        tabs = await browser.tabs.query({});
      } catch (_) {
        tabs = [];
      }
    }

    const webTabs = tabs.filter((tb) => tb.url && /^https?:/i.test(tb.url));
    if (webTabs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'setting-hint';
      empty.textContent = t('pinModalTabsEmpty');
      this.pinOpenTabsList.appendChild(empty);
      return;
    }

    const pinnedUrls = new Set(this.pinnedSites.map((p) => p.url));

    for (const tb of webTabs) {
      const row = document.createElement('div');
      row.className = 'pin-open-tab-row';

      const meta = document.createElement('div');
      meta.className = 'pin-open-tab-meta';
      if (tb.favIconUrl && /^(https?:|data:)/i.test(tb.favIconUrl)) {
        const img = document.createElement('img');
        img.src = tb.favIconUrl;
        img.alt = '';
        img.addEventListener('error', () => img.remove());
        meta.appendChild(img);
      }

      const txt = document.createElement('div');
      txt.className = 'pin-open-tab-text';
      const titleEl = document.createElement('div');
      titleEl.className = 'pin-open-tab-title';
      titleEl.textContent = `${tb.pinned ? '📌 ' : ''}${tb.title || deriveHostLabel(tb.url)}`;
      const urlEl = document.createElement('div');
      urlEl.className = 'pin-open-tab-url';
      urlEl.textContent = tb.url;
      txt.append(titleEl, urlEl);
      meta.appendChild(txt);

      const already = pinnedUrls.has(tb.url);
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = already ? 'btn btn-sm' : 'btn btn-primary btn-sm';
      pinBtn.disabled = already;
      pinBtn.textContent = already ? t('pinModalTabPinned') : t('pinModalTabPinBtn');
      pinBtn.addEventListener('click', async () => {
        const cleanTitle = (tb.title || '').trim() || deriveHostLabel(tb.url);
        this.pinnedSites.push({
          id: createPinId(),
          title: cleanTitle,
          url: tb.url,
          favicon: tb.favIconUrl || deriveFaviconFromUrl(tb.url),
          order: this.pinnedSites.length
        });
        this._renderPinsWidget();
        await this._savePins();
        pinBtn.disabled = true;
        pinBtn.className = 'btn btn-sm';
        pinBtn.textContent = t('pinModalTabPinned');
        this.onStatus(t('pinModalPinnedToast', { title: cleanTitle }));
      });

      row.append(meta, pinBtn);
      this.pinOpenTabsList.appendChild(row);
    }
  }

  _makeCheckboxRow(text, checked, onChange) {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const lbl = document.createElement('label');
    lbl.textContent = text;
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = Boolean(checked);
    inp.addEventListener('change', () => onChange(inp.checked));
    row.append(lbl, inp);
    return row;
  }

  _makeOpacitySlider(label, value, onInput) {
    const col = document.createElement('div');
    col.className = 'setting-col';
    const lbl = document.createElement('label');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = label;
    const valSpan = document.createElement('span');
    valSpan.textContent = `${Math.round(value * 100)}%`;
    lbl.append(nameSpan, valSpan);

    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '1';
    range.step = '0.02';
    range.value = String(value);
    range.addEventListener('input', () => {
      const v = Number(range.value);
      valSpan.textContent = `${Math.round(v * 100)}%`;
      onInput(v);
    });
    col.append(lbl, range);
    return col;
  }

  _renderSearchSettingsSection() {
    if (!this.searchSettingsSection) return;
    this.searchSettingsSection.replaceChildren();

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.textContent = t('widgetSearchTitle');
    this.searchSettingsSection.appendChild(heading);

    const card = document.createElement('div');
    card.className = 'settings-card';
    const cfg = this.config.search;
    this.onSectionBadge('searchWidget', cfg.enabled ? 'ON' : '');

    card.appendChild(
      this._makeCheckboxRow(t('widgetSearchShow'), cfg.enabled, async (checked) => {
        this.config.search.enabled = checked;
        this._renderSearchWidget();
        this._renderSearchSettingsSection();
        await this._saveConfig();
      })
    );

    if (cfg.enabled) {
      card.appendChild(
        this._makeOpacitySlider(t('widgetOpacity'), cfg.opacity, (v) => {
          this.config.search.opacity = v;
          this._renderSearchWidget();
          this._saveConfig(false);
        })
      );

      card.appendChild(
        this._makeCheckboxRow(t('widgetLockPos'), cfg.locked, async (checked) => {
          this.config.search.locked = checked;
          this._renderSearchWidget();
          await this._saveConfig();
        })
      );

      const btnRow = document.createElement('div');
      btnRow.className = 'btn-row';
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-sm';
      resetBtn.textContent = t('widgetResetPos');
      resetBtn.addEventListener('click', async () => {
        this.config.search.xPct = DEFAULT_CONFIG.search.xPct;
        this.config.search.yPct = DEFAULT_CONFIG.search.yPct;
        this._applyWidgetPosition(this.searchWidget, 'search');
        await this._saveConfig();
      });
      btnRow.appendChild(resetBtn);
      card.appendChild(btnRow);
    }

    this.searchSettingsSection.appendChild(card);
  }

  _renderPinsSettingsSection() {
    if (!this.pinsSettingsSection) return;
    this.pinsSettingsSection.replaceChildren();

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.textContent = t('widgetPinsTitle');
    this.pinsSettingsSection.appendChild(heading);

    const card = document.createElement('div');
    card.className = 'settings-card';
    const cfg = this.config.pins;
    this.onSectionBadge('pinsWidget', cfg.enabled ? String(this.pinnedSites.length) : '');

    card.appendChild(
      this._makeCheckboxRow(t('widgetPinsShow'), cfg.enabled, async (checked) => {
        this.config.pins.enabled = checked;
        this._renderPinsWidget();
        this._renderPinsSettingsSection();
        await this._saveConfig();
      })
    );

    if (cfg.enabled) {
      card.appendChild(
        this._makeCheckboxRow(t('widgetPinsShowSys'), cfg.showSystemPinned, async (checked) => {
          this.config.pins.showSystemPinned = checked;
          await this._refreshSystemPinnedTabs();
          this._renderPinsWidget();
          await this._saveConfig();
        })
      );

      card.appendChild(
        this._makeOpacitySlider(t('widgetPanelOpacity'), cfg.opacity, (v) => {
          this.config.pins.opacity = v;
          this._renderPinsWidget();
          this._saveConfig(false);
        })
      );

      card.appendChild(
        this._makeCheckboxRow(t('widgetLockPos'), cfg.locked, async (checked) => {
          this.config.pins.locked = checked;
          this._renderPinsWidget();
          await this._saveConfig();
        })
      );

      const btnRow = document.createElement('div');
      btnRow.className = 'btn-row';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn btn-primary btn-sm';
      addBtn.textContent = t('widgetAddPinBtn');
      addBtn.addEventListener('click', () => this.openAddModal());

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-sm';
      resetBtn.textContent = t('widgetResetPos');
      resetBtn.addEventListener('click', async () => {
        this.config.pins.xPct = DEFAULT_CONFIG.pins.xPct;
        this.config.pins.yPct = DEFAULT_CONFIG.pins.yPct;
        this._applyWidgetPosition(this.pinsWidget, 'pins');
        await this._saveConfig();
      });

      btnRow.append(addBtn, resetBtn);
      card.appendChild(btnRow);
    }

    this.pinsSettingsSection.appendChild(card);
  }

  _syncMediaTicker() {
    const shouldTick = Boolean(
      this.config.media.enabled &&
      this.mediaState &&
      this.mediaState.state === 1 &&
      (Number(this.mediaState.duration) || 0) > 0 &&
      document.visibilityState === 'visible'
    );
    if (!shouldTick) {
      if (this.mediaTickerTimer !== null) {
        clearInterval(this.mediaTickerTimer);
        this.mediaTickerTimer = null;
      }
      return;
    }
    if (this.mediaTickerTimer === null) {
      this.mediaTickerTimer = setInterval(() => this._updateMediaProgressDom(), 250);
    }
  }

  _updateMediaProgressDom() {
    if (this.isScrubbingMedia || !this.mediaProgressTrack || !this.mediaTimeLeftEl) return;
    const st = this.mediaState;
    const dur = Number(st?.duration) || 0;
    if (!st || dur <= 0) {
      this.mediaProgressTrack.style.setProperty('--media-pct', '0%');
      this.mediaTimeLeftEl.textContent = '-00:00';
      return;
    }
    const basePos = Number(st.position) || 0;
    const rate = Number(st.playbackRate) || 1;
    const elapsed = st.state === 1 && st.updatedAt ? Math.max(0, (Date.now() - st.updatedAt) / 1000) * rate : 0;
    const current = Math.max(0, Math.min(dur, basePos + elapsed));
    const pct = `${((current / dur) * 100).toFixed(2)}%`;
    this.mediaProgressTrack.style.setProperty('--media-pct', pct);
    this.mediaProgressTrack.setAttribute('aria-valuenow', String(Math.round((current / dur) * 100)));
    this.mediaTimeLeftEl.textContent = formatRemainingClock(current, dur);
  }

  _renderMediaWidget() {
    if (!this.mediaWidget) return;
    const cfg = this.config.media;
    const playingBadge = this.mediaState?.state === 1 ? '▶' : (cfg.enabled ? 'ON' : '');
    this.onSectionBadge('mediaWidget', playingBadge);
    const st = this.mediaState;
    const hasTrack = Boolean(st && st.title);
    const visible = Boolean(cfg.enabled && (!cfg.hideWhenIdle || hasTrack));

    this.mediaWidget.classList.toggle('hidden', !visible);
    this.mediaWidget.classList.toggle('locked', Boolean(cfg.locked));
    this.mediaWidget.classList.toggle('playing', Boolean(st && st.state === 1));

    const op = Math.max(0, Math.min(1, Number(cfg.opacity ?? 0.78)));
    this.mediaWidget.style.setProperty('--media-bg-alpha', (op * 0.88).toFixed(2));
    this.mediaWidget.style.setProperty('--media-border-alpha', (op * 0.22).toFixed(2));
    this.mediaWidget.style.setProperty('--media-shadow-alpha', (op * 0.5).toFixed(2));
    this.mediaWidget.style.setProperty('--media-blur', `${Math.round(op * 18)}px`);

    if (this.mediaTitleEl) {
      this.mediaTitleEl.textContent = hasTrack ? st.title : t('widgetMediaIdleTitle');
    }
    if (this.mediaArtistEl) {
      this.mediaArtistEl.textContent = hasTrack ? (st.artist || '') : t('widgetMediaIdleArtist');
      this.mediaArtistEl.classList.toggle('hidden', hasTrack && !st.artist);
    }
    if (this.mediaAlbumEl) {
      this.mediaAlbumEl.textContent = hasTrack ? (st.albumTitle || '') : t('widgetMediaIdleAlbum');
      this.mediaAlbumEl.classList.toggle('hidden', hasTrack && !st.albumTitle);
    }

    if (this.mediaCoverImg && this.mediaCoverFallback) {
      const thumb = st?.thumbnail || '';
      if (thumb) {
        if (this.mediaCoverImg.src !== thumb) {
          this.mediaCoverImg.src = thumb;
        }
        this.mediaCoverImg.classList.remove('hidden');
        this.mediaCoverFallback.classList.add('hidden');
      } else {
        this.mediaCoverImg.removeAttribute('src');
        this.mediaCoverImg.classList.add('hidden');
        this.mediaCoverFallback.classList.remove('hidden');
      }
    }

    if (this.mediaBtnPlayPause) {
      this.mediaBtnPlayPause.textContent = st?.state === 1 ? '⏸' : '▶';
    }
    const canControl = Boolean(hasTrack && !st.limited);
    if (this.mediaBtnPrev) this.mediaBtnPrev.disabled = !canControl || Boolean(st?.isDemo);
    if (this.mediaBtnPlayPause) this.mediaBtnPlayPause.disabled = !canControl;
    if (this.mediaBtnNext) this.mediaBtnNext.disabled = !canControl || Boolean(st?.isDemo);

    this._updateMediaProgressDom();
    this._syncMediaTicker();

    if (visible) {
      requestAnimationFrame(() => this._applyWidgetPosition(this.mediaWidget, 'media'));
    }
  }

  _renderMediaSettingsSection() {
    if (!this.mediaSettingsSection) return;
    this.mediaSettingsSection.replaceChildren();

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.textContent = t('widgetMediaTitle');
    this.mediaSettingsSection.appendChild(heading);

    const card = document.createElement('div');
    card.className = 'settings-card';
    const cfg = this.config.media;
    const playingBadge = this.mediaState?.state === 1 ? '▶' : (cfg.enabled ? 'ON' : '');
    this.onSectionBadge('mediaWidget', playingBadge);

    card.appendChild(
      this._makeCheckboxRow(t('widgetMediaShow'), cfg.enabled, async (checked) => {
        this.config.media.enabled = checked;
        this._renderMediaWidget();
        this._renderMediaSettingsSection();
        await this._saveConfig();
      })
    );

    if (cfg.enabled) {
      card.appendChild(
        this._makeCheckboxRow(t('widgetMediaHideIdle'), cfg.hideWhenIdle, async (checked) => {
          this.config.media.hideWhenIdle = checked;
          this._renderMediaWidget();
          await this._saveConfig();
        })
      );

      if (typeof browser !== 'undefined' && browser.permissions?.request) {
        const permHint = document.createElement('div');
        permHint.className = 'setting-hint';
        permHint.textContent = this.mediaHostGranted ? t('widgetMediaGranted') : t('widgetMediaPrompt');
        card.appendChild(permHint);

        if (!this.mediaHostGranted) {
          const permBtn = document.createElement('button');
          permBtn.type = 'button';
          permBtn.className = 'btn btn-primary btn-sm';
          permBtn.textContent = t('widgetMediaGrantBtn');
          permBtn.addEventListener('click', async () => {
            const granted = await requestMediaHostPermission();
            this.mediaHostGranted = granted;
            if (granted) {
              browser.runtime?.sendMessage({ type: 'we:media-rescan' }).catch(() => {});
            }
            this._renderMediaSettingsSection();
          });
          card.appendChild(permBtn);
        }
      }

      card.appendChild(
        this._makeOpacitySlider(t('widgetOpacity'), cfg.opacity, (v) => {
          this.config.media.opacity = v;
          this._renderMediaWidget();
          this._saveConfig(false);
        })
      );

      card.appendChild(
        this._makeCheckboxRow(t('widgetLockPos'), cfg.locked, async (checked) => {
          this.config.media.locked = checked;
          this._renderMediaWidget();
          await this._saveConfig();
        })
      );

      const btnRow = document.createElement('div');
      btnRow.className = 'btn-row';
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-sm';
      resetBtn.textContent = t('widgetResetPos');
      resetBtn.addEventListener('click', async () => {
        this.config.media.xPct = DEFAULT_CONFIG.media.xPct;
        this.config.media.yPct = DEFAULT_CONFIG.media.yPct;
        this._applyWidgetPosition(this.mediaWidget, 'media');
        await this._saveConfig();
      });
      btnRow.appendChild(resetBtn);
      card.appendChild(btnRow);
    }

    this.mediaSettingsSection.appendChild(card);
  }

  exportState() {
    return {
      widgetsConfig: mergeConfig(this.config),
      pinnedSites: this.pinnedSites.map((p, idx) => ({
        id: String(p.id || `pin_${idx}`),
        title: String(p.title || ''),
        url: String(p.url || ''),
        order: Number.isFinite(Number(p.order)) ? Number(p.order) : idx
      }))
    };
  }

  async importState(data) {
    if (!data || typeof data !== 'object') return;
    if (data.widgetsConfig && typeof data.widgetsConfig === 'object') {
      this.config = mergeConfig(data.widgetsConfig);
      await this._saveConfig(true);
    }
    if (Array.isArray(data.pinnedSites)) {
      this.pinnedSites = data.pinnedSites
        .filter((p) => p && typeof p.url === 'string' && p.url.trim())
        .map((p, idx) => ({
          id: String(p.id || `pin_${Date.now()}_${idx}`),
          title: String(p.title || p.url).slice(0, 80),
          url: String(p.url).trim(),
          order: idx
        }));
      await this._savePins();
    }
    this.renderAll();
  }
}
