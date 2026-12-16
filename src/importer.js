import { getAsset, getWallpaper, saveWallpaper } from './db.js';
import { t } from './i18n.js';
import { guessMimeType, normalizePath, parseWallpaperSource } from './parser.js';
import { unpackPkgBuffer } from './pkg-parser.js';
import { decodeTexBuffer } from './tex-decoder.js';

function createId(prefix = 'wp') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

async function generateVideoThumbnail(videoBlob) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const url = URL.createObjectURL(videoBlob);
    let settled = false;

    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch (_) {}
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timer = setTimeout(() => cleanup(null), 3500);

    video.addEventListener('error', () => cleanup(null), { once: true });

    video.addEventListener(
      'loadeddata',
      () => {
        const target = Number.isFinite(video.duration) && video.duration > 0.4
          ? Math.min(1.2, video.duration * 0.15)
          : 0;
        if (target > 0) {
          try {
            video.currentTime = target;
            return;
          } catch (_) {}
        }
        capture();
      },
      { once: true }
    );

    video.addEventListener('seeked', capture, { once: true });

    function capture() {
      try {
        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 360;
        const targetW = 384;
        const targetH = Math.max(120, Math.round((targetW * vh) / Math.max(1, vw)));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, targetW, targetH);
        canvas.toBlob((blob) => cleanup(blob), 'image/jpeg', 0.82);
      } catch (_) {
        cleanup(null);
      }
    }

    video.src = url;
  });
}

function stripJsonCommentsAndBom(str) {
  let s = String(str || '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s;
}

function parseJsonSafe(str) {
  try {
    return JSON.parse(stripJsonCommentsAndBom(str));
  } catch (_) {
    return null;
  }
}

function isHelperSceneModel(obj) {
  const img = String(obj.image || '').toLowerCase();
  if (!img) return false;
  return (
    img.includes('models/util/') ||
    img.includes('solidlayer') ||
    img.includes('composelayer') ||
    img.includes('projectlayer') ||
    img.includes('fullscreenlayer') ||
    img.includes('solid_instance_model_')
  );
}

function extractWorkshopIdFromItem(item) {
  const candidates = [item?.sourceName || '', ...(item?.filesToStore || []).slice(0, 3).map((f) => f.normPath || f.path || '')];
  for (const raw of candidates) {
    const parts = String(raw).split(/[/\\]+/).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (/^\d{6,12}$/.test(parts[i])) return parts[i];
    }
  }
  return null;
}

async function decodePreviewTextureFromPkg(unpackedEntries, sceneJson) {
  const candidates = [];
  for (const [entryPath, entry] of unpackedEntries.entries()) {
    const lower = entryPath.toLowerCase();
    if (!lower.startsWith('materials/') && !lower.includes('tex')) continue;
    if (lower.endsWith('.tex')) {
      candidates.push({ entryPath, entry, size: entry.size || 0 });
    }
  }
  candidates.sort((a, b) => b.size - a.size);

  // Also check primary image layer references in sceneJson first if any
  const prioritized = [];
  if (Array.isArray(sceneJson?.objects)) {
    for (const obj of sceneJson.objects) {
      if (!obj || typeof obj !== 'object' || !obj.image || isHelperSceneModel(obj)) continue;
      const nameHit = String(obj.name || '').toLowerCase();
      if (/solid|blank|clear/i.test(nameHit)) continue;
      const base = String(obj.image).split('/').pop()?.replace(/\.json$/i, '').toLowerCase();
      if (base) {
        const hit = candidates.find((c) => c.entryPath.toLowerCase().includes(base));
        if (hit && !prioritized.includes(hit)) prioritized.push(hit);
      }
    }
  }
  for (const c of candidates) {
    if (!prioritized.includes(c)) prioritized.push(c);
  }

  for (const c of prioritized.slice(0, 8)) {
    try {
      const decoded = await decodeTexBuffer(c.entry.readBytes());
      if (decoded.width > 8 && decoded.height > 8) {
        if (decoded.kind === 'image') {
          const ext = decoded.mimeType.includes('jpeg')
            ? 'jpg'
            : decoded.mimeType.includes('webp')
            ? 'webp'
            : decoded.mimeType.includes('gif')
            ? 'gif'
            : 'png';
          return { path: `__generated_preview.${ext}`, mimeType: decoded.mimeType, blob: decoded.blob };
        }
        if (decoded.kind === 'video') {
          const thumbBlob = await generateVideoThumbnail(decoded.blob);
          if (thumbBlob) {
            return { path: '__generated_preview.jpg', mimeType: 'image/jpeg', blob: thumbBlob };
          }
        }
      }
    } catch (_) {}
  }
  return null;
}

