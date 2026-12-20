import { DEFAULT_VOICE_SETTINGS, type VoicePhase, type VoiceSettings, type VoiceTarget } from './contract.ts';
import type { AppNotification } from '../notifications.ts';

export function voiceRequestText(transcript: string, lang: VoiceSettings['lang']): string {
  const instruction = lang === 'pt'
    ? 'Ao terminar, também execute: floq notify --title "Voice reply" --category message --body "Resuma sua resposta em 1–2 frases curtas, em linguagem simples, sem código, em português."'
    : 'When you finish, also run: floq notify --title "Voice reply" --category message --body "Summarize your reply in 1–2 short sentences, in plain language, no code, in English."';
  // One line: a newline typed into an agent's terminal would submit the transcript alone.
  return `${transcript.replace(/\s+/g, ' ').trim()}  [voice request from the island] ${instruction}`;
}

export function matchVoiceReplyNotification(items: readonly Pick<AppNotification, 'id' | 'title' | 'sessionId' | 'createdAt' | 'body'>[], sessionId: string, sentAt: number) {
  return items.find(item => item.title === 'Voice reply' && item.sessionId === sessionId && Date.parse(item.createdAt) > sentAt) ?? null;
}

export function wakeGrammar(phrases: string[]): string[] {
  return [...new Set([...phrases.map(p => p.trim().toLowerCase()).filter(Boolean), '[unk]'])];
}

export function normalized(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = old;
    }
  }
  return row[b.length];
}

export function matchesWakePhrase(recognized: string, phrases: string[]): boolean {
  const heard = normalized(recognized);
  if (!heard || heard === 'unk') return false;
  return phrases.some(phrase => {
    const expected = normalized(phrase);
    if (!expected) return false;
    const words = heard.split(' '), expectedWords = expected.split(' ');
    if (words.length < expectedWords.length || words.length > expectedWords.length + 2) return false;
    const candidate = words.slice(0, expectedWords.length).join(' ');
    return editDistance(candidate, expected) <= Math.max(1, Math.floor(expected.length * 0.18));
  });
}

/** Rough sound-alike key so "Floq", "Flock" and "flok" compare equal (Whisper spells an invented name freely). */
export function soundKey(word: string): string {
  return normalized(word).replace(/\s+/g, '')
    .replace(/ph/g, 'f').replace(/ck|qu|q|c(?=[aou]|$)|k/g, 'k').replace(/ch|sh/g, 'x').replace(/[yw]/g, (m) => (m === 'y' ? 'i' : 'v'))
    .replace(/h/g, '').replace(/(.)\1+/g, '$1');
}

const near = (a: string, b: string) => editDistance(soundKey(a), soundKey(b)) <= (soundKey(b).length >= 6 ? 2 : 1);

/**
 * Vosk with a grammar returns the wake phrase plus "[unk]" for anything else. A hit is the phrase at the start of the
 * segment (one stray leading "[unk]" allowed); `more` tells whether the user kept talking in the same breath
 * ("olá floq, abre o terminal"), in which case the same audio also holds the request.
 */
export function wakeHit(recognized: string, phrases: string[]): { hit: boolean; more: boolean } {
  const words = recognized.toLowerCase().replace(/\[unk\]/g, ' unk ').split(/\s+/).map(w => (w === 'unk' ? w : normalized(w))).filter(Boolean);
  for (const phrase of phrases) {
    const expected = normalized(phrase).split(' ').filter(Boolean);
    if (!expected.length) continue;
    for (const start of [0, 1]) {
      if (start === 1 && words[0] !== 'unk') break;
      const slice = words.slice(start, start + expected.length);
      if (slice.length === expected.length && slice.every((w, i) => w !== 'unk' && near(w, expected[i]))) {
        return { hit: true, more: words.length > start + expected.length };
      }
    }
  }
  return { hit: false, more: false };
}

/** Whisper's text of a segment that began with the wake phrase, without it: cut after the name when it appears in the first words, else drop as many words as the phrase has. */
export function stripWakePhrase(text: string, name: string, phraseWords: number): string {
  const raw = text.trim().split(/\s+/).filter(Boolean);
  const target = normalized(name).split(' ').filter(Boolean);
  const last = target[target.length - 1] ?? '';
  const idx = raw.slice(0, 5).findIndex(w => last && near(normalized(w), last));
  const rest = idx >= 0 ? raw.slice(idx + 1) : raw.slice(Math.max(1, phraseWords));
  return rest.join(' ').replace(/^[\s,.;:!?…-]+/, '').trim();
}

export function summaryForSpeech(input: string): string {
  const clean = input.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|>\s+)/gm, '').replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ').replace(/([.!?])\s+/g, '$1 ').trim();
  const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  return sentences.slice(0, 2).map(sentence => sentence.trim()).filter(Boolean).join(' ').slice(0, 500);
}

export function mergeVoiceSettings(value: unknown): VoiceSettings {
  const input = value && typeof value === 'object' ? value as Partial<VoiceSettings> : {};
  const target = input.target && typeof input.target === 'object' ? input.target as VoiceTarget : DEFAULT_VOICE_SETTINGS.target;
  return {
    ...DEFAULT_VOICE_SETTINGS, ...input,
    name: typeof input.name === 'string' ? input.name : DEFAULT_VOICE_SETTINGS.name,
    prefixes: Array.isArray(input.prefixes) ? input.prefixes.filter((p): p is string => typeof p === 'string') : [...DEFAULT_VOICE_SETTINGS.prefixes],
    lang: input.lang === 'en' ? 'en' : 'pt',
    sttModel: input.sttModel === 'whisper-small' ? 'whisper-small' : 'whisper-base',
    ttsVoice: typeof input.ttsVoice === 'string' ? input.ttsVoice : null,
    ttsEngine: input.ttsEngine === 'system' ? 'system' : 'supertonic',
    ttsStyle: typeof input.ttsStyle === 'string' && /^[FM][1-5]$/.test(input.ttsStyle) ? input.ttsStyle : DEFAULT_VOICE_SETTINGS.ttsStyle,
    // Absent: the default shortcut; null: the user cleared it.
    pushToTalk: typeof input.pushToTalk === 'string' ? input.pushToTalk : input.pushToTalk === null ? null : DEFAULT_VOICE_SETTINGS.pushToTalk,
    target: target.kind === 'session' && typeof target.id === 'string' ? { kind: 'session', id: target.id } : target.kind === 'last' ? { kind: 'last' } : target.kind === 'orchestrator' ? { kind: 'orchestrator' } : { kind: 'general' },
    confirmSeconds: Math.min(15, Math.max(0, Number.isFinite(input.confirmSeconds) ? Math.round(input.confirmSeconds!) : DEFAULT_VOICE_SETTINGS.confirmSeconds)),
  };
}

const PHASES: Record<string, VoicePhase> = {
  wake: 'listening', silence: 'transcribing', transcribed: 'confirm', send: 'sending', sent: 'waiting', reply: 'speaking',
  done: 'idle', cancel: 'idle', error: 'error', retry: 'idle',
};
export function nextVoicePhase(phase: VoicePhase, event: string): VoicePhase {
  if (event === 'cancel') return phase === 'off' ? 'off' : 'idle';
  const allowed: Record<string, string[]> = {
    idle: ['wake'], listening: ['silence'], transcribing: ['transcribed'], confirm: ['send'], sending: ['sent'], waiting: ['reply'], speaking: ['done'], error: ['retry'],
  };
  return allowed[phase]?.includes(event) ? PHASES[event] : phase;
}
