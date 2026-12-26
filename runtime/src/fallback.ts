import type pg from "pg";
import { badRequest, HttpError } from "./errors.js";
import { log } from "./logger.js";
import { claudeLimitEvent, claudeLimitTexts, type ClaudeLimitEvent } from "./turn.js";
import { backNotice, codexHandoffPrompt, codexResumeNotice, handoffPrompt } from "./handoff.js";
import type { UsageWindow } from "./usage.js";
import { appendTail, bannerAlreadyRecorded, classifyBanner, NEAR_FULL_PERCENT, type LimitKind } from "./limitText.js";

/**
 * Usage-limit fallback (docs/design/claude-swap-fallback.md). Claude steps: lower model, other account, Codex, OpenCode,
 * Antigravity. The Codex chain is walked in codexAccountFallback.ts; its state and swap-back live here.
 */

export type ProviderStepKind = "opencode" | "antigravity";
export type FallbackStepKind = "model" | "account" | "codex" | ProviderStepKind;
export const FALLBACK_STEP_KINDS: readonly FallbackStepKind[] = ["model", "account", "codex", "opencode", "antigravity"];
/** Every stored chain has these three; the provider steps were added later and are appended when missing. */
const LEGACY_STEP_KINDS: readonly FallbackStepKind[] = ["model", "account", "codex"];
export const DEFAULT_LADDER = ["fable", "opus", "sonnet", "haiku"] as const;
export const DEFAULT_CODEX_LADDER = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"] as const;

export type CodexStep =
  /** `slots` = the user's order; `excluded` = unchecked logins. A login in neither is tried after `slots`. */
  | { kind: "account"; enabled: boolean; slots: string[]; excluded?: string[] }
  | { kind: "model"; enabled: boolean; ladder: string[] }
  | { kind: "claude"; enabled: boolean; model: string }
  | { kind: ProviderStepKind; enabled: boolean; model: string };
export type CodexStepKind = CodexStep["kind"];
const CODEX_STEP_KINDS: readonly CodexStepKind[] = ["account", "model", "claude", "opencode", "antigravity"];

export type FallbackStep =
  | { kind: "model"; enabled: boolean; ladder: string[] }
  | { kind: "account"; enabled: boolean; slots: string[] }
  | { kind: "codex"; enabled: boolean; model: string }
  | { kind: ProviderStepKind; enabled: boolean; model: string };

export interface UsageFallback {
  enabled: boolean;
  steps: FallbackStep[];
  swapBack: boolean;
  /** Chain for Codex agents. Absent in older stored settings: see codexChainOf. */
  codexChain?: { steps: CodexStep[] };
  /** Mirror of the codexChain account step, kept for older clients. */
  codexAccounts?: { enabled: boolean; slots: string[] };
}

/** Destinations on another provider are opt-in (they can change billing). */
function defaultCodexStep(kind: CodexStepKind): CodexStep {
  if (kind === "account") return { kind, enabled: true, slots: [] };
  if (kind === "model") return { kind, enabled: false, ladder: [...DEFAULT_CODEX_LADDER] };
  return { kind, enabled: false, model: "auto" };
}

/** The Codex chain in force: the stored one, else the defaults with the account step taken from the legacy codexAccounts. */
export function codexChainOf(settings: UsageFallback): CodexStep[] {
  if (settings.codexChain) return settings.codexChain.steps;
  return CODEX_STEP_KINDS.map((kind) => (kind === "account" && settings.codexAccounts
    ? { kind, enabled: settings.codexAccounts.enabled, slots: settings.codexAccounts.slots }
    : defaultCodexStep(kind)));
}

export function defaultUsageFallback(): UsageFallback {
  return {
    enabled: true,
    steps: [
      { kind: "model", enabled: true, ladder: [...DEFAULT_LADDER] },
      { kind: "account", enabled: true, slots: [] },
      { kind: "codex", enabled: false, model: "auto" },
      { kind: "opencode", enabled: false, model: "auto" },
      { kind: "antigravity", enabled: false, model: "auto" },
    ],
    swapBack: true,
  };
}

