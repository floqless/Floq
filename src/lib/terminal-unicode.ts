import type { IUnicodeVersionProvider, Terminal } from "@xterm/xterm";

// Combining marks, zero-width joiners, variation selectors, and format characters that occupy 0 cells.
const ZERO_RE = /^[\p{Mn}\p{Me}\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\u{e0100}-\u{e01ef}]$/u;

// East Asian Wide / Fullwidth ranges + Emoji_Presentation (Unicode 11+ / modern terminals).
const WIDE_RE = /^(?:\p{Emoji_Presentation}|[\u1100-\u115f\u231a-\u231b\u2329-\u232a\u23e9-\u23ec\u23f0\u23f3\u25fd-\u25fe\u2614-\u2615\u2648-\u2653\u267f\u2693\u26a1\u26aa-\u26ab\u26bd-\u26be\u26c4-\u26c5\u26ce\u26d4\u26ea\u26f2-\u26f3\u26f5\u26fa\u26fd\u2705\u270a-\u270b\u2728\u274c\u274e\u2753-\u2755\u2757\u2795-\u2797\u27b0\u27bf\u2b1b-\u2b1c\u2b50\u2b55\u2e80-\u2e99\u2e9b-\u2ef3\u2f00-\u2fd5\u2ff0-\u303e\u3041-\u3096\u3099-\u30ff\u3105-\u312f\u3131-\u318e\u3190-\u31e3\u31f0-\u321e\u3220-\u3247\u3250-\u4dbf\u4e00-\ua48c\ua490-\ua4c6\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe52\ufe54-\ufe66\ufe68-\ufe6b\uff01-\uff60\uffe0-\uffe6])$/u;

const PICTO_RE = /^\p{Extended_Pictographic}$/u;

const bmpCache = new Uint8Array(65536).fill(255);
const pictoCache = new Uint8Array(65536).fill(255);

function isExtendedPictographic(cp: number): boolean {
    if (cp < 0x80) return false;
    if (cp < 65536 && pictoCache[cp] !== 255) return pictoCache[cp] === 1;
    const hit = cp >= 0xd800 && cp <= 0xdfff ? false : PICTO_RE.test(String.fromCodePoint(cp));
    if (cp < 65536) pictoCache[cp] = hit ? 1 : 0;
    return hit;
}

export function unicode11Width(cp: number): 0 | 1 | 2 {
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
    if (cp < 0x7f) return 1;
    if (cp < 65536 && bmpCache[cp] !== 255) return bmpCache[cp] as 0 | 1 | 2;
    let w: 0 | 1 | 2 = 1;
    if ((cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0xd7b0 && cp <= 0xd7ff)) {
        w = 0;
    } else if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
        w = 2;
    } else if ((cp >= 0x20000 && cp <= 0x2fffd) || (cp >= 0x30000 && cp <= 0x3fffd)) {
        w = 2;
    } else if (cp >= 0xd800 && cp <= 0xdfff) {
        w = 1;
    } else {
        const ch = String.fromCodePoint(cp);
        if (ZERO_RE.test(ch)) w = 0;
        else if (WIDE_RE.test(ch)) w = 2;
    }
    if (cp < 65536) bmpCache[cp] = w;
    return w;
}

export const UNICODE_11_PROVIDER: IUnicodeVersionProvider = {
    version: "11",
    wcwidth: unicode11Width,
    charProperties(codepoint: number, preceding: number): number {
        let width: number = unicode11Width(codepoint);
        let shouldJoin = width === 0 && preceding !== 0;
        let kind = isExtendedPictographic(codepoint) ? 1 : 0;
        if (shouldJoin) {
            const prevWidth = (preceding >> 1) & 3;
            const prevKind = preceding >> 3;
            if (prevWidth === 0) {
                shouldJoin = false;
            } else if (codepoint === 0xfe0f && prevKind === 1) {
                // VS16 promotes an Extended_Pictographic glyph (e.g. U+26A0) to width 2.
                width = 2;
                kind = 1;
            } else {
                if (prevWidth > width) width = prevWidth;
                if (prevKind === 1) kind = 1;
            }
        }
        return ((kind & 0xffffff) << 3) | ((width & 3) << 1) | (shouldJoin ? 1 : 0);
    },
};

/** Enables Unicode 11+ emoji/wide-character widths so TUIs like OpenCode align columns accurately. */
export function registerUnicode11(term: Terminal): void {
    try {
        if (!term.unicode.versions.includes(UNICODE_11_PROVIDER.version)) {
            term.unicode.register(UNICODE_11_PROVIDER);
        }
        term.unicode.activeVersion = UNICODE_11_PROVIDER.version;
    } catch {
        /* ignore if proposed API disabled */
    }
}
