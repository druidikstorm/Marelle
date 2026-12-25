// SPDX-License-Identifier: Apache-2.0
// Planches synthétiques à vérité terrain connue : elles servent au banc d'essai
// du détecteur et à l'album de démonstration. Tout est déterministe (graine).

function rngFrom(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

const PALETTES = [
  ['#7fc8f8', '#f9f9f9', '#ffe45e', '#ff6392', '#5aa9e6'],
  ['#f4a259', '#5b8e7d', '#bc4b51', '#f4e285', '#8cb369'],
  ['#2d3047', '#419d78', '#e0a458', '#c04abc', '#fff8f0'],
  ['#8ecae6', '#219ebc', '#ffb703', '#fb8500', '#023047'],
];

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function makeCanvas(w, h, fill) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, w, h);
  return { canvas, ctx };
}

function polyBox(poly) {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function tracePoly(ctx, poly) {
  ctx.beginPath();
  poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

function balloon(ctx, x, y, w, h, rng, ink = '#111') {
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#222';
  const lines = Math.max(2, Math.round(h / 30));
  for (let i = 0; i < lines; i++) {
    const lw = w * (0.45 + rng() * 0.2);
    ctx.fillRect(x - lw / 2, y - h * 0.28 + (i * h * 0.56) / Math.max(1, lines - 1) - 3, lw, 6);
  }
}

function figure(ctx, x, y, size, ink) {
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(x, y, size * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x - size * 0.16, y + size * 0.2, size * 0.32, size * 0.65);
}

// Remplit une case polygonale d'une petite scène en couleurs.
function scene(ctx, poly, rng, options = {}) {
  const { frame = true, bare = false, night = false, ballooned = true } = options;
  const box = polyBox(poly);
  const palette = pick(rng, PALETTES);
  ctx.save();
  tracePoly(ctx, poly);
  ctx.clip();
  if (!bare) {
    const grad = ctx.createLinearGradient(box.x, box.y, box.x, box.y + box.h);
    grad.addColorStop(0, night ? '#10131f' : pick(rng, palette));
    grad.addColorStop(1, night ? '#1b2340' : pick(rng, palette));
    ctx.fillStyle = grad;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = pick(rng, palette);
      ctx.globalAlpha = 0.65;
      ctx.fillRect(box.x + rng() * box.w, box.y + box.h * (0.4 + rng() * 0.6), box.w * (0.1 + rng() * 0.3), box.h);
      ctx.globalAlpha = 1;
    }
  } else {
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 4;
    for (let i = 0; i < 26; i++) {
      ctx.beginPath();
      const x = box.x + box.w * (0.05 + rng() * 0.9);
      const y = box.y + box.h * (0.05 + rng() * 0.9);
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rng() - 0.5) * box.w * 0.5, y + (rng() - 0.5) * box.h * 0.5);
      ctx.stroke();
    }
    ctx.strokeRect(box.x + box.w * 0.02, box.y + box.h * 0.02, box.w * 0.96, box.h * 0.96);
  }
  const count = 1 + Math.floor(rng() * 3);
  for (let i = 0; i < count; i++) {
    figure(ctx, box.x + box.w * (0.15 + rng() * 0.7), box.y + box.h * (0.45 + rng() * 0.2), Math.min(box.w, box.h) * 0.4, night ? '#c9d2ff' : '#26263a');
  }
  if (ballooned && box.w > 220 && box.h > 180) {
    balloon(ctx, box.x + box.w * (0.3 + rng() * 0.4), box.y + box.h * 0.2, Math.min(box.w * 0.6, 320), Math.min(box.h * 0.26, 130), rng);
  }
  ctx.restore();
  if (frame) {
    ctx.strokeStyle = night ? '#000' : '#111';
    ctx.lineWidth = 5;
    tracePoly(ctx, poly);
    ctx.stroke();
  }
}

