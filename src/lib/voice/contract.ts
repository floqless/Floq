/**
 * Voice ("olá floq" / "hey floq"): shared contract between the voice engine (main window, src/lib/voice/*),
 * the Settings > Voice section and the island. Everything runs on the user's machine; no audio leaves it.
 *
 * Pipeline (main window, which already owns island audio): microphone -> Silero VAD -> Vosk with a grammar built
 * from the user's name + prefixes (wake) -> Whisper (transformers.js) for the request -> confirm on the island
 * -> POST /v1/sessions/:id/input -> the agent's reply is spoken with speechSynthesis (Windows voices).
 */
import type { AgentProviderId } from '@/lib/runtime/types';

export type VoiceLang = 'pt' | 'en';
export type SttModelId = 'whisper-base' | 'whisper-small';
export type TtsEngineId = 'system' | 'supertonic';
/**
 * Where a spoken request goes. 'general' (default): the voice assistant, a hidden bot that exists for voice only and
 * knows every project (see isVoiceAssistant; made on first use, named after VoiceSettings.name). Or one of the user's
 * bots, or the agent the user last opened.
 */
export type VoiceTarget = { kind: 'general' } | { kind: 'bot'; id: string } | { kind: 'last' };
/** Role id of the voice assistant (runtime/src/roles.ts GENERAL_AGENT_ROLE_ID). */
export const GENERAL_AGENT_ROLE = 'general';
/** The voice assistant's own session. It is no bot of the user's list and no agent of a project: the app shows it nowhere. */
export const isVoiceAssistant = (s: { role?: string | null; projectId?: string | null; botId?: string | null }): boolean => s.role === GENERAL_AGENT_ROLE && !s.projectId && !s.botId;

/** Per device (localStorage), not per runtime: the microphone belongs to this computer. */
export interface VoiceSettings {
  /** Master switch. Off by default: nothing touches the microphone until the user turns it on. */
  enabled: boolean;
  /** Always-listening wake phrase. Off: only push-to-talk. */
  wakeEnabled: boolean;
  /** What the user calls the agent ("Floq" by default; any word or two). */
  name: string;
  /** Words said before the name ("olá", "oi", "hey", "ok"). An empty prefix means the bare name also wakes. */
  prefixes: string[];
  lang: VoiceLang;
  sttModel: SttModelId;
  /** Read the agent's reply aloud (a short summary, not the whole text). */
  speakReplies: boolean;
  /** speechSynthesis voiceURI; null picks the best voice for `lang`. */
  ttsVoice: string | null;
  /** Which voice reads replies: Supertonic (on-device neural voice, downloaded on demand; falls back to the system voice until it is) or the Windows voices. */
  ttsEngine: TtsEngineId;
  /** Supertonic voice: F1..F5 (female), M1..M5 (male). */
  ttsStyle: string;
  /** Global push-to-talk accelerator in Tauri format ("CommandOrControl+Shift+Space"); null: none. */
  pushToTalk: string | null;
  target: VoiceTarget;
  /** What the voice assistant runs on; null: the first provider that is connected. */
  assistant: { provider: AgentProviderId; model: string | null } | null;
  /** Seconds the transcript waits on the island (editable, cancellable) before it is sent; 0 sends at once. */
  confirmSeconds: number;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: false,
  wakeEnabled: true,
  name: 'Floq',
  prefixes: ['olá', 'oi', 'hey', 'ok'],
  lang: 'pt',
  sttModel: 'whisper-base',
  speakReplies: true,
  ttsVoice: null,
  ttsEngine: 'supertonic',
  ttsStyle: 'F1',
  pushToTalk: 'CommandOrControl+Shift+Space',
  target: { kind: 'general' },
  assistant: null,
  confirmSeconds: 3,
};

export type VoicePhase =
  | 'off'          // disabled, or the microphone is not open
  | 'loading'      // models loading / downloading
  | 'idle'         // listening for the wake phrase only (nothing on the island)
  | 'listening'    // woke: recording the request (island shows the level)
  | 'transcribing'
  | 'confirm'      // transcript on the island until confirmUntil (edit / send now / cancel)
  | 'sending'
  | 'waiting'      // sent; waiting for the agent's reply
  | 'speaking'     // reading the reply aloud
  | 'error';

export interface VoiceModelStatus {
  id: 'vad' | 'wake-pt' | 'wake-en' | 'tts-supertonic' | SttModelId;
  label: string;
  /** Approximate download size in bytes, null when unknown. */
  bytes: number | null;
  state: 'missing' | 'downloading' | 'ready' | 'error';
  /** 0..1 while downloading. */
  progress?: number;
  error?: string;
}

/** What the island draws for voice. Rides in IslandSnapshot.voice; absent or phase 'off' | 'idle' = nothing to show. */
export interface IslandVoiceState {
  phase: VoicePhase;
  /** Microphone level 0..1 while listening (sampled ~10/s). */
  level: number;
  transcript: string;
  target: { id: string; title: string } | null;
  /** Short reply text being spoken / shown. */
  reply: string | null;
  /** Epoch ms when a 'confirm' transcript is sent on its own. */
  confirmUntil: number | null;
  /** The wake phrase as the user configured it, e.g. "olá Floq" (for hints). */
  wakePhrase: string;
  error?: string;
  /** Started with the button or the shortcut, not by the wake phrase: the island then also shows the preparation. */
  manual?: boolean;
  /** The request was shown as sent; from now on only a small sign says that the answer is awaited. */
  quiet?: boolean;
  rev: number;
}

/** Island -> main window. 'edit' carries the corrected text and stops the countdown; 'send' sends now (with text if edited). */
export type IslandVoiceOp = 'cancel' | 'send' | 'edit' | 'stop-speaking' | 'push-start' | 'push-stop';

/** The voice engine as the Settings UI sees it (useVoice() in src/lib/voice/use-voice.ts). */
export interface VoiceController {
  settings: VoiceSettings;
  update(patch: Partial<VoiceSettings>): void;
  state: IslandVoiceState;
  models: VoiceModelStatus[];
  /** Downloads whatever the current settings need (VAD, wake model for lang, STT model). */
  downloadModels(): Promise<void>;
  deleteModels(): Promise<void>;
  /** speechSynthesis voices for the current lang ({ uri, name, local }). */
  voices: { uri: string; name: string; lang: string; local: boolean }[];
  /** Says a sample sentence with the chosen voice. */
  testVoice(): void;
  /** Starts a request as if the wake phrase was heard (the Settings "Try it" button). */
  startManual(): void;
  /** Problems the user must fix (microphone blocked, no voice for lang, name too short ...). */
  warnings: string[];
}

/** Every phrase that wakes the agent, lowercased: each prefix + name, and the bare name when a prefix is "". */
export function wakePhrases(settings: Pick<VoiceSettings, 'name' | 'prefixes'>): string[] {
  const name = settings.name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!name) return [];
  const out = new Set<string>();
  for (const p of settings.prefixes) {
    const prefix = p.trim().toLowerCase().replace(/\s+/g, ' ');
    out.add(prefix ? `${prefix} ${name}` : name);
  }
  if (out.size === 0) out.add(name);
  return [...out];
}
