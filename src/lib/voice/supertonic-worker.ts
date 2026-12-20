/// <reference lib="webworker" />
// Supertonic 3 text-to-speech (on-device ONNX, ~400 MB, downloaded on demand) in a worker. Same pipeline as the reference
// implementation: duration predictor -> text encoder -> N flow-matching steps (vector estimator) -> vocoder, per text chunk.
// Files are cached in the Cache API, so the second start is offline. WASM (CPU): fast enough for a two-sentence reply.
import * as ort from 'onnxruntime-web';
import { SUPERTONIC_BASE as BASE, SUPERTONIC_BYTES, SUPERTONIC_CACHE, SUPERTONIC_FILES as FILES, SUPERTONIC_MODELS as MODELS, SUPERTONIC_STYLES as STYLES } from './supertonic-config';
import { SUPERTONIC_LANGS, chunkSupertonicText, preprocessSupertonicText, supertonicTextIds } from './supertonic-text';

const SILENCE_SECONDS = 0.3;

type In =
  | { type: 'download' }
  | { type: 'say'; id: number; text: string; lang: string; style: string; speed: number; steps: number }
  | { type: 'cancel'; id: number };
interface Config { ae: { sample_rate: number; base_chunk_size: number }; ttl: { latent_dim: number; chunk_compress_factor: number } }
interface Loaded { sessions: Record<(typeof MODELS)[number], ort.InferenceSession>; config: Config; indexer: number[]; styles: Map<string, { ttl: ort.Tensor; dp: ort.Tensor }> }

const post = (message: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);
let loaded: Promise<Loaded> | null = null;
let cancelledUpTo = 0;

/** Download one file into the cache (streaming, with progress); returns its bytes. */
async function fetchCached(path: string, onChunk?: (bytes: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open(SUPERTONIC_CACHE);
  const url = BASE + path;
  const hit = await cache.match(url);
  if (hit) { const buffer = await hit.arrayBuffer(); onChunk?.(buffer.byteLength); return buffer; }
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Could not download ${path} (${response.status})`);
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); size += value.length; onChunk?.(value.length);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  await cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) } }));
  return bytes.buffer;
}

async function download() {
  // Sizes are known from the model card: report against the real total as bytes arrive.
  const TOTAL = SUPERTONIC_BYTES;
  let loadedBytes = 0, lastPost = 0;
  for (const file of FILES) {
    await fetchCached(file, bytes => {
      loadedBytes += bytes;
      const now = performance.now();
      if (now - lastPost > 120) { lastPost = now; post({ type: 'progress', loaded: loadedBytes, total: TOTAL }); }
    });
  }
  post({ type: 'progress', loaded: TOTAL, total: TOTAL });
}

/** onnxruntime's wasm loader (.mjs) is imported from a blob: URL (our CSP forbids a CDN script) and its binary handed over as bytes. */
async function prepareRuntime() {
  const version = ort.env.versions.web, prefix = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/ort-wasm-simd-threaded`;
  const cache = await caches.open(SUPERTONIC_CACHE);
  const get = async (url: string) => {
    let hit = await cache.match(url);
    if (!hit) { const response = await fetch(url); if (!response.ok) throw new Error(`Could not download the speech runtime (${response.status})`); await cache.put(url, response.clone()); hit = response; }
    return hit;
  };
  const [mjs, wasm] = await Promise.all([get(prefix + '.mjs').then(r => r.text()), get(prefix + '.wasm').then(r => r.arrayBuffer())]);
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([mjs], { type: 'text/javascript' })) };
}

function tensorFromJson(json: { data: unknown; dims: number[] }): ort.Tensor {
  return new ort.Tensor('float32', Float32Array.from((json.data as number[]).flat(Infinity) as number[]), json.dims);
}