function rect(x, y, w, h) {
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

// Grille : rows = [[fractions de largeur, ...], ...], hauteurs réparties.
function gridLayout(W, H, margin, gutter, rows, heights) {
  const total = H - 2 * margin - gutter * (rows.length - 1);
  const sum = heights ? heights.reduce((a, b) => a + b, 0) : rows.length;
  const out = [];
  let y = margin;
  rows.forEach((row, r) => {
    const rh = (total * (heights ? heights[r] : 1)) / sum;
    const free = W - 2 * margin - gutter * (row.length - 1);
    const rowSum = row.reduce((a, b) => a + b, 0);
    let x = margin;
    for (const part of row) {
      const pw = (free * part) / rowSum;
      out.push(rect(x, y, pw, rh));
      x += pw + gutter;
    }
    y += rh + gutter;
  });
  return out;
}

function pageNumber(ctx, W, H, n) {
  ctx.fillStyle = '#333';
  ctx.font = '26px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(String(n), W / 2, H - 22);
}

function finish(name, canvas, panels, extra = {}) {
  const { width: W, height: H } = canvas;
  const truth = panels.map((poly) => {
    const b = polyBox(poly);
    return { x: Math.max(0, b.x) / W, y: Math.max(0, b.y) / H, w: Math.min(b.w, W) / W, h: Math.min(b.h, H) / H };
  });
  return { name, canvas, truth, rtl: false, kind: truth.length > 1 ? 'panels' : 'single', ...extra };
}

const W = 1400;
const H = 2000;

function reorderRows(panels, rowsLengths) {
  // Ordre manga : rangées de haut en bas, cases de droite à gauche.
  const out = [];
  let i = 0;
  for (const n of rowsLengths) {
    out.push(...panels.slice(i, i + n).reverse());
    i += n;
  }
  return out;
}

const MAKERS = {
  'grille-blanche': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = gridLayout(W, H, 80, 30, [[1, 1], [2, 1, 1], [1, 2]], [1, 1.1, 1]);
    panels.forEach((p) => scene(ctx, p, rng));
    pageNumber(ctx, W, H, 12);
    return finish('grille-blanche', canvas, panels);
  },
  'papier-jauni': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#efe6cf');
    const panels = gridLayout(W, H, 90, 26, [[1], [1, 1, 1], [1, 1]], [0.9, 1, 1.1]);
    panels.forEach((p) => scene(ctx, p, rng));
    pageNumber(ctx, W, H, 33);
    return finish('papier-jauni', canvas, panels);
  },
  'gouttieres-noires': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#000');
    const panels = gridLayout(W, H, 50, 32, [[1, 2], [1], [2, 1]]);
    panels.forEach((p) => scene(ctx, p, rng, { frame: false }));
    return finish('gouttieres-noires', canvas, panels);
  },
  'marge-blanche-gouttieres-noires': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    ctx.fillStyle = '#000';
    ctx.fillRect(70, 70, W - 140, H - 140);
    const panels = gridLayout(W - 180, H - 180, 0, 28, [[1, 1], [1, 2], [1]]).map((p) => p.map(([x, y]) => [x + 90, y + 90]));
    panels.forEach((p) => scene(ctx, p, rng, { frame: false }));
    return finish('marge-blanche-gouttieres-noires', canvas, panels);
  },
  'fond-colore': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#f7c948');
    const panels = gridLayout(W, H, 70, 34, [[1, 1, 1], [1, 1], [1, 2]]);
    panels.forEach((p) => scene(ctx, p, rng));
    return finish('fond-colore', canvas, panels);
  },
  'colonne-haute': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const g = 30;
    const m = 70;
    const left = (W - 2 * m - g) * 0.42;
    const right = W - 2 * m - g - left;
    const top = H * 0.62;
    const a = rect(m, m, left, top - m);
    const bh = (top - m - g) / 2;
    const b = rect(m + left + g, m, right, bh);
    const c = rect(m + left + g, m + bh + g, right, bh);
    const d = rect(m, top + g, W - 2 * m, H - top - g - m);
    const panels = [a, b, c, d];
    panels.forEach((p) => scene(ctx, p, rng));
    return finish('colonne-haute', canvas, panels);
  },
  'manga-colonne-droite': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const g = 26;
    const m = 70;
    const right = (W - 2 * m - g) * 0.42;
    const left = W - 2 * m - g - right;
    const top = H * 0.62;
    const a = rect(W - m - right, m, right, top - m);
    const bh = (top - m - g) / 2;
    const b = rect(m, m, left, bh);
    const c = rect(m, m + bh + g, left, bh);
    const d = rect(m, top + g, W - 2 * m, H - top - g - m);
    const panels = [a, b, c, d];
    panels.forEach((p) => scene(ctx, p, rng, { bare: true }));
    return finish('manga-colonne-droite', canvas, panels, { rtl: true });
  },
  'manga-obliques': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const m = 70;
    const g = 24;
    const x0 = m;
    const x1 = W - m;
    // Deux gouttières obliques horizontales, une verticale oblique dans la première bande.
    const yA = 620;
    const yB = 780;
    const yC = 1240;
    const yD = 1120;
    const xTop = 860;
    const xBot = 700;
    const a = [[xTop + g, m], [x1, m], [x1, yB - g * 0.5], [xBot + g, yA + (yB - yA) * ((xBot + g - x0) / (x1 - x0)) - g * 0.5]];
    const b = [[x0, m], [xTop - g, m], [xBot - g, yA + (yB - yA) * ((xBot - g - x0) / (x1 - x0)) - g * 0.5], [x0, yA - g * 0.5]];
    const c = [[x0, yA + g * 0.5], [x1, yB + g * 0.5], [x1, yD - g * 0.5], [x0, yC - g * 0.5]];
    const d = [[x0, yC + g * 0.5], [x1, yD + g * 0.5], [x1, H - m], [x0, H - m]];
    const panels = [a, b, c, d];
    panels.forEach((p) => scene(ctx, p, rng));
    return finish('manga-obliques', canvas, panels, { rtl: true, slanted: true });
  },
  'manga-sans-cadre': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = reorderRows(gridLayout(W, H, 90, 60, [[1, 1], [1], [1, 1]]), [2, 1, 2]);
    panels.forEach((p) => scene(ctx, p, rng, { bare: true, frame: false, ballooned: false }));
    return finish('manga-sans-cadre', canvas, panels, { rtl: true });
  },
  'fond-perdu': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = [rect(0, 0, W, 700), rect(60, 730, 620, 560), rect(710, 730, 630, 560), rect(0, 1320, W, 680)];
    panels.forEach((p) => scene(ctx, p, rng, { frame: false }));
    return finish('fond-perdu', canvas, panels);
  },
  'bulle-a-cheval': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = gridLayout(W, H, 70, 28, [[1, 1], [1, 1], [1]], [1, 1, 0.9]);
    panels.forEach((p) => scene(ctx, p, rng, { ballooned: false }));
    // Bulle à cheval sur la gouttière horizontale, puis sur la verticale.
    balloon(ctx, 460, 668, 420, 180, rng);
    balloon(ctx, 700, 1000, 300, 160, rng);
    return finish('bulle-a-cheval', canvas, panels);
  },
  'cases-de-nuit': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = gridLayout(W, H, 80, 24, [[1, 1], [1, 1, 1], [1]]);
    panels.forEach((p) => scene(ctx, p, rng, { night: true }));
    return finish('cases-de-nuit', canvas, panels);
  },
  'petites-cases': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    const panels = gridLayout(W, H, 60, 18, [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]]);
    panels.forEach((p) => scene(ctx, p, rng, { ballooned: false }));
    return finish('petites-cases', canvas, panels);
  },
  'pleine-page': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#222');
    scene(ctx, rect(0, 0, W, H), rng, { frame: false });
    return finish('pleine-page', canvas, [rect(0, 0, W, H)]);
  },
  'couverture-sur-blanc': (rng) => {
    const { canvas, ctx } = makeCanvas(W, H, '#fff');
    scene(ctx, rect(0, 0, W, H), rng, { frame: false });
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 110px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MARELLE', W / 2, 220);
    return finish('couverture-sur-blanc', canvas, [rect(0, 0, W, H)]);
  },
  'double-illustration': (rng) => {
    const SW = W * 2;
    const { canvas, ctx } = makeCanvas(SW, H, '#111');
    scene(ctx, rect(0, 0, SW, H), rng, { frame: false });
    return finish('double-illustration', canvas, [rect(0, 0, SW, H)], { kind: 'spread' });
  },
  'double-avec-cases': (rng) => {
    const SW = W * 2;
    const { canvas, ctx } = makeCanvas(SW, H, '#fff');
    const panelsLeft = gridLayout(W, H, 70, 30, [[1, 1], [1]]);
    const panelsRight = gridLayout(W, H, 70, 30, [[1], [1, 1]]).map((p) => p.map(([x, y]) => [x + W, y]));
    const panels = [...panelsLeft, ...panelsRight];
    panels.forEach((p) => scene(ctx, p, rng));
    return finish('double-avec-cases', canvas, panels, { kind: 'spread-panels' });
  },
  'double-avec-cases-manga': (rng) => {
    const SW = W * 2;
    const { canvas, ctx } = makeCanvas(SW, H, '#fff');
    const panelsLeft = reorderRows(gridLayout(W, H, 70, 30, [[1, 1], [1]]), [2, 1]);
    const panelsRight = reorderRows(gridLayout(W, H, 70, 30, [[1], [1, 1]]), [1, 2]).map((p) => p.map(([x, y]) => [x + W, y]));
    const panels = [...panelsRight, ...panelsLeft];
    panels.forEach((p) => scene(ctx, p, rng));
    return finish('double-avec-cases-manga', canvas, panels, { kind: 'spread-panels', rtl: true });
  },
};