async function prepareSceneWallpaper(item) {
  const assets = [];
  let entryFile = '__scene_pkg.pkg';
  let sceneJson = null;
  let pkgUnpacked = null;
  let supportsAudio = false;

  const projectFile = item.filesToStore.find(
    (f) => f.relPath.toLowerCase() === 'project.json'
  );
  if (projectFile) {
    try {
      const projText = await projectFile.readText();
      const projObj = parseJsonSafe(projText);
      if (projObj && typeof projObj === 'object') {
        supportsAudio = Boolean(projObj.general?.supportsaudioprocessing);
        assets.push({
          path: '__project.json',
          mimeType: 'application/json; charset=utf-8',
          blob: new Blob([JSON.stringify(projObj)], { type: 'application/json; charset=utf-8' })
        });
      }
    } catch (_) {}
  }

  if (item.pkgPath) {
    const pkgFile = item.filesToStore.find((f) => f.relPath === item.pkgPath);
    if (!pkgFile) return null;
    const rawPkgBlob = await pkgFile.readBlob();
    const pkgBuf = await rawPkgBlob.arrayBuffer();
    pkgUnpacked = unpackPkgBuffer(pkgBuf);

    // Verify pkg contains at least a valid scene json entry
    let sceneEntry = null;
    for (const [ep, entry] of pkgUnpacked.entries.entries()) {
      const low = ep.toLowerCase();
      if (low === 'scene.json' || (item.entryFile && low === normalizePath(item.entryFile).toLowerCase())) {
        sceneEntry = entry;
        break;
      }
    }
    if (!sceneEntry) {
      for (const [ep, entry] of pkgUnpacked.entries.entries()) {
        if (ep.toLowerCase().endsWith('.json') && !ep.includes('/')) {
          sceneEntry = entry;
          break;
        }
      }
    }
    if (!sceneEntry) return null;
    sceneJson = parseJsonSafe(sceneEntry.readText());
    if (!sceneJson || !Array.isArray(sceneJson.objects)) return null;

    assets.push({
      path: '__scene_pkg.pkg',
      mimeType: 'application/octet-stream',
      blob: rawPkgBlob.type === 'application/octet-stream'
        ? rawPkgBlob
        : rawPkgBlob.slice(0, rawPkgBlob.size, 'application/octet-stream')
    });
    entryFile = '__scene_pkg.pkg';
  } else {
    // Loose directory scene (unpacked project files)
    let sceneEntryFile = item.filesToStore.find(
      (f) =>
        f.relPath.toLowerCase() === normalizePath(item.entryFile || 'scene.json').toLowerCase() ||
        f.relPath.toLowerCase() === 'scene.json'
    );
    if (!sceneEntryFile) return null;
    sceneJson = parseJsonSafe(await sceneEntryFile.readText());
    if (!sceneJson || !Array.isArray(sceneJson.objects)) return null;

    for (const f of item.filesToStore) {
      const relLower = f.relPath.toLowerCase();
      if (relLower === 'project.json') continue;
      if (item.previewPath && f.relPath === item.previewPath) continue;
      const rawBlob = await f.readBlob();
      const mimeType = guessMimeType(f.relPath, rawBlob.type);
      const typedBlob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
      assets.push({
        path: `scene_files/${normalizePath(f.relPath)}`,
        mimeType,
        blob: typedBlob
      });
    }
    entryFile = `scene_files/${normalizePath(sceneEntryFile.relPath)}`;
  }

  // Keep original preview image if present outside pkg
  let previewPath = item.previewPath;
  if (previewPath) {
    const prevFile = item.filesToStore.find((f) => f.relPath === previewPath);
    if (prevFile) {
      const rawBlob = await prevFile.readBlob();
      const mimeType = guessMimeType(prevFile.relPath, rawBlob.type);
      assets.push({
        path: prevFile.relPath,
        mimeType,
        blob: rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType })
      });
    } else {
      previewPath = null;
    }
  }

  // Fast fallback preview from inside .pkg or loose .tex if no preview file was provided
  if (!previewPath && pkgUnpacked) {
    const generated = await decodePreviewTextureFromPkg(pkgUnpacked.entries, sceneJson);
    if (generated) {
      previewPath = generated.path;
      assets.push(generated);
    }
  }

  return {
    assets,
    previewPath,
    entryFile,
    supportsAudio,
    workshopId: extractWorkshopIdFromItem(item)
  };
}

