/**
 * Pure-JS decoder for Wallpaper Engine .tex files (TEXV0005 / TEXI0001 / TEXB0001-0004).
 * Supports embedded PNG/JPEG/GIF/WebP/MP4, LZ4 block decompression, RGBA8888, RG88, R8,
 * and BC1/BC2/BC3 (DXT1/DXT3/DXT5) block decompression.
 */

const TEX_FORMAT = {
  RGBA8888: 0,
  DXT5: 4,
  DXT3: 6,
  DXT1: 7,
  RG88: 8,
  R8: 9
};

function readNullTermAscii(bytes, start) {
  let end = start;
  while (end < bytes.length && bytes[end] !== 0) end++;
  let str = '';
  for (let i = start; i < end; i++) {
    str += String.fromCharCode(bytes[i]);
  }
  return { str, next: end + 1 };
}

/**
 * Pure-JS LZ4 raw block decompressor (used by TEXB0002+ mipmaps).
 */
export function decompressLz4Block(src, expectedSize) {
  const dst = new Uint8Array(expectedSize);
  let sIdx = 0;
  let dIdx = 0;

  while (sIdx < src.length) {
    const token = src[sIdx++];

    let litLen = token >>> 4;
    if (litLen === 15) {
      let extra;
      do {
        if (sIdx >= src.length) break;
        extra = src[sIdx++];
        litLen += extra;
      } while (extra === 255);
    }

    if (litLen > 0) {
      const copyEnd = Math.min(sIdx + litLen, src.length);
      for (let i = sIdx; i < copyEnd && dIdx < dst.length; i++) {
        dst[dIdx++] = src[i];
      }
      sIdx = copyEnd;
    }

    if (sIdx >= src.length || dIdx >= dst.length) break;

    const matchOffset = src[sIdx] | (src[sIdx + 1] << 8);
    sIdx += 2;
    if (matchOffset === 0) break;

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let extra;
      do {
        if (sIdx >= src.length) break;
        extra = src[sIdx++];
        matchLen += extra;
      } while (extra === 255);
    }

    let matchPos = dIdx - matchOffset;
    if (matchPos < 0) matchPos = 0;
    for (let i = 0; i < matchLen && dIdx < dst.length; i++) {
      dst[dIdx++] = dst[matchPos++];
    }
  }

  return dst;
}

function rgb565ToRgb(c) {
  const r = ((c >> 11) & 0x1f);
  const g = ((c >> 5) & 0x3f);
  const b = (c & 0x1f);
  return [
    (r << 3) | (r >> 2),
    (g << 2) | (g >> 4),
    (b << 3) | (b >> 2)
  ];
}

function decodeDxt1Block(src, offset, dst, texW, texH, bx, by, hasBinaryAlpha = true) {
  const c0 = src[offset] | (src[offset + 1] << 8);
  const c1 = src[offset + 2] | (src[offset + 3] << 8);
  const bits =
    src[offset + 4] |
    (src[offset + 5] << 8) |
    (src[offset + 6] << 16) |
    (src[offset + 7] << 24);

  const [r0, g0, b0] = rgb565ToRgb(c0);
  const [r1, g1, b1] = rgb565ToRgb(c1);

  const colors = [
    [r0, g0, b0, 255],
    [r1, g1, b1, 255],
    [0, 0, 0, 255],
    [0, 0, 0, 255]
  ];

  if (!hasBinaryAlpha || c0 > c1) {
    colors[2] = [((2 * r0 + r1) / 3) | 0, ((2 * g0 + g1) / 3) | 0, ((2 * b0 + b1) / 3) | 0, 255];
    colors[3] = [((r0 + 2 * r1) / 3) | 0, ((g0 + 2 * g1) / 3) | 0, ((b0 + 2 * b1) / 3) | 0, 255];
  } else {
    colors[2] = [((r0 + r1) >> 1), ((g0 + g1) >> 1), ((b0 + b1) >> 1), 255];
    colors[3] = [0, 0, 0, 0];
  }

  for (let py = 0; py < 4; py++) {
    const y = by * 4 + py;
    if (y >= texH) continue;
    for (let px = 0; px < 4; px++) {
      const x = bx * 4 + px;
      if (x >= texW) continue;
      const code = (bits >>> ((py * 4 + px) * 2)) & 0x03;
      const col = colors[code];
      const pIdx = (y * texW + x) * 4;
      dst[pIdx] = col[0];
      dst[pIdx + 1] = col[1];
      dst[pIdx + 2] = col[2];
      dst[pIdx + 3] = col[3];
    }
  }
}

