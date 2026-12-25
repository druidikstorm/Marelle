// SPDX-License-Identifier: Apache-2.0
// Le « zoom intelligent » : traduit les cases d'une planche en suite de cadrages,
// selon la taille de la case et celle de l'écran. Pur calcul, sans DOM.

// Hauteur typique d'une ligne de texte de BD, rapportée à la hauteur de page.
const TEXT_HEIGHT_RATIO = 0.012;
const READABLE_CSS_PX = 11;
const MAX_STEPS_PER_PANEL = 4;
const STEP_OVERLAP = 0.15;
const MAX_UPSCALE = 2.5;
const MAX_ZOOM_OVER_PAGE = 4;
const PAN_TOLERANCE = 0.8;

// Du score de confiance à la force du zoom (0 : page entière, 1 : case plein écran).
const CONFIDENCE_FULL = 0.6;
const CONFIDENCE_LOW = 0.2;
const MIN_ZOOM_STRENGTH = 0.25;

export const TEXT_SIZES = { small: 0.8, normal: 1, large: 1.25 };

export function zoomStrength(confidence) {
  const t = Math.max(0, Math.min(1, (confidence - CONFIDENCE_LOW) / (CONFIDENCE_FULL - CONFIDENCE_LOW)));
  return MIN_ZOOM_STRENGTH + (1 - MIN_ZOOM_STRENGTH) * t;
}

export function fitScale(sheetW, sheetH, viewW, viewH) {
  return Math.min(viewW / sheetW, viewH / sheetH);
}

export function pageStep(sheetW, sheetH, viewW, viewH) {
  return { cx: sheetW / 2, cy: sheetH / 2, scale: fitScale(sheetW, sheetH, viewW, viewH), panel: null };
}

// Échelle à partir de laquelle le texte reste lisible sur cet écran.
export function readableScale(pageH, textSize = 1) {
  return ((READABLE_CSS_PX * textSize) / (TEXT_HEIGHT_RATIO * pageH));
}

export function panelSteps(rect, panelIndex, sheet, view, opts) {
  const { sheetW, sheetH } = sheet;
  const { viewW, viewH } = view;
  const pad = Math.round(Math.min(viewW, viewH) * 0.025);
  const usableW = Math.max(1, viewW - 2 * pad);
  const usableH = Math.max(1, viewH - 2 * pad);

  const pageFit = fitScale(sheetW, sheetH, viewW, viewH);
  const maxScale = Math.max(pageFit, Math.min(pageFit * MAX_ZOOM_OVER_PAGE, MAX_UPSCALE));
  const fit = Math.min(usableW / rect.w, usableH / rect.h, maxScale);
  const readable = Math.min(readableScale(sheetH, opts.textSize), maxScale);
  const center = { cx: rect.x + rect.w / 2, cy: rect.y + rect.h / 2 };

  // Un léger manque de zoom vaut mieux qu'un balayage de quelques pixels.
  if (fit >= readable * PAN_TOLERANCE) {
    const full = Math.max(fit, pageFit);
    const strength = zoomStrength(opts.confidence);
    if (strength >= 1) return [{ ...center, scale: full, panel: panelIndex, confidence: opts.confidence }];
    // Case incertaine : moins de zoom, donc plus de contexte, sans passer sous le seuil de lisibilité.
    const scale = Math.max(pageFit ** (1 - strength) * full ** strength, Math.min(readable, full));
    return [{ ...keepInsidePage(center, scale, sheet, view), scale, panel: panelIndex, confidence: opts.confidence }];
  }

  // Case trop grande pour l'écran à taille lisible : on la parcourt en plusieurs cadrages.
  let scale = readable;
  let grid = stepGrid(rect, scale, usableW, usableH);
  while (grid.nx * grid.ny > MAX_STEPS_PER_PANEL && scale > fit) {
    scale = Math.max(fit, scale * 0.94);
    grid = stepGrid(rect, scale, usableW, usableH);
  }
  if (grid.nx * grid.ny === 1) return [{ ...center, scale: Math.max(fit, pageFit), panel: panelIndex, confidence: opts.confidence }];

  const seenW = usableW / scale;
  const seenH = usableH / scale;
  const xs = positions(rect.x, rect.w, seenW, grid.nx);
  const ys = positions(rect.y, rect.h, seenH, grid.ny);
  if (opts.rtl) xs.reverse();
  const steps = [];
  for (const cy of ys) {
    for (const cx of xs) steps.push({ cx, cy, scale, panel: panelIndex, confidence: opts.confidence });
  }
  return steps;
}

