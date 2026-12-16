import { AudioEngine } from './audio-engine.js';
import {
  clearUserWallpapers,
  deleteWallpaper,
  getAllWallpapers,
  getAsset,
  getLibraryStorageStats,
  getSetting,
  getWallpaperAssets,
  ObjectUrlPool,
  purgeOrphanAssets,
  setSetting,
  updateWallpaper
} from './db.js';
import { applyStaticDomI18n, setUiLangPref, t, translatePresetProp } from './i18n.js';
import { DrawerUiController } from './drawer-ui.js';
import { ensureBuiltInPreset, importAnyFiles, importDirectoryFiles } from './importer.js';
import { DEFAULT_CHROME_THEME_SETTINGS, syncBrowserChromeTheme } from './theme-sync.js';
import { SceneStage } from './scene-stage.js';
import { VideoStage } from './video-stage.js';
import { WebStage } from './web-stage.js';
import { NewTabWidgetsController } from './widgets.js';

const stageContainer = document.getElementById('stage-container');
const drawer = document.getElementById('drawer');
const drawerToggle = document.getElementById('drawer-toggle');
const drawerClose = document.getElementById('drawer-close');
const activeSubtitle = document.getElementById('active-subtitle');

const btnImportFolder = document.getElementById('btn-import-folder');
const btnImportZip = document.getElementById('btn-import-zip');
const inputFolder = document.getElementById('input-folder');
const inputZip = document.getElementById('input-zip');
const drawerDropzone = document.getElementById('drawer-dropzone');
const globalDropOverlay = document.getElementById('global-drop-overlay');
const statusBanner = document.getElementById('status-banner');

const contextualSettings = document.getElementById('contextual-settings');
const mediaSyncSection = document.getElementById('media-sync-section');
const chromeThemeSection = document.getElementById('chrome-theme-section');
const searchThemeSection = document.getElementById('search-theme-section');
const profileBackupSection = document.getElementById('profile-backup-section');
const filterButtons = Array.from(document.querySelectorAll('.library-controls .seg-btn'));
const searchInput = document.getElementById('search-input');
const librarySortSelect = document.getElementById('library-sort');
const btnRandomWallpaper = document.getElementById('btn-random-wallpaper');
const playlistModeSelect = document.getElementById('playlist-mode');
const playlistSourceSelect = document.getElementById('playlist-source');
const libraryCount = document.getElementById('library-count');
const libraryStorage = document.getElementById('library-storage');
const btnPurgeOrphans = document.getElementById('btn-purge-orphans');
const btnClearLibrary = document.getElementById('btn-clear-library');
const langSelect = document.getElementById('lang-select');
const libraryGrid = document.getElementById('library-grid');

const thumbUrlPool = new ObjectUrlPool();

const appState = {
  wallpapers: [],
  activeId: null,
  filterMode: 'all', // 'all' | 'fav' | 'web' | 'video' | 'scene'
  sortMode: 'favorites', // 'favorites' | 'newest' | 'title' | 'type'
  searchQuery: '',
  playlistSettings: {
    mode: 'off', // 'off' | 'newtab' | '15' | '30' | '60'
    source: 'all', // 'all' | 'fav' | 'filter'
    lastRotatedAt: 0
  },
  webSettings: {
    interactive: true,
    hiddenBehavior: 'pause',
    audioSource: 'off', // 'off' | 'demo' | 'mic'
    audioDeviceId: ''
  },
  videoSettings: {
    fitMode: 'cover',
    muted: true,
    volume: 0.5,
    playbackRate: 1.0,
    autoPauseOnHidden: true
  },
  sceneSettings: {
    parallaxEnabled: true,
    particlesEnabled: true,
    particlesQuality: 'high',
    postProcessing: 'high',
    antiAliasing: 'off',
    fitMode: 'cover',
    fpsLimit: 60,
    renderScale: 0,
    bakeCache: true,
    soundMuted: true,
    soundVolume: 0.5,
    hiddenBehavior: 'pause'
  },
  chromeThemeSettings: { ...DEFAULT_CHROME_THEME_SETTINGS },
  searchSettings: {
    enabled: true,
    dimOpacity: 0.68
  },
  lastPalette: null
};

const webStage = new WebStage(stageContainer, () => {
  const wp = getActiveWallpaper();
  if (wp?.type === 'web') {
    applyAudioSource(appState.webSettings.audioSource || 'demo').catch(() => {});
    if (!drawer.classList.contains('hidden')) {
      renderContextualSettings();
    }
  }
});
const sceneStage = new SceneStage(stageContainer);
const audioEngine = new AudioEngine((frame) => {
  webStage.sendAudioFrame(frame);
  sceneStage.sendAudioFrame(frame);
});
const videoStage = new VideoStage(stageContainer, () => {
  const activeWp = getActiveWallpaper();
  if (activeWp?.type === 'video' && !drawer.classList.contains('hidden')) {
    renderContextualSettings();
  }
});
const drawerUi = new DrawerUiController();
const widgetsController = new NewTabWidgetsController({
  onDragStateChange: (dragging) => webStage.setDragShield(dragging),
  onStatus: (msg) => showStatus(msg),
  onMediaControl: (action, value, snap) => handleWidgetMediaControl(action, value, snap),
  onSectionBadge: (sectionId, text, variant) => drawerUi.setSectionBadge(sectionId, text, variant)
});

function getActiveWallpaper() {
  return appState.wallpapers.find((w) => w.id === appState.activeId) || null;
}

function showStatus(text, variant = 'info') {
  statusBanner.textContent = text;
  statusBanner.className = 'status-banner' + (variant !== 'info' ? ` ${variant}` : '');
  statusBanner.classList.remove('hidden');
}

function formatSkipReport(imported, skipped, extraHint = '') {
  const webCount = imported.filter((w) => w.type === 'web').length;
  const videoCount = imported.filter((w) => w.type === 'video').length;
  const sceneCount = imported.filter((w) => w.type === 'scene').length;
  const totalSkipped =
    (skipped.scene || 0) +
    (skipped.application || 0) +
    (skipped.preset || 0) +
    (skipped.other || 0);

  const parts = [];
  if (imported.length > 0) {
    parts.push(
      t('importedSummary', {
        total: imported.length,
        web: webCount,
        video: videoCount,
        scene: sceneCount
      })
    );
  } else {
    parts.push(t('nothingFound'));
  }

  if (totalSkipped > 0) {
    const details = [];
    if (skipped.scene) details.push(`3D Scene: ${skipped.scene}`);
    if (skipped.application) details.push(`Application: ${skipped.application}`);
    if (skipped.preset) details.push(`Preset: ${skipped.preset}`);
    if (skipped.other) details.push(t('skippedOther', { count: skipped.other }));
    parts.push(t('skippedSummary', { total: totalSkipped, details: details.join(', ') }));
  }

  if (extraHint) {
    parts.push(extraHint);
  }

  const variant = imported.length === 0 || extraHint ? 'warn' : 'info';
  showStatus(parts.join(' '), variant);
}

function formatStorageBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${t('unitsMb')}`;
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ${t('unitsGb')}`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${t('unitsMb')}`;
}

async function refreshStorageIndicator() {
  if (!libraryStorage) return;
  try {
    const stats = await getLibraryStorageStats();
    const usedText = formatStorageBytes(stats.totalBytes);
    const quotaText = stats.quotaBytes ? t('storageLineOf', { quota: formatStorageBytes(stats.quotaBytes) }) : '';
    const orphanPart =
      stats.orphanCount > 0
        ? t('storageOrphans', { count: stats.orphanCount, size: formatStorageBytes(stats.orphanBytes) })
        : '';
    libraryStorage.textContent = t('storageLine', { used: usedText, quota: quotaText, files: stats.assetCount }) + orphanPart;
    if (btnPurgeOrphans) {
      btnPurgeOrphans.classList.toggle('has-orphans', stats.orphanCount > 0);
    }
  } catch (_) {
    libraryStorage.textContent = '';
  }
}

async function activateWallpaper(id) {
  const wp = appState.wallpapers.find((w) => w.id === id);
  if (!wp) return;

  appState.activeId = wp.id;
  await setSetting('activeWallpaperId', wp.id);

  activeSubtitle.textContent = `${wp.type.toUpperCase()} • ${wp.title}`;

  if (wp.type === 'web') {
    videoStage.destroy();
    sceneStage.destroy();
    const assets = await getWallpaperAssets(wp.id);
    webStage.setInteractive(appState.webSettings.interactive);
    webStage.setHiddenBehavior(appState.webSettings.hiddenBehavior);
    await webStage.mount({
      title: wp.title,
      entryFile: wp.entryFile,
      assets,
      userProperties: wp.userProperties || {}
    });
    await applyAudioSource(appState.webSettings.audioSource || 'demo');
    replayLatestMediaToStage();
  } else if (wp.type === 'video') {
    await audioEngine.setMode('off');
    webStage.destroy();
    sceneStage.destroy();
    const asset = await getAsset(wp.id, wp.entryFile);
    if (!asset) {
      showStatus(t('videoNotFound', { title: wp.title }), 'error');
      return;
    }
    await videoStage.setAutoPauseOnHidden(appState.videoSettings.autoPauseOnHidden);
    await videoStage.mount(asset.blob, appState.videoSettings);
  } else if (wp.type === 'scene') {
    webStage.destroy();
    videoStage.destroy();
    const assets = await getWallpaperAssets(wp.id);
    const assetMap = new Map(assets.map((a) => [a.path, a]));
    const hasRawScene = assetMap.has('__scene_pkg.pkg') || assets.some((a) => a.path.startsWith('scene_files/'));
    const manifestAsset = assetMap.get(wp.entryFile || '__scene_manifest.json');
    if (!hasRawScene && !manifestAsset) {
      showStatus(t('sceneNotFound', { title: wp.title }), 'error');
      return;
    }
    const manifest = !hasRawScene && manifestAsset ? JSON.parse(await manifestAsset.blob.text()) : null;
    sceneStage.applySettings(appState.sceneSettings);
    await sceneStage.mount(manifest, assetMap, wp.userProperties || {}, {
      entryFile: wp.entryFile,
      propertiesSchema: wp.propertiesSchema || null,
      workshopId: wp.workshopId || null
    });
    syncSceneMediaFromLatest();
    await applyAudioSource(appState.webSettings.audioSource || 'off');
  }

  renderContextualSettings();
  renderMediaSyncSettings();
  renderChromeThemeSettings();
  renderSearchThemeSettings();
  updateActiveCardHighlight();

  syncThemeAndSearch(wp).catch((err) => {
    console.warn('[WallEngine] Theme/Search sync error:', err);
  });
}

function updateActiveCardHighlight() {
  libraryGrid.querySelectorAll('.wp-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.id === appState.activeId);
  });
}

function weColorToHex(str) {
  if (typeof str !== 'string') return '#38bdf8';
  const parts = str.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return '#38bdf8';
  const toHex = (n) =>
    Math.round(Math.min(1, Math.max(0, n)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
}

function hexToWeColor(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return '1 1 1';
  const r = (parseInt(m[1], 16) / 255).toFixed(3);
  const g = (parseInt(m[2], 16) / 255).toFixed(3);
  const b = (parseInt(m[3], 16) / 255).toFixed(3);
  return `${r} ${g} ${b}`;
}

function makeSelectRow(label, options, currentVal, onChange) {
  const row = document.createElement('div');
  row.className = 'setting-row';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  const sel = document.createElement('select');
  sel.className = 'control-select';
  const curStr = String(currentVal);
  for (const [val, text] of options) {
    const opt = document.createElement('option');
    opt.value = String(val);
    opt.textContent = text;
    if (String(val) === curStr) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  row.append(lbl, sel);
  return row;
}

async function updateSceneSetting(patch) {
  appState.sceneSettings = { ...appState.sceneSettings, ...patch };
  if ('particlesQuality' in patch) {
    appState.sceneSettings.particlesEnabled = patch.particlesQuality !== 'off';
  }
  sceneStage.applySettings(patch);
  await setSetting('sceneSettings', appState.sceneSettings);
  scheduleSearchSettingsSync(true);
}

function renderContextualSettings() {
  const wp = getActiveWallpaper();
  if (!wp) {
    contextualSettings.classList.add('hidden');
    contextualSettings.replaceChildren();
    drawerUi.setSectionVisible('contextual', false);
    drawerUi.setSectionBadge('contextual', '');
    return;
  }

  contextualSettings.classList.remove('hidden');
  contextualSettings.replaceChildren();
  drawerUi.setSectionVisible('contextual', true);
  drawerUi.setSectionBadge('contextual', wp.type.toUpperCase());

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent =
    wp.type === 'web'
      ? t('settingsWebTitle')
      : wp.type === 'scene'
      ? t('settingsSceneTitle')
      : t('settingsVideoTitle');
  contextualSettings.appendChild(heading);

  const card = document.createElement('div');
  card.className = 'settings-card';

  if (wp.type === 'web') {
    // Interactivity toggle
    card.appendChild(
      makeCheckboxRow(
        t('webInteractive'),
        appState.webSettings.interactive,
        async (checked) => {
          appState.webSettings.interactive = checked;
          webStage.setInteractive(checked);
          await setSetting('webSettings', appState.webSettings);
        }
      )
    );

    // Hidden tab behavior
    const visRow = document.createElement('div');
    visRow.className = 'setting-row';
    const visLabel = document.createElement('label');
    visLabel.textContent = t('hiddenBehavior');
    const visSelect = document.createElement('select');
    visSelect.className = 'control-select';
    for (const [val, label] of [
      ['pause', t('hiddenPause')],
      ['unload', t('hiddenUnload')],
      ['keep', t('hiddenKeep')]
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (appState.webSettings.hiddenBehavior === val) opt.selected = true;
      visSelect.appendChild(opt);
    }
    visSelect.addEventListener('change', async () => {
      appState.webSettings.hiddenBehavior = visSelect.value;
      webStage.setHiddenBehavior(visSelect.value);
      await setSetting('webSettings', appState.webSettings);
      scheduleSearchSettingsSync(true);
    });
    visRow.append(visLabel, visSelect);
    card.appendChild(visRow);

    // Quick pause & reload buttons
    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';
    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'btn btn-sm';
    pauseBtn.textContent = webStage.manualPaused ? t('btnResume') : t('btnPause');
    pauseBtn.addEventListener('click', () => {
      webStage.setManualPaused(!webStage.manualPaused);
      pauseBtn.textContent = webStage.manualPaused ? t('btnResume') : t('btnPause');
    });

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn btn-sm';
    reloadBtn.textContent = t('btnReload');
    reloadBtn.addEventListener('click', () => webStage.reload());

    btnRow.append(pauseBtn, reloadBtn);
    card.appendChild(btnRow);

    appendAudioVisualizerControls(card, wp);

    // Dynamic Wallpaper Engine project.json properties
    if (wp.propertiesSchema && Object.keys(wp.propertiesSchema).length > 0) {
      const propsWrap = buildWePropertiesControls(wp);
      if (propsWrap.childElementCount > 0) {
        const divider = document.createElement('div');
        divider.className = 'props-divider';
        divider.appendChild(propsWrap);
        card.appendChild(divider);
      }
    }
  } else if (wp.type === 'video') {
    // Video controls
    const vState = videoStage.getState();

    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-sm';
    playBtn.textContent = vState.manualPaused ? t('btnPlay') : t('btnPause');
    playBtn.addEventListener('click', async () => {
      await videoStage.toggleManualPause();
      renderContextualSettings();
    });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'btn btn-sm';
    muteBtn.textContent = vState.muted ? t('videoMuted') : t('videoSoundOn');
    muteBtn.addEventListener('click', async () => {
      appState.videoSettings.muted = !appState.videoSettings.muted;
      videoStage.applySettings({ muted: appState.videoSettings.muted });
      await setSetting('videoSettings', appState.videoSettings);
    });

    btnRow.append(playBtn, muteBtn);
    card.appendChild(btnRow);

    // Volume slider
    const volCol = document.createElement('div');
    volCol.className = 'setting-col';
    const volLabel = document.createElement('label');
    const volName = document.createElement('span');
    volName.textContent = t('videoVolume');
    const volVal = document.createElement('span');
    volVal.textContent = `${Math.round(appState.videoSettings.volume * 100)}%`;
    volLabel.append(volName, volVal);

    const volRange = document.createElement('input');
    volRange.type = 'range';
    volRange.min = '0';
    volRange.max = '1';
    volRange.step = '0.02';
    volRange.value = String(appState.videoSettings.volume);
    volRange.addEventListener('input', async () => {
      const v = Number(volRange.value);
      appState.videoSettings.volume = v;
      if (v > 0 && appState.videoSettings.muted) {
        appState.videoSettings.muted = false;
      }
      volVal.textContent = `${Math.round(v * 100)}%`;
      videoStage.applySettings({ volume: v, muted: appState.videoSettings.muted });
      await setSetting('videoSettings', appState.videoSettings);
    });
    volCol.append(volLabel, volRange);
    card.appendChild(volCol);

    // Playback speed
    const rateRow = document.createElement('div');
    rateRow.className = 'setting-row';
    const rateLabel = document.createElement('label');
    rateLabel.textContent = t('videoRate');
    const rateSelect = document.createElement('select');
    rateSelect.className = 'control-select';
    for (const r of [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]) {
      const opt = document.createElement('option');
      opt.value = String(r);
      opt.textContent = `${r}×`;
      if (Math.abs(appState.videoSettings.playbackRate - r) < 0.01) opt.selected = true;
      rateSelect.appendChild(opt);
    }
    rateSelect.addEventListener('change', async () => {
      appState.videoSettings.playbackRate = Number(rateSelect.value);
      videoStage.applySettings({ playbackRate: appState.videoSettings.playbackRate });
      await setSetting('videoSettings', appState.videoSettings);
      scheduleSearchSettingsSync(true);
    });
    rateRow.append(rateLabel, rateSelect);
    card.appendChild(rateRow);

    // Fit mode
    const fitRow = document.createElement('div');
    fitRow.className = 'setting-row';
    const fitLabel = document.createElement('label');
    fitLabel.textContent = t('videoFit');
    const fitSelect = document.createElement('select');
    fitSelect.className = 'control-select';
    for (const [val, lbl] of [
      ['cover', t('videoFitCover')],
      ['contain', t('videoFitContain')]
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      if (appState.videoSettings.fitMode === val) opt.selected = true;
      fitSelect.appendChild(opt);
    }
    fitSelect.addEventListener('change', async () => {
      appState.videoSettings.fitMode = fitSelect.value;
      videoStage.applySettings({ fitMode: fitSelect.value });
      await setSetting('videoSettings', appState.videoSettings);
      scheduleSearchSettingsSync(true);
    });
    fitRow.append(fitLabel, fitSelect);
    card.appendChild(fitRow);

    // Auto-pause on hidden tab
    card.appendChild(
      makeCheckboxRow(
        t('videoAutoPause'),
        appState.videoSettings.autoPauseOnHidden,
        async (checked) => {
          appState.videoSettings.autoPauseOnHidden = checked;
          await videoStage.setAutoPauseOnHidden(checked);
          await setSetting('videoSettings', appState.videoSettings);
          scheduleSearchSettingsSync(true);
        }
      )
    );
  } else if (wp.type === 'scene') {
    const sc = appState.sceneSettings;

    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';
    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'btn btn-sm';
    pauseBtn.textContent = sceneStage.manualPaused ? t('btnResume') : t('btnPause');
    pauseBtn.addEventListener('click', () => {
      sceneStage.setManualPaused(!sceneStage.manualPaused);
      pauseBtn.textContent = sceneStage.manualPaused ? t('btnResume') : t('btnPause');
    });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'btn btn-sm';
    muteBtn.textContent = sc.soundMuted ? t('videoMuted') : t('videoSoundOn');
    muteBtn.addEventListener('click', async () => {
      const nextMuted = !appState.sceneSettings.soundMuted;
      await updateSceneSetting({ soundMuted: nextMuted });
      muteBtn.textContent = nextMuted ? t('videoMuted') : t('videoSoundOn');
    });

    btnRow.append(pauseBtn, muteBtn);
    card.appendChild(btnRow);

    const volCol = document.createElement('div');
    volCol.className = 'setting-col';
    const volLabel = document.createElement('label');
    const volName = document.createElement('span');
    volName.textContent = t('sceneSoundVolume');
    const volVal = document.createElement('span');
    volVal.textContent = `${Math.round((sc.soundVolume ?? 0.5) * 100)}%`;
    volLabel.append(volName, volVal);

    const volRange = document.createElement('input');
    volRange.type = 'range';
    volRange.min = '0';
    volRange.max = '1';
    volRange.step = '0.02';
    volRange.value = String(sc.soundVolume ?? 0.5);
    volRange.addEventListener('input', async () => {
      const v = Number(volRange.value);
      const patch = { soundVolume: v };
      if (v > 0 && appState.sceneSettings.soundMuted) {
        patch.soundMuted = false;
        muteBtn.textContent = t('videoSoundOn');
      }
      volVal.textContent = `${Math.round(v * 100)}%`;
      await updateSceneSetting(patch);
    });
    volCol.append(volLabel, volRange);
    card.appendChild(volCol);

    card.appendChild(
      makeCheckboxRow(
        t('sceneParallax'),
        sc.parallaxEnabled,
        (checked) => updateSceneSetting({ parallaxEnabled: checked })
      )
    );
    card.appendChild(
      makeCheckboxRow(
        t('sceneBakeCache'),
        sc.bakeCache !== false,
        (checked) => updateSceneSetting({ bakeCache: checked })
      )
    );

    const qualityOpts = [
      ['high', t('sceneQualHigh')],
      ['medium', t('sceneQualMedium')],
      ['low', t('sceneQualLow')],
      ['off', t('sceneQualOff')]
    ];

    card.appendChild(
      makeSelectRow(
        t('sceneFit'),
        [
          ['cover', t('videoFitCover')],
          ['contain', t('videoFitContain')],
          ['stretch', t('sceneFitStretch')]
        ],
        sc.fitMode || 'cover',
        (val) => updateSceneSetting({ fitMode: val })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('sceneFps'),
        [
          ['30', '30 FPS'],
          ['60', '60 FPS'],
          ['120', '120 FPS']
        ],
        sc.fpsLimit || 60,
        (val) => updateSceneSetting({ fpsLimit: Number(val) || 60 })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('sceneParticlesQuality'),
        qualityOpts,
        sc.particlesQuality || (sc.particlesEnabled === false ? 'off' : 'high'),
        (val) => updateSceneSetting({ particlesQuality: val })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('scenePostProcessing'),
        qualityOpts,
        sc.postProcessing || 'high',
        (val) => updateSceneSetting({ postProcessing: val })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('sceneAA'),
        [
          ['off', t('sceneAaOff')],
          ['fxaa', t('sceneAaFxaa')],
          ['msaa2', t('sceneAaMsaa2')],
          ['msaa4', t('sceneAaMsaa4')]
        ],
        sc.antiAliasing || 'off',
        (val) => updateSceneSetting({ antiAliasing: val })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('sceneRenderScale'),
        [
          ['0', t('sceneRenderAuto')],
          ['1', '100% (1.0x)'],
          ['0.75', '75% (0.75x)'],
          ['0.5', '50% (0.5x)']
        ],
        sc.renderScale ?? 0,
        (val) => updateSceneSetting({ renderScale: Number(val) || 0 })
      )
    );
    card.appendChild(
      makeSelectRow(
        t('hiddenBehavior'),
        [
          ['pause', t('hiddenPause')],
          ['unload', t('hiddenUnload')],
          ['keep', t('hiddenKeep')]
        ],
        sc.hiddenBehavior || 'pause',
        (val) => updateSceneSetting({ hiddenBehavior: val })
      )
    );

    appendAudioVisualizerControls(card, wp);

    const hint = document.createElement('div');
    hint.className = 'scene-alert';
    hint.textContent = t('sceneAlert');
    card.appendChild(hint);

    const boundKeys = sceneStage.getBoundPropertyKeys(wp.propertiesSchema || null);
    if (boundKeys.size > 0 && wp.propertiesSchema) {
      card.appendChild(buildWePropertiesControls(wp, boundKeys));
    }
  }

  contextualSettings.appendChild(card);
}

function appendAudioVisualizerControls(card, wp) {
  const audioRow = document.createElement('div');
  audioRow.className = 'setting-row';
  const audioLbl = document.createElement('label');
  audioLbl.textContent = t('audioVisualizer');
  const audioSel = document.createElement('select');
  audioSel.className = 'control-select';
  for (const [val, lbl] of [
    ['off', t('audioOff')],
    ['demo', t('audioDemo')],
    ['mic', t('audioMic')]
  ]) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = lbl;
    if ((appState.webSettings.audioSource || 'off') === val) opt.selected = true;
    audioSel.appendChild(opt);
  }
  audioSel.addEventListener('change', async () => {
    appState.webSettings.audioSource = audioSel.value;
    await setSetting('webSettings', appState.webSettings);
    const res = await applyAudioSource(audioSel.value);
    if (res && !res.ok && res.error) {
      showStatus(t('audioErrSource', { msg: res.error }), 'warn');
    }
    renderContextualSettings();
  });
  audioRow.append(audioLbl, audioSel);
  card.appendChild(audioRow);

  if (appState.webSettings.audioSource === 'mic') {
    const devRow = document.createElement('div');
    devRow.className = 'setting-row';
    const devLbl = document.createElement('label');
    devLbl.textContent = t('audioDeviceLabel');
    const devSel = document.createElement('select');
    devSel.className = 'control-select';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = t('audioDeviceDefault');
    devSel.appendChild(defOpt);
    devSel.addEventListener('change', async () => {
      appState.webSettings.audioDeviceId = devSel.value;
      await setSetting('webSettings', appState.webSettings);
      const res = await applyAudioSource('mic');
      if (res && !res.ok && res.error) {
        showStatus(t('audioErrInput', { msg: res.error }), 'warn');
      }
    });
    devRow.append(devLbl, devSel);
    card.appendChild(devRow);

    audioEngine.listInputs().then((inputs) => {
      if (!devSel.isConnected) return;
      for (const item of inputs) {
        if (!item.deviceId) continue;
        const opt = document.createElement('option');
        opt.value = item.deviceId;
        opt.textContent = item.label;
        if (appState.webSettings.audioDeviceId === item.deviceId) opt.selected = true;
        devSel.appendChild(opt);
      }
    });
  }

  if (wp.type === 'scene' || wp.supportsAudio || webStage.hasAudioListener) {
    const audioHint = document.createElement('div');
    audioHint.className = 'setting-hint';
    audioHint.textContent =
      appState.webSettings.audioSource === 'mic'
        ? t('audioHintMic')
        : appState.webSettings.audioSource === 'demo'
        ? t('audioHintDemo')
        : t('audioHintOff');
    card.appendChild(audioHint);
  }
}

function makeCheckboxRow(text, initialChecked, onChange) {
  const row = document.createElement('div');
  row.className = 'setting-row';
  const label = document.createElement('label');
  label.textContent = text;
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = Boolean(initialChecked);
  input.addEventListener('change', () => onChange(input.checked));
  row.append(label, input);
  return row;
}

function coercePropVal(def, rawVal) {
  if (def.type === 'bool') {
    if (typeof rawVal === 'string') return rawVal.trim().toLowerCase() === 'true';
    return Boolean(rawVal);
  }
  if (def.type === 'slider') {
    const n = Number(rawVal);
    return Number.isFinite(n) ? n : Number(def.min ?? 0);
  }
  return rawVal;
}

function buildWePropertiesControls(wp, allowedKeys = null) {
  const frag = document.createDocumentFragment();
  const entries = Object.entries(wp.propertiesSchema || {})
    .filter(([key, def]) => {
      if (!def || typeof def !== 'object' || !def.type) return false;
      if (allowedKeys && !allowedKeys.has(key)) return false;
      if (typeof def.text === 'string' && /<[a-z!/]/i.test(def.text)) return false;
      return true;
    })
    .sort((a, b) => (a[1].order || 0) - (b[1].order || 0))
    .slice(0, 120);

  for (const [key, def] of entries) {
    const rawCurrent =
      wp.userProperties && key in wp.userProperties ? wp.userProperties[key] : def.value;
    const currentVal = coercePropVal(def, rawCurrent);
    const rawLabelText = (def.text && !def.text.startsWith('ui_')) ? def.text : key;
    const labelText = translatePresetProp(wp, key, rawLabelText);

    const commitProp = async (val) => {
      wp.userProperties = { ...(wp.userProperties || {}), [key]: val };
      if (wp.type === 'scene') {
        sceneStage.updateProperties({ [key]: val });
      } else {
        webStage.updateProperties({ [key]: val });
      }
      await updateWallpaper(wp.id, { userProperties: wp.userProperties });
      scheduleSearchSettingsSync();
      if (def.type === 'color') {
        scheduleThemeSync();
      }
    };

    if (def.type === 'bool') {
      frag.appendChild(makeCheckboxRow(labelText, Boolean(currentVal), commitProp));
    } else if (def.type === 'color') {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = weColorToHex(currentVal);
      picker.addEventListener('input', () => commitProp(hexToWeColor(picker.value)));
      row.append(lbl, picker);
      frag.appendChild(row);
    } else if (def.type === 'slider') {
      const col = document.createElement('div');
      col.className = 'setting-col';
      const lbl = document.createElement('label');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = labelText;
      const valSpan = document.createElement('span');
      valSpan.textContent = String(currentVal);
      lbl.append(nameSpan, valSpan);

      const range = document.createElement('input');
      range.type = 'range';
      range.min = String(def.min ?? 0);
      range.max = String(def.max ?? 100);
      const step = def.precision ? Math.pow(10, -def.precision) : (Number(def.max) <= 5 ? 0.1 : 1);
      range.step = String(step);
      range.value = String(currentVal ?? 0);
      range.addEventListener('input', () => {
        const num = Number(range.value);
        valSpan.textContent = String(num);
        commitProp(num);
      });
      col.append(lbl, range);
      frag.appendChild(col);
    } else if (def.type === 'combo' && Array.isArray(def.options)) {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      const sel = document.createElement('select');
      sel.className = 'control-select';
      for (const optDef of def.options) {
        const opt = document.createElement('option');
        opt.value = String(optDef.value);
        opt.textContent = optDef.label || String(optDef.value);
        if (String(currentVal) === String(optDef.value)) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        const matched = def.options.find((o) => String(o.value) === sel.value);
        commitProp(matched ? matched.value : sel.value);
      });
      row.append(lbl, sel);
      frag.appendChild(row);
    } else if (def.type === 'text' && !String(labelText).includes('<')) {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      const txtInput = document.createElement('input');
      txtInput.type = 'text';
      txtInput.className = 'control-input';
      txtInput.value = String(currentVal ?? '');
      txtInput.addEventListener('change', () => commitProp(txtInput.value));
      row.append(lbl, txtInput);
      frag.appendChild(row);
    } else if (def.type === 'file') {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      const fileBtn = document.createElement('button');
      fileBtn.type = 'button';
      fileBtn.className = 'btn btn-sm';
      fileBtn.textContent = currentVal ? t('fileSelected') : t('chooseFile');
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/*,*/*';
      fileInput.hidden = true;
      fileBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            fileBtn.textContent = f.name.slice(0, 18);
            commitProp(reader.result);
          }
        };
        reader.readAsDataURL(f);
      });
      row.append(lbl, fileBtn, fileInput);
      frag.appendChild(row);
    }
  }

  return frag;
}

function sortWallpapers(list, mode) {
  const arr = list.slice();
  const byTitle = (a, b) => String(a.title || '').localeCompare(String(b.title || ''));
  const byNewest = (a, b) => {
    const ta = Number(b.importedAt || b.createdAt || 0) - Number(a.importedAt || a.createdAt || 0);
    return ta !== 0 ? ta : byTitle(a, b);
  };
  if (mode === 'title') return arr.sort(byTitle);
  if (mode === 'type') {
    return arr.sort((a, b) => String(a.type || '').localeCompare(String(b.type || '')) || byTitle(a, b));
  }
  if (mode === 'newest') return arr.sort(byNewest);
  return arr.sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || byNewest(a, b));
}

function filterWallpapersByMode(list, mode, queryText = '') {
  const q = String(queryText || '').trim().toLowerCase();
  return list.filter((wp) => {
    if (mode === 'fav') {
      if (!wp.favorite) return false;
    } else if (mode !== 'all' && wp.type !== mode) {
      return false;
    }
    if (!q) return true;
    const inTitle = (wp.title || '').toLowerCase().includes(q);
    const inTags = (wp.tags || []).some((tg) => String(tg).toLowerCase().includes(q));
    return inTitle || inTags;
  });
}

async function renderLibrary() {
  thumbUrlPool.revokeAll();
  libraryGrid.replaceChildren();

  const filtered = sortWallpapers(
    filterWallpapersByMode(appState.wallpapers, appState.filterMode, appState.searchQuery),
    appState.sortMode
  );

  const webTotal = appState.wallpapers.filter((w) => w.type === 'web').length;
  const videoTotal = appState.wallpapers.filter((w) => w.type === 'video').length;
  const sceneTotal = appState.wallpapers.filter((w) => w.type === 'scene').length;
  drawerUi.setSectionBadge('library', String(appState.wallpapers.length));
  libraryCount.textContent = t('libraryCount', {
    shown: filtered.length,
    total: appState.wallpapers.length,
    web: webTotal,
    video: videoTotal,
    scene: sceneTotal
  });

  const hasUserWallpapers = appState.wallpapers.some((w) => !w.isBuiltIn);
  if (btnClearLibrary) {
    btnClearLibrary.classList.toggle('hidden', !hasUserWallpapers);
    if (!hasUserWallpapers) resetClearConfirmState();
  }

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'wp-empty';
    empty.textContent = appState.wallpapers.length === 0 ? t('libraryEmpty') : t('libraryNoMatch');
    libraryGrid.appendChild(empty);
    return;
  }

  for (const wp of filtered) {
    const card = document.createElement('div');
    card.className = 'wp-card' + (wp.id === appState.activeId ? ' active' : '');
    card.dataset.id = wp.id;

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'wp-thumb-wrap';

    if (wp.previewPath) {
      const img = document.createElement('img');
      img.className = 'wp-thumb';
      img.alt = wp.title;
      thumbWrap.appendChild(img);
      getAsset(wp.id, wp.previewPath)
        .then((asset) => {
          if (asset && img.isConnected) {
            img.src = thumbUrlPool.create(asset.blob);
          }
        })
        .catch(() => {});
    } else {
      const ph = document.createElement('div');
      ph.className = 'wp-thumb-placeholder';
      ph.textContent = wp.type === 'web' ? '🌐' : wp.type === 'scene' ? '✨' : '🎬';
      thumbWrap.appendChild(ph);
    }

    const badge = document.createElement('span');
    badge.className = `wp-badge ${wp.type}`;
    badge.textContent = wp.type === 'scene' ? 'SCENE ⚠' : wp.type;
    if (wp.type === 'scene') {
      badge.title = t('sceneBadgeTitle');
    }
    thumbWrap.appendChild(badge);

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'wp-fav' + (wp.favorite ? ' active' : '') + (wp.isBuiltIn ? ' built-in-pos' : '');
    favBtn.title = wp.favorite ? t('favRemoveTitle') : t('favAddTitle');
    favBtn.textContent = wp.favorite ? '★' : '☆';
    favBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      wp.favorite = !wp.favorite;
      await updateWallpaper(wp.id, { favorite: wp.favorite });
      await renderLibrary();
    });
    thumbWrap.appendChild(favBtn);

    if (!wp.isBuiltIn) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'wp-delete';
      delBtn.title = t('deleteWallpaperTitle');
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await handleDeleteWallpaper(wp.id);
      });
      thumbWrap.appendChild(delBtn);
    }

    const info = document.createElement('div');
    info.className = 'wp-info';
    const title = document.createElement('div');
    title.className = 'wp-title';
    title.textContent = wp.title;
    title.title = wp.title;
    info.appendChild(title);

    if (wp.type === 'scene') {
      const subwarn = document.createElement('div');
      subwarn.className = 'wp-subwarn';
      subwarn.textContent = t('sceneSubwarn');
      subwarn.title = t('sceneSubwarnTitle');
      info.appendChild(subwarn);
    }

    if (Array.isArray(wp.tags) && wp.tags.length > 0) {
      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'wp-tags';
      for (const rawTag of wp.tags.slice(0, 3)) {
        const tag = String(rawTag || '').trim();
        if (!tag) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'wp-tag-chip';
        chip.textContent = `#${tag}`;
        chip.title = t('tagFilterTitle', { tag });
        chip.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (searchInput) searchInput.value = tag;
          appState.searchQuery = tag;
          renderLibrary();
        });
        tagsWrap.appendChild(chip);
      }
      if (tagsWrap.childElementCount > 0) info.appendChild(tagsWrap);
    }

    card.append(thumbWrap, info);
    card.addEventListener('click', () => activateWallpaper(wp.id));
    libraryGrid.appendChild(card);
  }
}

