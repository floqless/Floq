import test from "node:test";
import assert from "node:assert/strict";
import { resolveChannelMentions, routeUserMessage } from "../src/channels.ts";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";
import { Channels } from "../src/channels.ts";

const members = [
  { id: "11111111-1111-4111-8111-111111111111", title: "Lead Agent" },
  { id: "22222222-2222-4222-8222-222222222222", title: "Code Reviewer" },
];

test("channel mentions resolve member titles case-insensitively and UUIDs", () => {
  assert.deepEqual(resolveChannelMentions("@lead agent please review, @22222222-2222-4222-8222-222222222222", members), [members[0]!.id, members[1]!.id]);
});

test("user messages route to explicit mentions or default to the owner", () => {
  assert.deepEqual(routeUserMessage("@Code Reviewer check this", members, members[0]!.id), [members[1]!.id]);
  assert.deepEqual(routeUserMessage("Please help", members, members[0]!.id), [members[0]!.id]);
});

test("insertMessage uses the supplied query client for atomic thread writes", async () => {
  const id = "55555555-5555-4555-8555-555555555555";
  const calls: string[] = [];
  const pool = { async query() { throw new Error("pool query should not be used"); } };
  const client = { async query(sql: string) {
    calls.push(sql);
    if (sql.startsWith("INSERT INTO floq_channel_messages")) return { rows: [{ id, seq: 1, author_kind: "user", author_session_id: null, body: "initial", mentions: [], created_at: new Date(), thread_id: "66666666-6666-4666-8666-666666666666", reactions: {} }] };
    return { rows: [] };
  } };
  const service = new Channels(pool as never, {} as never, {} as never);
  const message = await service.insertMessage("77777777-7777-4777-8777-777777777777", "user", null, "initial", [], "66666666-6666-4666-8666-666666666666", client as never);
  assert.equal(message.body, "initial");
  assert.equal(calls.length, 2);
  assert.match(calls[1]!, /UPDATE floq_channel_threads/);
});

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
async function fixture(t: test.TestContext, replies: (target: string, prompt: string) => string | Promise<string> = () => "done") {
  const db = new PGlite(); t.after(() => db.close());
  const pool = { async query(sql: string, params?: unknown[]) { if (!params?.length) { const all = await db.exec(sql); const last = all[all.length - 1]; return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 }; } const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY); INSERT INTO "user" VALUES ('u1'),('u2')`);
  await migrateApp(pool as never);
  for (let i = 0; i < ids.length; i++) await pool.query("INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows) VALUES($1,'u1','claude',$2,'/tmp','sleeping',80,24)",[ids[i], ["Lead Agent", "Code Reviewer", "Writer"][i]]);
  let prompts = new Map<string, number>();
  const manager = { readAgentTurn(id: string) { return { prompts: prompts.get(id) ?? 0 }; }, findLive() { return undefined; } };
  const delivered: Array<{ target: string; prompt: string }> = [];
  const orch = { async deliverSystem(_user: string, target: string, _from: unknown, prompt: string) { delivered.push({ target, prompt }); prompts.set(target, (prompts.get(target) ?? 0) + 1); return "delivered" as const; }, async watchChannelTurn(_user: string, target: string) { return { status: "done" as const, output: await replies(target, delivered.at(-1)?.prompt ?? "") }; } };
  const service = new Channels(pool as never, manager as never, orch as never);
  const create = async (memberIds = ids.slice(0,2), ownerId = ids[0]) => (await service.create("u1", { name: "Build", memberIds, ownerId })).channel;
  return { db, pool, service, delivered, create };
}

test("create validates owner membership and excludes shells/foreign agents", async (t) => {
  const f = await fixture(t); const c = await f.create();
  assert.equal(c.name, "Build"); assert.equal(c.ownerId, ids[0]); assert.equal(c.memberIds.length, 2);
  await assert.rejects(() => f.service.create("u1", { name: "Bad", memberIds: [ids[0]], ownerId: ids[1] }), /ownerId/);
  await assert.rejects(() => f.service.create("u1", { name: "Bad", memberIds: [ids[0], "44444444-4444-4444-8444-444444444444"], ownerId: ids[0] }), /active non-shell/);
  await assert.rejects(() => f.service.create("u2", { name: "Bad", memberIds: [ids[0]], ownerId: ids[0] }), /active non-shell/);
});

test("user message is stored and delivered to mentioned members, otherwise to owner; final reply is posted", async (t) => {
  const f = await fixture(t); const c = await f.create();
  const explicit = await f.service.postUser("u1", c.id, "@code reviewer check this");
  assert.deepEqual(explicit.message.mentions, [ids[1]]);
  await waitUntil(async () => (await f.service.messages("u1", c.id)).messages.some((m) => m.authorId === ids[1]));
  assert.equal(f.delivered[0]?.target, ids[1]);
  const normal = await f.service.postUser("u1", c.id, "please help");
  assert.deepEqual(normal.message.mentions, []);
  await waitUntil(async () => (await f.service.messages("u1", c.id)).messages.filter((m) => m.authorKind === "agent").length === 2);
  assert.equal(f.delivered[1]?.target, ids[0]);
});

test("agent reply mention delegates, ignores self mentions, and stops after 20 handoffs", async (t) => {
  let n = 0;
  const f = await fixture(t, (target) => { n++; return n < 23 ? `@${ids[(ids.indexOf(target) + 1) % 3]} continue` : "finished"; });
  const c = await f.create(ids,ids[0]); await f.service.postUser("u1",c.id,"start");
  await waitUntil(async () => (await f.service.messages("u1",c.id)).messages.some((m) => m.body.includes("20 agent-to-agent")));
  const all = (await f.service.messages("u1",c.id)).messages;
  assert.equal(all.filter((m) => m.authorKind === "agent").length, 21);
  assert.ok(f.delivered.length <= 21);
});

test("stop interrupts channel workers and stores a system message", async (t) => {
  const f = await fixture(t); const c = await f.create();
  let interrupted = false;
  // A separate manager stub exposes the live target only while its watcher is pending.
  const pending = new Promise<{ status: "done"; output: string }>(() => undefined);
  (f.service as unknown as { manager: unknown }).manager = { readAgentTurn: () => ({ prompts: 0 }), findLive: () => ({ isAlive: true, interrupt() { interrupted = true; } }) };
  (f.service as unknown as { orchestrator: unknown }).orchestrator = { deliverSystem: async () => "delivered", watchChannelTurn: async () => pending };
  await f.service.postUser("u1",c.id,"go");
  await waitUntil(async () => (await f.service.messages("u1",c.id)).working.length === 1);
  await f.service.stop("u1",c.id);
  assert.equal(interrupted,true);
  assert.equal((await f.service.messages("u1",c.id)).messages.at(-1)?.body,"Stopped");
});

test("resuming a paused target queue does not dispatch the same persisted row twice", async (t) => {
  const f = await fixture(t); const c = await f.create();
  let finishFirst!: () => void;
  const firstTurn = new Promise<void>((resolve) => { finishFirst = resolve; });
  let started = 0;
  (f.service as unknown as { orchestrator: unknown }).orchestrator = {
    async deliverSystem(_u: string, target: string, _from: unknown, prompt: string) { f.delivered.push({ target, prompt }); started++; return "delivered" as const; },
    async watchChannelTurn() { if (started === 1) await firstTurn; return { status: "done" as const, output: "ok" }; },
  };
  await f.service.postUser("u1", c.id, "first");
  await waitUntil(() => f.delivered.length === 1);
  await f.service.postUser("u1", c.id, "second");
  await waitUntil(async () => Number((await f.pool.query("SELECT count(*) AS n FROM floq_channel_pending_deliveries WHERE channel_id=$1", [c.id])).rows[0]?.n) === 1);
  const queues = (f.service as unknown as { targetQueues: Map<string, Promise<void>> }).targetQueues;
  const key = "u1:" + ids[0]; const waiting = queues.get(key);
  await f.service.patch("u1", c.id, { paused: true });
  await f.service.patch("u1", c.id, { paused: false });
  await waitUntil(() => queues.get(key) !== waiting);
  finishFirst();
  await queues.get(key);
  await waitUntil(() => !queues.has(key));
  assert.equal(f.delivered.filter((item) => item.prompt.includes("second")).length, 1);
});

async function waitUntil(check: () => Promise<boolean>) { for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("condition did not settle"); }
