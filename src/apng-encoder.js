/**
 * Pure-JS Animated PNG (APNG) encoder built from browser-compressed PNG frames.
 * Uses native canvas.toBlob('image/png') for fast zlib compression and assembles
 * valid PNG + acTL + fcTL + fdAT + IEND chunks.
 */

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(typeBytes, dataBytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    crc = CRC_TABLE[(crc ^ typeBytes[i]) & 0xff] ^ (crc >>> 8);
  }
  for (let i = 0; i < dataBytes.length; i++) {
    crc = CRC_TABLE[(crc ^ dataBytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function asciiBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
  return out;
}

function makeChunk(typeStr, data) {
  const typeBytes = asciiBytes(typeStr);
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + len, crc32(typeBytes, data), false);
  return out;
}

function parsePngChunks(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 8; // Skip PNG signature
  let ihdr = null;
  const idats = [];

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    const data = bytes.slice(dataStart, dataEnd);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;

    offset = dataEnd + 4;
  }

  return { ihdr, idats };
}

function makeAcTL(numFrames, numPlays = 0) {
  const data = new Uint8Array(8);
  const view = new DataView(data.buffer);
  view.setUint32(0, numFrames, false);
  view.setUint32(4, numPlays, false);
  return makeChunk('acTL', data);
}

function makeFcTL(seq, width, height, delayNum, delayDen) {
  const data = new Uint8Array(26);
  const view = new DataView(data.buffer);
  view.setUint32(0, seq, false);
  view.setUint32(4, width, false);
  view.setUint32(8, height, false);
  view.setUint32(12, 0, false); // x_offset
  view.setUint32(16, 0, false); // y_offset
  view.setUint16(20, delayNum, false);
  view.setUint16(22, delayDen, false);
  data[24] = 0; // dispose_op: APNG_DISPOSE_OP_NONE
  data[25] = 0; // blend_op: APNG_BLEND_OP_SOURCE
  return makeChunk('fcTL', data);
}

function makeFdAT(seq, idatPayload) {
  const data = new Uint8Array(4 + idatPayload.length);
  const view = new DataView(data.buffer);
  view.setUint32(0, seq, false);
  data.set(idatPayload, 4);
  return makeChunk('fdAT', data);
}

export function canvasToPngBuffer(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('Canvas toBlob failed'));
        return;
      }
      resolve(await blob.arrayBuffer());
    }, 'image/png');
  });
}

function uint8ToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Encodes an array of PNG ArrayBuffers (all matching dimensions) into an APNG data URL.
 */
export function encodeApngDataUrl(frameBuffers, width, height, delayMs = 85) {
  if (!frameBuffers.length) {
    throw new Error('No frames provided for APNG');
  }

  const parsedFrames = frameBuffers.map(parsePngChunks);
  const firstIhdr = parsedFrames[0].ihdr;
  if (!firstIhdr) {
    throw new Error('Invalid PNG frame: missing IHDR');
  }

  const parts = [PNG_SIG, makeChunk('IHDR', firstIhdr), makeAcTL(parsedFrames.length, 0)];
  let seq = 0;

  for (let i = 0; i < parsedFrames.length; i++) {
    parts.push(makeFcTL(seq++, width, height, delayMs, 1000));
    const idats = parsedFrames[i].idats;
    if (i === 0) {
      for (const idat of idats) {
        parts.push(makeChunk('IDAT', idat));
      }
    } else {
      for (const idat of idats) {
        parts.push(makeFdAT(seq++, idat));
      }
    }
  }

  parts.push(makeChunk('IEND', new Uint8Array(0)));

  let totalLen = 0;
  for (const p of parts) totalLen += p.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.length;
  }

  return `data:image/png;base64,${uint8ToBase64(out)}`;
}
