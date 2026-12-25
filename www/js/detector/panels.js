// SPDX-License-Identifier: Apache-2.0
// Détection des cases d'une planche. Module pur (aucune dépendance au DOM),
// utilisable dans un worker comme dans le banc d'essai.
//
// Principe :
//   1. Couleur(s) de fond candidates, lues sur le pourtour de la page.
//   2. Inondation depuis le pourtour : les gouttières, connectées à la marge,
//      sont effacées ; ce qui reste, ce sont les cases (les bulles blanches
//      enfermées dans une case ne sont pas atteintes).
//   3. Coupes des blocs restants : bandes droites ou obliques qui traversent
//      un bloc (bulle à cheval sur une gouttière, gouttière noire sur marge
//      blanche...).
//   4. Plusieurs variantes sont notées, la mieux notée gagne. Si aucune n'est
//      crédible, la page est traitée comme une illustration pleine page.

export const DETECTOR_VERSION = 31;

const COLOR_TOL = 32;
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const SINGLE_SCORE = 0.6;
const PLAUSIBLE_SCORE = 0.7;
const BIG_BLOCK = 0.3;
// Seuils de la recherche de cadres, réglés sur des planches annotées.
export const FRAME_TUNING = { rectSide: 0.5, rectMean: 0.75, rectMinArea: 0.02, partialLength: 10, panelMinArea: 0.04 };
const CLEAN_PAGE_MIN_AREA = 0.015;
const GAP_MARGIN = 3;
export const CONTINUITY = { maxGap: 5, minAligned: 0.85, maxBgInGap: 0.3, colorTol: 30, minAgree: 0.7, minAgreeSuspect: 0.4, minVariance: 400 };
export const MODEL_TUNING = { leftovers: true };
const MISSED_CONFIDENCE = 0.35;
const LINE_COVERAGE = 0.5;

// Résolution de travail : les doubles pages gardent assez de détail par page.
export function analysisSize(width, height) {
  const longSide = width / height > 1.15 ? 1500 : 1000;
  const ratio = Math.min(1, longSide / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * ratio)), h: Math.max(1, Math.round(height * ratio)) };
}

export function detect(rgba, w, h) {
  const started = now();
  const ctx = makeContext(rgba, w, h);
  const candidates = backgroundCandidates(ctx);
  const unit = Math.min(w, h) / 100;
  const closeRadii = [0, Math.max(2, Math.round(unit * 0.7))];

  let best = null;
  const attempts = [];
  for (const bg of candidates) {
    for (const closeR of closeRadii) {
      const attempt = segment(ctx, bg, closeR);
      attempts.push(`rgb(${bg.join(',')}) f${closeR}: ${attempt.panels.length} cases, ${round(attempt.score)}${attempt.reject ? ` (${attempt.reject})` : ''}`);
      if (!best || attempt.score > best.score) best = attempt;
      // La fermeture peut souder de vraies cases : elle ne sert qu'à sauver un résultat médiocre.
      if (attempt.score >= PLAUSIBLE_SCORE) break;
    }
    // Le fond le plus présent sur le pourtour prime : une trame grise ne doit pas le supplanter.
    if (best && best.score >= PLAUSIBLE_SCORE) break;
  }

  const spread = w / h > 1.15;
  let panels = best ? best.panels : [];
  let score = best ? best.score : 0;
  const whole = { x: 0, y: 0, w, h, poly: null };

  if (!panels.length || score < SINGLE_SCORE) panels = [whole];
  // Une case qui occupe presque toute la page, c'est une illustration, même avec des débris autour.
  const areaOf = (p) => p.w * p.h;
  const largest = Math.max(...panels.map(areaOf));
  const hasFramed = panels.some((p) => p.framed);
  if ((largest >= 0.8 * w * h && !hasFramed) || (panels.length === 1 && largest >= 0.6 * w * h)) panels = [whole];
  // Une double page coupée seulement à la pliure reste une seule illustration.
  const foldOnly = spread && panels.length === 2 && panels.every((p) => areaOf(p) >= 0.35 * w * h)
    && panels.some((p) => Math.abs(p.x + p.w - w / 2) < 0.04 * w);
  if (foldOnly) panels = [whole];
  const leftovers = panels.length > 1 ? leftoverPanels(ctx, panels, best.bg) : [];
  leftovers.forEach((p) => { p.leftover = true; });
  panels = [...panels, ...leftovers];
  // Une séparation nette par les gouttières est fiable d'emblée ; seule la découpe par traits,
  // ou celle d'une double page, doit faire ses preuves.
  const trusted = !spread && !(best && best.usedFrameLines);
  if (panels.length > 1) {
    panels.forEach((p) => {
      p.evidence = panelEvidence(ctx, p, panels, best.bg);
      p.confidence = panelConfidence(p.evidence, trusted);
    });
  }

  const ordered = orderPanels(panels, w, spread);
  const rtlOrdered = orderPanels(panels, w, spread, true);
  const bg = best ? best.bg : WHITE;
  const single = ordered.length === 1;

  return {
    version: DETECTOR_VERSION,
    kind: spread ? (single ? 'spread' : 'spread-panels') : single ? 'single' : 'panels',
    usedFrameLines: Boolean(best && best.usedFrameLines),
    source: 'classic',
    // Les cases sont stockées dans l'ordre occidental ; rtlOrder donne l'ordre manga.
    panels: ordered.map((p) => normalize(p, w, h)),
    rtlOrder: rtlOrdered.map((p) => ordered.indexOf(p)),
    bg,
    score: round(score),
    closeR: best ? best.closeR : 0,
    attempts,
    edges: edgeSignatures(ctx, bg),
    ms: Math.round(now() - started),
  };
}

// Ce dont la page a besoin hors découpage : couleur de fond et signature des bords (doubles pages).
export function pageSignature(rgba, w, h) {
  const ctx = makeContext(rgba, w, h);
  const bg = backgroundCandidates(ctx)[0] || WHITE;
  return { version: DETECTOR_VERSION, bg, score: 1, closeR: 0, attempts: [], edges: edgeSignatures(ctx, bg), usedFrameLines: false, source: 'classic' };
}

// Une case à cheval sur la pliure, analysée moitié par moitié, revient en deux morceaux.
function mergeAcrossFold(panels, width, height) {
  if (width / height <= 1.15) return panels;
  const fold = width / 2;
  const near = width * 0.02;
  const out = panels.slice();
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < out.length; j++) {
      const a = out[i];
      const b = out[j];
      if (i === j || Math.abs(a.x + a.w - fold) > near || Math.abs(b.x - fold) > near) continue;
      const shared = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (shared < 0.8 * Math.max(a.h, b.h)) continue;
      const y1 = Math.max(a.y + a.h, b.y + b.h);
      const y = Math.min(a.y, b.y);
      out[i] = { x: a.x, y, w: b.x + b.w - a.x, h: y1 - y, confidence: Math.max(a.confidence, b.confidence) };
      out.splice(j, 1);
      i = -1;
      break;
    }
  }
  return out;
}

// Remplace les cases par celles du modèle.
// `pixels` est l'image de travail du détecteur : elle sert à repérer ce que le modèle a oublié.
export function applyModelPanels(result, modelPanels, width, height, pixels) {
  const clipped = modelPanels.map((p) => {
    const x = Math.max(0, p.x);
    const y = Math.max(0, p.y);
    return { x: x * width, y: y * height, w: Math.min(p.w - (x - p.x), 1 - x) * width, h: Math.min(p.h - (y - p.y), 1 - y) * height, confidence: p.confidence };
  });
  let panels = mergeAcrossFold(clipped, width, height);
  const spread = width / height > 1.15;
  // Une seule case, ou aucune, qui occupe l'essentiel : c'est une illustration en pleine page.
  const biggest = Math.max(0, ...panels.map((p) => p.w * p.h)) / (width * height);
  if (panels.length === 0 || (panels.length === 1 && biggest >= 0.5)) {
    return {
      ...result,
      kind: spread ? 'spread' : 'single',
      panels: [{ x: 0, y: 0, w: 1, h: 1, poly: null, confidence: 1 }],
      rtlOrder: [0],
      source: 'model',
    };
  }
  if (pixels && MODEL_TUNING.leftovers) {
    const ratioX = pixels.w / width;
    const ratioY = pixels.h / height;
    const scaled = panels.map((p) => ({ x: p.x * ratioX, y: p.y * ratioY, w: p.w * ratioX, h: p.h * ratioY }));
    const ctx = makeContext(pixels.rgba, pixels.w, pixels.h);
    // Ce que le modèle a oublié serait sauté à la lecture : on le lit quand même, en zoomant moins.
    const missed = leftoverPanels(ctx, scaled, result.bg).map((p) => ({
      x: p.x / ratioX, y: p.y / ratioY, w: p.w / ratioX, h: p.h / ratioY, confidence: MISSED_CONFIDENCE,
    }));
    panels = [...panels, ...missed];
  }
  const ordered = orderPanels(panels, width, spread);
  const rtlOrdered = orderPanels(panels, width, spread, true);
  return {
    ...result,
    kind: spread ? 'spread-panels' : 'panels',
    panels: ordered.map((p) => ({ ...normalize(p, width, height), confidence: round(p.confidence) })),
    rtlOrder: rtlOrdered.map((p) => ordered.indexOf(p)),
    source: 'model',
  };
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function round(v) {
  return Math.round(v * 1000) / 1000;
}

function normalize(p, w, h) {
  return {
    x: round(p.x / w),
    y: round(p.y / h),
    w: round(p.w / w),
    h: round(p.h / h),
    poly: p.poly ? p.poly.map(([x, y]) => [round(x / w), round(y / h)]) : null,
    evidence: p.evidence || null,
    confidence: p.confidence === undefined ? 1 : p.confidence,
  };
}

function makeContext(rgba, w, h) {
  const n = w * h;
  const masks = new Map();
  const near = (color) => {
    const key = color.join(',');
    if (masks.has(key)) return masks.get(key);
    const m = new Uint8Array(n);
    const [r, g, b] = color;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const d = Math.max(Math.abs(rgba[j] - r), Math.abs(rgba[j + 1] - g), Math.abs(rgba[j + 2] - b));
      m[i] = d <= COLOR_TOL ? 1 : 0;
    }
    masks.set(key, m);
    return m;
  };
  return { rgba, w, h, n, near, unit: Math.min(w, h) / 100 };
}

