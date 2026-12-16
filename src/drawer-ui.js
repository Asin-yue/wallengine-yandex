import { t } from './i18n.js';

export const MENU_STORAGE_KEYS = {
  theme: 'drawerMenuThemeV1',
  sections: 'drawerSectionsStateV1'
};

export const MENU_PRESETS = {
  glass: {
    id: 'glass',
    nameKey: 'menuPresetGlass',
    bg: '#0c101c',
    surface: '#1b2438',
    accent: '#38bdf8',
    text: '#f1f5f9',
    border: '#cbd5e1',
    opacity: 0.78,
    blur: 22,
    radius: 16
  },
  minimal: {
    id: 'minimal',
    nameKey: 'menuPresetMinimal',
    bg: '#111318',
    surface: '#181b22',
    accent: '#e2e8f0',
    text: '#f8fafc',
    border: '#475569',
    opacity: 0.96,
    blur: 4,
    radius: 10
  },
  neon: {
    id: 'neon',
    nameKey: 'menuPresetNeon',
    bg: '#070914',
    surface: '#10152e',
    accent: '#ec4899',
    text: '#f8fafc',
    border: '#ec4899',
    opacity: 0.88,
    blur: 18,
    radius: 14
  },
  light: {
    id: 'light',
    nameKey: 'menuPresetLight',
    bg: '#f1f5f9',
    surface: '#ffffff',
    accent: '#0284c7',
    text: '#0f172a',
    border: '#64748b',
    opacity: 0.88,
    blur: 20,
    radius: 16
  },
  floating: {
    id: 'floating',
    nameKey: 'menuPresetFloating',
    bg: '#0b0f1a',
    surface: '#161f33',
    accent: '#818cf8',
    text: '#f8fafc',
    border: '#94a3b8',
    opacity: 0.86,
    blur: 18,
    radius: 18
  }
};

export const ACCENT_SWATCHES = [
  '#38bdf8',
  '#818cf8',
  '#ec4899',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#e2e8f0'
];

const DEFAULT_OPEN_SECTIONS = {
  library: true,
  import: true,
  contextual: true,
  mediaWidget: false,
  searchWidget: false,
  pinsWidget: false,
  mediaSync: false,
  chromeTheme: false,
  searchTheme: false,
  menuTheme: false
};

