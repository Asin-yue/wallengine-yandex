if (typeof globalThis.browser === 'undefined' && typeof globalThis.chrome !== 'undefined') {
  globalThis.browser = globalThis.chrome;
}

const DB_NAME = 'wallengine-yandex-db';
const DB_VERSION = 2;

function isNormalWebTabUrl(url) {
  return (
    typeof url === 'string' &&
    /^https?:/i.test(url)
  );
}

const SEARCH_MATCHES = [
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

const MEDIA_MATCHES = [
  '*://*.youtube.com/*',
  '*://music.youtube.com/*',
  '*://open.spotify.com/*',
  '*://music.yandex.ru/*',
  '*://music.yandex.com/*',
  '*://*.soundcloud.com/*',
  '*://vk.com/*',
  '*://vk.ru/*',
  '*://*.twitch.tv/*'
];

function ensureSchema(db) {
  if (!db.objectStoreNames.contains('wallpapers')) {
    const ws = db.createObjectStore('wallpapers', { keyPath: 'id' });
    ws.createIndex('type', 'type', { unique: false });
    ws.createIndex('createdAt', 'createdAt', { unique: false });
  }
  if (!db.objectStoreNames.contains('assets')) {
    const as = db.createObjectStore('assets', { keyPath: 'id' });
    as.createIndex('wallpaperId', 'wallpaperId', { unique: false });
  }
  if (!db.objectStoreNames.contains('settings')) {
    db.createObjectStore('settings', { keyPath: 'key' });
  }
}

function readSettingsFromIDB(keys) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onerror = () => resolve({});
      req.onupgradeneeded = (event) => {
        ensureSchema(event.target.result);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();

        if (!db.objectStoreNames.contains('settings')) {
          db.close();
          resolve({});
          return;
        }

        const result = {};
        const tx = db.transaction('settings', 'readonly');
        const store = tx.objectStore('settings');

        for (const key of keys) {
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            result[key] = getReq.result ? getReq.result.value : null;
          };
        }

        tx.oncomplete = () => {
          db.close();
          resolve(result);
        };
        tx.onerror = () => {
          db.close();
          resolve(result);
        };
      };
    } catch (_) {
      resolve({});
    }
  });
}

async function restoreSavedTheme() {
  if (typeof browser === 'undefined') return;
  try {
    const settings = await readSettingsFromIDB([
      'searchSettings',
      'lastThemePalette',
      'activeWallpaperId'
    ]);

    if (browser.storage?.local) {
      const existing = await browser.storage.local.get('searchWallpaperConfig');
      if (!existing.searchWallpaperConfig) {
        await browser.storage.local.set({
          searchWallpaperConfig: {
            enabled: settings.searchSettings?.enabled ?? true,
            dimOpacity: settings.searchSettings?.dimOpacity ?? 0.68,
            activeWallpaperId: settings.activeWallpaperId || 'builtin-aurora-webgl',
            palette: settings.lastThemePalette || null,
            updatedAt: Date.now()
          }
        });
      }
    }
  } catch (err) {
    console.warn('[WallEngine] Failed to restore search config:', err);
  }
}

// ===== Live Ports (newtab <-> background) =====
const livePorts = new Set();

// ===== Browser Tabs Media State Hub =====
const tabsMediaMap = new Map();
const coverCache = new Map();
let currentPublishedMedia = null;
let publishSeq = 0;

function stripTabTitleSuffix(raw) {
  return String(raw || '')
    .replace(/\s*[-|•]\s*(YouTube|YouTube Music|Spotify|SoundCloud|Яндекс Музыка|VK|Twitch).*$/i, '')
    .trim();
}

function parseAudibleFallbackMeta(tab) {
  const clean = stripTabTitleSuffix(tab.title || '');
  const parts = clean.split(/\s+[—–-]\s+/);
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  let hostLabel = '';
  try {
    hostLabel = new URL(tab.url || '').hostname.replace(/^www\./i, '');
  } catch (_) {}
  return { title: clean || hostLabel || 'Audio Tab', artist: hostLabel };
}

async function blobToDataUrl(blob) {
  try {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const mime = blob.type || 'image/jpeg';
    return `data:${mime};base64,${btoa(binary)}`;
  } catch (_) {
    return '';
  }
}

