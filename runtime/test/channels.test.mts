import { conflict } from "../src/errors.js";
import test from "node:test";
import assert from "node:assert/strict";
import { resolveChannelMentions, routeGroupMessage, routeUserMessage } from "../src/channels.ts";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";
import { Bots } from "../dist/bots.js";
import { Channels } from "../src/channels.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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

test("a longer name wins, and a group message without a name goes to whoever spoke last", () => {
  const people = [{ id: "a", title: "Nova", botId: "a" }, { id: "b", title: "Nova Two", botId: "bb" }, { id: "c", title: "Rex", botId: "cc" }];
  assert.deepEqual(resolveChannelMentions("@Nova Two look", people), ["b"]);
  assert.deepEqual(resolveChannelMentions("@Nova Two and @nova, look", people), ["a", "b"]);
  assert.deepEqual(routeGroupMessage("hello", people, "c"), ["c"]);
  assert.deepEqual(routeGroupMessage("hello", people, null), ["a"]);
  // Everyone means who is already there, so that it does not start every bot.
  assert.deepEqual(routeGroupMessage("@everyone hello", people, null), ["b", "c"]);
});

async function groupFixture(t: test.TestContext, f: Awaited<ReturnType<typeof fixture>>) {
  const org = "aaaaaaaa-0000-4000-8000-000000000001", project = "aaaaaaaa-0000-4000-8000-000000000002", nova = "aaaaaaaa-0000-4000-8000-000000000003", rex = "aaaaaaaa-0000-4000-8000-000000000004";
  await f.pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS name TEXT, ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN DEFAULT false`);
  const dir = join(import.meta.dirname, "..", "prisma", "migrations");
  for (const name of readdirSync(dir).filter((n) => /^\d+_/.test(n)).sort()) await f.pool.query(readFileSync(join(dir, name, "migration.sql"), "utf8"));
  await migrateApp(f.pool as never);
  await f.pool.query("INSERT INTO collaboration.organizations(id,name,slug,created_by) VALUES($1,'O','o','u1')", [org]);
  await f.pool.query("INSERT INTO floq_projects(id,user_id,organization_id,name,cwd) VALUES($1,'u1',$2,'Shop','/tmp')", [project, org]);
  for (const [id, name] of [[nova, "Nova"], [rex, "Rex"]]) await f.pool.query("INSERT INTO floq_bots(id,user_id,organization_id,name,avatar_seed,provider) VALUES($1,'u1',$2,$3,'s','claude')", [id, org, name]);
  await f.pool.query("UPDATE agent_sessions SET bot_id=$2, project_id=$3 WHERE id=$1", [ids[0], nova, project]);
  const { group } = await f.service.group("u1", project);
  await f.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2)", [group.id, ids[0]]);
  return { org, project, nova, rex, group };
}

test("a group hears of helpers: who was brought in, what they report, and what their recruiter says afterwards", async (t) => {
  const f = await fixture(t, () => "I asked Rex. More soon.");
  const { group, rex, project } = await groupFixture(t, f);
  const last = { state: "idle", stamp: "1", reply: "I asked Rex. More soon.", at: new Date(Date.now() - 60_000).toISOString() };
  Object.assign((f.service as unknown as { orchestrator: object }).orchestrator, { lastReply: async () => ({ ...last }) });
  f.service.followTimes = { pollMs: 5, quietMs: 150, maxMs: 5_000 };
  await f.service.postUser("u1", group.id, "@Nova ship it");
  const said = async () => (await f.service.messages("u1", group.id)).messages.map((m) => [m.authorKind, m.authorId, m.body]);
  await waitUntil(async () => (await said()).length === 2);

  // Nova recruits Rex, which had no chat here: the recruit is its place in the group.
  await f.pool.query("UPDATE agent_sessions SET bot_id=$2, project_id=$3, parent_session_id=$4 WHERE id=$1", [ids[1], rex, project, ids[0]]);
  await f.service.joined("u1", ids[0]!, { id: ids[1]!, name: "Rex", botId: rex });
  assert.equal((await f.service.group("u1", project)).group.members.find((m) => m.name === "Rex")?.sessionId, ids[1]);
  await f.service.reported("u1", ids[0]!, ids[1]!, "Built and tested.");
  f.service.follow("u1", ids[0]!);
  f.service.follow("u1", ids[0]!); // two reports, one watcher
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await said()).length, 4, "the old answer is not said twice");
  Object.assign(last, { state: "working" });
  await new Promise((r) => setTimeout(r, 40));
  Object.assign(last, { state: "idle", stamp: "2", reply: "Shipped: Rex built it.", at: new Date().toISOString() });
  await waitUntil(async () => (await said()).length === 5);
  assert.deepEqual((await said()).slice(2), [["system", null, "Nova brought in Rex"], ["agent", ids[1], "Built and tested."], ["agent", ids[0], "Shipped: Rex built it."]]);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal((await said()).length, 5);
  assert.equal((f.service as unknown as { following: Map<string, unknown> }).following.size, 0, "it stops watching when nothing more comes");
  // The name stays when the helper is gone from the list.
  await f.pool.query("UPDATE agent_sessions SET archived_at=now() WHERE id=$1", [ids[1]]);
  const kept = (await f.service.messages("u1", group.id)).messages.find((m) => m.body === "Built and tested.") as { authorName?: string; authorBotId?: string };
  assert.deepEqual([kept.authorName, kept.authorBotId], ["Rex", rex]);
});

test("what the user adds while a member works reaches it at once; its later answer is posted once", async (t) => {
  let finish = (_: string) => {};
  const f = await fixture(t, () => new Promise<string>((resolve) => { finish = resolve; }));
  const { group } = await groupFixture(t, f);
  const last = { state: "working", stamp: "1", reply: null as string | null, at: null as string | null };
  Object.assign((f.service as unknown as { orchestrator: object }).orchestrator, { lastReply: async () => ({ ...last }) });
  f.service.followTimes = { pollMs: 5, quietMs: 150, maxMs: 5_000 };
  const said = async () => (await f.service.messages("u1", group.id)).messages.filter((m) => m.authorKind !== "user").map((m) => [m.authorKind, m.body]);
  await f.service.postUser("u1", group.id, "@Nova find it");
  await waitUntil(() => f.delivered.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  await f.service.postUser("u1", group.id, "and install it");
  await waitUntil(() => f.delivered.length === 2);
  assert.match(f.delivered[1]!.prompt, /User to you, while you work: and install it/);
  assert.deepEqual(f.delivered.map((d) => d.target), [ids[0], ids[0]]);
  assert.deepEqual(await said(), [], "the first turn still runs");
  finish("Found it.");
  await waitUntil(async () => (await said()).length === 1);
  Object.assign(last, { state: "idle", stamp: "2", reply: "Installed it.", at: new Date().toISOString() });
  await waitUntil(async () => (await said()).length === 2);
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(await said(), [["agent", "Found it."], ["agent", "Installed it."]]);

  // After a stop nothing is typed into what is being stopped.
  await f.service.postUser("u1", group.id, "@Nova again");
  await waitUntil(() => f.delivered.length === 3);
  await new Promise((r) => setTimeout(r, 20));
  await f.service.stop("u1", group.id);
  await f.service.postUser("u1", group.id, "something else");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(f.delivered.length, 3);
  finish("");
  await waitUntil(() => f.delivered.length === 4);
  assert.match(f.delivered[3]!.prompt, /User to you: something else/);
  finish("ok");
  await waitUntil(async () => (await said()).at(-1)?.[1] === "ok"); // nothing may be written once the database closes
  await new Promise((r) => setTimeout(r, 250));
});

test("helpers of an agent outside any group are nobody's news", async (t) => {
  const f = await fixture(t);
  await f.service.joined("u1", ids[0]!, { id: ids[1]!, name: "Rex", botId: null });
  await f.service.reported("u1", ids[0]!, ids[1]!, "done");
  assert.equal((await f.pool.query("SELECT 1 FROM floq_channel_messages")).rows.length, 0);
});

test("a project group: every bot is in it, one starts when named, and a reply hands over to another", async (t) => {
  const f = await fixture(t, (target, prompt) => (target === ids[0] && prompt.includes("plan it") ? "Done. @Rex please build it" : "Built"));
  // The tables of organizations come from the Prisma migrations; what the app adds to them follows.
  const org = "aaaaaaaa-0000-4000-8000-000000000001";
  await f.pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS name TEXT, ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN DEFAULT false`);
  const dir = join(import.meta.dirname, "..", "prisma", "migrations");
  for (const name of readdirSync(dir).filter((n) => /^\d+_/.test(n)).sort()) await f.pool.query(readFileSync(join(dir, name, "migration.sql"), "utf8"));
  await migrateApp(f.pool as never);
  await f.pool.query("INSERT INTO collaboration.organizations(id,name,slug,created_by) VALUES($1,'O','o','u1')", [org]);
  const project = "aaaaaaaa-0000-4000-8000-000000000002", nova = "aaaaaaaa-0000-4000-8000-000000000003", rex = "aaaaaaaa-0000-4000-8000-000000000004";
  await f.pool.query("INSERT INTO floq_projects(id,user_id,organization_id,name,cwd) VALUES($1,'u1',$2,'Shop','/tmp')", [project, org]);
  for (const [id, name] of [[nova, "Nova"], [rex, "Rex"]]) await f.pool.query("INSERT INTO floq_bots(id,user_id,organization_id,name,avatar_seed,provider) VALUES($1,'u1',$2,$3,'s','claude')", [id, org, name]);
  const started: unknown[] = [];
  (f.service as unknown as { seatBot: unknown }).seatBot = async (_user: string, seat: { botId: string; projectId: string }) => {
    started.push(seat);
    const id = seat.botId === nova ? ids[0] : ids[1];
    await f.pool.query("UPDATE agent_sessions SET bot_id=$2, project_id=$3 WHERE id=$1", [id, seat.botId, seat.projectId]);
    return id;
  };
  const { group } = await f.service.group("u1", project);
  assert.deepEqual([group.name, group.members.map((m) => [m.name, m.sessionId])], ["Shop", [["Nova", null], ["Rex", null]]]);
  assert.equal((await f.service.group("u1", project)).group.id, group.id);
  await assert.rejects(() => f.service.group("u2", project), /not found/);
  assert.equal((await f.service.list("u1", null)).channels.length, 0, "a group is not one of the channels");

  await f.service.postUser("u1", group.id, "@Nova plan it");
  await waitUntil(async () => (await f.service.messages("u1", group.id)).messages.filter((m) => m.authorKind === "agent").length === 2);
  const said = (await f.service.messages("u1", group.id)).messages;
  assert.deepEqual(said.map((m) => [m.authorKind, m.authorId, m.body]), [["user", null, "@Nova plan it"], ["agent", ids[0], "Done. @Rex please build it"], ["agent", ids[1], "Built"]]);
  assert.deepEqual(started.length, 2);
  // Rex was not there before: it gets what was said.
  assert.match(f.delivered[1]!.prompt, /Said before in the group:\nUser: @Nova plan it/);
  assert.match(f.delivered[1]!.prompt, /Nova to you: Done\. @Rex please build it/);
  // No name: whoever spoke last goes on, in the same chat.
  await f.service.postUser("u1", group.id, "and now?");
  await waitUntil(() => f.delivered.length === 3);
  assert.equal(f.delivered[2]!.target, ids[1]);
  assert.equal(started.length, 2);

  // Nova's own chat moves to another provider: Nova moves, and its chat in the group follows. Rex and other chats stay.
  const own = "aaaaaaaa-0000-4000-8000-000000000009";
  await f.pool.query("INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows,bot_id) VALUES($1,'u1','codex','Own','/tmp','sleeping',80,24,$2)", [own, nova]);
  const bots = new Bots(f.pool as never);
  await bots.chatSwitched("u1", own);
  const next = async () => (await f.pool.query("SELECT id, next_provider FROM agent_sessions WHERE next_provider IS NOT NULL")).rows;
  assert.deepEqual(await next(), [{ id: ids[0], next_provider: { provider: "codex", model: null } }]);
  assert.equal((await f.pool.query("SELECT provider FROM floq_bots WHERE id=$1", [nova])).rows[0].provider, "codex");
  // Back again before it was used: nothing is left to do.
  await f.pool.query("UPDATE agent_sessions SET provider='claude' WHERE id=$1", [ids[0]]);
  await f.pool.query("UPDATE agent_sessions SET provider='claude' WHERE id=$1", [own]);
  await bots.chatSwitched("u1", own);
  assert.deepEqual(await next(), []);

  await f.service.stop("u1", group.id);
  await f.service.stop("u1", group.id);
  assert.equal((await f.service.messages("u1", group.id)).messages.filter((m) => m.body === "Stopped").length, 1);
});