const SEARCH_ORIGINS = [
  '*://ya.ru/*',
  '*://*.ya.ru/*',
  '*://yandex.ru/*',
  '*://*.yandex.ru/*',
  '*://yandex.com/*',
  '*://*.yandex.com/*',
  '*://*.google.com/*',
  '*://*.google.ru/*',
  '*://*.bing.com/*',
  '*://duckduckgo.com/*',
  '*://*.duckduckgo.com/*'
];

let themeSyncTimer = null;
let searchSyncTimer = null;
let lastThemeStatusText = '';

function scheduleSearchSettingsSync(immediate = false) {
  clearTimeout(searchSyncTimer);
  if (immediate) {
    syncSearchWallpaperStorage(getActiveWallpaper()).catch(() => {});
    return;
  }
  searchSyncTimer = setTimeout(() => {
    syncSearchWallpaperStorage(getActiveWallpaper()).catch(() => {});
  }, 80);
}

function scheduleThemeSync() {
  clearTimeout(themeSyncTimer);
  themeSyncTimer = setTimeout(async () => {
    try {
      await setSetting('chromeThemeSettings', appState.chromeThemeSettings);
      await syncThemeAndSearch(getActiveWallpaper());
    } catch (err) {
      console.warn('[WallEngine] Theme sync error:', err);
      lastThemeStatusText = t('chromeError', { msg: err?.message || err });
      updateThemeStatusEl();
    }
  }, 80);
}

