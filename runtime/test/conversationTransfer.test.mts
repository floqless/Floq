import assert from "node:assert/strict";
import test from "node:test";
import { ConversationTransferService } from "../dist/conversationTransfer.js";
import { SessionManager } from "../dist/manager.js";
import { RESUME_SUMMARY_PREFIX } from "../dist/resumeSummary.js";
import { closeAll, fakePool } from "./fixtures/plugins/pgPool.mts";
import { createRuntimeServer } from "../dist/server.js";
import { createNetServer } from "./fixtures/plugins/freePort.mts";

const source = {
  sessionId: "source", conversationId: "42", provider: "claude", providerConversationId: "claude-thread",
  startedAt: "2026-12-01T00:00:00.000Z", title: "Source Agent", projectId: "project-a", summary: "## Progress\nImplemented the parser.",
};

function fixture() {
  const calls: Array<[string, ...unknown[]]> = [];
  let target = { id: "target", title: "Target Agent", projectId: "project-a", currentConversationId: "t1", busy: false, pendingPrompt: false };
  const service = new ConversationTransferService({
    source: async (_user, sid, cid) => { calls.push(["source", sid, cid]); return source; },
    target: async () => target,
    create: async (_user, input) => { calls.push(["create", input]); return { id: "new-target", title: input.title ?? "New" }; },
    writeHandoff: async (_user, name, text) => { calls.push(["write", name, text]); return "/home/agent/.floq/handoff/" + name; },
    startFresh: async (_user, id, text) => { calls.push(["fresh", id, text]); target.currentConversationId = "t2"; },
    deliver: async (_user, id, from, text) => { calls.push(["deliver", id, from, text]); return "delivered"; },
    hasPending: async () => false,
  }, () => Date.parse("2026-12-16T00:00:00.000Z"));
  return { service, calls, setTarget: (next: typeof target) => { target = next; } };
}

test("preview reads the requested archived source conversation and returns redacted capped draft", async () => {
  const { service, calls } = fixture();
  const preview = await service.preview("u", "source", "42", { targetSessionId: "target", mode: "merge" });
  assert.deepEqual(calls[0], ["source", "source", "42"]);
  assert.equal(preview.modes.includes("fresh"), true);
  assert.match(preview.draft, /Handed over from Source Agent \(claude\), conversation started 2026-12-01/);
  assert.match(preview.draft, /Implemented the parser/);
  assert.ok(preview.draft.length <= 20_000);
  assert.ok(!preview.draft.includes("sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"));
});

test("an archived source uses the explicitly selected historical provider conversation", async (t) => {
  const { pool, addUser } = await fakePool();
  t.after(closeAll);
  await addUser("owner");
  const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  await pool.query(`INSERT INTO agent_sessions (id, user_id, provider, title, cwd, archived_at, state, cols, rows, provider_session_id)
    VALUES ($1, 'owner', 'codex', 'Archived Builder', '/workspace', now(), 'sleeping', 80, 24, 'current-codex')`, [sessionId]);
  const inserted = await pool.query(`INSERT INTO agent_conversations (session_id, provider, provider_session_id, ended_reason)
    VALUES ($1, 'claude', 'historical-claude', 'fresh_start'), ($1, 'codex', 'current-codex', NULL) RETURNING id`, [sessionId]);
  const manager = Object.create(SessionManager.prototype) as SessionManager;
  let selected: unknown[] = [];
  Object.assign(manager, { pool, buildSummaryPrompt: async (_user: string, row: { provider: string; claude_conversation_id?: string }, pointer: string) => {
    selected = [row.provider, pointer, row.claude_conversation_id];
    return `${RESUME_SUMMARY_PREFIX}\n\nHistorical summary`;
  } });
  const selectedConversationId = String(inserted.rows[0].id);
  const result = await manager.conversationTransferSource("owner", sessionId, selectedConversationId);
  assert.deepEqual(selected, ["claude", "historical-claude", "historical-claude"]);
  assert.equal(result.providerConversationId, "historical-claude");
  assert.equal(result.summary, "Historical summary");
  assert.equal(result.title, "Archived Builder");
});

test("fresh rotates the target conversation and supplies reviewed handoff as its first prompt", async () => {
  const { service, calls } = fixture();
  const preview = await service.preview("u", "source", "42", { targetSessionId: "target", mode: "fresh" });
  const receipt = await service.transfer("u", "source", "42", { token: preview.token, text: "reviewed fresh", mode: "fresh", idempotencyKey: "transfer-fresh-key-0001" });
  assert.match(String(calls.find((call) => call[0] === "fresh")?.[2]), /Read the reviewed handoff at \/home\/agent\/\.floq\/handoff\/transfer-/);
  assert.equal(calls.find((call) => call[0] === "write")?.[2], "Handed over from Source Agent (claude), conversation started 2026-12-01\n\nreviewed fresh");
  assert.equal(calls.some((call) => call[0] === "deliver"), false);
  assert.deepEqual(receipt.receipt, { sourceSessionId: "source", sourceConversationId: "42", mode: "fresh", deliveredAt: "2026-12-16T00:00:00.000Z" });
});