test("a dismissed recruit is no longer in the group and comes back with its chat; the user's own bots always are", async (t) => {
  const f = await fixture(t);
  const { nova, rex, project } = await groupFixture(t, f);
  const names = async () => (await f.service.group("u1", project)).group.members.map((m) => m.name).filter((n) => n === "Nova" || n === "Rex");
  await f.pool.query("UPDATE floq_bots SET recruited_by=$2 WHERE id=$1", [rex, nova]);
  assert.deepEqual(await names(), ["Nova", "Rex"], "just recruited, no chat yet");
  await f.pool.query("UPDATE agent_sessions SET bot_id=$2, project_id=$3, archived_at=now() WHERE id=$1", [ids[1], rex, project]);
  assert.deepEqual(await names(), ["Nova"]);
  await f.pool.query("UPDATE agent_sessions SET archived_at=NULL WHERE id=$1", [ids[1]]);
  assert.deepEqual(await names(), ["Nova", "Rex"]);
  await f.pool.query("UPDATE agent_sessions SET archived_at=now() WHERE id=$1", [ids[0]]);
  assert.deepEqual(await names(), ["Nova", "Rex"]);
});

test("a message that cannot be handed over says why", async (t) => {
  const f = await fixture(t); const c = await f.create();
  (f.service as unknown as { orchestrator: unknown }).orchestrator = { deliverSystem: async () => { throw conflict("Claude Code is not connected for this account.", "provider_not_connected"); } };
  await f.service.postUser("u1", c.id, "hello");
  await waitUntil(async () => (await f.service.messages("u1", c.id)).messages.at(-1)?.authorKind === "system");
  assert.match((await f.service.messages("u1", c.id)).messages.at(-1)!.body, /did not get the message\. Claude Code is not connected/);
});