async function persistParsedResults(parsed, onProgress) {
  const imported = [];
  const total = parsed.wallpapers.length;
  const skipped = { ...parsed.skipped };

  for (let i = 0; i < total; i++) {
    const item = parsed.wallpapers[i];
    if (onProgress) {
      onProgress(t('importProcessing', { idx: i + 1, total, title: item.title }));
    }

    const id = createId(item.type);
    let assets = [];
    let previewPath = item.previewPath;
    let entryFile = item.entryFile;
    let supportsAudio = Boolean(item.supportsAudio);
    let workshopId = null;

    if (item.type === 'scene') {
      try {
        const prepared = await prepareSceneWallpaper(item);
        if (!prepared) {
          skipped.scene = (skipped.scene || 0) + 1;
          continue;
        }
        assets = prepared.assets;
        previewPath = prepared.previewPath;
        entryFile = prepared.entryFile;
        supportsAudio = Boolean(prepared.supportsAudio || supportsAudio);
        workshopId = prepared.workshopId || null;
      } catch (err) {
        console.warn('[WallEngine] Failed to prepare Scene wallpaper:', item.title, err);
        skipped.scene = (skipped.scene || 0) + 1;
        continue;
      }
    } else {
      for (const f of item.filesToStore) {
        const rawBlob = await f.readBlob();
        const mimeType = guessMimeType(f.relPath, rawBlob.type);
        const typedBlob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
        assets.push({
          path: f.relPath,
          mimeType,
          blob: typedBlob
        });
      }

      if (!previewPath && item.type === 'video') {
        const vidAsset = assets.find((a) => a.path === item.entryFile);
        if (vidAsset) {
          const thumbBlob = await generateVideoThumbnail(vidAsset.blob);
          if (thumbBlob) {
            previewPath = '__generated_preview.jpg';
            assets.push({
              path: previewPath,
              mimeType: 'image/jpeg',
              blob: thumbBlob
            });
          }
        }
      }
    }

    const meta = {
      id,
      title: item.title,
      type: item.type,
      entryFile,
      previewPath,
      tags: item.tags || [],
      supportsAudio,
      workshopId,
      propertiesSchema: item.propertiesSchema || null,
      userProperties: item.userProperties || {},
      sourceName: item.sourceName,
      createdAt: Date.now() + i,
      isBuiltIn: false
    };

    await saveWallpaper(meta, assets);
    imported.push(meta);
  }

  return {
    imported,
    skipped
  };
}

/**
 * Imports wallpapers from a FileList chosen via <input webkitdirectory>.
 */
export async function importDirectoryFiles(fileList, onProgress = null) {
  const files = Array.from(fileList || []);
  if (!files.length) {
    return { imported: [], skipped: { scene: 0, application: 0, preset: 0, other: 0 } };
  }

  const firstRel = files[0].webkitRelativePath || files[0].name;
  const rootLabel = firstRel.split('/')[0] || 'Folder';

  if (onProgress) onProgress(t('importScanning', { name: rootLabel, count: files.length }));

  const virtualFiles = files.map((file) => ({
    path: file.webkitRelativePath || file.name,
    size: file.size,
    readText: () => file.text(),
    readBlob: async () => file
  }));

  const parsed = await parseWallpaperSource(virtualFiles, rootLabel);
  return persistParsedResults(parsed, onProgress);
}

const ARCHIVE_EXT_RE =
  /\.(tar\.(gz|bz2|xz|zst|lzma)|zip|rar|7z|tgz|tbz2|txz|tar|gz|bz2|xz|zst|lzma|cab|iso|wal|cbr|cbz)$/i;

let libarchiveModulePromise = null;

async function getLibarchiveArchiveClass() {
  if (!libarchiveModulePromise) {
    libarchiveModulePromise = import('../vendor/libarchive/libarchive.js').then((mod) => {
      const workerUrl = new URL('../vendor/libarchive/worker-bundle.js', import.meta.url).href;
      mod.Archive.init({ workerUrl });
      return mod.Archive;
    });
  }
  return libarchiveModulePromise;
}

function collectFilesFromArchiveTree(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object') return out;
  for (const [key, val] of Object.entries(node)) {
    if (!val) continue;
    const relPath = prefix ? `${prefix}/${key}` : key;
    if (val instanceof File || (typeof Blob !== 'undefined' && val instanceof Blob)) {
      out.push({ file: val, path: relPath });
    } else if (typeof val === 'object') {
      collectFilesFromArchiveTree(val, relPath, out);
    }
  }
  return out;
}