function updateThemeStatusEl() {
  const el = document.getElementById('theme-status-line');
  if (el) el.textContent = lastThemeStatusText;
}

async function syncSearchWallpaperStorage(wp, palette = null) {
  if (typeof browser === 'undefined' || !browser.storage?.local) return;
  await browser.storage.local.set({
    searchWallpaperConfig: {
      enabled: Boolean(appState.searchSettings.enabled),
      dimOpacity: Number(appState.searchSettings.dimOpacity) || 0.68,
      activeWallpaperId: wp?.id || appState.activeId || null,
      palette: palette || appState.lastPalette || null,
      videoSettings: { ...appState.videoSettings },
      sceneSettings: { ...appState.sceneSettings },
      webSettings: { ...appState.webSettings },
      updatedAt: Date.now()
    }
  });
}

async function syncThemeAndSearch(wp) {
  const res = await syncBrowserChromeTheme(wp, appState.chromeThemeSettings);
  if (res?.superseded) return;

  if (res?.palette) {
    appState.lastPalette = res.palette;
    drawerUi.setDynamicWallpaperAccent(res.palette.primaryHex || '');
  }
  if (!appState.chromeThemeSettings.enabled) {
    lastThemeStatusText = t('chromeRestored');
  } else if (res?.applied) {
    const modeMap = {
      'adaptive-frame': t('chromeModeNameAdaptive'),
      'aurora-apng': t('chromeModeNameAurora'),
      'video-apng': t('chromeModeNameVideo')
    };
    const modeLabel = modeMap[res.mode] || res.mode;
    const areaLabel = res.windowBg ? t('chromeAreaWindow') : t('chromeAreaToolbar');
    lastThemeStatusText = t('chromeApplied', { mode: modeLabel, area: areaLabel });
  } else if (!res?.supported) {
    lastThemeStatusText = t('chromeUnsupported');
  }
  updateThemeStatusEl();
  await syncSearchWallpaperStorage(wp, res?.palette);
}

async function hasSearchHostPermission() {
  if (typeof browser === 'undefined' || !browser.permissions?.contains) return false;
  try {
    return await browser.permissions.contains({ origins: SEARCH_ORIGINS });
  } catch (_) {
    return false;
  }
}

async function requestSearchHostPermission() {
  if (typeof browser === 'undefined' || !browser.permissions?.request) return false;
  const granted = await browser.permissions.request({ origins: SEARCH_ORIGINS });
  if (granted) {
    browser.runtime?.sendMessage({ type: 'we:sync-content-scripts' }).catch(() => {});
  }
  if (granted && browser.tabs?.query && browser.scripting?.executeScript) {
    try {
      const tabs = await browser.tabs.query({ url: SEARCH_ORIGINS });
      for (const tab of tabs) {
        if (tab.id != null) {
          browser.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['src/search-overlay.js']
          }).catch(() => {});
        }
      }
    } catch (_) {}
  }
  return granted;
}

let latestMediaState = {
  properties: null,
  thumbnail: null,
  playback: null,
  timeline: null
};
let demoTrackTimer = null;
let demoTrackState = {
  active: false,
  paused: false,
  pos: 18,
  duration: 215,
  props: null,
  coverUrl: ''
};
let latestBrowserMedia = null;
let lastComputedThumbSrc = '';
let lastComputedThumbObj = null;

let lastSceneTrackSig = '';
let sceneTrackCounter = 0;

