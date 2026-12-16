import test from "node:test";
import assert from "node:assert/strict";
import { routinePreview, checkRoutineCatchUp } from "../src/channelRoutines.ts";
import { HttpError } from "../src/errors.ts";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";
import { Channels } from "../src/channels.ts";
import { ChannelThreads } from "../src/channelThreads.ts";
import { ChannelRoutines } from "../src/channelRoutines.ts";

const ownerId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const routineId = "33333333-3333-4333-8333-333333333333";
const daily = { kind: "recurring", freq: "daily", interval: 1, time: "09:00", timezone: "UTC", startDate: "2027-01-01" };

async function fixture(t: test.TestContext) {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql: string, params?: unknown[]) => {
    if (!params?.length) {
      const all = await db.exec(sql);
      const last = all[all.length - 1];
      return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 };
    }
    const result = await db.query(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query, async connect() { return { query, release() {} }; } };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY); INSERT INTO "user" VALUES ('u1')`);
  await migrateApp(pool as never);
  await query("INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows) VALUES($1,'u1','claude','Owner','/tmp','sleeping',80,24),($2,'u1','claude','Target','/tmp','sleeping',80,24)", [ownerId, targetId]);
  const deliveries: string[] = [];
  const manager = { readAgentTurn() { return { prompts: 0 }; }, findLive() { return undefined; } };
  const orchestrator = {
    async deliverSystem(_user: string, target: string) { deliveries.push(target); return "delivered" as const; },
    async watchChannelTurn() { return { status: "done" as const, output: "ack" }; },
  };
  const channels = new Channels(pool as never, manager as never, orchestrator as never);
  const threads = new ChannelThreads(pool as never, channels);
  const routines = new ChannelRoutines(pool as never, threads);
  const channel = (await channels.create("u1", { name: "Daily", memberIds: [ownerId, targetId], ownerId })).channel;
  return { db, pool, channels, threads, routines, channel, deliveries };
}

async function insertDue(f: Awaited<ReturnType<typeof fixture>>, catchUp: "skip" | "once", target: string | null) {
  await f.pool.query("INSERT INTO floq_channel_routines(id,channel_id,title,instructions,enabled,schedule,catch_up,target_session_id,next_run_at) VALUES($1,$2,'Daily review','Review the build',TRUE,$3::jsonb,$4,$5,$6)", [routineId, f.channel.id, JSON.stringify(daily), catchUp, target, "2027-01-01T09:00:00Z"]);
}
async function waitForDelivery(deliveries: string[]) {
  for (let i = 0; i < 100; i++) { if (deliveries.length) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
  assert.fail("thread delivery did not start");
}
async function waitForReply(f: Awaited<ReturnType<typeof fixture>>, threadId: string) {
  for (let i = 0; i < 200; i++) {
    const messages = await f.channels.messages("u1", f.channel.id, 0, 100, threadId);
    if (messages.messages.some((message) => message.authorKind === "agent" && message.body === "ack")) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("thread reply did not persist");
}

test("routine preview returns five normalized ISO occurrences for a recurring schedule", () => {
	assert.deepEqual(routinePreview({ kind: "recurring", freq: "daily", time: "09:00", timezone: "UTC", startDate: "2027-01-01" }, new Date("2027-01-01T00:00:00Z")), {
		upcoming: ["2027-01-01T09:00:00.000Z", "2027-01-02T09:00:00.000Z", "2027-01-03T09:00:00.000Z", "2027-01-04T09:00:00.000Z", "2027-01-05T09:00:00.000Z"],
	});
});

test("routine catch-up validation names the invalid field", () => {
  assert.throws(() => checkRoutineCatchUp("daily"), (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 400);
    assert.equal(error.details?.field, "catchUp");
    return true;
  });
});

test("due catch_up once advances the schedule and creates a targeted instruction thread", async (t) => {
  const f = await fixture(t);
  await insertDue(f, "once", targetId);
  const now = new Date("2027-01-03T10:00:00Z");
  assert.equal(await f.routines.tickDue(now), 1);
  const rows = await f.pool.query("SELECT id,title,routine_id,assignee_session_id FROM floq_channel_threads");
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0]!.title, "Daily review - 2027-01-03");
  assert.equal(rows.rows[0]!.routine_id, routineId);
  assert.equal(rows.rows[0]!.assignee_session_id, targetId);
  assert.equal((await f.channels.messages("u1", f.channel.id, 0, 20, rows.rows[0]!.id as string)).messages[0]!.body, "Review the build");
  const state = await f.pool.query("SELECT next_run_at,run_count,last_status FROM floq_channel_routines WHERE id=$1", [routineId]);
  assert.equal(new Date(state.rows[0]!.next_run_at as string).toISOString(), "2027-01-04T09:00:00.000Z");
  assert.equal(state.rows[0]!.run_count, 1);
  assert.equal(state.rows[0]!.last_status, "caught_up");
  await waitForDelivery(f.deliveries);
  assert.deepEqual(f.deliveries, [targetId]);
  await waitForReply(f, rows.rows[0]!.id as string);
});

test("due catch_up skip advances without a thread, while an owner targeted routine routes to its owner", async (t) => {
  const f = await fixture(t);
  await insertDue(f, "skip", null);
  assert.equal(await f.routines.tickDue(new Date("2027-01-03T10:00:00Z")), 0);
  assert.equal((await f.pool.query("SELECT count(*)::int n FROM floq_channel_threads")).rows[0]!.n, 0);
  const skipped = await f.pool.query("SELECT next_run_at,last_status FROM floq_channel_routines WHERE id=$1", [routineId]);
  assert.equal(new Date(skipped.rows[0]!.next_run_at as string).toISOString(), "2027-01-04T09:00:00.000Z");
  assert.equal(skipped.rows[0]!.last_status, "skipped");
  await f.pool.query("UPDATE floq_channel_routines SET catch_up='once',next_run_at='2027-01-01T09:00:00Z' WHERE id=$1", [routineId]);
  assert.equal(await f.routines.tickDue(new Date("2027-01-03T10:00:00Z")), 1);
  await waitForDelivery(f.deliveries);
  assert.deepEqual(f.deliveries, [ownerId]);
  const thread = await f.pool.query("SELECT id FROM floq_channel_threads LIMIT 1");
  await waitForReply(f, thread.rows[0]!.id as string);
});

test("failed routine thread insertion rolls back the due occurrence and leaves it retryable", async (t) => {
  const f = await fixture(t);
  await insertDue(f, "once", targetId);
  await f.db.exec(`
    CREATE FUNCTION fail_routine_message() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.body = 'Review the build' THEN RAISE EXCEPTION 'forced message failure'; END IF; RETURN NEW; END; $$;
    CREATE TRIGGER fail_routine_message BEFORE INSERT ON floq_channel_messages FOR EACH ROW EXECUTE FUNCTION fail_routine_message();
  `);
  assert.equal(await f.routines.tickDue(new Date("2027-01-03T10:00:00Z")), 0);
  assert.equal((await f.pool.query("SELECT count(*)::int n FROM floq_channel_threads")).rows[0]!.n, 0);
  const afterFailure = await f.pool.query("SELECT next_run_at,run_count FROM floq_channel_routines WHERE id=$1", [routineId]);
  assert.equal(new Date(afterFailure.rows[0]!.next_run_at as string).toISOString(), "2027-01-01T09:00:00.000Z");
  assert.equal(afterFailure.rows[0]!.run_count, 0);
  await f.db.exec("DROP TRIGGER fail_routine_message ON floq_channel_messages; DROP FUNCTION fail_routine_message();");
  assert.equal(await f.routines.tickDue(new Date("2027-01-03T10:00:00Z")), 1);
  const thread = await f.pool.query("SELECT id FROM floq_channel_threads LIMIT 1");
  assert.equal(thread.rows.length, 1);
  await waitForReply(f, thread.rows[0]!.id as string);
});

test("a routine's explicit target takes precedence over agent mentions in its instructions", async (t) => {
  const f = await fixture(t);
  await insertDue(f, "once", targetId);
  await f.pool.query("UPDATE floq_channel_routines SET instructions='Review this and tell @Owner' WHERE id=$1", [routineId]);
  const result = await f.routines.runNow("u1", f.channel.id, routineId, new Date("2027-01-03T10:00:00Z"));
  await waitForDelivery(f.deliveries);
  assert.equal(f.deliveries[0], targetId);
  const thread = result.thread as { id: string };
  await waitForReply(f, thread.id);
});