async function sniffArchiveFormat(file) {
  try {
    const slice = file.slice(0, 270);
    const bytes = new Uint8Array(await slice.arrayBuffer());
    if (bytes.length >= 4) {
      if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) {
        return 'zip';
      }
      if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) {
        return 'rar';
      }
      if (
        bytes.length >= 6 &&
        bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc &&
        bytes[3] === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c
      ) {
        return '7z';
      }
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gz';
      if (bytes[0] === 0x42 && bytes[1] === 0x5a && bytes[2] === 0x68) return 'bz2';
      if (
        bytes.length >= 6 &&
        bytes[0] === 0xfd && bytes[1] === 0x37 && bytes[2] === 0x7a &&
        bytes[3] === 0x58 && bytes[4] === 0x5a && bytes[5] === 0x00
      ) {
        return 'xz';
      }
      if (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
        return 'zst';
      }
    }
    if (
      bytes.length >= 262 &&
      bytes[257] === 0x75 && bytes[258] === 0x73 && bytes[259] === 0x74 &&
      bytes[260] === 0x61 && bytes[261] === 0x72
    ) {
      return 'tar';
    }
  } catch (_) {}
  return null;
}

async function extractArchiveWithLibarchive(archiveFile) {
  const Archive = await getLibarchiveArchiveClass();
  let archive = null;
  try {
    archive = await Archive.open(archiveFile);
    let encrypted = false;
    try {
      encrypted = Boolean(await archive.hasEncryptedData());
    } catch (_) {
      encrypted = false;
    }
    if (encrypted) {
      throw new Error(t('importEncryptedArchive'));
    }

    const tree = await archive.extractFiles();
    const extracted = collectFilesFromArchiveTree(tree);
    if (!extracted.length) {
      throw new Error(t('importEmptyOrUnsupportedArchive'));
    }

    return extracted.map(({ file, path }) => {
      const mimeType = guessMimeType(path);
      return {
        path,
        size: file.size || 0,
        readText: () => file.text(),
        readBlob: async () =>
          file.type === mimeType ? file : file.slice(0, file.size || 0, mimeType)
      };
    });
  } finally {
    if (archive) {
      await archive.close().catch(() => {});
    }
  }
}

async function extractArchiveVirtualFiles(archiveFile, archiveKind, onProgress = null) {
  if (onProgress) onProgress(t('importUnpacking', { name: archiveFile.name }));

  if (archiveKind === 'zip' && window.JSZip) {
    try {
      const zip = await window.JSZip.loadAsync(archiveFile);
      const virtualFiles = [];
      zip.forEach((relativePath, zipEntry) => {
        if (zipEntry.dir) return;
        virtualFiles.push({
          path: relativePath,
          size: zipEntry._data?.uncompressedSize || 0,
          readText: () => zipEntry.async('string'),
          readBlob: async () => {
            const ab = await zipEntry.async('arraybuffer');
            return new Blob([ab], { type: guessMimeType(relativePath) });
          }
        });
      });
      return virtualFiles;
    } catch (jsZipErr) {
      // Fall back to libarchive for Deflate64 / LZMA / BZip2 / non-standard ZIPs
      try {
        return await extractArchiveWithLibarchive(archiveFile);
      } catch (_) {
        throw jsZipErr;
      }
    }
  }

  return extractArchiveWithLibarchive(archiveFile);
}

/**
 * Imports wallpapers from an archive (.zip, .rar, .7z, .tar, .gz, etc.).
 */
export async function importArchiveFile(archiveFile, onProgress = null, detectedKind = null) {
  const kind =
    detectedKind ||
    (/\.zip$/i.test(archiveFile.name) ? 'zip' : await sniffArchiveFormat(archiveFile)) ||
    'archive';
  const virtualFiles = await extractArchiveVirtualFiles(archiveFile, kind, onProgress);
  if (onProgress) onProgress(t('importAnalyzing', { name: archiveFile.name }));
  const parsed = await parseWallpaperSource(virtualFiles, archiveFile.name);
  return persistParsedResults(parsed, onProgress);
}

/**
 * Imports wallpapers from a .zip (or other supported archive) File.
 */
export async function importZipFile(zipFile, onProgress = null) {
  return importArchiveFile(zipFile, onProgress, /\.zip$/i.test(zipFile?.name || '') ? 'zip' : null);
}

/**
 * Imports any mix of archives (.zip, .rar, .7z, .tar, .gz, etc.) and loose files/folders
 * (.mp4, .webm, .mkv, .pkg, .html, project.json + assets).
 */