function syncSceneMediaFromLatest() {
  const props = latestMediaState.properties;
  const playback = latestMediaState.playback;
  const thumb = latestMediaState.thumbnail;
  const tl = latestMediaState.timeline;
  const hasMedia = Boolean(props?.title) && Number(playback?.state ?? 0) !== 0;
  if (!hasMedia) {
    lastSceneTrackSig = '';
    sceneStage.setMediaState({ hasMedia: false });
    return;
  }
  const sig = `${props.title || ''}\n${props.artist || ''}`;
  if (sig !== lastSceneTrackSig) {
    lastSceneTrackSig = sig;
    sceneTrackCounter++;
  }
  sceneStage.setMediaState({
    hasMedia: true,
    state: Number(playback?.state ?? 1),
    title: props.title || '',
    artist: props.artist || '',
    album: props.albumTitle || '',
    albumArtist: props.albumArtist || props.artist || '',
    position: Number(tl?.position) || 0,
    duration: Number(tl?.duration) || 0,
    thumbnail: thumb?.thumbnail || '',
    primaryColor: thumb?.primaryColor,
    secondaryColor: thumb?.secondaryColor,
    tertiaryColor: thumb?.tertiaryColor,
    textColor: thumb?.textColor,
    highContrastColor: thumb?.highContrastColor,
    trackIndex: sceneTrackCounter
  });
}

sceneStage.setMediaControls({
  playPause: () => handleWidgetMediaControl('toggle', null, demoTrackState.active ? buildDemoWidgetSnap() : latestBrowserMedia),
  play: () => {
    const snap = demoTrackState.active ? buildDemoWidgetSnap() : latestBrowserMedia;
    if (snap && Number(snap.state) !== 1) handleWidgetMediaControl('toggle', null, snap);
  },
  pause: () => {
    const snap = demoTrackState.active ? buildDemoWidgetSnap() : latestBrowserMedia;
    if (snap && Number(snap.state) === 1) handleWidgetMediaControl('toggle', null, snap);
  },
  skipNext: () => handleWidgetMediaControl('next', null, demoTrackState.active ? buildDemoWidgetSnap() : latestBrowserMedia),
  skipPrevious: () => handleWidgetMediaControl('prev', null, demoTrackState.active ? buildDemoWidgetSnap() : latestBrowserMedia)
});

async function applyBrowserMediaSnapshot(snap) {
  latestBrowserMedia = snap && snap.title ? { ...snap } : null;
  if (demoTrackState.active) return;

  widgetsController.setMediaState(latestBrowserMedia);

  if (!latestBrowserMedia) {
    if (latestMediaState.playback?.state !== 0) {
      const stopped = { state: 0 };
      latestMediaState.playback = stopped;
      webStage.sendMediaPlayback(stopped);
    }
    syncSceneMediaFromLatest();
    return;
  }

  const nextProps = {
    title: latestBrowserMedia.title || '',
    artist: latestBrowserMedia.artist || '',
    subTitle: latestBrowserMedia.site || '',
    albumTitle: latestBrowserMedia.albumTitle || '',
    albumArtist: latestBrowserMedia.artist || '',
    genres: '',
    contentType: 'music'
  };

  if (latestBrowserMedia.thumbnail) {
    if (latestBrowserMedia.thumbnail !== lastComputedThumbSrc) {
      lastComputedThumbSrc = latestBrowserMedia.thumbnail;
      lastComputedThumbObj = await computeMediaThumbnailColors(latestBrowserMedia.thumbnail);
    }
  } else {
    lastComputedThumbSrc = '';
    lastComputedThumbObj = null;
  }

  const nextPlayback = { state: Number(latestBrowserMedia.state ?? 0) };
  const nextTimeline = {
    position: Number(latestBrowserMedia.position) || 0,
    duration: Number(latestBrowserMedia.duration) || 0
  };

  const propsChanged = JSON.stringify(nextProps) !== JSON.stringify(latestMediaState.properties);
  const playbackChanged = JSON.stringify(nextPlayback) !== JSON.stringify(latestMediaState.playback);

  latestMediaState = {
    properties: nextProps,
    thumbnail: lastComputedThumbObj,
    playback: nextPlayback,
    timeline: nextTimeline
  };

  if (propsChanged) webStage.sendMediaProperties(nextProps);
  if (lastComputedThumbObj) webStage.sendMediaThumbnail(lastComputedThumbObj);
  if (playbackChanged) webStage.sendMediaPlayback(nextPlayback);
  webStage.sendMediaTimeline(nextTimeline);
  syncSceneMediaFromLatest();
}

function buildDemoWidgetSnap() {
  if (!demoTrackState.active || !demoTrackState.props) return null;
  return {
    isDemo: true,
    title: demoTrackState.props.title,
    artist: demoTrackState.props.artist,
    albumTitle: demoTrackState.props.albumTitle,
    thumbnail: demoTrackState.coverUrl,
    state: demoTrackState.paused ? 2 : 1,
    position: demoTrackState.pos,
    duration: demoTrackState.duration,
    playbackRate: 1,
    updatedAt: Date.now()
  };
}

function handleWidgetMediaControl(action, value, snap) {
  if (snap?.isDemo || demoTrackState.active) {
    if (action === 'toggle') {
      demoTrackState.paused = !demoTrackState.paused;
      const playback = { state: demoTrackState.paused ? 2 : 1 };
      latestMediaState.playback = playback;
      webStage.sendMediaPlayback(playback);
      syncSceneMediaFromLatest();
      widgetsController.setMediaState(buildDemoWidgetSnap());
    } else if (action === 'seek') {
      demoTrackState.pos = Math.max(0, Math.min(demoTrackState.duration, Number(value) || 0));
      const tl = { position: demoTrackState.pos, duration: demoTrackState.duration };
      latestMediaState.timeline = tl;
      webStage.sendMediaTimeline(tl);
      syncSceneMediaFromLatest();
      widgetsController.setMediaState(buildDemoWidgetSnap());
    }
    return;
  }

  if (snap?.sourceTabId != null && typeof browser !== 'undefined' && browser.runtime?.sendMessage) {
    browser.runtime.sendMessage({
      type: 'we:media-control',
      tabId: snap.sourceTabId,
      windowId: snap.sourceWindowId ?? null,
      action,
      value
    }).catch(() => {});
  }
}

function initLiveBrowserMediaBridge() {
  if (typeof browser === 'undefined' || !browser.runtime) return;

  try {
    const port = browser.runtime.connect({ name: 'we-live-media' });
    port.onMessage.addListener((msg) => {
      if (msg?.type === 'we:media-update') {
        applyBrowserMediaSnapshot(msg.payload);
      }
    });
  } catch (_) {}

  if (browser.storage?.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.liveBrowserMedia) {
        applyBrowserMediaSnapshot(changes.liveBrowserMedia.newValue);
      }
    });
  }

  browser.runtime.sendMessage({ type: 'we:media-rescan' })
    .then((snap) => {
      if (snap) applyBrowserMediaSnapshot(snap);
    })
    .catch(() => {});
}

function computeMediaThumbnailColors(dataUrl) {
  return new Promise((resolve) => {
    const fallback = {
      thumbnail: dataUrl || '',
      primaryColor: '#38bdf8',
      secondaryColor: '#818cf8',
      tertiaryColor: '#1e293b',
      textColor: '#f8fafc',
      highContrastColor: '#ffffff'
    };
    if (!dataUrl) {
      resolve(fallback);
      return;
    }

    const img = new Image();
    img.onload = () => {
      try {
        const w = 32;
        const h = 32;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let n = 0;
        let bestSat = -1;
        let bestRgb = [56, 189, 248];
        let secRgb = [129, 140, 248];

        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 32) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          rSum += r;
          gSum += g;
          bSum += b;
          n++;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (sat > bestSat) {
            secRgb = bestRgb;
            bestSat = sat;
            bestRgb = [r, g, b];
          }
        }

        const toHex = ([r, g, b]) =>
          '#' +
          [r, g, b]
            .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
            .join('');

        const avg = n > 0 ? [rSum / n, gSum / n, bSum / n] : [30, 41, 59];
        const luma = 0.299 * avg[0] + 0.587 * avg[1] + 0.114 * avg[2];

        resolve({
          thumbnail: dataUrl,
          primaryColor: toHex(bestRgb),
          secondaryColor: toHex(secRgb),
          tertiaryColor: toHex(avg),
          textColor: luma > 165 ? '#0f172a' : '#f8fafc',
          highContrastColor: luma > 165 ? '#000000' : '#ffffff'
        });
      } catch (_) {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = dataUrl;
  });
}

function replayLatestMediaToStage() {
  if (latestMediaState.properties) webStage.sendMediaProperties(latestMediaState.properties);
  if (latestMediaState.thumbnail) webStage.sendMediaThumbnail(latestMediaState.thumbnail);
  if (latestMediaState.playback) webStage.sendMediaPlayback(latestMediaState.playback);
  if (latestMediaState.timeline) webStage.sendMediaTimeline(latestMediaState.timeline);
  syncSceneMediaFromLatest();
}

function createDemoCoverDataUrl() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 256, 256);
  g.addColorStop(0, '#0ea5e9');
  g.addColorStop(0.5, '#6366f1');
  g.addColorStop(1, '#ec4899');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.arc(128, 128, 72, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 48px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('♫', 128, 130);
  return c.toDataURL('image/png');
}

function stopDemoTrack(sendStop = true) {
  if (demoTrackTimer !== null) {
    clearInterval(demoTrackTimer);
    demoTrackTimer = null;
  }
  demoTrackState.active = false;
  demoTrackState.paused = false;
  if (sendStop) {
    const stopped = { state: 0 };
    latestMediaState.playback = stopped;
    webStage.sendMediaPlayback(stopped);
    syncSceneMediaFromLatest();
    widgetsController.setMediaState(latestBrowserMedia);
    drawerUi.setSectionBadge('mediaSync', '');
  }
}

