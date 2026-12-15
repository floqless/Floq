import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { parseArgs } from "../image/floq-args.mts";
import { migrateApp } from "../src/db.ts";
import { SessionManager } from "../src/manager.ts";
import {
  ADAPTIVE_MIN_SAMPLES, adaptiveModelFor, adaptivePick, computeScorecard, formatScorecard, listOutcomes, modelCostRank, outcomeTaskHash,
  recordRecruit, verdict, wilsonLowerBound, type Outcome, type Score,
} from "../src/modelOutcomes.ts";
import { formatDecision, isAutoModel } from "../src/plugins/modelAdvisor.ts";
import { createRuntimeServer } from "../src/server.ts";
import { Vault } from "../src/vault.ts";

const outcome = (over: Partial<Outcome> = {}): Outcome => ({
  provider: "codex", model: "gpt-6-luna", role: "implementer", startedAt: new Date(0), endedAt: new Date(60_000),
  reportStatus: "done", exitState: null, modelSwitches: 0, escalated: false, ...over,
});

test("verdict: report wins, escalation and failure count against, model switches and silent exits are no evidence", () => {
  assert.equal(verdict(outcome()), true);
  assert.equal(verdict(outcome({ reportStatus: "blocked" })), false);
  assert.equal(verdict(outcome({ escalated: true })), false);
  assert.equal(verdict(outcome({ reportStatus: null, exitState: "failed" })), false);
  assert.equal(verdict(outcome({ reportStatus: "done", exitState: "failed" })), true);
  assert.equal(verdict(outcome({ reportStatus: null, exitState: "exited" })), null);
  assert.equal(verdict(outcome({ reportStatus: null })), null);
  assert.equal(verdict(outcome({ modelSwitches: 1 })), null);
});

test("scorecard: rates, median, Wilson bound and counts per provider, role and model", () => {
  assert.equal(wilsonLowerBound(0, 0), 0);
  assert.ok(Math.abs(wilsonLowerBound(18, 20) - 0.699) < 0.001);
  assert.ok(wilsonLowerBound(180, 200) > wilsonLowerBound(18, 20), "more samples, tighter bound");
  const [score, other] = computeScorecard([
    outcome({ endedAt: new Date(10_000) }), outcome({ endedAt: new Date(30_000) }), outcome({ escalated: true, endedAt: new Date(20_000) }),
    outcome({ modelSwitches: 2 }), outcome({ reportStatus: null, endedAt: null }),
    outcome({ role: "reviewer", model: "gpt-6-sol" }),
  ]);
  assert.deepEqual([score!.total, score!.samples, score!.switched, score!.medianDurationMs], [5, 3, 1, 20_000]);
  assert.equal(score!.successRate, 2 / 3);
  assert.equal(score!.escalationRate, 1 / 3);
  assert.equal(other!.role, "reviewer");
  assert.match(formatScorecard([score!]), /codex +implementer +gpt-6-luna +5 +3 +67%/);
  assert.match(formatScorecard([]), /No outcomes/);
});

const score = (model: string, successes: number, samples: number, provider = "codex", role: string | null = "implementer"): Score => ({
  provider, role, model, total: samples, samples, successRate: successes / samples, escalationRate: 0, medianDurationMs: 1,
  wilsonLower: wilsonLowerBound(successes, samples), switched: 0,
});
const catalog = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
const pick = (scores: Score[], over: { tier?: "fast" | "standard" | "top"; model?: string; ids?: string[]; provider?: string } = {}) =>
  adaptivePick({
    scores, provider: over.provider ?? "codex", role: "implementer", tier: over.tier ?? "standard", model: over.model ?? "gpt-6-luna",
    catalog: catalog(...(over.ids ?? ["gpt-6-luna", "gpt-5.6-luna", "gpt-6-mini", "gpt-6-sol"])),
  });

