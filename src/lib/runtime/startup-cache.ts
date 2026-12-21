/**
 * Last known runtime data kept on this device, so the app opens with its organizations, projects (with their workspaces),
 * agents and canvas data already on screen while the runtime answers. Per runtime + user (and organization/project inside),
 * dropped on sign-out. It is only ever a first paint: every value is replaced by the live answer, and a failed write is ignored.
 */
const PREFIX = "floq.startup.v1:";
/** A value bigger than this (JSON characters) is not kept: localStorage is small and a huge canvas is better fetched. */
const MAX_CHARS = 1_500_000;

export interface CacheScope { baseUrl: string; userId: string }
const keyOf = (scope: CacheScope, name: string) => `${PREFIX}${scope.baseUrl}|${scope.userId}|${name}`;
/** What was last written (or read) per key: an unchanged value, such as the sessions list of every 5-second poll, is not written again. */
const last = new Map<string, string>();

export function readStartup<T>(scope: CacheScope | null | undefined, name: string): T | null {
  if (!scope) return null;
  const key = keyOf(scope, name);
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    last.set(key, raw);
    return JSON.parse(raw) as T;
  } catch { return null; }
}

export function writeStartup(scope: CacheScope | null | undefined, name: string, value: unknown): void {
  if (!scope) return;
  const key = keyOf(scope, name);
  try {
    const raw = JSON.stringify(value);
    if (raw.length > MAX_CHARS || last.get(key) === raw) return;
    localStorage.setItem(key, raw);
    last.set(key, raw);
  } catch { /* storage full or unavailable: the next start is simply slower */ }
}

/** Forgets everything cached for one runtime + user (sign-out), or for all of them. */
export function clearStartup(scope?: CacheScope | null): void {
  try {
    const own = scope ? `${PREFIX}${scope.baseUrl}|${scope.userId}|` : PREFIX;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(own)) { localStorage.removeItem(key); last.delete(key); }
    }
  } catch { /* ignore */ }
}
