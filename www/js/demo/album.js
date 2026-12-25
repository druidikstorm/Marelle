// SPDX-License-Identifier: Apache-2.0
// Album de démonstration : un vrai fichier CBZ fabriqué à la volée à partir des
// planches synthétiques, qui emprunte le même chemin d'import qu'une BD réelle.
import { canvasToBlob, makePage, makeSplitSpread } from './pages.js';

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, seed = 0) {
  let c = ~seed;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

// ZIP sans compression : les JPEG sont déjà compressés.
export function buildZip(files) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, bytes } of files) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(local.buffer, nameBytes, bytes);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, bytes.length, true);
    dir.setUint32(24, bytes.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(dir.buffer, nameBytes);
    offset += 30 + nameBytes.length + bytes.length;
  }
  const dirSize = central.reduce((sum, c) => sum + c.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

export async function pageBytes(canvas) {
  return new Uint8Array(await (await canvasToBlob(canvas)).arrayBuffer());
}

const SEQUENCE = [
  'couverture-sur-blanc',
  'grille-blanche',
  'gouttieres-noires',
  'colonne-haute',
  'bulle-a-cheval',
  'double-illustration',
  'fond-colore',
  'double-avec-cases',
  'fond-perdu',
  'manga-obliques',
  'petites-cases',
];

export async function makeDemoAlbum() {
  const canvases = SEQUENCE.map((kind, i) => makePage(kind, 7 + i * 3).canvas);
  canvases.splice(7, 0, ...makeSplitSpread(31));
  const files = [];
  for (let i = 0; i < canvases.length; i++) {
    files.push({ name: `page-${String(i + 1).padStart(3, '0')}.jpg`, bytes: await pageBytes(canvases[i]) });
    canvases[i].width = 0;
  }
  return new File([buildZip(files)], 'Marelle demo.cbz', { type: 'application/zip' });
}
