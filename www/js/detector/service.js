// SPDX-License-Identifier: Apache-2.0
// File d'analyse : un seul worker, la demande la plus récente passe d'abord
// (la page affichée prime sur le préchargement), résultats conservés en base.
import { db } from '../db.js';
import { DETECTOR_VERSION } from './panels.js';

let worker = null;
let nextId = 1;
let running = null;
const pending = new Map();
const queue = [];
const inFlight = new Map();
// Analyses légères (mode page) : gardées en mémoire seulement, jamais à la place d'une vraie.
const lightResults = new Map();
const LIGHT_KEEP = 200;

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const native = window.MarelleNative;
  worker.postMessage({ init: { native: Boolean(native) } });
  // Réponse du moteur natif d'Android, appelée depuis le code Java.
  window.marelleModelDone = (request, found, error) => worker.postMessage({ modelReply: request, found, error });
  worker.onmessage = ({ data }) => {
    if (data.modelRequest) {
      native.detect(data.modelRequest, data.base64, data.size, data.threshold);
      return;
    }
    const job = pending.get(data.id);
    pending.delete(data.id);
    running = null;
    if (job) {
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.result);
    }
    pump();
  };
  worker.onerror = (event) => {
    if (running) {
      pending.delete(running.id);
      running.reject(new Error(event.message || 'Analyse impossible'));
      running = null;
    }
    pump();
  };
  return worker;
}

async function pump() {
  if (running || !queue.length) return;
  const job = queue.pop();
  running = job;
  try {
    const blob = await job.getBlob();
    pending.set(job.id, job);
    ensureWorker().postMessage({ id: job.id, blob, light: job.light });
  } catch (error) {
    running = null;
    job.reject(error);
    pump();
  }
}

// Les pages encore en attente ne servent plus quand le lecteur se ferme.
export function dropPendingAnalyses() {
  for (const job of queue.splice(0)) job.reject(new Error('cancelled'));
}

export function analyzePage(bookId, page, getBlob, { light = false } = {}) {
  const key = `${bookId}:${page}`;
  const flightKey = light ? `${key}:light` : key;
  if (inFlight.has(flightKey)) return inFlight.get(flightKey);
  const promise = (async () => {
    const cached = await db.getAnalysis(key);
    if (cached && cached.version === DETECTOR_VERSION) return cached;
    if (light && lightResults.has(key)) return lightResults.get(key);
    const result = await new Promise((resolve, reject) => {
      queue.push({ id: nextId++, getBlob, light, resolve, reject });
      pump();
    });
    if (light) {
      if (lightResults.size >= LIGHT_KEEP) lightResults.delete(lightResults.keys().next().value);
      lightResults.set(key, result);
    } else {
      await db.putAnalysis(key, result);
    }
    return result;
  })().finally(() => inFlight.delete(flightKey));
  inFlight.set(flightKey, promise);
  return promise;
}
