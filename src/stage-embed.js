import { getAllWallpapers, getAsset, getSetting, getWallpaperAssets } from './db.js';
import { SceneStage } from './scene-stage.js';
import { VideoStage } from './video-stage.js';
import { WebStage } from './web-stage.js';

const stageContainer = document.getElementById('stage-container');
const webStage = new WebStage(stageContainer);
const videoStage = new VideoStage(stageContainer);
const sceneStage = new SceneStage(stageContainer);

let currentWallpaperId = null;

async function loadActiveWallpaper(configOverride = null) {
  const [activeId, storedWeb, storedVideo, storedScene, wallpapers] = await Promise.all([
    getSetting('activeWallpaperId', null),
    getSetting('webSettings', null),
    getSetting('videoSettings', null),
    getSetting('sceneSettings', null),
    getAllWallpapers()
  ]);

  const webSettings = configOverride?.webSettings || storedWeb;
  const videoSettings = configOverride?.videoSettings || storedVideo;
  const sceneSettings = configOverride?.sceneSettings || storedScene;
  const effectiveActiveId = configOverride?.activeWallpaperId || activeId;

  const wp = wallpapers.find((w) => w.id === effectiveActiveId) || wallpapers[0] || null;
  if (!wp) return;

  if (wp.id === currentWallpaperId) {
    if (wp.type === 'web') {
      webStage.setHiddenBehavior(webSettings?.hiddenBehavior || 'pause');
      webStage.updateProperties(wp.userProperties || {});
    } else if (wp.type === 'video') {
      await videoStage.setAutoPauseOnHidden(videoSettings?.autoPauseOnHidden ?? true);
      videoStage.applySettings({
        fitMode: videoSettings?.fitMode || 'cover',
        playbackRate: videoSettings?.playbackRate || 1.0,
        muted: true,
        volume: 0
      });
    } else if (wp.type === 'scene') {
      sceneStage.applySettings({
        ...(sceneSettings || {}),
        soundMuted: true,
        soundVolume: 0
      });
      sceneStage.updateProperties(wp.userProperties || {});
    }
    return;
  }

  currentWallpaperId = wp.id;

  if (wp.type === 'web') {
    videoStage.destroy();
    sceneStage.destroy();
    const assets = await getWallpaperAssets(wp.id);
    webStage.setInteractive(false);
    webStage.setHiddenBehavior(webSettings?.hiddenBehavior || 'pause');
    await webStage.mount({
      title: wp.title,
      entryFile: wp.entryFile,
      assets,
      userProperties: wp.userProperties || {}
    });
  } else if (wp.type === 'video') {
    webStage.destroy();
    sceneStage.destroy();
    const asset = await getAsset(wp.id, wp.entryFile);
    if (!asset) return;
    await videoStage.setAutoPauseOnHidden(videoSettings?.autoPauseOnHidden ?? true);
    await videoStage.mount(asset.blob, {
      fitMode: videoSettings?.fitMode || 'cover',
      muted: true,
      volume: 0,
      playbackRate: videoSettings?.playbackRate || 1.0
    });
  } else if (wp.type === 'scene') {
    webStage.destroy();
    videoStage.destroy();
    const assets = await getWallpaperAssets(wp.id);
    const assetMap = new Map(assets.map((a) => [a.path, a]));
    const hasRawScene = assetMap.has('__scene_pkg.pkg') || assets.some((a) => a.path.startsWith('scene_files/'));
    const manifestAsset = assetMap.get(wp.entryFile || '__scene_manifest.json');
    if (!hasRawScene && !manifestAsset) return;
    const manifest = !hasRawScene && manifestAsset ? JSON.parse(await manifestAsset.blob.text()) : null;
    sceneStage.applySettings({
      ...(sceneSettings || {}),
      soundMuted: true,
      soundVolume: 0
    });
    await sceneStage.mount(manifest, assetMap, wp.userProperties || {}, {
      entryFile: wp.entryFile,
      propertiesSchema: wp.propertiesSchema || null,
      workshopId: wp.workshopId || null
    });
  }
}

document.addEventListener('visibilitychange', () => {
  webStage.handleVisibilityChange();
  videoStage.handleVisibilityChange();
  sceneStage.handleVisibilityChange();
});

if (typeof browser !== 'undefined' && browser.storage?.onChanged) {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.searchWallpaperConfig) {
      const next = changes.searchWallpaperConfig.newValue;
      if (next && next.enabled !== false) {
        loadActiveWallpaper(next).catch(() => {});
      }
    }
  });
}

try {
  window.parent.postMessage({ type: 'we:embed-ready' }, '*');
} catch (_) {}

loadActiveWallpaper().catch((err) => {
  console.warn('[WallEngine Embed] Load error:', err);
});