export const PAGE_KINDS = Object.keys(MAKERS);

export function makePage(kind, seed = 7) {
  return MAKERS[kind](rngFrom(seed * 2654435761 + kind.length * 97));
}

// Une illustration coupée en deux fichiers : [gauche, droite] au format portrait.
export function makeSplitSpread(seed = 7) {
  const { canvas } = makePage('double-illustration', seed);
  return [0, 1].map((i) => {
    const { canvas: part, ctx } = makeCanvas(W, H, '#000');
    ctx.drawImage(canvas, -i * W, 0);
    return part;
  });
}

// Dégrade une planche comme le ferait un scan : légère rotation, bruit, ombre de reliure.
export function scanned(source, seed = 11, angle = 0.4) {
  const rng = rngFrom(seed);
  const { width, height } = source;
  const { canvas, ctx } = makeCanvas(width, height, '#fbf8f0');
  ctx.translate(width / 2, height / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.drawImage(source, -width / 2, -height / 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const grad = ctx.createLinearGradient(0, 0, width * 0.05, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0.12)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width * 0.05, height);
  const img = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < img.data.length; i += 4) {
    const noise = (rng() - 0.5) * 14;
    img.data[i] += noise;
    img.data[i + 1] += noise;
    img.data[i + 2] += noise;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Encodage impossible'))), type, quality);
  });
}
