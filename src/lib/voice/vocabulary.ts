import { soundKey } from './engine-utils.ts';
import type { VoiceLang } from './contract';

/**
 * Vosk knows a fixed list of words and silently drops every other one from a grammar: "floq" and "hey" are not in the
 * Portuguese model, so "olá floq" as written can never be heard. The wake phrase is therefore listened for as words the
 * model does know and that sound the same. `accept` wakes; `rivals` sound close but mean something else, and are in the
 * grammar only so that they are heard as themselves.
 */
interface Alike { accept: string[]; rivals: string[] }
const ALIKE: Record<VoiceLang, Record<string, Alike>> = {
  pt: {
    // Measured with spoken samples: "flóque" is heard as "loque" or "flock" as "floco".
    flok: { accept: ['floco', 'loque', 'flop'], rivals: ['bloco', 'floor', 'flor', 'foque', 'choque', 'fofo', 'louco', 'pouco'] },
    hey: { accept: ['ei', 'rei'], rivals: [] },
    hi: { accept: ['rai', 'ai'], rivals: [] },
    hello: { accept: ['alô', 'relou'], rivals: [] },
    okay: { accept: ['ok', 'okay'], rivals: [] },
    ok: { accept: ['ok', 'okay'], rivals: [] },
  },
  en: {
    flok: { accept: ['flock', 'floc', 'flocks'], rivals: ['block', 'clock', 'lock', 'floor', 'flop', 'flow', 'rock'] },
    'olá': { accept: ['ola', 'hola'], rivals: [] },
    ola: { accept: ['ola', 'hola'], rivals: [] },
    oi: { accept: ['oi', 'oy'], rivals: [] },
  },
};

/** Words of the model for one word of the phrase; nothing when none of them sounds like it. */
export function heardAs(word: string, lang: VoiceLang, vocabulary: ReadonlySet<string>): Alike {
  const w = word.toLowerCase();
  const known = ALIKE[lang][w] ?? ALIKE[lang][soundKey(w)];
  if (known) {
    const accept = [...new Set([w, ...known.accept])].filter((x) => vocabulary.has(x));
    if (accept.length) return { accept, rivals: known.rivals.filter((x) => vocabulary.has(x)) };
  }
  if (vocabulary.has(w)) return { accept: [w], rivals: [] };
  const key = soundKey(w);
  if (!key) return { accept: [], rivals: [] };
  // The end of a word is said weakly: "flok" and "floco" are one sound.
  const bare = (k: string) => (k.length > 3 ? k.replace(/[aeiou]$/, '') : k);
  const target = bare(key);
  const scored: { x: string; d: number }[] = [];
  for (const x of vocabulary) {
    if (x.startsWith('<') || x.startsWith('[') || x.startsWith('!') || Math.abs(x.length - w.length) > 3) continue;
    const d = distance(bare(soundKey(x)), target);
    if (d <= (target.length >= 6 ? 2 : 1)) scored.push({ x, d });
  }
  scored.sort((a, b) => a.d - b.d || Math.abs(a.x.length - w.length) - Math.abs(b.x.length - w.length) || a.x.localeCompare(b.x));
  const best = scored[0]?.d;
  return { accept: scored.filter((s) => s.d === best).slice(0, 6).map((s) => s.x), rivals: scored.filter((s) => s.d !== best).slice(0, 8).map((s) => s.x) };
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!; row[0] = i;
    for (let j = 1; j <= b.length; j++) { const old = row[j]!; row[j] = Math.min(old + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)); diagonal = old; }
  }
  return row[b.length]!;
}

/** What to listen for: `words[i]` are the words that count as the i-th word of the phrase. */
export interface WakePlan { phrases: { text: string; words: string[][] }[]; grammar: string[]; /** Phrases the model has no words for. */ unheard: string[] }

