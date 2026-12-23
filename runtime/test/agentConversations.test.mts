import test from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_CONVERSATION_SQL, resolveClaudeConversationId, planFreshStart, canSwitchTo, endConversation, recordConversation, listConversations } from "../dist/agentConversations.js";
import { migrateApp } from "../dist/db.js";
import { closeAll, fakePool } from "./fixtures/plugins/pgPool.mts";

test("claude id resolves from the conversation row, falling back to the agent id", () => {
  assert.equal(resolveClaudeConversationId({ id: "a" }), "a");
  assert.equal(resolveClaudeConversationId({ id: "a", claude_conversation_id: null }), "a");
  assert.equal(resolveClaudeConversationId({ id: "a", claude_conversation_id: "b" }), "b");
});
test("fresh start for claude ends the current pointer and mints a new id", () => {
  const plan = planFreshStart("claude", "old", () => "new-uuid");
  assert.deepEqual(plan.endCurrent, { provider: "claude", providerSessionId: "old", reason: "fresh_start" });
  assert.equal(plan.newClaudeId, "new-uuid");
  assert.equal(plan.resume, false);
});
test("fresh start for codex clears the live pointer but keeps history", () => {
  const plan = planFreshStart("codex", "rollout-1");
  assert.equal(plan.newClaudeId, null);
  assert.equal(plan.pointerAfter, null);
  assert.equal(plan.endCurrent?.providerSessionId, "rollout-1");
  assert.equal(planFreshStart("codex", null).endCurrent, null);
});
test("switching is limited to the agent's provider", () => {
  assert.equal(canSwitchTo("claude", { provider: "claude", endedReason: "fresh_start" }), true);
  assert.equal(canSwitchTo("claude", { provider: "codex", endedReason: null }), false);
});
test("recordConversation supersedes the old current pointer then inserts", async () => {
  const calls: string[] = [];
  await recordConversation({ query: async (t: string, v?: unknown[]) => { calls.push(t.split(" ")[0] + ":" + JSON.stringify(v)); return { rows: [] }; } }, "s", "codex", "x");
  assert.equal(calls.length, 2);
  assert.match(calls[0]!, /^UPDATE/);
  assert.match(calls[1]!, /^INSERT/);
});
test("listConversations maps rows", async () => {
  const rows = await listConversations({ query: async () => ({ rows: [{ id: 3, provider: "claude", provider_session_id: "p", started_at: "2026-11-18T00:00:00Z", ended_reason: null }] }) }, "s");
  assert.deepEqual(rows, [{ id: "3", provider: "claude", providerSessionId: "p", startedAt: "2026-11-18T00:00:00.000Z", endedReason: null, current: true }]);
});

test("a runtime restart keeps the conversation of an agent that moved from Codex to Claude", async (t) => {
  const { pool, addUser } = await fakePool();
  t.after(closeAll);
  await addUser("owner");
  const agent = async (id: string) => { await pool.query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1, 'owner', 'claude', 'A', '/w', 'sleeping', 80, 24)", [id]); return id; };
  const current = async (id: string) => (await pool.query("SELECT " + CLAUDE_CONVERSATION_SQL + " AS c FROM agent_sessions s WHERE s.id = $1", [id])).rows[0].c;
  const [moved, broken, repaired, legacy, native] = await Promise.all(["1", "2", "3", "4", "5"].map((n) => agent(n.repeat(8) + "-bbbb-4ccc-8ddd-eeeeeeeeeeee")));

  await recordConversation(pool, moved!, "claude", "moved-conv");
  // Already hit by the old backfill: a newer row with the agent id.
  await recordConversation(pool, broken!, "claude", "broken-conv");
  await pool.query("INSERT INTO agent_conversations (session_id, provider, provider_session_id) VALUES ($1, 'claude', $1::text)", [broken]).catch(async () => pool.query("INSERT INTO agent_conversations (session_id, provider, provider_session_id) SELECT id, 'claude', id::text FROM agent_sessions WHERE id = $1", [broken]));
  assert.equal(await current(broken!), broken);
  // Recovered by hand: Start fresh, then back to the earlier conversation from the history menu.
  await recordConversation(pool, repaired!, "claude", "repaired-conv");
  await pool.query("INSERT INTO agent_conversations (session_id, provider, provider_session_id) SELECT id, 'claude', id::text FROM agent_sessions WHERE id = $1", [repaired]);
  await endConversation(pool, repaired!, "claude", repaired!, "fresh_start");
  await recordConversation(pool, repaired!, "claude", "blank-conv");
  const target = (await listConversations(pool, repaired!)).find((c) => c.providerSessionId === "repaired-conv")!;
  assert.equal(target.current, false, "the history menu offers it");
  await pool.query("UPDATE agent_conversations SET ended_reason = 'switched' WHERE session_id = $1 AND provider = 'claude' AND ended_reason IS NULL AND id <> $2", [repaired, target.id]);
  await pool.query("UPDATE agent_conversations SET ended_reason = NULL WHERE id = $1", [target.id]);
  // Created on Claude, then given a second conversation and switched back to the first.
  await recordConversation(pool, native!, "claude", native!);
  await recordConversation(pool, native!, "claude", "native-second");
  await pool.query("UPDATE agent_conversations SET ended_reason = CASE WHEN provider_session_id = $1::text THEN NULL ELSE 'switched' END WHERE session_id::text = $1", [native]);

  for (let boot = 0; boot < 2; boot++) {
    await migrateApp(pool as never);
    assert.equal(await current(moved!), "moved-conv");
    assert.equal(await current(broken!), "broken-conv");
    assert.equal(await current(repaired!), "repaired-conv");
    assert.equal(await current(legacy!), legacy);
    assert.equal(await current(native!), native);
  }
});