test("adaptive pick: needs 20 samples on both and a clear margin", () => {
  const base = score("gpt-6-luna", 10, 20);
  assert.equal(pick([base, score("gpt-5.6-luna", 19, 20)])?.model, "gpt-5.6-luna");
  assert.match(pick([base, score("gpt-5.6-luna", 19, 20)])!.reason, /20 runs/);
  assert.equal(pick([base, score("gpt-5.6-luna", 19, 19)]), null, "candidate below 20");
  assert.equal(pick([score("gpt-6-luna", 2, 19), score("gpt-5.6-luna", 20, 20)]), null, "default below 20: a new model keeps its turn");
  assert.equal(pick([base, score("gpt-5.6-luna", 12, 20)]), null, "not clearly above");
  assert.equal(pick([score("gpt-5.6-luna", 20, 20)]), null, "no evidence on the default");
  assert.equal(pick([base, score("gpt-5.6-luna", 19, 20, "codex", "reviewer")]), null, "another role's record does not count");
});

test("adaptive pick: stays in the tier, never costs more, never leaves the floor or goes free", () => {
  const base = score("gpt-6-luna", 10, 20);
  assert.equal(pick([base, score("gpt-6-sol", 20, 20)]), null, "a top model is not a standard candidate");
  assert.equal(pick([base, score("gpt-6-mini", 20, 20)]), null, "mini is below the standard floor");
  assert.equal(pick([base, score("gpt-6-mini", 20, 20)], { tier: "fast" })?.model, "gpt-6-mini", "cheaper is fine inside the fast tier");
  assert.equal(pick([score("gpt-6-mini", 10, 20), score("gpt-6-luna", 20, 20)], { tier: "fast", model: "gpt-6-mini" }), null, "luna costs more than mini");
  assert.equal(pick([base, score("gpt-5.6-luna", 20, 20)], { ids: ["gpt-6-luna"] }), null, "gone from the catalog");
  const paid = "google/gemini-3-flash";
  const free = "opencode/gemini-3-flash";
  assert.equal(pick([score(paid, 10, 20, "opencode"), score(free, 20, 20, "opencode")], { provider: "opencode", model: paid, ids: [paid, free], tier: "fast" }), null);
  assert.ok(modelCostRank("claude", "haiku")! < modelCostRank("claude", "sonnet")!);
  assert.ok(modelCostRank("claude", "sonnet")! < modelCostRank("claude", "opus")!);
  assert.equal(modelCostRank("claude", "default"), null);
});

test("task hash ignores the wrapper line naming the parent and never is the text", () => {
  const a = outcomeTaskHash('[Floq subagent] You were recruited by "A" (depth 1).\n\nTask:\nfix the bug');
  assert.equal(a, outcomeTaskHash('[Floq subagent] You were recruited by "B" (depth 1).\n\nTask:\nfix   the bug'));
  assert.match(a!, /^[0-9a-f]{64}$/);
  assert.equal(outcomeTaskHash("  "), null);
});