test("merge delivers reviewed handoff once to current target conversation", async () => {
  const { service, calls } = fixture();
  const preview = await service.preview("u", "source", "42", { targetSessionId: "target", mode: "merge" });
  await service.transfer("u", "source", "42", { token: preview.token, text: "reviewed merge", mode: "merge", idempotencyKey: "transfer-merge-key-0001" });
  assert.deepEqual(calls.find((call) => call[0] === "deliver"), ["deliver", "target", { id: "source", title: "Source Agent" }, "Handed over from Source Agent (claude), conversation started 2026-12-01\n\nreviewed merge"]);
  assert.equal(calls.some((call) => call[0] === "write"), false);
});

test("busy and pending-prompt targets are rejected with 409", async () => {
  const { service, setTarget } = fixture();
  setTarget({ id: "target", title: "Target", projectId: "project-a", currentConversationId: "t1", busy: true, pendingPrompt: false });
  await assert.rejects(service.preview("u", "source", "42", { targetSessionId: "target", mode: "merge" }), { status: 409 });
});

test("a changed target conversation makes the preview token stale", async () => {
  const { service, setTarget } = fixture();
  const preview = await service.preview("u", "source", "42", { targetSessionId: "target", mode: "merge" });
  setTarget({ id: "target", title: "Target Agent", projectId: "project-a", currentConversationId: "t2", busy: false, pendingPrompt: false });
  await assert.rejects(service.transfer("u", "source", "42", { token: preview.token, text: "handoff", mode: "merge", idempotencyKey: "transfer-stale-key-0001" }), { status: 409 });
});

test("retry with the same idempotency key returns the receipt without delivering twice", async () => {
  const { service, calls } = fixture();
  const preview = await service.preview("u", "source", "42", { targetSessionId: "target", mode: "merge" });
  const input = { token: preview.token, text: "reviewed merge", mode: "merge" as const, idempotencyKey: "transfer-retry-key-0001" };
  const first = await service.transfer("u", "source", "42", input);
  const second = await service.transfer("u", "source", "42", input);
  assert.deepEqual(second, first);
  assert.equal(calls.filter((call) => call[0] === "deliver").length, 1);
});

test("a fresh handoff draft redacts secrets and enforces the shared cap", async () => {
  const { service } = fixture();
  const hugeSource = { ...source, summary: "secret sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 " + "x".repeat(25_000) };
  const freshService = new ConversationTransferService({
    source: async () => hugeSource, target: async () => null,
    create: async (_user, input) => { assert.match(input.prompt, /Read the reviewed handoff at/); return { id: "new" }; },
    writeHandoff: async (_user, name, text) => { assert.ok(text.length <= 20_000); return "/home/agent/.floq/handoff/" + name; },
    startFresh: async () => undefined, deliver: async () => "delivered", hasPending: async () => false,
  });
  const preview = await freshService.preview("u", "source", "42", { targetSessionId: null, mode: "fresh", newAgent: { provider: "codex" } });
  assert.ok(preview.draft.length <= 20_000);
  assert.ok(!preview.draft.includes("sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"));
  await freshService.transfer("u", "source", "42", { token: preview.token, text: preview.draft, mode: "fresh", idempotencyKey: "transfer-new-agent-key-01" });
});

test("the authenticated transfer routes expose preview and commit contracts", async (t) => {
  const port = await createNetServer();
  const sourceSessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const targetSessionId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
  const server = createRuntimeServer({
    config: { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 30_000, providers: {}, version: "test" },
    manager: {
      conversationTransferSource: async () => source,
      conversationTransferTarget: async () => ({ id: targetSessionId, title: "Target Agent", projectId: "project-a", currentConversationId: "t1", busy: false, pendingPrompt: false }),
      writeHandoffFile: async (_user: string, name: string) => "/home/agent/.floq/handoff/" + name,
    },
    orchestrator: { deliverSystem: async () => "delivered" },
    pool: { query: async () => ({ rows: [] }) },
    auth: { api: { getSession: async ({ headers }: { headers: Headers }) => headers.get("authorization") === "Bearer signed-in" ? { user: { id: "owner" } } : null } },
    settings: { profile: async () => ({}) },
  } as never);
  await server.listen();
  t.after(() => server.close());
  const route = `/v1/sessions/${sourceSessionId}/conversations/42`;
  const post = (path: string, body: unknown, auth = "signed-in") => fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST", headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await post(route + "/transfer-preview", { targetSessionId: targetSessionId, mode: "merge" }, "bad-token")).status, 401);
  const previewResponse = await post(route + "/transfer-preview", { targetSessionId, mode: "merge" });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as { modes: string[]; warnings: string[]; draft: string; token: string };
  assert.deepEqual(preview.modes, ["fresh", "merge"]);
  assert.equal(preview.warnings.length, 0);
  const transferResponse = await post(route + "/transfer", { token: preview.token, text: "edited handoff", mode: "merge", idempotencyKey: "route-transfer-key-001" });
  assert.equal(transferResponse.status, 200);
  const transfer = await transferResponse.json() as { targetSessionId: string; receipt: { sourceConversationId: string; mode: string } };
  assert.equal(transfer.targetSessionId, targetSessionId);
  assert.deepEqual(transfer.receipt, { sourceSessionId: sourceSessionId, sourceConversationId: "42", mode: "merge", deliveredAt: transfer.receipt.deliveredAt });
});

