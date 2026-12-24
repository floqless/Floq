import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/** Point a per-session CLI cache at its user-owned shared cache. The link is relative so it resolves identically
 * on the host and in the bubblewrap home bind. Existing cache entries are moved before the link is installed. */
export function linkSharedCliCache(home: string, sessionRel: string, sharedRel: string, options: { migrateExisting?: boolean } = {}): void {
  const cache = join(home, sessionRel, "cache");
  const shared = join(home, sharedRel, "cache");
  mkdirSync(shared, { recursive: true, mode: 0o700 });
  const existing = (() => { try { return lstatSync(cache); } catch { return null; } })();
  if (existing?.isSymbolicLink()) return;
  if (existing?.isDirectory()) {
    if (options.migrateExisting === false) return;
    for (const entry of readdirSync(cache)) {
      const from = join(cache, entry), to = join(shared, entry);
      try { lstatSync(to); } catch { try { renameSync(from, to); } catch { /* another session won the move */ } }
    }
    try { rmSync(cache, { recursive: true, force: true }); } catch { /* link setup below will report conflicts */ }
  } else if (existing) throw new Error(`CLI cache path is not a directory: ${sessionRel}/cache`);
  const linkRel = relative(dirname(cache), shared) || ".";
  const temp = cache + `.link-${process.pid}`;
  try {
    symlinkSync(linkRel, temp, "dir");
    try { renameSync(temp, cache); } catch (error) {
      try { rmSync(temp, { force: true }); } catch { /* ignore */ }
      const now = (() => { try { return lstatSync(cache); } catch { return null; } })();
      if (!now?.isSymbolicLink()) throw error;
    }
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}
