import type { PluginSettingValues } from "@/plugins/kit";
import type { StorageSenseState } from "./helpers";

const STORAGE_KEY_PREFIX = "floq:storage-sense:v2:";

const stateCache = new Map<string, StorageSenseState>();
const settingsCache = new Map<string, PluginSettingValues>();
const inflightState = new Map<string, Promise<StorageSenseState>>();

export function readCachedState(pluginId: string): StorageSenseState | null {
  const mem = stateCache.get(pluginId);
  if (mem) return mem;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(STORAGE_KEY_PREFIX + pluginId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StorageSenseState;
    if (!parsed || typeof parsed !== "object") return null;
    stateCache.set(pluginId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function writeCachedState(pluginId: string, state: StorageSenseState): void {
  stateCache.set(pluginId, state);
  try {
    if (typeof sessionStorage === "undefined") return;
    // Do not persist transient in-flight activity across full reloads.
    const snapshot: StorageSenseState = { ...state, activity: null };
    sessionStorage.setItem(STORAGE_KEY_PREFIX + pluginId, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota or restricted environments.
  }
}

export function readCachedSettings(pluginId: string): PluginSettingValues | null {
  return settingsCache.get(pluginId) ?? null;
}

export function writeCachedSettings(pluginId: string, settings: PluginSettingValues): void {
  settingsCache.set(pluginId, settings);
}

/** Deduplicates concurrent GET /state calls per pluginId so triggers never stack duplicate requests. */
export function fetchStateDeduped(
  pluginId: string,
  fetcher: () => Promise<StorageSenseState>,
): Promise<StorageSenseState> {
  const existing = inflightState.get(pluginId);
  if (existing) return existing;
  const promise = fetcher()
    .then((next) => {
      writeCachedState(pluginId, next);
      return next;
    })
    .finally(() => {
      if (inflightState.get(pluginId) === promise) {
        inflightState.delete(pluginId);
      }
    });
  inflightState.set(pluginId, promise);
  return promise;
}
