/**
 * The core side of model advice for "auto" recruits. Plugins register an advisor; the core owns the deadline, the circuit breaker,
 * validation and the fallback, so a broken or slow plugin can never block or misroute a recruit. An advisor only names a tier:
 * the concrete model always comes from resolveTierModel and the provider's own catalog.
 */
import { createHash } from "node:crypto";
import type { ModelEntry } from "../config.js";
import { maxTier, resolveTierModel, TIER_PROVIDERS, tierFromRole, type ModelTier } from "../modelTiers.js";
import type { RoleCapability } from "../roles.js";
import { scrubTask } from "../taskScrub.js";
import type { ModelAdvice, ModelAdviceRequest, ReasoningEffort } from "./sdk.js";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high"];
const TIERS: readonly ModelTier[] = ["fast", "standard", "strong", "top"];
export const DEFAULT_TIMEOUT_MS = 600;
export const DEFAULT_CONFIDENCE_FLOOR = 0.6;
export const CIRCUIT_FAILURES = 3;
export const CIRCUIT_COOLDOWN_MS = 30_000;

export type Advise = (request: ModelAdviceRequest) => Promise<ModelAdvice | null>;
export type AdviceReason = "advice" | "cache" | "low-confidence" | "no-advice" | "no-task" | "timeout" | "error" | "circuit-open" | "disabled";

export interface AdvisorBackend {
  /** True when this user switched the plugin on. */
  isActive(pluginId: string, userId: string): Promise<boolean>;
  settings(pluginId: string, userId: string): Promise<Record<string, unknown>>;
}

export interface AdviceOutcome {
  advisor: string | null;
  advice: ModelAdvice | null;
  reason: AdviceReason;
  latencyMs: number;
  confidenceFloor: number;
  applyEffort: boolean;
}

const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

/** Null when the reply is not usable. An unknown effort is dropped, not fatal. */
function validAdvice(raw: ModelAdvice): ModelAdvice | null {
  if (!raw || !TIERS.includes(raw.tier) || typeof raw.confidence !== "number" || !(raw.confidence >= 0 && raw.confidence <= 1)) return null;
  return {
    tier: raw.tier,
    confidence: raw.confidence,
    source: String(raw.source ?? "").slice(0, 80),
    ...(raw.effort && REASONING_EFFORTS.includes(raw.effort) ? { effort: raw.effort } : {}),
    ...(typeof raw.costUsd === "number" && Number.isFinite(raw.costUsd) ? { costUsd: raw.costUsd } : {}),
    ...(raw.cached ? { cached: true } : {}),
  };
}

const TIMED_OUT = Symbol("timed out");

export class ModelAdvisorRegistry {
  private readonly advisors = new Map<string, Advise>();
  private readonly circuits = new Map<string, { failures: number; openUntil: number }>();

  constructor(private readonly backend: AdvisorBackend, private readonly now: () => number = Date.now) {}

  register(pluginId: string, advise: Advise): void { this.advisors.set(pluginId, advise); }
  unregisterPlugin(pluginId: string): void {
    this.advisors.delete(pluginId);
    for (const key of this.circuits.keys()) if (key.startsWith(pluginId + "\0")) this.circuits.delete(key);
  }

  /** The advisor this user switched on, or null. Never throws. */
  async activeFor(userId: string): Promise<string | null> {
    for (const pluginId of this.advisors.keys()) {
      try { if (await this.backend.isActive(pluginId, userId)) return pluginId; } catch { /* treated as off */ }
    }
    return null;
  }

  /** Asks the advisor within its deadline. Never throws and never outlasts the deadline. */
  async advise(pluginId: string, request: Omit<ModelAdviceRequest, "signal">): Promise<AdviceOutcome> {
    const started = this.now();
    let settings: Record<string, unknown> = {};
    try { settings = await this.backend.settings(pluginId, request.userId); } catch { /* defaults */ }
    const timeoutMs = clamp(settings.timeoutMs, 200, 2000, DEFAULT_TIMEOUT_MS);
    const outcome = (reason: AdviceReason, advice: ModelAdvice | null = null): AdviceOutcome => ({
      advisor: pluginId, advice, reason, latencyMs: Math.max(0, this.now() - started),
      confidenceFloor: clamp(settings.confidenceFloor, 0.5, 0.9, DEFAULT_CONFIDENCE_FLOOR), applyEffort: settings.applyEffort !== false,
    });
    const advise = this.advisors.get(pluginId);
    if (!advise) return outcome("disabled");
    const key = pluginId + "\0" + request.userId;
    const circuit = this.circuits.get(key);
    if (circuit && circuit.openUntil > this.now()) return outcome("circuit-open");

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => { abort.abort(); resolve(TIMED_OUT); }, timeoutMs);
    });
    const fail = (reason: "timeout" | "error"): AdviceOutcome => {
      const failures = (this.circuits.get(key)?.failures ?? 0) + 1;
      this.circuits.set(key, { failures, openUntil: failures >= CIRCUIT_FAILURES ? this.now() + CIRCUIT_COOLDOWN_MS : 0 });
      return outcome(reason);
    };
    try {
      const reply = await Promise.race([Promise.resolve().then(() => advise({ ...request, signal: abort.signal })), deadline]);
      if (reply === TIMED_OUT) return fail("timeout");
      if (reply === null) { this.circuits.delete(key); return outcome("no-advice"); }
      const advice = validAdvice(reply);
      if (!advice) return fail("error");
      this.circuits.delete(key);
      return outcome(advice.cached ? "cache" : "advice", advice);
    } catch {
      // The error text is plugin-authored and may quote the request: it is not logged.
      return fail(abort.signal.aborted ? "timeout" : "error");
    } finally {
      clearTimeout(timer);
    }
  }
}

