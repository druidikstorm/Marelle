// SPDX-License-Identifier: Apache-2.0
// Lecteur ZIP minimal : ne lit que le répertoire central et l'entrée demandée,
// si bien qu'un album de plusieurs centaines de Mo ne passe jamais en mémoire.
import { t } from '../i18n.js';

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
// Garde-fous contre les archives piégées (« bombes » de décompression, répertoire géant).
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 20000;
const MAX_PAGE_BYTES = 256 * 1024 * 1024;

async function bytes(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

async function findEnd(blob) {
  const size = blob.size;
  const tail = Math.min(size, 66000);
  const view = await bytes(blob, size - tail, size);
  for (let i = tail - 22; i >= 0; i--) {
    if (view.getUint32(i, true) !== EOCD) continue;
    let count = view.getUint16(i + 10, true);
    let dirSize = view.getUint32(i + 12, true);
    let dirOffset = view.getUint32(i + 16, true);
    if (dirOffset === 0xffffffff || count === 0xffff) {
      if (i < 20 || view.getUint32(i - 20, true) !== ZIP64_LOCATOR) throw new Error(t('err.zip'));
      const at = Number(view.getBigUint64(i - 12, true));
      const z = await bytes(blob, at, at + 56);
      count = Number(z.getBigUint64(32, true));
      dirSize = Number(z.getBigUint64(40, true));
      dirOffset = Number(z.getBigUint64(48, true));
    }
    return { count, dirSize, dirOffset };
  }
  throw new Error(t('err.zip'));
}

export async function readZipEntries(blob) {
  const { count, dirSize, dirOffset } = await findEnd(blob);
  if (dirSize > MAX_DIRECTORY_BYTES || count > MAX_ENTRIES || dirOffset + dirSize > blob.size) throw new Error(t('err.tooLarge'));
  const view = await bytes(blob, dirOffset, dirOffset + dirSize);
  const decoder = new TextDecoder();
  const entries = [];
  let p = 0;
  for (let i = 0; i < count && p + 46 <= view.byteLength; i++) {
    if (view.getUint32(p, true) !== CENTRAL) break;
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    let packed = view.getUint32(p + 20, true);
    let offset = view.getUint32(p + 42, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const name = decoder.decode(new Uint8Array(view.buffer, p + 46, nameLen));
    let unpacked = view.getUint32(p + 24, true);
    // Champ étendu ZIP64 : les valeurs présentes suivent l'ordre taille, taille compressée, position.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const tag = view.getUint16(e, true);
      const len = view.getUint16(e + 2, true);
      if (tag === 1) {
        let q = e + 4;
        if (unpacked === 0xffffffff) { unpacked = Number(view.getBigUint64(q, true)); q += 8; }
        if (packed === 0xffffffff) { packed = Number(view.getBigUint64(q, true)); q += 8; }
        if (offset === 0xffffffff) offset = Number(view.getBigUint64(q, true));
      }
      e += 4 + len;
    }
    entries.push({ name, method, packed, unpacked, offset, encrypted: (flags & 1) !== 0 });
    p = extraEnd + commentLen;
  }
  return entries;
}

export async function readZipEntry(blob, entry, type) {
  if (entry.encrypted) throw new Error(t('err.password'));
  if (entry.unpacked > MAX_PAGE_BYTES || entry.offset + 30 > blob.size) throw new Error(t('err.tooLarge'));
  const head = await bytes(blob, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new Error(t('err.zipEntry'));
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  if (start + entry.packed > blob.size) throw new Error(t('err.zipEntry'));
  const raw = blob.slice(start, start + entry.packed);
  if (entry.method === 0) return new Blob([raw], { type });
  if (entry.method !== 8) throw new Error(t('err.zipMethod', { method: entry.method }));
  // La taille annoncée peut mentir : on compte ce qui sort réellement.
  const reader = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel();
      throw new Error(t('err.tooLarge'));
    }
    chunks.push(value);
  }
  return new Blob(chunks, { type });
}
