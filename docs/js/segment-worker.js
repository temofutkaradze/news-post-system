// SPDX-License-Identifier: AGPL-3.0-or-later
// This disposable worker is loaded ONLY after the user requests automatic masking.
// Same IMG.LY ISNet models and image preparation as @imgly/background-removal 1.5.5,
// run directly with ONNX Runtime Web so that several CPU threads can be used.
const RUNTIME = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const MODELS = 'https://staticimgly.com/@imgly/background-removal-data/1.5.5/dist/';
const SIZE = 1024;

// Model files are kept on the device, so they are downloaded once. The version is pinned
// and the pieces are named by their content, so a stored copy never goes stale.
const STORE = 'isnet-1.5.5';
let downloaded = false;

async function file(name, size) {
  const url = new URL(name, MODELS).href;
  let store;
  try {
    store = await caches.open(STORE);
    const saved = await (await store.match(url))?.blob();
    if (saved && (size === undefined || saved.size === size)) return saved;
  } catch { /* storage unavailable, e.g. private browsing: download instead */ }
  downloaded = true;
  const response = await fetch(url);
  if (!response.ok) throw Error('The model could not be downloaded.');
  const blob = await response.blob();
  if (size !== undefined && blob.size !== size) throw Error('The model download was incomplete.');
  try { await store?.put(url, new Response(blob)); } catch { /* no room: it still works, just not saved */ }
  return blob;
}

async function loadModel(name) {
  const entry = JSON.parse(await (await file('resources.json')).text())[`/models/${name}`];
  if (!entry) throw Error('The model is missing from the model list.');
  let received = 0;
  const parts = await Promise.all(entry.chunks.map(async chunk => {
    const size = chunk.offsets[1] - chunk.offsets[0], blob = await file(chunk.hash, size);
    received += size;
    if (downloaded) self.postMessage({ kind: 'progress', downloading: true, percent: Math.round(received / entry.size * 100) });
    return blob;
  }));
  return new Blob(parts).arrayBuffer();
}

function resize(source, sw, sh, channels, dw, dh) {
  const out = new Uint8Array(dw * dh * channels), scaleX = sw / dw, scaleY = sh / dh;
  let target = 0;
  for (let y = 0; y < dh; y++) {
    const py = y * scaleY, y1 = Math.floor(py), y2 = Math.min(Math.ceil(py), sh - 1), dy = py - y1;
    for (let x = 0; x < dw; x++) {
      const px = x * scaleX, x1 = Math.floor(px), x2 = Math.min(Math.ceil(px), sw - 1), dx = px - x1;
      const a = (y1 * sw + x1) * channels, b = (y1 * sw + x2) * channels, c = (y2 * sw + x1) * channels, d = (y2 * sw + x2) * channels;
      for (let k = 0; k < channels; k++)
        out[target++] = (1 - dx) * (1 - dy) * source[a + k] + dx * (1 - dy) * source[b + k] + (1 - dx) * dy * source[c + k] + dx * dy * source[d + k];
    }
  }
  return out;
}

self.onmessage = async ({ data }) => {
  try {
    const threads = !data.single && self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    const [ort, model] = await Promise.all([
      import(`${RUNTIME}ort.wasm.min.mjs`),
      loadModel(data.quality === 'detail' ? 'isnet_fp16' : 'isnet_quint8')
    ]);
    ort.env.wasm.wasmPaths = RUNTIME;
    ort.env.wasm.numThreads = threads;
    self.postMessage({ kind: 'starting', threads });
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    self.postMessage({ kind: 'ready', threads, saved: !downloaded });
    self.postMessage({ kind: 'progress', downloading: false, percent: null });

    const bitmap = await createImageBitmap(data.blob), { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height), context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0); bitmap.close();
    const image = context.getImageData(0, 0, width, height);
    const small = resize(image.data, width, height, 4, SIZE, SIZE), pixels = SIZE * SIZE, input = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i++) for (let k = 0; k < 3; k++) input[k * pixels + i] = (small[i * 4 + k] - 128) / 256;
    const result = (await session.run({ input: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) })).output.data;
    const alpha = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) alpha[i] = result[i] * 255;
    const full = resize(alpha, SIZE, SIZE, 1, width, height);
    for (let i = 0; i < full.length; i++) image.data[i * 4 + 3] = full[i];
    context.putImageData(image, 0, 0);
    self.postMessage({ kind: 'result', blob: await canvas.convertToBlob({ type: 'image/png' }) });
  } catch (error) {
    self.postMessage({ kind: 'error', message: String(error?.message || error).slice(0, 350) });
  }
};