/** What is stored with the session and shown to the user. Never holds task text, keys or headers. */
export interface ModelDecision {
  advisor: string | null;
  source: string | null;
  tier: ModelTier | null;
  effort: ReasoningEffort | null;
  confidence: number | null;
  defaultTier: ModelTier | null;
  finalTier: ModelTier | null;
  model: string | null;
  reason: AdviceReason;
  latencyMs: number;
  costUsd: number | null;
  taskHash: string | null;
  taskChars: number;
  /** Set by the session manager: why the user's own agent outcomes replaced the default pick with `model`. */
  adaptive?: string;
  /** Set by the session manager: false when the provider's CLI has no way to take the effort. */
  effortApplied?: boolean;
}

export interface AutoModelInput {
  registry: ModelAdvisorRegistry | null;
  userId: string;
  provider: string;
  role: { id: string; capability: RoleCapability } | null;
  task: string | null | undefined;
  /** The user's vault values, read only when an advisor is on. A failure means nothing is sent. */
  secrets: () => Promise<Iterable<string>>;
  /** Only read when a tier has to be resolved. */
  catalog: () => Promise<ModelEntry[]>;
}

export interface AutoModel { model: string | null; effort: ReasoningEffort | null; decision: ModelDecision }

/** "auto", or a role preset with no model at all, is an automatic pick (as in roles.ts requestedModelFor). Anything else is explicit. */
export function isAutoModel(requested: unknown, role: object | null): boolean {
  return requested === "auto" || (!!role && (requested === undefined || requested === null || requested === ""));
}

/**
 * The model for an "auto" recruit. The role's tier is a floor: advice can raise it; only a confident "simple" answer lowers an
 * execution role (standard floor) to the fast tier. Without usable advice this is
 * exactly the deterministic choice (no role: null, the CLI default).
 */
export async function decideAutoModel(input: AutoModelInput): Promise<AutoModel> {
  const floor = input.role ? tierFromRole(input.role) : null;
  const defaultTier: ModelTier = floor ?? "standard";
  let outcome: AdviceOutcome = { advisor: null, advice: null, reason: "disabled", latencyMs: 0, confidenceFloor: DEFAULT_CONFIDENCE_FLOOR, applyEffort: true };
  let text = "";

  const advisor = input.registry ? await input.registry.activeFor(input.userId) : null;
  if (advisor) {
    outcome = { ...outcome, advisor, reason: "no-task" };
    if (input.task?.trim() && (TIER_PROVIDERS as readonly string[]).includes(input.provider)) {
      try {
        text = scrubTask(input.task, await input.secrets());
        outcome = await input.registry!.advise(advisor, {
          userId: input.userId, provider: input.provider as ModelAdviceRequest["provider"],
          role: input.role?.id ?? null, capability: input.role?.capability ?? null, task: text, defaultTier,
        });
      } catch {
        outcome = { ...outcome, reason: "error" };
      }
    }
  }

  const { advice } = outcome;
  let tier = floor;
  let reason = outcome.reason;
  if (advice) {
    const doubtful = advice.confidence < outcome.confidenceFloor;
    // A doubtful answer never downgrades below the default.
    const advised = doubtful ? maxTier(defaultTier, advice.tier) : advice.tier;
    tier = floor ? maxTier(floor, advised) : advised;
    // Execution roles (standard floor) may go down to the fast tier when the advisor is sure the task is simple: a one-line rename
    // does not need the standard model. Review and planning floors stay hard.
    if (!doubtful && floor === "standard" && advice.tier === "fast") tier = "fast";
    if (doubtful) reason = "low-confidence";
  }
  const model = tier ? resolveTierModel(input.provider, tier, await input.catalog()) : null;
  const effort = advice?.effort && outcome.applyEffort ? advice.effort : null;
  return {
    model,
    effort,
    decision: {
      advisor: outcome.advisor, source: advice?.source || null, tier: advice?.tier ?? null, effort, confidence: advice?.confidence ?? null,
      defaultTier: floor, finalTier: tier, model, reason, latencyMs: outcome.latencyMs, costUsd: advice?.costUsd ?? null,
      taskHash: text ? "sha256:" + createHash("sha256").update(text).digest("hex") : null, taskChars: text.length,
    },
  };
}

/** "Auto → sonnet · strong · effort high (jev-router 0.87)" or "Auto → CLI default (role default; jev-router timeout)". */
export function formatDecision(decision: ModelDecision): string {
  return describePick(decision) + (decision.adaptive ? "; from your outcomes: " + decision.adaptive : "");
}

function describePick(decision: ModelDecision): string {
  const model = decision.model ?? "CLI default";
  if (decision.confidence === null) {
    const why = decision.advisor ? "; " + decision.advisor + " " + decision.reason : "";
    return "Auto → " + model + " (role default" + why + ")";
  }
  const parts = [model, decision.finalTier, decision.effort ? "effort " + decision.effort + (decision.effortApplied === false ? " (not applied)" : "") : null].filter(Boolean);
  return "Auto → " + parts.join(" · ") + " (" + decision.advisor + " " + decision.confidence.toFixed(2) + (decision.reason === "advice" ? "" : ", " + decision.reason) + ")";
}
