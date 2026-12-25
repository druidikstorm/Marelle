// SPDX-License-Identifier: Apache-2.0
// Fabrique de vraies archives RAR4, RAR5 (mode stocké) et PDF, puis les relit par le
// chemin d'import de l'application. Le décodage compressé est celui du code officiel d'unrar.
import { openBookFile } from '../js/formats/index.js';
import { crc32, buildZip, pageBytes } from '../js/demo/album.js';
import { makePage } from '../js/demo/pages.js';

const enc = new TextEncoder();

function concat(parts) {
  const size = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function rar4(files) {
  const block = (type, flags, body) => {
    const size = 7 + body.length;
    const head = new Uint8Array(size);
    const v = new DataView(head.buffer);
    v.setUint8(2, type);
    v.setUint16(3, flags, true);
    v.setUint16(5, size, true);
    head.set(body, 7);
    v.setUint16(0, crc32(head.subarray(2)) & 0xffff, true);
    return head;
  };
  const parts = [new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])];
  parts.push(block(0x73, 0, new Uint8Array(6)));
  for (const { name, bytes } of files) {
    const nameBytes = enc.encode(name);
    const body = new Uint8Array(25 + nameBytes.length);
    const v = new DataView(body.buffer);
    v.setUint32(0, bytes.length, true);
    v.setUint32(4, bytes.length, true);
    v.setUint8(8, 2);
    v.setUint32(9, crc32(bytes), true);
    v.setUint32(13, 0x4d610000, true);
    v.setUint8(17, 20);
    v.setUint8(18, 0x30);
    v.setUint16(19, nameBytes.length, true);
    v.setUint32(21, 0x20, true);
    body.set(nameBytes, 25);
    parts.push(block(0x74, 0x8000, body), bytes);
  }
  parts.push(block(0x7b, 0x4000, new Uint8Array(0)));
  return new Blob(parts);
}

function vint(value) {
  const out = [];
  let v = value;
  while (v >= 0x80) {
    out.push((v % 128) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

function rar5(files) {
  const block = (fields) => {
    const content = new Uint8Array(fields);
    const size = new Uint8Array(vint(content.length));
    const hashed = concat([size, content]);
    const head = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, crc32(hashed), true);
    return concat([head, hashed]);
  };
  const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const parts = [new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])];
  parts.push(block([...vint(1), ...vint(0), ...vint(0)]));
  for (const { name, bytes } of files) {
    const nameBytes = enc.encode(name);
    parts.push(block([
      ...vint(2), ...vint(2), ...vint(bytes.length),
      ...vint(4), ...vint(bytes.length), ...vint(0x20), ...u32(crc32(bytes)),
      ...vint(0), ...vint(0), ...vint(nameBytes.length), ...nameBytes,
    ]), bytes);
  }
  parts.push(block([...vint(5), ...vint(0), ...vint(0)]));
  return new Blob(parts);
}

async function pdf(canvases) {
  const objects = [];
  const count = canvases.length;
  const kids = canvases.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  objects.push(enc.encode('<< /Type /Catalog /Pages 2 0 R >>'));
  objects.push(enc.encode(`<< /Type /Pages /Count ${count} /Kids [${kids}] >>`));
  for (let i = 0; i < count; i++) {
    const { width, height } = canvases[i];
    const jpeg = await pageBytes(canvases[i]);
    const n = 3 + i * 3;
    objects.push(enc.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`));
    objects.push(concat([
      enc.encode(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
      jpeg,
      enc.encode('\nendstream'),
    ]));
    const content = enc.encode(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);
    objects.push(concat([enc.encode(`<< /Length ${content.length} >>\nstream\n`), content, enc.encode('\nendstream')]));
  }
  const parts = [enc.encode('%PDF-1.4\n')];
  let offset = parts[0].length;
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(offset);
    const chunk = concat([enc.encode(`${i + 1} 0 obj\n`), obj, enc.encode('\nendobj\n')]);
    parts.push(chunk);
    offset += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  parts.push(enc.encode(xref));
  return new Blob(parts, { type: 'application/pdf' });
}

async function check(label, blob, expectedFormat, expectedPages) {
  try {
    const source = await openBookFile(blob);
    const page = await source.getPage(expectedPages - 1);
    const bitmap = await createImageBitmap(page);
    const ok = source.format === expectedFormat && source.pageCount === expectedPages && bitmap.width > 100;
    const out = { label, ok, format: source.format, pages: source.pageCount, width: bitmap.width, height: bitmap.height };
    source.close();
    return out;
  } catch (error) {
    return { label, ok: false, error: String(error.message || error) };
  }
}

export async function makeFixtures() {
  const kinds = ['grille-blanche', 'gouttieres-noires', 'manga-colonne-droite'];
  const canvases = kinds.map((k) => makePage(k, 5).canvas);
  const files = [];
  for (let i = 0; i < canvases.length; i++) files.push({ name: `p${i + 1}.jpg`, bytes: await pageBytes(canvases[i]) });
  return [
    new File([rar4(files)], 'Essai RAR4.cbr'),
    new File([rar5(files)], 'Essai RAR5.cbr'),
    new File([await pdf(canvases)], 'Essai PDF.pdf', { type: 'application/pdf' }),
  ];
}

export async function runFormatChecks() {
  const canvases = ['grille-blanche', 'gouttieres-noires', 'colonne-haute'].map((k) => makePage(k, 5).canvas);
  const files = [];
  // Noms dans le désordre et bruit d'archive : le tri naturel et le filtrage doivent suivre.
  const names = ['page10.jpg', 'page2.jpg', 'page1.jpg'];
  for (let i = 0; i < canvases.length; i++) files.push({ name: names[i], bytes: await pageBytes(canvases[i]) });
  const withNoise = [...files, { name: '__MACOSX/._page1.jpg', bytes: new Uint8Array(4) }, { name: 'info.txt', bytes: enc.encode('note') }];
  const results = [
    await check('CBZ', buildZip(withNoise), 'CBZ', 3),
    await check('CBR (RAR4)', rar4(files), 'CBR', 3),
    await check('CBR (RAR5)', rar5(files), 'CBR', 3),
    await check('PDF', await pdf(canvases), 'PDF', 3),
    await check('.cbr qui est un ZIP', new File([buildZip(files)], 'faux.cbr'), 'CBZ', 3),
  ];
  try {
    await openBookFile(new Blob([enc.encode('ceci n est pas une BD')]));
    results.push({ label: 'fichier invalide refusé', ok: false });
  } catch (error) {
    results.push({ label: 'fichier invalide refusé', ok: true, message: error.message });
  }
  return results;
}
