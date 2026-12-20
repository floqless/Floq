/** Where the Supertonic 3 model lives (pinned commit) and how the app caches it. Shared by the worker and the engine. */
export const SUPERTONIC_REVISION = '724fb5abbf5502583fb520898d45929e62f02c0b';
export const SUPERTONIC_BASE = `https://huggingface.co/Supertone/supertonic-3/resolve/${SUPERTONIC_REVISION}/`;
export const SUPERTONIC_CACHE = 'floq-voice-tts-v1';
export const SUPERTONIC_BYTES = 400_000_000;
export const SUPERTONIC_MODELS = ['duration_predictor', 'text_encoder', 'vector_estimator', 'vocoder'] as const;
/** The ten voices that ship with the model. */
export const SUPERTONIC_STYLES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const;
export type SupertonicStyle = (typeof SUPERTONIC_STYLES)[number];
/** Every file the model needs, in download order. The last one is the "download finished" marker. */
export const SUPERTONIC_FILES = [...SUPERTONIC_MODELS.map(m => `onnx/${m}.onnx`), 'onnx/tts.json', 'onnx/unicode_indexer.json', ...SUPERTONIC_STYLES.map(s => `voice_styles/${s}.json`)];
