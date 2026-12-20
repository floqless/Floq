/// <reference lib="webworker" />
// Whisper (transformers.js) off the main thread. WebGPU when the machine has it, wasm otherwise.
// transformers.js fetches its onnxruntime wasm from jsDelivr into the Cache API and loads it as a blob (our CSP allows blob:),
// and caches model files in the Cache API too ("transformers-cache"), so the second start is offline.
import { pipeline, env } from '@huggingface/transformers';
import type { SttModelId, VoiceLang } from './contract';

type Transcriber = (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text?: string } | { text?: string }[]>;
type In = { type: 'load'; model: SttModelId } | { type: 'transcribe'; id: number; model: SttModelId; audio: Float32Array; lang: VoiceLang };

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_IDS: Record<SttModelId, string> = { 'whisper-base': 'onnx-community/whisper-base', 'whisper-small': 'onnx-community/whisper-small' };
let loaded: { model: SttModelId; run: Transcriber } | null = null;
let loading: Promise<Transcriber> | null = null;
let loadingModel: SttModelId | null = null;

/** transformers.js imports onnxruntime's wasm loader (.mjs) straight from jsDelivr when it thinks it runs in Chrome, which our CSP
 *  (script-src 'self' blob:) blocks: "no available backend found ... [wasm] TypeError: Failed to fetch dynamically imported module".
 *  Fetch it ourselves (cached in the Cache API, so the second start is offline) and hand the runtime a blob: URL, which the CSP allows. */
async function prepareWasmFactory(): Promise<void> {
  const wasm = (env.backends.onnx as unknown as { wasm?: { wasmPaths?: string | { mjs?: string; wasm?: string } } } | undefined)?.wasm;
  const paths = wasm?.wasmPaths;
  if (!wasm || !paths || typeof paths !== 'object' || !paths.mjs || paths.mjs.startsWith('blob:')) return;
  const url = paths.mjs;
  const cache = await caches.open('transformers-cache');
  let response = await cache.match(url);
  if (!response) {
    response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download the speech runtime (${response.status})`);
    await cache.put(url, response.clone());
  }
  const code = (await response.text()).split('globalThis.process?.versions?.node').join('false');
  wasm.wasmPaths = { ...paths, mjs: URL.createObjectURL(new Blob([code], { type: 'text/javascript' })) };
}

async function hasWebGpu(): Promise<boolean> {
  try { const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu; return !!gpu && !!(await gpu.requestAdapter()); } catch { return false; }
}

function load(model: SttModelId): Promise<Transcriber> {
  if (loaded?.model === model) return Promise.resolve(loaded.run);
  if (loading && loadingModel === model) return loading;
  loadingModel = model;
  // transformers.js reports every network chunk of every file (hundreds a second). Sum all files of the model and post
  // at most ~8 times a second, so the main window re-renders a handful of times instead of on every chunk.
  const files = new Map<string, { loaded: number; total: number }>();
  let lastPost = 0;
  const progress_callback = (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== 'progress' || !p.file || !p.total) return;
    files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
    const now = performance.now();
    const done = (p.loaded ?? 0) >= p.total;
    if (!done && now - lastPost < 120) return;
    lastPost = now;
    let loaded = 0, total = 0;
    for (const f of files.values()) { loaded += f.loaded; total += f.total; }
    self.postMessage({ type: 'progress', model, file: 'all', loaded, total });
  };
  loading = (async () => {
    await prepareWasmFactory();
    const gpu = await hasWebGpu();
    let run: Transcriber;
    try {
      run = await pipeline('automatic-speech-recognition', MODEL_IDS[model], gpu
        ? { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, progress_callback }
        : { device: 'wasm', dtype: 'q8', progress_callback }) as unknown as Transcriber;
    } catch (error) {
      if (!gpu) throw error;
      run = await pipeline('automatic-speech-recognition', MODEL_IDS[model], { device: 'wasm', dtype: 'q8', progress_callback }) as unknown as Transcriber;
    }
    loaded = { model, run };
    return run;
  })();
  loading.catch(() => { loading = null; loadingModel = null; });
  return loading;
}

self.onmessage = async (event: MessageEvent<In>) => {
  const msg = event.data;
  try {
    if (msg.type === 'load') { await load(msg.model); self.postMessage({ type: 'ready', model: msg.model }); return; }
    const run = await load(msg.model);
    const out = await run(msg.audio, { language: msg.lang === 'pt' ? 'portuguese' : 'english', task: 'transcribe' });
    const text = (Array.isArray(out) ? out.map(o => o.text ?? '').join(' ') : out.text ?? '').trim();
    self.postMessage({ type: 'result', id: msg.id, text });
  } catch (error) {
    self.postMessage({ type: 'error', id: msg.type === 'transcribe' ? msg.id : undefined, model: msg.model, error: error instanceof Error ? error.message : String(error) });
  }
};