// Couleurs dominantes du pourtour, par ordre d'importance.
function backgroundCandidates({ rgba, w, h }) {
  const t = Math.max(2, Math.round(Math.min(w, h) * 0.012));
  const bins = new Map();
  let total = 0;
  const add = (x, y) => {
    const j = (y * w + x) * 4;
    const r = rgba[j];
    const g = rgba[j + 1];
    const b = rgba[j + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) || { r: 0, g: 0, b: 0, n: 0 };
    bin.r += r;
    bin.g += g;
    bin.b += b;
    bin.n++;
    bins.set(key, bin);
    total++;
  };
  for (let y = 0; y < h; y++) {
    const edgeRow = y < t || y >= h - t;
    for (let x = 0; x < w; x++) {
      if (!edgeRow && x === t) x = w - t;
      add(x, y);
    }
  }
  const sorted = [...bins.values()].sort((a, b) => b.n - a.n);
  const merged = [];
  for (const bin of sorted) {
    const color = [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n];
    const target = merged.find((m) => colorDist(m.color, color) <= COLOR_TOL);
    if (target) target.n += bin.n;
    else merged.push({ color, n: bin.n });
  }
  return merged
    .filter((m) => m.n / total >= 0.12)
    .slice(0, 3)
    .map((m) => m.color.map(Math.round));
}

function colorDist(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

// Une variante complète : fond + rayon de fermeture → cases notées.
function segment(ctx, bg, closeR) {
  const { w, h, n, unit } = ctx;
  const bgMask = ctx.near(bg);

  // La fermeture de l'encre rebouche les cadres ouverts et soude les traits épars
  // des cases sans cadre.
  let barrier = new Uint8Array(n);
  for (let i = 0; i < n; i++) barrier[i] = bgMask[i] ? 0 : 1;
  if (closeR > 0) barrier = close(barrier, w, h, closeR);

  const fg = floodFromBorder(barrier, w, h, Math.max(2, Math.round(unit * 1.2)));
  const sharpness = boundarySharpness(ctx, fg);
  if (sharpness < 0.55) return { bg, closeR, panels: [], score: 0, reject: `frontière floue ${round(sharpness)}` };
  if (thickColoredBackground(ctx, fg, bg)) return { bg, closeR, panels: [], score: 0, reject: 'aplat coloré épais' };
  const cutMasks = uniqueMasks(ctx, bg);

  let comps = label(fg, w, h);
  for (const c of comps) {
    if (c.area < 0.02 * n) continue;
    const outside = snapshotOutside(fg);
    bandCuts(ctx, fg, cutMasks, outside, c.x0, c.y0, c.x1 + 1, c.y1 + 1, 0);
  }
  comps = label(fg, w, h);
  for (const c of comps) {
    if (c.area < 0.04 * n) continue;
    slantedCuts(ctx, fg, cutMasks, c, 0);
  }

  ctx.frameCuts = 0;
  ctx.framed = [];
  ctx.workMaps = workingLineMaps(ctx);
  comps = label(fg, w, h);
  for (const c of comps) {
    if ((c.x1 - c.x0) * (c.y1 - c.y0) >= BIG_BLOCK * n) extractFramedPanels(ctx, fg, c);
  }
  comps = label(fg, w, h);
  for (const c of comps) {
    if ((c.x1 - c.x0) * (c.y1 - c.y0) >= BIG_BLOCK * n) paintPartialLines(ctx, fg, c);
  }
  comps = label(fg, w, h);
  for (const c of comps) {
    if ((c.x1 - c.x0) * (c.y1 - c.y0) >= BIG_BLOCK * n) splitByFrameLines(ctx, fg, c.x0, c.y0, c.x1 + 1, c.y1 + 1, 0);
  }
  comps = separateBridges(fg, w, h);
  const panels = mergeContinuous(ctx, refine(ctx, comps, cutMasks), bgMask);
  return { bg, closeR, panels, score: scorePanels(panels, w, h), usedFrameLines: ctx.frameCuts > 0 || ctx.framed.length > 0 };
}

// Part des frontières fond/case qui sont franches. Une vraie gouttière s'arrête net ;
// l'inondation d'un dégradé de ciel, elle, s'éteint en douceur.
function boundarySharpness({ rgba, w, h }, fg) {
  const reach = 3;
  const diff = (a, b) => {
    const i = a * 4;
    const j = b * 4;
    return Math.max(Math.abs(rgba[i] - rgba[j]), Math.abs(rgba[i + 1] - rgba[j + 1]), Math.abs(rgba[i + 2] - rgba[j + 2]));
  };
  let total = 0;
  let sharp = 0;
  for (let y = reach; y < h - reach; y += 2) {
    for (let x = reach; x < w - reach; x += 2) {
      const i = y * w + x;
      if (!fg[i]) continue;
      let stepX = 0;
      let stepY = 0;
      if (!fg[i - 1]) stepX = -1;
      else if (!fg[i + 1]) stepX = 1;
      else if (!fg[i - w]) stepY = -1;
      else if (!fg[i + w]) stepY = 1;
      else continue;
      total++;
      const offset = stepX + stepY * w;
      // On cherche l'écart maximal vers l'intérieur : un trait fin peut n'occuper que 2 px.
      const outside = i + offset * reach;
      for (let k = 0; k <= reach; k++) {
        if (diff(outside, i - offset * k) >= 25) {
          sharp++;
          break;
        }
      }
    }
  }
  return total ? sharp / total : 1;
}

// Le papier blanc, jauni ou noir peut laisser de grands vides (titre de première page).
// Une autre couleur ne reste un fond que si elle forme un fin réseau de gouttières :
// sinon, c'est un aplat du dessin, comme le ciel d'une illustration pleine page.
function thickColoredBackground({ w, h, unit }, fg, [r, g, b]) {
  const luma = 0.3 * r + 0.59 * g + 0.11 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  if ((luma > 200 && chroma < 40 && b <= r + 6) || luma < 40) return false;
  const flooded = new Uint8Array(w * h);
  for (let i = 0; i < flooded.length; i++) flooded[i] = fg[i] ? 0 : 1;
  const core = boxPass(flooded, w, h, Math.round(unit * 6), false);
  let area = 0;
  for (let i = 0; i < core.length; i++) area += core[i];
  return area > 0.01 * w * h;
}

// Sépare les blocs reliés par un fil d'encre, sans perdre les cadres fins : l'érosion
// ne sert qu'à compter les masses ; un bloc à une seule masse garde sa forme complète.
function separateBridges(fg, w, h) {
  const whole = label(fg, w, h, true);
  const eroded = label(erode(fg, w, h, 1), w, h);
  const minMass = 0.005 * w * h;
  const massesByComp = new Map();
  for (const part of eroded) {
    if (part.area < minMass) continue;
    const [y, [x]] = part.rows.entries().next().value;
    const owner = whole.map[y * w + x];
    if (!massesByComp.has(owner)) massesByComp.set(owner, []);
    massesByComp.get(owner).push(part);
  }
  const out = [];
  whole.comps.forEach((comp, index) => {
    const masses = massesByComp.get(index + 1);
    if (masses && masses.length > 1) out.push(...masses);
    else out.push(comp);
  });
  return out;
}

// Manga : le dessin déborde et les cases ne sont souvent séparées que par un trait noir.
// Dans un très grand bloc, on cherche donc les traits de cadre : longs, droits, épais de
// quelques pixels, éventuellement interrompus par ce qui passe par-dessus.
function frameLineMaps(ctx) {
  if (ctx.lineMaps) return ctx.lineMaps;
  const { rgba, w, h, n, unit } = ctx;
  const dark = new Uint8Array(n);
  const bright = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const luma = 0.3 * rgba[j] + 0.59 * rgba[j + 1] + 0.11 * rgba[j + 2];
    dark[i] = luma < 110 ? 1 : 0;
    bright[i] = luma > 215 ? 1 : 0;
  }
  const maxThick = Math.max(4, Math.round(unit * 1.5));
  const minRun = Math.max(12, Math.round(unit * 3));
  ctx.lineMaps = {
    horizontal: straightRuns(dark, bright, w, h, true, maxThick, minRun),
    vertical: straightRuns(dark, bright, w, h, false, maxThick, minRun),
  };
  return ctx.lineMaps;
}

