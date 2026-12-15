/**
 * What each agent session achieved, per provider / model / role / tier, learned only from the user's own agents: the scorecard behind
 * `floq models --scorecard` and the adaptive refinement of automatic model choice.
 *
 * Stored in its own table rather than on agent_sessions because dismissed sessions are archived or deleted and purged conversations remove session rows.
 * No task text and no secrets: a task is only kept as a hash, to notice the same task being recruited again on a bigger model.
 * Status, exit and model switches are captured by database triggers, so every code path that writes them is covered.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import type { ModelEntry } from "./config.js";
import { resolveTierModel, type ModelTier } from "./modelTiers.js";

export const ADAPTIVE_MIN_SAMPLES = 20;
/** "Clearly above": how far the candidate's Wilson lower bound must be over the default pick's. */
export const ADAPTIVE_MARGIN = 0.1;
export const ESCALATION_WINDOW_HOURS = 2;

const TIERS: readonly ModelTier[] = ["fast", "standard", "strong", "top"];

/** Run after agent_sessions and agent_progress exist. Idempotent. */
export const MODEL_OUTCOMES_SQL = `
  CREATE TABLE IF NOT EXISTS model_outcomes (
    session_id UUID PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    parent_session_id UUID,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    role TEXT,
    tier TEXT,
    task_hash TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,
    report_status TEXT,
    exit_state TEXT,
    model_switches INTEGER NOT NULL DEFAULT 0,
    escalated BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE INDEX IF NOT EXISTS model_outcomes_user_idx ON model_outcomes (user_id, provider, role);
  ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS adaptive_models BOOLEAN;

  CREATE OR REPLACE FUNCTION floq_outcome_report() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    -- A question is stored as "blocked" but says nothing about how the task ended.
    IF NEW.kind = 'progress' AND NEW.status IN ('done','blocked') THEN
      UPDATE model_outcomes SET report_status = NEW.status, ended_at = now() WHERE session_id = NEW.session_id;
    END IF;
    RETURN NULL;
  END $$;
  DROP TRIGGER IF EXISTS floq_outcome_report ON agent_progress;
  CREATE TRIGGER floq_outcome_report AFTER INSERT ON agent_progress FOR EACH ROW EXECUTE FUNCTION floq_outcome_report();

  CREATE OR REPLACE FUNCTION floq_outcome_session() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      UPDATE model_outcomes SET ended_at = COALESCE(ended_at, now()) WHERE session_id = OLD.id;
      RETURN NULL;
    END IF;
    -- Dismissing a non-shell session archives it rather than deleting the row.
    IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
      UPDATE model_outcomes SET ended_at = COALESCE(ended_at, now()) WHERE session_id = NEW.id;
    END IF;
    -- Failures of Floq itself (resume, provider switch, restart) say nothing about the model.
    IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state IN ('exited','failed')
       AND COALESCE(NEW.sleep_reason, '') NOT IN ('resume_failed','worktree_deleted','provider-switch-failed','fallback-switch-failed','self-restart-failed') THEN
      UPDATE model_outcomes SET exit_state = NEW.state, ended_at = COALESCE(ended_at, now()) WHERE session_id = NEW.id;
    END IF;
    -- A usage-limit fallback or a provider switch: what follows is not this model's work. An account swap keeps the model.
    IF NEW.provider IS DISTINCT FROM OLD.provider OR NEW.model IS DISTINCT FROM OLD.model THEN
      UPDATE model_outcomes SET model_switches = model_switches + 1 WHERE session_id = NEW.id;
    END IF;
    RETURN NULL;
  END $$;
  DROP TRIGGER IF EXISTS floq_outcome_session ON agent_sessions;
  CREATE TRIGGER floq_outcome_session AFTER UPDATE OR DELETE ON agent_sessions FOR EACH ROW EXECUTE FUNCTION floq_outcome_session();
`;

/** The tiers whose ranking rules accept this model at all (empty: unknown model). */
export function modelTiersOf(provider: string, model: string): ModelTier[] {
  return TIERS.filter((tier) => resolveTierModel(provider, tier, [{ id: model, label: model }]) === model);
}

/** Cost proxy of a model: the highest tier it can serve (0 = fast … 3 = top), null when unknown. */
export function modelCostRank(provider: string, model: string): number | null {
  const tiers = modelTiersOf(provider, model);
  return tiers.length ? TIERS.indexOf(tiers[tiers.length - 1]!) : null;
}

/** Hash of the task alone: the wrapper line names the parent/invoker, which can be renamed between two recruits. */
export function outcomeTaskHash(task: string | null | undefined): string | null {
  const text = (task ?? "").replace(/^\[Floq (?:subagent|orchestrator)\].*$/gm, "").replace(/\s+/g, " ").trim();
  return text ? createHash("sha256").update(text).digest("hex") : null;
}

