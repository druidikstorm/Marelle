// SPDX-License-Identifier: Apache-2.0
import { analysisSize, detect, isSpreadPair } from '../js/detector/panels.js';
import { PAGE_KINDS, canvasToBlob, makePage, makeSplitSpread, scanned } from '../js/demo/pages.js';
import { runFormatChecks } from './formats.js';

const SEEDS = [7, 19, 42];
const IOU_MIN = 0.75;
const params = new URLSearchParams(location.search);

function iou(a, b) {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ix <= 0 || iy <= 0) return 0;
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

async function analyse(canvas) {
  const bitmap = await createImageBitmap(await canvasToBlob(canvas));
  const { w, h } = analysisSize(bitmap.width, bitmap.height);
  const work = new OffscreenCanvas(w, h);
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return detect(ctx.getImageData(0, 0, w, h).data, w, h);
}

function evaluate(page, result) {
  const order = page.rtl ? result.rtlOrder.map((i) => result.panels[i]) : result.panels;
  const ious = page.truth.map((t, i) => (order[i] ? iou(t, order[i]) : 0));
  const worst = ious.length ? Math.min(...ious) : 0;
  const pass = order.length === page.truth.length && worst >= IOU_MIN && result.kind === page.kind;
  return { pass, count: order.length, expected: page.truth.length, worst: Math.round(worst * 100) / 100, kind: result.kind, order };
}

function drawOverlay(page, outcome) {
  const c = document.createElement('canvas');
  c.width = 380;
  c.height = Math.round((380 * page.canvas.height) / page.canvas.width);
  const ctx = c.getContext('2d');
  ctx.drawImage(page.canvas, 0, 0, c.width, c.height);
  ctx.lineWidth = 3;
  ctx.font = 'bold 22px system-ui';
  outcome.order.forEach((p, i) => {
    ctx.strokeStyle = '#ff2d7a';
    if (p.poly) {
      ctx.beginPath();
      p.poly.forEach(([x, y], k) => (k ? ctx.lineTo(x * c.width, y * c.height) : ctx.moveTo(x * c.width, y * c.height)));
      ctx.closePath();
      ctx.stroke();
    } else {
      ctx.strokeRect(p.x * c.width, p.y * c.height, p.w * c.width, p.h * c.height);
    }
    ctx.fillStyle = '#ff2d7a';
    ctx.fillRect(p.x * c.width + 4, p.y * c.height + 4, 30, 28);
    ctx.fillStyle = '#fff';
    ctx.fillText(String(i + 1), p.x * c.width + 10, p.y * c.height + 26);
  });
  return c;
}

function show(page, outcome, label, ms) {
  const fig = document.createElement('figure');
  fig.className = outcome.pass ? 'pass' : 'fail';
  fig.append(drawOverlay(page, outcome));
  const cap = document.createElement('figcaption');
  cap.textContent = `${label} — ${outcome.count}/${outcome.expected} cases, IoU min ${outcome.worst}, ${outcome.kind}, ${ms} ms`;
  fig.append(cap);
  document.getElementById('grid').append(fig);
}

const rows = [];

async function runCase(kind, seed, degraded) {
  const page = makePage(kind, seed);
  if (degraded) page.canvas = scanned(page.canvas, seed);
  const result = await analyse(page.canvas);
  const outcome = evaluate(page, result);
  rows.push({ ...outcome, page: kind, seed, degraded, order: undefined, ms: result.ms, score: result.score , attempts: result.attempts, boxes: result.panels.map((p) => [p.x, p.y, p.w, p.h].join(' ')) });
  if (!outcome.pass || params.has('all')) show(page, outcome, `${kind} #${seed}${degraded ? ' scan' : ''}`, result.ms);
  return outcome.pass;
}

async function runSplitPairs() {
  const out = [];
  for (const seed of SEEDS) {
    const [left, right] = makeSplitSpread(seed);
    const a = await analyse(left);
    const b = await analyse(right);
    out.push({ name: `paire #${seed}`, pass: isSpreadPair(a, b, false) });
    out.push({ name: `paire manga #${seed}`, pass: isSpreadPair(b, a, true) });
    // Deux planches ordinaires ne doivent pas être prises pour une double page.
    const c = await analyse(makePage('grille-blanche', seed).canvas);
    const d = await analyse(makePage('fond-perdu', seed).canvas);
    out.push({ name: `non-paire #${seed}`, pass: !isSpreadPair(c, d, false) });
    const e = await analyse(makePage('pleine-page', seed).canvas);
    const f = await analyse(makePage('pleine-page', seed + 1).canvas);
    out.push({ name: `pleines pages distinctes #${seed}`, pass: !isSpreadPair(e, f, false) });
  }
  return out;
}

const summary = document.getElementById('summary');
let pass = 0;
let total = 0;
for (const kind of PAGE_KINDS) {
  for (const seed of SEEDS) {
    for (const degraded of [false, true]) {
      total++;
      if (await runCase(kind, seed, degraded)) pass++;
      summary.textContent = `${pass}/${total}…`;
    }
  }
}
const pairs = await runSplitPairs();
const pairPass = pairs.filter((p) => p.pass).length;
const times = rows.map((r) => r.ms).sort((a, b) => a - b);
const report = {
  pass,
  total,
  pairPass,
  pairTotal: pairs.length,
  pairFails: pairs.filter((p) => !p.pass).map((p) => p.name),
  medianMs: times[Math.floor(times.length / 2)],
  maxMs: times[times.length - 1],
  details: rows.filter((r) => !r.pass).slice(0, 40).map((r) => ({ c: `${r.page}#${r.seed}${r.degraded ? 's' : ''}`, a: r.attempts, b: r.boxes })),
  fails: rows.filter((r) => !r.pass).map((r) => `${r.page}#${r.seed}${r.degraded ? ' scan' : ''}: ${r.count}/${r.expected} iou=${r.worst} ${r.kind} score=${r.score}`),
};
report.formats = await runFormatChecks();
const formatsOk = report.formats.filter((f) => f.ok).length;
summary.textContent = `Planches : ${pass}/${total} · Doubles pages coupées : ${pairPass}/${pairs.length} · Formats : ${formatsOk}/${report.formats.length} · médiane ${report.medianMs} ms, max ${report.maxMs} ms`;
window.__report = report;
