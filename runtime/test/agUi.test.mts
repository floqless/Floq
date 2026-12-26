import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AgUiTokens, agUiTarget, agUiText } from "../dist/agUi.js";

test("AG-UI token creation stores only a hash and list/revoke are owner scoped", async () => {
  const rows = new Map<string, any>();
  let insertParams: unknown[] = [];
  const pool = { async query(sql: string, params: unknown[] = []) {
    if (sql.startsWith("SELECT id FROM agent_sessions")) return { rows: (params[1] as string[]).map((id) => ({ id })) };
    if (sql.startsWith("SELECT id, name, agent_ids")) return { rows: [...rows.values()].filter((r) => r.user_id === params[0] && !r.revoked_at) };
    if (sql.startsWith("INSERT INTO agui_tokens")) {
      insertParams = params;
      const row = { id: params[0], user_id: params[1], name: params[2], agent_ids: params[3], token_hash: params[4], created_at: new Date(), last_used_at: null };
      rows.set(String(params[0]), row); return { rows: [row], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE agui_tokens SET revoked_at")) {
      const row = rows.get(String(params[1]));
      if (!row || row.user_id !== params[0] || row.revoked_at) return { rows: [], rowCount: 0 };
      row.revoked_at = new Date(); return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE agui_tokens SET last_used_at")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("SELECT id,user_id,agent_ids")) return { rows: [...rows.values()].filter((r) => r.token_hash === params[0] && !r.revoked_at) };
    return { rows: [] };
  } };
  const tokens = new AgUiTokens(pool as never);
  const created = await tokens.create("owner", "Copilot", ["11111111-1111-4111-8111-111111111111"]);
  assert.match(created.secret, /^flq_agui_/);
  assert.equal(insertParams[4], createHash("sha256").update(created.secret).digest("hex"));
  assert.notEqual(insertParams[4], created.secret);
  assert.equal((await tokens.list("owner")).length, 1);
  assert.equal((await tokens.list("other")).length, 0);
  assert.deepEqual(await tokens.authenticate("Bearer " + created.secret), { userId: "owner", tokenId: created.token.id, agentIds: ["11111111-1111-4111-8111-111111111111"] });
  assert.equal(await tokens.revoke("other", created.token.id), false);
  assert.equal(await tokens.revoke("owner", created.token.id), true);
  assert.equal(await tokens.authenticate("Bearer " + created.secret), null);
});

test("AG-UI text events follow RUN_STARTED (sent by the server) with start/content/end/finished, once each", () => {
  const events = agUiText("answer", "thread", "run");
  assert.deepEqual(events.map((e) => e.type), ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
  assert.equal(events[3]!.threadId, "thread");
  assert.equal(events[1]!.delta, "answer");
});

test("an empty AG-UI reply finishes the run without an empty content event", () => {
  assert.deepEqual(agUiText("", "thread", "run").map((e) => e.type), ["RUN_FINISHED"]);
});

test("a bot's address is its latest chat, and a token reaches only what it names", async () => {
  const chats = [{ id: "c-new", bot_id: "nova" }, { id: "c-old", bot_id: "nova" }, { id: "solo", bot_id: null }]; // latest first
  const bots = [{ id: "nova", name: "Nova" }, { id: "fresh", name: "Fresh" }];
  const db = { async query(sql: string, params: unknown[]) {
    assert.equal(params[0], "owner");
    if (sql.includes("FROM floq_bots")) return { rows: bots.filter((b) => b.id === params[1]) };
    return { rows: chats.filter((c) => (sql.includes("bot_id=$2") ? c.bot_id : c.id) === params[1]).slice(0, 1) };
  } } as never;
  const target = (id: string, agentIds: string[] | null = null) => agUiTarget(db, { userId: "owner", agentIds }, id);
  assert.deepEqual(await target("nova"), { status: "ok", sessionId: "c-new" });
  assert.deepEqual(await target("c-old"), { status: "ok", sessionId: "c-old" });
  assert.deepEqual(await target("fresh"), { status: "no-chat", name: "Fresh" });
  assert.deepEqual(await target("other"), { status: "missing" });
  assert.deepEqual(await target("nova", ["nova"]), { status: "ok", sessionId: "c-new" });
  assert.deepEqual(await target("c-old", ["nova"]), { status: "ok", sessionId: "c-old" });
  assert.deepEqual(await target("nova", ["c-new"]), { status: "forbidden" });
  assert.deepEqual(await target("solo", ["nova"]), { status: "forbidden" });
});