export interface Recruit {
  sessionId: string;
  userId: string;
  parentSessionId: string | null;
  provider: string;
  /** Null: the CLI's own default. */
  model: string | null;
  role: string | null;
  tier: ModelTier | null;
  task: string | null | undefined;
}

/**
 * Starts the outcome record of a new agent. When the same parent recruited the same task on a smaller model in the last two hours,
 * that earlier attempt is marked escalated.
 */
export async function recordRecruit(pool: Pick<pg.Pool, "query">, recruit: Recruit): Promise<void> {
  const model = recruit.model ?? "default";
  const taskHash = outcomeTaskHash(recruit.task);
  await pool.query(
    `INSERT INTO model_outcomes (session_id, user_id, parent_session_id, provider, model, role, tier, task_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (session_id) DO NOTHING`,
    [recruit.sessionId, recruit.userId, recruit.parentSessionId, recruit.provider, model, recruit.role, recruit.tier, taskHash],
  );
  const rank = modelCostRank(recruit.provider, model);
  if (!recruit.parentSessionId || !taskHash || rank === null) return;
  const earlier = await pool.query(
    `SELECT session_id, provider, model FROM model_outcomes WHERE user_id = $1 AND parent_session_id = $2 AND task_hash = $3
       AND session_id <> $4 AND started_at > now() - ($5 || ' hours')::interval`,
    [recruit.userId, recruit.parentSessionId, taskHash, recruit.sessionId, String(ESCALATION_WINDOW_HOURS)],
  );
  for (const row of earlier.rows as { session_id: string; provider: string; model: string }[]) {
    const before = modelCostRank(row.provider, row.model);
    if (before !== null && before < rank) await pool.query("UPDATE model_outcomes SET escalated = TRUE WHERE session_id = $1", [row.session_id]);
  }
}

export interface Outcome {
  provider: string;
  model: string;
  role: string | null;
  startedAt: Date;
  endedAt: Date | null;
  reportStatus: string | null;
  exitState: string | null;
  modelSwitches: number;
  escalated: boolean;
}

export async function listOutcomes(pool: Pick<pg.Pool, "query">, userId: string): Promise<Outcome[]> {
  const found = await pool.query("SELECT * FROM model_outcomes WHERE user_id = $1", [userId]);
  return (found.rows as Record<string, any>[]).map((row) => ({
    provider: row.provider, model: row.model, role: row.role ?? null,
    startedAt: new Date(row.started_at), endedAt: row.ended_at ? new Date(row.ended_at) : null,
    reportStatus: row.report_status ?? null, exitState: row.exit_state ?? null,
    modelSwitches: Number(row.model_switches), escalated: row.escalated === true,
  }));
}

/**
 * How an outcome counts: true success, false failure, null no evidence (still running, ended without a report, or partly done by
 * another model). An escalation is a failure even when the agent reported done.
 */
export function verdict(outcome: Pick<Outcome, "reportStatus" | "exitState" | "modelSwitches" | "escalated">): boolean | null {
  if (outcome.modelSwitches > 0) return null;
  if (outcome.escalated) return false;
  if (outcome.reportStatus) return outcome.reportStatus === "done";
  return outcome.exitState === "failed" ? false : null;
}

/** Lower bound of the 95% Wilson score interval. */
export function wilsonLowerBound(successes: number, samples: number, z = 1.96): number {
  if (samples <= 0) return 0;
  const p = successes / samples;
  const z2 = z * z;
  return Math.max(0, (p + z2 / (2 * samples) - z * Math.sqrt((p * (1 - p) + z2 / (4 * samples)) / samples)) / (1 + z2 / samples));
}