// Garde les pixels sombres d'un trait fin et long, élargi de 1 px pour tolérer l'échantillonnage.
function straightRuns(dark, bright, w, h, horizontal, maxThick, minRun) {
  const lenA = horizontal ? w : h;
  const lenB = horizontal ? h : w;
  const idx = horizontal ? (a, b) => b * w + a : (a, b) => a * w + b;
  const thin = new Uint8Array(lenA * lenB);
  for (let a = 0; a < lenA; a++) {
    let b = 0;
    while (b < lenB) {
      if (!dark[idx(a, b)]) { b++; continue; }
      let e = b;
      while (e < lenB && dark[idx(a, e)]) e++;
      // Deux pixels au moins : les fins traits de décor (carrelage, hachures) ne comptent pas.
      if (e - b >= 2 && e - b <= maxThick) {
        for (let k = b; k < e; k++) thin[k * lenA + a] = 1;
      } else if (e - b > maxThick) {
        // Le cadre se fond dans un aplat noir : il n'en reste que le bord net contre le blanc.
        const clear = (from, dir) => {
          for (let d = 1; d <= 3; d++) {
            const k = from + dir * d;
            if (k < 0 || k >= lenB || !bright[idx(a, k)]) return false;
          }
          return true;
        };
        if (clear(b, -1)) thin[b * lenA + a] = 1;
        if (clear(e - 1, 1)) thin[(e - 1) * lenA + a] = 1;
      }
      b = e;
    }
  }
  const out = new Uint8Array(lenA * lenB);
  for (let b = 0; b < lenB; b++) {
    const row = b * lenA;
    let a = 0;
    while (a < lenA) {
      if (!thin[row + a]) { a++; continue; }
      let e = a;
      while (e < lenA && thin[row + e]) e++;
      if (e - a >= minRun) {
        out.fill(1, row + a, row + e);
        if (b > 0) out.fill(1, row - lenA + a, row - lenA + e);
        if (b < lenB - 1) out.fill(1, row + lenA + a, row + lenA + e);
      }
      a = e;
    }
  }
  return { map: out, lenA };
}

function workingLineMaps(ctx) {
  const { horizontal, vertical } = frameLineMaps(ctx);
  return {
    horizontal: { map: horizontal.map.slice(), lenA: horizontal.lenA },
    vertical: { map: vertical.map.slice(), lenA: vertical.lenA },
  };
}

// Positions (lignes ou colonnes) où passe au moins un trait assez long, avec leur couverture
// cumulée, pour mesurer en temps constant la part de trait sur n'importe quel intervalle.
function linePositions({ map, lenA }, lenB, minLen, tol) {
  const longest = new Int32Array(lenB);
  for (let b = 0; b < lenB; b++) {
    const row = b * lenA;
    let run = 0;
    for (let a = 0; a < lenA; a++) {
      run = map[row + a] ? run + 1 : 0;
      if (run > longest[b]) longest[b] = run;
    }
  }
  const out = [];
  let b = 0;
  while (b < lenB) {
    if (longest[b] < minLen) { b++; continue; }
    let e = b;
    let peak = b;
    while (e + 1 < lenB && longest[e + 1] >= minLen) {
      e++;
      if (longest[e] > longest[peak]) peak = e;
    }
    out.push(peak);
    b = e + 1;
  }
  return out.map((pos) => {
    const sum = new Int32Array(lenA + 1);
    for (let a = 0; a < lenA; a++) {
      let hit = 0;
      for (let d = -tol; d <= tol && !hit; d++) {
        const k = pos + d;
        if (k >= 0 && k < lenB && map[k * lenA + a]) hit = 1;
      }
      sum[a + 1] = sum[a] + hit;
    }
    return { pos, sum, edge: false };
  });
}

const coverage = (line, a0, a1) => (line.edge ? 1 : (line.sum[a1] - line.sum[a0]) / Math.max(1, a1 - a0));

// Les cadres fermés : quatre traits, ou moins si la case touche le bord de page. C'est la seule
// façon de voir une case posée sur une autre : elle ne coupe pas son hôte, elle s'y découpe.
function findFramedRects(ctx, c) {
  const { w, h, unit } = ctx;
  const { horizontal, vertical } = frameLineMaps(ctx);
  const tol = Math.max(2, Math.round(unit * 0.45));
  const minLen = Math.round(unit * 6);
  const margin = unit * 1.2;
  const pick = (lines, lo, hi, size) => {
    const inside = lines.filter((l) => l.pos >= lo - tol && l.pos <= hi + tol);
    if (lo <= margin) inside.unshift({ pos: 0, edge: true });
    if (hi >= size - 1 - margin) inside.push({ pos: size, edge: true });
    return inside;
  };
  const xs = pick(linePositions(vertical, w, minLen, tol), c.x0, c.x1, w);
  const ys = pick(linePositions(horizontal, h, minLen, tol), c.y0, c.y1, h);
  const minSide = unit * 8;
  const rects = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      const L = xs[i];
      const R = xs[j];
      const rw = R.pos - L.pos;
      if (rw < minSide) continue;
      const tops = ys.filter((y) => coverage(y, L.pos, R.pos) >= FRAME_TUNING.rectSide);
      for (let m = 0; m < tops.length; m++) {
        for (let n = m + 1; n < tops.length; n++) {
          const T = tops[m];
          const B = tops[n];
          const rh = B.pos - T.pos;
          if (rh < minSide) continue;
          const area = rw * rh;
          if (area < FRAME_TUNING.rectMinArea * w * h || Math.max(rw / rh, rh / rw) > 7) continue;
          const left = coverage(L, T.pos, B.pos);
          const right = coverage(R, T.pos, B.pos);
          if (left < FRAME_TUNING.rectSide || right < FRAME_TUNING.rectSide) continue;
          const sides = [[T, coverage(T, L.pos, R.pos)], [B, coverage(B, L.pos, R.pos)], [L, left], [R, right]];
          const real = sides.filter(([line]) => !line.edge).map(([, v]) => v);
          if (real.length < 2 || (real.length === 2 && Math.min(...real) < 0.8)) continue;
          const support = real.reduce((sum, v) => sum + v, 0) / real.length;
          if (support < FRAME_TUNING.rectMean) continue;
          rects.push({ x: L.pos, y: T.pos, w: rw, h: rh, area, support });
        }
      }
    }
  }
  return rects;
}

// Un cadre traversé par un trait regroupe plusieurs cases : ce n'est pas une case.
function hasCrossingLine(ctx, r) {
  const { horizontal, vertical } = frameLineMaps(ctx);
  const inset = Math.round(ctx.unit * 3);
  const x1 = Math.min(ctx.w, r.x + r.w);
  const y1 = Math.min(ctx.h, r.y + r.h);
  return Boolean(bestLine(horizontal, r.x, x1, r.y, y1, inset) || bestLine(vertical, r.y, y1, r.x, x1, inset));
}

function extractFramedPanels(ctx, fg, c) {
  const { w, h, unit } = ctx;
  const candidates = findFramedRects(ctx, c).sort((a, b) => a.area - b.area);
  const accepted = [];
  for (const r of candidates) {
    let contained = 0;
    let crossing = false;
    for (const a of accepted) {
      const ov = overlapArea(r, a);
      if (!ov) continue;
      const ofSmaller = ov / a.area;
      if (ofSmaller >= 0.85) contained += a.area;
      else if (ofSmaller > 0.1) crossing = true;
    }
    // Un cadre doublé reste une seule case : on garde son contour extérieur.
    const twin = accepted.findIndex((a) => overlapArea(r, a) >= 0.85 * a.area && a.area >= 0.8 * r.area);
    if (twin >= 0 && !crossing) {
      accepted[twin] = r;
      continue;
    }
    if (crossing || contained >= 0.45 * r.area || hasCrossingLine(ctx, r)) continue;
    accepted.push(r);
  }
  const band = Math.max(2, Math.round(unit * 0.5));
  const { horizontal, vertical } = ctx.workMaps;
  for (const r of accepted) {
    const x0 = Math.max(0, r.x - band);
    const x1 = Math.min(w, r.x + r.w + band);
    const y0 = Math.max(0, r.y - band);
    const y1 = Math.min(h, r.y + r.h + band);
    for (let y = y0; y < y1; y++) {
      fg.fill(0, y * w + x0, y * w + x1);
      horizontal.map.fill(0, y * horizontal.lenA + x0, y * horizontal.lenA + x1);
    }
    for (let x = x0; x < x1; x++) vertical.map.fill(0, x * vertical.lenA + y0, x * vertical.lenA + y1);
    ctx.framed.push({ x: r.x, y: r.y, w: Math.min(r.w, w - r.x), h: Math.min(r.h, h - r.y), area: r.w * r.h, framed: true, merged: true });
  }
}

