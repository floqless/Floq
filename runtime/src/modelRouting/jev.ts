/**
 * Model advice from TypeSafe's Jev (directly via System One API or through OpenRouter's Decisions API): one call, two typed questions
 * (tier and effort), no completion. This file only builds the request and reads the reply; service.ts sends it.
 */
import { createHash } from "node:crypto";
import type { ModelTier } from "../modelTiers.js";
import type { ModelAdvice, ModelAdviceRequest, ReasoningEffort } from "./types.js";

export const DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";
export const TYPESAFE_URL = "https://api.typesafe.ai/v1/systemone";
export const DEFAULT_MODEL = "typesafe/jev-1.14";
export const TYPESAFE_DEFAULT_MODEL = "jev-1.14.0";
/** The values the `model` setting takes. The names are OpenRouter's; `resolveModel` gives the name each provider knows. */
export const JEV_MODELS = [DEFAULT_MODEL, "~typesafe/jev-latest"] as const;
export const JEV_PROVIDERS = ["typesafe", "openrouter"] as const;
export type JevProvider = (typeof JEV_PROVIDERS)[number];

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

export function resolveModel(setting: unknown, provider: JevProvider): string {
  const latest = setting === "~typesafe/jev-latest" || setting === "jev-latest";
  if (provider === "typesafe") return latest ? "jev-latest" : TYPESAFE_DEFAULT_MODEL;
  return latest ? "~typesafe/jev-latest" : DEFAULT_MODEL;
}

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
  const level = effort?.type === "score" && typeof effort.score === "number" && Number.isFinite(effort.score)
    ? EFFORTS[Math.round(effort.score)]
    : undefined;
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
