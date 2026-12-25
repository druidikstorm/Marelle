// SPDX-License-Identifier: Apache-2.0
// Le lecteur : charge les planches, enchaîne les cadrages calculés par plan.js,
// gère les gestes, le clavier et l'inspecteur de détection.
import { db } from './db.js';
import { openBookFile } from './formats/index.js';
import { analyzePage, dropPendingAnalyses } from './detector/service.js';
import { isSpreadPair } from './detector/panels.js';
import { TEXT_SIZES, buildSteps, pageStep } from './plan.js';
import { onSettingsChange, setSetting, settings } from './settings.js';
import { toast } from './library.js';
import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const CACHE_SIZE = 6;
const SAVE_DELAY_MS = 1500;
const SWIPE_PX = 50;
const TAP_PX = 10;

let els = null;
let onClose = () => {};
let session = null;

function pageCache(source) {
  const entries = new Map();
  const blobs = new Map();
  let closed = false;
  const blobOf = (i) => {
    if (closed) return Promise.reject(new Error('cancelled'));
    if (!blobs.has(i)) {
      const p = source.getPage(i).catch((error) => {
        blobs.delete(i);
        throw error;
      });
      blobs.set(i, p);
    }
    return blobs.get(i);
  };
  const evict = (keepNear) => {
    while (blobs.size > CACHE_SIZE) {
      let farthest = null;
      let distance = -1;
      for (const i of blobs.keys()) {
        const d = Math.abs(i - keepNear);
        if (d > distance) {
          distance = d;
          farthest = i;
        }
      }
      blobs.delete(farthest);
      const url = entries.get(farthest);
      if (url) URL.revokeObjectURL(url);
      entries.delete(farthest);
    }
  };
  return {
    blob: blobOf,
    async url(i) {
      const blob = await blobOf(i);
      if (closed) throw new Error('cancelled');
      if (!entries.has(i)) entries.set(i, URL.createObjectURL(blob));
      evict(i);
      return entries.get(i);
    },
    clear() {
      closed = true;
      for (const url of entries.values()) URL.revokeObjectURL(url);
      entries.clear();
      blobs.clear();
    },
  };
}

const DIAGNOSTICS = document.documentElement.dataset.edition !== 'public';

function inspectorOn() {
  return DIAGNOSTICS && settings.inspector;
}

function isRtl() {
  return (session.book.direction || settings.direction) === 'rtl';
}

// En mode page, les cases ne servent à rien : le modèle d'IA ne tourne pas.
function analysisOf(page) {
  const { cache } = session;
  return analyzePage(session.book.id, page, () => cache.blob(page), { light: session.mode === 'page' });
}

// Une « feuille » regroupe une page, ou deux si elles forment une même illustration.
async function pairAt(first) {
  if (first < 1 || first + 1 >= session.book.pageCount) return false;
  const rtl = isRtl();
  const [a, b] = await Promise.all([analysisOf(first), analysisOf(first + 1)]);
  return isSpreadPair(a, b, rtl);
}

function loadImage(url) {
  const img = new Image();
  img.src = url;
  return img.decode().then(() => img);
}

async function buildSheet(spec) {
  const rtl = isRtl();
  const [analyses, images] = await Promise.all([
    Promise.all(spec.pages.map(analysisOf)),
    Promise.all(spec.pages.map(async (p) => loadImage(await session.cache.url(p)))),
  ]);
  const order = spec.pages.length > 1 && rtl ? [1, 0] : spec.pages.map((_, i) => i);
  const H = images[order[0]].naturalHeight;
  let x = 0;
  const placed = order.map((i) => {
    const img = images[i];
    const w = (img.naturalWidth * H) / img.naturalHeight;
    const entry = { img, x, w };
    x += w;
    return entry;
  });
  const isPair = spec.pages.length > 1;
  const analysis = analyses[0];
  const panels = isPair ? [] : orderedPanels(analysis, rtl);
  const isSpread = isPair || analysis.kind === 'spread';
  return { ...spec, W: x, H, placed, panels, isSpread, isPair, analyses };
}

function orderedPanels(analysis, rtl) {
  if (!rtl) return analysis.panels;
  return analysis.rtlOrder.map((i) => analysis.panels[i]);
}

function viewSize() {
  const rect = els.viewport.getBoundingClientRect();
  return { viewW: Math.max(1, rect.width), viewH: Math.max(1, rect.height) };
}

function computeSteps(sheet) {
  return buildSteps({
    sheetW: sheet.W,
    sheetH: sheet.H,
    panels: sheet.panels,
    isSpread: sheet.isSpread,
    mode: session.mode,
    rtl: isRtl(),
    overview: settings.overview,
    textSize: TEXT_SIZES[settings.textSize] || 1,
    ...viewSize(),
  });
}

