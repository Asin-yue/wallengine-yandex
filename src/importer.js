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

function lookupVfs(vfsMap, rawPath) {
  if (!rawPath) return null;
  const p = normalizePath(rawPath).toLowerCase();
  return vfsMap.get(p) || null;
}

function lookupTextureEntry(vfsMap, rawTexRef) {
  if (!rawTexRef) return null;
  const clean = normalizePath(rawTexRef);
  const candidates = [
    `materials/${clean}.tex`,
    `${clean}.tex`,
    `materials/${clean}`,
    clean,
    `materials/${clean}.png`,
    `materials/${clean}.jpg`,
    `${clean}.png`,
    `${clean}.jpg`
  ];
  for (const c of candidates) {
    const hit = lookupVfs(vfsMap, c);
    if (hit) return hit;
  }
  return null;
}

function unwrapSceneProp(val) {
  if (val && typeof val === 'object' && !Array.isArray(val) && 'value' in val) {
    return val.value;
  }
  return val;
}

function hasUserBinding(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && val.user);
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

function isStaticallyHiddenBySelfOrAncestor(obj, nodeById) {
  const visited = new Set();
  let cur = obj;
  while (cur) {
    const curId = cur.id != null ? String(cur.id) : null;
    if (curId) {
      if (visited.has(curId)) break;
      visited.add(curId);
    }

    if (!hasUserBinding(cur.visible)) {
      const vis = unwrapSceneProp(cur.visible);
      if (vis === false || vis === 'false') return true;
    }
    if (!hasUserBinding(cur.alpha) && cur.alpha !== undefined) {
      const alpha = Number(unwrapSceneProp(cur.alpha));
      if (Number.isFinite(alpha) && alpha <= 0) return true;
    }

    if (cur.parent == null || cur.parent === '') break;
    cur = nodeById.get(String(cur.parent)) || null;
  }
  return false;
}