// Avec un zoom modéré, recentre le cadrage pour montrer de la page plutôt que du vide.
function keepInsidePage(center, scale, { sheetW, sheetH }, { viewW, viewH }) {
  const clampAxis = (c, size, seen) => (seen >= size ? size / 2 : Math.max(seen / 2, Math.min(size - seen / 2, c)));
  return { cx: clampAxis(center.cx, sheetW, viewW / scale), cy: clampAxis(center.cy, sheetH, viewH / scale) };
}

// La case est-elle déjà entièrement visible dans ce cadrage ?
function isVisibleIn(rect, step, { viewW, viewH }) {
  const halfW = viewW / step.scale / 2;
  const halfH = viewH / step.scale / 2;
  return rect.x >= step.cx - halfW && rect.x + rect.w <= step.cx + halfW
    && rect.y >= step.cy - halfH && rect.y + rect.h <= step.cy + halfH;
}

function stepGrid(rect, scale, usableW, usableH) {
  const count = (size, usable) => {
    const scaled = size * scale;
    if (scaled <= usable * 1.02) return 1;
    return Math.ceil((scaled - usable * STEP_OVERLAP) / (usable * (1 - STEP_OVERLAP)));
  };
  return { nx: count(rect.w, usableW), ny: count(rect.h, usableH) };
}

function positions(start, size, seen, n) {
  if (n <= 1) return [start + size / 2];
  const out = [];
  for (let i = 0; i < n; i++) out.push(start + seen / 2 + (i * (size - seen)) / (n - 1));
  return out;
}

// Illustration en double page : d'abord la vue d'ensemble, puis, si l'écran est trop
// étroit pour l'apprécier, un balayage à pleine hauteur dans le sens de lecture.
export function spreadSteps(sheet, view, opts) {
  const { sheetW, sheetH } = sheet;
  const { viewW, viewH } = view;
  const overview = pageStep(sheetW, sheetH, viewW, viewH);
  const fullHeight = viewH / sheetH;
  if (overview.scale >= fullHeight * 0.75) return [overview];
  const seen = viewW / fullHeight;
  const n = Math.min(4, Math.ceil((sheetW - seen * STEP_OVERLAP) / (seen * (1 - STEP_OVERLAP))));
  const xs = positions(0, sheetW, seen, n);
  if (opts.rtl) xs.reverse();
  return [overview, ...xs.map((cx) => ({ cx, cy: sheetH / 2, scale: fullHeight, panel: null }))];
}

export function buildSteps({ sheetW, sheetH, panels, isSpread, viewW, viewH, mode, rtl, overview, textSize }) {
  const sheet = { sheetW, sheetH };
  const view = { viewW, viewH };
  if (mode !== 'panels') return [pageStep(sheetW, sheetH, viewW, viewH)];
  if (isSpread) return spreadSteps(sheet, view, { rtl });
  if (panels.length <= 1) return [pageStep(sheetW, sheetH, viewW, viewH)];
  const steps = overview ? [pageStep(sheetW, sheetH, viewW, viewH)] : [];
  panels.forEach((p, i) => {
    const rect = { x: p.x * sheetW, y: p.y * sheetH, w: p.w * sheetW, h: p.h * sheetH };
    const confidence = p.confidence === undefined ? 1 : p.confidence;
    // Une case incertaine déjà visible en entier ne mérite pas un arrêt de plus.
    const last = steps[steps.length - 1];
    if (last && zoomStrength(confidence) < 1 && isVisibleIn(rect, last, view)) return;
    steps.push(...panelSteps(rect, i, sheet, view, { rtl, textSize, confidence }));
  });
  return steps;
}
