import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";
import { Channels, parseThreadStatus } from "../src/channels.ts";
import { ChannelThreads } from "../src/channelThreads.ts";

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
async function fixture(t: test.TestContext, reply = () => "ok") {
  const db = new PGlite(); t.after(() => db.close());
  const txSql: string[] = [];
  const query = async (sql: string, params?: unknown[]) => { if (!params?.length) { const all = await db.exec(sql); const last = all[all.length - 1]; return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 }; } const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; };
  const pool = { query, async connect() { return { async query(sql: string, params?: unknown[]) { txSql.push(sql); return query(sql, params); }, release() {} }; } };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY); INSERT INTO "user" VALUES ('u1')`);
  await migrateApp(pool as never);
  for (let i = 0; i < 2; i++) await pool.query("INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows) VALUES($1,'u1','claude',$2,'/tmp','sleeping',80,24)", [ids[i], ["Lead", "Writer"][i]]);
  const delivered: Array<{ target: string; prompt: string }> = [];
  const manager = { readAgentTurn() { return { prompts: 0 }; }, findLive() { return undefined; } };
  const orch = { async deliverSystem(_u: string, target: string, _f: unknown, prompt: string) { delivered.push({ target, prompt }); return "delivered" as const; }, async watchChannelTurn() { return { status: "done" as const, output: reply() }; } };
  const channels = new Channels(pool as never, manager as never, orch as never);
  const threads = new ChannelThreads(pool as never, channels);
  const channel = (await channels.create("u1", { name: "Build", memberIds: ids, ownerId: ids[0] })).channel;
  return { pool, channels, threads, delivered, channel, txSql };
}
async function waitUntil(fn: () => Promise<boolean> | boolean) { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail("timeout"); }
const tmsgs = async (f: Awaited<ReturnType<typeof fixture>>, tid: string) => (await f.channels.messages("u1", f.channel.id, 0, 100, tid)).messages;

test("parseThreadStatus extracts the STATUS line", () => {
  assert.deepEqual(parseThreadStatus("all good\nSTATUS: done"), { body: "all good", status: "done" });
  assert.deepEqual(parseThreadStatus("hmm"), { body: "hmm", status: null });
});

test("thread create routes to owner, posts reply in thread, status in_progress then done, main timeline untouched", async (t) => {
  const f = await fixture(t, () => "finished\nSTATUS: done");
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "Fix bug", body: "please fix" });
  assert.equal(thread.position, 1);
  await waitUntil(async () => (await f.threads.list("u1", f.channel.id)).threads[0]?.status === "done");
  assert.match(f.delivered[0]!.prompt, new RegExp("\\[Channel #Build > Thread: Fix bug \\(" + thread.id + "\\)\\]"));
  const m = await tmsgs(f, thread.id);
  assert.ok(m.some((x) => x.authorKind === "agent" && x.body === "finished"));
  assert.ok(m.some((x) => x.authorKind === "system" && x.body.includes("open → in_progress")));
  assert.ok(m.some((x) => x.authorKind === "system" && x.body.includes("in_progress → done")));
  assert.equal((await f.channels.messages("u1", f.channel.id)).messages.length, 0);
  const listed = (await f.threads.listAll("u1", null, "done")).threads;
  assert.equal(listed.length, 1); assert.ok(listed[0]!.messageCount >= 3); assert.ok(listed[0]!.lastMessageAt);
});

test("thread routing prefers mentions, then assignee, then owner", async (t) => {
  const f = await fixture(t);
  const a = await f.threads.create("u1", f.channel.id, { title: "A", body: "hi", assigneeId: ids[1] });
  await waitUntil(() => f.delivered.length === 1); assert.equal(f.delivered[0]!.target, ids[1]);
  await f.channels.postUser("u1", f.channel.id, "@Lead look", a.thread.id);
  await waitUntil(() => f.delivered.length === 2); assert.equal(f.delivered[1]!.target, ids[0]);
});

test("reassign delivers the last user message to the new assignee", async (t) => {
  const f = await fixture(t);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "R", body: "do it" });
  await waitUntil(() => f.delivered.length === 1);
  await f.threads.patch("u1", f.channel.id, thread.id, { assigneeId: ids[1] });
  await waitUntil(() => f.delivered.length === 2);
  assert.equal(f.delivered[1]!.target, ids[1]); assert.match(f.delivered[1]!.prompt, /do it/);
});

test("clearing an assignee replays the last user message to the channel owner", async (t) => {
  const f = await fixture(t);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "Return to owner", body: "please handle", assigneeId: ids[1] });
  await waitUntil(() => f.delivered.length === 1);
  await f.threads.patch("u1", f.channel.id, thread.id, { assigneeId: null });
  await waitUntil(() => f.delivered.length === 2);
  assert.equal(f.delivered[1]!.target, ids[0]);
  assert.match(f.delivered[1]!.prompt, /please handle/);
});

test("paused channel stores messages and delivers on resume, in order", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  await f.channels.postUser("u1", f.channel.id, "one"); await f.channels.postUser("u1", f.channel.id, "two");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(f.delivered.length, 0);
  assert.equal((await f.channels.messages("u1", f.channel.id)).messages.filter((m) => m.authorKind === "user").length, 2);
  await f.channels.patch("u1", f.channel.id, { paused: false });
  await waitUntil(() => f.delivered.length === 2);
  assert.match(f.delivered[0]!.prompt, /one/); assert.match(f.delivered[1]!.prompt, /two/);
});

test("paused deliveries survive a Channels restart and resume in order", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  await f.channels.postUser("u1", f.channel.id, "restart one");
  await f.channels.postUser("u1", f.channel.id, "restart two");
  const restarted = new Channels(f.pool as never, { readAgentTurn() { return { prompts: 0 }; }, findLive() { return undefined; } } as never, {
    async deliverSystem(_u: string, target: string, _from: unknown, prompt: string) { f.delivered.push({ target, prompt }); return "delivered" as const; },
    async watchChannelTurn() { return { status: "done" as const, output: "ok" }; },
  } as never);
  assert.equal(f.delivered.length, 0);
  await restarted.patch("u1", f.channel.id, { paused: false });
  await waitUntil(() => f.delivered.length === 2);
  assert.match(f.delivered[0]!.prompt, /restart one/);
  assert.match(f.delivered[1]!.prompt, /restart two/);
});

test("a target delivery waiting behind another turn is held when the channel is paused", async (t) => {
  const f = await fixture(t);
  let finishFirst!: () => void;
  const firstTurn = new Promise<void>((resolve) => { finishFirst = resolve; });
  let started = 0;
  (f.channels as unknown as { orchestrator: unknown }).orchestrator = {
    async deliverSystem(_u: string, target: string, _from: unknown, prompt: string) { f.delivered.push({ target, prompt }); started++; return "delivered" as const; },
    async watchChannelTurn() { if (started === 1) await firstTurn; return { status: "done" as const, output: "ok" }; },
  };
  await f.channels.postUser("u1", f.channel.id, "first");
  await waitUntil(() => f.delivered.length === 1);
  await f.channels.postUser("u1", f.channel.id, "second");
  await waitUntil(async () => Number((await f.pool.query("SELECT count(*) AS n FROM floq_channel_pending_deliveries WHERE channel_id=$1", [f.channel.id])).rows[0]?.n) === 1);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  finishFirst();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.delivered.length, 1);
  await f.channels.patch("u1", f.channel.id, { paused: false });
  await f.channels.postUser("u1", f.channel.id, "third");
  await waitUntil(() => f.delivered.length >= 3);
  assert.match(f.delivered[1]!.prompt, /second/);
  assert.match(f.delivered[2]!.prompt, /third/);
});

test("archived channels retain pending deliveries until restored", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  await f.channels.postUser("u1", f.channel.id, "wait for restore");
  await f.channels.patch("u1", f.channel.id, { archived: true });
  await f.channels.patch("u1", f.channel.id, { paused: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.delivered.length, 0);
  await f.channels.patch("u1", f.channel.id, { archived: false });
  await waitUntil(() => f.delivered.length === 1);
  assert.match(f.delivered[0]!.prompt, /wait for restore/);
});

test("recoverPending requeues ready durable deliveries after restart", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  await f.channels.postUser("u1", f.channel.id, "recover after resume crash");
  await f.pool.query("UPDATE floq_channels SET paused=FALSE WHERE id=$1", [f.channel.id]);
  const stillPaused = (await f.channels.create("u1", { name: "Paused", memberIds: ids, ownerId: ids[0] })).channel;
  await f.channels.patch("u1", stillPaused.id, { paused: true });
  await f.channels.postUser("u1", stillPaused.id, "remain paused");
  const archived = (await f.channels.create("u1", { name: "Archived", memberIds: ids, ownerId: ids[0] })).channel;
  await f.channels.patch("u1", archived.id, { paused: true });
  await f.channels.postUser("u1", archived.id, "remain archived");
  await f.channels.patch("u1", archived.id, { archived: true, paused: false });
  const restarted = new Channels(f.pool as never, { readAgentTurn() { return { prompts: 0 }; }, findLive() { return undefined; } } as never, {
    async deliverSystem(_u: string, target: string, _from: unknown, prompt: string) { f.delivered.push({ target, prompt }); return "delivered" as const; },
    async watchChannelTurn() { return { status: "done" as const, output: "ok" }; },
  } as never);
  await restarted.recoverPending();
  await waitUntil(() => f.delivered.length === 1);
  assert.match(f.delivered[0]!.prompt, /recover after resume crash/);
  assert.equal(f.delivered.some((item) => /remain (paused|archived)/.test(item.prompt)), false);
});

test("pending agent handoffs retain the 20-hop cap across restart", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { paused: true });
  await f.channels.postUser("u1", f.channel.id, "handoff");
  await f.pool.query("UPDATE floq_channel_pending_deliveries SET from_session_id=$2,root_hops=20 WHERE channel_id=$1", [f.channel.id, ids[1]]);
  await f.pool.query("UPDATE floq_channels SET paused=FALSE WHERE id=$1", [f.channel.id]);
  const restarted = new Channels(f.pool as never, { readAgentTurn() { return { prompts: 0 }; }, findLive() { return undefined; } } as never, {
    async deliverSystem(_u: string, target: string, _from: unknown, prompt: string) { f.delivered.push({ target, prompt }); return "delivered" as const; },
    async watchChannelTurn() { return { status: "done" as const, output: "ok" }; },
  } as never);
  await restarted.recoverPending();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.delivered.length, 0);
  const messages = (await f.channels.messages("u1", f.channel.id)).messages;
  assert.ok(messages.some((m) => m.body.includes("20 agent-to-agent handoffs")));
});

test("null owner posts the pick-an-owner system message", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { ownerId: null });
  await f.channels.postUser("u1", f.channel.id, "hello");
  const m = (await f.channels.messages("u1", f.channel.id)).messages;
  assert.ok(m.some((x) => x.authorKind === "system" && x.body === "Pick an owner or @mention an agent"));
  assert.equal(f.delivered.length, 0);
});

test("a channel with no active members still stores an unrouteable user message and owner hint", async (t) => {
  const f = await fixture(t);
  await f.channels.patch("u1", f.channel.id, { ownerId: null });
  await f.pool.query("UPDATE agent_sessions SET archived_at=now() WHERE id=ANY($1::uuid[])", [ids.slice(0, 2)]);
  const { message } = await f.channels.postUser("u1", f.channel.id, "please help");
  assert.equal(message.body, "please help");
  const messages = (await f.channels.messages("u1", f.channel.id)).messages;
  assert.ok(messages.some((m) => m.id === message.id && m.authorKind === "user"));
  assert.ok(messages.some((m) => m.authorKind === "system" && m.body === "Pick an owner or @mention an agent"));
  assert.equal(f.delivered.length, 0);
});

test("reactions add and remove, returning the message", async (t) => {
  const f = await fixture(t);
  const { message } = await f.channels.postUser("u1", f.channel.id, "hi");
  const a = await f.threads.react("u1", f.channel.id, message.id as string, "👍", true);
  assert.deepEqual(a.message.reactions, { "👍": ["user"] });
  const b = await f.threads.react("u1", f.channel.id, message.id as string, "👍", false);
  assert.deepEqual(b.message.reactions, {});
});

test("future run_at defers delivery until tick", async (t) => {
  const f = await fixture(t);
  const when = new Date(Date.now() + 60_000);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "Later", body: "later work", runAt: when.toISOString() });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.delivered.length, 0);
  assert.equal(await f.threads.tick(new Date()), 0);
  assert.equal(await f.threads.tick(new Date(when.getTime() + 1000)), 1);
  await waitUntil(() => f.delivered.length === 1);
  assert.match(f.delivered[0]!.prompt, /later work/);
  assert.equal((await f.threads.list("u1", f.channel.id)).threads[0]!.id, thread.id);
});

test("future threads hold user and agent replies until due, then replay them in sequence", async (t) => {
  const f = await fixture(t);
  const when = new Date(Date.now() + 60_000);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "Queued thread", body: "initial message", runAt: when.toISOString() });
  await f.channels.postUser("u1", f.channel.id, "queued user reply", thread.id);
  await f.channels.postAgent("u1", f.channel.id, ids[1]!, "@Lead queued agent reply", thread.id);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.delivered.length, 0);
  assert.equal((await f.threads.list("u1", f.channel.id)).threads[0]!.status, "open");
  assert.equal(await f.threads.tick(new Date(when.getTime() + 1000)), 1);
  await waitUntil(() => f.delivered.length === 3);
  assert.match(f.delivered[0]!.prompt, /initial message/);
  assert.match(f.delivered[1]!.prompt, /queued user reply/);
  assert.match(f.delivered[2]!.prompt, /queued agent reply/);
  assert.equal(f.delivered[2]!.target, ids[0]);
});

test("scheduled agent-created thread replays its initial body even without mentions", async (t) => {
  const f = await fixture(t);
  const when = new Date(Date.now() + 60_000);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "CLI task", body: "run this instruction", runAt: when.toISOString() }, ids[1]!);
  assert.equal(await f.threads.tick(new Date(when.getTime() + 1000)), 1);
  await waitUntil(() => f.delivered.length === 1);
  assert.match(f.delivered[0]!.prompt, /run this instruction/);
  assert.equal(f.delivered[0]!.target, ids[0]);
  assert.equal((await f.threads.list("u1", f.channel.id)).threads[0]!.id, thread.id);
});

test("thread posts lock the scheduled row through message insertion", async (t) => {
  const f = await fixture(t);
  const when = new Date(Date.now() + 60_000);
  const { thread } = await f.threads.create("u1", f.channel.id, { title: "Locked scheduled thread", body: "initial", runAt: when.toISOString() });
  await f.channels.postUser("u1", f.channel.id, "user reply", thread.id);
  await f.channels.postAgent("u1", f.channel.id, ids[1]!, "@Lead agent reply", thread.id);
  assert.equal(f.txSql.filter((sql) => /FOR UPDATE/.test(sql)).length, 2);
  assert.equal(f.txSql.filter((sql) => sql === "BEGIN").length, 2);
  assert.equal(f.txSql.filter((sql) => sql === "COMMIT").length, 2);
});
