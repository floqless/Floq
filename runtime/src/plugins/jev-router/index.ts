/**
 * Model advice from TypeSafe's Jev through OpenRouter's Decisions API: one call, two typed questions (tier and effort), no completion.
 * The core scrubs and caps the task and owns the deadline; this plugin only asks, parses and caches. The task is never logged or stored.
 */
import { createHash } from "node:crypto";
import { definePlugin, type ModelAdvice, type ModelAdviceRequest, type PluginContext, type ReasoningEffort } from "../sdk.js";
import type { ModelTier } from "../../modelTiers.js";
import manifest from "./plugin.json" with { type: "json" };

export const DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";
export const DEFAULT_MODEL = "typesafe/jev-1.14";
const MODELS = [DEFAULT_MODEL, "~typesafe/jev-latest"];
export const CACHE_KEY = "advice-cache";
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const CACHE_MAX = 500;

const TIER_BY_LABEL: Record<string, ModelTier> = { simple: "fast", medium: "standard", complex: "strong", reasoning: "top" };
const EFFORTS: ReasoningEffort[] = ["low", "medium", "high"];

const QUESTIONS = {
  tier: {
    type: "choice",
    instructions: "How capable a coding agent does this task need?",
    criteria: {
      simple: "mechanical, few files, clear spec (rename, format, small fix, lookup)",
      medium: "normal feature or bug fix in known code",
      complex: "multi-module change, unclear spec, debugging, refactor",
      reasoning: "architecture, research, security, hard algorithmic or ambiguous judgement",
    },
  },
  effort: { type: "score", instructions: "How much deliberate reasoning per step does the task need?", criteria: EFFORTS },
};

export function requestBody(request: Pick<ModelAdviceRequest, "role" | "capability" | "task">, model: string, sendRole: boolean): Record<string, unknown> {
  const role = sendRole && request.role ? "Role: " + request.role + (request.capability ? " (" + request.capability + ")" : "") + "\n" : "";
  return { model, state: role + "Task:\n" + request.task, questions: QUESTIONS };
}

interface Answer { type?: unknown; choice?: unknown; score?: unknown; confidence?: unknown }

/** Null when the tier question was not answered (refusal, missing key, unexpected type or label). */
export function parseDecision(body: unknown, model: string): ModelAdvice | null {
  const reply = body as { model?: unknown; answers?: { tier?: Answer; effort?: Answer }; usage?: { cost?: unknown } } | null;
  const tier = reply?.answers?.tier;
  if (tier?.type !== "choice" || typeof tier.choice !== "string" || typeof tier.confidence !== "number") return null;
  const mapped = TIER_BY_LABEL[tier.choice.toLowerCase()];
  if (!mapped) return null;
  // A score is a probability-weighted position on the 0-based scale: the nearest level counts.
  const effort = reply?.answers?.effort;
  const level = effort?.type === "score" && typeof effort.score === "number" ? EFFORTS[Math.round(effort.score)] : undefined;
  const cost = reply?.usage?.cost;
  return {
    tier: mapped,
    confidence: tier.confidence,
    source: typeof reply?.model === "string" ? reply.model : model,
    ...(level ? { effort: level } : {}),
    ...(typeof cost === "number" ? { costUsd: cost } : {}),
  };
}

export function cacheKey(request: Pick<ModelAdviceRequest, "provider" | "role" | "task">, model: string, sendRole: boolean): string {
  const task = request.task.toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "")
    .replace(/(?:~|\.{1,2})?(?:\/[\w.…-]+){2,}\/?/g, "")
    .replace(/\s+/g, " ").trim();
  return createHash("sha256").update([model, sendRole, request.provider, request.role ?? "", task].join("|")).digest("hex");
}

type Cache = Record<string, { at: number; advice: ModelAdvice }>;

async function advise(ctx: PluginContext, request: ModelAdviceRequest, now: () => number): Promise<ModelAdvice | null> {
  const key = await ctx.secrets.get(request.userId, "OPENROUTER_API_KEY");
  if (!key) return null;
  const settings = await ctx.settings.get(request.userId);
  const model = MODELS.includes(settings.model as string) ? (settings.model as string) : DEFAULT_MODEL;
  const sendRole = settings.sendRole !== false;
  const hash = cacheKey(request, model, sendRole);
  const cache = ((await ctx.kv.get(request.userId, CACHE_KEY)) ?? {}) as Cache;
  const hit = cache[hash];
  if (hit && now() - hit.at < CACHE_TTL_MS) return { ...hit.advice, costUsd: 0, cached: true };
  if (request.signal.aborted) return null;

  const response = await ctx.fetch(DECISIONS_URL, {
    method: "POST",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify(requestBody(request, model, sendRole)),
  });
  // No retry, not even on 429: the recruit is waiting. The core's circuit breaker counts the failure.
  if (!response.ok) throw new Error("decisions request failed: HTTP " + response.status);
  const advice = parseDecision(response.json(), model);

  const floor = typeof settings.confidenceFloor === "number" ? Math.min(0.9, Math.max(0.5, settings.confidenceFloor)) : 0.6;
  if (advice && advice.confidence >= floor) {
    const at = now();
    delete cache[hash];
    // Insertion order is age order (a hit does not refresh the entry), so the oldest go first.
    const kept = Object.entries(cache).filter(([, entry]) => at - entry.at < CACHE_TTL_MS).slice(-(CACHE_MAX - 1));
    void ctx.kv.set(request.userId, CACHE_KEY, Object.fromEntries([...kept, [hash, { at, advice }]])).catch(() => undefined);
  }
  return advice;
}

export function jevRouterPlugin(now: () => number = Date.now) {
  return definePlugin({
    manifest,
    start(ctx) {
      ctx.modelAdvisor.register((request) => advise(ctx, request, now));
    },
  });
}

export default jevRouterPlugin();
