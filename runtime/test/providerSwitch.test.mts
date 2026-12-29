import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "../dist/manager.js";
import { createRuntimeServer } from "../dist/server.js";
import { runtimeCapabilities } from "../dist/capabilities.js";
import { conflict } from "../dist/errors.js";
import { fakePool, closeAll } from "./fixtures/plugins/pgPool.mts";
import { createNetServer } from "./fixtures/plugins/freePort.mts";

const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const otherId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const reserveId = "99999999-1111-4111-8111-999999999999";
const providers = Object.fromEntries(["claude", "codex", "opencode", "antigravity", "shell"].map((provider) => [provider, process.execPath]));

test("provider switching preserves agent metadata, history and other rows through success and rollback", async (t) => {
  const { pool, addUser } = await fakePool();
  t.after(closeAll);
  await addUser("owner");
  await addUser("stranger");
  await pool.query(
    `INSERT INTO agent_sessions (id, user_id, provider, title, cwd, branch, role, lead, model, provider_session_id, fallback_state, state, cols, rows)
     VALUES ($1, 'owner', 'codex', 'Builder', '/workspace', 'feature', 'implementer', TRUE, 'gpt-test', 'old-codex', '{"sample":true}', 'sleeping', 80, 24),
            ($2, 'owner', 'antigravity', 'Peer', '/workspace', 'main', NULL, FALSE, NULL, 'other-conversation', NULL, 'sleeping', 80, 24)`,
    [id, otherId],
  );
  await pool.query(
    `INSERT INTO agent_conversations (session_id, provider, provider_session_id)
     VALUES ($1, 'codex', 'old-codex'), ($1, 'opencode', 'prior-opencode'), ($2, 'antigravity', 'other-conversation')`,
    [id, otherId],
  );

  const events: unknown[][] = [];
  let failLaunch = false;
  let createLive = false;
  const manager = Object.create(SessionManager.prototype);
  Object.assign(manager, {
    pool, config: { providers, models: {} }, lifecycle: { assertOpen() {} }, live: new Map(), stoppingSessions: new Map(),
    manualProviderSwitches: new Set(), restartTasks: new Map(), resumeTasks: new Map(), intentionalSleep: new Set(),
    actualModels: new Map(),
    providerModelList: async () => [{ id: "gpt-test" }],
    assertProviderConnected: async (_user, provider, account) => {
      events.push(["credential", provider, account]);
      if (provider === "antigravity") throw conflict("Connect Antigravity", "provider_not_connected");
    },
    stopForConversationChange: async (sid) => { events.push(["stop", sid]); manager.live.delete(sid); },
    buildSummaryPrompt: async (_user, row, pointer) => { events.push(["summary", row.provider, pointer]); return "Existing task summary"; },
    writeHandoffFile: async (_user, name, content) => {
      assert.match(name, /^[\w-]+\.md$/);
      events.push(["handoff", content]);
      return "/home/agent/.floq/handoff/" + name;
    },
    waitReady: async () => undefined,
    resumeOnce: async (_user, _profile, sid, strict, options) => {
      assert.equal(strict === true, switching);
      const stored = await manager.row(sid, "owner");
      events.push(["launch", stored.provider, stored.provider_session_id, stored.claude_conversation_id, options]);
      if (failLaunch) throw new Error("spawn fixture failed");
      const summary = { ...(await manager.get(sid, "owner")), state: "running" };
      if (createLive) manager.live.set(sid, { provider: stored.provider, userId: "owner", isAlive: true, toSummary: () => summary });
      return summary;
    },
  });
  // A switch by hand must know that it started; a plain wake need not.
  let switching = true;
  const change = (to, userId = "owner") => manager.manualSwitchProvider(userId, {}, id, to);
  const stored = () => manager.row(id, "owner");
  const history = () => manager.conversations(id, "owner");

  await assert.rejects(change({ provider: "claude" }, "stranger"), { status: 404 });
  await assert.rejects(change({ provider: "shell" }), { code: "invalid_provider" });
  await assert.rejects(change({ provider: "opencode", model: "missing" }), { code: "invalid_model" });
  await assert.rejects(change({ provider: "antigravity" }), { code: "provider_not_connected" });
  manager.live.set(id, { userId: "owner", isAlive: true, state: "running", lastInputAt: Date.now() });
  manager.readAgentTurn = () => ({ status: "working", mtimeMs: Date.now() });
  await assert.rejects(change({ provider: "claude" }), { code: "session_busy" });
  manager.live.delete(id);
  assert.ok(events.every(([kind]) => kind === "credential"), "validation never stops the source or writes a handoff");

  // The user can force it: the working agent is stopped once and its Codex conversation is resumed on the other account.
  const working = { userId: "owner", isAlive: true, state: "running", provider: "codex", lastInputAt: Date.now() };
  manager.live.set(id, working);
  await assert.rejects(change({ provider: "codex", codexAccountId: reserveId, force: "yes" }), { code: "invalid_force" });
  await assert.rejects(change({ provider: "codex", codexAccountId: reserveId }), { code: "session_busy" });
  manager.stoppingSessions.set(id, { hasExited: false });
  await assert.rejects(change({ provider: "codex", codexAccountId: reserveId, force: true }), { code: "session_busy" }, "a process that is still stopping is never raced");
  manager.stoppingSessions.delete(id);
  assert.equal(events.filter(([kind]) => kind === "stop").length, 0);
  const forced = await change({ provider: "codex", codexAccountId: reserveId, force: true });
  assert.equal(forced.codexAccountId, reserveId);
  assert.equal(events.filter(([kind]) => kind === "stop").length, 1);
  assert.equal((await stored()).provider_session_id, "old-codex");
  await pool.query("UPDATE agent_sessions SET codex_account_id = NULL WHERE id = $1", [id]);
  events.length = 0;

  const same = await change({ provider: "codex", codexAccountId: reserveId });
  assert.deepEqual([same.id, same.model, same.codexAccountId], [id, "gpt-test", reserveId]);
  assert.equal((await stored()).provider_session_id, "old-codex");
  assert.deepEqual(events.at(-1)?.[4], { fresh: false, prompt: undefined });
  assert.equal((await history()).find((row) => row.provider === "codex").current, true);

  createLive = true;
  const source = { userId: "owner", isAlive: true, state: "running", provider: "codex", lastInputAt: Date.now() };
  manager.live.set(id, source);
  const automatic = { codexAccountId: "primary", fromCodexAccountId: reserveId, fromLaunch: source, expectedLastInputAt: source.lastInputAt };
  await assert.rejects(manager.switchCodexAccountForFallback("owner", {}, id, { ...automatic, expectedLastInputAt: 0 }), { code: "session_busy" });
  const beforeFallback = events.length;
  const replacement = await manager.switchCodexAccountForFallback("owner", {}, id, automatic);
  assert.notEqual(replacement, source);
  assert.equal(replacement.toSummary().codexAccountId, "primary");
  const automaticLaunches = events.slice(beforeFallback).filter(([kind]) => kind === "launch");
  assert.equal(automaticLaunches.length, 1);
  assert.equal(automaticLaunches[0][2], "old-codex");
  assert.deepEqual(automaticLaunches[0][4], { fresh: false, prompt: undefined });
  manager.live.delete(id);
  createLive = false;

  const claude = await change({ provider: "claude" });
  assert.deepEqual([claude.id, claude.title, claude.cwd, claude.branch, claude.role], [id, "Builder", "/workspace", "feature", "implementer"]);
  const claudeId = (await stored()).claude_conversation_id;
  assert.ok(claudeId && claudeId !== id);
  assert.equal((await stored()).provider_session_id, null);
  assert.equal((await history()).find((row) => row.provider === "codex").endedReason, "provider_switch");
  assert.match(events.at(-1)?.[4].prompt, /\/home\/agent\/\.floq\/handoff\//);
  assert.ok(events.some(([kind, text]) => kind === "handoff" && String(text).includes("Existing task summary")));
  assert.equal(events.filter(([kind]) => kind === "handoff").at(-1)?.[1], "# Provider handoff\n\nSource provider: codex\nWorking directory: /workspace\n\nExisting task summary");
  // Another model of the same provider: the same conversation goes on, nothing is handed over.
  const handoffs = events.filter(([kind]) => kind === "handoff").length;
  manager.providerModelList = async () => [{ id: "opus", label: "Opus" }];
  const opus = await change({ provider: "claude", model: "opus" });
  assert.equal(opus.model, "opus");
  assert.deepEqual([(await stored()).claude_conversation_id, events.at(-1)[4].fresh, events.at(-1)[4].prompt], [claudeId, false, undefined]);
  assert.equal(events.filter(([kind]) => kind === "handoff").length, handoffs);
  const launches = events.length;
  await change({ provider: "claude", model: "opus" });
  assert.equal(events.length, launches, "the model it already runs on changes nothing");
  await change({ provider: "claude", model: null });
  assert.equal((await stored()).model, null);

  failLaunch = true;
  await assert.rejects(change({ provider: "opencode" }), { code: "provider_switch_failed" });
  assert.deepEqual([(await stored()).provider, (await stored()).claude_conversation_id, (await stored()).state], ["claude", claudeId, "sleeping"]);
  assert.equal((await history()).find((row) => row.provider === "claude").current, true);
  assert.equal((await history()).find((row) => row.provider === "opencode").current, true, "rollback restores prior target history");
  const peer = await manager.row(otherId, "owner");
  assert.deepEqual([peer.provider, peer.provider_session_id, peer.title], ["antigravity", "other-conversation", "Peer"]);
  assert.ok(events.filter(([kind]) => kind === "stop").every(([, sid]) => sid === id));

  failLaunch = false;
  const open = await change({ provider: "opencode" });
  assert.equal(open.provider, "opencode");
  assert.equal((await stored()).provider_session_id, null, "fresh launch does not inherit the source pointer");

  // Its bot was switched elsewhere: a sleeping chat takes that at its next start and is told where the conversation is.
  manager.subagents = undefined;
  switching = false;
  const wakeOn = async (provider) => {
    await pool.query("UPDATE agent_sessions SET next_provider = $2 WHERE id = $1", [id, JSON.stringify({ provider, model: null })]);
    await manager.resume("owner", {}, id);
    const row = await stored();
    return [row.provider, row.next_provider, manager.bootNotices.get(id) !== undefined];
  };
  assert.deepEqual(await wakeOn("claude"), ["claude", null, true]);
  assert.match(JSON.stringify(manager.bootNotices.get(id)), /from opencode to claude.*handoff/);
  manager.bootNotices.delete(id);
  assert.deepEqual(await wakeOn("antigravity"), ["claude", null, false], "one that is not connected changes nothing and is not tried again");
});

test("provider route is advertised and accepts only authenticated user requests", async (t) => {
  assert.ok(runtimeCapabilities().includes("session-provider-switch"));
  const calls: unknown[][] = [];
  const port = await createNetServer();
  const server = createRuntimeServer({
    config: { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 16_384, providers, version: "test" },
    manager: { manualSwitchProvider: async (...args) => { calls.push(args); return { id, provider: "codex" }; } },
    pool: { query: async () => ({ rows: [] }) },
    auth: { api: { getSession: async ({ headers }) => headers.get("authorization") === "Bearer signed-in" ? { user: { id: "owner" } } : null } },
    settings: { profile: async () => ({}) }, gitReview: {},
  } as never);
  await server.listen();
  t.after(() => server.close());
  const post = (token: string, body: unknown) => fetch(`http://127.0.0.1:${port}/v1/sessions/${id}/provider`, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await post("bad-token", { provider: "codex" })).status, 401);
  assert.equal((await post("signed-in", null)).status, 400);
  const response = await post("signed-in", { provider: "codex", model: null, codexAccountId: "primary" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { session: { id, provider: "codex" } });
  assert.deepEqual(calls.map((args) => args.slice(0, 4)), [["owner", {}, id, { provider: "codex", model: null, codexAccountId: "primary" }]]);
});
