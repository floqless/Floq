/**
 * Resolves a capability tier to a concrete model id of a provider's LIVE catalog. Ranked rules per provider, never "first hit":
 * non-chat models are never eligible, versions are compared numerically so new releases rank by themselves, and the result is
 * always an id from the given catalog. Null means "unsure": the caller keeps the CLI default.
 * Also meant for other automatic choices (e.g. the usage fallback's "auto" models).
 */
import type { ModelEntry } from "./config.js";
import type { RoleCapability } from "./roles.js";

export type ModelTier = "top" | "strong" | "standard" | "fast";
export type TierProvider = "claude" | "codex" | "opencode" | "antigravity";

export const TIER_PROVIDERS: readonly TierProvider[] = ["claude", "codex", "opencode", "antigravity"];

/** Which tier a role capability asks for. */
export const CAPABILITY_TIER: Record<RoleCapability, ModelTier> = {
  "reasoning-heavy": "top",
  "review-strict": "strong",
  "code-heavy": "standard",
  "fast-cheap": "fast",
};

export function tierFromRole(role: { capability: RoleCapability }): ModelTier {
  return CAPABILITY_TIER[role.capability];
}

const TIER_ORDER: readonly ModelTier[] = ["fast", "standard", "strong", "top"];

/** The higher of two tiers. */
export function maxTier(a: ModelTier, b: ModelTier): ModelTier {
  return TIER_ORDER.indexOf(a) >= TIER_ORDER.indexOf(b) ? a : b;
}

type Version = number[];

const toVersion = (text: string): Version => text.split(/[.-]/).map(Number);

/** Sort comparator: the newer version first; a missing part counts as 0 (6 < 6.1). */
function newerFirst(a: Version, b: Version): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** `generation` is compared before the family, so a newer Gemini generation wins whatever its names are (0 = not applied). */
interface Ranked { id: string; family: number; version: Version; rank: number; generation?: number }

/** Best candidate: preferred rank (source), newest generation, preferred family, newest version, then id (deterministic). */
function best(candidates: Ranked[]): string | null {
  candidates.sort((a, b) => a.rank - b.rank || (b.generation ?? 0) - (a.generation ?? 0) || a.family - b.family || newerFirst(a.version, b.version) || a.id.localeCompare(b.id));
  return candidates[0]?.id ?? null;
}

// claude: the aliases (opus/sonnet/haiku) come first; full ids (claude-opus-5-5) count when an operator configured those.
// Fable is only reached when the configured catalog has no Opus at all, i.e. someone set it up that way.
const CLAUDE_FAMILIES: Record<ModelTier, string[]> = { top: ["opus", "fable"], strong: ["opus"], standard: ["sonnet"], fast: ["haiku"] };

function resolveClaude(tier: ModelTier, ids: string[]): string | null {
  for (const family of CLAUDE_FAMILIES[tier]) {
    if (ids.includes(family)) return family;
    const full = new RegExp("^claude-" + family + "-(\\d+(?:-\\d{1,2})?)(?:-\\d{8})?$");
    const hit = best(ids.flatMap((id) => { const m = full.exec(id); return m ? [{ id, family: 0, rank: 0, version: toVersion(m[1]) }] : []; }));
    if (hit) return hit;
  }
  return null;
}

// Execution work (standard and fast) goes to the small Luna model; the big ones are for planning and review.
const CODEX_FAMILIES: Record<ModelTier, string[]> = { top: ["astra", "sol"], strong: ["sol", "astra"], standard: ["luna"], fast: ["luna", "mini"] };
const GPT_ID = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna|mini)$/i;

function codexCandidate(id: string, name: string, tier: ModelTier, rank: number): Ranked | null {
  const m = GPT_ID.exec(name);
  const family = m ? CODEX_FAMILIES[tier].indexOf(m[2].toLowerCase()) : -1;
  return m && family >= 0 ? { id, family, rank, version: toVersion(m[1]) } : null;
}

function resolveCodex(tier: ModelTier, ids: string[]): string | null {
  return best(ids.flatMap((id) => codexCandidate(id, id, tier, 0) ?? []));
}

/** Image, embedding, voice, translation, music and research models cannot drive an agent. */
const NON_CHAT = /(^|[-/.:_])(image|embedding|embed|live|translate|lyria|deep-research|tts|audio|transcribe|realtime|robotics|computer-use|moderation)($|[-/.:_])/i;
const VISION_ONLY = /(^|[-/.:_])vl($|[-/.:_])/i;
const DIRECT_UPSTREAMS = ["google", "anthropic", "openai"];

// Gemini 4 hydrogen / carbon / neon are all heavy models (orchestration, review, other heavy work): execution and fast work
// get a flash, never a neon. pro and flash-lite cover the earlier generations.
const GEMINI_FAMILIES: Record<ModelTier, string[]> = { top: ["hydrogen", "pro"], strong: ["carbon", "pro"], standard: ["helium", "flash", "flash-lite"], fast: ["helium", "flash", "flash-lite"] };
const GEMINI_ID = /^gemini-(\d+(?:\.\d+)*)-(pro|flash-lite|flash|hydrogen|carbon|neon|helium)(?:-preview(?:-[\d-]+)?)?$/i;
const GEMINI_LATEST = /^gemini-(pro|flash-lite|flash)-latest$/i;
/** Gemini Helium: the new light family, also published without a version ("gemini-helium"); it is the current generation. */
const GEMINI_HELIUM = /^gemini-helium(?:-preview(?:-[\d-]+)?)?$/i;