function load(): Promise<Loaded> {
  return loaded ??= (async () => {
    await prepareRuntime();
    const [config, indexer] = await Promise.all([fetchCached('onnx/tts.json').then(b => JSON.parse(new TextDecoder().decode(b)) as Config), fetchCached('onnx/unicode_indexer.json').then(b => JSON.parse(new TextDecoder().decode(b)) as number[])]);
    const sessions = {} as Loaded['sessions'];
    for (const name of MODELS) sessions[name] = await ort.InferenceSession.create(new Uint8Array(await fetchCached(`onnx/${name}.onnx`)), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return { sessions, config, indexer, styles: new Map() };
  })().catch(error => { loaded = null; throw error; });
}

async function style(model: Loaded, name: string) {
  const known = model.styles.get(name);
  if (known) return known;
  const json = JSON.parse(new TextDecoder().decode(await fetchCached(`voice_styles/${(STYLES as readonly string[]).includes(name) ? name : 'F1'}.json`))) as { style_ttl: { data: unknown; dims: number[] }; style_dp: { data: unknown; dims: number[] } };
  const value = { ttl: tensorFromJson(json.style_ttl), dp: tensorFromJson(json.style_dp) };
  model.styles.set(name, value);
  return value;
}

const first = (out: ort.InferenceSession.OnnxValueMapType) => Object.values(out)[0] as ort.Tensor;
function gaussian(length: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 2) {
    const u = 1 - Math.random(), v = Math.random(), radius = Math.sqrt(-2 * Math.log(u));
    out[i] = radius * Math.cos(2 * Math.PI * v);
    if (i + 1 < length) out[i + 1] = radius * Math.sin(2 * Math.PI * v);
  }
  return out;
}

async function synthesizeChunk(model: Loaded, text: string, lang: string, styleName: string, speed: number, steps: number): Promise<Float32Array> {
  const { sessions, config } = model, s = await style(model, styleName);
  const ids = supertonicTextIds(preprocessSupertonicText(text, lang), model.indexer);
  const n = ids.length;
  const textIds = new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, n]);
  const textMask = new ort.Tensor('float32', new Float32Array(n).fill(1), [1, 1, n]);
  const duration = (first(await sessions.duration_predictor.run({ text_ids: textIds, style_dp: s.dp, text_mask: textMask })).data as Float32Array)[0] / speed;
  const textEmb = first(await sessions.text_encoder.run({ text_ids: textIds, style_ttl: s.ttl, text_mask: textMask }));
  const rate = config.ae.sample_rate, chunk = config.ae.base_chunk_size * config.ttl.chunk_compress_factor;
  const latentLength = Math.max(1, Math.ceil(duration * rate / chunk)), latentDim = config.ttl.latent_dim * config.ttl.chunk_compress_factor;
  const latentMask = new ort.Tensor('float32', new Float32Array(latentLength).fill(1), [1, 1, latentLength]);
  let latent: ort.Tensor = new ort.Tensor('float32', gaussian(latentDim * latentLength), [1, latentDim, latentLength]);
  const total = new ort.Tensor('float32', Float32Array.of(steps), [1]);
  for (let step = 0; step < steps; step++) {
    latent = first(await sessions.vector_estimator.run({ noisy_latent: latent, text_emb: textEmb, style_ttl: s.ttl, text_mask: textMask, latent_mask: latentMask, current_step: new ort.Tensor('float32', Float32Array.of(step), [1]), total_step: total }));
  }
  const wav = first(await sessions.vocoder.run({ latent })).data as Float32Array;
  return wav.slice(0, Math.min(wav.length, Math.floor(duration * rate)));
}

self.onmessage = async (event: MessageEvent<In>) => {
  const msg = event.data;
  if (msg.type === 'cancel') { cancelledUpTo = Math.max(cancelledUpTo, msg.id); return; }
  try {
    if (msg.type === 'download') { await download(); post({ type: 'downloaded' }); return; }
    const model = await load();
    const lang = (SUPERTONIC_LANGS as readonly string[]).includes(msg.lang) ? msg.lang : 'na';
    const chunks = chunkSupertonicText(msg.text);
    for (let i = 0; i < chunks.length; i++) {
      if (msg.id <= cancelledUpTo) return;
      const samples = await synthesizeChunk(model, chunks[i], lang, msg.style, msg.speed, msg.steps);
      if (msg.id <= cancelledUpTo) return;
      // Silence between chunks rides at the end of every chunk but the last, so the player only has to queue buffers.
      const padded = i < chunks.length - 1 ? (() => { const out = new Float32Array(samples.length + Math.floor(SILENCE_SECONDS * model.config.ae.sample_rate)); out.set(samples); return out; })() : samples;
      post({ type: 'chunk', id: msg.id, samples: padded, sampleRate: model.config.ae.sample_rate, last: i === chunks.length - 1 }, [padded.buffer]);
    }
  } catch (error) {
    post({ type: 'error', id: msg.type === 'say' ? msg.id : undefined, error: error instanceof Error ? error.message : String(error) });
  }
};