function decodeDxt3(src, texW, texH) {
  const dst = new Uint8ClampedArray(texW * texH * 4);
  const blocksW = Math.max(1, Math.ceil(texW / 4));
  const blocksH = Math.max(1, Math.ceil(texH / 4));
  let off = 0;

  for (let by = 0; by < blocksH; by++) {
    for (let bx = 0; bx < blocksW; bx++) {
      if (off + 16 > src.length) break;
      decodeDxt1Block(src, off + 8, dst, texW, texH, bx, by, false);
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= texH) continue;
        const rowAlpha = src[off + py * 2] | (src[off + py * 2 + 1] << 8);
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= texW) continue;
          const a4 = (rowAlpha >>> (px * 4)) & 0x0f;
          dst[(y * texW + x) * 4 + 3] = (a4 << 4) | a4;
        }
      }
      off += 16;
    }
  }
  return dst;
}

function decodeDxt5(src, texW, texH) {
  const dst = new Uint8ClampedArray(texW * texH * 4);
  const blocksW = Math.max(1, Math.ceil(texW / 4));
  const blocksH = Math.max(1, Math.ceil(texH / 4));
  let off = 0;

  for (let by = 0; by < blocksH; by++) {
    for (let bx = 0; bx < blocksW; bx++) {
      if (off + 16 > src.length) break;
      const a0 = src[off];
      const a1 = src[off + 1];
      const alphas = [a0, a1, 0, 0, 0, 0, 0, 0];
      if (a0 > a1) {
        for (let k = 1; k <= 6; k++) {
          alphas[1 + k] = (((7 - k) * a0 + k * a1) / 7) | 0;
        }
      } else {
        for (let k = 1; k <= 4; k++) {
          alphas[1 + k] = (((5 - k) * a0 + k * a1) / 5) | 0;
        }
        alphas[6] = 0;
        alphas[7] = 255;
      }

      // 48-bit 3-bit alpha indices across bytes 2..7
      const lo = src[off + 2] | (src[off + 3] << 8) | (src[off + 4] << 16);
      const hi = src[off + 5] | (src[off + 6] << 8) | (src[off + 7] << 16);

      decodeDxt1Block(src, off + 8, dst, texW, texH, bx, by, false);

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= texH) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= texW) continue;
          const idx = py * 4 + px;
          const bitOff = idx * 3;
          let aCode;
          if (bitOff < 24) {
            aCode = bitOff <= 21
              ? (lo >>> bitOff) & 0x07
              : ((lo >>> bitOff) | (hi << (24 - bitOff))) & 0x07;
          } else {
            aCode = (hi >>> (bitOff - 24)) & 0x07;
          }
          dst[(y * texW + x) * 4 + 3] = alphas[aCode];
        }
      }
      off += 16;
    }
  }
  return dst;
}

function decodeDxt1(src, texW, texH) {
  const dst = new Uint8ClampedArray(texW * texH * 4);
  const blocksW = Math.max(1, Math.ceil(texW / 4));
  const blocksH = Math.max(1, Math.ceil(texH / 4));
  let off = 0;

  for (let by = 0; by < blocksH; by++) {
    for (let bx = 0; bx < blocksW; bx++) {
      if (off + 8 > src.length) break;
      decodeDxt1Block(src, off, dst, texW, texH, bx, by, true);
      off += 8;
    }
  }
  return dst;
}

function detectContainerMagic(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { kind: 'image', mimeType: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg' };
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { kind: 'image', mimeType: 'image/gif' };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { kind: 'image', mimeType: 'image/webp' };
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'image', mimeType: 'image/bmp' };
  }
  // MP4 box ('ftyp' at byte 4)
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    return { kind: 'video', mimeType: 'video/mp4' };
  }
  return null;
}

async function rgbaToPngBlob(rgba, srcW, srcH, cropW, cropH) {
  const w = Math.max(1, Math.min(srcW, cropW || srcW));
  const h = Math.max(1, Math.min(srcH, cropH || srcH));

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = srcW;
  fullCanvas.height = srcH;
  const fullCtx = fullCanvas.getContext('2d');
  fullCtx.putImageData(new ImageData(rgba, srcW, srcH), 0, 0);

  let targetCanvas = fullCanvas;
  if (w !== srcW || h !== srcH) {
    targetCanvas = document.createElement('canvas');
    targetCanvas.width = w;
    targetCanvas.height = h;
    targetCanvas.getContext('2d').drawImage(fullCanvas, 0, 0, w, h, 0, 0, w, h);
  }

  return new Promise((resolve, reject) => {
    targetCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode decoded texture to PNG'));
    }, 'image/png');
  });
}

/**
 * Decodes a Wallpaper Engine .tex binary buffer into an image or MP4 video Blob.
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {Promise<{ kind: 'image'|'video', mimeType: string, blob: Blob, width: number, height: number }>}
 */