async function startDemoTrack() {
  stopDemoTrack(false);
  const coverUrl = createDemoCoverDataUrl();
  const props = {
    title: 'Neon Horizon (Demo Track)',
    artist: 'WallEngine Synth',
    subTitle: 'Yandex Browser Live Audio',
    albumTitle: 'Night Drive OST',
    albumArtist: 'WallEngine Synth',
    genres: 'Synthwave, Electronic',
    contentType: 'music'
  };
  const thumb = await computeMediaThumbnailColors(coverUrl);
  drawerUi.setSectionBadge('mediaSync', 'LIVE');
  const playback = { state: 1 };
  const duration = 215;

  demoTrackState = {
    active: true,
    paused: false,
    pos: 18,
    duration,
    props,
    coverUrl
  };

  latestMediaState = {
    properties: props,
    thumbnail: thumb,
    playback,
    timeline: { position: demoTrackState.pos, duration }
  };

  replayLatestMediaToStage();
  widgetsController.setMediaState(buildDemoWidgetSnap());
  showStatus(t('demoTrackStarted'));

  demoTrackTimer = setInterval(() => {
    if (document.visibilityState === 'hidden' || demoTrackState.paused) return;
    demoTrackState.pos = (demoTrackState.pos + 1) % demoTrackState.duration;
    const tl = { position: demoTrackState.pos, duration: demoTrackState.duration };
    latestMediaState.timeline = tl;
    webStage.sendMediaTimeline(tl);
    syncSceneMediaFromLatest();
  }, 1000);
}

async function applyAudioSource(source) {
  const wp = getActiveWallpaper();
  const isAudioStage = wp?.type === 'web' || wp?.type === 'scene';
  const isVisibleStage = isAudioStage && document.visibilityState === 'visible';
  audioEngine.setPaused(!isVisibleStage);
  if (!isAudioStage) {
    return audioEngine.setMode('off');
  }
  const wantsAudio = wp.type === 'scene' || Boolean(wp.supportsAudio || webStage.hasAudioListener);
  if (source !== 'mic' && !wantsAudio) {
    return audioEngine.setMode('off');
  }
  return audioEngine.setMode(source || 'off', appState.webSettings.audioDeviceId || '');
}

function renderMediaSyncSettings() {
  if (!mediaSyncSection) return;
  mediaSyncSection.replaceChildren();

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = t('mediaSyncTitle');
  mediaSyncSection.appendChild(heading);

  const card = document.createElement('div');
  card.className = 'settings-card';

  const btnRow = document.createElement('div');
  btnRow.className = 'btn-row';
  const demoBtn = document.createElement('button');
  demoBtn.type = 'button';
  demoBtn.className = 'btn btn-sm';
  demoBtn.textContent = t('mediaSyncStart');
  demoBtn.addEventListener('click', () => startDemoTrack());

  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'btn btn-sm';
  stopBtn.textContent = t('mediaSyncStop');
  stopBtn.addEventListener('click', () => stopDemoTrack(true));

  btnRow.append(demoBtn, stopBtn);
  card.appendChild(btnRow);

  const hint = document.createElement('div');
  hint.className = 'setting-hint';
  hint.textContent = t('mediaSyncHint');
  card.appendChild(hint);

  mediaSyncSection.appendChild(card);
}

function renderChromeThemeSettings() {
  if (!chromeThemeSection) return;
  drawerUi.setSectionVisible('chromeTheme', true);
  chromeThemeSection.replaceChildren();

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = t('chromeThemeTitle');
  chromeThemeSection.appendChild(heading);

  const card = document.createElement('div');
  card.className = 'settings-card';

  const enabled = appState.replaceYandexNewTab !== false;
  drawerUi.setSectionBadge('chromeTheme', enabled ? 'ON' : '');

  card.appendChild(
    makeCheckboxRow(t('chromeThemeEnable'), enabled, async (checked) => {
      appState.replaceYandexNewTab = checked;
      if (typeof browser !== 'undefined' && browser.storage?.local) {
        await browser.storage.local.set({ replaceYandexNewTab: checked });
      }
      await setSetting('replaceYandexNewTab', checked);
      renderChromeThemeSettings();
    })
  );

  const hint = document.createElement('div');
  hint.className = 'setting-hint';
  hint.textContent = t('chromeDefaultStatus');
  card.appendChild(hint);

  chromeThemeSection.appendChild(card);
}

async function syncAdblockStorage(cfg) {
  if (typeof browser === 'undefined' || !browser.storage?.local) return;
  await browser.storage.local.set({
    searchAdblockConfig: {
      hideSearchAds: cfg.hideSearchAds !== false,
      blockNetworkAds: cfg.blockNetworkAds !== false,
      showBadge: cfg.showBadge !== false,
      updatedAt: Date.now()
    }
  });
}

function renderSearchThemeSettings() {
  if (!searchThemeSection) return;
  searchThemeSection.replaceChildren();
  const adCfg = appState.searchAdblockSettings || {
    hideSearchAds: true,
    blockNetworkAds: true,
    showBadge: true
  };
  const adActive = Boolean(adCfg.hideSearchAds || adCfg.blockNetworkAds);
  const badgeText = appState.searchSettings.enabled && adActive
    ? 'ON+AD'
    : appState.searchSettings.enabled
    ? 'ON'
    : adActive
    ? 'AD'
    : '';
  drawerUi.setSectionBadge('searchTheme', badgeText);

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = t('searchTitle');
  searchThemeSection.appendChild(heading);

  const card = document.createElement('div');
  card.className = 'settings-card';
  const cfg = appState.searchSettings;

  card.appendChild(
    makeCheckboxRow(t('searchEnable'), cfg.enabled, async (checked) => {
      cfg.enabled = checked;
      await setSetting('searchSettings', cfg);
      if (checked) {
        const hasPerm = await hasSearchHostPermission();
        if (!hasPerm) {
          await requestSearchHostPermission();
        }
      }
      renderSearchThemeSettings();
      await syncSearchWallpaperStorage(getActiveWallpaper());
    })
  );

  if (cfg.enabled) {
    const permRow = document.createElement('div');
    permRow.className = 'btn-row';
    const permStatus = document.createElement('div');
    permStatus.className = 'setting-hint';
    permStatus.textContent = t('searchChecking');
    card.append(permStatus, permRow);

    hasSearchHostPermission().then((granted) => {
      if (!permStatus.isConnected) return;
      if (granted) {
        permStatus.textContent = t('searchGranted');
      } else {
        permStatus.textContent = t('searchPrompt');
        const grantBtn = document.createElement('button');
        grantBtn.type = 'button';
        grantBtn.className = 'btn btn-primary btn-sm';
        grantBtn.textContent = t('searchGrantBtn');
        grantBtn.addEventListener('click', async () => {
          const ok = await requestSearchHostPermission();
          if (ok) {
            await syncSearchWallpaperStorage(getActiveWallpaper());
          }
          renderSearchThemeSettings();
        });
        permRow.appendChild(grantBtn);
      }
    });

    const dimCol = document.createElement('div');
    dimCol.className = 'setting-col';
    const dimLbl = document.createElement('label');
    const dimName = document.createElement('span');
    dimName.textContent = t('searchDim');
    const dimVal = document.createElement('span');
    dimVal.textContent = `${Math.round(cfg.dimOpacity * 100)}%`;
    dimLbl.append(dimName, dimVal);

    const dimRange = document.createElement('input');
    dimRange.type = 'range';
    dimRange.min = '0.35';
    dimRange.max = '0.92';
    dimRange.step = '0.02';
    dimRange.value = String(cfg.dimOpacity);
    dimRange.addEventListener('input', async () => {
      cfg.dimOpacity = Number(dimRange.value);
      dimVal.textContent = `${Math.round(cfg.dimOpacity * 100)}%`;
      await setSetting('searchSettings', cfg);
      await syncSearchWallpaperStorage(getActiveWallpaper());
    });
    dimCol.append(dimLbl, dimRange);
    card.appendChild(dimCol);

    const hint = document.createElement('div');
    hint.className = 'setting-hint';
    hint.textContent = t('searchHint');
    card.appendChild(hint);
  }

  searchThemeSection.appendChild(card);

  const adHeading = document.createElement('h2');
  adHeading.className = 'section-title';
  adHeading.textContent = t('adblockTitle');
  searchThemeSection.appendChild(adHeading);

  const adCard = document.createElement('div');
  adCard.className = 'settings-card';
  const commitAdCfg = async () => {
    appState.searchAdblockSettings = { ...adCfg };
    await setSetting('searchAdblockSettings', appState.searchAdblockSettings);
    await syncAdblockStorage(appState.searchAdblockSettings);
    renderSearchThemeSettings();
  };

  adCard.appendChild(
    makeCheckboxRow(t('adblockHideSearch'), adCfg.hideSearchAds !== false, async (checked) => {
      adCfg.hideSearchAds = checked;
      await commitAdCfg();
    })
  );
  adCard.appendChild(
    makeCheckboxRow(t('adblockNetwork'), adCfg.blockNetworkAds !== false, async (checked) => {
      adCfg.blockNetworkAds = checked;
      await commitAdCfg();
    })
  );
  adCard.appendChild(
    makeCheckboxRow(t('adblockBadge'), adCfg.showBadge !== false, async (checked) => {
      adCfg.showBadge = checked;
      await commitAdCfg();
    })
  );

  const adHint = document.createElement('div');
  adHint.className = 'setting-hint';
  adHint.textContent = t('adblockHint');
  adCard.appendChild(adHint);
  searchThemeSection.appendChild(adCard);
}

async function handleDeleteWallpaper(id) {
  await deleteWallpaper(id);
  appState.wallpapers = await getAllWallpapers();

  if (appState.activeId === id) {
    const next = appState.wallpapers[0] || null;
    if (next) {
      await activateWallpaper(next.id);
    } else {
      appState.activeId = null;
      webStage.destroy();
      videoStage.destroy();
      sceneStage.destroy();
      activeSubtitle.textContent = t('noActiveWallpaper');
      renderContextualSettings();
    }
  }
  await renderLibrary();
  await refreshStorageIndicator();
}

let clearConfirmTimer = null;
let clearConfirmPending = false;

function resetClearConfirmState() {
  clearTimeout(clearConfirmTimer);
  clearConfirmTimer = null;
  clearConfirmPending = false;
  if (btnClearLibrary) {
    btnClearLibrary.classList.remove('confirming');
    btnClearLibrary.textContent = t('btnClear');
  }
}

async function handleClearLibraryClick() {
  if (!clearConfirmPending) {
    clearConfirmPending = true;
    btnClearLibrary.classList.add('confirming');
    btnClearLibrary.textContent = t('btnClearConfirm');
    clearConfirmTimer = setTimeout(resetClearConfirmState, 4000);
    return;
  }

  resetClearConfirmState();
  const removed = await clearUserWallpapers();
  await ensureBuiltInPreset();
  appState.wallpapers = await getAllWallpapers();
  const activeStillExists = appState.wallpapers.some((w) => w.id === appState.activeId);
  if (!activeStillExists && appState.wallpapers[0]) {
    await activateWallpaper(appState.wallpapers[0].id);
  }
  await renderLibrary();
  await refreshStorageIndicator();
  showStatus(t('clearedSummary', { count: removed }), 'info');
}