async function fetchArtworkAsDataUrl(url) {
  if (!url) return '';
  if (url.startsWith('data:')) return url;
  if (!/^https?:/i.test(url)) return '';
  if (coverCache.has(url)) return coverCache.get(url);

  let parsedOrigin = '';
  try {
    parsedOrigin = new URL(url).origin;
  } catch (_) {
    return '';
  }

  // Avoid Chrome service-worker CORS errors when host permission is not granted
  if (browser.permissions?.contains) {
    try {
      const allowed = await browser.permissions.contains({ origins: [`${parsedOrigin}/*`] });
      if (!allowed) return '';
    } catch (_) {
      return '';
    }
  }

  let dataUrl = '';
  try {
    const resp = await fetch(url, { credentials: 'omit' });
    if (resp.ok) {
      const blob = await resp.blob();
      if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function') {
        try {
          const bmp = await createImageBitmap(blob);
          const maxDim = 224;
          const scale = Math.min(1, maxDim / Math.max(bmp.width || 1, bmp.height || 1));
          const w = Math.max(1, Math.round(bmp.width * scale));
          const h = Math.max(1, Math.round(bmp.height * scale));
          const canvas = new OffscreenCanvas(w, h);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(bmp, 0, 0, w, h);
          bmp.close();
          const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
          dataUrl = await blobToDataUrl(outBlob);
        } catch (_) {
          dataUrl = await blobToDataUrl(blob);
        }
      } else {
        dataUrl = await blobToDataUrl(blob);
      }
    }
  } catch (_) {
    dataUrl = '';
  }

  if (dataUrl) {
    if (coverCache.size >= 16) {
      const firstKey = coverCache.keys().next().value;
      coverCache.delete(firstKey);
    }
    coverCache.set(url, dataUrl);
  }
  return dataUrl;
}

function broadcastMediaSnapshot(snapshot) {
  currentPublishedMedia = snapshot;
  if (browser.storage?.local) {
    browser.storage.local.set({ liveBrowserMedia: snapshot }).catch(() => {});
  }
  for (const port of livePorts) {
    try {
      port.postMessage({ type: 'we:media-update', payload: snapshot });
    } catch (_) {
      livePorts.delete(port);
    }
  }
}

