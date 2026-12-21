/**
 * Links clicked in a Codex terminal open in the Floq browser (a Browser node on the canvas) instead of the system browser.
 * The canvas registers an opener while it is mounted; without one (the terminal is shown elsewhere) the caller falls back to openExternal.
 */
type Opener = (url: string) => void;
let opener: Opener | null = null;

/** The canvas calls this while it is mounted; the returned function unregisters it. */
export function registerFloqBrowserOpener(fn: Opener): () => void {
  opener = fn;
  return () => { if (opener === fn) opener = null; };
}

/** Opens an http(s) URL in a new Floq Browser node. False when there is no canvas to do it (or the URL is not web). */
export function openInFloqBrowser(uri: string): boolean {
  if (!opener) return false;
  try {
    const url = new URL(uri);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    opener(url.toString());
    return true;
  } catch { return false; }
}