function normalizeHex(val, fallback) {
  const s = String(val || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex) {
  const clean = normalizeHex(hex, '#0c101c').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

function getRelativeLuma(hex) {
  const { r, g, b } = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function defaultThemeConfig(presetId = 'glass') {
  const p = MENU_PRESETS[presetId] || MENU_PRESETS.glass;
  return {
    preset: p.id,
    bg: p.bg,
    surface: p.surface,
    accent: p.accent,
    text: p.text,
    border: p.border,
    opacity: p.opacity,
    blur: p.blur,
    radius: p.radius,
    matchWallpaperAccent: false
  };
}

function mergeThemeConfig(raw) {
  const presetId = raw && MENU_PRESETS[raw.preset] ? raw.preset : 'glass';
  const base = defaultThemeConfig(presetId);
  if (!raw || typeof raw !== 'object') return base;
  return {
    preset: presetId,
    bg: normalizeHex(raw.bg, base.bg),
    surface: normalizeHex(raw.surface, base.surface),
    accent: normalizeHex(raw.accent, base.accent),
    text: normalizeHex(raw.text, base.text),
    border: normalizeHex(raw.border, base.border),
    opacity: Math.max(0, Math.min(1, Number(raw.opacity ?? base.opacity))),
    blur: Math.max(0, Math.min(30, Number(raw.blur ?? base.blur))),
    radius: Math.max(4, Math.min(24, Number(raw.radius ?? base.radius))),
    matchWallpaperAccent: Boolean(raw.matchWallpaperAccent ?? raw.matchTrackAccent)
  };
}

function defaultSectionsState() {
  return {
    accordionMode: false,
    open: { ...DEFAULT_OPEN_SECTIONS }
  };
}

function mergeSectionsState(raw) {
  const base = defaultSectionsState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    accordionMode: Boolean(raw.accordionMode),
    open: { ...base.open, ...(raw.open && typeof raw.open === 'object' ? raw.open : {}) }
  };
}

async function readLocal(keys) {
  if (typeof browser !== 'undefined' && browser.storage?.local) {
    try {
      return await browser.storage.local.get(keys);
    } catch (_) {}
  }
  const out = {};
  for (const k of keys) {
    try {
      const raw = localStorage.getItem(`we_${k}`);
      if (raw) out[k] = JSON.parse(raw);
    } catch (_) {}
  }
  return out;
}

async function writeLocal(obj) {
  if (typeof browser !== 'undefined' && browser.storage?.local) {
    try {
      await browser.storage.local.set(obj);
      return;
    } catch (_) {}
  }
  for (const [k, v] of Object.entries(obj)) {
    try {
      localStorage.setItem(`we_${k}`, JSON.stringify(v));
    } catch (_) {}
  }
}

export class DrawerUiController {
  constructor() {
    this.drawer = document.getElementById('drawer');
    this.cornerBtn = document.getElementById('drawer-toggle');
    this.pinModalCard = document.querySelector('.pin-modal-card');
    this.toggleAllBtn = document.getElementById('btn-toggle-all-sections');
    this.accordionModeCheckbox = document.getElementById('toggle-accordion-mode');
    this.menuThemeContainer = document.getElementById('menu-theme-section');

    this.items = [];
    this.themeConfig = defaultThemeConfig('glass');
    this.sectionsState = defaultSectionsState();
    this.wallpaperAccentColor = '';
    this.saveThemeTimer = null;
  }

  async init() {
    this._indexItems();
    const stored = await readLocal([MENU_STORAGE_KEYS.theme, MENU_STORAGE_KEYS.sections]);
    this.themeConfig = mergeThemeConfig(stored[MENU_STORAGE_KEYS.theme]);
    this.sectionsState = mergeSectionsState(stored[MENU_STORAGE_KEYS.sections]);

    this._bindEvents();
    this.applyAll();
    this.renderThemeSection();
    this._syncAllDrawerRanges();
  }

  _syncRangeProgress(range) {
    if (!range || range.type !== 'range') return;
    const min = Number.isFinite(Number(range.min)) && range.min !== '' ? Number(range.min) : 0;
    const max = Number.isFinite(Number(range.max)) && range.max !== '' ? Number(range.max) : 100;
    const val = Number.isFinite(Number(range.value)) ? Number(range.value) : min;
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    range.style.setProperty('--we-range-pct', `${pct.toFixed(2)}%`);
  }

  _syncAllDrawerRanges() {
    if (!this.drawer) return;
    this.drawer.querySelectorAll('input[type="range"]').forEach((r) => this._syncRangeProgress(r));
  }

  _indexItems() {
    this.items = Array.from(document.querySelectorAll('.accordion-item')).map((el) => {
      const id = el.dataset.sectionId || '';
      const btn = el.querySelector(':scope > .accordion-header');
      const collapse = el.querySelector(':scope > .accordion-collapse');
      const badge = el.querySelector(':scope > .accordion-header .accordion-badge');
      return { id, el, btn, collapse, badge };
    });
  }

  _bindEvents() {
    this.items.forEach((item) => {
      item.btn?.addEventListener('click', () => {
        const nextOpen = !Boolean(this.sectionsState.open[item.id]);
        if (nextOpen && this.sectionsState.accordionMode) {
          Object.keys(this.sectionsState.open).forEach((k) => {
            this.sectionsState.open[k] = k === item.id;
          });
        } else {
          this.sectionsState.open[item.id] = nextOpen;
        }
        this._applySectionsState();
        this._saveSectionsState();
      });
    });

    this.toggleAllBtn?.addEventListener('click', () => {
      const anyVisibleOpen = this.items.some(
        (it) => !it.el.classList.contains('hidden') && Boolean(this.sectionsState.open[it.id])
      );
      const target = !anyVisibleOpen;
      this.items.forEach((it) => {
        this.sectionsState.open[it.id] = target;
      });
      if (target && this.sectionsState.accordionMode) {
        this.sectionsState.accordionMode = false;
        if (this.accordionModeCheckbox) this.accordionModeCheckbox.checked = false;
      }
      this._applySectionsState();
      this._saveSectionsState();
    });

    this.accordionModeCheckbox?.addEventListener('change', () => {
      const enabled = Boolean(this.accordionModeCheckbox.checked);
      this.sectionsState.accordionMode = enabled;
      if (enabled) {
        let keptFirst = false;
        this.items.forEach((it) => {
          if (!it.el.classList.contains('hidden') && this.sectionsState.open[it.id] && !keptFirst) {
            keptFirst = true;
          } else {
            this.sectionsState.open[it.id] = false;
          }
        });
      }
      this._applySectionsState();
      this._saveSectionsState();
    });

    if (this.drawer) {
      const onRangeEv = (e) => {
        if (e.target && e.target.matches?.('input[type="range"]')) {
          this._syncRangeProgress(e.target);
        }
      };
      this.drawer.addEventListener('input', onRangeEv);
      this.drawer.addEventListener('change', onRangeEv);

      if (typeof MutationObserver !== 'undefined') {
        const rangeObserver = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node.nodeType !== 1) continue;
              if (node.matches?.('input[type="range"]')) {
                this._syncRangeProgress(node);
              } else {
                node.querySelectorAll?.('input[type="range"]').forEach((r) => this._syncRangeProgress(r));
              }
            }
          }
        });
        rangeObserver.observe(this.drawer, { childList: true, subtree: true });
      }
    }

    if (typeof browser !== 'undefined' && browser.storage?.onChanged) {
      browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[MENU_STORAGE_KEYS.theme]) {
          const nextTheme = mergeThemeConfig(changes[MENU_STORAGE_KEYS.theme].newValue);
          if (JSON.stringify(nextTheme) !== JSON.stringify(this.themeConfig)) {
            this.themeConfig = nextTheme;
            this._applyThemeCss();
            this.renderThemeSection();
          }
        }
        if (changes[MENU_STORAGE_KEYS.sections]) {
          const nextSec = mergeSectionsState(changes[MENU_STORAGE_KEYS.sections].newValue);
          if (JSON.stringify(nextSec) !== JSON.stringify(this.sectionsState)) {
            this.sectionsState = nextSec;
            this._applySectionsState();
          }
        }
      });
    }
  }

  applyAll() {
    this._applyThemeCss();
    this._applySectionsState();
  }

  setDynamicWallpaperAccent(primaryHex) {
    const clean = /^#[0-9a-f]{6}$/i.test(String(primaryHex || '').trim())
      ? String(primaryHex).trim().toLowerCase()
      : '';
    if (clean === this.wallpaperAccentColor) return;
    this.wallpaperAccentColor = clean;
    if (this.themeConfig.matchWallpaperAccent) {
      this._applyThemeCss();
    }
  }

  setSectionVisible(sectionId, visible) {
    const item = this.items.find((it) => it.id === sectionId);
    if (!item) return;
    item.el.classList.toggle('hidden', !visible);
    this._syncToggleAllLabel();
  }

  setSectionBadge(sectionId, text, variant = '') {
    const item = this.items.find((it) => it.id === sectionId);
    if (!item?.badge) return;
    const clean = String(text || '').trim();
    item.badge.textContent = clean;
    item.badge.className = 'accordion-badge' + (variant ? ` ${variant}` : '') + (clean ? '' : ' empty');
  }

  _syncToggleAllLabel() {
    if (!this.toggleAllBtn) return;
    const anyVisibleOpen = this.items.some(
      (it) => !it.el.classList.contains('hidden') && Boolean(this.sectionsState.open[it.id])
    );
    this.toggleAllBtn.textContent = anyVisibleOpen ? t('menuCollapseAll') : t('menuExpandAll');
  }

  _applySectionsState() {
    if (this.accordionModeCheckbox) {
      this.accordionModeCheckbox.checked = Boolean(this.sectionsState.accordionMode);
    }
    this.items.forEach((item) => {
      const open = Boolean(this.sectionsState.open[item.id]);
      item.el.classList.toggle('is-open', open);
      item.btn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    this._syncToggleAllLabel();
  }

  _applyThemeCss() {
    const cfg = this.themeConfig;
    const activeAccent = cfg.matchWallpaperAccent && this.wallpaperAccentColor
      ? this.wallpaperAccentColor
      : cfg.accent;
    const bgLuma = getRelativeLuma(cfg.bg);
    const isLight = bgLuma > 0.58;
    const accentLuma = getRelativeLuma(activeAccent);

    const bgRgb = hexToRgb(cfg.bg);
    const surfRgb = hexToRgb(cfg.surface);
    const accRgb = hexToRgb(activeAccent);
    const brdRgb = hexToRgb(cfg.border);

    const surfAlpha = cfg.preset === 'floating'
      ? Math.max(0.45, Math.min(0.98, cfg.opacity))
      : isLight
        ? Math.min(0.92, 0.56 + cfg.opacity * 0.36)
        : Math.min(0.92, 0.25 + cfg.opacity * 0.45);

    const targets = [document.documentElement, this.drawer].filter(Boolean);
    if (this.drawer) {
      this.drawer.dataset.menuPreset = cfg.preset;
      this.drawer.dataset.menuTone = isLight ? 'light' : 'dark';
    }
    if (this.pinModalCard) {
      this.pinModalCard.dataset.menuTone = isLight ? 'light' : 'dark';
    }

    for (const target of targets) {
      target.style.setProperty('--menu-bg', cfg.bg);
      target.style.setProperty('--menu-bg-rgba', `rgba(${bgRgb.r}, ${bgRgb.g}, ${bgRgb.b}, ${cfg.opacity.toFixed(2)})`);
      target.style.setProperty('--menu-surface', cfg.surface);
      target.style.setProperty(
        '--menu-surface-rgba',
        `rgba(${surfRgb.r}, ${surfRgb.g}, ${surfRgb.b}, ${surfAlpha.toFixed(2)})`
      );
      target.style.setProperty(
        '--menu-surface-hover',
        isLight
          ? `rgba(${surfRgb.r}, ${surfRgb.g}, ${surfRgb.b}, 0.96)`
          : `rgba(${Math.min(255, surfRgb.r + 22)}, ${Math.min(255, surfRgb.g + 22)}, ${Math.min(255, surfRgb.b + 24)}, ${Math.min(0.96, surfAlpha + 0.16).toFixed(2)})`
      );
      target.style.setProperty('--menu-accent', activeAccent);
      target.style.setProperty('--menu-accent-soft', `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, ${isLight ? 0.16 : 0.22})`);
      target.style.setProperty('--menu-accent-border', `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, ${isLight ? 0.45 : 0.55})`);
      target.style.setProperty('--menu-accent-text', accentLuma > 0.62 ? '#0f172a' : '#f8fafc');
      target.style.setProperty('--menu-text', cfg.text);
      target.style.setProperty(
        '--menu-text-muted',
        isLight ? 'color-mix(in srgb, var(--menu-text) 62%, transparent)' : 'color-mix(in srgb, var(--menu-text) 64%, transparent)'
      );
      target.style.setProperty('--menu-border', `rgba(${brdRgb.r}, ${brdRgb.g}, ${brdRgb.b}, ${isLight ? 0.24 : 0.16})`);
      target.style.setProperty('--menu-opacity', String(cfg.opacity));
      target.style.setProperty('--menu-blur', `${Math.round(cfg.blur)}px`);
      target.style.setProperty('--menu-radius', `${Math.round(cfg.radius)}px`);
    }
  }

  _saveThemeConfig(immediate = true) {
    if (immediate) {
      clearTimeout(this.saveThemeTimer);
      writeLocal({ [MENU_STORAGE_KEYS.theme]: this.themeConfig });
      return;
    }
    clearTimeout(this.saveThemeTimer);
    this.saveThemeTimer = setTimeout(() => {
      writeLocal({ [MENU_STORAGE_KEYS.theme]: this.themeConfig });
    }, 80);
  }

  _saveSectionsState() {
    writeLocal({ [MENU_STORAGE_KEYS.sections]: this.sectionsState });
  }

  _makeColorField(label, value, onChange) {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const lbl = document.createElement('label');
    lbl.textContent = label;

    const right = document.createElement('div');
    right.className = 'menu-color-input-wrap';
    const hexTag = document.createElement('span');
    hexTag.className = 'menu-hex-code';
    hexTag.textContent = value.toUpperCase();

    const inp = document.createElement('input');
    inp.type = 'color';
    inp.className = 'menu-color-picker';
    inp.value = normalizeHex(value, '#38bdf8');
    inp.addEventListener('input', () => {
      hexTag.textContent = inp.value.toUpperCase();
      onChange(inp.value, false);
    });
    inp.addEventListener('change', () => {
      hexTag.textContent = inp.value.toUpperCase();
      onChange(inp.value, true);
    });

    right.append(hexTag, inp);
    row.append(lbl, right);
    return row;
  }

  _makeRangeField(label, min, max, step, value, fmtFn, onChange) {
    const col = document.createElement('div');
    col.className = 'setting-col';
    const lbl = document.createElement('label');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = label;
    const valSpan = document.createElement('span');
    valSpan.textContent = fmtFn(value);
    lbl.append(nameSpan, valSpan);

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(value);
    range.addEventListener('input', () => {
      const v = Number(range.value);
      valSpan.textContent = fmtFn(v);
      onChange(v, false);
    });
    range.addEventListener('change', () => {
      onChange(Number(range.value), true);
    });

    col.append(lbl, range);
    return col;
  }

  renderThemeSection() {
    if (!this.menuThemeContainer) return;
    this.menuThemeContainer.replaceChildren();
    this._syncToggleAllLabel();

    const activePreset = MENU_PRESETS[this.themeConfig.preset] || MENU_PRESETS.glass;
    this.setSectionBadge('menuTheme', t(activePreset.nameKey));

    const card = document.createElement('div');
    card.className = 'settings-card';

    const presetsTitle = document.createElement('div');
    presetsTitle.className = 'setting-hint';
    presetsTitle.textContent = t('menuPresetsHint');
    card.appendChild(presetsTitle);

    const presetsGrid = document.createElement('div');
    presetsGrid.className = 'menu-presets-grid';

    Object.values(MENU_PRESETS).forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-preset-card' + (this.themeConfig.preset === preset.id ? ' active' : '');
      btn.dataset.preset = preset.id;

      const swatchStrip = document.createElement('div');
      swatchStrip.className = 'menu-preset-mini';
      swatchStrip.style.background = preset.bg;
      swatchStrip.style.borderColor = preset.accent;

      const miniBar = document.createElement('span');
      miniBar.className = 'menu-preset-mini-bar';
      miniBar.style.background = preset.surface;

      const miniDot = document.createElement('span');
      miniDot.className = 'menu-preset-mini-dot';
      miniDot.style.background = preset.accent;
      swatchStrip.append(miniBar, miniDot);

      const label = document.createElement('span');
      label.className = 'menu-preset-label';
      label.textContent = t(preset.nameKey);

      btn.append(swatchStrip, label);
      btn.addEventListener('click', () => {
        const keepWallpaperAccent = this.themeConfig.matchWallpaperAccent;
        this.themeConfig = {
          ...defaultThemeConfig(preset.id),
          matchWallpaperAccent: keepWallpaperAccent
        };
        this._applyThemeCss();
        this.renderThemeSection();
        this._saveThemeConfig(true);
      });

      presetsGrid.appendChild(btn);
    });

    card.appendChild(presetsGrid);

    // Quick accent swatches
    const swatchesBlock = document.createElement('div');
    swatchesBlock.className = 'setting-col';
    const swLbl = document.createElement('label');
    swLbl.textContent = t('menuAccentSwatches');
    const swRow = document.createElement('div');
    swRow.className = 'menu-swatches-row';

    ACCENT_SWATCHES.forEach((hex) => {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'menu-swatch-btn' + (this.themeConfig.accent === hex ? ' active' : '');
      sw.style.background = hex;
      sw.title = hex.toUpperCase();
      sw.setAttribute('aria-label', hex);
      sw.addEventListener('click', () => {
        this.themeConfig.accent = hex;
        this._applyThemeCss();
        this.renderThemeSection();
        this._saveThemeConfig(true);
      });
      swRow.appendChild(sw);
    });
    swatchesBlock.append(swLbl, swRow);
    card.appendChild(swatchesBlock);

    // 5 Color pickers
    const colorsGroup = document.createElement('div');
    colorsGroup.className = 'props-divider';
    colorsGroup.appendChild(
      this._makeColorField(t('menuColorAccent'), this.themeConfig.accent, (val, commit) => {
        this.themeConfig.accent = val;
        this._applyThemeCss();
        this._saveThemeConfig(commit);
      })
    );
    colorsGroup.appendChild(
      this._makeColorField(t('menuColorBg'), this.themeConfig.bg, (val, commit) => {
        this.themeConfig.bg = val;
        this._applyThemeCss();
        this._saveThemeConfig(commit);
      })
    );
    colorsGroup.appendChild(
      this._makeColorField(t('menuColorSurface'), this.themeConfig.surface, (val, commit) => {
        this.themeConfig.surface = val;
        this._applyThemeCss();
        this._saveThemeConfig(commit);
      })
    );
    colorsGroup.appendChild(
      this._makeColorField(t('menuColorText'), this.themeConfig.text, (val, commit) => {
        this.themeConfig.text = val;
        this._applyThemeCss();
        this._saveThemeConfig(commit);
      })
    );
    colorsGroup.appendChild(
      this._makeColorField(t('menuColorBorder'), this.themeConfig.border, (val, commit) => {
        this.themeConfig.border = val;
        this._applyThemeCss();
        this._saveThemeConfig(commit);
      })
    );
    card.appendChild(colorsGroup);

    // Geometry & surface sliders
    const geomGroup = document.createElement('div');
    geomGroup.className = 'props-divider';
    geomGroup.appendChild(
      this._makeRangeField(
        t('menuOpacity'),
        0,
        1,
        0.02,
        this.themeConfig.opacity,
        (v) => `${Math.round(v * 100)}%`,
        (v, commit) => {
          this.themeConfig.opacity = v;
          this._applyThemeCss();
          this._saveThemeConfig(commit);
        }
      )
    );
    geomGroup.appendChild(
      this._makeRangeField(
        t('menuBlur'),
        0,
        30,
        1,
        this.themeConfig.blur,
        (v) => `${Math.round(v)} px`,
        (v, commit) => {
          this.themeConfig.blur = v;
          this._applyThemeCss();
          this._saveThemeConfig(commit);
        }
      )
    );
    geomGroup.appendChild(
      this._makeRangeField(
        t('menuRadius'),
        4,
        24,
        1,
        this.themeConfig.radius,
        (v) => `${Math.round(v)} px`,
        (v, commit) => {
          this.themeConfig.radius = v;
          this._applyThemeCss();
          this._saveThemeConfig(commit);
        }
      )
    );
    card.appendChild(geomGroup);

    // Match active wallpaper accent toggle + reset button
    const matchRow = document.createElement('div');
    matchRow.className = 'setting-row';
    const matchLbl = document.createElement('label');
    matchLbl.textContent = t('menuMatchWallpaperAccent');
    const matchInp = document.createElement('input');
    matchInp.type = 'checkbox';
    matchInp.checked = Boolean(this.themeConfig.matchWallpaperAccent);
    matchInp.addEventListener('change', () => {
      this.themeConfig.matchWallpaperAccent = matchInp.checked;
      this._applyThemeCss();
      this._saveThemeConfig(true);
    });
    matchRow.append(matchLbl, matchInp);
    card.appendChild(matchRow);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-sm';
    resetBtn.textContent = t('menuResetColors');
    resetBtn.addEventListener('click', () => {
      this.themeConfig = defaultThemeConfig(this.themeConfig.preset);
      this._applyThemeCss();
      this.renderThemeSection();
      this._saveThemeConfig(true);
    });
    card.appendChild(resetBtn);

    this.menuThemeContainer.appendChild(card);
  }

  exportState() {
    return {
      menuTheme: { ...this.themeConfig },
      menuSections: {
        accordionMode: Boolean(this.sectionsState.accordionMode),
        open: { ...this.sectionsState.open }
      }
    };
  }

  async importState(data) {
    if (!data || typeof data !== 'object') return;
    if (data.menuTheme && typeof data.menuTheme === 'object') {
      this.themeConfig = mergeThemeConfig(data.menuTheme);
    }
    if (data.menuSections && typeof data.menuSections === 'object') {
      this.sectionsState = mergeSectionsState(data.menuSections);
    }
    this.applyAll();
    this.renderThemeSection();
    this._syncAllDrawerRanges();
    await writeLocal({
      [MENU_STORAGE_KEYS.theme]: this.themeConfig,
      [MENU_STORAGE_KEYS.sections]: this.sectionsState
    });
  }
}