export async function decodeTexBuffer(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const texv = readNullTermAscii(bytes, 0);
  if (!texv.str.startsWith('TEXV')) {
    throw new Error(`Invalid .tex header: ${texv.str}`);
  }
  const texi = readNullTermAscii(bytes, texv.next);
  if (!texi.str.startsWith('TEXI')) {
    throw new Error(`Invalid .tex TEXI section: ${texi.str}`);
  }

  let off = texi.next;
  const format = view.getInt32(off, true); off += 4;
  const flags = view.getUint32(off, true); off += 4;
  const texW = view.getInt32(off, true); off += 4;
  const texH = view.getInt32(off, true); off += 4;
  const imgW = view.getInt32(off, true); off += 4;
  const imgH = view.getInt32(off, true); off += 4;
  off += 4; // unkInt

  const texb = readNullTermAscii(bytes, off);
  if (!texb.str.startsWith('TEXB')) {
    throw new Error(`Invalid .tex TEXB section: ${texb.str}`);
  }
  off = texb.next;

  const texbVer = parseInt(texb.str.slice(4), 10) || 1;
  const _imageCount = view.getUint32(off, true); off += 4;
  if (texbVer >= 3) {
    off += 4; // freeImageFormat
  }
  let isVideoMp4 = false;
  if (texbVer >= 4) {
    isVideoMp4 = view.getUint32(off, true) === 1;
    off += 4;
  }

  const _mipmapCount = view.getUint32(off, true); off += 4;
  const mipW = view.getInt32(off, true); off += 4;
  const mipH = view.getInt32(off, true); off += 4;

  let isLz4 = 0;
  let uncompressedSize = 0;
  let byteCount = 0;

  if (texbVer >= 2) {
    isLz4 = view.getUint32(off, true); off += 4;
    uncompressedSize = view.getUint32(off, true); off += 4;
    byteCount = view.getUint32(off, true); off += 4;
  } else {
    byteCount = view.getUint32(off, true); off += 4;
  }

  let payload = bytes.subarray(off, Math.min(bytes.length, off + byteCount));
  if (isLz4 === 1 && uncompressedSize > 0) {
    payload = decompressLz4Block(payload, uncompressedSize);
  }

  const container = detectContainerMagic(payload);
  if (container) {
    return {
      kind: container.kind,
      mimeType: container.mimeType,
      blob: new Blob([payload], { type: container.mimeType }),
      width: imgW || mipW || texW,
      height: imgH || mipH || texH
    };
  }

  if (isVideoMp4 || (flags & 32) !== 0) {
    return {
      kind: 'video',
      mimeType: 'video/mp4',
      blob: new Blob([payload], { type: 'video/mp4' }),
      width: imgW || mipW || texW,
      height: imgH || mipH || texH
    };
  }

  const w = mipW || texW || imgW;
  const h = mipH || texH || imgH;
  let rgba = null;

  if (format === TEX_FORMAT.RGBA8888) {
    const expected = w * h * 4;
    rgba = new Uint8ClampedArray(expected);
    rgba.set(payload.subarray(0, expected));
  } else if (format === TEX_FORMAT.R8) {
    rgba = new Uint8ClampedArray(w * h * 4);
    const len = Math.min(payload.length, w * h);
    for (let i = 0; i < len; i++) {
      const v = payload[i];
      const p = i * 4;
      rgba[p] = 255;
      rgba[p + 1] = 255;
      rgba[p + 2] = 255;
      rgba[p + 3] = v;
    }
  } else if (format === TEX_FORMAT.RG88) {
    // Decode RG88 as luminance + alpha so 2-channel masks/sprites never render bright green
    rgba = new Uint8ClampedArray(w * h * 4);
    const len = Math.min(Math.floor(payload.length / 2), w * h);
    for (let i = 0; i < len; i++) {
      const lum = payload[i * 2];
      const alpha = payload[i * 2 + 1];
      const p = i * 4;
      rgba[p] = lum;
      rgba[p + 1] = lum;
      rgba[p + 2] = lum;
      rgba[p + 3] = alpha;
    }
  } else if (format === TEX_FORMAT.DXT1) {
    rgba = decodeDxt1(payload, w, h);
  } else if (format === TEX_FORMAT.DXT3) {
    rgba = decodeDxt3(payload, w, h);
  } else if (format === TEX_FORMAT.DXT5) {
    rgba = decodeDxt5(payload, w, h);
  } else {
    throw new Error(`Unsupported .tex pixel format: ${format}`);
  }

  const pngBlob = await rgbaToPngBlob(rgba, w, h, imgW || w, imgH || h);
  return {
    kind: 'image',
    mimeType: 'image/png',
    blob: pngBlob,
    width: imgW || w,
    height: imgH || h
  };
}
