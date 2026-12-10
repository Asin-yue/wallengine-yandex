const DB_NAME = 'wallengine-yandex-db';
const DB_VERSION = 2;

let dbPromise = null;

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

function openWithVersion(version) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, version);

    req.onupgradeneeded = (event) => {
      ensureSchema(event.target.result);
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

/**
 * Opens (and initializes/heals if needed) the extension IndexedDB database.
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = openWithVersion(DB_VERSION).then(async (db) => {
    const missing =
      !db.objectStoreNames.contains('wallpapers') ||
      !db.objectStoreNames.contains('assets') ||
      !db.objectStoreNames.contains('settings');
    if (missing) {
      const nextVer = (db.version || DB_VERSION) + 1;
      db.close();
      return openWithVersion(nextVer);
    }
    return db;
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });

  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Saves a wallpaper record and its associated file blobs in a single transaction.
 * @param {object} wallpaperMeta
 * @param {Array<{path: string, mimeType: string, blob: Blob}>} assets
 */
export async function saveWallpaper(wallpaperMeta, assets) {
  const db = await openDB();
  const tx = db.transaction(['wallpapers', 'assets'], 'readwrite');
  const wallpapersStore = tx.objectStore('wallpapers');
  const assetsStore = tx.objectStore('assets');

  wallpapersStore.put(wallpaperMeta);

  for (const asset of assets) {
    assetsStore.put({
      id: `${wallpaperMeta.id}::${asset.path}`,
      wallpaperId: wallpaperMeta.id,
      path: asset.path,
      mimeType: asset.mimeType || asset.blob.type || 'application/octet-stream',
      blob: asset.blob
    });
  }

  await txDone(tx);
  return wallpaperMeta;
}

export async function getAllWallpapers() {
  const db = await openDB();
  const tx = db.transaction('wallpapers', 'readonly');
  const list = await reqToPromise(tx.objectStore('wallpapers').getAll());
  return list.sort((a, b) => {
    if (Boolean(a.isBuiltIn) !== Boolean(b.isBuiltIn)) {
      return a.isBuiltIn ? 1 : -1;
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

export async function getWallpaper(id) {
  const db = await openDB();
  const tx = db.transaction('wallpapers', 'readonly');
  return reqToPromise(tx.objectStore('wallpapers').get(id));
}

export async function updateWallpaper(id, patch) {
  const db = await openDB();
  const tx = db.transaction('wallpapers', 'readwrite');
  const store = tx.objectStore('wallpapers');
  const existing = await reqToPromise(store.get(id));
  if (!existing) return null;
  const updated = { ...existing, ...patch };
  store.put(updated);
  await txDone(tx);
  return updated;
}

export async function getWallpaperAssets(wallpaperId) {
  const db = await openDB();
  const tx = db.transaction('assets', 'readonly');
  const idx = tx.objectStore('assets').index('wallpaperId');
  return reqToPromise(idx.getAll(wallpaperId));
}

export async function getAsset(wallpaperId, path) {
  if (!wallpaperId || !path) return null;
  const db = await openDB();
  const tx = db.transaction('assets', 'readonly');
  return reqToPromise(tx.objectStore('assets').get(`${wallpaperId}::${path}`));
}

export async function deleteWallpaper(wallpaperId) {
  const db = await openDB();
  const tx = db.transaction(['wallpapers', 'assets'], 'readwrite');
  tx.objectStore('wallpapers').delete(wallpaperId);

  const idx = tx.objectStore('assets').index('wallpaperId');
  const range = IDBKeyRange.only(wallpaperId);
  await new Promise((resolve, reject) => {
    const cursorReq = idx.openCursor(range);
    cursorReq.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });

  await txDone(tx);
}

/**
 * Deletes all user-imported wallpapers and their assets while keeping built-in presets.
 * @returns {Promise<number>} Number of deleted wallpapers.
 */
export async function clearUserWallpapers() {
  const db = await openDB();
  const tx = db.transaction(['wallpapers', 'assets'], 'readwrite');
  const wpStore = tx.objectStore('wallpapers');
  const assetStore = tx.objectStore('assets');

  let deletedCount = 0;
  const keepIds = new Set();

  await new Promise((resolve, reject) => {
    const wpReq = wpStore.getAll();
    wpReq.onsuccess = () => {
      const all = wpReq.result || [];
      for (const wp of all) {
        if (wp.isBuiltIn) {
          keepIds.add(wp.id);
        } else {
          wpStore.delete(wp.id);
          deletedCount += 1;
        }
      }
      const assetReq = assetStore.openCursor();
      assetReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          if (!keepIds.has(cursor.value?.wallpaperId)) {
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      assetReq.onerror = () => reject(assetReq.error);
    };
    wpReq.onerror = () => reject(wpReq.error);
  });

  await txDone(tx);
  return deletedCount;
}

/**
 * Sums total blob bytes stored in assets, identifies orphan assets, and returns quota info.
 */
export async function getLibraryStorageStats() {
  const db = await openDB();
  const tx = db.transaction(['wallpapers', 'assets'], 'readonly');
  const wpStore = tx.objectStore('wallpapers');
  const assetStore = tx.objectStore('assets');

  let totalBytes = 0;
  let assetCount = 0;
  let orphanCount = 0;
  let orphanBytes = 0;

  await new Promise((resolve, reject) => {
    const wpReq = wpStore.getAllKeys();
    wpReq.onsuccess = () => {
      const validIds = new Set(wpReq.result || []);
      const req = assetStore.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const val = cursor.value;
          const sz = val?.blob?.size || 0;
          totalBytes += sz;
          assetCount += 1;
          if (!validIds.has(val?.wallpaperId)) {
            orphanCount += 1;
            orphanBytes += sz;
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => reject(req.error);
    };
    wpReq.onerror = () => reject(wpReq.error);
  });

  let quotaBytes = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (Number.isFinite(est?.quota)) quotaBytes = est.quota;
    } catch (_) {}
  }

  return { totalBytes, assetCount, orphanCount, orphanBytes, quotaBytes };
}

/**
 * Removes asset records whose parent wallpaper no longer exists in IndexedDB.
 */
export async function purgeOrphanAssets() {
  const db = await openDB();
  const tx = db.transaction(['wallpapers', 'assets'], 'readwrite');
  const wpStore = tx.objectStore('wallpapers');
  const assetStore = tx.objectStore('assets');

  let removedCount = 0;
  let freedBytes = 0;

  await new Promise((resolve, reject) => {
    const wpReq = wpStore.getAllKeys();
    wpReq.onsuccess = () => {
      const validIds = new Set(wpReq.result || []);
      const req = assetStore.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const val = cursor.value;
          if (!validIds.has(val?.wallpaperId)) {
            freedBytes += val?.blob?.size || 0;
            removedCount += 1;
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => reject(req.error);
    };
    wpReq.onerror = () => reject(wpReq.error);
  });

  await txDone(tx);
  return { removedCount, freedBytes };
}

export async function getSetting(key, fallback = null) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  const record = await reqToPromise(tx.objectStore('settings').get(key));
  return record ? record.value : fallback;
}

export async function setSetting(key, value) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ key, value });
  await txDone(tx);
}

/**
 * Tracks active Object URLs for clean revocation on wallpaper/UI swaps.
 */
export class ObjectUrlPool {
  constructor() {
    this.urls = new Set();
  }

  create(blob) {
    const url = URL.createObjectURL(blob);
    this.urls.add(url);
    return url;
  }

  revokeAll() {
    for (const url of this.urls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {
        // Ignore invalid URL errors during teardown
      }
    }
    this.urls.clear();
  }
}