function opencodeCandidate(id: string, tier: ModelTier): Ranked | null {
  const parts = id.split("/");
  const name = parts[parts.length - 1].toLowerCase();
  const upstream = parts[0].toLowerCase();
  const direct = DIRECT_UPSTREAMS.indexOf(upstream);
  const rank = direct >= 0 ? direct : DIRECT_UPSTREAMS.length;
  const gemini = GEMINI_ID.exec(name);
  if (gemini) {
    const family = GEMINI_FAMILIES[tier].indexOf(gemini[2].toLowerCase());
    const version = toVersion(gemini[1]);
    // Fast work prefers a flash of any generation, so only the other tiers rank the generation first.
    return family >= 0 ? { id, family, rank, version, generation: tier === "fast" ? 0 : version[0] } : null;
  }
  if (GEMINI_HELIUM.test(name)) {
    const family = GEMINI_FAMILIES[tier].indexOf("helium");
    // Unversioned but current: it must not lose to an older versioned flash on the generation.
    return family >= 0 ? { id, family, rank, version: [], generation: Number.MAX_SAFE_INTEGER } : null;
  }
  const latest = GEMINI_LATEST.exec(name);
  if (latest) {
    // An unversioned alias ranks below every versioned id of the same family.
    const family = GEMINI_FAMILIES[tier].indexOf(latest[1].toLowerCase());
    return family >= 0 ? { id, family, rank, version: [] } : null;
  }
  const claude = /^claude-(opus|sonnet|haiku)-(\d+(?:[.-]\d{1,2})?)(?:-\d{8})?$/.exec(name);
  if (claude) {
    const family = CLAUDE_FAMILIES[tier].indexOf(claude[1]);
    return family >= 0 ? { id, family, rank, version: toVersion(claude[2]) } : null;
  }
  return codexCandidate(id, name, tier, rank);
}

const isFree = (id: string): boolean => id.startsWith("opencode/") || /[-:]free$/i.test(id);

function resolveOpencode(tier: ModelTier, ids: string[]): string | null {
  let chat = ids.filter((id) => !NON_CHAT.test(id));
  if (chat.some((id) => !VISION_ONLY.test(id))) chat = chat.filter((id) => !VISION_ONLY.test(id));
  const paid = chat.filter((id) => !isFree(id));
  if (paid.length) return best(paid.flatMap((id) => opencodeCandidate(id, tier) ?? []));
  // Free models only: no basis for calling one "strong", so only the flash-class work gets one.
  if (tier === "top" || tier === "strong") return null;
  return best(chat.flatMap((id) => (/(^|[-/])flash($|[-:])/i.test(id) ? [{ id, family: 0, rank: 0, version: [] }] : [])));
}

// Same rule as above: no neon for execution. A catalog without a flash leaves execution on the CLI default (null) instead of a heavy model.
const AGY_FAMILIES: Record<ModelTier, string[]> = { top: ["hydrogen", "pro"], strong: ["carbon", "pro"], standard: ["helium", "flash"], fast: ["helium", "flash"] };
const AGY_EFFORTS: Record<ModelTier, string[]> = { top: ["xhigh", "high", "medium", "low"], strong: ["high", "xhigh", "medium", "low"], standard: ["medium", "low", "high", "xhigh"], fast: ["low", "medium", "high", "xhigh"] };

function resolveAntigravity(tier: ModelTier, ids: string[]): string | null {
  return best(ids.flatMap((id) => {
    const m = /^gemini-(?:(\d+(?:\.\d+)*)-)?(hydrogen|carbon|neon|pro|flash|helium)(?:-preview)?(?:-(xhigh|high|medium|low))?$/i.exec(id);
    const family = m ? AGY_FAMILIES[tier].indexOf(m[2].toLowerCase()) : -1;
    // Only Helium may come without a version (the current generation).
    if (!m || family < 0 || (!m[1] && m[2].toLowerCase() !== "helium")) return [];
    const version = m[1] ? toVersion(m[1]) : [Number.MAX_SAFE_INTEGER];
    const effort = m[3] ? AGY_EFFORTS[tier].indexOf(m[3].toLowerCase()) : AGY_EFFORTS[tier].length;
    // The version is padded to a fixed width so the trailing effort only breaks ties (negated: preferred effort first).
    return [{ id, family, rank: 0, generation: version[0], version: [version[0], version[1] ?? 0, version[2] ?? 0, -effort] }];
  }));
}

const RESOLVERS: Record<TierProvider, (tier: ModelTier, ids: string[]) => string | null> = {
  claude: resolveClaude,
  codex: resolveCodex,
  opencode: resolveOpencode,
  antigravity: resolveAntigravity,
};

export function resolveTierModel(provider: string, tier: ModelTier, catalog: ModelEntry[]): string | null {
  if (!Object.hasOwn(RESOLVERS, provider)) return null;
  return RESOLVERS[provider as TierProvider](tier, catalog.map((m) => m.id).filter((id) => id !== "default"));
}