function mountSheet(sheet) {
  const stage = els.stage;
  const nodes = sheet.placed.map(({ img, x, w }) => {
    img.style.left = `${x}px`;
    img.style.width = `${w}px`;
    img.style.height = `${sheet.H}px`;
    img.alt = '';
    return img;
  });
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${sheet.W} ${sheet.H}`);
  svg.setAttribute('aria-hidden', 'true');
  const overlay = document.createElementNS(SVG_NS, 'g');
  svg.append(overlay);
  stage.replaceChildren(...nodes, svg);
  stage.style.width = `${sheet.W}px`;
  stage.style.height = `${sheet.H}px`;
  session.overlay = overlay;
}

function applyCamera(camera, animate) {
  const { viewW, viewH } = viewSize();
  const tx = viewW / 2 - camera.cx * camera.scale;
  const ty = viewH / 2 - camera.cy * camera.scale;
  els.stage.classList.toggle('animated', Boolean(animate));
  // Pas de translate3d ni de will-change : la page entière garderait une trame énorme en mémoire
  // graphique. Le navigateur promeut le calque tout seul le temps d'une transition.
  els.stage.style.transform = `translate(${tx}px, ${ty}px) scale(${camera.scale})`;
  session.camera = { cx: camera.cx, cy: camera.cy, scale: camera.scale };
}

function updateInspector() {
  const { overlay, sheet, stepIndex, steps } = session;
  els.hud.hidden = !inspectorOn();
  els.inspect.setAttribute('aria-pressed', String(inspectorOn()));
  if (!overlay) return;
  overlay.replaceChildren();
  if (!inspectorOn()) return;
  const size = Math.max(sheet.W, sheet.H);
  const current = steps[stepIndex] ? steps[stepIndex].panel : null;
  sheet.panels.forEach((p, i) => {
    const pts = (p.poly || [[p.x, p.y], [p.x + p.w, p.y], [p.x + p.w, p.y + p.h], [p.x, p.y + p.h]])
      .map(([x, y]) => `${x * sheet.W},${y * sheet.H}`)
      .join(' ');
    const shape = document.createElementNS(SVG_NS, 'polygon');
    shape.setAttribute('points', pts);
    shape.setAttribute('class', `inspect-panel${i === current ? ' current' : ''}`);
    shape.setAttribute('stroke-width', size * 0.003);
    overlay.append(shape);
    const badge = document.createElementNS(SVG_NS, 'circle');
    const r = size * 0.016;
    const cx = p.x * sheet.W + r * 1.4;
    const cy = p.y * sheet.H + r * 1.4;
    badge.setAttribute('cx', cx);
    badge.setAttribute('cy', cy);
    badge.setAttribute('r', r);
    const confidence = p.confidence === undefined ? 1 : p.confidence;
    badge.setAttribute('fill', confidence >= 0.6 ? '#0f9d58' : confidence > 0.2 ? '#f29900' : '#d93025');
    const num = document.createElementNS(SVG_NS, 'text');
    num.setAttribute('x', cx);
    num.setAttribute('y', cy + r * 0.42);
    num.setAttribute('text-anchor', 'middle');
    num.setAttribute('font-size', r * 1.2);
    num.setAttribute('class', 'inspect-num');
    num.textContent = String(i + 1);
    overlay.append(badge, num);
  });
  const a = sheet.analyses[0];
  const { viewW, viewH } = viewSize();
  const step = steps[stepIndex];
  els.hud.textContent = [
    t('hud.type', { type: sheet.isPair ? t('hud.pair') : a.kind, count: sheet.panels.length }),
    t('hud.source', { source: t(a.source === 'model' ? 'hud.model' : 'hud.classic'), ms: a.modelMs ? ` (${a.modelMs} ms)` : '', score: a.score }),
    t('hud.analysis', { ms: a.ms, width: a.width, height: a.height }),
    t('hud.screen', { width: Math.round(viewW), height: Math.round(viewH), zoom: step ? step.scale.toFixed(2) : '-', step: stepIndex + 1, steps: steps.length }),
    t('hud.confidence', { value: step && step.confidence !== undefined ? step.confidence.toFixed(2) : '-' }),
  ].join('\n');
}

function updateBars() {
  const { sheet, stepIndex, steps, book } = session;
  const first = sheet.pages[0] + 1;
  const last = sheet.pages[sheet.pages.length - 1] + 1;
  els.pos.textContent = `${first === last ? first : `${first}-${last}`} / ${book.pageCount}`;
  els.slider.max = book.pageCount;
  els.slider.value = first;
  // Le curseur suit le sens de lecture : en manga, le début est à droite.
  els.slider.dir = isRtl() ? 'rtl' : 'ltr';
  const step = steps[stepIndex];
  let label = '';
  if (session.mode === 'panels' && step) {
    if (step.panel !== null) label = t('reader.panel', { index: step.panel + 1, total: sheet.panels.length });
    else if (sheet.isSpread) label = t('reader.spread');
    else if (sheet.panels.length <= 1) label = t('reader.fullPage');
    else label = t('reader.wholePage');
  }
  els.step.textContent = label;
  $('mode-panels').setAttribute('aria-pressed', String(session.mode === 'panels'));
  $('mode-page').setAttribute('aria-pressed', String(session.mode === 'page'));
  els.dir.textContent = t(isRtl() ? 'direction.rtl' : 'direction.ltr');
  els.dir.dataset.rtl = String(isRtl());
}

function showStep(animate) {
  const step = session.steps[session.stepIndex];
  applyCamera(step, animate);
  updateBars();
  updateInspector();
}

function saveProgress(page) {
  const { book } = session;
  book.page = page;
  book.lastReadAt = Date.now();
  clearTimeout(session.saveTimer);
  session.saveTimer = setTimeout(() => db.putBook(book), SAVE_DELAY_MS);
}

function flushProgress() {
  if (!session) return;
  clearTimeout(session.saveTimer);
  db.putBook(session.book);
}

function prefetch(sheet) {
  const { book, cache } = session;
  const next = sheet.pages[sheet.pages.length - 1] + 1;
  for (const page of [next, next + 1]) {
    if (page < book.pageCount) {
      cache.url(page).catch(() => {});
      analysisOf(page).catch(() => {});
    }
  }
}

// Une seule demande couvre la recherche de la double page et son affichage.
// En avançant, la page précédente a déjà été lue et ne fait pas partie de la feuille.
async function showSheet(page, { forward = false, edge = 'first', direction = 0 } = {}) {
  const opened = session;
  const token = ++opened.token;
  const stillWanted = () => session === opened && token === opened.token;
  opened.pending = true;
  clearTimeout(opened.busyTimer);
  opened.busyTimer = setTimeout(() => {
    if (stillWanted()) els.busy.hidden = false;
  }, 180);
  try {
    let pages = [page];
    if (!forward && await pairAt(page - 1)) {
      pages = [page - 1, page];
    } else {
      if (!stillWanted()) return;
      if (await pairAt(page)) pages = [page, page + 1];
    }
    if (!stillWanted()) return;
    const sheet = await buildSheet({ pages });
    if (!stillWanted()) return;
    session.sheet = sheet;
    session.steps = computeSteps(sheet);
    session.stepIndex = edge === 'last' ? session.steps.length - 1 : 0;
    mountSheet(sheet);
    showStep(false);
    if (direction && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      els.stage.parentElement.animate(
        [{ opacity: 0.25, transform: `translateX(${direction * 26}px)` }, { opacity: 1, transform: 'none' }],
        { duration: 200, easing: 'ease-out' },
      );
    }
    saveProgress(sheet.pages[0]);
    prefetch(sheet);
  } catch (error) {
    if (stillWanted()) toast(t('reader.pageUnreadable', { message: error.message }), true);
  } finally {
    if (stillWanted()) {
      clearTimeout(opened.busyTimer);
      els.busy.hidden = true;
      opened.pending = false;
    }
  }
}

async function next() {
  if (!session || !session.sheet || session.pending) return;
  if (session.free) return resetFreeView();
  if (session.stepIndex < session.steps.length - 1) {
    session.stepIndex++;
    showStep(true);
    return;
  }
  const after = session.sheet.pages[session.sheet.pages.length - 1] + 1;
  if (after >= session.book.pageCount) {
    toast(t('reader.lastPage'));
    return;
  }
  return showSheet(after, { forward: true, direction: isRtl() ? -1 : 1 });
}

async function previous() {
  if (!session || !session.sheet || session.pending) return;
  if (session.free) return resetFreeView();
  if (session.stepIndex > 0) {
    session.stepIndex--;
    showStep(true);
    return;
  }
  const before = session.sheet.pages[0] - 1;
  if (before < 0) {
    toast(t('reader.firstPage'));
    return;
  }
  return showSheet(before, { edge: 'last', direction: isRtl() ? 1 : -1 });
}

function resetFreeView() {
  session.free = false;
  showStep(true);
}

function goToSide(side) {
  // Le côté où se trouve la suite dépend du sens de lecture.
  const forward = side === 'right' ? !isRtl() : isRtl();
  return forward ? next() : previous();
}

function rebuild(keepPanel = true) {
  if (!session || !session.sheet) return;
  const previousStep = session.steps[session.stepIndex];
  session.steps = computeSteps(session.sheet);
  let index = 0;
  if (keepPanel && previousStep && previousStep.panel !== null) {
    const found = session.steps.findIndex((s) => s.panel === previousStep.panel);
    if (found >= 0) index = found;
  }
  session.stepIndex = index;
  session.free = false;
  showStep(false);
}

// Le sens de lecture change l'ordre des cases et l'appariement des pages.
async function reloadSheet() {
  if (!session || !session.sheet) return;
  return showSheet(session.sheet.pages[0]);
}

function setMode(mode) {
  setSetting('readerMode', mode);
}

function toggleDirection() {
  const { book } = session;
  book.direction = isRtl() ? 'ltr' : 'rtl';
  db.putBook(book);
  reloadSheet();
}

function toggleUi(force) {
  els.reader.classList.toggle('ui-hidden', force);
}

function zoomAt(clientX, clientY, factor) {
  const rect = els.viewport.getBoundingClientRect();
  const { cx, cy, scale } = session.camera;
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const { sheet } = session;
  const min = pageStep(sheet.W, sheet.H, rect.width, rect.height).scale;
  const target = Math.min(Math.max(min, scale * factor), Math.max(min * 8, 4));
  // Le point sous le curseur reste immobile.
  const worldX = cx + (px - rect.width / 2) / scale;
  const worldY = cy + (py - rect.height / 2) / scale;
  session.free = true;
  applyCamera({ cx: worldX - (px - rect.width / 2) / target, cy: worldY - (py - rect.height / 2) / target, scale: target }, false);
}

function panBy(dx, dy) {
  const { cx, cy, scale } = session.camera;
  session.free = true;
  applyCamera({ cx: cx - dx / scale, cy: cy - dy / scale, scale }, false);
}

function bindGestures() {
  const view = els.viewport;
  const pointers = new Map();
  let gesture = null;
  let lastCenterTap = 0;
  let centerTimer = null;

  view.addEventListener('pointerdown', (event) => {
    if (!session) return;
    view.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      gesture = { type: 'drag', startX: event.clientX, startY: event.clientY, moved: 0, lastX: event.clientX, lastY: event.clientY, panning: session.free };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { type: 'pinch', distance: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  });

  view.addEventListener('pointermove', (event) => {
    if (!gesture || !pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (gesture.type === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.distance > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, distance / gesture.distance);
      gesture.distance = distance;
    } else if (gesture.type === 'drag') {
      gesture.moved = Math.max(gesture.moved, Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY));
      if (gesture.panning) panBy(event.clientX - gesture.lastX, event.clientY - gesture.lastY);
      gesture.lastX = event.clientX;
      gesture.lastY = event.clientY;
    }
  });

  const finish = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (!gesture) return;
    if (gesture.type === 'pinch') {
      if (pointers.size === 0) gesture = null;
      return;
    }
    const drag = gesture;
    gesture = null;
    if (event.type === 'pointercancel' || drag.panning && drag.moved > TAP_PX) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.moved > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
      // Le doigt pousse la page : glisser vers la gauche découvre ce qui est à droite.
      goToSide(dx < 0 ? 'right' : 'left');
      return;
    }
    if (drag.moved > TAP_PX) return;

    const rect = view.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    if (ratio < 0.3) goToSide('left');
    else if (ratio > 0.7) goToSide('right');
    else {
      const now = performance.now();
      if (now - lastCenterTap < 280) {
        clearTimeout(centerTimer);
        lastCenterTap = 0;
        if (session.free) resetFreeView();
        else zoomAt(event.clientX, event.clientY, 2);
      } else {
        lastCenterTap = now;
        const opened = session;
        centerTimer = setTimeout(() => {
          if (session === opened) toggleUi();
        }, 280);
      }
    }
  };
  view.addEventListener('pointerup', finish);
  view.addEventListener('pointercancel', finish);

  view.addEventListener('wheel', (event) => {
    if (!session || !session.sheet) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.01));
    } else if (session.free) {
      panBy(-event.deltaX, -event.deltaY);
    } else {
      // L'inertie d'un trackpad envoie une longue rafale : un seul saut par rafale.
      const now = performance.now();
      const isNewBurst = now - (session.lastWheel || 0) > 180;
      session.lastWheel = now;
      if (!isNewBurst || Math.abs(event.deltaY) + Math.abs(event.deltaX) < 4) return;
      if (event.deltaY + event.deltaX > 0) next();
      else previous();
    }
  }, { passive: false });
}

function bindKeys() {
  addEventListener('keydown', (event) => {
    if (!session || document.querySelector('dialog[open]')) return;
    if (event.target === els.slider && event.key.startsWith('Arrow')) return;
    switch (event.key) {
      case 'ArrowRight': goToSide('right'); break;
      case 'ArrowLeft': goToSide('left'); break;
      case 'ArrowDown': case ' ': case 'PageDown': next(); break;
      case 'ArrowUp': case 'PageUp': previous(); break;
      case 'Escape': closeReader(); break;
      case 'm': case 'M': setMode(session.mode === 'panels' ? 'page' : 'panels'); break;
      case 'd': case 'D': toggleDirection(); break;
      case 'i': case 'I':
        if (DIAGNOSTICS) setSetting('inspector', !settings.inspector);
        break;
      case 'u': case 'U': toggleUi(); break;
      case 'f': case 'F':
        if (document.fullscreenElement) document.exitFullscreen();
        else els.reader.requestFullscreen().catch(() => {});
        break;
      default: return;
    }
    event.preventDefault();
  });
}

export function initReader({ close }) {
  onClose = close;
  els = {
    reader: $('reader'),
    viewport: $('viewport'),
    stage: $('stage'),
    busy: $('busy'),
    pos: $('reader-pos'),
    slider: $('reader-slider'),
    step: $('reader-step'),
    dir: $('dir-toggle'),
    inspect: $('inspect-toggle'),
    hud: $('hud'),
  };
  $('reader-back').addEventListener('click', closeReader);
  $('mode-panels').addEventListener('click', () => setMode('panels'));
  $('mode-page').addEventListener('click', () => setMode('page'));
  els.dir.addEventListener('click', toggleDirection);
  els.inspect.addEventListener('click', () => setSetting('inspector', !settings.inspector));
  els.slider.addEventListener('change', () => {
    if (!session) return;
    showSheet(Number(els.slider.value) - 1);
  });
  els.slider.addEventListener('input', () => {
    els.pos.textContent = `${els.slider.value} / ${session.book.pageCount}`;
  });
  bindGestures();
  bindKeys();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushProgress();
  });
  new ResizeObserver(() => {
    if (session) rebuild();
  }).observe(els.viewport);

  onSettingsChange((name, value) => {
    if (!session) return;
    if (name === 'language') {
      if (session.sheet) {
        updateBars();
        updateInspector();
      }
    } else if (name === 'readerMode') {
      session.mode = value;
      // Revenir au mode cases demande une vraie analyse des pages.
      if (value === 'panels' && session.sheet && session.sheet.analyses.some((a) => a.light)) reloadSheet();
      else rebuild();
    } else if (name === 'direction') {
      reloadSheet();
    } else if (name === 'overview' || name === 'textSize') {
      rebuild();
    } else if (name === 'inspector') {
      updateInspector();
    }
  });
}

export async function openReader(bookId) {
  const book = await db.getBook(bookId);
  const file = await db.getFile(bookId);
  if (!book || !file) throw new Error(t('err.bookMissing'));
  const source = await openBookFile(file);

  session = {
    book,
    source,
    cache: pageCache(source),
    mode: settings.readerMode,
    token: 0,
    sheet: null,
    steps: [],
    stepIndex: 0,
    free: false,
  };
  document.body.dataset.view = 'reader';
  els.reader.hidden = false;
  els.reader.classList.remove('ui-hidden');
  $('reader-title').textContent = book.title;
  els.stage.replaceChildren();
  els.viewport.focus({ preventScroll: true });
  const opened = session;
  await showSheet(Math.min(book.page, book.pageCount - 1));
  if (session !== opened || !opened.sheet) return;
  opened.uiTimer = setTimeout(() => {
    if (session === opened) toggleUi(true);
  }, 2600);
}

export function isReaderOpen() {
  return Boolean(session);
}

export function closeReader() {
  if (!session) return;
  const current = session;
  session = null;
  clearTimeout(current.saveTimer);
  clearTimeout(current.uiTimer);
  clearTimeout(current.busyTimer);
  els.busy.hidden = true;
  db.putBook(current.book).finally(() => onClose());
  dropPendingAnalyses();
  current.cache.clear();
  current.source.close();
  els.reader.hidden = true;
  document.body.dataset.view = 'library';
  if (document.fullscreenElement) document.exitFullscreen();
}
