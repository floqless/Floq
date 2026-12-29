/**
 * The voice engine: one instance for the app, living in the MAIN window (the island is only its remote, like notification
 * audio). Pipeline: microphone -> Silero VAD (segments) -> Vosk with a grammar of the wake phrases -> Whisper for the request
 * -> confirm on the island -> the target session's input -> the agent's answer is spoken.
 * Nothing here talks to a server except to download models; no audio leaves the computer.
 */
import { DEFAULT_VOICE_SETTINGS, wakePhrases, type IslandVoiceState, type SttModelId, type VoiceController, type VoiceModelStatus, type VoicePhase, type VoiceSettings, type VoiceTarget } from './contract';
import { SUPERTONIC_BASE, SUPERTONIC_BYTES, SUPERTONIC_CACHE, SUPERTONIC_FILES } from './supertonic-config';
import { mergeVoiceSettings, stripWakePhrase, summaryForSpeech, voiceRequestText } from './engine-utils';
import { fileFromTarGz, wakeHeard, wakePlan, wordsOfFst, type WakePlan } from './vocabulary';

declare const __VAD_ORT_VERSION__: string;

const STORAGE_KEY = 'floq.voice';
const CACHE = 'floq-voice-models-v1';
/** Vosk small models (Apache 2.0) as the tar.gz vosk-browser loads; CORS-readable mirrors. */
const WAKE_URLS = {
  pt: 'https://huggingface.co/Andesprit/vosk-small/resolve/main/vosk-model-small-pt-0.3.tar.gz',
  en: 'https://huggingface.co/Andesprit/vosk-small/resolve/main/vosk-model-small-en-us-0.15.tar.gz',
} as const;
const VAD_ORT_MJS = () => VAD_ORT_WASM().replace(/\.wasm$/, '.mjs');
const VAD_ORT_WASM = () => `https://cdn.jsdelivr.net/npm/onnxruntime-web@${typeof __VAD_ORT_VERSION__ === 'string' ? __VAD_ORT_VERSION__ : '1.31.1'}/dist/ort-wasm-simd-threaded.wasm`;
const SIZES: Record<VoiceModelStatus['id'], number> = { vad: 15_000_000, 'wake-pt': 32_000_000, 'wake-en': 40_000_000, 'whisper-base': 150_000_000, 'whisper-small': 500_000_000, 'tts-supertonic': SUPERTONIC_BYTES };
const LABELS: Record<VoiceModelStatus['id'], string> = { vad: 'Speech detection (Silero VAD)', 'wake-pt': 'Wake phrase, Portuguese (Vosk)', 'wake-en': 'Wake phrase, English (Vosk)', 'whisper-base': 'Speech to text (Whisper base)', 'whisper-small': 'Speech to text (Whisper small)', 'tts-supertonic': 'Voice (Supertonic)' };
/** After the wake phrase alone, how long to wait for the request to start. */
const FOLLOW_UP_MS = 8000;
/** Push-to-talk / "Try it" recording cap. */
const MAX_RECORD_MS = 60000;
/** A request that never pauses (noise taken for speech) is closed here. */
const MAX_SPEECH_MS = 45000;
/** How long "Sent to X" stays on the island before it steps aside; the reply is still awaited in the background. */
const SENT_SHOWN_MS = 2500;
const REPLY_WAIT_MS = 10 * 60_000;
/** A message such as "I didn't hear anything" leaves by itself: while it stays, the wake phrase would not be heard. */
const PROBLEM_SHOWN_MS = 9000;
/** Longer than any wake phrase with the silence after it: the request came in the same breath, also when only the phrase was recognised. */
const ONE_BREATH_SAMPLES = 16000 * 3.4;

type VadInstance = { start(): Promise<void> | void; pause(): Promise<void> | void; destroy(): Promise<void> | void };
type Recognizer = { on(event: 'result' | 'partialresult', cb: (m: { result?: { text?: string } }) => void): void; acceptWaveformFloat(b: Float32Array, rate: number): void; retrieveFinalResult(): void; remove(): void };
type VoskModel = { KaldiRecognizer: new (rate: number, grammar?: string) => Recognizer; terminate(): void };

export interface VoiceHost {
  /** Sends text to the resolved target; returns it, or null when there is no session to talk to. */
  send(text: string, target: VoiceTarget): Promise<{ id: string; title: string } | null>;
  /** The agent's answer to that request, null while it is at it. */
  answer(sessionId: string, transcript: string, sentAt: number): Promise<{ id: string; text: string } | null>;
  /** News the agent sent by itself later: the first "Voice reply" notification of that session created after sentAt. */
  findReply(sessionId: string, sentAt: number): { id: string; body: string | null } | null;
  markRead(id: string): void;
}

async function cachedBytes(url: string, onProgress?: (loaded: number, total: number | null) => void): Promise<Blob> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) { const blob = await hit.blob(); onProgress?.(blob.size, blob.size); return blob; }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || null;
  const reader = res.body.getReader(), chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); loaded += value.length; onProgress?.(loaded, total);
  }
  const blob = new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'application/octet-stream' });
  await cache.put(url, new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } }));
  return blob;
}