export async function importAnyFiles(rawItems, onProgress = null) {
  const entries = Array.from(rawItems || [])
    .map((item) => {
      if (!item) return null;
      if (item instanceof File || (typeof Blob !== 'undefined' && item instanceof Blob && typeof item.name === 'string')) {
        return {
          file: item,
          relPath: normalizePath(item.relPath || item.webkitRelativePath || item.name || 'file')
        };
      }
      if (item.file) {
        return {
          file: item.file,
          relPath: normalizePath(item.relPath || item.path || item.file.name || 'file')
        };
      }
      return null;
    })
    .filter((x) => x && x.file);

  const imported = [];
  const skipped = { scene: 0, application: 0, preset: 0, other: 0 };
  if (!entries.length) {
    return { imported, skipped };
  }

  const looseFiles = [];
  for (const entry of entries) {
    const f = entry.file;
    const isDirectSingleArchive = !entry.relPath.includes('/');
    const magicKind = isDirectSingleArchive ? await sniffArchiveFormat(f) : null;
    const extArchive = isDirectSingleArchive && ARCHIVE_EXT_RE.test(f.name || '');

    if (magicKind || extArchive) {
      const res = await importArchiveFile(f, onProgress, magicKind);
      imported.push(...res.imported);
      skipped.scene += res.skipped.scene;
      skipped.application += res.skipped.application;
      skipped.preset += res.skipped.preset;
      skipped.other += res.skipped.other;
    } else {
      looseFiles.push({
        path: entry.relPath || f.name,
        size: f.size || 0,
        readText: () => f.text(),
        readBlob: async () => f
      });
    }
  }

  if (looseFiles.length > 0) {
    const label =
      looseFiles.length === 1
        ? looseFiles[0].path
        : looseFiles[0].path.includes('/')
        ? looseFiles[0].path.split('/')[0]
        : 'Files';
    if (onProgress) onProgress(t('importAnalyzing', { name: label }));
    const parsed = await parseWallpaperSource(looseFiles, label);
    const res = await persistParsedResults(parsed, onProgress);
    imported.push(...res.imported);
    skipped.scene += res.skipped.scene;
    skipped.application += res.skipped.application;
    skipped.preset += res.skipped.preset;
    skipped.other += res.skipped.other;
  }

  return { imported, skipped };
}

/**
 * Seeds the built-in Aurora WebGL demo wallpaper into IndexedDB on first run.
 */
export async function ensureBuiltInPreset() {
  const BUILTIN_ID = 'builtin-aurora-webgl';
  const existing = await getWallpaper(BUILTIN_ID);
  if (existing) {
    const hasExternalJs = await getAsset(BUILTIN_ID, 'aurora.js').catch(() => null);
    if (hasExternalJs) return existing;
  }

  const [pjResp, htmlResp, jsResp, prevResp] = await Promise.all([
    fetch('presets/aurora/project.json'),
    fetch('presets/aurora/index.html'),
    fetch('presets/aurora/aurora.js'),
    fetch('presets/aurora/preview.svg')
  ]);

  const pj = await pjResp.json();
  const htmlBlob = await htmlResp.blob();
  const jsBlob = await jsResp.blob();
  const prevBlob = await prevResp.blob();

  const defaults = {};
  if (pj.general?.properties) {
    for (const [k, def] of Object.entries(pj.general.properties)) {
      if (def && 'value' in def) defaults[k] = def.value;
    }
  }

  const meta = {
    id: BUILTIN_ID,
    title: pj.title || 'Aurora Borealis (WebGL Demo)',
    type: 'web',
    entryFile: 'index.html',
    previewPath: 'preview.svg',
    tags: pj.tags || ['WebGL'],
    propertiesSchema: pj.general?.properties || null,
    userProperties: { ...defaults, ...(existing?.userProperties || {}) },
    sourceName: 'Built-in Preset',
    createdAt: existing?.createdAt || 1,
    isBuiltIn: true
  };

  await saveWallpaper(meta, [
    {
      path: 'index.html',
      mimeType: 'text/html; charset=utf-8',
      blob: new Blob([htmlBlob], { type: 'text/html; charset=utf-8' })
    },
    {
      path: 'aurora.js',
      mimeType: 'application/javascript; charset=utf-8',
      blob: new Blob([jsBlob], { type: 'application/javascript; charset=utf-8' })
    },
    {
      path: 'preview.svg',
      mimeType: 'image/svg+xml',
      blob: new Blob([prevBlob], { type: 'image/svg+xml' })
    }
  ]);

  return meta;
}