test("records: reports, failures, swaps, escalation and dismissal are derived from what Floq already writes", async () => {
  const db = new PGlite();
  const query = async (sql: string, params?: unknown[]) => {
    if (!params?.length) { const r = await db.exec(sql); const last = r[r.length - 1]; return { rows: (last?.rows ?? []) as any[] }; }
    return { rows: (await db.query(sql, params)).rows as any[] };
  };
  const pool = { query, async connect() { return { query, release() {} }; } } as never;
  try {
    await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY)`);
    await migrateApp(pool);
    await db.exec(`INSERT INTO "user" (id) VALUES ('u'), ('other')`);
    const parent = randomUUID();
    const agent = async (model: string, task: string) => {
      const id = randomUUID();
      await query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,'u','claude','t','c','running',80,24)", [id]);
      await recordRecruit(pool, { sessionId: id, userId: "u", parentSessionId: parent, provider: "claude", model, role: "implementer", tier: "standard", task });
      return id;
    };
    const report = (id: string, status: string, kind = "progress") => query("INSERT INTO agent_progress (user_id, session_id, kind, status, message) VALUES ('u',$1,$2,$3,'m')", [id, kind, status]);
    const row = async (id: string) => (await query("SELECT * FROM model_outcomes WHERE session_id = $1", [id])).rows[0];

    const small = await agent("haiku", "same task");
    const unrelated = await agent("haiku", "another task");
    await report(small, "done");
    await report(unrelated, "blocked", "question");
    assert.equal((await row(unrelated)).report_status, null, "a question is not an outcome");
    const bigger = await agent("sonnet", "same task");
    assert.equal((await row(small)).escalated, true);
    assert.equal((await row(unrelated)).escalated, false);
    assert.equal((await row(bigger)).escalated, false);
    await agent("haiku", "same task");
    assert.equal((await row(bigger)).escalated, false, "a smaller re-recruit is no escalation");

    await query("UPDATE agent_sessions SET fallback_state = $2 WHERE id = $1", [bigger, JSON.stringify({ current: { kind: "account" } })]);
    assert.equal((await row(bigger)).model_switches, 0, "an account swap keeps the model");
    await query("UPDATE agent_sessions SET model = 'haiku' WHERE id = $1", [bigger]);
    await query("UPDATE agent_sessions SET model = 'haiku' WHERE id = $1", [bigger]);
    assert.equal((await row(bigger)).model_switches, 1);

    await query("UPDATE agent_sessions SET state = 'failed', sleep_reason = 'resume_failed' WHERE id = $1", [unrelated]);
    assert.equal((await row(unrelated)).exit_state, null, "a failure of Floq itself is not the model's");
    await query("UPDATE agent_sessions SET state = 'running', sleep_reason = NULL WHERE id = $1", [unrelated]);
    await query("UPDATE agent_sessions SET state = 'failed' WHERE id = $1", [unrelated]);
    assert.equal((await row(unrelated)).exit_state, "failed");

    await query("DELETE FROM agent_sessions WHERE id = $1", [small]);
    assert.ok((await row(small)).ended_at, "dismissal keeps the record");
    const archived = await agent("haiku", "archived task");
    await query("UPDATE agent_sessions SET archived_at = now(), state = 'sleeping' WHERE id = $1", [archived]);
    assert.ok((await row(archived)).ended_at, "archiving a dismissed session sets ended_at");
    assert.equal((await row(archived)).exit_state, null);
    assert.equal((await listOutcomes(pool, "u")).length, 5);
    assert.equal((await listOutcomes(pool, "other")).length, 0, "user scoped");
  } finally {
    await db.close();
  }
});

test("adaptiveModelFor: no-op under 20 samples or when switched off", async () => {
  let setting: boolean | null = null;
  let rows: Record<string, unknown>[] = [];
  const pool = { query: async (sql: string) => ({ rows: sql.includes("user_settings") ? [{ adaptive_models: setting }] : rows }) } as never;
  const run = (model: string, successes: number, count: number) => Array.from({ length: count }, (_, i) => ({
    provider: "codex", model, role: "implementer", started_at: new Date(0), ended_at: new Date(1), report_status: i < successes ? "done" : "blocked", exit_state: null, model_switches: 0, escalated: false,
  }));
  const input = { provider: "codex", role: "implementer", tier: "standard" as const, model: "gpt-6-luna" };
  const ids = async () => catalog("gpt-6-luna", "gpt-5.6-luna");
  rows = [...run("gpt-6-luna", 5, 19), ...run("gpt-5.6-luna", 19, 19)];
  assert.equal(await adaptiveModelFor(pool, "u", input, ids), null);
  rows = [...run("gpt-6-luna", 10, 20), ...run("gpt-5.6-luna", 20, 20)];
  assert.equal((await adaptiveModelFor(pool, "u", input, ids))?.model, "gpt-5.6-luna");
  setting = false;
  assert.equal(await adaptiveModelFor(pool, "u", input, ids), null);
});

test("autoModel records adaptive reason in model_decision; explicit model bypasses auto; scorecard routes are user-scoped", async (t) => {
  assert.equal(isAutoModel("gpt-6-luna", { id: "implementer" }), false, "explicit model never enters adaptive pick");
  assert.equal(isAutoModel("auto", { id: "implementer" }), true);
  assert.equal(parseArgs(["models", "--scorecard"]).named.scorecard, true);

  const db = new PGlite();
  const query = async (sql: string, params?: unknown[]) => {
    if (!params?.length) { const r = await db.exec(sql); const last = r[r.length - 1]; return { rows: (last?.rows ?? []) as any[] }; }
    return { rows: (await db.query(sql, params)).rows as any[] };
  };
  const pool = { query, async connect() { return { query, release() {} }; } } as never;
  const port = await new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => { const addr = s.address() as { port: number }; s.close(() => resolve(addr.port)); });
  });
  let manager: SessionManager | undefined;
  let server: ReturnType<typeof createRuntimeServer> | undefined;
  t.after(async () => {
    await server?.close();
    await manager?.shutdown().catch(() => undefined);
    await db.close();
  });

  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY)`);
  await migrateApp(pool);
  await db.exec(`INSERT INTO "user" (id) VALUES ('u1'), ('u2')`);

  const seed = async (userId: string, model: string, count: number, doneCount: number) => {
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      await query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'codex','t','c','running',80,24)", [id, userId]);
      await recordRecruit(pool, { sessionId: id, userId, parentSessionId: null, provider: "codex", model, role: "implementer", tier: "standard", task: "task " + i });
      await query("INSERT INTO agent_progress (user_id, session_id, kind, status, message) VALUES ($1,$2,'progress',$3,'m')", [userId, id, i < doneCount ? "done" : "blocked"]);
    }
  };
  await seed("u1", "gpt-6-luna", 20, 10);
  await seed("u1", "gpt-5.6-luna", 20, 20);
  await seed("u2", "gpt-6-luna", 2, 2);

  const config = {
    port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y",
    providers: { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy", shell: "bash" },
    models: { claude: [], codex: catalog("gpt-6-luna", "gpt-5.6-luna"), opencode: [], antigravity: [] },
    codexModelsOverridden: true, passHostEnv: false, sessionEnvAllow: [], cacheDisable: false, outputBufferBytes: 16_384,
  } as never;
  const vault = new Vault(pool, { encryptionKey: Buffer.alloc(32, 7) });
  manager = new SessionManager(config, pool, { awakeUserIds: () => [], has: () => false } as never, vault);
  const auth = { handler() {}, api: { getSession: async ({ headers }: { headers: Headers }) => (headers.get("authorization") === "Bearer tok-u1" ? { user: { id: "u1" } } : headers.get("authorization") === "Bearer tok-u2" ? { user: { id: "u2" } } : null) } } as never;
  server = createRuntimeServer({
    config, manager, auth, settings: { async profile() { return {}; } } as never, github: {} as never, vault,
    orchestrator: { toolkitCaller: async () => ({}) } as never, pool, credentials: {} as never, claudeOauth: {} as never, usage: {} as never, skills: {} as never, gitReview: {} as never,
  });
  await server.listen();

  const decision = await manager.explainModel("u1", "codex", "implementer", "implement feature");
  assert.equal(decision.model, "gpt-5.6-luna");
  assert.match(decision.adaptive ?? "", /gpt-5\.6-luna over gpt-6-luna/);
  assert.match(formatDecision(decision), /from your outcomes: gpt-5\.6-luna over gpt-6-luna/);

  const resU1 = await fetch(`http://127.0.0.1:${port}/v1/model-scorecard`, { headers: { Authorization: "Bearer tok-u1" } });
  assert.equal(resU1.status, 200);
  const bodyU1 = await resU1.json() as { scores: Score[]; minSamples: number };
  assert.equal(bodyU1.minSamples, ADAPTIVE_MIN_SAMPLES);
  assert.equal(bodyU1.scores.length, 2);
  assert.equal(bodyU1.scores.reduce((sum, s) => sum + s.total, 0), 40);

  const resU2 = await fetch(`http://127.0.0.1:${port}/v1/model-scorecard`, { headers: { Authorization: "Bearer tok-u2" } });
  const bodyU2 = await resU2.json() as { scores: Score[] };
  assert.equal(bodyU2.scores.length, 1);
  assert.equal(bodyU2.scores[0]!.total, 2);

  const s1 = randomUUID();
  await query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,'u1','codex','t','c','running',80,24)", [s1]);
  const agentToken = vault.issueToken("u1", s1);
  const cliRes = await fetch(`http://127.0.0.1:${port}/internal/agents/models/scorecard`, {
    method: "POST",
    headers: { Authorization: "Bearer " + agentToken, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(cliRes.status, 200);
  const cliBody = await cliRes.json() as { text: string };
  assert.match(cliBody.text, /gpt-5\.6-luna/);
  assert.match(cliBody.text, /100%/);
});