const MODEL_ID = /^[\w.\-[\]]{1,64}$/;
const CODEX_ACCOUNT_ID = /^(primary|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const PROVIDER_MODEL_ID = /^[\w.\-[\]/:@+]{1,160}$/;

function parseLadder(ladder: unknown, message: string): string[] {
  if (!Array.isArray(ladder) || ladder.length < 1 || ladder.length > 8 || ladder.some((id) => typeof id !== "string" || !MODEL_ID.test(id)) || new Set(ladder).size !== ladder.length) throw badRequest(message);
  return ladder as string[];
}

function parseStepModel(model: unknown, message: string, pattern: RegExp = PROVIDER_MODEL_ID): string {
  if (typeof model !== "string" || (model !== "auto" && !pattern.test(model))) throw badRequest(message);
  return model;
}

function parseCodexSlots(slots: unknown, message: string): string[] {
  if (!Array.isArray(slots) || slots.some((id) => typeof id !== "string" || !CODEX_ACCOUNT_ID.test(id)) || new Set(slots).size !== slots.length) throw badRequest(message);
  return slots as string[];
}

/** Each kind at most once, in the user's order; missing kinds are appended with their (disabled, except account) defaults. */
function parseCodexChain(raw: unknown): { steps: CodexStep[] } {
  const list = (raw as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(list) || list.length > CODEX_STEP_KINDS.length) throw badRequest("usageFallback.codexChain.steps is invalid");
  const seen = new Set<string>();
  const steps: CodexStep[] = [];
  for (const item of list) {
    const step = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const kind = step.kind as CodexStepKind;
    if (!CODEX_STEP_KINDS.includes(kind) || seen.has(kind) || typeof step.enabled !== "boolean") throw badRequest("usageFallback.codexChain step is invalid");
    seen.add(kind);
    const enabled = step.enabled;
    if (kind === "account") {
      const slots = parseCodexSlots(step.slots, "usageFallback.codexChain account slots are invalid");
      // A login listed in the order is in use, whatever the excluded list says.
      const excluded = step.excluded === undefined ? undefined : parseCodexSlots(step.excluded, "usageFallback.codexChain excluded accounts are invalid").filter((id) => !slots.includes(id));
      steps.push({ kind, enabled, slots, ...(excluded ? { excluded } : {}) });
    } else if (kind === "model") steps.push({ kind, enabled, ladder: parseLadder(step.ladder, "usageFallback.codexChain model ladder is invalid") });
    else steps.push({ kind, enabled, model: parseStepModel(step.model, "usageFallback.codexChain " + kind + " model is invalid") });
  }
  for (const kind of CODEX_STEP_KINDS) if (!seen.has(kind)) steps.push(defaultCodexStep(kind));
  return { steps };
}

/** Strict validation of a settings patch. Each kind at most once (the three original ones required); unknown kinds or ladder ids are rejected. */
export function parseUsageFallback(raw: unknown): UsageFallback {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw badRequest("usageFallback must be an object");
  const input = raw as Record<string, unknown>;
  if (typeof input.enabled !== "boolean") throw badRequest("usageFallback.enabled must be boolean");
  if (typeof input.swapBack !== "boolean") throw badRequest("usageFallback.swapBack must be boolean");
  if (!Array.isArray(input.steps) || input.steps.length < LEGACY_STEP_KINDS.length || input.steps.length > FALLBACK_STEP_KINDS.length) throw badRequest("usageFallback.steps must list every step once");
  const seen = new Set<string>();
  const steps: FallbackStep[] = [];
  for (const item of input.steps) {
    if (typeof item !== "object" || item === null) throw badRequest("usageFallback step is invalid");
    const step = item as Record<string, unknown>;
    const kind = step.kind as FallbackStepKind;
    if (!FALLBACK_STEP_KINDS.includes(kind)) throw badRequest("usageFallback step kind is unknown");
    if (seen.has(kind)) throw badRequest("usageFallback step kinds must be unique");
    seen.add(kind);
    if (typeof step.enabled !== "boolean") throw badRequest("usageFallback step enabled must be boolean");
    if (kind === "model") {
      steps.push({ kind, enabled: step.enabled, ladder: parseLadder(step.ladder, "usageFallback model ladder is invalid") });
    } else if (kind === "account") {
      const slots = step.slots;
      if (!Array.isArray(slots) || slots.length > 16 || slots.some((s) => typeof s !== "string" || !/^(primary|acct_[0-9a-f]{8})$/.test(s))) throw badRequest("usageFallback account slots are invalid");
      steps.push({ kind, enabled: step.enabled, slots: slots as string[] });
    } else if (kind === "codex") {
      steps.push({ kind, enabled: step.enabled, model: parseStepModel(step.model, "usageFallback codex model is invalid", MODEL_ID) });
    } else {
      steps.push({ kind, enabled: step.enabled, model: parseStepModel(step.model, "usageFallback " + kind + " model is invalid") });
    }
  }
  if (LEGACY_STEP_KINDS.some((kind) => !seen.has(kind))) throw badRequest("usageFallback.steps must list model, account and codex");
  for (const kind of ["opencode", "antigravity"] as const) if (!seen.has(kind)) steps.push({ kind, enabled: false, model: "auto" });
  const result: UsageFallback = { enabled: input.enabled, steps, swapBack: input.swapBack };
  if (input.codexAccounts !== undefined) {
    const prefs = input.codexAccounts as Record<string, unknown> | null;
    const message = "usageFallback.codexAccounts must provide enabled and unique Codex account ids";
    if (!prefs || typeof prefs !== "object" || typeof prefs.enabled !== "boolean") throw badRequest(message);
    result.codexAccounts = { enabled: prefs.enabled, slots: parseCodexSlots(prefs.slots, message) };
  }
  if (input.codexChain !== undefined && input.codexChain !== null) {
    result.codexChain = parseCodexChain(input.codexChain);
    const account = result.codexChain.steps.find((st) => st.kind === "account")!;
    if (account.kind === "account") result.codexAccounts = { enabled: account.enabled, slots: account.slots };
  }
  return result;
}

/**
 * An older client edits codexAccounts and echoes codexChain back untouched: that edit must not be overwritten by the chain.
 * Returns the raw patch with the chain's account step brought up to date in that case.
 */
export function reconcileCodexAccounts(raw: unknown, stored: UsageFallback): unknown {
  const input = raw as { codexChain?: unknown; codexAccounts?: { enabled?: unknown; slots?: unknown } } | null;
  if (!input || typeof input !== "object" || !input.codexChain || !input.codexAccounts || !stored.codexChain) return raw;
  const chain = parseCodexChain(input.codexChain);
  if (JSON.stringify(chain) !== JSON.stringify(stored.codexChain) || JSON.stringify(input.codexAccounts) === JSON.stringify(stored.codexAccounts)) return raw;
  return { ...input, codexChain: { steps: chain.steps.map((st) => (st.kind === "account" ? { ...st, enabled: input.codexAccounts!.enabled, slots: input.codexAccounts!.slots } : st)) } };
}

/** Stored JSON to a usable value: anything invalid falls back to the defaults. */
export function readUsageFallback(stored: unknown): UsageFallback {
  if (stored === null || stored === undefined) return defaultUsageFallback();
  try { return parseUsageFallback(stored); } catch { return defaultUsageFallback(); }
}

/** Model family a rate-limit window is specific to, or null for account-wide windows (and anything unknown). */
export function limitFamily(rateLimitType: string): "opus" | "sonnet" | null {
  if (rateLimitType === "seven_day_opus") return "opus";
  if (rateLimitType === "seven_day_sonnet") return "sonnet";
  return null;
}

/** Display name of a model id for user-facing text: known families capitalised (sonnet is Sonnet), anything else as configured. */
export function modelLabel(model: string | null): string {
  const family = modelFamilyId(model);
  if (family) return family.charAt(0).toUpperCase() + family.slice(1);
  return model ?? "the default model";
}

/** "opusplan" counts as opus; ids carrying a version or [1m] suffix still map to their family name. */
export function modelFamilyId(model: string | null): string | null {
  if (!model) return null;
  const id = model.toLowerCase();
  if (id === "opusplan") return "opus";
  for (const name of DEFAULT_LADDER) if (id === name || id.startsWith(name + "-") || id.startsWith(name + "[") || id.includes("-" + name + "-") || id.endsWith("-" + name)) return name;
  return null;
}

/** The next lower ladder model that is not in the blocked family, or null. A model outside the ladder is not eligible. */
export function lowerModel(ladder: string[], current: string | null, blocked: "opus" | "sonnet" | null): string | null {
  if (!blocked) return null; // account-wide windows block every model: downgrading cannot help (design section 0.1)
  // No chosen model means the CLI default, which is the blocked family when a model window is exhausted; an unknown id is left alone.
  // Ladder entries may be full model ids (claude-sonnet-4-5): compare by family, return the entry as configured.
  const fam = (id: string) => modelFamilyId(id) ?? id;
  const effective = current ? modelFamilyId(current) : blocked;
  const at = ladder.findIndex((id) => fam(id) === effective);
  // Already below the blocked family (e.g. Sonnet while Opus is blocked): a lower model changes nothing.
  if (at < 0 || at > ladder.findIndex((id) => fam(id) === blocked)) return null;
  for (let i = at + 1; i < ladder.length; i++) if (fam(ladder[i]!) !== blocked) return ladder[i]!;
  return null;
}

/** Where an agent can be running after a fallback swap. */
export type FallbackKind = "model" | "account" | "codex" | "claude" | ProviderStepKind | "paused";
/** The providers a fallback can move an agent to. */
export type FallbackProvider = "claude" | "codex" | ProviderStepKind;
export const providerName = (provider: string): string => ({ claude: "Claude", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" }[provider] ?? provider);

export interface FallbackState {
  /** What the agent ran on before the first swap. Codex origins also remember the login and conversation to return to. */
  origin: { provider: "claude" | "codex"; model: string | null; slot?: string; codexAccountId?: string; conversationId?: string | null };
  current: { kind: FallbackKind; model?: string; slot?: string; label?: string };
  /** Claude origin moved to OpenCode/Antigravity: the Codex conversation id to put back (they share one column). */
  stashedConversationId?: string | null;
  scope: { window: string; family: "opus" | "sonnet" | null; /** Claude slot that was active when the block hit (its usage decides the reset). */ slot?: string };
  /** Why the agent is paused (badge wording). */
  parkReason?: "no_step" | "pause_override" | "fallback_loop" | "steps_unavailable";
  resetsAt: string | null;
  since: string;
  swaps: string[];
  ineffective: string[];
  lastEventUuid?: string;
  /** Claude slots found blocked during this fallback (until their reset), skipped while walking the account chain. */
  tried?: Array<{ slot: string; until: string }>;
  /** The model this service set (model step); lets a later park still restore the origin model. */
  lowered?: string;
  /** Sandbox paths of the handoff files written for this fallback (the Codex step). */
  handoffs?: string[];
  keep?: boolean;
  /** Paused only: when the agent started waiting for the limit (ms epoch). The idle-sleep clock of a waiting agent counts from here, not from the CLI's countdown redraws. */
  waitingAt?: number;
  /** Paused only: when this park happened (ms epoch). Only usage fetched after it can say the limit was lifted early. */
  parkedAt?: number;
}

/** What Floq types into an agent whose usage limit reset. */
export const PROCEED_TEXT = "proceed";

/** User-level record that the active Claude account was switched away from `slot`, to be restored at the reset. */
export interface AccountReturn { slot: string; window: string; resetsAt: string | null }

export type FallbackOverride = "default" | "model" | "pause";

export type Plan =
  | { action: "model"; model: string }
  | { action: "account"; slot: string }
  | { action: "codex"; model: string }
  | { action: "opencode"; model: string | null }
  | { action: "antigravity"; model: string | null }
  | { action: "park"; reason: "no_step" | "pause_override" | "fallback_loop" };

export const MAX_SWAPS_PER_HOUR = 4;

export interface PlanInput {
  settings: UsageFallback;
  override: FallbackOverride;
  event: Pick<ClaudeLimitEvent, "rateLimitType">;
  model: string | null;
  state: FallbackState | null;
  now: number;
  /** Reserve Claude slots that can take over right now (connected, window below 100 %), in the user's order. Resolved by the caller. */
  accounts?: string[];
  /** Codex model to continue on when Codex is connected and below its limits; null when unavailable. */
  codex?: string | null;
  /** OpenCode / Antigravity steps whose provider is ready (model null = the provider's default). Resolved by the caller. */
  providers?: Partial<Record<ProviderStepKind, { model: string | null }>>;
}

/** Decide what to do with a confirmed limit block. Pure: the caller applies the result. */
export function planFallback(input: PlanInput): Plan {
  const { settings, override, event, state, now } = input;
  if (override === "pause") return { action: "park", reason: "pause_override" };
  const recent = (state?.swaps ?? []).filter((at) => now - Date.parse(at) < 3_600_000).length;
  if (recent >= MAX_SWAPS_PER_HOUR) return { action: "park", reason: "fallback_loop" };
  const family = limitFamily(event.rateLimitType);
  for (const step of settings.steps) {
    if (!step.enabled) continue;
    if (override === "model" && step.kind !== "model") continue; // per-agent "Model only"
    if (step.kind === "account") {
      const slot = input.accounts?.[0];
      if (slot) return { action: "account", slot };
    }
    if (step.kind === "codex") {
      if (state?.ineffective.includes("codex@" + event.rateLimitType)) continue;
      if (input.codex) return { action: "codex", model: input.codex };
    }
    if (step.kind === "opencode" || step.kind === "antigravity") {
      if (state?.ineffective.includes(step.kind + "@" + event.rateLimitType)) continue;
      const ready = input.providers?.[step.kind];
      if (ready) return { action: step.kind, model: ready.model };
    }
    if (step.kind === "model") {
      if (state?.ineffective.includes("model@" + event.rateLimitType)) continue;
      const next = lowerModel(step.ladder, state?.current.kind === "model" ? state.current.model ?? input.model : input.model, family);
      if (next) return { action: "model", model: next };
    }
  }
  return { action: "park", reason: "no_step" };
}

const TAIL_DEBOUNCE_MS = 2_000;
const QUIET_BEFORE_SWAP_MS = 2_500;
const RESET_GRACE_MS = 90_000;
const RESET_JITTER_MS = 30_000;
const RETRY_STILL_BLOCKED_MS = [5 * 60_000, 15 * 60_000];
const IDLE_POLL_MS = 30_000;
const IDLE_QUIET_MS = 20_000;
const IDLE_GIVE_UP_MS = 24 * 3_600_000;
const UNKNOWN_RETRY_MS = 5 * 60_000;
/** Before the reset time, look at the real usage this often: a limit cleared early (usage reset, plan change, extra usage) resumes agents within minutes, not at the reported reset. */
const EARLY_CHECK_MS = 3 * 60_000;
const ACCOUNT_RECHECK_MS = 30 * 60_000;

/** What the service needs from the session manager (kept narrow so tests can fake it). */
export interface FallbackHost {
  /** Tail text of the live Claude agent's transcript, or null. */
  readTranscript(id: string, userId: string): string | null;
  /** Claude account slot the agent's current CLI process was launched with (null when unknown). A limit it reports belongs to THAT account. */
  launchSlot?(id: string): string | null;
  isLive(id: string, userId: string): boolean;
  /** ms since the terminal last produced output (Infinity when not live). */
  quietMs(id: string): number;
  /** True when the agent's turn is idle (no open turn). */
  isIdle(id: string, userId: string): boolean;
  /** Queue a trusted notice typed after the next launch is ready. */
  queueNotice(id: string, text: string): void;
  /** Drop a queued notice (the launch it was meant for failed). */
  dropNotice(id: string): void;
  /** Cheap change marker of the agent's transcript (mtime:size), or null. Lets evaluate() skip unchanged transcripts. */
  transcriptStamp(id: string, userId: string): string | null;
  /** Strict sleep and resume (the conversation is kept). */
  restart(userId: string, id: string): Promise<void>;
  sleep(id: string, reason: string): Promise<void>;
  resume(userId: string, id: string): Promise<void>;
  /** Tell the agent's parent (a typed notice, short). Fire and forget: never blocks or fails a swap. */
  notifyParent(userId: string, parentId: string, text: string): Promise<void>;
  /** Write the deterministic handoff file (0600, user's uid) and return its sandbox path. n numbers the file per agent. */
  buildHandoff(input: { userId: string; id: string; direction: `to-${FallbackProvider}`; from: FallbackProvider; back: boolean; n: number; reason: { window: string; resetsAt: string | null } | null; previousHandoff: string | null }): Promise<string>;
  /** Move the agent to another provider in place (same row/UUID). Throws when the switch failed. */
  switchProvider(userId: string, id: string, to: ProviderSwitch, options?: { guardIdle?: boolean }): Promise<void>;
}

export interface ProviderSwitch {
  provider: FallbackProvider;
  model: string | null;
  prompt?: string;
  notice?: string;
  /** Conversation to resume on the target (null starts a new one); absent keeps the stored pointer. */
  conversation?: string | null;
  /** Restores agent_sessions.provider_session_id without altering the target's conversation selection. */
  restoreProviderSessionId?: string | null;
  codexAccountId?: string;
}

/** Is a destination usable right now? Null when the provider is not connected/ready or the model is unknown. "auto" = its default. */
export interface FallbackDestinations {
  ready(userId: string, provider: "claude" | ProviderStepKind, model: string): Promise<{ model: string | null } | null>;
}

/** Fresh Codex usage of one login, for moving a Codex-origin agent back. */
export interface FallbackCodexOrigin {
  hasRoom(userId: string, accountId: string): Promise<boolean>;
}

/** The Codex port: connected + below its limits, and which model to use for "auto". */
export interface FallbackCodex {
  usable(userId: string): Promise<boolean>;
  defaultModel(userId: string): Promise<string | null>;
}

/** The multi-account port (ClaudeAccounts in production, a fake in tests). */
export interface FallbackAccounts {
  activeSlot(userId: string): Promise<string>;
  /** When the active slot became active (ms epoch), or null when it never changed. */
  activeSince(userId: string): Promise<number | null>;
  reserveSlots(userId: string, order: string[]): Promise<Array<{ slot: string; label: string }>>;
  list(userId: string): Promise<Array<{ slot: string; label: string }>>;
  usageOf(userId: string, slot: string): Promise<UsageWindow[] | null>;
  /** Usage fetched at or after `since` (ms epoch), asking the API now when the cache is older; null when it cannot answer (rate limited, error, backoff). Never a stale value. */
  freshUsageOf?(userId: string, slot: string, since: number): Promise<UsageWindow[] | null>;
  switchTo(userId: string, slot: string, reason?: "manual" | "fallback" | "swap_back"): Promise<{ from: string; to: string; changed: boolean }>;
}

/**
 * A reserve account can take over unless its usage shows the blocked window or an account-wide window full.
 * Unknown usage (the usage endpoint rate-limits often) means "try it": a reserve that turns out blocked too reports its own
 * limit, gets marked tried and the chain moves on. Skipping it instead left agents parked while a free account sat idle.
 */
export function accountUsable(windows: UsageWindow[] | null, rateLimitType: string, kind: LimitKind = "window", now: number = Date.now()): boolean {
  if (!windows) return true;
  // A cached window whose reset time has passed says nothing any more (the last value served while the usage API rate-limits).
  const live = (w: UsageWindow) => !w.resetsAt || !(Date.parse(w.resetsAt) <= now);
  // 98 % and up is exhausted in practice (the CLI blocks at 99-100 %): taking over there would just block again.
  if (windows.some((w) => live(w) && w.usedPercent >= NEAR_FULL_PERCENT && (w.id === rateLimitType || w.id === "five_hour" || w.id === "seven_day"))) return false;
  // An exhausted extra-usage / spend cap blocks an account whose plan windows still have room.
  return !windows.some((w) => w.id === "extra_usage" && w.usedPercent >= 100 && kind !== "window");
}

/**
 * A limit banner seen in the terminal can be old text: when a paused agent wakes, Claude Code redraws the conversation, including
 * an earlier "You've hit your limit · resets 3:50pm" line, whose time then parses as tomorrow. Acting on it paused agents (or moved
 * them to another account) with the limit not reached. A terminal banner counts only when the account's usage confirms it
 * (readable and full for that window), or, with usage unknown, when its reset fits the window (a 5-hour limit resets within 5 hours).
 */
export function terminalBannerStale(windows: UsageWindow[] | null, rateLimitType: string, kind: LimitKind, resetsAt: string | number | null | undefined, now: number, fresh = false): boolean {
  // Only usage fetched AFTER the banner can overrule it. A cached value (older than the banner, or the last good one while the usage
  // endpoint is rate-limiting) is exactly what hides a real limit: the CLI's own banner wins then.
  if (fresh && windows && windows.length) {
    const full = windows.some((w) => w.usedPercent >= NEAR_FULL_PERCENT && (w.id === rateLimitType || w.id === "five_hour" || w.id === "seven_day"))
      || (kind !== "window" && windows.some((w) => w.id === "extra_usage" && w.usedPercent >= 100));
    return !full;
  }
  const at = typeof resetsAt === "number" ? resetsAt * (resetsAt < 1e12 ? 1000 : 1) : typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;
  if (rateLimitType === "five_hour" && Number.isFinite(at) && at - now > 5.5 * 3_600_000) return true;
  return false;
}

/**
 * A terminal banner seen after this agent was moved to another account is, until proven otherwise, the OLD account's banner redrawn
 * by the restarted CLI (same reset time, or right after the switch): it must not block the new account or park the agent again.
 */
export function isOldAccountBanner(state: FallbackState | null | undefined, activeSlot: string, resetsAt: string | null, now: number): boolean {
  if (!state || state.current.kind !== "account" || state.current.slot !== activeSlot) return false;
  const last = Date.parse(state.swaps[state.swaps.length - 1] ?? "");
  if (Number.isFinite(last) && now - last < 120_000) return true;
  const a = Date.parse(state.resetsAt ?? "");
  const b = Date.parse(resetsAt ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 120_000;
}

/** Reserve slots that can take over: usable usage and not already found blocked in this fallback. Pure part of the chain walk. */
export function walkableSlots(candidates: Array<{ slot: string; windows: UsageWindow[] | null }>, rateLimitType: string, kind: LimitKind, tried: Array<{ slot: string; until: string }>, now: number): string[] {
  const blocked = new Set(tried.filter((t) => Date.parse(t.until) > now).map((t) => t.slot));
  return candidates.filter((c) => !blocked.has(c.slot) && accountUsable(c.windows, rateLimitType, kind, now)).map((c) => c.slot);
}

/** Add the slot that just got blocked (until its reset, or one hour when unknown); expired entries are dropped. */
export function markTried(tried: Array<{ slot: string; until: string }> | undefined, slot: string | null, resetsAt: string | null, now: number): Array<{ slot: string; until: string }> {
  const live = (tried ?? []).filter((t) => Date.parse(t.until) > now && t.slot !== slot);
  if (!slot) return live;
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  return [...live, { slot, until: new Date(Number.isFinite(reset) && reset > now ? reset : now + 3_600_000).toISOString() }];
}

export interface FallbackUsage {
  /** Percent used of a Claude window right now (cached ok), or null when unknown. */
  claudeWindow(userId: string, windowId: string): Promise<{ usedPercent: number; resetsAt: string | null; /** false: the last value served while the usage API fails (never proof of an early reset). */ fresh?: boolean } | null>;
  /** The window that blocks the ACTIVE Claude account right now (full, reset in the future, latest reset wins), from cached usage; null when none or unknown. */
  claudeBlocked(userId: string): Promise<{ window: string; resetsAt: string } | null>;
}

interface AgentRow {
  id: string;
  user_id: string;
  provider: string;
  model: string | null;
  state: string;
  title: string;
  fallback_state: FallbackState | null;
  fallback_override: { mode?: FallbackOverride } | null;
  codex_account_id?: string | null;
  parent_session_id: string | null;
  fallback_last_event: string | null;
  provider_session_id: string | null;
}

const COLUMNS = "id, user_id, provider, model, state, title, fallback_state, fallback_override, fallback_last_event, provider_session_id, parent_session_id, codex_account_id";

export interface FallbackServiceOptions {
  now?: () => number;
  random?: () => number;
}

export class FallbackService {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly debounce = new Map<string, NodeJS.Timeout>();
  private readonly evaluating = new Map<string, Promise<void>>();
  private readonly restoring = new Map<string, Promise<void>>();
  /** Agents waiting for a usage limit (paused state) -> since when. Rebuilt from the database at start(). */
  private readonly waiting = new Map<string, number>();
  private readonly screen = new Map<string, string>();
  private readonly ttyEvents = new Map<string, { rateLimitType: string; kind: LimitKind; resetsAt: string | null; text: string; at: number }>();
  private stopped = false;
  private readonly now: () => number;
  private readonly random: () => number;
  usage?: FallbackUsage;
  accounts?: FallbackAccounts;
  codex?: FallbackCodex;
  destinations?: FallbackDestinations;
  codexOrigin?: FallbackCodexOrigin;
  private readonly accountTimers = new Map<string, NodeJS.Timeout>();
  private readonly accountSerial = new Map<string, Promise<void>>();
  /** One parent notice per agent per blocked window (resets when the window changes). */
  private readonly parentNotified = new Map<string, string>();

  constructor(
    private readonly pool: pg.Pool,
    private readonly host: FallbackHost,
    private readonly loadSettings: (userId: string) => Promise<UsageFallback>,
    options: FallbackServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  /** Rebuild reset timers from the database (called once at boot). */
  async start(): Promise<void> {
    const found = await this.pool.query(`SELECT ${COLUMNS} FROM agent_sessions WHERE fallback_state IS NOT NULL`);
    for (const row of found.rows as AgentRow[]) {
      if (row.fallback_state?.current.kind === "paused") this.waiting.set(row.id, row.fallback_state.waitingAt ?? this.now());
      if (row.fallback_state && !row.fallback_state.keep && (row.fallback_state.current.kind !== "account" || row.fallback_state.origin.provider === "codex")) this.schedule(row.id, row.user_id, row.fallback_state.resetsAt);
    }
    const returns = await this.pool.query("SELECT user_id, claude_account_return FROM user_settings WHERE claude_account_return IS NOT NULL");
    for (const r of returns.rows as Array<{ user_id: string; claude_account_return: AccountReturn }>) this.scheduleAccountReturn(r.user_id, r.claude_account_return.resetsAt);
  }

  stop(): void {
    this.stopped = true;
    for (const timer of [...this.timers.values(), ...this.debounce.values(), ...this.accountTimers.values()]) clearTimeout(timer);
    this.accountTimers.clear();
    this.timers.clear();
    this.debounce.clear();
  }

  /** Called for every PTY output frame of a Claude agent; debounced, reads the transcript tail only after a pause. */
  onOutput(id: string, userId: string, data?: string): void {
    if (this.stopped) return;
    // Terminal banner ("Usage limit reached · continuing automatically at ..."): the CLI may write no transcript record while it waits.
    if (data) {
      const tail = appendTail(this.screen.get(id) ?? "", data);
      this.screen.set(id, tail);
      const hit = classifyBanner(tail, this.now());
      if (hit && !this.ttyEvents.has(id)) this.ttyEvents.set(id, { rateLimitType: hit.rateLimitType, kind: hit.kind, resetsAt: hit.resetsAt, text: tail.slice(-300), at: this.now() });
    }
    if (this.debounce.has(id)) return;
    const timer = setTimeout(() => {
      this.debounce.delete(id);
      void this.evaluate(id, userId).catch((error) => log.warn("fallback.evaluate_failed", { sessionId: id, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" }));
    }, TAIL_DEBOUNCE_MS);
    timer.unref();
    this.debounce.set(id, timer);
  }

  /** Usage of a slot for judging a banner: fresh (fetched after `since`) when the API answers, otherwise not fresh. */
  private async bannerUsage(userId: string, slot: string, since: number): Promise<{ windows: UsageWindow[] | null; fresh: boolean }> {
    if (!this.accounts) return { windows: null, fresh: false };
    const windows = this.accounts.freshUsageOf ? await this.accounts.freshUsageOf(userId, slot, since).catch(() => null) : await this.accounts.usageOf(userId, slot).catch(() => null);
    return { windows, fresh: Boolean(windows && windows.length) };
  }

  evaluate(id: string, userId: string): Promise<void> {
    const running = this.evaluating.get(id);
    if (running) return running;
    const task = this.evaluateOnce(id, userId).finally(() => this.evaluating.delete(id));
    this.evaluating.set(id, task);
    return task;
  }

  private async load(id: string, userId: string): Promise<AgentRow | null> {
    const result = await this.pool.query(`SELECT ${COLUMNS} FROM agent_sessions WHERE id = $1 AND user_id = $2`, [id, userId]);
    return (result.rows[0] as AgentRow | undefined) ?? null;
  }

  /** transcript stamp seen at the last evaluation that found nothing to do (skips the DB read when nothing changed). */
  private readonly seenStamp = new Map<string, string>();
  private readonly forceNow = new Set<string>();
  private readonly wakers = new Map<string, () => void>();

  private async evaluateOnce(id: string, userId: string): Promise<void> {
    // Cheap pre-check: a stat of the transcript. No change since the last "nothing to do" means no DB read and no tail read.
    const stamp = this.host.transcriptStamp(id, userId);
    if (stamp !== null && this.seenStamp.get(id) === stamp) return;
    const row = await this.load(id, userId);
    if (!row || row.provider !== "claude" || !this.host.isLive(id, userId)) return;
    const text = this.host.readTranscript(id, userId);
    let event: ClaudeLimitEvent | null = text ? claudeLimitEvent(text) : null;
    const tty = this.ttyEvents.get(id);
    this.ttyEvents.delete(id);
    // The account whose limit this is: the one the CLI process was LAUNCHED with (it keeps its login until restarted), else the active one.
    const activeNow = this.accounts ? await this.accounts.activeSlot(userId) : null;
    const sessionSlot = (this.accounts ? this.host.launchSlot?.(id) : null) ?? activeNow;
    // No open limit in the transcript (the user or Floq prompted again since), yet the screen shows one that is recorded there: a
    // resumed CLI redraws its conversation. A new limit with the same words writes its own record, which is the event above.
    if (!event && tty && text && bannerAlreadyRecorded(this.screen.get(id) ?? tty.text, claudeLimitTexts(text))) {
      log.info("fallback.banner_ignored", { sessionId: id, rateLimitType: tty.rateLimitType, reason: "redrawn_record" });
      this.screen.delete(id);
    } else if (!event && tty) {
      const slot = sessionSlot ?? "primary";
      const when = this.now();
      // The banner is a TRIGGER to ask the usage API now, not a verdict: only usage fetched after it can say the window has room.
      const { windows, fresh } = await this.bannerUsage(userId, slot, tty.at);
      const kind = tty.kind ?? "window";
      const proofOfRoom = terminalBannerStale(windows, tty.rateLimitType, kind, tty.resetsAt, when, fresh);
      const oldAccount = isOldAccountBanner(row.fallback_state, slot, tty.resetsAt, when);
      const fullProven = fresh && !terminalBannerStale(windows, tty.rateLimitType, kind, tty.resetsAt, when, true);
      if (proofOfRoom || (oldAccount && !fullProven)) {
        log.info("fallback.banner_ignored", { sessionId: id, rateLimitType: tty.rateLimitType, usageKnown: Boolean(windows && windows.length), usageFresh: fresh, reason: proofOfRoom ? "fresh_usage_has_room" : "old_account_banner" });
        this.screen.delete(id); // the redrawn text must not match again on the next output frame
      } else {
        if (!fresh) log.info("fallback.banner_trusted", { sessionId: id, rateLimitType: tty.rateLimitType, reason: "usage_unavailable" });
        event = { uuid: `tty:${slot}:${tty.rateLimitType}:${tty.resetsAt ?? Math.floor(when / 3_600_000)}`, rateLimitType: tty.rateLimitType, resetsAt: tty.resetsAt, timestamp: new Date(when).toISOString(), text: tty.text, latest: true, kind: tty.kind, source: "terminal" };
      }
    }
    const done = () => { if (stamp !== null && event?.source !== "terminal") this.seenStamp.set(id, stamp); };
    if (!event || event.uuid === row.fallback_state?.lastEventUuid || event.uuid === row.fallback_last_event) {
      // Handled already: forget the text too, or every further output frame asks the usage API about it again (and gets rate-limited).
      if (event?.source === "terminal") this.screen.delete(id);
      return done();
    }
    const now = this.now();
    const resets = event.resetsAt ? Date.parse(event.resetsAt) : NaN;
    // A structured block with a reset time in the past is stale (an old record in the tail): nothing to do.
    if (Number.isFinite(resets) && resets <= now) return done();
    // The CLI has ended its turn when the terminal goes quiet; never cut a running tool short.
    // A terminal banner is the CLI waiting by itself (its countdown redraws, so the terminal is never quiet): no wait then.
    if (event.source !== "terminal" && this.host.quietMs(id) < QUIET_BEFORE_SWAP_MS) {
      this.onOutput(id, userId);
      return;
    }
    const settings = await this.loadSettings(userId);
    if (!settings.enabled) return done();

    const state = row.fallback_state;
    const override = row.fallback_override?.mode ?? "default";
    const family = limitFamily(event.rateLimitType);
    const ineffective = new Set(state?.ineffective ?? []);
    // (Provider steps cannot report a Claude window again; Codex can only on a claude.ai window, hence the guard below.)
    // The very same window blocked again right after a model step: that step does not help for this window.
    if (state?.current.kind === "model" && state.scope.window === event.rateLimitType && state.swaps.length > 0 && now - Date.parse(state.swaps[state.swaps.length - 1]!) < 10 * 60_000) {
      ineffective.add("model@" + event.rateLimitType);
    }
    // Account steps are walked slot by slot (tried), not switched off: only Codex is marked ineffective as a whole.
    if (state?.current.kind === "codex" && state.scope.window === event.rateLimitType && state.swaps.length > 0 && now - Date.parse(state.swaps[state.swaps.length - 1]!) < 10 * 60_000) {
      ineffective.add(state.current.kind + "@" + event.rateLimitType);
    }
    const base: FallbackState = {
      origin: state?.origin ?? { provider: "claude", model: row.model },
      // The account that reported the limit is the one found blocked (not the active one, when this process still runs on an older login).
      tried: markTried(state?.tried, sessionSlot, event.resetsAt, now),
      current: state?.current ?? { kind: "paused" },
      scope: { window: event.rateLimitType, family, ...(sessionSlot ? { slot: sessionSlot } : {}) },
      resetsAt: event.resetsAt,
      since: state?.since ?? new Date(now).toISOString(),
      swaps: (state?.swaps ?? []).filter((at) => now - Date.parse(at) < 3_600_000),
      ineffective: [...ineffective],
      lastEventUuid: event.uuid,
      ...(state?.lowered ? { lowered: state.lowered } : {}),
      ...(state?.handoffs?.length ? { handoffs: state.handoffs } : {}),
    };
    if (state?.origin.provider === "codex") {
      // A Codex agent running on Claude as a fallback: only the rest of ITS chain applies (never the Claude chain).
      done();
      this.screen.delete(id);
      await this.codexOriginBlocked(row, userId, event, settings, override, { ...base, scope: state.scope, resetsAt: state.resetsAt, ineffective: [...new Set([...base.ineffective, "claude@codex"])] });
      return;
    }
    const accountStep = settings.steps.find((st) => st.kind === "account" && st.enabled);
    // This process still runs on an older login (the global account switch happened after it was launched): its limit is that
    // account's, not the active one's. The active account was never tried by it: restart it there instead of parking it.
    if (this.accounts && activeNow && sessionSlot && sessionSlot !== activeNow && override !== "pause") {
      const activeWindows = await this.accounts.usageOf(userId, activeNow).catch(() => null);
      const activeTried = (base.tried ?? []).some((t) => t.slot === activeNow && Date.parse(t.until) > now);
      if (!activeTried && accountUsable(activeWindows, event.rateLimitType, event.kind ?? "window", now)) {
        done();
        this.screen.delete(id);
        log.info("fallback.moved_to_active", { sessionId: id, from: sessionSlot, to: activeNow, window: event.rateLimitType, reason: "launched_on_other_account" });
        await this.applyAccount(row, userId, event, base, null, true);
        return;
      }
    }
    // An account switch made after this record was written already covers it: just restart this agent on the new login.
    const since = this.accounts ? await this.accounts.activeSince(userId) : null;
    if (this.accounts && since !== null && event.timestamp && Date.parse(event.timestamp) < since) {
      done();
      if (!accountStep || override !== "default") return;
      await this.applyAccount(row, userId, event, base, null, true);
      return;
    }
    let usable: string[] = [];
    // Whether the account step had any other account at all (on by default: with a single login it simply does not apply).
    let hadReserves = false;
    if (this.accounts && accountStep && accountStep.kind === "account" && override === "default") {
      const candidates: Array<{ slot: string; windows: UsageWindow[] | null }> = [];
      for (const reserve of await this.accounts.reserveSlots(userId, accountStep.slots)) candidates.push({ slot: reserve.slot, windows: await this.accounts.usageOf(userId, reserve.slot) });
      hadReserves = candidates.length > 0;
      usable = walkableSlots(candidates, event.rateLimitType, event.kind ?? "window", base.tried ?? [], now);
    }
    let codexModel: string | null = null;
    const codexStep = settings.steps.find((st) => st.kind === "codex" && st.enabled);
    if (this.codex && codexStep && codexStep.kind === "codex" && override === "default" && (await this.codex.usable(userId))) {
      codexModel = codexStep.model === "auto" ? await this.codex.defaultModel(userId) : codexStep.model;
    }
    const providers = override === "default" ? await this.readyProviders(userId, settings.steps) : {};
    const planNow = () => planFallback({ settings, override, event, model: row.model, state: base, now, accounts: usable, codex: codexModel, providers });
    let plan = planNow();
    done();
    this.screen.delete(id);
    // A destination that does not start is marked ineffective by applyProvider: go on with the next step, as the Codex chain does.
    while (plan.action === "codex" || plan.action === "opencode" || plan.action === "antigravity") {
      const failed = plan.action;
      try {
        await this.applyProvider(row, userId, event, base, plan.action, plan.model);
        return;
      } catch (error) {
        base.ineffective = [...new Set([...base.ineffective, failed + "@" + event.rateLimitType])];
        plan = planNow();
        // Nothing else to try: applyProvider left the agent paused with its reset timer.
        if (plan.action === "park") throw error;
        await this.host.resume(userId, id);
        log.info("fallback.next_step", { sessionId: id, failed, next: plan.action });
      }
    }
    if (plan.action === "account") {
      await this.applyAccount(row, userId, event, base, plan.slot, false);
      return;
    }
    if (plan.action === "model") {
      const next: FallbackState = { ...base, current: { kind: "model", model: plan.model }, lowered: plan.model, swaps: [...base.swaps, new Date(now).toISOString()] };
      await this.pool.query("UPDATE agent_sessions SET model = $3, fallback_state = $4, fallback_last_event = $5 WHERE id = $1 AND user_id = $2", [id, userId, plan.model, JSON.stringify(next), event.uuid]);
      this.host.queueNotice(id, `[Floq] ${windowName(event.rateLimitType)} limit reached${resetNote(event.resetsAt)}. You are now on ${modelLabel(plan.model)}. Continue the task you were working on.`);
      log.info("fallback.model", { sessionId: id, window: event.rateLimitType, to: plan.model });
      // The swap-back timer first: a restart that fails must not leave the swapped row without one.
      this.schedule(id, userId, event.resetsAt);
      this.tellParent(row, userId, event, `now on ${modelLabel(plan.model)} (was ${modelLabel(base.origin.model)}), switching back at the reset`);
      try {
        await this.host.restart(userId, id);
      } catch (error) {
        this.host.dropNotice(id);
        // The record is marked handled, so only the reset timer (already set) retries: say so in the log.
        log.warn("fallback.restart_failed", { sessionId: id, step: "model", error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
        throw error;
      }
      return;
    }
    // "No step" while an account or Codex step IS enabled means they exist but had no room: word the badge accordingly.
    const stepsOn = override === "default" && settings.steps.some((st) => st.enabled && ((st.kind === "account" && hadReserves) || st.kind === "codex" || st.kind === "opencode" || st.kind === "antigravity"));
    const parkReason = plan.reason === "no_step" && stepsOn ? "steps_unavailable" : plan.reason;
    // Waiting for the limit: the agent is NOT slept. Its process stays up and idle in its terminal; Floq types "proceed" at the reset
    // (restoreOnce). The normal idle timeout may still put it to sleep meanwhile; the reset then resumes it first. The state, with the
    // reset time, is persisted in the row and re-armed by start().
    const waitingAt = state?.current.kind === "paused" && state.waitingAt ? state.waitingAt : now;
    // The badge names the account the agent is waiting on (the one that reported the limit), so it can be told apart from the active one.
    const waitLabel = this.accounts && sessionSlot ? (await this.accounts.list(userId).catch(() => [])).find((a) => a.slot === sessionSlot)?.label : undefined;
    const parked: FallbackState = { ...base, current: { kind: "paused", ...(sessionSlot && waitLabel ? { slot: sessionSlot, label: waitLabel } : {}) }, parkReason, waitingAt, parkedAt: now };
    await this.pool.query("UPDATE agent_sessions SET fallback_state = $3, fallback_last_event = $4 WHERE id = $1 AND user_id = $2", [id, userId, JSON.stringify(parked), event.uuid]);
    this.waiting.set(id, waitingAt);
    this.tellParent(row, userId, event, `waiting for the limit; Floq will send '${PROCEED_TEXT}' at ${resetClock(event.resetsAt)}`);
    log.info("fallback.park", { sessionId: id, window: event.rateLimitType, reason: plan.reason, slot: sessionSlot, activeSlot: activeNow });
    this.schedule(id, userId, event.resetsAt);
  }

  /** Since when (ms) this agent waits for a usage limit, or null. The manager measures its idle timeout from here (the CLI's countdown keeps redrawing the terminal). */
  waitingSince(id: string): number | null {
    return this.waiting.get(id) ?? null;
  }

  /** One short notice to the parent per agent and window, so an orchestrator is not left waiting silently. */
  private tellParent(row: AgentRow, userId: string, event: ClaudeLimitEvent, what: string): void {
    if (!row.parent_session_id) return;
    const key = event.rateLimitType + "@" + (event.resetsAt ?? "");
    if (this.parentNotified.get(row.id) === key) return;
    this.parentNotified.set(row.id, key);
    void this.host.notifyParent(userId, row.parent_session_id, `[Floq] Your subagent ${row.title} (${row.id}) hit a Claude usage limit: ${what}.`).catch(() => undefined);
  }

  private async readyProviders(userId: string, steps: ReadonlyArray<{ kind: string; enabled: boolean; model?: string }>): Promise<Partial<Record<ProviderStepKind, { model: string | null }>>> {
    const ready: Partial<Record<ProviderStepKind, { model: string | null }>> = {};
    for (const step of steps) {
      if (!step.enabled || (step.kind !== "opencode" && step.kind !== "antigravity") || !this.destinations) continue;
      const found = await this.destinations.ready(userId, step.kind, step.model ?? "auto").catch(() => null);
      if (found) ready[step.kind] = found;
    }
    return ready;
  }

  /** A Codex-origin agent hit a Claude limit: try the OpenCode/Antigravity steps of the Codex chain, else wait for Codex. */
  private async codexOriginBlocked(row: AgentRow, userId: string, event: ClaudeLimitEvent, settings: UsageFallback, override: FallbackOverride, base: FallbackState): Promise<void> {
    const steps = codexChainOf(settings).filter((st): st is Extract<CodexStep, { kind: ProviderStepKind }> => st.kind === "opencode" || st.kind === "antigravity");
    const providers = override === "default" ? await this.readyProviders(userId, steps) : {};
    const plan = planFallback({ settings: { ...settings, steps }, override, event, model: row.model, state: base, now: this.now(), providers });
    if (plan.action === "opencode" || plan.action === "antigravity") {
      await this.applyProvider(row, userId, event, base, plan.action, plan.model);
      return;
    }
    await this.pool.query("UPDATE agent_sessions SET fallback_state = $3, fallback_last_event = $4 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(base), event.uuid]);
    log.info("fallback.codex_origin_waiting", { sessionId: row.id, window: event.rateLimitType });
    this.tellParent(row, userId, event, "no other destination is available; it returns to Codex when that has room");
  }

  /**
   * Provider step: a new conversation in the SAME agent (row, UUID, node, wires). The deterministic handoff file is the first
   * message; a later swap to Codex in the same agent resumes the earlier Codex conversation and delivers the handoff as a notice.
   */
  private async applyProvider(row: AgentRow, userId: string, event: ClaudeLimitEvent, base: FallbackState, provider: "codex" | ProviderStepKind, model: string | null): Promise<void> {
    const now = this.now();
    const codexOrigin = base.origin.provider === "codex";
    const path = await this.host.buildHandoff({ userId, id: row.id, direction: `to-${provider}`, from: "claude", back: false, n: (base.handoffs?.length ?? 0) + 1, reason: { window: event.rateLimitType, resetsAt: event.resetsAt }, previousHandoff: base.handoffs?.at(-1) ?? null });
    const next: FallbackState = {
      ...base,
      current: { kind: provider, ...(model ? { model } : {}) },
      // OpenCode/Antigravity overwrite the shared conversation column: keep the Codex id to put back later.
      ...(provider !== "codex" && !codexOrigin ? { stashedConversationId: row.provider_session_id } : {}),
      handoffs: [...(base.handoffs ?? []), path],
      swaps: [...base.swaps, new Date(now).toISOString()],
    };
    await this.pool.query("UPDATE agent_sessions SET fallback_state = $3, fallback_last_event = $4 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(next), event.uuid]);
    log.info(provider === "codex" ? "fallback.codex" : "fallback.provider", { sessionId: row.id, window: event.rateLimitType, to: provider, model });
    // A Codex origin keeps its own (Codex reset) timer.
    if (!codexOrigin) this.schedule(row.id, userId, event.resetsAt);
    const to: ProviderSwitch = provider === "codex"
      ? { provider, model, ...(row.provider_session_id ? { notice: codexResumeNotice(path) } : { prompt: codexHandoffPrompt(path) }) }
      : { provider, model, prompt: handoffPrompt(path, "Claude"), conversation: null };
    try {
      await this.host.switchProvider(userId, row.id, to);
    } catch (error) {
      // The agent is still a Claude agent that cannot run: never try this destination for this window again, and wait.
      log.warn("fallback.provider_switch_failed", { sessionId: row.id, to: provider, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
      const failed: FallbackState = { ...next, current: codexOrigin ? base.current : { kind: "paused" }, ineffective: [...new Set([...next.ineffective, provider + "@" + event.rateLimitType])] };
      await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(failed)]).catch(() => undefined);
      if (codexOrigin) await this.host.resume(userId, row.id).catch(() => undefined);
      throw error;
    }
    this.tellParent(row, userId, event, `continuing on ${providerName(provider)} (a new conversation from a handoff file), returning to ${providerName(base.origin.provider)} at the reset`);
  }

  private withAccountLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.accountSerial.get(userId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tail = next.then(() => undefined, () => undefined);
    this.accountSerial.set(userId, tail);
    void tail.then(() => { if (this.accountSerial.get(userId) === tail) this.accountSerial.delete(userId); });
    return next;
  }

  /**
   * Account step: switch the user's active Claude login (user-wide, idempotent) and restart this agent so it runs on it.
   * `alreadySwitched`: the login was switched after this block was written, so only this agent needs a restart.
   */
  private async applyAccount(row: AgentRow, userId: string, event: ClaudeLimitEvent, base: FallbackState, slot: string | null, alreadySwitched: boolean): Promise<void> {
    const accounts = this.accounts!;
    const { active, labelOf, blockedSlot, didSwitch, from } = await this.withAccountLock(userId, async () => {
      const now = this.now();
      const switched = slot && !alreadySwitched ? await accounts.switchTo(userId, slot, "fallback") : null;
      const didSwitch = !alreadySwitched && Boolean(switched?.changed);
      const from = switched ? switched.from : await accounts.activeSlot(userId);
      const active = switched ? switched.to : slot ?? from;
      const labels = await accounts.list(userId);
      const labelOf = (s: string) => labels.find((a) => a.slot === s)?.label ?? "another account";
      const ret = didSwitch ? null : await this.accountReturn(userId);
      const originSlot = base.origin.slot ?? (didSwitch ? from : ret?.slot);
      const next: FallbackState = {
        ...base,
        origin: { ...base.origin, ...(originSlot ? { slot: originSlot } : {}) },
        current: { kind: "account", slot: active, label: labelOf(active) },
        swaps: [...base.swaps, new Date(now).toISOString()],
      };
      // A switch made by hand (or already reverted) has no way back, so nothing would ever clear a badge: only restart the agent then
      // (and drop a waiting state: the agent is no longer waiting for anything).
      const hasWayBack = didSwitch || ret !== null;
      this.unpark(row.id);
      if (hasWayBack) await this.pool.query("UPDATE agent_sessions SET fallback_state = $3, fallback_last_event = $4 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(next), event.uuid]);
      else if (row.fallback_state?.current.kind === "paused") await this.pool.query("UPDATE agent_sessions SET fallback_state = NULL, fallback_last_event = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, event.uuid]);
      else await this.pool.query("UPDATE agent_sessions SET fallback_last_event = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, event.uuid]);
      if (didSwitch && originSlot) await this.recordAccountSwitch(userId, active, { slot: originSlot, window: event.rateLimitType, resetsAt: event.resetsAt });
      const blockedSlot = base.scope.slot && base.scope.slot !== active ? base.scope.slot : originSlot ?? from;
      return { active, labelOf, blockedSlot, didSwitch, from };
    });
    this.host.queueNotice(row.id, `[Floq] The Claude usage limit on ${labelOf(blockedSlot)} was reached${resetNote(event.resetsAt)}. You are now on ${labelOf(active)}. Continue the task you were working on.`);
    log.info("fallback.account", { sessionId: row.id, window: event.rateLimitType, to: active, switched: didSwitch, fromAccountId: from, accountId: active });
    if (didSwitch) log.info("fallback.claude_account_switched", { sessionId: row.id, fromAccountId: from, accountId: active, window: event.rateLimitType });
    if (didSwitch) this.tellParent(row, userId, event, `now on your ${labelOf(active)} Claude account`);
    try {
      await this.host.restart(userId, row.id);
    } catch (error) {
      this.host.dropNotice(row.id);
      log.warn("fallback.restart_failed", { sessionId: row.id, step: "account", error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
      throw error;
    }
    // A global switch: agents waiting for the OLD account's limit can run on the new one now.
    if (didSwitch && slot) void this.moveWaitingToActive(userId, "account_switched").catch(() => undefined);
  }

  /** Drop the in-memory waiting marks of an agent (timer and idle-clock): it is no longer waiting for a limit. */
  private unpark(id: string): void {
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer); this.timers.delete(id); }
    this.waiting.delete(id);
  }

  private readonly moving = new Set<string>();
  /** Last "proceed" reason per agent ("early:" or "clock:" + slot@reset): at most one of each per reset and account. */
  private readonly proceeded = new Map<string, string>();

  /**
   * After the active account changed (fallback switch, swap-back, or by hand): every agent waiting for the limit of ANOTHER account
   * is restarted on the active one right away, unless the active one is known full or was already found blocked by that agent.
   */
  async moveWaitingToActive(userId: string, reason: string): Promise<number> {
    if (!this.accounts || this.stopped) return 0;
    const active = await this.accounts.activeSlot(userId);
    const found = await this.pool.query(`SELECT ${COLUMNS} FROM agent_sessions WHERE user_id = $1 AND provider = 'claude' AND fallback_state->'current'->>'kind' = 'paused'`, [userId]);
    let moved = 0;
    for (const row of found.rows as AgentRow[]) {
      if (await this.moveToActive(row, userId, active, reason).catch((error) => { log.warn("fallback.move_failed", { sessionId: row.id, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" }); return false; })) moved++;
    }
    return moved;
  }

  /** Restart one waiting agent on the active account (strict resume, with a continue notice). True when it was moved. */
  private async moveToActive(row: AgentRow, userId: string, active: string, reason: string): Promise<boolean> {
    const state = row.fallback_state;
    if (!this.accounts || !state || state.current.kind !== "paused" || state.keep || row.provider !== "claude") return false;
    const blocked = state.scope.slot;
    if (!blocked || blocked === active || this.moving.has(row.id)) return false;
    if ((row.fallback_override?.mode ?? "default") === "pause" || state.parkReason === "pause_override") return false;
    const now = this.now();
    if ((state.tried ?? []).some((t) => t.slot === active && Date.parse(t.until) > now)) return false;
    const windows = await this.accounts.usageOf(userId, active).catch(() => null);
    if (!accountUsable(windows, state.scope.window, "window", now)) return false;
    this.moving.add(row.id);
    try {
      const labels = await this.accounts.list(userId);
      const labelOf = (s: string) => labels.find((a) => a.slot === s)?.label ?? "another account";
      const hasWayBack = (await this.accountReturn(userId)) !== null;
      const next: FallbackState | null = hasWayBack
        ? { ...state, current: { kind: "account", slot: active, label: labelOf(active) }, swaps: [...state.swaps.filter((at) => now - Date.parse(at) < 3_600_000), new Date(now).toISOString()], parkReason: undefined, waitingAt: undefined, parkedAt: undefined }
        : null;
      this.unpark(row.id);
      await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, next ? JSON.stringify(next) : null]);
      log.info("fallback.moved_to_active", { sessionId: row.id, from: blocked, to: active, window: state.scope.window, reason });
      this.host.queueNotice(row.id, `[Floq] The Claude usage limit on ${labelOf(blocked)} was reached${resetNote(state.resetsAt)}. You are now on ${labelOf(active)}. Continue the task you were working on.`);
      try {
        if (this.host.isLive(row.id, userId)) await this.host.restart(userId, row.id);
        else await this.host.resume(userId, row.id);
      } catch (error) {
        this.host.dropNotice(row.id);
        // Put the waiting state back so the reset timer still resumes it.
        await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(state)]).catch(() => undefined);
        this.waiting.set(row.id, state.waitingAt ?? now);
        this.schedule(row.id, userId, state.resetsAt);
        throw error;
      }
      return true;
    } finally {
      this.moving.delete(row.id);
    }
  }

  /**
   * Remember the way back after an account switch. A chained switch (A to B to C) keeps the FIRST origin (A) and its window;
   * switching back to the recorded origin ends the fallback (record and timer removed).
   */
  private async recordAccountSwitch(userId: string, newActive: string, record: AccountReturn): Promise<void> {
    const existing = await this.accountReturn(userId);
    if (existing && existing.slot === newActive) {
      await this.pool.query("UPDATE user_settings SET claude_account_return = NULL WHERE user_id = $1", [userId]);
      const timer = this.accountTimers.get(userId);
      if (timer) { clearTimeout(timer); this.accountTimers.delete(userId); }
      await this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE user_id = $1 AND fallback_state->'current'->>'kind' = 'account' AND COALESCE(fallback_state->'origin'->>'provider', 'claude') = 'claude'", [userId]);
      return;
    }
    if (existing) return; // keep the original slot, window and timer
    const inserted = await this.pool.query(
      "UPDATE user_settings SET claude_account_return = $2 WHERE user_id = $1 AND claude_account_return IS NULL",
      [userId, JSON.stringify(record)],
    );
    if (inserted.rowCount) this.scheduleAccountReturn(userId, record.resetsAt);
  }

  /** The user changed or removed accounts by hand (activate, disconnect): the automatic way back and the account badges no longer apply. */
  async accountChangedByUser(userId: string): Promise<void> {
    const timer = this.accountTimers.get(userId);
    if (timer) { clearTimeout(timer); this.accountTimers.delete(userId); }
    await this.pool.query("UPDATE user_settings SET claude_account_return = NULL WHERE user_id = $1", [userId]);
    await this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE user_id = $1 AND fallback_state->'current'->>'kind' = 'account' AND COALESCE(fallback_state->'origin'->>'provider', 'claude') = 'claude'", [userId]);
    void this.moveWaitingToActive(userId, "account_changed_by_user").catch(() => undefined);
  }

  /** User-level swap-back timer for an account switch (one per user). */
  scheduleAccountReturn(userId: string, resetsAt: string | null): void {
    if (this.stopped) return;
    const old = this.accountTimers.get(userId);
    if (old) clearTimeout(old);
    const at = resetsAt ? Date.parse(resetsAt) : NaN;
    const delay = Number.isFinite(at) ? Math.max(1_000, at - this.now() + RESET_GRACE_MS + (this.random() * 2 - 1) * RESET_JITTER_MS) : 15 * 60_000;
    this.armAccount(userId, delay, 0);
  }

  private armAccount(userId: string, delay: number, attempt: number): void {
    const timer = setTimeout(() => {
      this.accountTimers.delete(userId);
      void this.onAccountReset(userId, attempt).catch((error) => {
        log.warn("fallback.account_restore_failed", { userId, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
        this.armAccount(userId, 5 * 60_000, attempt + 1);
      });
    }, Math.min(delay, 2 ** 31 - 1));
    timer.unref();
    const old = this.accountTimers.get(userId);
    if (old) clearTimeout(old);
    this.accountTimers.set(userId, timer);
  }

  private async accountReturn(userId: string): Promise<AccountReturn | null> {
    const found = await this.pool.query("SELECT claude_account_return FROM user_settings WHERE user_id = $1", [userId]);
    return (found.rows[0]?.claude_account_return as AccountReturn | null | undefined) ?? null;
  }

  private async onAccountReset(userId: string, attempt: number): Promise<void> {
    const record = await this.accountReturn(userId);
    if (!record || !this.accounts) return;
    const windows = await this.accounts.usageOf(userId, record.slot).catch(() => null);
    const window = windows?.find((w) => w.id === record.window);
    if (window && window.usedPercent >= 100 && (!window.resetsAt || Date.parse(window.resetsAt) > this.now())) {
      this.armAccount(userId, RETRY_STILL_BLOCKED_MS[attempt] ?? 30 * 60_000, attempt + 1);
      return;
    }
    if (!windows && attempt === 0) { this.armAccount(userId, UNKNOWN_RETRY_MS, 1); return; }
    await this.restoreAccount(userId, { force: false });
  }

  /** Put the original Claude login back (user-wide). Running agents are not restarted: they were not blocked. */
  async restoreAccount(userId: string, options: { force: boolean }): Promise<boolean> {
    return this.withAccountLock(userId, async () => {
      const record = await this.accountReturn(userId);
      const timer = this.accountTimers.get(userId);
      if (timer) { clearTimeout(timer); this.accountTimers.delete(userId); }
      if (record && this.accounts) {
        if (!options.force) {
          const kept = await this.pool.query("SELECT 1 FROM agent_sessions WHERE user_id = $1 AND fallback_state->'current'->>'kind' = 'account' AND fallback_state->>'keep' = 'true' AND COALESCE(fallback_state->'origin'->>'provider', 'claude') = 'claude' LIMIT 1", [userId]);
          if (!(await this.loadSettings(userId)).swapBack || kept.rows.length) {
            // Not now (swap-back off, or an agent chose Keep): look again later instead of leaving the record without a timer.
            this.armAccount(userId, ACCOUNT_RECHECK_MS, 1);
            return false;
          }
        }
        await this.accounts.switchTo(userId, record.slot, "swap_back");
        await this.pool.query("UPDATE user_settings SET claude_account_return = NULL WHERE user_id = $1", [userId]);
      }
      await this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE user_id = $1 AND fallback_state->'current'->>'kind' = 'account' AND COALESCE(fallback_state->'origin'->>'provider', 'claude') = 'claude'", [userId]);
      // Agents waiting for the limit of the account just left (it may reset much later than this one) run on the restored one now.
      if (record && this.accounts) void this.moveWaitingToActive(userId, "account_restored").catch(() => undefined);
      return true;
    });
  }

  /** Timer at resetsAt + 90 s +- 30 s jitter (one per agent). No reset time: re-check in 15 minutes. */
  schedule(id: string, userId: string, resetsAt: string | null): void {
    if (this.stopped) return;
    const old = this.timers.get(id);
    if (old) clearTimeout(old);
    const at = resetsAt ? Date.parse(resetsAt) : NaN;
    const jitter = (this.random() * 2 - 1) * RESET_JITTER_MS;
    const delay = Number.isFinite(at) ? Math.max(1_000, at - this.now() + RESET_GRACE_MS + jitter) : 15 * 60_000;
    this.arm(id, userId, Math.min(delay, EARLY_CHECK_MS), 0);
  }

  private arm(id: string, userId: string, delay: number, attempt: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.onReset(id, userId, attempt).catch((error) => {
        log.warn("fallback.restore_failed", { sessionId: id, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
        this.arm(id, userId, 5 * 60_000, attempt + 1); // never leave a swapped or parked agent without a timer
      });
    }, Math.min(delay, 2 ** 31 - 1));
    timer.unref();
    const old = this.timers.get(id);
    if (old) clearTimeout(old); // never two live timers for one agent (a failed restore re-arms)
    this.timers.set(id, timer);
  }

  private async onReset(id: string, userId: string, attempt: number): Promise<void> {
    const row = await this.load(id, userId);
    const state = row?.fallback_state;
    if (!row || !state || state.keep) return;
    if (state.origin.provider === "codex") return this.onCodexReset(row, userId, state, attempt);
    const active = this.accounts ? await this.accounts.activeSlot(userId) : null;
    // Waiting for ANOTHER account's limit while the active one has room: run there now instead of waiting for that reset.
    if (state.current.kind === "paused" && active && state.scope.slot && state.scope.slot !== active) {
      if (await this.moveToActive(row, userId, active, "reset_check")) return;
    }
    // The account that was blocked (the one this agent runs on) decides the reset, not necessarily the active one.
    const checkSlot = state.scope.slot ?? active;
    const now = this.now();
    // Only usage fetched after this agent was parked can prove the limit was lifted: an earlier value is what it ran into.
    const since = Math.max(now - 60_000, state.parkedAt ?? 0);
    const freshWindows = this.accounts?.freshUsageOf && checkSlot ? await this.accounts.freshUsageOf(userId, checkSlot, since).catch(() => null) : null;
    const resetAt = state.resetsAt ? Date.parse(state.resetsAt) : NaN;
    const untilReset = Number.isFinite(resetAt) ? resetAt + RESET_GRACE_MS - now : NaN;
    const key = (checkSlot ?? "") + "@" + (state.resetsAt ?? "");
    if (untilReset > 1_000) {
      // Before the reported reset: only FRESH usage of the account this agent is on may say "cleared early". A cached value (the last
      // one served while the usage API is rate-limited) is exactly what showed 30 % on an exhausted account and typed "proceed" again and again.
      let room: boolean | null = null;
      if (freshWindows && freshWindows.length) room = accountUsable(freshWindows, state.scope.window, "window", now) && !freshWindows.some((w) => w.id === state.scope.window && w.usedPercent >= NEAR_FULL_PERCENT);
      else if (!this.accounts) {
        const u = await this.usage?.claudeWindow(userId, state.scope.window).catch(() => null);
        if (u && u.fresh !== false) room = !(u.usedPercent >= 100 && (!u.resetsAt || Date.parse(u.resetsAt) > now));
      }
      // One early resume per reset and account: a limit that comes straight back waits for the clock instead of a second "proceed".
      if (!room || this.proceeded.get(id) === "early:" + key) {
        if (room) log.info("fallback.proceed_skipped", { sessionId: id, slot: checkSlot, resetsAt: state.resetsAt, why: "early_already_sent" });
        this.arm(id, userId, Math.min(EARLY_CHECK_MS, untilReset), attempt);
        return;
      }
      log.info("fallback.early_reset", { sessionId: id, window: state.scope.window, slot: checkSlot });
      this.proceeded.set(id, "early:" + key);
      await this.restore(id, userId, { force: false });
      return;
    }
    const freshWindow = freshWindows?.length ? freshWindows.find((x) => x.id === state.scope.window) ?? null : null;
    const cached = checkSlot && this.accounts ? await this.accounts.usageOf(userId, checkSlot).catch(() => null) : null;
    const w = freshWindow ?? (cached ? cached.find((x) => x.id === state.scope.window) ?? null : await this.usage?.claudeWindow(userId, state.scope.window).catch(() => null));
    // Known and still full: stay on the fallback and look again later.
    if (w && w.usedPercent >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > now)) {
      const next = RETRY_STILL_BLOCKED_MS[attempt];
      this.arm(id, userId, next ?? (w.resetsAt ? Date.parse(w.resetsAt) - now + RESET_GRACE_MS : 30 * 60_000), attempt + 1);
      return;
    }
    // Unknown (usage API failing, other window id) is not "reset": look once more after a short delay before trusting the clock.
    if (!w && attempt === 0) {
      this.arm(id, userId, UNKNOWN_RETRY_MS, 1);
      return;
    }
    if (this.proceeded.get(id) === "clock:" + key && !(freshWindow && freshWindow.usedPercent < NEAR_FULL_PERCENT)) {
      // Already resumed once at this reset and limited again with the same reset time: only fresh usage with room sends another one.
      log.info("fallback.proceed_skipped", { sessionId: id, slot: checkSlot, resetsAt: state.resetsAt, why: "clock_already_sent" });
      this.arm(id, userId, 15 * 60_000, attempt + 1);
      return;
    }
    this.proceeded.set(id, "clock:" + key);
    await this.restore(id, userId, { force: false });
  }

  /** A Codex origin returns only after its reset, and only on fresh usage showing room on the origin login. */
  private async onCodexReset(row: AgentRow, userId: string, state: FallbackState, attempt: number): Promise<void> {
    const resetAt = state.resetsAt ? Date.parse(state.resetsAt) : NaN;
    const untilReset = Number.isFinite(resetAt) ? resetAt + RESET_GRACE_MS - this.now() : 0;
    if (untilReset > 1_000) { this.arm(row.id, userId, untilReset, attempt); return; }
    if (!(await this.codexOriginHasRoom(userId, state))) {
      this.arm(row.id, userId, RETRY_STILL_BLOCKED_MS[attempt] ?? 30 * 60_000, attempt + 1);
      return;
    }
    await this.restore(row.id, userId, { force: false });
  }

  private async codexOriginHasRoom(userId: string, state: FallbackState): Promise<boolean> {
    return (await this.codexOrigin?.hasRoom(userId, state.origin.codexAccountId ?? "primary").catch(() => false)) ?? false;
  }

  /** The Codex chain records its swap here, so this service owns the badge state and the swap-back timer for it too. */
  async recordSwap(id: string, userId: string, state: FallbackState | null): Promise<void> {
    await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [id, userId, state ? JSON.stringify(state) : null]);
    if (state && state.origin.provider !== "codex") return; // a Claude origin keeps the timer of its Claude reset
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer); this.timers.delete(id); }
    if (state && !state.keep) this.arm(id, userId, this.codexDelay(state.resetsAt), 0);
  }

  private codexDelay(resetsAt: string | null): number {
    const at = resetsAt ? Date.parse(resetsAt) : NaN;
    return Number.isFinite(at) ? Math.max(1_000, at - this.now() + RESET_GRACE_MS + (this.random() * 2 - 1) * RESET_JITTER_MS) : 15 * 60_000;
  }

  /** Wait for the agent's turn to end (never interrupt it). False when the wait was abandoned or `still` says the fallback changed. */
  private async waitIdle(id: string, userId: string, options: { force: boolean }, still: (row: AgentRow) => boolean): Promise<boolean> {
    const started = this.now();
    while (!options.force && !this.forceNow.has(id) && this.host.isLive(id, userId) && !(this.host.isIdle(id, userId) && this.host.quietMs(id) >= IDLE_QUIET_MS)) {
      if (this.stopped || this.now() - started > IDLE_GIVE_UP_MS) return false;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, IDLE_POLL_MS);
        t.unref();
        this.wakers.set(id, () => { clearTimeout(t); resolve(); });
      });
      this.wakers.delete(id);
      const again = await this.load(id, userId);
      if (!again?.fallback_state || again.fallback_state.keep || !still(again)) return false;
    }
    return true;
  }

  private canAutoSwapNow(id: string, userId: string, options: { force: boolean }): boolean {
    if (options.force || this.forceNow.has(id)) return true;
    if (!this.host.isLive(id, userId)) return true;
    return this.host.isIdle(id, userId) && this.host.quietMs(id) >= IDLE_QUIET_MS;
  }

  /** Move a Codex-origin agent back to its origin login, model and conversation. */
  private async restoreCodexOrigin(row: AgentRow, userId: string, state: FallbackState, options: { force: boolean }): Promise<void> {
    const id = row.id;
    const clear = () => this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE id = $1 AND user_id = $2", [id, userId]);
    const kind = state.current.kind;
    const crossed = kind !== "account" && kind !== "model";
    // User intent wins: a provider, login or model chosen by hand cancels the way back.
    const changed = (r: AgentRow) => (crossed ? r.provider !== kind : r.provider !== "codex"
      || (kind === "account" && (r.codex_account_id ?? "primary") !== state.current.slot)
      || (kind === "model" && r.model !== state.current.model));
    if (changed(row)) { await clear(); return; }
    const login = state.origin.codexAccountId ?? "primary";
    const notice = `[Floq] Back on ${kind === "model" && state.origin.model ? state.origin.model : "Codex"} (limit reset).`;
    // The same conversation when only the login or model changed; the one left behind when the provider changed.
    const conversation = (r: AgentRow) => (crossed ? state.origin.conversationId ?? null : r.provider_session_id);
    if (!this.host.isLive(id, userId)) {
      await this.pool.query(
        "UPDATE agent_sessions SET provider = 'codex', model = $3, codex_account_id = $4, provider_session_id = $5, fallback_state = NULL WHERE id = $1 AND user_id = $2 AND provider = $6",
        [id, userId, state.origin.model, login === "primary" ? null : login, conversation(row), row.provider],
      );
      const last = state.handoffs?.at(-1);
      this.host.queueNotice(id, crossed && last ? backNotice(last, "Codex", providerName(kind)) : notice);
      return;
    }
    if (!(await this.waitIdle(id, userId, options, (r) => !changed(r)))) return;
    const latest = await this.load(id, userId);
    if (!latest?.fallback_state || changed(latest)) return;
    const to: ProviderSwitch = { provider: "codex", model: state.origin.model, codexAccountId: login, conversation: conversation(latest), notice };
    if (crossed) {
      const from = kind as FallbackProvider;
      const path = await this.host.buildHandoff({ userId, id, direction: "to-codex", from, back: true, n: (state.handoffs?.length ?? 0) + 1, reason: null, previousHandoff: state.handoffs?.at(-1) ?? null });
      if (to.conversation) to.notice = backNotice(path, "Codex", providerName(from));
      else { delete to.notice; to.prompt = handoffPrompt(path, providerName(from)); }
    }
    if (!this.canAutoSwapNow(id, userId, options)) {
      this.arm(id, userId, IDLE_POLL_MS, 0);
      return;
    }
    try {
      await this.host.switchProvider(userId, id, to, { guardIdle: !options.force && !this.forceNow.has(id) });
    } catch (error) {
      if (!options.force && !this.forceNow.has(id) && error instanceof HttpError && error.code === "session_busy") {
        this.arm(id, userId, IDLE_POLL_MS, 0);
        return;
      }
      throw error;
    }
    await clear();
  }

  /** Swap back (or resume a parked agent). Model swap-back waits for an idle agent and never interrupts a turn. A forced call pre-empts a waiting one. */
  restore(id: string, userId: string, options: { force: boolean }): Promise<void> {
    const running = this.restoring.get(id);
    if (running) {
      if (options.force) { this.forceNow.add(id); this.wakers.get(id)?.(); }
      return running;
    }
    if (options.force) this.forceNow.add(id);
    const task = this.restoreOnce(id, userId, options).finally(() => { this.restoring.delete(id); this.forceNow.delete(id); });
    this.restoring.set(id, task);
    return task;
  }

  private async restoreOnce(id: string, userId: string, options: { force: boolean }): Promise<void> {
    const row = await this.load(id, userId);
    const state = row?.fallback_state;
    if (!row || !state) return;
    if (state.keep && !options.force) return;
    const settings = await this.loadSettings(userId);
    const clear = () => this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE id = $1 AND user_id = $2", [id, userId]);
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer); this.timers.delete(id); }
    // The origin model comes back too when this service lowered it and the user did not change it since.
    const originModel = state.lowered && row.model === state.lowered ? state.origin.model : row.model;

    if (state.origin.provider === "codex") {
      if (!settings.swapBack && !options.force) return;
      await this.restoreCodexOrigin(row, userId, state, options);
      return;
    }
    if (state.current.kind === "account") {
      if (await this.restoreAccount(userId, { force: options.force })) await clear();
      return;
    }
    const away = state.current.kind === "codex" || state.current.kind === "opencode" || state.current.kind === "antigravity" ? state.current.kind : null;
    if (away) {
      // User intent wins: another provider chosen by hand cancels the swap-back.
      if (row.provider !== away) { await clear(); return; }
      if (!settings.swapBack && !options.force) return;
      const restored = away === "codex" ? {} : { restoreProviderSessionId: state.stashedConversationId ?? null };
      if (!this.host.isLive(id, userId)) {
        // Asleep: flip the row back without waking it; the next launch is Claude again, with the notice.
        const stash = away === "codex" ? "" : ", provider_session_id = $5";
        await this.pool.query(`UPDATE agent_sessions SET provider = 'claude', model = $3, fallback_state = NULL${stash} WHERE id = $1 AND user_id = $2 AND provider = $4`, [id, userId, state.origin.model, away, ...(away === "codex" ? [] : [state.stashedConversationId ?? null])]);
        const last = state.handoffs?.at(-1);
        if (last) this.host.queueNotice(id, backNotice(last, "Claude", providerName(away)));
        return;
      }
      if (!(await this.waitIdle(id, userId, options, (r) => r.provider === away))) return;
      const latest = await this.load(id, userId);
      if (!latest?.fallback_state || latest.provider !== away) return;
      const path = await this.host.buildHandoff({ userId, id, direction: "to-claude", from: away, back: true, n: (state.handoffs?.length ?? 0) + 1, reason: null, previousHandoff: state.handoffs?.at(-1) ?? null });
      if (!this.canAutoSwapNow(id, userId, options)) {
        this.arm(id, userId, IDLE_POLL_MS, 0);
        return;
      }
      try {
        await this.host.switchProvider(userId, id, { provider: "claude", model: state.origin.model, notice: backNotice(path, "Claude", providerName(away)), ...restored }, { guardIdle: !options.force && !this.forceNow.has(id) });
      } catch (error) {
        if (!options.force && !this.forceNow.has(id) && error instanceof HttpError && error.code === "session_busy") {
          this.arm(id, userId, IDLE_POLL_MS, 0);
          return;
        }
        throw error;
      }
      await this.pool.query("UPDATE agent_sessions SET fallback_state = NULL WHERE id = $1 AND user_id = $2", [id, userId]);
      return;
    }
    if (state.current.kind === "paused") {
      if (this.host.isLive(id, userId)) {
        await this.pool.query("UPDATE agent_sessions SET model = $3, fallback_state = NULL WHERE id = $1 AND user_id = $2", [id, userId, originModel]);
        this.waiting.delete(id);
        // The agent kept running idle in its terminal: type "proceed" once (the state is already cleared, so it is never sent twice).
        // A CLI sitting in its own "continuing automatically at <time>" wait gets an Esc first (see typeMessage), so it acts now.
        void this.host.notifyParent(userId, id, PROCEED_TEXT).catch(() => undefined);
        log.info("fallback.proceed", { sessionId: id, slot: state.scope.slot ?? null, resetsAt: state.resetsAt, why: options.force ? "manual" : (this.proceeded.get(id) ?? "clock").split(":")[0] });
        return;
      }
      // Wake first, clear after: a resume that fails keeps the state and tries again later, it never strands the agent.
      await this.pool.query("UPDATE agent_sessions SET model = $3 WHERE id = $1 AND user_id = $2", [id, userId, originModel]);
      // Put to sleep by the idle timeout while waiting: resume the same conversation, then type "proceed" once it is ready.
      this.host.queueNotice(id, PROCEED_TEXT);
      try {
        await this.host.resume(userId, id);
      } catch (error) {
        this.host.dropNotice(id);
        this.arm(id, userId, 5 * 60_000, 1);
        throw error;
      }
      await clear();
      this.waiting.delete(id);
      log.info("fallback.proceed", { sessionId: id, slot: state.scope.slot ?? null, resetsAt: state.resetsAt, why: options.force ? "manual" : "resume" });
      return;
    }
    // Model step. User intent wins: a model changed by hand cancels the swap-back.
    if (row.model !== state.current.model) { await clear(); return; }
    if (!settings.swapBack && !options.force) return;
    if (!this.host.isLive(id, userId)) {
      await this.pool.query("UPDATE agent_sessions SET model = $3, fallback_state = NULL WHERE id = $1 AND user_id = $2", [id, userId, state.origin.model]);
      return;
    }
    const started = this.now();
    while (!options.force && !this.forceNow.has(id) && !(this.host.isIdle(id, userId) && this.host.quietMs(id) >= IDLE_QUIET_MS)) {
      if (this.stopped || this.now() - started > IDLE_GIVE_UP_MS) return;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, IDLE_POLL_MS);
        t.unref();
        this.wakers.set(id, () => { clearTimeout(t); resolve(); });
      });
      this.wakers.delete(id);
      const again = await this.load(id, userId);
      if (!again?.fallback_state || again.fallback_state.keep || again.model !== state.current.model) return;
      if (!this.host.isLive(id, userId)) break;
    }
    // Conditional on the model still being the swapped one and the state still being there: a change made while waiting wins.
    const updated = await this.pool.query(
      "UPDATE agent_sessions SET model = $3, fallback_state = NULL WHERE id = $1 AND user_id = $2 AND model IS NOT DISTINCT FROM $4 AND fallback_state IS NOT NULL",
      [id, userId, state.origin.model, state.current.model ?? null],
    );
    if (!updated.rowCount) return;
    if (this.host.isLive(id, userId)) {
      this.host.queueNotice(id, `[Floq] Back on ${state.origin.model ? modelLabel(state.origin.model) : "your default model"} (limit reset).`);
      try {
        await this.host.restart(userId, id);
      } catch (error) {
        this.host.dropNotice(id);
        throw error;
      }
    }
  }

  /** The user resumed an agent by hand: a paused agent is no longer waiting for the reset. The handled limit record stays remembered (fallback_last_event). */
  async userResumed(id: string, userId: string): Promise<void> {
    const row = await this.load(id, userId);
    if (row?.fallback_state?.current.kind !== "paused") return;
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer); this.timers.delete(id); }
    this.waiting.delete(id);
    const state = row.fallback_state;
    const originModel = state.lowered && row.model === state.lowered ? state.origin.model : row.model;
    await this.pool.query("UPDATE agent_sessions SET model = $3, fallback_state = NULL, fallback_last_event = COALESCE($4, fallback_last_event) WHERE id = $1 AND user_id = $2", [id, userId, originModel, state.lastEventUuid ?? null]);
  }

  /**
   * Proactive check at launch (a Claude agent is created or resumed while the cached usage already shows a full window):
   * model and account steps are applied BEFORE the process starts, so no turn is wasted. Returns what to launch with, or null.
   * Park and the Codex step are not applied here: an explicit start/resume by the user goes ahead and the normal detection handles a block.
   */
  async beforeLaunch(row: { id: string; user_id: string; provider: string; model: string | null }): Promise<{ model: string | null; notice?: string } | null> {
    if (row.provider !== "claude" || !this.usage) return null;
    const userId = row.user_id;
    const stored = await this.load(row.id, userId);
    // A paused or Codex row is handled elsewhere; an agent already on a lowered model or a reserve account may need the NEXT step (its account can be exhausted too).
    const prior = stored?.fallback_state ?? null;
    if (!stored || (prior && prior.current.kind !== "model" && prior.current.kind !== "account") || (stored.fallback_override?.mode ?? "default") === "pause") return null;
    const settings = await this.loadSettings(userId);
    if (!settings.enabled) return null;
    const blocked = await this.usage.claudeBlocked(userId).catch(() => null);
    if (!blocked) return null;
    const now = this.now();
    const override = stored.fallback_override?.mode ?? "default";
    const event = { rateLimitType: blocked.window };
    const activeNow = this.accounts ? await this.accounts.activeSlot(userId) : null;
    const tried = markTried(prior?.tried, activeNow, blocked.resetsAt, now);
    let usable: string[] = [];
    const accountStep = settings.steps.find((st) => st.kind === "account" && st.enabled);
    if (this.accounts && accountStep && accountStep.kind === "account" && override === "default") {
      const candidates: Array<{ slot: string; windows: UsageWindow[] | null }> = [];
      for (const reserve of await this.accounts.reserveSlots(userId, accountStep.slots)) candidates.push({ slot: reserve.slot, windows: await this.accounts.usageOf(userId, reserve.slot) });
      usable = walkableSlots(candidates, blocked.window, "window", tried, now);
    }
    const swaps = (prior?.swaps ?? []).filter((at) => now - Date.parse(at) < 3_600_000);
    const base: FallbackState = { origin: prior?.origin ?? { provider: "claude", model: stored.model }, current: { kind: "paused" }, scope: { window: blocked.window, family: limitFamily(blocked.window) }, resetsAt: blocked.resetsAt, since: prior?.since ?? new Date(now).toISOString(), swaps: [...swaps, new Date(now).toISOString()], ineffective: prior?.ineffective ?? [], tried, ...(prior?.lowered ? { lowered: prior.lowered } : {}) };
    const plan = planFallback({ settings, override, event, model: stored.model, state: { ...base, current: prior?.current ?? base.current, swaps }, now, accounts: usable, codex: null });
    if (plan.action === "model") {
      const next: FallbackState = { ...base, current: { kind: "model", model: plan.model }, lowered: plan.model };
      await this.pool.query("UPDATE agent_sessions SET model = $3, fallback_state = $4 WHERE id = $1 AND user_id = $2", [row.id, userId, plan.model, JSON.stringify(next)]);
      this.schedule(row.id, userId, blocked.resetsAt);
      log.info("fallback.launch_model", { sessionId: row.id, window: blocked.window, to: plan.model });
      return { model: plan.model, notice: `[Floq] ${windowName(blocked.window)} limit is reached${resetNote(blocked.resetsAt)}. You are on ${modelLabel(plan.model)}.` };
    }
    if (plan.action === "account" && this.accounts) {
      return this.withAccountLock(userId, async () => {
        const switched = await this.accounts!.switchTo(userId, plan.slot, "fallback");
        const from = switched.from;
        const active = switched.to;
        const labels = await this.accounts!.list(userId);
        const label = labels.find((a) => a.slot === active)?.label ?? "another account";
        const ret = switched.changed ? null : await this.accountReturn(userId);
        const originSlot = base.origin.slot ?? (switched.changed ? from : ret?.slot);
        const next: FallbackState = { ...base, origin: { provider: "claude", model: base.origin.model, ...(originSlot ? { slot: originSlot } : {}) }, current: { kind: "account", slot: active, label } };
        if (switched.changed || ret !== null) {
          await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [row.id, userId, JSON.stringify(next)]);
        }
        if (switched.changed && originSlot) {
          await this.recordAccountSwitch(userId, active, { slot: originSlot, window: blocked.window, resetsAt: blocked.resetsAt });
        }
        log.info("fallback.launch_account", { sessionId: row.id, window: blocked.window, to: active, switched: switched.changed, fromAccountId: from, accountId: active });
        if (switched.changed) log.info("fallback.claude_account_switched", { sessionId: row.id, fromAccountId: from, accountId: active, window: blocked.window });
        if (switched.changed) void this.moveWaitingToActive(userId, "account_switched").catch(() => undefined);
        return { model: stored.model, notice: `[Floq] The Claude usage limit${resetNote(blocked.resetsAt)} was reached on your other account. You are on ${label}.` };
      });
    }
    return null;
  }

  /** Look at live Claude agents the output hook may have missed (see manager.reap). The transcript stamp makes this a stat per agent. */
  sweep(live: Array<{ id: string; userId: string }>): void {
    for (const agent of live) this.onOutput(agent.id, agent.userId);
  }

  /** User actions from the badge or the agent menu. Returns whether anything changed, so the UI can tell a no-op. */
  async act(userId: string, id: string, action: "return" | "keep" | "override", override?: FallbackOverride): Promise<{ applied: boolean; reason?: string; resetsAt?: string }> {
    const row = await this.load(id, userId);
    if (!row) throw badRequest("Session not found", "not_found");
    if (action === "override") {
      if (override !== "default" && override !== "model" && override !== "pause") throw badRequest("override must be default, model or pause");
      await this.pool.query("UPDATE agent_sessions SET fallback_override = $3 WHERE id = $1 AND user_id = $2", [id, userId, override === "default" ? null : JSON.stringify({ mode: override })]);
      return { applied: true };
    }
    if (!row.fallback_state) return { applied: false, reason: "no_fallback" };
    if (action === "keep") {
      const timer = this.timers.get(id);
      if (timer) { clearTimeout(timer); this.timers.delete(id); }
      await this.pool.query("UPDATE agent_sessions SET fallback_state = $3 WHERE id = $1 AND user_id = $2", [id, userId, JSON.stringify({ ...row.fallback_state, keep: true })]);
      return { applied: true };
    }
    // "Return now" to a limit that is still on would just be blocked again and burn the hourly swap budget: say so instead.
    if (row.fallback_state.current.kind !== "paused") {
      const still = await this.stillLimited(userId, row.fallback_state);
      if (still) return { applied: false, reason: "still_limited", resetsAt: still };
    }
    await this.restore(id, userId, { force: true });
    return { applied: true };
  }

  /** Reset time when the blocked window of this fallback is still full (usage known), else null. */
  private async stillLimited(userId: string, state: FallbackState): Promise<string | null> {
    if (state.origin.provider === "codex") {
      return (await this.codexOriginHasRoom(userId, state)) ? null : state.resetsAt ?? new Date(this.now() + 15 * 60_000).toISOString();
    }
    const slot = state.scope.slot ?? state.origin.slot;
    const windows = slot && this.accounts ? await this.accounts.usageOf(userId, slot).catch(() => null) : null;
    const w = windows ? windows.find((x) => x.id === state.scope.window) ?? null : await this.usage?.claudeWindow(userId, state.scope.window).catch(() => null) ?? null;
    return w && w.usedPercent >= 100 && w.resetsAt && Date.parse(w.resetsAt) > this.now() ? w.resetsAt : null;
  }
}

export function windowName(rateLimitType: string): string {
  switch (rateLimitType) {
    case "five_hour": return "The 5-hour";
    case "seven_day": return "The weekly";
    case "seven_day_opus": return "The Opus weekly";
    case "seven_day_sonnet": return "The Sonnet weekly";
    case "spend_limit": return "The spend";
    case "extra_usage": return "The extra-usage";
    default: return "The usage";
  }
}

/** UTC clock time of a reset for short messages. */
function resetClock(resetsAt: string | null): string {
  return resetsAt ? resetsAt.slice(11, 16) + " UTC" : "the limit resets";
}

function resetNote(resetsAt: string | null): string {
  return resetsAt ? ` (resets ${resetsAt.slice(0, 16).replace("T", " ")} UTC)` : "";
}

/** Public badge data for a row (SessionSummary.fallback). */
export interface FallbackBadge {
  kind: FallbackKind;
  /** The agent's origin provider. */
  from: "claude" | "codex";
  label: string;
  originLabel: string;
  resetsAt: string | null;
  keep: boolean;
  /** Paused only: why (wording of the toast and the tooltip). */
  reason?: "no_step" | "pause_override" | "fallback_loop" | "steps_unavailable";
  /** Paused only: label of the Claude account whose limit the agent waits for (set when several accounts are connected). */
  account?: string;
}

export function fallbackBadge(state: FallbackState | null | undefined): FallbackBadge | null {
  if (!state || typeof state !== "object" || !state.current) return null;
  const originLabel = state.origin?.model ? modelLabel(state.origin.model) : "default model";
  const common = { from: state.origin?.provider ?? "claude", originLabel, resetsAt: state.resetsAt ?? null, keep: state.keep === true };
  switch (state.current.kind) {
    case "model": return { kind: "model", label: state.current.model ? modelLabel(state.current.model) : "lower model", ...common };
    case "account": return { kind: "account", label: state.current.label ?? "another account", ...common };
    case "codex": case "claude": case "opencode": case "antigravity": return { kind: state.current.kind, label: providerName(state.current.kind), ...common };
    default: return { kind: "paused", label: "Waiting for limit", ...common, ...(state.parkReason ? { reason: state.parkReason } : {}), ...(state.current.label ? { account: state.current.label } : {}) };
  }
}