async function handlePurgeOrphansClick() {
  const { removedCount, freedBytes } = await purgeOrphanAssets();
  await refreshStorageIndicator();
  if (removedCount > 0) {
    showStatus(t('purgedOrphans', { count: removedCount, size: formatStorageBytes(freedBytes) }), 'info');
  } else {
    showStatus(t('noOrphansFound'), 'info');
  }
}

async function handleImportedBatch(results, extraHint = '') {
  const allImported = [];
  const totalSkipped = { scene: 0, application: 0, preset: 0, other: 0 };

  for (const res of results) {
    allImported.push(...res.imported);
    totalSkipped.scene += res.skipped.scene || 0;
    totalSkipped.application += res.skipped.application || 0;
    totalSkipped.preset += res.skipped.preset || 0;
    totalSkipped.other += res.skipped.other || 0;
  }

  formatSkipReport(allImported, totalSkipped, extraHint);
  appState.wallpapers = await getAllWallpapers();

  if (allImported.length > 0) {
    const newest = allImported[0];
    if (appState.filterMode !== 'all' && appState.filterMode !== newest.type) {
      appState.filterMode = 'all';
      await setSetting('filterMode', 'all');
      syncFilterButtons();
    }
    await activateWallpaper(newest.id);
  }
  await renderLibrary();
  await refreshStorageIndicator();
}

function syncFilterButtons() {
  filterButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === appState.filterMode);
  });
}

async function collectEntryFiles(entry, out = []) {
  if (!entry) return out;
  if (entry.isFile) {
    const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
    if (file) {
      out.push({
        file,
        relPath: String(entry.fullPath || file.name).replace(/^\/+/, '')
      });
    }
    return out;
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const readBatch = () =>
      new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
    let batch = await readBatch();
    while (batch && batch.length > 0) {
      for (const child of batch) {
        await collectEntryFiles(child, out);
      }
      batch = await readBatch();
    }
  }
  return out;
}

function readDroppedEntries(dataTransfer) {
  const rawItems = Array.from(dataTransfer?.items || []);
  const entries = rawItems
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter(Boolean);
  const fallbackFiles = Array.from(dataTransfer?.files || []);

  if (!entries.length) {
    return Promise.resolve(fallbackFiles);
  }

  return (async () => {
    if (entries.some((e) => e.isDirectory)) {
      showStatus(t('importReadingFolder'));
    }
    const collected = [];
    for (const entry of entries) {
      await collectEntryFiles(entry, collected);
    }
    return collected.length ? collected : fallbackFiles;
  })();
}

async function processImportedFiles(itemsOrFiles) {
  const list = Array.from(itemsOrFiles || []);
  if (!list.length) {
    showStatus(t('selectOrDropZip'), 'warn');
    return;
  }
  try {
    const res = await importAnyFiles(list, (msg) => showStatus(msg));
    await handleImportedBatch([res]);
  } catch (err) {
    console.error('[WallEngine] File/archive import error:', err);
    showStatus(t('zipError', { msg: err.message }), 'error');
  }
}

function openDrawer() {
  drawer.classList.remove('hidden');
  renderContextualSettings();
}

function closeDrawer() {
  drawer.classList.add('hidden');
}

function getPlaylistPool() {
  const src = appState.playlistSettings?.source || 'all';
  if (src === 'fav') {
    return appState.wallpapers.filter((w) => Boolean(w.favorite));
  }
  if (src === 'filter') {
    return filterWallpapersByMode(appState.wallpapers, appState.filterMode, appState.searchQuery);
  }
  return appState.wallpapers;
}

function pickRandomWallpaperFromPool(pool, excludeId) {
  if (!Array.isArray(pool) || pool.length === 0) return null;
  const candidates = pool.length > 1 && excludeId ? pool.filter((w) => w.id !== excludeId) : pool;
  const list = candidates.length > 0 ? candidates : pool;
  return list[Math.floor(Math.random() * list.length)] || null;
}

let playlistIntervalId = null;

async function rotateWallpaper({ quiet = false } = {}) {
  const pool = getPlaylistPool();
  const next = pickRandomWallpaperFromPool(pool, appState.activeId);
  if (!next) {
    if (!quiet) showStatus(t('playlistEmptyPool'), 'warn');
    return;
  }
  appState.playlistSettings.lastRotatedAt = Date.now();
  await setSetting('playlistSettings', appState.playlistSettings);
  await activateWallpaper(next.id);
}

function syncPlaylistTimer() {
  if (playlistIntervalId !== null) {
    clearInterval(playlistIntervalId);
    playlistIntervalId = null;
  }
  const mins = Number(appState.playlistSettings?.mode);
  if (!Number.isFinite(mins) || mins <= 0) return;
  const intervalMs = mins * 60 * 1000;
  playlistIntervalId = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    const last = Number(appState.playlistSettings?.lastRotatedAt) || 0;
    if (Date.now() - last >= intervalMs) {
      rotateWallpaper({ quiet: true }).catch(() => {});
    }
  }, 30000);
}

function syncLibraryControlValues() {
  if (librarySortSelect) librarySortSelect.value = appState.sortMode || 'favorites';
  if (playlistModeSelect) playlistModeSelect.value = appState.playlistSettings?.mode || 'off';
  if (playlistSourceSelect) playlistSourceSelect.value = appState.playlistSettings?.source || 'all';
}

function renderProfileBackupSection() {
  if (!profileBackupSection) return;
  profileBackupSection.replaceChildren();

  const card = document.createElement('div');
  card.className = 'settings-card';

  const heading = document.createElement('div');
  heading.className = 'setting-row';
  const lbl = document.createElement('label');
  lbl.textContent = t('profileBackupTitle');
  heading.appendChild(lbl);
  card.appendChild(heading);

  const hint = document.createElement('div');
  hint.className = 'setting-hint';
  hint.textContent = t('profileBackupHint');
  card.appendChild(hint);

  const btnRow = document.createElement('div');
  btnRow.className = 'btn-row';

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'btn btn-sm';
  exportBtn.textContent = t('profileExportBtn');
  exportBtn.addEventListener('click', exportProfileToFile);

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'btn btn-sm';
  importBtn.textContent = t('profileImportBtn');

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  fileInput.hidden = true;
  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (f) await importProfileFromFile(f);
  });

  btnRow.append(exportBtn, importBtn, fileInput);
  card.appendChild(btnRow);
  profileBackupSection.appendChild(card);
}