async function prepareSceneWallpaper(item) {
  const vfsMap = new Map();

  if (item.pkgPath) {
    const pkgFile = item.filesToStore.find((f) => f.relPath === item.pkgPath);
    if (!pkgFile) return null;
    const pkgBlob = await pkgFile.readBlob();
    const pkgBuf = await pkgBlob.arrayBuffer();
    const unpacked = unpackPkgBuffer(pkgBuf);
    for (const [entryPath, entry] of unpacked.entries.entries()) {
      vfsMap.set(entryPath.toLowerCase(), {
        path: entryPath,
        readText: async () => entry.readText(),
        readBytes: async () => entry.readBytes()
      });
    }
  } else {
    for (const f of item.filesToStore) {
      vfsMap.set(f.relPath.toLowerCase(), {
        path: f.relPath,
        readText: () => f.readText(),
        readBytes: async () => new Uint8Array(await (await f.readBlob()).arrayBuffer())
      });
    }
  }

  const sceneEntry =
    lookupVfs(vfsMap, item.entryFile) || lookupVfs(vfsMap, 'scene.json');
  if (!sceneEntry) return null;

  const sceneJson = parseJsonSafe(await sceneEntry.readText());
  if (!sceneJson || !Array.isArray(sceneJson.objects)) return null;

  const assets = [];
  const decodedCache = new Map(); // vfs lower path -> stored asset path

  async function decodeAndStoreTexture(texEntry) {
    if (!texEntry) return null;
    const key = texEntry.path.toLowerCase();
    if (decodedCache.has(key)) return decodedCache.get(key);

    const rawBytes = await texEntry.readBytes();
    if (key.endsWith('.tex')) {
      const decoded = await decodeTexBuffer(rawBytes);
      const ext =
        decoded.kind === 'video'
          ? 'mp4'
          : decoded.mimeType.includes('jpeg')
          ? 'jpg'
          : decoded.mimeType.includes('webp')
          ? 'webp'
          : decoded.mimeType.includes('gif')
          ? 'gif'
          : 'png';
      const outPath = `decoded/${texEntry.path.replace(/\.tex$/i, '')}.${ext}`;
      assets.push({
        path: outPath,
        mimeType: decoded.mimeType,
        blob: decoded.blob,
        width: decoded.width,
        height: decoded.height
      });
      decodedCache.set(key, { path: outPath, width: decoded.width, height: decoded.height, kind: decoded.kind });
      return decodedCache.get(key);
    }

    const mime = guessMimeType(texEntry.path);
    const blob = new Blob([rawBytes], { type: mime });
    const outPath = `decoded/${texEntry.path}`;
    assets.push({ path: outPath, mimeType: mime, blob });
    decodedCache.set(key, { path: outPath, width: 0, height: 0, kind: mime.startsWith('video/') ? 'video' : 'image' });
    return decodedCache.get(key);
  }

  const nodeById = new Map();
  for (const obj of sceneJson.objects) {
    if (obj && typeof obj === 'object' && obj.id != null) {
      nodeById.set(String(obj.id), obj);
    }
  }

  const objectNodes = {};
  const collectAncestorNodes = (obj) => {
    const visited = new Set();
    let parentId = obj?.parent != null && obj.parent !== '' ? String(obj.parent) : null;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      if (objectNodes[parentId]) {
        parentId = objectNodes[parentId].parent != null && objectNodes[parentId].parent !== ''
          ? String(objectNodes[parentId].parent)
          : null;
        continue;
      }
      const pNode = nodeById.get(parentId);
      if (!pNode) break;
      objectNodes[parentId] = {
        id: pNode.id,
        parent: pNode.parent ?? null,
        origin: pNode.origin ?? null,
        scale: pNode.scale ?? null,
        angles: pNode.angles ?? null,
        alpha: pNode.alpha ?? null,
        visible: pNode.visible ?? null
      };
      parentId = pNode.parent != null && pNode.parent !== '' ? String(pNode.parent) : null;
    }
  };

  const layers = [];
  const particles = [];
  let inferredWidth = 0;
  let inferredHeight = 0;

  for (const obj of sceneJson.objects) {
    if (!obj || typeof obj !== 'object') continue;

    if (obj.image) {
      if (isHelperSceneModel(obj) || isStaticallyHiddenBySelfOrAncestor(obj, nodeById)) continue;
      const modelEntry = lookupVfs(vfsMap, obj.image);
      const modelJson = modelEntry ? parseJsonSafe(await modelEntry.readText()) : null;
      const matPath = modelJson?.material;
      const matEntry = matPath ? lookupVfs(vfsMap, matPath) : null;
      const matJson = matEntry ? parseJsonSafe(await matEntry.readText()) : null;
      const pass = Array.isArray(matJson?.passes) ? matJson.passes[0] : null;
      const texRef = Array.isArray(pass?.textures) ? pass.textures[0] : null;
      const texEntry = texRef ? lookupTextureEntry(vfsMap, texRef) : null;

      if (texEntry) {
        try {
          const decoded = await decodeAndStoreTexture(texEntry);
          if (decoded) {
            // Skip tiny placeholder/solid 1x1-8x8 helper textures
            if (decoded.width > 0 && decoded.width <= 8 && decoded.height > 0 && decoded.height <= 8) {
              continue;
            }
            if (!inferredWidth && decoded.width) inferredWidth = decoded.width;
            if (!inferredHeight && decoded.height) inferredHeight = decoded.height;
            collectAncestorNodes(obj);
            layers.push({
              sceneObj: obj,
              textureAssetPath: decoded.path,
              blending: pass?.blending || 'translucent',
              shader: pass?.shader || null,
              materialCombos: pass?.combos || null
            });
          }
        } catch (err) {
          console.warn('[WallEngine] Failed to decode scene layer texture:', texEntry.path, err);
        }
      }
    } else if (obj.particle) {
      if (isStaticallyHiddenBySelfOrAncestor(obj, nodeById)) continue;
      const pEntry = lookupVfs(vfsMap, obj.particle);
      const pJson = pEntry ? parseJsonSafe(await pEntry.readText()) : null;
      if (pJson) {
        let textureAssetPath = null;
        let pass = null;
        if (pJson.material) {
          const matEntry = lookupVfs(vfsMap, pJson.material);
          const matJson = matEntry ? parseJsonSafe(await matEntry.readText()) : null;
          pass = Array.isArray(matJson?.passes) ? matJson.passes[0] : null;
          const texRef = pass?.textures?.[0];
          const texEntry = texRef ? lookupTextureEntry(vfsMap, texRef) : null;
          if (texEntry) {
            try {
              const decoded = await decodeAndStoreTexture(texEntry);
              if (decoded) textureAssetPath = decoded.path;
            } catch (_) {}
          }
        }
        collectAncestorNodes(obj);
        particles.push({
          sceneObj: obj,
          particleJson: pJson,
          textureAssetPath,
          materialCombos: pass?.combos || null,
          materialBlending: pass?.blending || 'translucent',
          materialTextures: Array.isArray(pass?.textures) ? pass.textures : []
        });
      }
    }
  }

  // Skip purely 3D (.mdl) scenes that have no 2D image/video/particle layers
  if (layers.length === 0 && particles.length === 0) {
    return null;
  }

  const sceneManifest = {
    sceneJson,
    nodes: objectNodes,
    layers,
    particles,
    inferredWidth: inferredWidth || 1920,
    inferredHeight: inferredHeight || 1080
  };

  assets.push({
    path: '__scene_manifest.json',
    mimeType: 'application/json; charset=utf-8',
    blob: new Blob([JSON.stringify(sceneManifest)], { type: 'application/json; charset=utf-8' })
  });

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

  // Fallback preview from first decoded image/video layer
  if (!previewPath) {
    const firstImg = assets.find((a) => a.mimeType.startsWith('image/'));
    if (firstImg) {
      previewPath = firstImg.path;
    } else {
      const firstVid = assets.find((a) => a.mimeType.startsWith('video/'));
      if (firstVid) {
        const thumbBlob = await generateVideoThumbnail(firstVid.blob);
        if (thumbBlob) {
          previewPath = '__generated_preview.jpg';
          assets.push({ path: previewPath, mimeType: 'image/jpeg', blob: thumbBlob });
        }
      }
    }
  }

  return {
    assets,
    previewPath,
    entryFile: '__scene_manifest.json'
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
      } catch (err) {
        console.warn('[WallEngine] Failed to unpack 2D Scene:', item.title, err);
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

    return extracted.map(({ file, path }) => ({
      path,
      size: file.size || 0,
      readText: () => file.text(),
      readBlob: async () => new Blob([file], { type: guessMimeType(path) })
    }));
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
