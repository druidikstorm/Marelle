// SPDX-License-Identifier: Apache-2.0
// La logique d'analyse d'une page : le modèle d'IA décide des cases, quel que soit le style.
// Le détecteur classique ne sert que de secours, si le modèle n'est pas disponible.
import { analysisSize, applyModelPanels, detect, pageSignature } from './panels.js';

export const MODEL_SIZE = 576;
export const MODEL_THRESHOLD = 0.4;

function stretched(bitmap, sx, sw) {
  const canvas = new OffscreenCanvas(MODEL_SIZE, MODEL_SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, 0, sw, bitmap.height, 0, 0, MODEL_SIZE, MODEL_SIZE);
  const { data } = ctx.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE);
  const rgb = new Uint8Array(3 * MODEL_SIZE * MODEL_SIZE);
  for (let i = 0, j = 0; j < data.length; i += 3, j += 4) {
    rgb[i] = data[j];
    rgb[i + 1] = data[j + 1];
    rgb[i + 2] = data[j + 2];
  }
  return rgb;
}

// Le modèle a appris sur des pages simples : une double page est analysée moitié par moitié.
async function modelPanels(bitmap, runModel, spread) {
  const parts = spread ? [[0, bitmap.width / 2], [bitmap.width / 2, bitmap.width / 2]] : [[0, bitmap.width]];
  const panels = [];
  for (const [sx, sw] of parts) {
    const found = await runModel(stretched(bitmap, sx, sw), MODEL_SIZE, MODEL_THRESHOLD);
    for (const [cx, cy, w, h, confidence] of found) {
      panels.push({ x: (sx + (cx - w / 2) * sw) / bitmap.width, y: cy - h / 2, w: (w * sw) / bitmap.width, h, confidence });
    }
  }
  return panels;
}

export async function analysePage(bitmap, runModel, { light = false } = {}) {
  const { width, height } = bitmap;
  const { w, h } = analysisSize(width, height);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const started = performance.now();
  if (light) {
    const spread = width / height > 1.15;
    return {
      ...pageSignature(data, w, h),
      light: true,
      kind: spread ? 'spread' : 'single',
      panels: [{ x: 0, y: 0, w: 1, h: 1, poly: null, confidence: 1 }],
      rtlOrder: [0],
      ms: Math.round(performance.now() - started),
      width,
      height,
    };
  }
  try {
    const spread = width / height > 1.15;
    const panels = await modelPanels(bitmap, runModel, spread);
    const result = applyModelPanels(pageSignature(data, w, h), panels, width, height, { rgba: data, w, h });
    return { ...result, ms: Math.round(performance.now() - started), width, height };
  } catch (error) {
    console.warn('Modèle de cases indisponible, détecteur classique :', error);
    return { ...detect(data, w, h), width, height };
  }
}