async function recomputeAndPublishMedia() {
  const seq = ++publishSeq;
  const entries = Array.from(tabsMediaMap.values()).filter((e) => e && e.title);

  let chosen = null;
  if (entries.length > 0) {
    entries.sort((a, b) => {
      const score = (x) => (x.state === 1 ? 100 : x.state === 2 ? 40 : 0) + (x.audible ? 25 : 0) + (x.limited ? -15 : 0);
      const diff = score(b) - score(a);
      return diff !== 0 ? diff : (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    chosen = entries[0];
  } else if (browser.tabs?.query) {
    try {
      const audibleTabs = await browser.tabs.query({ audible: true });
      const tb = (audibleTabs || []).find((t) => isNormalWebTabUrl(t.url));
      if (tb) {
        const meta = parseAudibleFallbackMeta(tb);
        chosen = {
          sourceTabId: tb.id,
          sourceWindowId: tb.windowId,
          site: 'audible',
          title: meta.title,
          artist: meta.artist,
          albumTitle: '',
          artworkUrl: tb.favIconUrl || '',
          state: 1,
          position: 0,
          duration: 0,
          playbackRate: 1,
          audible: true,
          limited: true,
          updatedAt: Date.now()
        };
      }
    } catch (_) {}
  }

  if (seq !== publishSeq) return currentPublishedMedia;

  if (!chosen) {
    broadcastMediaSnapshot(null);
    return null;
  }

  const artDataUrl = await fetchArtworkAsDataUrl(chosen.artworkUrl);
  if (seq !== publishSeq) return currentPublishedMedia;

  const out = {
    sourceTabId: chosen.sourceTabId,
    sourceWindowId: chosen.sourceWindowId ?? null,
    site: chosen.site || 'generic',
    title: chosen.title || '',
    artist: chosen.artist || '',
    albumTitle: chosen.albumTitle || '',
    thumbnail: artDataUrl || (/^https?:/i.test(chosen.artworkUrl || '') ? chosen.artworkUrl : ''),
    state: chosen.state ?? 0,
    position: chosen.position ?? 0,
    duration: chosen.duration ?? 0,
    playbackRate: chosen.playbackRate ?? 1,
    limited: Boolean(chosen.limited),
    updatedAt: chosen.updatedAt || Date.now()
  };

  broadcastMediaSnapshot(out);
  return out;
}

async function scanOpenMediaTabs() {
  if (!browser.tabs?.query) return null;
  try {
    const granted = await getGrantedPatterns(MEDIA_MATCHES);
    if (granted.length > 0) {
      const tabs = await browser.tabs.query({ url: granted });
      for (const tb of tabs) {
        if (tb.id == null) continue;
        let pinged = false;
        try {
          await browser.tabs.sendMessage(tb.id, { type: 'we:media-ping' });
          pinged = true;
        } catch (_) {}
        if (!pinged && browser.scripting?.executeScript) {
          try {
            await browser.scripting.executeScript({ target: { tabId: tb.id }, files: ['src/media-page-hook.js'], world: 'MAIN' });
          } catch (_) {}
          try {
            await browser.scripting.executeScript({ target: { tabId: tb.id }, files: ['src/media-collector.js'] });
          } catch (_) {}
        }
      }
    }
  } catch (_) {}
  return recomputeAndPublishMedia();
}

// ===== Dynamic Content Scripts Registration (AMO optional_host_permissions) =====
let contentSyncQueue = Promise.resolve();

async function getGrantedPatterns(patterns) {
  if (!browser.permissions?.contains) return [];
  const granted = [];
  for (const origin of patterns) {
    try {
      if (await browser.permissions.contains({ origins: [origin] })) {
        granted.push(origin);
      }
    } catch (_) {}
  }
  return granted;
}

async function syncScriptRegistration(id, patterns, jsFile, world = null) {
  if (!browser.scripting?.registerContentScripts) return;
  const grantedMatches = await getGrantedPatterns(patterns);
  try {
    await browser.scripting.unregisterContentScripts({ ids: [id] });
  } catch (_) {}
  if (grantedMatches.length === 0) return;
  try {
    const spec = {
      id,
      matches: grantedMatches,
      js: [jsFile],
      runAt: 'document_idle',
      persistAcrossSessions: true
    };
    if (world) spec.world = world;
    await browser.scripting.registerContentScripts([spec]);
  } catch (_) {}
}

function syncDynamicContentScripts() {
  if (typeof browser === 'undefined') return Promise.resolve();
  contentSyncQueue = contentSyncQueue.then(async () => {
    await syncScriptRegistration('we-media-page-hook', MEDIA_MATCHES, 'src/media-page-hook.js', 'MAIN');
    await syncScriptRegistration('we-media-collector', MEDIA_MATCHES, 'src/media-collector.js');
  }).catch(() => {});
  return contentSyncQueue;
}

const YANDEX_NEWTAB_URL_RE =
  /^(?:(?:chrome|browser|yabro|yandex|edge|ntp|chrome-search|yabro-tableau|yandex-tableau):\/\/(?:newtab|new-tab-page|tableau|startpage|local-ntp)|https:\/\/(?:ntp\.yandex\.[a-z]+|yandex\.[a-z]+\/ntp))(?:\/|$|[?#])/i;
let replaceYandexNewTab = true;
const redirectedNewTabs = new Set();

function openWallEngineTab() {
  const url = browser.runtime.getURL('newtab.html');
  browser.tabs?.create({ url }).catch(() => {});
}

async function syncYandexNewTabSetting() {
  if (!browser.storage?.local) return;
  try {
    const res = await browser.storage.local.get('replaceYandexNewTab');
    if (typeof res.replaceYandexNewTab === 'boolean') {
      replaceYandexNewTab = res.replaceYandexNewTab;
    }
  } catch (_) {}
}

function isYandexHiddenNewTab(tab) {
  return Boolean(tab && !tab.url && !tab.pendingUrl);
}

async function redirectTabToWallEngine(tab) {
  if (!replaceYandexNewTab || !tab || tab.id == null) return;
  if (redirectedNewTabs.has(tab.id)) return;
  redirectedNewTabs.add(tab.id);
  setTimeout(() => redirectedNewTabs.delete(tab.id), 3000);

  const targetUrl = browser.runtime.getURL('newtab.html');
  try {
    await browser.tabs.update(tab.id, { url: targetUrl });
    await new Promise((r) => setTimeout(r, 120));
    const after = await browser.tabs.get(tab.id).catch(() => null);
    const afterUrl = String(after?.pendingUrl || after?.url || '');
    if (afterUrl.startsWith(targetUrl)) return;
  } catch (_) {}

  try {
    const idx = typeof tab.index === 'number' ? tab.index : undefined;
    await browser.tabs.create({ url: targetUrl, index: idx, active: true });
    await browser.tabs.remove(tab.id).catch(() => {});
  } catch (_) {}
}

function maybeRedirectYandexNewTab(tab, changedUrl = '', source = 'created') {
  if (!replaceYandexNewTab || !tab || tab.id == null) return;
  const candidate = String(changedUrl || tab.pendingUrl || tab.url || '');
  if (candidate && YANDEX_NEWTAB_URL_RE.test(candidate)) {
    redirectTabToWallEngine(tab);
    return;
  }

  // Yandex Browser hides internal New Tab (Tableau) URL/title as undefined
  if (source === 'created' && !candidate) {
    setTimeout(async () => {
      try {
        const fresh = await browser.tabs.get(tab.id);
        if (!fresh) return;
        const freshCand = String(fresh.pendingUrl || fresh.url || '');
        if (freshCand && YANDEX_NEWTAB_URL_RE.test(freshCand)) {
          redirectTabToWallEngine(fresh);
        } else if (fresh.active && isYandexHiddenNewTab(fresh)) {
          redirectTabToWallEngine(fresh);
        }
      } catch (_) {}
    }, 90);
  }
}

async function syncAdblockRuleset(explicitVal = null) {
  if (!browser.declarativeNetRequest?.updateEnabledRulesets) return;
  let enabled = explicitVal;
  if (typeof enabled !== 'boolean' && browser.storage?.local) {
    try {
      const res = await browser.storage.local.get('searchAdblockConfig');
      enabled = res.searchAdblockConfig ? res.searchAdblockConfig.blockNetworkAds !== false : true;
    } catch (_) {
      enabled = true;
    }
  }
  if (typeof enabled !== 'boolean') enabled = true;
  try {
    await browser.declarativeNetRequest.updateEnabledRulesets(
      enabled
        ? { enableRulesetIds: ['adblock_rules'], disableRulesetIds: [] }
        : { enableRulesetIds: [], disableRulesetIds: ['adblock_rules'] }
    );
  } catch (_) {}
}

function setAdblockBadge(tabId, count) {
  if (tabId == null || !browser.action?.setBadgeText) return;
  const text = count > 0 ? String(count) : '';
  browser.action.setBadgeText({ text, tabId }).catch?.(() => {});
  if (count > 0 && browser.action.setBadgeBackgroundColor) {
    browser.action.setBadgeBackgroundColor({ color: '#ef4444', tabId }).catch?.(() => {});
  }
}

if (typeof browser !== 'undefined' && browser.runtime) {
  syncYandexNewTabSetting();
  syncAdblockRuleset();
  if (browser.action?.onClicked) {
    browser.action.onClicked.addListener(() => openWallEngineTab());
  }
  if (browser.storage?.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.replaceYandexNewTab) {
        replaceYandexNewTab = changes.replaceYandexNewTab.newValue !== false;
      }
      if (area === 'local' && changes.searchAdblockConfig) {
        const nextCfg = changes.searchAdblockConfig.newValue;
        syncAdblockRuleset(nextCfg ? nextCfg.blockNetworkAds !== false : true);
      }
    });
  }
  browser.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== 'we-live-media') return;
    livePorts.add(port);
    try {
      port.postMessage({ type: 'we:media-update', payload: currentPublishedMedia });
    } catch (_) {}
    port.onDisconnect.addListener(() => {
      livePorts.delete(port);
    });
  });

  if (browser.tabs) {
    if (browser.tabs.onCreated) {
      browser.tabs.onCreated.addListener((tab) => {
        maybeRedirectYandexNewTab(tab);
      });
    }
    if (browser.tabs.onActivated) {
      browser.tabs.onActivated.addListener(async ({ tabId }) => {
        if (!replaceYandexNewTab) return;
        try {
          const tab = await browser.tabs.get(tabId);
          if (!tab) return;
          const cand = String(tab.pendingUrl || tab.url || '');
          if (cand && YANDEX_NEWTAB_URL_RE.test(cand)) {
            redirectTabToWallEngine(tab);
          } else if (!cand) {
            redirectTabToWallEngine(tab);
          }
        } catch (_) {}
      });
    }
    if (browser.tabs.onReplaced) {
      browser.tabs.onReplaced.addListener(async (addedTabId) => {
        if (!replaceYandexNewTab) return;
        try {
          const tab = await browser.tabs.get(addedTabId);
          if (tab?.active && (isYandexHiddenNewTab(tab) || YANDEX_NEWTAB_URL_RE.test(String(tab.pendingUrl || tab.url || '')))) {
            redirectTabToWallEngine(tab);
          }
        } catch (_) {}
      });
    }
    browser.tabs.onRemoved.addListener((tabId) => {
      redirectedNewTabs.delete(tabId);
      if (tabsMediaMap.delete(tabId)) {
        recomputeAndPublishMedia();
      }
    });
    browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo?.status === 'loading' && changeInfo?.url) {
        setAdblockBadge(tabId, 0);
      }
      if (changeInfo?.url || changeInfo?.status === 'loading' || changeInfo?.status === 'complete') {
        maybeRedirectYandexNewTab(tab || { id: tabId }, changeInfo.url || '', 'updated');
      }
      if ('audible' in changeInfo || 'title' in changeInfo || 'favIconUrl' in changeInfo) {
        const existing = tabsMediaMap.get(tabId);
        if (existing && !existing.limited) {
          existing.audible = Boolean(tab?.audible);
          recomputeAndPublishMedia();
        } else if (tab?.audible && isNormalWebTabUrl(tab.url)) {
          const meta = parseAudibleFallbackMeta(tab);
          tabsMediaMap.set(tabId, {
            sourceTabId: tabId,
            sourceWindowId: tab.windowId,
            site: 'audible',
            title: meta.title,
            artist: meta.artist,
            albumTitle: '',
            artworkUrl: tab.favIconUrl || '',
            state: 1,
            position: 0,
            duration: 0,
            playbackRate: 1,
            audible: true,
            limited: true,
            updatedAt: Date.now()
          });
          recomputeAndPublishMedia();
        } else if (existing?.limited && tab && !tab.audible) {
          tabsMediaMap.delete(tabId);
          recomputeAndPublishMedia();
        }
      }
    });
  }

  browser.runtime.onStartup.addListener(() => {
    restoreSavedTheme();
    syncAdblockRuleset();
    syncDynamicContentScripts().then(() => scanOpenMediaTabs());
  });
  browser.runtime.onInstalled.addListener(() => {
    restoreSavedTheme();
    syncAdblockRuleset();
    syncDynamicContentScripts().then(() => scanOpenMediaTabs());
  });

  if (browser.permissions?.onAdded) {
    browser.permissions.onAdded.addListener(() => {
      syncDynamicContentScripts().then(() => scanOpenMediaTabs());
    });
  }
  if (browser.permissions?.onRemoved) {
    browser.permissions.onRemoved.addListener(() => {
      syncDynamicContentScripts().then(() => recomputeAndPublishMedia());
    });
  }

  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'we:adblock-badge') {
      const tabId = sender?.tab?.id;
      if (tabId != null) {
        setAdblockBadge(tabId, Number(msg.count) || 0);
      }
      sendResponse(true);
      return false;
    }
    if (msg.type === 'we:sync-content-scripts') {
      syncDynamicContentScripts()
        .then(() => scanOpenMediaTabs())
        .then(() => sendResponse(true))
        .catch(() => sendResponse(false));
      return true;
    }
    if (msg.type === 'we:media-report') {
      const tabId = sender?.tab?.id;
      if (tabId == null) {
        sendResponse(false);
        return false;
      }
      if (!msg.payload) {
        tabsMediaMap.delete(tabId);
      } else {
        tabsMediaMap.set(tabId, {
          ...msg.payload,
          sourceTabId: tabId,
          sourceWindowId: sender.tab.windowId,
          audible: Boolean(sender.tab.audible),
          limited: false,
          updatedAt: Date.now()
        });
      }
      recomputeAndPublishMedia();
      sendResponse(true);
      return false;
    }
    if (msg.type === 'we:media-rescan') {
      scanOpenMediaTabs()
        .then((snap) => sendResponse(snap))
        .catch(() => sendResponse(null));
      return true;
    }
    if (msg.type === 'we:media-get-snapshot') {
      sendResponse(currentPublishedMedia);
      return false;
    }
    if (msg.type === 'we:media-control') {
      const targetTabId = msg.tabId ?? currentPublishedMedia?.sourceTabId;
      if (targetTabId == null) {
        sendResponse(false);
        return false;
      }
      if (msg.action === 'focusTab') {
        const ops = [browser.tabs.update(targetTabId, { active: true })];
        const winId = msg.windowId ?? currentPublishedMedia?.sourceWindowId;
        if (winId != null && browser.windows?.update) {
          ops.push(browser.windows.update(winId, { focused: true }));
        }
        Promise.allSettled(ops)
          .then(() => sendResponse(true))
          .catch(() => sendResponse(false));
        return true;
      }
      browser.tabs.sendMessage(targetTabId, {
        type: 'we:media-cmd',
        action: msg.action,
        value: msg.value
      })
        .then((res) => sendResponse(Boolean(res)))
        .catch(() => sendResponse(false));
      return true;
    }
    return false;
  });
}

restoreSavedTheme();
syncDynamicContentScripts().then(() => scanOpenMediaTabs());