async function exportProfileToFile() {
  const active = getActiveWallpaper();
  const payload = {
    app: 'WallEngine',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    settings: {
      uiLang: await getSetting('uiLang', 'auto'),
      filterMode: appState.filterMode,
      librarySort: appState.sortMode,
      webSettings: appState.webSettings,
      videoSettings: appState.videoSettings,
      sceneSettings: appState.sceneSettings,
      chromeThemeSettings: appState.chromeThemeSettings,
      searchSettings: appState.searchSettings,
      playlistSettings: appState.playlistSettings,
      activeWallpaperId: appState.activeId,
      activeWallpaperTitle: active?.title || ''
    },
    ...drawerUi.exportState(),
    ...widgetsController.exportState(),
    favorites: appState.wallpapers
      .filter((w) => Boolean(w.favorite))
      .map((w) => ({ id: w.id, title: w.title }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wallengine-profile-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showStatus(t('profileExported'));
}

async function importProfileFromFile(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || data.app !== 'WallEngine') {
      throw new Error(t('profileInvalidFile'));
    }

    await drawerUi.importState(data);
    await widgetsController.importState(data);

    const s = data.settings && typeof data.settings === 'object' ? data.settings : {};
    if (typeof s.uiLang === 'string') {
      setUiLangPref(s.uiLang);
      if (langSelect) langSelect.value = s.uiLang;
      await setSetting('uiLang', s.uiLang);
      applyStaticDomI18n();
    }
    if (typeof s.filterMode === 'string') {
      appState.filterMode = s.filterMode;
      await setSetting('filterMode', appState.filterMode);
      syncFilterButtons();
    }
    if (typeof s.librarySort === 'string') {
      appState.sortMode = s.librarySort;
      await setSetting('librarySort', appState.sortMode);
    }
    if (s.webSettings && typeof s.webSettings === 'object') {
      appState.webSettings = { ...appState.webSettings, ...s.webSettings };
      await setSetting('webSettings', appState.webSettings);
    }
    if (s.videoSettings && typeof s.videoSettings === 'object') {
      appState.videoSettings = { ...appState.videoSettings, ...s.videoSettings };
      await setSetting('videoSettings', appState.videoSettings);
    }
    if (s.sceneSettings && typeof s.sceneSettings === 'object') {
      appState.sceneSettings = { ...appState.sceneSettings, ...s.sceneSettings };
      await setSetting('sceneSettings', appState.sceneSettings);
    }
    if (s.chromeThemeSettings && typeof s.chromeThemeSettings === 'object') {
      appState.chromeThemeSettings = { ...appState.chromeThemeSettings, ...s.chromeThemeSettings };
      await setSetting('chromeThemeSettings', appState.chromeThemeSettings);
    }
    if (s.searchSettings && typeof s.searchSettings === 'object') {
      appState.searchSettings = { ...appState.searchSettings, ...s.searchSettings };
      await setSetting('searchSettings', appState.searchSettings);
    }
    if (s.playlistSettings && typeof s.playlistSettings === 'object') {
      appState.playlistSettings = { ...appState.playlistSettings, ...s.playlistSettings };
      await setSetting('playlistSettings', appState.playlistSettings);
    }

    if (Array.isArray(data.favorites)) {
      const favIds = new Set(data.favorites.map((f) => f?.id).filter(Boolean));
      const favTitles = new Set(data.favorites.map((f) => String(f?.title || '').toLowerCase()).filter(Boolean));
      for (const wp of appState.wallpapers) {
        const nextFav = favIds.has(wp.id) || favTitles.has(String(wp.title || '').toLowerCase());
        if (Boolean(wp.favorite) !== nextFav) {
          wp.favorite = nextFav;
          await updateWallpaper(wp.id, { favorite: nextFav });
        }
      }
    }

    syncLibraryControlValues();
    syncPlaylistTimer();

    const targetWp =
      appState.wallpapers.find((w) => w.id === s.activeWallpaperId) ||
      appState.wallpapers.find((w) => s.activeWallpaperTitle && w.title === s.activeWallpaperTitle) ||
      null;
    if (targetWp && targetWp.id !== appState.activeId) {
      await activateWallpaper(targetWp.id);
    } else {
      const active = getActiveWallpaper();
      if (active?.type === 'web') {
        webStage.setInteractive(appState.webSettings.interactive);
        webStage.setHiddenBehavior(appState.webSettings.hiddenBehavior);
        await applyAudioSource(appState.webSettings.audioSource || 'off');
      } else if (active?.type === 'video') {
        await videoStage.setAutoPauseOnHidden(appState.videoSettings.autoPauseOnHidden);
        videoStage.applySettings(appState.videoSettings);
      } else if (active?.type === 'scene') {
        sceneStage.applySettings(appState.sceneSettings);
        await applyAudioSource(appState.webSettings.audioSource || 'off');
      }
      renderContextualSettings();
      renderMediaSyncSettings();
      renderChromeThemeSettings();
      renderSearchThemeSettings();
      if (active) syncThemeAndSearch(active).catch(() => {});
    }

    drawerUi.renderThemeSection();
    renderProfileBackupSection();
    await renderLibrary();
    showStatus(t('profileImported'));
  } catch (err) {
    console.error('[WallEngine] Profile import error:', err);
    showStatus(t('profileImportError', { msg: err.message }), 'error');
  }
}

function bindEvents() {
  drawerToggle.addEventListener('click', () => {
    if (drawer.classList.contains('hidden')) openDrawer();
    else closeDrawer();
  });
  drawerClose.addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const pinModal = document.getElementById('pin-modal');
      if (pinModal && !pinModal.classList.contains('hidden')) return;
      if (!drawer.classList.contains('hidden')) {
        closeDrawer();
      }
    } else if (e.altKey && (e.key === 'w' || e.key === 'W' || e.key === 'ц' || e.key === 'Ц')) {
      e.preventDefault();
      if (drawer.classList.contains('hidden')) openDrawer();
      else closeDrawer();
    }
  });

  btnImportFolder.addEventListener('click', () => inputFolder.click());
  btnImportZip.addEventListener('click', () => inputZip.click());
  if (btnPurgeOrphans) {
    btnPurgeOrphans.addEventListener('click', handlePurgeOrphansClick);
  }
  if (btnClearLibrary) {
    btnClearLibrary.addEventListener('click', handleClearLibraryClick);
  }
  if (langSelect) {
    langSelect.addEventListener('change', async () => {
      const pref = langSelect.value || 'auto';
      setUiLangPref(pref);
      await setSetting('uiLang', pref);
      applyStaticDomI18n();
      const active = getActiveWallpaper();
      activeSubtitle.textContent = active
        ? `${active.type.toUpperCase()} • ${active.title}`
        : t('noActiveWallpaper');
      renderContextualSettings();
      renderMediaSyncSettings();
      renderChromeThemeSettings();
      renderSearchThemeSettings();
      renderProfileBackupSection();
      widgetsController.renderAll();
      drawerUi.renderThemeSection();
      await renderLibrary();
      await refreshStorageIndicator();
    });
  }

  inputFolder.addEventListener('change', async () => {
    if (!inputFolder.files?.length) return;
    try {
      const firstRel = inputFolder.files[0]?.webkitRelativePath || '';
      const topFolder = firstRel.split(/[\\/]/)[0]?.toLowerCase() || '';
      const res = await importDirectoryFiles(inputFolder.files, (msg) => showStatus(msg));
      const extraHint =
        topFolder === 'wallpaper_engine' || topFolder === 'projects'
          ? t('workshopFolderHint')
          : '';
      await handleImportedBatch([res], extraHint);
    } catch (err) {
      console.error('[WallEngine] Folder import error:', err);
      showStatus(t('folderError', { msg: err.message }), 'error');
    } finally {
      inputFolder.value = '';
    }
  });

  inputZip.addEventListener('change', async () => {
    if (!inputZip.files?.length) return;
    await processImportedFiles(inputZip.files);
    inputZip.value = '';
  });

  // Drag & Drop (drawer dropzone + global window drop)
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth += 1;
      globalDropOverlay.classList.remove('hidden');
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      globalDropOverlay.classList.add('hidden');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    globalDropOverlay.classList.add('hidden');
    drawerDropzone.classList.remove('drag-over');
    const itemsPromise = readDroppedEntries(e.dataTransfer);
    const items = await itemsPromise;
    if (items.length) {
      openDrawer();
      await processImportedFiles(items);
    }
  });

  drawerDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    drawerDropzone.classList.add('drag-over');
  });
  drawerDropzone.addEventListener('dragleave', () => {
    drawerDropzone.classList.remove('drag-over');
  });

  filterButtons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      appState.filterMode = btn.dataset.filter || 'all';
      syncFilterButtons();
      await setSetting('filterMode', appState.filterMode);
      await renderLibrary();
    });
  });

  searchInput.addEventListener('input', () => {
    appState.searchQuery = searchInput.value;
    renderLibrary();
  });

  if (librarySortSelect) {
    librarySortSelect.addEventListener('change', async () => {
      appState.sortMode = librarySortSelect.value || 'favorites';
      await setSetting('librarySort', appState.sortMode);
      await renderLibrary();
    });
  }

  if (btnRandomWallpaper) {
    btnRandomWallpaper.addEventListener('click', () => {
      rotateWallpaper({ quiet: false }).catch(() => {});
    });
  }

  if (playlistModeSelect) {
    playlistModeSelect.addEventListener('change', async () => {
      appState.playlistSettings.mode = playlistModeSelect.value || 'off';
      appState.playlistSettings.lastRotatedAt = Date.now();
      await setSetting('playlistSettings', appState.playlistSettings);
      syncPlaylistTimer();
    });
  }

  if (playlistSourceSelect) {
    playlistSourceSelect.addEventListener('change', async () => {
      appState.playlistSettings.source = playlistSourceSelect.value || 'all';
      await setSetting('playlistSettings', appState.playlistSettings);
    });
  }

  const syncTabVisibility = () => {
    webStage.handleVisibilityChange();
    videoStage.handleVisibilityChange();
    sceneStage.handleVisibilityChange();
    const isHidden = document.visibilityState === 'hidden';
    audioEngine.setPaused(isHidden);
    if (!isHidden && typeof browser !== 'undefined' && browser.runtime?.sendMessage) {
      browser.runtime.sendMessage({ type: 'we:media-rescan' }).catch(() => {});
    }
    widgetsController._syncMediaTicker?.();
  };

  document.addEventListener('visibilitychange', syncTabVisibility);
  window.addEventListener('pageshow', syncTabVisibility);
  window.addEventListener('focus', syncTabVisibility);
}

async function init() {
  bindEvents();

  await ensureBuiltInPreset();

  const [savedLang, savedFilter, savedSort, savedPlaylist, savedWeb, savedVideo, savedScene, savedChromeTheme, savedSearch, savedAdblock, savedReplaceYandexNewTab, savedActiveId, wallpapers] = await Promise.all([
    getSetting('uiLang', 'auto'),
    getSetting('filterMode', 'all'),
    getSetting('librarySort', 'favorites'),
    getSetting('playlistSettings', null),
    getSetting('webSettings', null),
    getSetting('videoSettings', null),
    getSetting('sceneSettings', null),
    getSetting('chromeThemeSettings', null),
    getSetting('searchSettings', null),
    getSetting('searchAdblockSettings', null),
    getSetting('replaceYandexNewTab', true),
    getSetting('activeWallpaperId', null),
    getAllWallpapers()
  ]);

  setUiLangPref(savedLang || 'auto');
  if (langSelect) langSelect.value = savedLang || 'auto';
  applyStaticDomI18n();
  await drawerUi.init();
  await widgetsController.init();
  initLiveBrowserMediaBridge();

  appState.filterMode = savedFilter || 'all';
  appState.sortMode = savedSort || 'favorites';
  if (savedPlaylist && typeof savedPlaylist === 'object') {
    appState.playlistSettings = { ...appState.playlistSettings, ...savedPlaylist };
  }
  if (savedWeb) appState.webSettings = { ...appState.webSettings, ...savedWeb };
  if (!['off', 'demo', 'mic'].includes(appState.webSettings.audioSource)) {
    appState.webSettings.audioSource = 'off';
  }
  if (savedVideo) appState.videoSettings = { ...appState.videoSettings, ...savedVideo };
  if (savedScene) {
    appState.sceneSettings = { ...appState.sceneSettings, ...savedScene };
    if (!savedScene.particlesQuality && savedScene.particlesEnabled === false) {
      appState.sceneSettings.particlesQuality = 'off';
    }
    appState.sceneSettings.particlesEnabled = appState.sceneSettings.particlesQuality !== 'off';
  }
  if (savedChromeTheme) appState.chromeThemeSettings = { ...appState.chromeThemeSettings, ...savedChromeTheme };
  if (savedSearch) appState.searchSettings = { ...appState.searchSettings, ...savedSearch };
  appState.searchAdblockSettings = {
    hideSearchAds: true,
    blockNetworkAds: true,
    showBadge: true,
    ...(savedAdblock || {})
  };
  await syncAdblockStorage(appState.searchAdblockSettings);
  appState.replaceYandexNewTab = savedReplaceYandexNewTab !== false;
  if (typeof browser !== 'undefined' && browser.storage?.local) {
    browser.storage.local.set({ replaceYandexNewTab: appState.replaceYandexNewTab }).catch(() => {});
  }
  appState.wallpapers = wallpapers;

  syncFilterButtons();
  syncLibraryControlValues();
  renderMediaSyncSettings();
  renderChromeThemeSettings();
  renderSearchThemeSettings();
  renderProfileBackupSection();

  let initialWp =
    wallpapers.find((w) => w.id === savedActiveId) || wallpapers[0] || null;
  if (appState.playlistSettings.mode === 'newtab') {
    const picked = pickRandomWallpaperFromPool(getPlaylistPool(), savedActiveId);
    if (picked) {
      initialWp = picked;
      appState.playlistSettings.lastRotatedAt = Date.now();
      setSetting('playlistSettings', appState.playlistSettings).catch(() => {});
    }
  } else if (Number(appState.playlistSettings.mode) > 0 && !appState.playlistSettings.lastRotatedAt) {
    appState.playlistSettings.lastRotatedAt = Date.now();
    setSetting('playlistSettings', appState.playlistSettings).catch(() => {});
  }
  syncPlaylistTimer();

  if (initialWp) {
    await activateWallpaper(initialWp.id);
  } else {
    activeSubtitle.textContent = t('noWallpapers');
  }

  await renderLibrary();
  await refreshStorageIndicator();
}

init().catch((err) => {
  console.error('[WallEngine] Initialization failed:', err);
  activeSubtitle.textContent = t('initError');
});
