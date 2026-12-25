// SPDX-License-Identifier: Apache-2.0
// RF-DETR dans le navigateur (WebAssembly). Sur Android, le moteur natif prend le relais : voir service.js.
const VENDOR = new URL('../../vendor/onnxruntime/', import.meta.url).href;
const MODEL = new URL('../../models/panels-rfdetr-medium-576.onnx', import.meta.url).href;

let loading = null;

function load() {
  if (!loading) {
    loading = (async () => {
      const ort = await import(`${VENDOR}ort.wasm.min.mjs`);
      ort.env.wasm.wasmPaths = VENDOR;
      ort.env.wasm.numThreads = 1;
      return { ort, session: await ort.InferenceSession.create(MODEL, { executionProviders: ['wasm'] }) };
    })();
  }
  return loading;
}

// `rgb` : image étirée au carré, octets RVB. Renvoie [cx, cy, w, h, confiance] en 0..1.
export async function runModelWasm(rgb, size, threshold) {
  const { ort, session } = await load();
  const pixels = size * size;
  const input = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i++) {
    input[i] = rgb[i * 3];
    input[pixels + i] = rgb[i * 3 + 1];
    input[2 * pixels + i] = rgb[i * 3 + 2];
  }
  const output = await session.run({ image: new ort.Tensor('float32', input, [1, 3, size, size]) });
  const [boxes, logits] = Object.values(output).sort((a, b) => a.dims[2] - b.dims[2]);
  const found = [];
  for (let i = 0; i < boxes.dims[1]; i++) {
    const confidence = 1 / (1 + Math.exp(-logits.data[i * 5 + 1]));
    if (confidence >= threshold) found.push([...boxes.data.slice(i * 4, i * 4 + 4), confidence]);
  }
  return found;
}
