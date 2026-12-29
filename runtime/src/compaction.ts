import { badRequest } from "./errors.js";

/**
 * Compaction of Claude Code conversations with Jev (Settings > Compaction): the plugin "fast-jev-compaction".
 *
 * When a conversation gets too long, Claude Code writes a summary and forgets the rest. The plugin asks Jev which tool
 * calls and results are still needed, drops the others and keeps every message as it was; without a key, when Jev fails
 * or too little would go, Claude writes its summary as usual. It works through Claude Code's `session.compact` hook. No
 * other CLI lets a plugin replace the conversation (Codex, OpenCode and Antigravity only summarize), so it is Claude only.
 *
 * The plugin is installed in the user's own Claude home, the way `claude plugin install` does it, and its state is read
 * from there: one the user installed by hand shows up here too. The TypeSafe key is the one of model routing.
 */
export const COMPACTION_PLUGIN = "fast-jev-compaction@fast-jev-compaction";
export const COMPACTION_MARKETPLACE = "tamaratran/fast-jev-compaction";
export const COMPACTION_KEY_ENV = "TYPESAFE_API_KEY";

/** The options shown to the user, with the plugin's own defaults and what a value may be. */
const OPTIONS = {
  compactAtPercent: { fallback: 60, min: 20, max: 95 },
  keepThreshold: { fallback: 0.5, min: 0.1, max: 0.9 },
  preserveRecentMessages: { fallback: 6, min: 1, max: 50 },
  minReductionRatio: { fallback: 0.25, min: 0.05, max: 0.9 },
} as const;
export type CompactionOption = keyof typeof OPTIONS;
const NAMES = Object.keys(OPTIONS) as CompactionOption[];

export type CompactionOptions = Record<CompactionOption, number>;
export interface CompactionView extends CompactionOptions { installed: boolean; enabled: boolean; hasKey: boolean }
export interface CompactionUpdate { enabled?: boolean; options: Partial<CompactionOptions>; /** null removes it. */ key?: string | null }

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const child = (value: unknown, key: string): Json => { const v = isObject(value) ? value[key] : undefined; return isObject(v) ? v : {}; };

export const compactionEnabled = (settings: Json): boolean => child(settings, "enabledPlugins")[COMPACTION_PLUGIN] === true;

export function compactionView(settings: Json, installed: Json, hasKey: boolean): CompactionView {
  const stored = child(child(child(settings, "pluginConfigs"), COMPACTION_PLUGIN), "options");
  const options = Object.fromEntries(NAMES.map((name) => {
    const value = stored[name];
    return [name, typeof value === "number" && Number.isFinite(value) ? value : OPTIONS[name].fallback];
  })) as CompactionOptions;
  const copies = child(installed, "plugins")[COMPACTION_PLUGIN];
  const has = Array.isArray(copies) && copies.length > 0;
  return { installed: has, enabled: has && compactionEnabled(settings), hasKey, ...options };
}

/** The user's Claude settings with the change; everything else in them stays. */
export function withCompaction(settings: Json, change: { enabled?: boolean; options: Partial<CompactionOptions> }): Json {
  const next: Json = { ...settings };
  if (change.enabled !== undefined) next.enabledPlugins = { ...child(settings, "enabledPlugins"), [COMPACTION_PLUGIN]: change.enabled };
  if (Object.keys(change.options).length) {
    const configs = child(settings, "pluginConfigs");
    const own = child(configs, COMPACTION_PLUGIN);
    next.pluginConfigs = { ...configs, [COMPACTION_PLUGIN]: { ...own, options: { ...child(own, "options"), ...change.options } } };
  }
  return next;
}

/** Checked before anything is stored. Messages name fields only, never values. */
export function parseCompactionUpdate(body: unknown): CompactionUpdate {
  const bad = (message: string) => badRequest(message, "invalid_settings");
  if (!isObject(body)) throw bad("The body must be an object");
  const update: CompactionUpdate = { options: {} };
  for (const [field, value] of Object.entries(body)) {
    if (value === undefined) continue;
    if (field === "enabled") {
      if (typeof value !== "boolean") throw bad("enabled must be true or false");
      update.enabled = value;
    } else if (field === "key") {
      if (value !== null && (typeof value !== "string" || !value.trim())) throw bad("key must be text or null");
      update.key = value === null ? null : (value as string).trim();
    } else if (NAMES.includes(field as CompactionOption)) {
      const { min, max } = OPTIONS[field as CompactionOption];
      if (typeof value !== "number" || !(value >= min && value <= max)) throw bad(`${field} must be a number from ${min} to ${max}`);
      if ((field === "compactAtPercent" || field === "preserveRecentMessages") && !Number.isInteger(value)) throw bad(`${field} must be a whole number`);
      update.options[field as CompactionOption] = value;
    } else throw bad("The body has an unknown field");
  }
  return update;
}