export interface Score {
  provider: string;
  role: string | null;
  model: string;
  /** Recruits seen, including those with no verdict. */
  total: number;
  /** Recruits with a verdict: what the rates are computed over. */
  samples: number;
  successRate: number | null;
  escalationRate: number | null;
  medianDurationMs: number | null;
  wilsonLower: number;
  /** Recruits moved to another model or provider (usage-limit fallback or a manual switch). */
  switched: number;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function computeScorecard(outcomes: Outcome[]): Score[] {
  const groups = new Map<string, Outcome[]>();
  for (const outcome of outcomes) {
    const key = JSON.stringify([outcome.provider, outcome.role, outcome.model]);
    const group = groups.get(key);
    if (group) group.push(outcome); else groups.set(key, [outcome]);
  }
  return [...groups.values()].map((group) => {
    const judged = group.filter((o) => verdict(o) !== null);
    const successes = judged.filter((o) => verdict(o) === true).length;
    const { provider, role, model } = group[0]!;
    return {
      provider, role, model, total: group.length, samples: judged.length,
      successRate: judged.length ? successes / judged.length : null,
      escalationRate: judged.length ? judged.filter((o) => o.escalated).length / judged.length : null,
      medianDurationMs: median(judged.flatMap((o) => (o.endedAt ? [o.endedAt.getTime() - o.startedAt.getTime()] : []))),
      wilsonLower: wilsonLowerBound(successes, judged.length),
      switched: group.filter((o) => o.modelSwitches > 0).length,
    };
  }).sort((a, b) => a.provider.localeCompare(b.provider) || (a.role ?? "").localeCompare(b.role ?? "") || b.wilsonLower - a.wilsonLower || a.model.localeCompare(b.model));
}

export interface AdaptivePick { model: string; reason: string }

export interface AdaptiveInput {
  scores: Score[];
  provider: string;
  role: string | null;
  /** The tier the pick must serve: the role's floor, possibly raised by advice. */
  tier: ModelTier;
  /** The deterministic pick. */
  model: string;
  catalog: ModelEntry[];
}

/**
 * A better-proven model of the same tier than the default pick, or null. Both need ADAPTIVE_MIN_SAMPLES verdicts: without evidence on
 * the default, a newly released model would lose to an older one before ever being tried. Never a more expensive model, and never a
 * free one in place of a paid one.
 */
export function adaptivePick(input: AdaptiveInput): AdaptivePick | null {
  const { scores, provider, role, tier, model, catalog } = input;
  const scoreOf = (id: string) => scores.find((s) => s.provider === provider && s.role === role && s.model === id);
  const base = scoreOf(model);
  const cost = modelCostRank(provider, model);
  if (!base || base.samples < ADAPTIVE_MIN_SAMPLES || cost === null) return null;
  const free = (id: string) => id.startsWith("opencode/") || /[-:]free$/i.test(id);
  const best = catalog
    .flatMap(({ id }) => {
      const score = id === model ? undefined : scoreOf(id);
      if (!score || score.samples < ADAPTIVE_MIN_SAMPLES || score.wilsonLower - base.wilsonLower < ADAPTIVE_MARGIN) return [];
      if ((free(id) && !free(model)) || !modelTiersOf(provider, id).includes(tier)) return [];
      return modelCostRank(provider, id)! <= cost ? [score] : [];
    })
    .sort((a, b) => b.wilsonLower - a.wilsonLower || a.model.localeCompare(b.model))[0];
  if (!best) return null;
  const percent = (value: number) => Math.round(value * 100) + "%";
  return {
    model: best.model,
    reason: best.model + " over " + model + ": success lower bound " + percent(best.wilsonLower) + " (" + best.samples + " runs) vs " + percent(base.wilsonLower) + " (" + base.samples + " runs)",
  };
}

/** adaptivePick from the user's own records, off when the user disabled it. Never throws: a failure keeps the default pick. */
export async function adaptiveModelFor(pool: Pick<pg.Pool, "query">, userId: string, input: Omit<AdaptiveInput, "scores" | "catalog">, catalog: () => Promise<ModelEntry[]>): Promise<AdaptivePick | null> {
  try {
    const setting = await pool.query("SELECT adaptive_models FROM user_settings WHERE user_id = $1", [userId]);
    if ((setting.rows[0] as { adaptive_models?: boolean | null } | undefined)?.adaptive_models === false) return null;
    const scores = computeScorecard(await listOutcomes(pool, userId));
    if (!scores.some((s) => s.samples >= ADAPTIVE_MIN_SAMPLES)) return null;
    return adaptivePick({ ...input, scores, catalog: await catalog() });
  } catch {
    return null;
  }
}

/** The CLI table. */
export function formatScorecard(scores: Score[]): string {
  if (!scores.length) return "No outcomes recorded yet: they come from your agents' `floq progress --status done|blocked` and failed sessions.";
  const percent = (value: number | null) => (value === null ? "-" : Math.round(value * 100) + "%");
  const rows = [["provider", "role", "model", "runs", "judged", "success", "lower", "escalated", "median"]];
  for (const s of scores) {
    const minutes = s.medianDurationMs === null ? "-" : (s.medianDurationMs / 60_000).toFixed(1) + "m";
    rows.push([s.provider, s.role ?? "-", s.model, String(s.total), String(s.samples), percent(s.successRate), s.samples ? percent(s.wilsonLower) : "-", percent(s.escalationRate), minutes]);
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  return rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd()).join("\n");
}
