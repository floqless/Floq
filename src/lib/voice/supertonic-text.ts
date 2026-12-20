/**
 * Text side of Supertonic TTS (a port of the reference Python UnicodeProcessor + chunk_text, kept pure so it runs in
 * node --test and in the worker): normalise the text, wrap it in a language tag, map it to the model's character ids.
 */
export const SUPERTONIC_LANGS = ['en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi'] as const;

const EMOJI = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u2600-\u26FF\u2700-\u27BF\u{1F1E6}-\u{1F1FF}]+/gu;
const SYMBOLS: [string, string][] = [['\u2013', '-'], ['\u2011', '-'], ['\u2014', '-'], ['\u00AF', ' '], ['_', ' '], ['\u201C', '"'], ['\u201D', '"'], ['\u2018', "'"], ['\u2019', "'"], ['\u00B4', "'"], ['`', "'"], ['[', ' '], [']', ' '], ['|', ' '], ['/', ' '], ['#', ' '], ['\u2192', ' '], ['\u2190', ' ']];
const SPACING: [RegExp, string][] = [[/ ,/g, ','], [/ \./g, '.'], [/ !/g, '!'], [/ \?/g, '?'], [/ ;/g, ';'], [/ :/g, ':'], [/ '/g, "'"]];
const ENDS_WITH_PUNCT = /[.!?;:,'")\]}\u2026\u3002\u300D\u300F\u3011\u3009\u300B\u203A\u00BB]$/;

export function preprocessSupertonicText(input: string, lang: string): string {
  let text = input;
  try { text = text.normalize('NFKD'); } catch { /* keep as is */ }
  text = text.replace(EMOJI, '');
  for (const [from, to] of SYMBOLS) text = text.split(from).join(to);
  text = text.replace(/[\u2665\u2606\u2661\u00A9\\]/g, '');
  text = text.split('@').join(' at ').split('e.g.,').join('for example, ').split('i.e.,').join('that is, ');
  for (const [pattern, to] of SPACING) text = text.replace(pattern, to);
  text = text.replace(/(["'`])\1+/g, '$1').replace(/\s+/g, ' ').trim();
  if (!ENDS_WITH_PUNCT.test(text)) text += '.';
  return `<${lang}>${text}</${lang}>`;
}

/** The model's ids for a preprocessed text; characters the model does not know are dropped (the reference rejects them). */
export function supertonicTextIds(preprocessed: string, indexer: readonly number[]): number[] {
  const ids: number[] = [];
  for (const char of preprocessed) {
    const id = indexer[char.codePointAt(0)!];
    if (id !== undefined && id >= 0) ids.push(id);
  }
  return ids;
}

const ABBREVIATION = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Sr|Sra|Srta|Dra|Jr|St|vs|etc|[A-Z])\.$/;
/** Splits into chunks of at most `maxLength` characters on paragraph and sentence boundaries (a port of chunk_text). */
export function chunkSupertonicText(text: string, maxLength = 300): string[] {
  const chunks: string[] = [];
  for (const paragraph of text.trim().split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean)) {
    const sentences: string[] = [];
    let start = 0;
    const boundary = /[.!?]\s+/g;
    for (let m = boundary.exec(paragraph); m; m = boundary.exec(paragraph)) {
      const end = m.index + 1;
      if (ABBREVIATION.test(paragraph.slice(start, end))) continue;
      sentences.push(paragraph.slice(start, end)); start = m.index + m[0].length;
    }
    sentences.push(paragraph.slice(start));
    let current = '';
    for (const raw of sentences) {
      const sentence = raw.trim();
      if (!sentence) continue;
      if (current.length + sentence.length + 1 <= maxLength) current += (current ? ' ' : '') + sentence;
      else { if (current) chunks.push(current.trim()); current = sentence; }
    }
    if (current.trim()) chunks.push(current.trim());
  }
  return chunks;
}
