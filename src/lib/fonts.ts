/** Keep in sync with --font-mono in src/index.css. */
export const MONO_FONT_FAMILY =
    '"SF Mono", SFMono-Regular, ui-monospace, Menlo, "Geist Mono Variable", monospace';

/** xterm measures glyphs when opened, so the mono font must be loaded first. */
export async function loadMonoFont(fontSize = 13): Promise<void> {
    try {
        await Promise.allSettled([
            document.fonts.load(`${fontSize}px "Geist Mono Variable"`),
            document.fonts.load(`700 ${fontSize}px "Geist Mono Variable"`),
        ]);
        await document.fonts.ready;
    } catch {
        /* fall back to whatever is available */
    }
}

/** Fires when webfonts finish loading (e.g. after async CSS import or font-size change) so xterm can re-measure and refit. */
export function watchMonoFontLoad(onLoad: () => void): () => void {
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts || typeof fonts.addEventListener !== "function") return () => undefined;
    const handle = () => { onLoad(); };
    fonts.addEventListener("loadingdone", handle);
    return () => { fonts.removeEventListener("loadingdone", handle); };
}