// Traits de cadre sur leur longueur réelle : la page en « L » n'a pas de coupe traversante.
// Un trait de décor isolé ne coupe rien : seule une frontière fermée sépare deux cases.
function paintPartialLines(ctx, fg, c) {
  const { w, h, unit } = ctx;
  const { horizontal, vertical } = ctx.workMaps;
  const minLen = Math.round(unit * FRAME_TUNING.partialLength);
  const maxGap = Math.round(unit * 6);
  const tol = Math.max(2, Math.round(unit * 0.45));
  const reach = Math.round(unit * 7);
  const segments = [
    ...lineSegments(horizontal, h, c.x0, c.x1 + 1, c.y0, c.y1 + 1, minLen, maxGap, tol).map((seg) => ({ ...seg, horizontal: true })),
    ...lineSegments(vertical, w, c.y0, c.y1 + 1, c.x0, c.x1 + 1, minLen, maxGap, tol).map((seg) => ({ ...seg, horizontal: false })),
  ];
  const band = Math.max(2, Math.round(unit * 0.45));
  const paint = (seg, a0, a1) => {
    for (let t = -band; t <= band; t++) {
      const b = seg.pos + t;
      for (let a = a0; a < a1; a++) {
        const [x, y] = seg.horizontal ? [a, b] : [b, a];
        if (x >= 0 && y >= 0 && x < w && y < h) fg[y * w + x] = 0;
      }
    }
  };
  for (const seg of segments) paint(seg, seg.a0, seg.a1);
  // Les traits s'arrêtent souvent un peu avant leur voisin (encrage, bulle) : on les prolonge.
  for (const seg of segments) {
    const lenA = seg.horizontal ? w : h;
    const blocked = (a) => {
      const [x, y] = seg.horizontal ? [a, seg.pos] : [seg.pos, a];
      return !fg[y * w + x];
    };
    let a = seg.a0 - 1;
    while (a >= 0 && seg.a0 - a <= reach && !blocked(a)) a--;
    if (a < 0 || blocked(a)) paint(seg, Math.max(0, a), seg.a0);
    a = seg.a1;
    while (a < lenA && a - seg.a1 <= reach && !blocked(a)) a++;
    if (a >= lenA || blocked(a)) paint(seg, seg.a1, Math.min(lenA, a));
  }
  if (segments.length) ctx.frameCuts++;
}

function lineSegments(lineMap, lenB, a0, a1, b0, b1, minLen, maxGap, tol) {
  const { map, lenA } = lineMap;
  const runMin = Math.round(minLen / 3);
  const out = [];
  for (const line of linePositions(lineMap, lenB, runMin, tol)) {
    if (line.pos < b0 || line.pos >= b1) continue;
    let start = -1;
    let last = -1;
    let hits = 0;
    const flush = () => {
      if (start >= 0 && last - start >= minLen && hits / (last - start) >= 0.6) out.push({ pos: line.pos, a0: start, a1: last });
    };
    for (let a = a0; a < a1; a++) {
      if (line.sum[a + 1] - line.sum[a] === 0) continue;
      if (start >= 0 && a - last > maxGap) {
        flush();
        start = -1;
      }
      if (start < 0) {
        start = a;
        hits = 0;
      }
      hits++;
      last = a + 1;
    }
    flush();
  }
  return out;
}

function splitByFrameLines(ctx, fg, X0, Y0, X1, Y1, depth) {
  const { w, unit } = ctx;
  if (depth > 5) return;
  const box = shrinkToInk(fg, w, X0, Y0, X1, Y1);
  if (!box) return;
  const { x0, y0, x1, y1 } = box;
  const minSide = Math.round(unit * 8);
  if (x1 - x0 < minSide * 2 && y1 - y0 < minSide * 2) return;

  const maps = ctx.workMaps;
  const hLine = bestLine(maps.horizontal, x0, x1, y0, y1, minSide);
  const vLine = bestLine(maps.vertical, y0, y1, x0, x1, minSide);
  const horizontal = hLine && (!vLine || hLine.coverage >= vLine.coverage);
  const line = horizontal ? hLine : vLine;
  if (!line) return;

  const [a0, a1] = horizontal ? [x0, x1] : [y0, y1];
  paintFrameLine(ctx, fg, horizontal, line, a0, a1);
  ctx.frameCuts++;
  const lo = Math.min(line.s, line.e);
  const hi = Math.max(line.s, line.e);
  if (horizontal) {
    splitByFrameLines(ctx, fg, x0, y0, x1, hi + 1, depth + 1);
    splitByFrameLines(ctx, fg, x0, lo, x1, y1, depth + 1);
  } else {
    splitByFrameLines(ctx, fg, x0, y0, hi + 1, y1, depth + 1);
    splitByFrameLines(ctx, fg, lo, y0, x1, y1, depth + 1);
  }
}

