// SPDX-License-Identifier: Apache-2.0
import { analysePage } from './pipeline.js';
import { runModelWasm } from './model.js';

let useNative = false;
let nextRequest = 1;
const waiting = new Map();

function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

// Sur Android, le moteur natif n'est accessible que depuis la page : on passe par elle.
function runModelNative(rgb, size, threshold) {
  return new Promise((resolve, reject) => {
    const request = nextRequest++;
    waiting.set(request, { resolve, reject });
    self.postMessage({ modelRequest: request, base64: toBase64(rgb), size, threshold });
  });
}

self.onmessage = async ({ data }) => {
  if (data.init) {
    useNative = data.init.native;
    return;
  }
  if (data.modelReply) {
    const job = waiting.get(data.modelReply);
    waiting.delete(data.modelReply);
    if (job) {
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.found);
    }
    return;
  }
  const { id, blob, light } = data;
  try {
    const bitmap = await createImageBitmap(blob);
    const result = await analysePage(bitmap, useNative ? runModelNative : runModelWasm, { light });
    bitmap.close();
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message ? error.message : error) });
  }
};
