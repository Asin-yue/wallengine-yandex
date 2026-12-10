const VIDEO_EXTS = new Set(['mp4', 'webm', 'm4v', 'ogv', 'mov', 'mkv']);
const HTML_EXTS = new Set(['html', 'htm']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico']);

const MIME_MAP = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8',
  glsl: 'text/plain; charset=utf-8',
  vert: 'text/plain; charset=utf-8',
  frag: 'text/plain; charset=utf-8',
  xml: 'application/xml'
};

export function normalizePath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

export function getExt(path) {
  const base = path.split('/').pop() || '';
  const idx = base.lastIndexOf('.');
  return idx >= 0 ? base.slice(idx + 1).toLowerCase() : '';
}

export function guessMimeType(path, fallbackType = '') {
  const ext = getExt(path);
  return MIME_MAP[ext] || fallbackType || 'application/octet-stream';
}

export function getDir(path) {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

export function getBaseName(path) {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function isIgnoredSystemPath(path) {
  const norm = normalizePath(path);
  if (!norm) return true;
  const parts = norm.split('/');
  if (parts.some((p) => p === '__MACOSX' || p.startsWith('._'))) return true;

  // Ignore Wallpaper Engine installation internal folders if user selects the root app directory
  const lowerParts = parts.map((p) => p.toLowerCase());
  const weAppIdx = lowerParts.indexOf('wallpaper_engine');
  if (weAppIdx >= 0 && lowerParts.length > weAppIdx + 1) {
    const sub = lowerParts[weAppIdx + 1];
    if (
      ['assets', 'bin', 'config_backups', 'distribution', 'locale', 'plugins', 'thirdparty', 'ui'].includes(sub)
    ) {
      return true;
    }
    if (sub === 'projects' && lowerParts[weAppIdx + 2] === 'templates') {
      return true;
    }
  }

  const base = parts[parts.length - 1].toLowerCase();
  return base === '.ds_store' || base === 'thumbs.db' || base === 'desktop.ini';
}

export function prettifySourceTitle(rawName) {
  let name = String(rawName || '').trim();
  name = name.replace(/\.(tar\.(gz|bz2|xz|zst|lzma)|zip|rar|7z|tgz|tbz2|txz|tar|gz|bz2|xz|zst|lzma|pkg|wal|cbr|cbz|iso|cab)$/i, '');
  name = name.replace(/_[0-9a-f]{6,}_vsthemes-org$/i, '');
  name = name.replace(/[-_]+vsthemes[-_]?org$/i, '');
  name = name.replace(/\.(mp4|webm|m4v|ogv|mov|mkv|html|htm)$/i, '');
  name = name.replace(/[_]+/g, ' ').trim();
  if (/^[a-z0-9-]+$/i.test(name) && name.includes('-')) {
    name = name
      .split('-')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }
  return name || 'Без названия';
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function coercePropertyDefault(def) {
  const val = def.value;
  if (def.type === 'bool') {
    if (typeof val === 'string') return val.trim().toLowerCase() === 'true';
    return Boolean(val);
  }
  if (def.type === 'slider') {
    const num = Number(val);
    return Number.isFinite(num) ? num : Number(def.min ?? 0);
  }
  return val;
}

function extractPropertiesDefaults(projectJson) {
  const props = projectJson?.general?.properties;
  if (!props || typeof props !== 'object') {
    return { schema: null, defaults: {} };
  }
  const defaults = {};
  for (const [key, def] of Object.entries(props)) {
    if (def && typeof def === 'object' && 'value' in def) {
      defaults[key] = coercePropertyDefault(def);
    }
  }
  return { schema: props, defaults };
}

function findEntryInDir(dirFiles, targetRelPath) {
  if (!targetRelPath) return null;
  const norm = normalizePath(targetRelPath);
  const exact = dirFiles.find((f) => f.relPath === norm);
  if (exact) return exact;
  const lower = norm.toLowerCase();
  return dirFiles.find((f) => f.relPath.toLowerCase() === lower) || null;
}

function findPreviewInDir(dirFiles, previewField) {
  if (previewField) {
    const match = findEntryInDir(dirFiles, previewField);
    if (match) return match;
  }
  const candidates = ['preview.gif', 'preview.jpg', 'preview.jpeg', 'preview.png', 'preview.webp'];
  for (const name of candidates) {
    const match = findEntryInDir(dirFiles, name);
    if (match) return match;
  }
  return (
    dirFiles.find((f) => !f.relPath.includes('/') && IMAGE_EXTS.has(getExt(f.relPath))) || null
  );
}

function findIndexHtmlInDir(dirFiles) {
  return (
    findEntryInDir(dirFiles, 'index.html') ||
    findEntryInDir(dirFiles, 'index.htm') ||
    dirFiles.find((f) => !f.relPath.includes('/') && HTML_EXTS.has(getExt(f.relPath))) ||
    null
  );
}

function findPrimaryVideoInDir(dirFiles) {
  const videos = dirFiles.filter((f) => VIDEO_EXTS.has(getExt(f.relPath)));
  if (!videos.length) return null;
  // Prefer top-level video and largest file size
  videos.sort((a, b) => {
    const depthDiff = (a.relPath.split('/').length - 1) - (b.relPath.split('/').length - 1);
    if (depthDiff !== 0) return depthDiff;
    return (b.size || 0) - (a.size || 0);
  });
  return videos[0];
}

function makeRelFiles(allFiles, dir) {
  const prefix = dir ? `${dir}/` : '';
  const result = [];
  for (const file of allFiles) {
    if (!prefix || file.normPath.startsWith(prefix)) {
      const relPath = prefix ? file.normPath.slice(prefix.length) : file.normPath;
      if (relPath) {
        result.push({ ...file, relPath });
      }
    }
  }
  return result;
}

function isDirClaimed(dir, claimedDirs) {
  for (const claimed of claimedDirs) {
    if (dir === claimed) return true;
    if (claimed === '') return true;
    if (dir.startsWith(`${claimed}/`)) return true;
  }
  return false;
}

/**
 * Scans a normalized list of virtual files and discovers supported Web/Video
 * wallpapers plus accurate skip counts for unsupported Scene/Application/Preset items.
 *
 * @param {Array<{path: string, size?: number, readText: () => Promise<string>, readBlob: () => Promise<Blob>}>} rawFiles
 * @param {string} sourceName
 * @returns {Promise<{wallpapers: Array<object>, skipped: {scene: number, application: number, preset: number, other: number}}>}
 */
export async function parseWallpaperSource(rawFiles, sourceName = 'Import') {
  const files = [];
  for (const f of rawFiles) {
    const normPath = normalizePath(f.path);
    if (!normPath || isIgnoredSystemPath(normPath)) continue;
    files.push({ ...f, normPath });
  }

  const skipped = { scene: 0, application: 0, preset: 0, other: 0 };
  const wallpapers = [];
  const claimedDirs = new Set();

  // Step 1: Locate all project.json files, shallowest first
  const projectJsonFiles = files
    .filter((f) => getBaseName(f.normPath).toLowerCase() === 'project.json')
    .sort((a, b) => {
      const da = a.normPath.split('/').length;
      const db = b.normPath.split('/').length;
      return da - db || a.normPath.localeCompare(b.normPath);
    });

  for (const pjFile of projectJsonFiles) {
    const dir = getDir(pjFile.normPath);
    if (isDirClaimed(dir, claimedDirs)) continue;
    claimedDirs.add(dir);

    let json = null;
    try {
      const raw = await pjFile.readText();
      json = JSON.parse(stripBom(raw));
    } catch (_) {
      json = null;
    }

    const dirFiles = makeRelFiles(files, dir);
    const folderLabel = dir ? getBaseName(dir) : prettifySourceTitle(sourceName);

    if (!json || typeof json !== 'object') {
      // Fallback inside directory if project.json is malformed
      const htmlEntry = findIndexHtmlInDir(dirFiles);
      if (htmlEntry) {
        wallpapers.push(buildWebCandidate(folderLabel, htmlEntry, dirFiles, null, sourceName));
        continue;
      }
      const vidEntry = findPrimaryVideoInDir(dirFiles);
      if (vidEntry) {
        wallpapers.push(buildVideoCandidate(folderLabel, vidEntry, dirFiles, null, sourceName));
        continue;
      }
      skipped.other += 1;
      continue;
    }

    const rawType = String(json.type || '').trim().toLowerCase();
    const rawFile = normalizePath(json.file || '');
    const fileExt = getExt(rawFile);
    const title = String(json.title || '').trim() || folderLabel;

    if (rawType === 'application' || fileExt === 'exe') {
      skipped.application += 1;
      continue;
    }
    if (rawType === 'preset' || (!rawType && !rawFile && json.dependency)) {
      skipped.preset += 1;
      continue;
    }

    if (rawType === 'scene' || fileExt === 'pkg' || (!rawType && fileExt === 'json')) {
      const pkgEntry = dirFiles.find((f) => getExt(f.relPath) === 'pkg');
      const sceneEntry =
        findEntryInDir(dirFiles, rawFile) ||
        findEntryInDir(dirFiles, 'scene.json') ||
        pkgEntry;
      if (pkgEntry || sceneEntry) {
        wallpapers.push(buildSceneCandidate(title, sceneEntry, pkgEntry, dirFiles, json, sourceName));
      } else {
        skipped.scene += 1;
      }
      continue;
    }

    if (rawType === 'web' || (!rawType && HTML_EXTS.has(fileExt))) {
      const entry = findEntryInDir(dirFiles, rawFile) || findIndexHtmlInDir(dirFiles);
      if (entry) {
        wallpapers.push(buildWebCandidate(title, entry, dirFiles, json, sourceName));
      } else {
        skipped.other += 1;
      }
      continue;
    }

    if (rawType === 'video' || (!rawType && VIDEO_EXTS.has(fileExt))) {
      const entry = findEntryInDir(dirFiles, rawFile) || findPrimaryVideoInDir(dirFiles);
      if (entry) {
        wallpapers.push(buildVideoCandidate(title, entry, dirFiles, json, sourceName));
      } else {
        skipped.other += 1;
      }
      continue;
    }

    // Unknown or empty type/file -> inspect actual files
    const htmlFallback = findIndexHtmlInDir(dirFiles);
    if (htmlFallback) {
      wallpapers.push(buildWebCandidate(title, htmlFallback, dirFiles, json, sourceName));
    } else {
      const videoFallback = findPrimaryVideoInDir(dirFiles);
      if (videoFallback) {
        wallpapers.push(buildVideoCandidate(title, videoFallback, dirFiles, json, sourceName));
      } else if (json.dependency || rawType) {
        skipped.preset += 1;
      } else {
        skipped.other += 1;
      }
    }
  }

  // Step 2: Unclaimed files (e.g. archives without project.json like VSTHEMES.ORG)
  const unclaimed = files.filter((f) => !isDirClaimed(getDir(f.normPath), claimedDirs));

  // Detect scene packages without project.json
  const sceneMarkers = unclaimed.filter((f) => {
    const ext = getExt(f.normPath);
    const base = getBaseName(f.normPath).toLowerCase();
    return ext === 'pkg' || base === 'scene.json';
  });
  for (const marker of sceneMarkers) {
    const dir = getDir(marker.normPath);
    if (isDirClaimed(dir, claimedDirs)) continue;
    claimedDirs.add(dir);

    const dirFiles = makeRelFiles(files, dir);
    const pkgEntry = dirFiles.find((f) => getExt(f.relPath) === 'pkg') || null;
    const sceneEntry = findEntryInDir(dirFiles, 'scene.json') || pkgEntry;
    const title = dir ? getBaseName(dir) : prettifySourceTitle(sourceName);
    wallpapers.push(buildSceneCandidate(title, sceneEntry, pkgEntry, dirFiles, null, sourceName));
  }

  // Detect Web projects by index.html / index.htm
  const htmlCandidates = unclaimed
    .filter((f) => {
      const base = getBaseName(f.normPath).toLowerCase();
      return base === 'index.html' || base === 'index.htm';
    })
    .sort((a, b) => a.normPath.split('/').length - b.normPath.split('/').length);

  for (const htmlFile of htmlCandidates) {
    const dir = getDir(htmlFile.normPath);
    if (isDirClaimed(dir, claimedDirs)) continue;
    claimedDirs.add(dir);

    const dirFiles = makeRelFiles(files, dir);
    const title = dir ? getBaseName(dir) : prettifySourceTitle(sourceName);
    const entry = findEntryInDir(dirFiles, getBaseName(htmlFile.normPath)) || htmlFile;
    wallpapers.push(buildWebCandidate(title, entry, dirFiles, null, sourceName));
  }

  // Fallback for standalone *.html / *.htm files without project.json or index.html
  const standaloneHtmls = files.filter(
    (f) => !isDirClaimed(getDir(f.normPath), claimedDirs) && HTML_EXTS.has(getExt(f.normPath))
  );
  for (const htmlFile of standaloneHtmls) {
    const dir = getDir(htmlFile.normPath);
    if (isDirClaimed(dir, claimedDirs)) continue;
    claimedDirs.add(dir);

    const dirFiles = makeRelFiles(files, dir);
    const title = dir ? getBaseName(dir) : prettifySourceTitle(getBaseName(htmlFile.normPath));
    const entry = findEntryInDir(dirFiles, getBaseName(htmlFile.normPath)) || htmlFile;
    wallpapers.push(buildWebCandidate(title, entry, dirFiles, null, sourceName));
  }

  // Detect Video projects from remaining unclaimed video files
  const remainingVideos = files.filter(
    (f) => !isDirClaimed(getDir(f.normPath), claimedDirs) && VIDEO_EXTS.has(getExt(f.normPath))
  );

  // Group by directory
  const videosByDir = new Map();
  for (const vf of remainingVideos) {
    const d = getDir(vf.normPath);
    if (!videosByDir.has(d)) videosByDir.set(d, []);
    videosByDir.get(d).push(vf);
  }

  const singleArchiveTitle =
    wallpapers.length === 0 && videosByDir.size === 1 ? prettifySourceTitle(sourceName) : null;

  for (const [dir, vids] of videosByDir.entries()) {
    const dirFiles = makeRelFiles(files, dir);
    if (vids.length === 1) {
      const v = vids[0];
      const relFile = dirFiles.find((df) => df.normPath === v.normPath) || {
        ...v,
        relPath: getBaseName(v.normPath)
      };
      const title =
        singleArchiveTitle ||
        (dir ? getBaseName(dir) : prettifySourceTitle(getBaseName(v.normPath)));
      wallpapers.push(buildVideoCandidate(title, relFile, dirFiles, null, sourceName));
    } else {
      // Multiple loose video files in one folder
      for (const v of vids) {
        const relFile = dirFiles.find((df) => df.normPath === v.normPath) || {
          ...v,
          relPath: getBaseName(v.normPath)
        };
        const title = prettifySourceTitle(getBaseName(v.normPath));
        wallpapers.push(buildVideoCandidate(title, relFile, dirFiles, null, sourceName));
      }
    }
  }

  return { wallpapers, skipped };
}

function buildSceneCandidate(title, entryFile, pkgFile, dirFiles, projectJson, sourceName) {
  const preview = findPreviewInDir(dirFiles, projectJson?.preview);
  const { schema, defaults } = extractPropertiesDefaults(projectJson);
  const tags = Array.isArray(projectJson?.tags) ? projectJson.tags.map(String) : [];

  return {
    title,
    type: 'scene',
    entryFile: entryFile ? entryFile.relPath : 'scene.json',
    pkgPath: pkgFile ? pkgFile.relPath : null,
    previewPath: preview ? preview.relPath : null,
    tags,
    propertiesSchema: schema,
    userProperties: defaults,
    sourceName,
    filesToStore: dirFiles
  };
}

function buildWebCandidate(title, entryFile, dirFiles, projectJson, sourceName) {
  const preview = findPreviewInDir(dirFiles, projectJson?.preview);
  const { schema, defaults } = extractPropertiesDefaults(projectJson);
  const tags = Array.isArray(projectJson?.tags) ? projectJson.tags.map(String) : [];

  return {
    title,
    type: 'web',
    entryFile: entryFile.relPath,
    previewPath: preview ? preview.relPath : null,
    tags,
    supportsAudio: Boolean(projectJson?.general?.supportsaudioprocessing),
    propertiesSchema: schema,
    userProperties: defaults,
    sourceName,
    filesToStore: dirFiles
  };
}

function buildVideoCandidate(title, entryFile, dirFiles, projectJson, sourceName) {
  const preview = findPreviewInDir(dirFiles, projectJson?.preview);
  const { schema, defaults } = extractPropertiesDefaults(projectJson);
  const tags = Array.isArray(projectJson?.tags) ? projectJson.tags.map(String) : [];

  const filesToStore = [entryFile];
  if (preview && preview.relPath !== entryFile.relPath) {
    filesToStore.push(preview);
  }

  return {
    title,
    type: 'video',
    entryFile: entryFile.relPath,
    previewPath: preview ? preview.relPath : null,
    tags,
    propertiesSchema: schema,
    userProperties: defaults,
    sourceName,
    filesToStore
  };
}