function shrinkToInk(fg, w, X0, Y0, X1, Y1) {
  let x0 = X1;
  let x1 = X0;
  let y0 = Y1;
  let y1 = Y0;
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      if (!fg[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y >= y1) y1 = y + 1;
    }
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

// La meilleure droite quasi parallèle à l'axe : a = le long du trait, b = à travers.
function bestLine({ map, lenA }, a0, a1, b0, b1, minSide) {
  const span = a1 - a0;
  const maxTilt = Math.round(span * 0.12);
  const lo = b0 + minSide;
  const hi = b1 - minSide;
  const step = 3;
  const samples = Math.floor(span / step) + 1;
  const needed = samples * LINE_COVERAGE;
  let best = null;
  for (let s = lo; s <= hi; s += 2) {
    for (let d = -maxTilt; d <= maxTilt; d += 2) {
      const e = s + d;
      if (e < lo || e > hi) continue;
      let hits = 0;
      let longest = 0;
      let current = 0;
      for (let i = 0; i < samples; i++) {
        const b = Math.round(s + (d * i) / (samples - 1 || 1));
        if (map[b * lenA + a0 + i * step]) {
          hits++;
          current++;
          if (current > longest) longest = current;
        } else {
          current = 0;
        }
        if (hits + samples - i - 1 < needed) break;
      }
      if (hits < needed || longest < samples * 0.2) continue;
      const coverage = hits / samples;
      if (!best || coverage > best.coverage) best = { s, e, coverage };
    }
  }
  return best;
}

function paintFrameLine({ w, h }, fg, horizontal, { s, e }, a0, a1) {
  const span = Math.max(1, a1 - a0);
  for (let a = a0; a < a1; a++) {
    const b = Math.round(s + ((e - s) * (a - a0)) / span);
    for (let t = -3; t <= 3; t++) {
      const [x, y] = horizontal ? [a, b + t] : [b + t, a];
      if (x >= 0 && y >= 0 && x < w && y < h) fg[y * w + x] = 0;
    }
  }
}

// Confiance de 0 à 1. Pondérations et plancher issus de l’étude de plusieurs albums annotés :
// le deuxième plus faible bord pèse à part, car une case fausse a rarement deux bons bords opposés.
function panelConfidence(evidence, trusted) {
  const sorted = evidence.sides.slice().sort((a, b) => a - b);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / 4;
  let c = 0.45 * mean + 0.25 * sorted[1] + 0.3 * evidence.solid;
  if (evidence.slanted) c = Math.max(c, 0.75 * evidence.solid + 0.25);
  c -= evidence.overlap;
  // Un tout petit bloc mal bordé est presque toujours un fragment de dessin.
  if (sorted[0] < 0.8) c *= Math.min(1, evidence.size / 0.03);
  if (evidence.leftover) c = Math.min(c, 0.35);
  if (evidence.framed) c = Math.max(c, 0.85);
  c = Math.max(0, Math.min(1, c));
  return round(trusted ? Math.max(c, 0.9) : c);
}

// Les indices dont on tire la confiance dans une case : ses quatre bords sont-ils de vrais
// bords (trait droit, ou arrêt net de l'encre contre le fond) ? Est-elle pleine ? Empiète-t-elle ?
function panelEvidence(ctx, p, panels, bg) {
  const { w, h, unit } = ctx;
  const bgMask = ctx.near(bg);
  const { horizontal, vertical } = frameLineMaps(ctx);
  const margin = unit;
  const x1 = p.x + p.w;
  const y1 = p.y + p.h;
  const sides = [
    p.y <= margin ? 1 : sideSupport(bgMask, w, h, horizontal, true, p.y, p.x, x1, -1),
    y1 >= h - margin ? 1 : sideSupport(bgMask, w, h, horizontal, true, y1, p.x, x1, 1),
    p.x <= margin ? 1 : sideSupport(bgMask, w, h, vertical, false, p.x, p.y, y1, -1),
    x1 >= w - margin ? 1 : sideSupport(bgMask, w, h, vertical, false, x1, p.y, y1, 1),
  ];
  const shapeArea = p.poly ? polygonArea(p.poly) : p.w * p.h;
  let overlap = 0;
  for (const q of panels) {
    // Une case incrustée recouvre son hôte sans que ce soit une anomalie.
    if (q !== p && !p.poly && !q.poly && !isInset(p, q) && !isInset(q, p)) overlap = Math.max(overlap, overlapArea(p, q) / (p.w * p.h));
  }
  return {
    sides: sides.map(round),
    solid: round(Math.min(1, p.area / shapeArea)),
    overlap: round(overlap),
    size: round((p.w * p.h) / (w * h)),
    aspect: round(Math.max(p.w / p.h, p.h / p.w)),
    slanted: Boolean(p.poly),
    leftover: Boolean(p.leftover),
    framed: Boolean(p.framed),
  };
}

// outward : -1 vers le haut ou la gauche, 1 vers le bas ou la droite.
function sideSupport(bgMask, w, h, lineMap, horizontal, pos, a0, a1, outward) {
  const lenB = horizontal ? h : w;
  const idx = horizontal ? (a, b) => b * w + a : (a, b) => a * w + b;
  const inRange = (b) => b >= 0 && b < lenB;
  const base = Math.round(pos);
  let total = 0;
  let line = 0;
  let clean = 0;
  for (let a = Math.round(a0); a < a1 && a < (horizontal ? w : h); a += 3) {
    total++;
    let hasLine = false;
    for (let d = -4; d <= 4 && !hasLine; d++) {
      const b = base + d;
      if (inRange(b) && lineMap.map[b * lineMap.lenA + a]) hasLine = true;
    }
    if (hasLine) line++;
    // Fond juste à l'extérieur, encre juste à l'intérieur : un arrêt net.
    let outside = false;
    let inside = false;
    for (let d = 2; d <= 5; d++) {
      const out = base + outward * d;
      const inn = base - outward * d;
      if (inRange(out) && bgMask[idx(a, out)]) outside = true;
      if (inRange(inn) && !bgMask[idx(a, inn)]) inside = true;
    }
    if (outside && inside) clean++;
  }
  return total ? Math.max(line, clean) / total : 0;
}

// Ce qui est dessiné mais n'appartient à aucune case serait sauté à la lecture (une grande
// figure qui chevauche ses voisines, par exemple) : on en fait une case de plus.
function leftoverPanels(ctx, panels, bg) {
  const { w, h, unit } = ctx;
  const bgMask = ctx.near(bg);
  const cell = 8;
  const gw = Math.floor(w / cell);
  const gh = Math.floor(h / cell);
  const ink = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      // La cellule entière doit être hors des cases : une gouttière n'est pas un oubli.
      const cx0 = gx * cell;
      const cy0 = gy * cell;
      if (panels.some((p) => cx0 < p.x + p.w && cx0 + cell > p.x && cy0 < p.y + p.h && cy0 + cell > p.y)) continue;
      let count = 0;
      for (let y = gy * cell; y < (gy + 1) * cell; y++) {
        for (let x = gx * cell; x < (gx + 1) * cell; x++) if (!bgMask[y * w + x]) count++;
      }
      if (count >= 16) ink[gy * gw + gx] = 1;
    }
  }
  // On ne garde que les masses épaisses : ni le réseau des gouttières, ni un numéro de page.
  const closed = close(ink, gw, gh, 1);
  const out = [];
  for (const c of label(erode(closed, gw, gh, 1), gw, gh)) {
    if (c.area < 0.03 * gw * gh) continue;
    const x = Math.max(0, (c.x0 - 1) * cell);
    const y = Math.max(0, (c.y0 - 1) * cell);
    const bw = Math.min((c.x1 - c.x0 + 3) * cell, w - x);
    const bh = Math.min((c.y1 - c.y0 + 3) * cell, h - y);
    if (bw < unit * 8 || bh < unit * 8) continue;
    out.push({ x, y, w: bw, h: bh, poly: null, area: c.area * cell * cell });
  }
  return out;
}

// Un poteau ou un tronc au premier plan ressemble à une gouttière sombre. Mais une vraie séparation
// montre le fond, ou deux images sans rapport : si le dessin se prolonge de part et d'autre d'une
// bande qui n'est pas du fond, ces deux « cases » n'en font qu'une.
function mergeContinuous(ctx, input, bgMask) {
  const panels = input.slice();
  // Sur une page à gouttières de la couleur du fond, une bande sombre isolée est déjà suspecte :
  // moins de concordance suffit (un train en biais se décale d'un côté à l'autre du poteau).
  const hasBgGutters = panels.some((a) => panels.some((b) => a !== b && (
    gapBgShare(ctx, a, b, bgMask, true) > 0.7 || gapBgShare(ctx, a, b, bgMask, false) > 0.7
  )));
  const minAgree = hasBgGutters ? CONTINUITY.minAgreeSuspect : CONTINUITY.minAgree;
  for (let i = 0; i < panels.length; i++) {
    for (let j = 0; j < panels.length; j++) {
      if (i === j || panels[i].framed || panels[j].framed) continue;
      if (!isContinuation(ctx, panels[i], panels[j], bgMask, true, minAgree) && !isContinuation(ctx, panels[i], panels[j], bgMask, false, minAgree)) continue;
      const a = panels[i];
      const b = panels[j];
      const x1 = Math.max(a.x + a.w, b.x + b.w);
      const y1 = Math.max(a.y + a.h, b.y + b.h);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      panels[i] = { x, y, w: x1 - x, h: y1 - y, area: (x1 - x) * (y1 - y), poly: null, merged: true };
      panels.splice(j, 1);
      i = -1;
      break;
    }
  }
  return panels;
}

// Part de fond dans la bande entre `first` et `second`, si ce sont des voisines alignées
// (`first` à gauche ou au-dessus). -1 sinon.
function gapBgShare(ctx, first, second, bgMask, horizontal) {
  const { w, unit } = ctx;
  const [pos, size, cross, crossSize] = horizontal ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  const end = first[pos] + first[size];
  const gap = second[pos] - end;
  if (gap < -unit || gap > unit * CONTINUITY.maxGap) return -1;
  const c0 = Math.max(first[cross], second[cross]);
  const c1 = Math.min(first[cross] + first[crossSize], second[cross] + second[crossSize]);
  if (c1 - c0 < CONTINUITY.minAligned * Math.max(first[crossSize], second[crossSize])) return -1;
  let hits = 0;
  let total = 0;
  // Quelques pixels de plus de chaque côté : deux cases collées laissent souvent un mince filet de fond.
  const limit = horizontal ? ctx.w : ctx.h;
  const from = Math.max(0, Math.min(end, second[pos]) - GAP_MARGIN);
  const to = Math.min(limit, Math.max(end, second[pos]) + GAP_MARGIN);
  for (let p = from; p < to; p++) {
    for (let c = c0; c < c1; c += 3) {
      const [x, y] = horizontal ? [p, c] : [c, p];
      total++;
      hits += bgMask[Math.round(y) * w + Math.round(x)];
    }
  }
  return total ? hits / total : 0;
}

function isContinuation(ctx, first, second, bgMask, horizontal, minAgree) {
  const share = gapBgShare(ctx, first, second, bgMask, horizontal);
  if (share < 0 || share > CONTINUITY.maxBgInGap) return false;
  const { w, unit, rgba } = ctx;
  const [pos, size, cross, crossSize] = horizontal ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  const end = first[pos] + first[size];
  const c0 = Math.max(first[cross], second[cross]);
  const c1 = Math.min(first[cross] + first[crossSize], second[cross] + second[crossSize]);
  const at = (p, c) => (horizontal ? Math.round(c) * w + Math.round(p) : Math.round(p) * w + Math.round(c));

  // Bandes prises un peu à l'intérieur de chaque case, pour éviter le trait du cadre.
  const inset = Math.round(unit * 1.2);
  const depth = Math.max(2, Math.round(unit * 0.8));
  const bins = 24;
  let agree = 0;
  const spread = [];
  for (let k = 0; k < bins; k++) {
    const ca = c0 + ((c1 - c0) * k) / bins;
    const cb = c0 + ((c1 - c0) * (k + 1)) / bins;
    const avg = (from, dir) => {
      const sum = [0, 0, 0];
      let n = 0;
      for (let d = 0; d < depth; d++) {
        for (let c = ca; c < cb; c += 2) {
          const j = at(from + dir * d, c) * 4;
          sum[0] += rgba[j];
          sum[1] += rgba[j + 1];
          sum[2] += rgba[j + 2];
          n++;
        }
      }
      return sum.map((v) => v / Math.max(1, n));
    };
    const left = avg(end - inset, -1);
    const right = avg(second[pos] + inset, 1);
    if (colorDist(left, right) <= CONTINUITY.colorTol) agree++;
    spread.push(left[0] + left[1] + left[2]);
  }
  // Deux bords unis et semblables ne prouvent rien : il faut un motif qui se prolonge.
  const mean = spread.reduce((sum, v) => sum + v, 0) / bins;
  const variance = spread.reduce((sum, v) => sum + (v - mean) ** 2, 0) / bins;
  return agree / bins >= minAgree && variance >= CONTINUITY.minVariance;
}

