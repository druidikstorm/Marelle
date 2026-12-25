// SPDX-License-Identifier: Apache-2.0
// Ouvre un album quel que soit son format. Le contenu fait foi plutôt que
// l'extension : beaucoup de .cbr sont en réalité des ZIP, et inversement.
import './polyfills.js';
import { t } from '../i18n.js';
import { readZipEntries, readZipEntry } from './zip.js';

const IMAGE_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

// Ordre des pages : indépendant de la langue choisie.
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function imageType(name) {
  const clean = name.replace(/\\/g, '/');
  const base = clean.split('/').pop();
  if (base.startsWith('.') || clean.includes('__MACOSX/')) return null;
  return IMAGE_TYPES[base.split('.').pop().toLowerCase()] || null;
}

async function sniff(blob) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const text = String.fromCharCode(...head);
  if (text.startsWith('PK')) return 'zip';
  if (text.startsWith('Rar!')) return 'rar';
  if (text.startsWith('%PDF')) return 'pdf';
  throw new Error(t('err.format'));
}

const MAX_PIXELS = 150e6;

// Une image de quelques Ko peut demander des Go une fois décodée : on lit ses dimensions avant.
function declaredPixels(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47) return view.getUint32(16) * view.getUint32(20);
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49) return view.getUint16(6, true) * view.getUint16(8, true);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 0;
  // JPEG : on parcourt les segments jusqu'à celui qui décrit l'image.
  let p = 2;
  while (p + 9 < bytes.length && bytes[p] === 0xff) {
    const marker = bytes[p + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return view.getUint16(p + 5) * view.getUint16(p + 7);
    }
    p += 2 + view.getUint16(p + 2);
  }
  return 0;
}

async function checkedPage(blob) {
  const head = new Uint8Array(await blob.slice(0, 256 * 1024).arrayBuffer());
  if (declaredPixels(head) > MAX_PIXELS) throw new Error(t('err.tooLarge'));
  return blob;
}

async function openZip(blob) {
  const entries = (await readZipEntries(blob))
    .map((entry) => ({ entry, type: imageType(entry.name) }))
    .filter((e) => e.type)
    .sort((a, b) => collator.compare(a.entry.name, b.entry.name));
  if (!entries.length) throw new Error(t('err.noImages'));
  return {
    format: 'CBZ',
    pageCount: entries.length,
    getPage: async (i) => checkedPage(await readZipEntry(blob, entries[i].entry, entries[i].type)),
    close() {},
  };
}

async function openRar(blob) {
  const worker = new Worker(new URL('./rar.worker.js', import.meta.url), { type: 'module' });
  const calls = new Map();
  let nextId = 1;
  const failAll = (message) => {
    for (const call of calls.values()) call.reject(new Error(message));
    calls.clear();
  };
  worker.onmessage = ({ data }) => {
    const call = calls.get(data.id);
    calls.delete(data.id);
    if (!call) return;
    if (data.error) call.reject(new Error(t(data.error, data.params)));
    else call.resolve(data);
  };
  worker.onerror = (event) => failAll(event.message || t('err.rarDecoder'));
  // Une archive « solide » impose de tout redécompresser jusqu'à la page voulue : on sérialise.
  let chain = Promise.resolve();
  let closed = false;
  const call = (message, transfer) => {
    const next = chain.then(
      () =>
        new Promise((resolve, reject) => {
          if (closed) return reject(new Error('cancelled'));
          const id = nextId++;
          calls.set(id, { resolve, reject });
          worker.postMessage({ ...message, id }, transfer || []);
        }),
    );
    chain = next.catch(() => {});
    return next;
  };

  try {
    const buffer = await blob.arrayBuffer();
    const { names } = await call({ op: 'open', buffer }, [buffer]);
    const pages = names
      .map((name) => ({ name, type: imageType(name) }))
      .filter((p) => p.type)
      .sort((a, b) => collator.compare(a.name, b.name));
    if (!pages.length) throw new Error(t('err.noImages'));
    return {
      format: 'CBR',
      pageCount: pages.length,
      getPage: async (i) => {
        const { bytes } = await call({ op: 'read', name: pages[i].name });
        return checkedPage(new Blob([bytes], { type: pages[i].type }));
      },
      close() {
        // Un worker arrêté ne répondra plus. Libérer aussi la file d'analyse du lecteur.
        closed = true;
        failAll('cancelled');
        worker.terminate();
      },
    };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

const PDF_LONG_SIDE = 2400;
const PDF_MIN_LONG_SIDE = 1600;
const PDF_CHUNK = 1 << 20;

// Inutile de rendre plus fin que ce que l'écran peut montrer : moins de calcul, moins de mémoire.
function pdfLongSide() {
  const physical = Math.max(screen.width, screen.height) * (devicePixelRatio || 1);
  return Math.min(PDF_LONG_SIDE, Math.max(PDF_MIN_LONG_SIDE, physical));
}

async function openPdf(blob) {
  const base = new URL('../../vendor/pdfjs/', import.meta.url).href;
  const pdfjs = await import(`${base}pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.js', import.meta.url).href;
  // Le fichier est lu morceau par morceau : un gros PDF n'est jamais chargé entier en mémoire.
  const head = new Uint8Array(await blob.slice(0, PDF_CHUNK).arrayBuffer());
  const range = new pdfjs.PDFDataRangeTransport(blob.size, head);
  range.requestDataRange = (begin, end) => {
    blob.slice(begin, end).arrayBuffer().then((chunk) => range.onDataRange(begin, new Uint8Array(chunk)));
  };
  const task = pdfjs.getDocument({
    range,
    length: blob.size,
    rangeChunkSize: PDF_CHUNK,
    disableAutoFetch: true,
    disableStream: true,
    isEvalSupported: false,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    if (error && error.name === 'PasswordException') throw new Error(t('err.pdfPassword'));
    throw error;
  }
  return {
    format: 'PDF',
    pageCount: doc.numPages,
    getPage: async (i) => {
      const page = await doc.getPage(i + 1);
      const unit = page.getViewport({ scale: 1 });
      const scale = pdfLongSide() / Math.max(unit.width, unit.height);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      page.cleanup();
      return new Promise((resolve, reject) => {
        canvas.toBlob((out) => (out ? resolve(out) : reject(new Error(t('err.pdfRender')))), 'image/jpeg', 0.92);
      });
    },
    close: () => task.destroy(),
  };
}

export async function openBookFile(blob) {
  const kind = await sniff(blob);
  if (kind === 'zip') return openZip(blob);
  if (kind === 'rar') return openRar(blob);
  return openPdf(blob);
}