export function wakePlan(phrases: readonly string[], lang: VoiceLang, vocabulary: ReadonlySet<string>): WakePlan {
  const plan: WakePlan = { phrases: [], grammar: [], unheard: [] };
  const grammar = new Set<string>();
  const known = new Map<string, Alike>();
  for (const text of phrases) {
    const parts = text.split(/\s+/).filter(Boolean).map((w) => { const a = known.get(w) ?? heardAs(w, lang, vocabulary); known.set(w, a); return a; });
    if (!parts.length || parts.some((p) => !p.accept.length)) { plan.unheard.push(text); continue; }
    plan.phrases.push({ text, words: parts.map((p) => p.accept) });
    const combine = (pick: (p: Alike, i: number) => string[]) => parts.reduce<string[]>((all, p, i) => all.flatMap((head) => pick(p, i).map((w) => (head ? `${head} ${w}` : w))), ['']);
    for (const g of combine((p) => p.accept)) grammar.add(g);
    const last = parts.length - 1;
    for (const g of combine((p, i) => (i === last ? p.rivals : p.accept.slice(0, 1)))) if (g) grammar.add(g);
  }
  plan.grammar = [...grammar, '[unk]'];
  return plan;
}

/** Whether the recognised words begin with a phrase (one stray "[unk]" before it is fine), and whether the user went on talking. */
export function wakeHeard(recognized: string, plan: WakePlan): { hit: boolean; more: boolean; phrase: string } {
  const words = recognized.toLowerCase().split(/\s+/).filter(Boolean);
  const from = words[0] === '[unk]' ? 1 : 0;
  // The longest phrase first, so a bare name does not hide the one with its prefix.
  for (const { text, words: wanted } of [...plan.phrases].sort((a, b) => b.words.length - a.words.length)) {
    if (words.length >= from + wanted.length && wanted.every((any, i) => any.includes(words[from + i]!))) return { hit: true, more: words.length > from + wanted.length, phrase: text };
  }
  return { hit: false, more: false, phrase: '' };
}

// --- the word list of a model ---

const SYMBOLS = 2125658996;
/** The words of an OpenFst file that carries its symbol table (Vosk's Gr.fst). */
export function wordsOfFst(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = -1;
  for (let i = 0; i + 4 <= Math.min(bytes.length, 4096); i++) if (view.getInt32(i, true) === SYMBOLS) { at = i + 4; break; }
  if (at < 0) return [];
  const decoder = new TextDecoder();
  const text = () => { const n = view.getInt32(at, true); at += 4; const s = decoder.decode(bytes.subarray(at, at + n)); at += n; return s; };
  text();
  const count = Number(view.getBigInt64(at + 8, true));
  at += 16;
  const words: string[] = [];
  for (let i = 0; i < count && at + 4 < bytes.length; i++) { words.push(text()); at += 8; }
  return words;
}

/** One file of a tar.gz, read as a stream: only that file is kept in memory. */
export async function fileFromTarGz(archive: Blob, wanted: (name: string) => boolean): Promise<Uint8Array | null> {
  const reader = (archive.stream() as ReadableStream<BufferSource>).pipeThrough(new DecompressionStream('gzip')).getReader();
  let chunk: Uint8Array = new Uint8Array(0), pos = 0;
  /** Fills `into`, or skips `size` bytes without it. False at the end of the archive. */
  const take = async (size: number, into: Uint8Array | null): Promise<boolean> => {
    let done = 0;
    while (done < size) {
      if (pos >= chunk.length) { const next = await reader.read(); if (next.done) return false; chunk = next.value; pos = 0; continue; }
      const n = Math.min(size - done, chunk.length - pos);
      into?.set(chunk.subarray(pos, pos + n), done);
      pos += n; done += n;
    }
    return true;
  };
  const header = new Uint8Array(512);
  try {
    while (await take(512, header)) {
      const field = (a: number, b: number) => new TextDecoder().decode(header.subarray(a, b)).replace(/\0[\s\S]*$/, '').trim();
      const name = field(0, 100);
      if (!name) return null;
      const size = parseInt(field(124, 136), 8) || 0;
      if (wanted(name)) { const out = new Uint8Array(size); return (await take(size, out)) ? out : null; }
      if (!await take(Math.ceil(size / 512) * 512, null)) return null;
    }
    return null;
  } finally { void reader.cancel().catch(() => undefined); }
}