function uniqueMasks(ctx, bg) {
  const colors = [bg];
  if (colorDist(bg, WHITE) > COLOR_TOL) colors.push(WHITE);
  if (colorDist(bg, BLACK) > COLOR_TOL) colors.push(BLACK);
  return colors.map((c) => ctx.near(c));
}

// Efface les pixels non barrière connectés à l'anneau extérieur de la page.
function floodFromBorder(barrier, w, h, ring) {
  const fg = new Uint8Array(w * h).fill(1);
  const stack = new Int32Array(w * h);
  let top = 0;
  const seed = (i) => {
    if (!barrier[i] && fg[i]) {
      fg[i] = 0;
      stack[top++] = i;
    }
  };
  for (let y = 0; y < h; y++) {
    const inRow = y < ring || y >= h - ring;
    for (let x = 0; x < w; x++) {
      if (!inRow && x === ring) x = Math.max(ring, w - ring);
      seed(y * w + x);
    }
  }
  while (top > 0) {
    const i = stack[--top];
    const x = i % w;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (i >= w) seed(i - w);
    if (i < w * (h - 1)) seed(i + w);
  }
  return fg;
}

// Boîte glissante séparable : dilatation (grow) ou érosion (shrink) d'un masque binaire.
function boxPass(src, w, h, r, grow) {
  const tmp = new Uint8Array(w * h);
  const dst = new Uint8Array(w * h);
  const win = 2 * r + 1;
  const hit = (sum, len) => (grow ? sum > 0 : sum === len);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      const len = Math.min(x + r, w - 1) - Math.max(x - r, 0) + 1;
      tmp[row + x] = hit(sum, grow ? len : win) ? 1 : 0;
      if (x + r + 1 < w) sum += src[row + x + r + 1];
      if (x - r >= 0) sum -= src[row + x - r];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const len = Math.min(y + r, h - 1) - Math.max(y - r, 0) + 1;
      dst[y * w + x] = hit(sum, grow ? len : win) ? 1 : 0;
      if (y + r + 1 < h) sum += tmp[(y + r + 1) * w + x];
      if (y - r >= 0) sum -= tmp[(y - r) * w + x];
    }
  }
  return dst;
}

function erodeAllowEdges(src, w, h, r) {
  // Le bord de page ne doit pas ronger une case à fond perdu : on inverse, on
  // dilate le fond (la dilatation ne compte que les pixels existants).
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = src[i] ? 0 : 1;
  const grown = boxPass(inv, w, h, r, true);
  for (let i = 0; i < inv.length; i++) inv[i] = grown[i] ? 0 : 1;
  return inv;
}

function close(src, w, h, r) {
  return erodeAllowEdges(boxPass(src, w, h, r, true), w, h, r);
}

function erode(src, w, h, r) {
  return erodeAllowEdges(src, w, h, r);
}

// Composantes connexes (4-connexité) avec boîte et étendue par ligne.
function label(mask, w, h, withMap = false) {
  const seen = withMap ? new Int32Array(w * h) : new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const comps = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    const id = withMap ? comps.length + 1 : 1;
    stack[top++] = start;
    seen[start] = id;
    const c = { area: 0, x0: w, y0: h, x1: 0, y1: 0, rows: new Map() };
    while (top > 0) {
      const i = stack[--top];
      const x = i % w;
      const y = (i - x) / w;
      c.area++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      const ext = c.rows.get(y);
      if (!ext) c.rows.set(y, [x, x]);
      else {
        if (x < ext[0]) ext[0] = x;
        if (x > ext[1]) ext[1] = x;
      }
      if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = id; stack[top++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = id; stack[top++] = i + 1; }
      if (i >= w && mask[i - w] && !seen[i - w]) { seen[i - w] = id; stack[top++] = i - w; }
      if (i < w * (h - 1) && mask[i + w] && !seen[i + w]) { seen[i + w] = id; stack[top++] = i + w; }
    }
    comps.push(c);
  }
  return withMap ? { comps, map: seen } : comps;
}

// Bandes droites traversant une région : une vraie gouttière va d'un bord à l'autre
// sans croiser de cadre, même si une bulle la recouvre partiellement.
function snapshotOutside(fg) {
  const outside = new Uint8Array(fg.length);
  for (let i = 0; i < fg.length; i++) outside[i] = fg[i] ? 0 : 1;
  return outside;
}

function bandCuts(ctx, fg, masks, outside, x0, y0, x1, y1, depth) {
  if (depth > 6 || x1 - x0 < ctx.unit * 6 || y1 - y0 < ctx.unit * 6) return;
  for (const horizontal of [true, false]) {
    const bands = findBands(ctx, masks, outside, x0, y0, x1, y1, horizontal);
    if (!bands.length) continue;
    const { w } = ctx;
    for (const [a, b] of bands) {
      if (horizontal) {
        for (let y = a; y < b; y++) fg.fill(0, y * w + x0, y * w + x1);
      } else {
        for (let y = y0; y < y1; y++) fg.fill(0, y * w + a, y * w + b);
      }
    }
    const lo = horizontal ? y0 : x0;
    const hi = horizontal ? y1 : x1;
    const edges = [lo, ...bands.flat(), hi];
    for (let i = 0; i < edges.length; i += 2) {
      const [s, e] = [edges[i], edges[i + 1]];
      if (horizontal) bandCuts(ctx, fg, masks, outside, x0, s, x1, e, depth + 1);
      else bandCuts(ctx, fg, masks, outside, s, y0, e, y1, depth + 1);
    }
    return;
  }
}

function findBands(ctx, masks, outside, x0, y0, x1, y1, horizontal) {
  const { w, unit } = ctx;
  const lenMain = horizontal ? y1 - y0 : x1 - x0;
  const lenCross = horizontal ? x1 - x0 : y1 - y0;
  const endLen = Math.max(2, Math.round(lenCross * 0.025));
  const minBand = Math.max(2, Math.round(unit * 0.35));
  const maxBand = Math.round(unit * 7);
  const margin = Math.round(lenMain * 0.06);
  const at = (m, a, c) => (horizontal ? m[(y0 + a) * w + x0 + c] : m[(y0 + c) * w + x0 + a]);

  const edgeWindow = Math.max(3, Math.round(unit * 1.5));
  const found = [];
  for (const m of masks) {
    const open = new Uint8Array(lenMain);
    const fracs = new Float32Array(lenMain);
    for (let a = 0; a < lenMain; a++) {
      let hits = 0;
      let startHits = 0;
      let endHits = 0;
      for (let c = 0; c < lenCross; c++) {
        if (at(m, a, c) || at(outside, a, c)) {
          hits++;
          if (c < endLen) startHits++;
          if (c >= lenCross - endLen) endHits++;
        }
      }
      fracs[a] = hits / lenCross;
      open[a] = fracs[a] >= 0.82 && startHits / endLen >= 0.99 && endHits / endLen >= 0.99 ? 1 : 0;
    }
    let a = 0;
    while (a < lenMain) {
      if (!open[a]) { a++; continue; }
      let b = a;
      while (b < lenMain && open[b]) b++;
      if (a >= margin && b <= lenMain - margin && b - a >= minBand && b - a <= maxBand) {
        const inkBefore = inkDensity(ctx, m, x0, y0, x1, y1, horizontal, 0, a);
        const inkAfter = inkDensity(ctx, m, x0, y0, x1, y1, horizontal, b, lenMain);
        if (inkBefore > 0.04 && inkAfter > 0.04 && sharpEdge(fracs, a - 1, -1, edgeWindow) && sharpEdge(fracs, b, 1, edgeWindow)) {
          found.push([a, b]);
        }
      }
      a = b;
    }
    if (found.length) break;
  }
  const base = horizontal ? y0 : x0;
  return found.map(([a, b]) => [base + a, base + b]);
}

// Une gouttière s'arrête net au bord de la case, là où un aplat de ciel se dissout
// progressivement dans le dessin.
function sharpEdge(fracs, from, dir, window) {
  for (let k = 0, i = from; k < window && i >= 0 && i < fracs.length; k++, i += dir) {
    if (fracs[i] <= 0.55) return true;
  }
  return false;
}

function inkDensity(ctx, m, x0, y0, x1, y1, horizontal, a, b) {
  const { w } = ctx;
  let ink = 0;
  let total = 0;
  const step = 3;
  const [ya, yb, xa, xb] = horizontal ? [y0 + a, y0 + b, x0, x1] : [y0, y1, x0 + a, x0 + b];
  for (let y = ya; y < yb; y += step) {
    for (let x = xa; x < xb; x += step) {
      total++;
      if (!m[y * w + x]) ink++;
    }
  }
  return total ? ink / total : 0;
}