const concat = (parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

export class VoiceEngine {
  settings: VoiceSettings = DEFAULT_VOICE_SETTINGS;
  state: IslandVoiceState = { phase: 'off', level: 0, transcript: '', target: null, reply: null, confirmUntil: null, wakePhrase: '', rev: 0 };
  models: VoiceModelStatus[] = [];
  voices: VoiceController['voices'] = [];
  warnings: string[] = [];
  private listeners = new Set<() => void>();
  private host: VoiceHost | null = null;
  private vad: VadInstance | null = null;
  private vadStarting: Promise<VadInstance> | null = null;
  private micOpen = false;
  private vosk: { lang: string; model: VoskModel; recognizer: Recognizer | null; grammar: string; pending: { first: boolean; text: string; done: (text: string) => void } | null } | null = null;
  private voskLoading: Promise<VoskModel> | null = null;
  private worker: Worker | null = null;
  private workerJobs = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();
  private workerReady = new Map<SttModelId, { resolve: () => void; reject: (e: Error) => void }[]>();
  private jobSeq = 0;
  /** Bumped by cancel / a new request: stale async steps see a different value and stop. */
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  private recording: Float32Array[] | null = null;
  private recordTimer: ReturnType<typeof setTimeout> | null = null;
  private followUpTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLevelAt = 0;
  /** Loudest frame of the current request, to tell a silent microphone from a user who said nothing. */
  private peak = 0;
  private speaking = false;
  private holding = false;
  private heard: Float32Array[] = [];
  private micLabel = '';
  private audioCtx: AudioContext | null = null;
  private problemTimer: ReturnType<typeof setTimeout> | null = null;
  private startProblem: string | null = null;
  private words = new Map<string, Set<string>>();
  private plan: (WakePlan & { key: string }) | null = null;
  private started = false;

  constructor() {
    try { this.settings = mergeVoiceSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')); } catch { /* defaults */ }
    this.models = this.requiredModels().map(id => ({ id, label: LABELS[id], bytes: SIZES[id], state: 'missing' }));
    this.refreshWarnings();
  }

  // ---- store plumbing (useSyncExternalStore) ----
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private version = 0;
  getVersion = () => this.version;
  private emit() { this.version++; this.listeners.forEach(fn => fn()); }
  private setPhase(phase: VoicePhase, patch: Partial<IslandVoiceState> = {}) {
    this.state = { ...this.state, ...patch, phase, wakePhrase: wakePhrases(this.settings)[0] ?? '', rev: this.state.rev + 1 };
    if (phase !== 'error') delete this.state.error;
    if (patch.error) this.state.error = patch.error;
    if (phase === 'idle' || phase === 'off') { delete this.state.manual; delete this.state.quiet; }
    if (this.problemTimer) { clearTimeout(this.problemTimer); this.problemTimer = null; }
    if (phase === 'error') this.problemTimer = setTimeout(() => { if (this.state.phase === 'error') this.setPhase(this.restPhase(), { transcript: '' }); }, PROBLEM_SHOWN_MS);
    this.emit();
  }
  private fail(error: string) { this.setPhase('error', { error, level: 0 }); }
  private restPhase(): VoicePhase { return this.settings.enabled && this.settings.wakeEnabled && this.micOpen ? 'idle' : 'off'; }

  // ---- lifecycle ----
  /** Called once by the main window. Starts listening when the saved settings say so. */
  start(host: VoiceHost) {
    this.host = host;
    if (this.started) return;
    this.started = true;
    const loadVoices = () => { this.voices = (window.speechSynthesis?.getVoices() ?? []).map(v => ({ uri: v.voiceURI, name: v.name, lang: v.lang, local: v.localService })); this.refreshWarnings(); this.emit(); };
    loadVoices();
    window.speechSynthesis?.addEventListener('voiceschanged', loadVoices);
    void this.refreshModelStates();
    void this.apply();
  }
  setHost(host: VoiceHost) { this.host = host; }

  update(patch: Partial<VoiceSettings>) {
    const before = this.settings;
    this.settings = mergeVoiceSettings({ ...this.settings, ...patch });
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings)); } catch { /* storage unavailable */ }
    if (before.lang !== this.settings.lang || before.sttModel !== this.settings.sttModel || before.wakeEnabled !== this.settings.wakeEnabled || before.ttsEngine !== this.settings.ttsEngine || before.speakReplies !== this.settings.speakReplies) {
      this.models = this.requiredModels().map(id => this.models.find(m => m.id === id) ?? { id, label: LABELS[id], bytes: SIZES[id], state: 'missing' });
      void this.refreshModelStates();
    }
    this.refreshWarnings();
    this.emit();
    if (before.enabled !== this.settings.enabled || before.wakeEnabled !== this.settings.wakeEnabled || before.lang !== this.settings.lang) void this.apply();
  }

  private async apply() {
    this.startProblem = null;
    if (!this.settings.enabled) { this.cancel(); await this.closeMic(); this.refreshWarnings(); this.setPhase('off'); return; }
    if (!this.settings.wakeEnabled) { await this.closeMic(); if (this.state.phase === 'idle' || this.state.phase === 'loading') this.setPhase('off'); return; }
    try {
      this.setPhase('loading');
      // The 400 MB voice must not hold up listening: it downloads in the background (replies use the Windows voice until it is ready).
      await this.downloadModels(['tts-supertonic']);
      await this.ensureVosk();
      await this.openMic();
      this.refreshWarnings();
      this.setPhase('idle');
      if (this.models.some(m => m.id === 'tts-supertonic' && m.state !== 'ready' && m.state !== 'downloading')) void this.downloadModels().catch(() => undefined);
    } catch (error) {
      this.startProblem = `Voice could not start: ${error instanceof Error ? error.message : String(error)}`;
      this.refreshWarnings();
      this.fail(this.startProblem);
    }
  }

  // ---- models ----
  private requiredModels(): VoiceModelStatus['id'][] {
    return ['vad', ...(this.settings.wakeEnabled ? [this.settings.lang === 'pt' ? 'wake-pt' as const : 'wake-en' as const] : []), this.settings.sttModel, ...(this.settings.speakReplies && this.settings.ttsEngine === 'supertonic' ? ['tts-supertonic' as const] : [])];
  }
  private setModel(id: VoiceModelStatus['id'], patch: Partial<VoiceModelStatus>) {
    this.models = this.models.map(m => (m.id === id ? { ...m, ...patch } : m));
    this.emit();
  }
  private progressAt = new Map<VoiceModelStatus['id'], number>();
  /** Download progress: never goes backwards (files of one model start one after another, so their summed total grows),
   *  against the real size when known (the expected size otherwise), and emitted only when the shown percent changes, at most ~8 times a second: a per-chunk emit re-rendered the app hundreds of times a second. */
  private setProgress(id: VoiceModelStatus['id'], loaded: number, total: number | null) {
    const m = this.models.find(x => x.id === id);
    if (!m) return;
    const value = Math.min(1, loaded / Math.max(total ?? SIZES[id], 1));
    const shown = Math.floor(value * 100) / 100;
    if (m.state === 'downloading' && shown <= (m.progress ?? 0)) return;
    const now = performance.now();
    if (shown < 1 && now - (this.progressAt.get(id) ?? 0) < 120) return;
    this.progressAt.set(id, now);
    this.setModel(id, { state: 'downloading', progress: shown });
  }
  private async refreshModelStates() {
    try {
      const cache = await caches.open(CACHE);
      const tf = await caches.open('transformers-cache');
      for (const m of this.models) {
        if (m.state === 'downloading') continue;
        let ready = false;
        if (m.id === 'vad') ready = !!(await cache.match(VAD_ORT_WASM())) && !!(await cache.match(VAD_ORT_MJS()));
        else if (m.id === 'wake-pt' || m.id === 'wake-en') ready = !!(await cache.match(WAKE_URLS[m.id === 'wake-pt' ? 'pt' : 'en']));
        else if (m.id === 'tts-supertonic') ready = !!(await (await caches.open(SUPERTONIC_CACHE)).match(SUPERTONIC_BASE + SUPERTONIC_FILES[SUPERTONIC_FILES.length - 1]));
        else ready = (await tf.keys()).some(r => r.url.includes(m.id === 'whisper-small' ? 'whisper-small' : 'whisper-base') && r.url.endsWith('.onnx'));
        this.setModel(m.id, { state: ready ? 'ready' : m.state === 'error' ? 'error' : 'missing' });
      }
    } catch { /* Cache API unavailable: states stay as they are */ }
  }
  async downloadModels(skip: VoiceModelStatus['id'][] = []): Promise<void> {
    const failures: string[] = [];
    for (const id of this.requiredModels()) {
      if (skip.includes(id)) continue;
      const current = this.models.find(m => m.id === id);
      if (current?.state === 'ready') continue;
      this.setModel(id, { state: 'downloading', progress: 0, error: undefined });
      const progress = (loaded: number, total: number | null) => this.setProgress(id, loaded, total);
      try {
        if (id === 'vad') { await cachedBytes(VAD_ORT_WASM(), progress); await cachedBytes(VAD_ORT_MJS()); }
        else if (id === 'wake-pt' || id === 'wake-en') await cachedBytes(WAKE_URLS[id === 'wake-pt' ? 'pt' : 'en'], progress);
        else if (id === 'tts-supertonic') await this.downloadTts();
        else await this.loadWhisper(id);
        this.setModel(id, { state: 'ready', progress: 1 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.setModel(id, { state: 'error', error: message });
        failures.push(`${LABELS[id]}: ${message}`);
      }
    }
    if (failures.length) throw new Error(failures.join('; '));
  }
  async deleteModels(): Promise<void> {
    this.cancel();
    await this.closeMic();
    this.vosk?.recognizer?.remove(); this.vosk?.model.terminate(); this.vosk = null;
    this.worker?.terminate(); this.worker = null;
    this.stopTts(); this.ttsWorker?.terminate(); this.ttsWorker = null;
    await Promise.all([caches.delete(CACHE), caches.delete('transformers-cache'), caches.delete(SUPERTONIC_CACHE)]).catch(() => undefined);
    this.models = this.requiredModels().map(id => ({ id, label: LABELS[id], bytes: SIZES[id], state: 'missing' }));
    this.setPhase('off');
  }

  // ---- microphone + VAD ----
  private async openMic(): Promise<VadInstance> {
    if (this.vad) { if (!this.micOpen) { await this.vad.start(); this.micOpen = true; } return this.vad; }
    if (this.vadStarting) return this.vadStarting;
    this.vadStarting = (async () => {
      // onnxruntime needs two files: the wasm (handed over as bytes) and its loader script. The loader is imported from a blob: URL,
      // because the default (/voice/ort-wasm-simd-threaded.mjs) is not shipped and a CDN script is blocked by the CSP
      // ("no available backend found ... [wasm] TypeError: Failed to fetch dynamically imported module").
      const [wasm, loader] = await Promise.all([cachedBytes(VAD_ORT_WASM()).then(b => b.arrayBuffer()), cachedBytes(VAD_ORT_MJS()).then(b => b.text())]);
      const loaderUrl = URL.createObjectURL(new Blob([loader], { type: 'text/javascript' }));
      const { MicVAD } = await import('@ricky0123/vad-web');
      // Our own audio context: one made before the user touched the window can be suspended, and then no sound ever arrives.
      const context = this.audioCtx ??= new AudioContext();
      const resume = () => { if (context.state === 'suspended') void context.resume().catch(() => undefined); };
      for (const type of ['pointerdown', 'keydown', 'focus']) window.addEventListener(type, resume);
      resume();
      const stream = () => this.microphone();
      const vad = await MicVAD.new({
        model: 'v5',
        baseAssetPath: '/voice/',
        onnxWASMBasePath: '/voice/',
        ortConfig: (ort: { env: { wasm: { wasmBinary?: ArrayBuffer; numThreads?: number; wasmPaths?: unknown } } }) => { ort.env.wasm.wasmBinary = wasm; ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { mjs: loaderUrl }; },
        startOnLoad: false,
        audioContext: context,
        getStream: stream,
        resumeStream: stream,
        positiveSpeechThreshold: 0.35,
        negativeSpeechThreshold: 0.25,
        redemptionMs: 1200,
        minSpeechMs: 250,
        preSpeechPadMs: 300,
        onFrameProcessed: (probs: { isSpeech: number }, frame: Float32Array) => this.onFrame(probs.isSpeech, frame),
        onSpeechStart: () => this.onSpeechStart(),
        onVADMisfire: () => { this.speaking = false; if (this.state.phase === 'listening' && !this.recording) this.waitForSpeech(); },
        onSpeechEnd: (audio: Float32Array) => { this.speaking = false; this.queue = this.queue.then(() => this.onSegment(audio)).catch(() => undefined); },
      } as never) as unknown as VadInstance;
      await vad.start();
      this.vad = vad; this.micOpen = true;
      return vad;
    })();
    try { return await this.vadStarting; }
    catch (error) {
      const name = (error as { name?: string } | null)?.name;
      throw new Error(name === 'NotAllowedError' || name === 'SecurityError' ? 'Microphone access was blocked.' : name === 'NotFoundError' ? 'No microphone was found.' : error instanceof Error ? error.message : String(error));
    } finally { this.vadStarting = null; }
  }
  private async microphone(): Promise<MediaStream> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true } });
    const track = stream.getAudioTracks()[0];
    this.micLabel = track?.label ?? '';
    // Unplugged, or taken away: open whatever Windows offers next instead of listening to nothing.
    if (track) track.onended = () => { setTimeout(() => { void this.closeMic().catch(() => { this.micOpen = false; }).then(() => { if (this.settings.enabled && this.settings.wakeEnabled) return this.apply(); }); }, 1500); };
    return stream;
  }
  private async closeMic() {
    if (this.vad && this.micOpen) await this.vad.pause();
    this.micOpen = false;
  }
  private onFrame(isSpeech: number, frame: Float32Array) {
    if (this.recording) this.recording.push(new Float32Array(frame));
    else if (this.state.phase === 'listening' && this.speaking) this.heard.push(new Float32Array(frame));
    if (this.state.phase !== 'listening') return;
    let sum = 0; for (const v of frame) sum += v * v;
    this.peak = Math.max(this.peak, Math.sqrt(sum / Math.max(1, frame.length)));
    const now = performance.now();
    if (now - this.lastLevelAt < 100) return;
    this.lastLevelAt = now;
    const level = Math.min(1, Math.sqrt(sum / Math.max(1, frame.length)) * 4 + isSpeech * 0.15);
    this.state = { ...this.state, level, rev: this.state.rev + 1 }; this.emit();
  }

  // ---- wake (Vosk) ----
  private async ensureVosk(): Promise<VoskModel | null> {
    if (!this.settings.wakeEnabled) return null;
    const lang = this.settings.lang;
    if (this.vosk?.lang === lang) return this.vosk.model;
    if (this.vosk) { this.vosk.recognizer?.remove(); this.vosk.model.terminate(); this.vosk = null; }
    if (!this.voskLoading) {
      this.voskLoading = (async () => {
        const blob = await cachedBytes(WAKE_URLS[lang]);
        await this.loadWords(lang, blob);
        const url = URL.createObjectURL(blob);
        try { const vosk = await import('vosk-browser'); return await vosk.createModel(url) as unknown as VoskModel; }
        finally { setTimeout(() => URL.revokeObjectURL(url), 60_000); }
      })().finally(() => { this.voskLoading = null; });
    }
    const model = await this.voskLoading;
    this.vosk = { lang, model, recognizer: null, grammar: '', pending: null };
    return model;
  }
  /** The words the wake model knows, read out of the model once and kept. */
  private async loadWords(lang: 'pt' | 'en', model: Blob) {
    if (this.words.has(lang)) return;
    const key = `${WAKE_URLS[lang]}?words=1`;
    const cache = await caches.open(CACHE);
    let list = (await (await cache.match(key))?.text())?.split('\n') ?? [];
    if (!list.length) {
      const file = await fileFromTarGz(model, name => /(^|\/)Gr\.fst$/.test(name)).catch(() => null);
      list = file ? wordsOfFst(file) : [];
      if (list.length) await cache.put(key, new Response(list.join('\n'))).catch(() => undefined);
    }
    // Not readable: listen for the usual words, which both models are known to have.
    this.words.set(lang, new Set(list.length ? list : lang === 'pt' ? ['floco', 'loque', 'olá', 'oi', 'ok', 'ei'] : ['flock', 'hey', 'hi', 'hello', 'okay']));
  }
  private wakePlan(): WakePlan {
    const lang = this.settings.lang, phrases = wakePhrases(this.settings), key = `${lang}|${phrases.join('|')}`;
    if (this.plan?.key !== key) this.plan = { ...wakePlan(phrases, lang, this.words.get(lang) ?? new Set()), key };
    return this.plan;
  }
  private recognizer(): Recognizer | null {
    if (!this.vosk) return null;
    const grammar = JSON.stringify(this.wakePlan().grammar);
    if (this.vosk.recognizer && this.vosk.grammar === grammar) return this.vosk.recognizer;
    this.vosk.recognizer?.remove();
    const rec = new this.vosk.model.KaldiRecognizer(16000, grammar);
    const v = this.vosk;
    // The audio is answered first (a result when it held a pause, a partial one otherwise), then the request for the rest: always two messages.
    // Taking the first alone left the second to answer the next phrase.
    const answer = (text: string) => {
      const p = v.pending;
      if (!p) return;
      p.text = `${p.text} ${text}`.trim();
      if (p.first) { p.first = false; return; }
      v.pending = null; p.done(p.text);
    };
    rec.on('result', m => answer(m.result?.text ?? ''));
    rec.on('partialresult', () => { if (v.pending?.first) answer(''); });
    this.vosk.recognizer = rec; this.vosk.grammar = grammar;
    return rec;
  }
  private recognizeWake(audio: Float32Array): Promise<string> {
    const rec = this.recognizer();
    if (!rec || !this.vosk) return Promise.resolve('');
    const v = this.vosk;
    return new Promise(resolve => {
      // Late answers would be taken for those of the next phrase: a recogniser that did not answer is replaced.
      const timer = setTimeout(() => { v.pending = null; if (v.recognizer === rec) { rec.remove(); v.recognizer = null; } resolve(''); }, 6000);
      v.pending = { first: true, text: '', done: text => { clearTimeout(timer); resolve(text); } };
      rec.acceptWaveformFloat(audio, 16000);
      rec.retrieveFinalResult();
    });
  }

  // ---- segments ----
  /** The user began to speak: from here the end of the sentence closes the request, not the clock. */
  private onSpeechStart() {
    this.speaking = true;
    if (this.state.phase !== 'listening' || this.recording) return;
    this.clearFollowUp();
    this.heard = [];
    const seq = this.seq;
    this.followUpTimer = setTimeout(() => {
      if (this.seq !== seq || this.state.phase !== 'listening') return;
      const frames = this.heard; this.heard = [];
      void this.transcribeRequest(concat(frames), null, seq);
    }, MAX_SPEECH_MS);
  }
  /** Listens until the user speaks. A request the user started by hand never ends without a word about why. */
  private waitForSpeech() {
    this.clearFollowUp();
    const seq = this.seq;
    this.followUpTimer = setTimeout(() => {
      if (this.seq !== seq || this.state.phase !== 'listening') return;
      if (!this.settings.wakeEnabled) void this.closeMic();
      if (!this.state.manual) { this.setPhase(this.restPhase(), { transcript: '' }); return; }
      this.fail(this.nothingHeard());
    }, FOLLOW_UP_MS);
  }
  private nothingHeard(): string {
    const mic = this.micLabel ? `“${this.micLabel}”` : 'the microphone';
    return this.peak < 0.002 ? `No sound comes from ${mic}. Choose another input in Windows sound settings.` : `I didn't hear any speech from ${mic}.`;
  }
  private listen(manual: boolean) {
    this.peak = 0; this.heard = []; this.speaking = false;
    this.setPhase('listening', { transcript: '', reply: null, target: null, confirmUntil: null, level: 0, manual, quiet: false });
    // The model takes a moment to load: do that while the user speaks.
    void this.loadWhisper(this.settings.sttModel).catch(() => undefined);
    this.waitForSpeech();
  }
  private async onSegment(audio: Float32Array) {
    if (this.recording) return; // push-to-talk owns the microphone
    const phase = this.state.phase;
    if (phase === 'listening') {
      this.clearFollowUp();
      if (!this.settings.wakeEnabled) void this.closeMic(); // "Try it" with push-to-talk only: the microphone was opened just for this
      await this.transcribeRequest(audio, null);
      return;
    }
    // An answer still awaited does not keep the user from the next request.
    const free = () => this.state.phase === 'idle' || (this.state.phase === 'waiting' && !!this.state.quiet);
    if (!free() || !this.settings.wakeEnabled) return;
    const { hit, more, phrase } = wakeHeard(await this.recognizeWake(audio), this.wakePlan());
    if (!hit || !free()) return;
    const seq = ++this.seq;
    if (more || audio.length > ONE_BREATH_SAMPLES) { await this.transcribeRequest(audio, phrase.split(' ').length, seq); return; }
    this.listen(false);
  }
  private clearFollowUp() { if (this.followUpTimer) { clearTimeout(this.followUpTimer); this.followUpTimer = null; } }

  /** stripWords: the segment began with the wake phrase (that many words) and must lose it. */
  private async transcribeRequest(audio: Float32Array, stripWords: number | null, seq = this.seq) {
    if (audio.length < 16000 * 0.3) { this.fail('That was too short. Hold the shortcut while you speak.'); return; }
    this.setPhase('transcribing', { level: 0 });
    let text: string;
    try { text = await this.transcribe(audio); }
    catch (error) { if (this.seq === seq) this.setPhase('error', { error: `Transcription failed: ${error instanceof Error ? error.message : String(error)}` }); return; }
    if (this.seq !== seq) return;
    if (stripWords !== null) text = stripWakePhrase(text, this.settings.name, stripWords);
    text = text.trim();
    // Only the wake phrase was said, slowly: the request comes next.
    if (!text && stripWords !== null) { this.listen(false); return; }
    if (!text) { this.fail(this.peak < 0.002 ? this.nothingHeard() : 'I could not make out any words. Try again.'); return; }
    this.confirm(text, seq);
  }
  private confirm(text: string, seq: number) {
    const secs = this.settings.confirmSeconds;
    if (!secs) { void this.send(text, seq); return; }
    this.setPhase('confirm', { transcript: text, confirmUntil: Date.now() + secs * 1000 });
    this.confirmTimer = setTimeout(() => { if (this.seq === seq && this.state.phase === 'confirm' && this.state.confirmUntil) void this.send(this.state.transcript, seq); }, secs * 1000);
  }

  // ---- whisper ----
  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./whisper-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ type: string; id?: number; model?: SttModelId; text?: string; error?: string; loaded?: number; total?: number; file?: string }>) => {
      const m = e.data;
      if (m.type === 'progress' && m.model && m.total) this.setProgress(m.model, m.loaded ?? 0, m.total);
      else if (m.type === 'ready' && m.model) { this.workerReady.get(m.model)?.forEach(p => p.resolve()); this.workerReady.delete(m.model); }
      else if (m.type === 'result' && m.id !== undefined) { this.workerJobs.get(m.id)?.resolve(m.text ?? ''); this.workerJobs.delete(m.id); }
      else if (m.type === 'error') {
        const err = new Error(m.error ?? 'Speech model failed');
        if (m.id !== undefined) { this.workerJobs.get(m.id)?.reject(err); this.workerJobs.delete(m.id); }
        else if (m.model) { this.workerReady.get(m.model)?.forEach(p => p.reject(err)); this.workerReady.delete(m.model); }
      }
    };
    w.onerror = (e) => { const err = new Error(e.message || 'Speech worker crashed'); this.workerJobs.forEach(j => j.reject(err)); this.workerJobs.clear(); this.workerReady.forEach(l => l.forEach(p => p.reject(err))); this.workerReady.clear(); this.worker = null; };
    this.worker = w;
    return w;
  }
  private loadWhisper(model: SttModelId): Promise<void> {
    const w = this.ensureWorker();
    return new Promise((resolve, reject) => {
      const list = this.workerReady.get(model) ?? [];
      list.push({ resolve, reject }); this.workerReady.set(model, list);
      w.postMessage({ type: 'load', model });
    });
  }
  private transcribe(audio: Float32Array): Promise<string> {
    const w = this.ensureWorker(), id = ++this.jobSeq;
    return new Promise((resolve, reject) => {
      this.workerJobs.set(id, { resolve, reject });
      w.postMessage({ type: 'transcribe', id, model: this.settings.sttModel, audio, lang: this.settings.lang }, [audio.buffer]);
    });
  }

  // ---- send + reply ----
  private async send(text: string, seq: number) {
    if (this.confirmTimer) { clearTimeout(this.confirmTimer); this.confirmTimer = null; }
    const host = this.host;
    if (!host) { this.setPhase('error', { error: 'Floq is not connected.' }); return; }
    this.setPhase('sending', { transcript: text, confirmUntil: null });
    let target: { id: string; title: string } | null;
    const sentAt = Date.now();
    try { target = await host.send(voiceRequestText(text, this.settings.lang), this.settings.target); }
    catch (error) { if (this.seq === seq) this.setPhase('error', { error: `Could not send: ${error instanceof Error ? error.message : String(error)}` }); return; }
    if (this.seq !== seq) return;
    if (!target) { this.fail('No agent to send to. Choose who gets your requests in Settings, Voice.'); return; }
    this.setPhase('waiting', { target, reply: null });
    setTimeout(() => { if (this.seq === seq && this.state.phase === 'waiting') this.setPhase('waiting', { quiet: true }); }, SENT_SHOWN_MS);
    void this.awaitReply(target, text, sentAt, seq);
  }
  private async awaitReply(target: { id: string; title: string }, request: string, sentAt: number, seq: number) {
    const deadline = Date.now() + REPLY_WAIT_MS;
    let answered = false;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 2000));
      if (this.seq !== seq || !this.host) return;
      // The answer itself, then what the agent reports later about work it started or handed on.
      const answer = answered ? null : await this.host.answer(target.id, request, sentAt).catch(() => null);
      if (this.seq !== seq) return;
      const news = answer ? null : this.host.findReply(target.id, sentAt);
      if (!answer && !news) continue;
      if (news) this.host.markRead(news.id);
      const text = summaryForSpeech(answer?.text ?? news?.body ?? '');
      if (!text) { if (answer) { answered = true; this.setPhase(this.restPhase(), { transcript: '' }); } continue; }
      // Never talk over the user, nor over the answer before.
      while (this.seq === seq && this.state.phase !== 'idle' && this.state.phase !== 'off' && this.state.phase !== 'waiting') await new Promise(r => setTimeout(r, 500));
      if (this.seq !== seq) return;
      answered = true;
      sentAt = Math.max(sentAt, news ? Date.now() : sentAt);
      this.speak(text, target);
    }
    if (!answered && this.seq === seq && this.state.phase === 'waiting') this.fail(`${target.title} has not answered yet.`);
  }
  private speak(text: string, target: { id: string; title: string } | null) {
    this.setPhase('speaking', { reply: text, target, transcript: '' });
    const finish = () => { if (this.state.phase === 'speaking' && this.state.reply === text) this.setPhase(this.restPhase()); };
    const ready = this.models.find(m => m.id === 'tts-supertonic')?.state === 'ready';
    if (this.settings.speakReplies && this.settings.ttsEngine === 'supertonic' && ready) {
      // The on-device neural voice; if it fails (out of memory, runtime blocked) the Windows voice reads it instead.
      this.playTts(text, finish, () => this.speakSystem(text, finish));
      return;
    }
    this.speakSystem(text, finish);
  }
  private speakSystem(text: string, finish: () => void) {
    const synth = window.speechSynthesis;
    if (!this.settings.speakReplies || !synth) { setTimeout(() => { if (this.state.phase === 'speaking' && this.state.reply === text) this.setPhase(this.restPhase()); }, 6000); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.voice = this.pickVoice(); u.lang = this.settings.lang === 'pt' ? 'pt-BR' : 'en-US';
    u.onend = finish; u.onerror = finish;
    synth.cancel(); synth.speak(u);
  }
  // ---- Supertonic (on-device neural voice) ----
  private ttsWorker: Worker | null = null;
  private ttsSeq = 0;
  private ttsCtx: AudioContext | null = null;
  private ttsSources = new Set<AudioBufferSourceNode>();
  private ttsEndsAt = 0;
  private ttsDownload: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private ttsJob: { id: number; done: () => void; fail: () => void } | null = null;
  private ensureTtsWorker(): Worker {
    if (this.ttsWorker) return this.ttsWorker;
    const w = new Worker(new URL('./supertonic-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ type: string; id?: number; loaded?: number; total?: number; samples?: Float32Array; sampleRate?: number; last?: boolean; error?: string }>) => {
      const m = e.data;
      if (m.type === 'progress') this.setProgress('tts-supertonic', Math.min(m.loaded ?? 0, (m.total ?? SUPERTONIC_BYTES) * 0.99), m.total ?? null);
      else if (m.type === 'downloaded') { this.ttsDownload?.resolve(); this.ttsDownload = null; }
      else if (m.type === 'chunk' && m.samples && m.id === this.ttsJob?.id) this.queueTts(m.samples, m.sampleRate ?? 44100, !!m.last);
      else if (m.type === 'error') {
        const error = new Error(m.error ?? 'Voice model failed');
        if (m.id === undefined && this.ttsDownload) { this.ttsDownload.reject(error); this.ttsDownload = null; }
        else if (m.id !== undefined && m.id === this.ttsJob?.id) { const job = this.ttsJob; this.ttsJob = null; this.stopTts(); job.fail(); }
      }
    };
    w.onerror = e => {
      const error = new Error(e.message || 'Voice worker crashed');
      this.ttsDownload?.reject(error); this.ttsDownload = null;
      const job = this.ttsJob; this.ttsJob = null; this.ttsWorker = null; job?.fail();
    };
    return this.ttsWorker = w;
  }
  private downloadTts(): Promise<void> {
    const w = this.ensureTtsWorker();
    return new Promise<void>((resolve, reject) => { this.ttsDownload = { resolve, reject }; w.postMessage({ type: 'download' }); });
  }
  private playTts(text: string, done: () => void, fail: () => void) {
    const id = ++this.ttsSeq;
    this.ttsJob = { id, done, fail };
    this.ttsEndsAt = 0;
    this.ensureTtsWorker().postMessage({ type: 'say', id, text, lang: this.settings.lang, style: this.settings.ttsStyle, speed: 1.05, steps: 6 });
  }
  /** Buffers play back to back as the worker produces them, so a long reply starts after its first sentence. */
  private queueTts(samples: Float32Array, sampleRate: number, last: boolean) {
    const ctx = this.ttsCtx ??= new AudioContext();
    void ctx.resume();
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(new Float32Array(samples), 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime + 0.02, this.ttsEndsAt);
    source.start(startAt); this.ttsEndsAt = startAt + buffer.duration;
    this.ttsSources.add(source);
    const job = this.ttsJob;
    source.onended = () => { this.ttsSources.delete(source); if (last && job && this.ttsJob === job) { this.ttsJob = null; job.done(); } };
  }
  private stopTts() {
    if (this.ttsJob || this.ttsSources.size) this.ttsWorker?.postMessage({ type: 'cancel', id: this.ttsSeq });
    this.ttsJob = null;
    for (const source of this.ttsSources) { source.onended = null; try { source.stop(); } catch { /* already stopped */ } }
    this.ttsSources.clear(); this.ttsEndsAt = 0;
  }
  private pickVoice(): SpeechSynthesisVoice | null {
    const all = window.speechSynthesis?.getVoices() ?? [];
    const chosen = all.find(v => v.voiceURI === this.settings.ttsVoice);
    if (chosen) return chosen;
    const lang = this.settings.lang === 'pt' ? 'pt' : 'en', region = lang === 'pt' ? 'pt-br' : 'en-us';
    const score = (v: SpeechSynthesisVoice) => (v.lang.toLowerCase() === region ? 4 : 0) + (/natural|online|neural/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);
    return all.filter(v => v.lang.toLowerCase().startsWith(lang)).sort((a, b) => score(b) - score(a))[0] ?? null;
  }
  testVoice() { this.speak(this.settings.lang === 'pt' ? 'Olá! Esta é a voz do Floq.' : 'Hello! This is the Floq voice.', null); }

  // ---- manual / push-to-talk ----
  /** "Try it" and push-to-talk press: record until release (or silence for "Try it"), then transcribe. */
  async startManual(hold = false) {
    if (!this.settings.enabled) return;
    this.cancel();
    const seq = this.seq;
    this.holding = hold;
    try {
      this.setPhase('loading', { manual: true, transcript: '', reply: null, target: null });
      await this.downloadModels(['tts-supertonic']);
      await this.openMic();
      await this.audioCtx?.resume();
    } catch (error) { this.setPhase('error', { error: error instanceof Error ? error.message : String(error) }); return; }
    if (this.seq !== seq) return;
    // Released before the microphone was open: nothing was recorded.
    if (hold && !this.holding) { if (!this.settings.wakeEnabled) void this.closeMic(); this.fail('The microphone was still starting. Hold the shortcut again and speak.'); return; }
    this.listen(true);
    if (hold) {
      this.clearFollowUp();
      this.recording = [];
      this.recordTimer = setTimeout(() => this.stopManual(), MAX_RECORD_MS);
    }
  }
  /** Push-to-talk release. */
  stopManual() {
    this.holding = false;
    if (this.recordTimer) { clearTimeout(this.recordTimer); this.recordTimer = null; }
    const frames = this.recording; this.recording = null;
    if (!frames) return;
    const seq = this.seq;
    if (!this.settings.wakeEnabled) void this.closeMic();
    void this.transcribeRequest(concat(frames), null, seq);
  }

  // ---- island intents ----
  cancel() {
    this.seq++;
    for (const t of [this.confirmTimer, this.followUpTimer, this.recordTimer]) if (t) clearTimeout(t);
    this.confirmTimer = this.followUpTimer = this.recordTimer = null;
    this.recording = null;
    window.speechSynthesis?.cancel(); this.stopTts();
    if (this.state.phase !== 'off' && this.state.phase !== 'idle') this.setPhase(this.restPhase(), { transcript: '', confirmUntil: null, reply: null, level: 0 });
    if (!this.settings.wakeEnabled && this.micOpen) void this.closeMic();
  }
  intent(op: string, text?: string) {
    if (op === 'cancel') this.cancel();
    else if (op === 'stop-speaking') { window.speechSynthesis?.cancel(); this.stopTts(); this.setPhase(this.restPhase(), { reply: null }); }
    else if (op === 'edit') { if (this.confirmTimer) { clearTimeout(this.confirmTimer); this.confirmTimer = null; } if (this.state.phase === 'confirm') this.setPhase('confirm', { transcript: (text ?? this.state.transcript).slice(0, 4000), confirmUntil: null }); }
    else if (op === 'send') { if (this.state.phase === 'confirm') void this.send((text ?? this.state.transcript).trim(), this.seq); }
    else if (op === 'push-start') void this.startManual(true);
    else if (op === 'push-stop') this.stopManual();
  }

  private refreshWarnings() {
    const w: string[] = [];
    if (this.startProblem) w.push(this.startProblem);
    if (this.settings.enabled && this.settings.wakeEnabled && this.words.has(this.settings.lang)) {
      const { unheard, phrases } = this.wakePlan();
      if (unheard.length) w.push(`${phrases.length ? 'These phrases' : 'Your wake phrase'} cannot be recognised in this language: ${unheard.map(p => `“${p}”`).join(', ')}. Try another name or prefix.`);
    }
    const name = this.settings.name.trim();
    if (name.length < 3) w.push('Use a name with at least 3 letters, or the wake phrase will trigger by accident.');
    if (/^(o|a|e|oi|ok|sim|não|nao|yes|no|hey|hi)$/i.test(name)) w.push('That name is a very common word; pick something more distinctive.');
    if (this.settings.prefixes.some(p => !p.trim()) && name.length < 5) w.push('Waking on the bare name needs a longer, unusual name.');
    if (this.voices.length && !this.voices.some(v => v.lang.toLowerCase().startsWith(this.settings.lang))) w.push(this.settings.lang === 'pt' ? 'Windows has no Portuguese voice installed (Settings > Time & language > Speech).' : 'Windows has no English voice installed.');
    this.warnings = w;
  }
}

let engine: VoiceEngine | null = null;
export const voiceEngine = (): VoiceEngine => (engine ??= new VoiceEngine());
