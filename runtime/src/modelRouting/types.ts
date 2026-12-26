import type { ModelTier } from "../modelTiers.js";
import type { RoleCapability } from "../roles.js";

export type ReasoningEffort = "low" | "medium" | "high";

export interface ModelAdviceRequest {
  userId: string;
  provider: "claude" | "codex" | "opencode" | "antigravity";
  role: string | null;
  capability: RoleCapability | null;
  /** Already scrubbed and truncated. */
  task: string;
  /** What would be picked without advice. */
  defaultTier: ModelTier;
  /** Aborted at the deadline. */
  signal: AbortSignal;
}

export interface ModelAdvice {
  tier: ModelTier;
  effort?: ReasoningEffort;
  confidence: number;
  source: string;
  costUsd?: number;
  /** Answered from the user's cache. */
  cached?: boolean;
}