// Gouttières obliques (manga) : on cherche, à basse résolution, une droite bordée
// d'encre des deux côtés. C'est ce liseré parallèle qui la distingue d'un ciel blanc.
function coarseGrid(ctx, m, cell) {
  if (!ctx.grids) ctx.grids = new Map();
  if (ctx.grids.has(m)) return ctx.grids.get(m);
  const { w, h } = ctx;
  const gw = Math.floor(w / cell);
  const gh = Math.floor(h / cell);
  const grid = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let hits = 0;
      for (let y = gy * cell; y < (gy + 1) * cell; y++) {
        for (let x = gx * cell; x < (gx + 1) * cell; x++) hits += m[y * w + x];
      }
      grid[gy * gw + gx] = hits >= 12 ? 1 : 0;
    }
  }
  ctx.grids.set(m, grid);
  return grid;
}

function slantedCuts(ctx, fg, masks, c, depth) {
  if (depth > 3) return;
  const { w, h } = ctx;
  const cell = 4;
  const gw = Math.floor(w / cell);
  const gh = Math.floor(h / cell);
  const X0 = Math.floor(c.x0 / cell);
  const X1 = Math.min(gw - 1, Math.floor(c.x1 / cell));
  const Y0 = Math.floor(c.y0 / cell);
  const Y1 = Math.min(gh - 1, Math.floor(c.y1 / cell));
  if (X1 - X0 < 20 || Y1 - Y0 < 20) return;

  let choice = null;
  for (const m of masks) {
    const grid = coarseGrid(ctx, m, cell);
    for (const horizontal of [true, false]) {
      const [lo, hi, a0, a1] = horizontal ? [Y0, Y1, X0, X1] : [X0, X1, Y0, Y1];
      const maxSlant = Math.round((a1 - a0) * 0.3);
      const margin = Math.round((hi - lo) * 0.1);
      for (let s = lo + margin; s <= hi - margin; s += 2) {
        for (let d = -maxSlant; d <= maxSlant; d += 2) {
          const e = s + d;
          if (e < lo + margin || e > hi - margin) continue;
          const q = lineQuality(grid, gw, gh, horizontal, s, e, a0, a1);
          if (q && (!choice || q > choice.q)) choice = { q, s, e, horizontal };
        }
      }
    }
  }
  if (!choice) return;
  const { horizontal } = choice;
  paintLine(fg, w, h, cell, horizontal, choice.s, choice.e, horizontal ? X0 : Y0, horizontal ? X1 : Y1);
  for (const part of label(fg, w, h)) {
    if (part.area < 0.04 * w * h) continue;
    if (part.x0 >= c.x0 - 1 && part.x1 <= c.x1 + 1 && part.y0 >= c.y0 - 1 && part.y1 <= c.y1 + 1) {
      slantedCuts(ctx, fg, masks, part, depth + 1);
    }
  }
}

function lineQuality(grid, gw, gh, horizontal, s, e, a0, a1) {
  const span = a1 - a0;
  const get = (a, b) => {
    const [x, y] = horizontal ? [a, b] : [b, a];
    if (x < 0 || y < 0 || x >= gw || y >= gh) return 0;
    return grid[y * gw + x];
  };
  const allowedMisses = span * 0.1;
  const endLen = Math.max(2, Math.round(span * 0.04));
  const allowedEndMisses = Math.max(2, endLen * 0.3);
  let misses = 0;
  let endMisses = 0;
  for (let i = 0; i <= span; i++) {
    // Deux cellules d'épaisseur : l'espace entre deux lignes de bulle est plus étroit qu'une gouttière.
    const at = Math.round(s + ((e - s) * i) / span);
    const clear = get(a0 + i, at) && (get(a0 + i, at - 1) || get(a0 + i, at + 1));
    if (!clear) {
      if ((i < endLen || i > span - endLen) && ++endMisses > allowedEndMisses) return 0;
      if (++misses > allowedMisses) return 0;
    }
  }
  let flankA = 0;
  let flankB = 0;
  for (let i = 0; i <= span; i++) {
    const a = a0 + i;
    const b = Math.round(s + ((e - s) * i) / span);
    let inkA = false;
    let inkB = false;
    for (let k = 1; k <= 3; k++) {
      if (!get(a, b - k)) inkA = true;
      if (!get(a, b + k)) inkB = true;
    }
    if (inkA) flankA++;
    if (inkB) flankB++;
  }
  const n = span + 1;
  if (flankA / n < 0.8 || flankB / n < 0.8) return 0;
  return 1 - misses / n + 0.2 * Math.min(flankA, flankB) / n;
}

function paintLine(fg, w, h, cell, horizontal, s, e, a0, a1) {
  const span = a1 - a0;
  const half = cell;
  for (let i = 0; i <= span * cell; i++) {
    const a = a0 * cell + i;
    const b = Math.round((s + ((e - s) * i) / (span * cell)) * cell + cell / 2);
    for (let t = -half; t <= half; t++) {
      const [x, y] = horizontal ? [a, b + t] : [b + t, a];
      if (x >= 0 && y >= 0 && x < w && y < h) fg[y * w + x] = 0;
    }
  }
}

// Des composantes brutes aux cases : filtrage, fusion des débris, ajustement.
function refine(ctx, comps, cutMasks) {
  const { w, h, unit } = ctx;
  const pageArea = w * h;
  const big = [];
  const small = [];
  // Une page aux gouttières nettes peut avoir de toutes petites cases ; une page découpée par
  // traits, elle, produit surtout des fragments de dessin à cette taille.
  const minArea = ctx.frameCuts > 0 || ctx.framed.length > 0 ? FRAME_TUNING.panelMinArea : CLEAN_PAGE_MIN_AREA;

  for (const c of comps) {
    if (c.area < 0.0015 * pageArea) continue;
    const box = { x: c.x0 - 1, y: c.y0 - 1, w: c.x1 - c.x0 + 3, h: c.y1 - c.y0 + 3, area: c.area, comp: c };
    const thin = Math.min(box.w, box.h) < unit * 5.5;
    const isBig = box.w * box.h >= minArea * pageArea && !thin;
    (isBig ? big : small).push(box);
  }

  big.push(...ctx.framed);
  const gapLimit = unit * 1.5;
  for (const s of small) {
    let target = null;
    let bestGap = gapLimit;
    for (const b of big) {
      if (b.framed) continue;
      const gap = boxGap(s, b);
      if (gap <= bestGap) {
        bestGap = gap;
        target = b;
      }
    }
    if (target) absorb(target, s);
  }

  // Une boîte presque contenue dans une autre appartient à cette autre.
  big.sort((a, b) => b.w * b.h - a.w * a.h);
  const kept = [];
  for (const b of big) {
    if (b.framed) {
      kept.push(b);
      continue;
    }
    const boxArea = b.w * b.h;
    const host = kept.find((k) => {
      const overlap = overlapArea(k, b);
      if (k.framed) return overlap >= 0.8 * boxArea;
      const isIsland = overlap >= 0.9 * boxArea && boxArea < 0.25 * k.w * k.h;
      return isIsland || (overlap >= 0.8 * boxArea && shapeOverlap(k.comp, b.comp) >= 0.8);
    });
    if (host) {
      // Un débris dans un cadre disparaît : le cadre fait foi.
      if (!host.framed) absorb(host, b);
    } else {
      kept.push(b);
    }
  }

  return kept.map((b) => {
    if (b.framed) return { x: b.x, y: b.y, w: b.w, h: b.h, area: b.area, poly: null, framed: true };
    const trimmed = trimBox(ctx, b, cutMasks);
    return { ...trimmed, area: b.area, poly: hullOf(b, trimmed) };
  });
}

// Part des lignes de `inner` qui tombent dans l'étendue de `outer`.
function shapeOverlap(outer, inner) {
  let inside = 0;
  let total = 0;
  for (const [y, [a, b]] of inner.rows) {
    total += b - a + 1;
    const ext = outer.rows.get(y);
    if (ext) inside += Math.max(0, Math.min(b, ext[1]) - Math.max(a, ext[0]) + 1);
  }
  return total ? inside / total : 0;
}

// `inner` est-elle posée sur `outer` ?
function isInset(inner, outer) {
  return inner.w * inner.h < outer.w * outer.h && overlapArea(inner, outer) >= 0.85 * inner.w * inner.h;
}

function absorb(target, other) {
  const x1 = Math.max(target.x + target.w, other.x + other.w);
  const y1 = Math.max(target.y + target.h, other.y + other.h);
  target.x = Math.min(target.x, other.x);
  target.y = Math.min(target.y, other.y);
  target.w = x1 - target.x;
  target.h = y1 - target.y;
  target.area += other.area;
  target.merged = true;
}

function boxGap(a, b) {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  return Math.max(dx, dy);
}

