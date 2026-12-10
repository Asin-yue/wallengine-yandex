/**
 * Pure-JS unpacker for Wallpaper Engine .pkg archive files (PKGV0001..PKGV0023+).
 */

function normEntryPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

/**
 * Unpacks a .pkg ArrayBuffer into a Map of normalized relative path -> entry descriptor.
 * @param {ArrayBuffer} buffer
 * @returns {{ version: string, entries: Map<string, { path: string, size: number, readBytes: () => Uint8Array, readText: () => string }> }}
 */
export function unpackPkgBuffer(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  let offset = 0;

  if (buffer.byteLength < 12) {
    throw new Error('Invalid .pkg file: too small');
  }

  const verLen = view.getUint32(offset, true);
  offset += 4;
  if (verLen === 0 || verLen > 64 || offset + verLen + 4 > buffer.byteLength) {
    throw new Error('Invalid .pkg header');
  }

  const version = decoder.decode(bytes.subarray(offset, offset + verLen));
  offset += verLen;
  if (!version.startsWith('PKG')) {
    throw new Error(`Unsupported .pkg magic: ${version}`);
  }

  const entryCount = view.getUint32(offset, true);
  offset += 4;

  const rawEntries = [];
  for (let i = 0; i < entryCount; i++) {
    if (offset + 4 > buffer.byteLength) break;
    const nameLen = view.getUint32(offset, true);
    offset += 4;
    if (nameLen > 1024 || offset + nameLen + 8 > buffer.byteLength) {
      throw new Error('Corrupted .pkg entry table');
    }
    const name = normEntryPath(decoder.decode(bytes.subarray(offset, offset + nameLen)));
    offset += nameLen;
    const relOffset = view.getUint32(offset, true);
    const length = view.getUint32(offset + 4, true);
    offset += 8;
    rawEntries.push({ name, relOffset, length });
  }

  const dataStart = offset;
  const entries = new Map();

  for (const item of rawEntries) {
    const start = dataStart + item.relOffset;
    const end = Math.min(buffer.byteLength, start + item.length);
    if (start < dataStart || start > buffer.byteLength) continue;

    entries.set(item.name, {
      path: item.name,
      size: Math.max(0, end - start),
      readBytes: () => bytes.subarray(start, end),
      readText: () => decoder.decode(bytes.subarray(start, end))
    });
  }

  return { version, entries };
}