function overlapArea(a, b) {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

// Retire les bords uniformes restés collés à une case (reste de gouttière).
function trimBox(ctx, box, masks) {
  const { w, h } = ctx;
  let x0 = Math.max(0, box.x);
  let y0 = Math.max(0, box.y);
  let x1 = Math.min(w, box.x + box.w);
  let y1 = Math.min(h, box.y + box.h);
  const uniformRow = (y) => masks.some((m) => frac(m, w, x0, x1, y, y + 1) >= 0.9);
  const uniformCol = (x) => masks.some((m) => frac(m, w, x, x + 1, y0, y1) >= 0.9);
  const limit = Math.round(Math.min(box.w, box.h) * 0.15);
  for (let i = 0; i < limit && y1 - y0 > 4 && uniformRow(y0); i++) y0++;
  for (let i = 0; i < limit && y1 - y0 > 4 && uniformRow(y1 - 1); i++) y1--;
  for (let i = 0; i < limit && x1 - x0 > 4 && uniformCol(x0); i++) x0++;
  for (let i = 0; i < limit && x1 - x0 > 4 && uniformCol(x1 - 1); i++) x1--;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function frac(m, w, x0, x1, y0, y1) {
  let hits = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      hits += m[y * w + x];
      total++;
    }
  }
  return total ? hits / total : 0;
}

// Enveloppe convexe : seulement si la case n'est franchement pas rectangulaire,
// pour que le projecteur suive une case en biais.
function hullOf(box, trimmed) {
  if (box.merged) return null;
  const pts = [];
  for (const [y, [a, b]] of box.comp.rows) {
    pts.push([a, y], [b + 1, y + 1]);
    pts.push([a, y + 1], [b + 1, y]);
  }
  const hull = convexHull(pts);
  const area = polygonArea(hull);
  // Un dessin clairsemé donnerait un contour de fantaisie : le rectangle est plus sûr.
  if (area >= 0.93 * trimmed.w * trimmed.h || box.comp.area < 0.8 * area) return null;
  return simplify(hull, 3);
}

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function polygonArea(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

function simplify(poly, minDist) {
  const out = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minDist) out.push(p);
  }
  return out;
}

function scorePanels(panels, w, h) {
  if (!panels.length) return 0;
  const page = w * h;
  let boxes = 0;
  let inked = 0;
  let large = 0;
  let overlap = 0;
  panels.forEach((p, i) => {
    const area = p.w * p.h;
    boxes += area;
    inked += Math.min(area, p.area);
    if (area >= 0.025 * page) large++;
    for (let j = i + 1; j < panels.length; j++) {
      if (!isInset(p, panels[j]) && !isInset(panels[j], p)) overlap += overlapArea(p, panels[j]);
    }
  });
  const coverage = Math.min(1, (boxes - overlap) / page);
  if (panels.length === 1) return coverage >= 0.6 ? SINGLE_SCORE : 0.2;
  const fill = inked / boxes;
  const regular = large / panels.length;
  const crowd = Math.max(0, panels.length - 12) * 0.03;
  let score = 0.45 * coverage + 0.4 * fill + 0.15 * regular - overlap / boxes - crowd;
  if (coverage < 0.35) score *= 0.7;
  const x0 = Math.min(...panels.map((p) => p.x));
  const y0 = Math.min(...panels.map((p) => p.y));
  const x1 = Math.max(...panels.map((p) => p.x + p.w));
  const y1 = Math.max(...panels.map((p) => p.y + p.h));
  const density = (boxes - overlap) / ((x1 - x0) * (y1 - y0));
  if (density < 0.62) score *= 0.7;
  return score;
}

// Ordre de lecture : découpe récursive en rangées, puis en colonnes.
// `slack` tolère le chevauchement des boîtes de cases obliques.
export function orderPanels(panels, pageW, spread, rtl = false) {
  // Les cases incrustées se lisent selon leur place sur l'hôte, qui lui suit l'ordre normal.
  const insets = panels.filter((p) => panels.some((q) => q !== p && isInset(p, q)));
  if (!insets.length) return orderHosts(panels, pageW, spread, rtl);
  const hosts = orderHosts(panels.filter((p) => !insets.includes(p)), pageW, spread, rtl);
  const before = new Map(hosts.map((host) => [host, []]));
  const after = new Map(hosts.map((host) => [host, []]));
  for (const inset of insets) {
    const host = hosts.filter((q) => isInset(inset, q)).sort((a, b) => a.w * a.h - b.w * b.h)[0] || hosts[0];
    const offset = inset.x + inset.w / 2 - (host.x + host.w / 2);
    (rtl ? offset > 0 : offset < 0) ? before.get(host).push(inset) : after.get(host).push(inset);
  }
  return hosts.flatMap((host) => [...sortRecursive(before.get(host), rtl), host, ...sortRecursive(after.get(host), rtl)]);
}

function orderHosts(panels, pageW, spread, rtl) {
  const center = pageW / 2;
  if (spread && panels.length > 1) {
    const crossing = panels.some((p) => p.x < center - p.w * 0.15 && p.x + p.w > center + p.w * 0.15);
    if (!crossing) {
      const left = panels.filter((p) => p.x + p.w / 2 < center);
      const right = panels.filter((p) => p.x + p.w / 2 >= center);
      const [first, second] = rtl ? [right, left] : [left, right];
      return [...sortRecursive(first, rtl), ...sortRecursive(second, rtl)];
    }
  }
  return sortRecursive(panels, rtl);
}

function sortRecursive(items, rtl) {
  if (items.length <= 1) return items.slice();
  const rows = splitAxis(items, 'y', 'h');
  if (rows.length > 1) return rows.flatMap((g) => sortRecursive(g, rtl));
  const cols = splitAxis(items, 'x', 'w');
  if (cols.length > 1) {
    return (rtl ? cols.reverse() : cols).flatMap((g) => sortRecursive(g, rtl));
  }
  const dir = rtl ? -1 : 1;
  return items.slice().sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || dir * (a.x - b.x));
}

function splitAxis(items, pos, size) {
  const sorted = items.slice().sort((a, b) => a[pos] - b[pos]);
  const groups = [];
  let group = [];
  let end = -Infinity;
  for (const it of sorted) {
    const slack = it[size] * 0.18;
    if (group.length && it[pos] + slack >= end) {
      groups.push(group);
      group = [];
      end = -Infinity;
    }
    group.push(it);
    end = Math.max(end, it[pos] + it[size] - it[size] * 0.18);
  }
  if (group.length) groups.push(group);
  return groups;
}

// Signature des bords gauche et droit, pour reconnaître une illustration
// coupée en deux fichiers consécutifs.
function edgeSignatures({ rgba, w, h, near }, bg) {
  const bgMask = near(bg);
  const inset = Math.max(1, Math.round(w * 0.004));
  const depth = Math.max(2, Math.round(w * 0.01));
  const sample = (fromRight) => {
    const luma = [];
    let bgHits = 0;
    let total = 0;
    const bins = 48;
    for (let k = 0; k < bins; k++) {
      const ya = Math.floor((k * h) / bins);
      const yb = Math.floor(((k + 1) * h) / bins);
      let sum = 0;
      let n = 0;
      for (let y = ya; y < yb; y += 2) {
        for (let d = 0; d < depth; d++) {
          const x = fromRight ? w - 1 - inset - d : inset + d;
          const i = y * w + x;
          const j = i * 4;
          sum += 0.3 * rgba[j] + 0.59 * rgba[j + 1] + 0.11 * rgba[j + 2];
          n++;
          bgHits += bgMask[i];
          total++;
        }
      }
      luma.push(Math.round(sum / Math.max(1, n)));
    }
    return { luma, bgShare: round(bgHits / Math.max(1, total)) };
  };
  return { left: sample(false), right: sample(true) };
}

// Deux pages portrait consécutives forment-elles une seule illustration ?
export function isSpreadPair(first, second, rtl) {
  const portrait = (p) => p.kind === 'single' || p.kind === 'panels';
  if (!portrait(first) || !portrait(second)) return false;
  if (first.panels.length > 2 || second.panels.length > 2) return false;
  const a = rtl ? first.edges.left : first.edges.right;
  const b = rtl ? second.edges.right : second.edges.left;
  if (a.bgShare > 0.9 || b.bgShare > 0.9) return false;

  // Comparaison robuste : un détail qui s'arrête pile à la coupure (une bulle) ne doit
  // pas faire échouer tout le bord.
  const pairs = a.luma.map((v, i) => [v, b.luma[i]]);
  const agreeing = pairs.filter(([x, y]) => Math.abs(x - y) <= 18);
  if (agreeing.length < 0.85 * pairs.length) return false;
  const n = agreeing.length;
  const meanA = agreeing.reduce((sum, [x]) => sum + x, 0) / n;
  const meanB = agreeing.reduce((sum, [, y]) => sum + y, 0) / n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (const [x, y] of agreeing) {
    cov += (x - meanA) * (y - meanB);
    varA += (x - meanA) ** 2;
    varB += (y - meanB) ** 2;
  }
  // Un bord uniforme ne prouve rien (deux pages noires se ressemblent toujours).
  if (varA / n < 60 || varB / n < 60) return false;
  return cov / Math.sqrt(varA * varB) >= 0.75;
}
