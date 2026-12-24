import assert from "node:assert/strict";
import test from "node:test";
import { GiB, WAITING_FOR_MEMORY } from "../dist/capacity.js";
import { SessionManager, START_INTERRUPTED } from "../dist/manager.js";
import { database, runtime, deferred, settle, U, A, PROMPT } from "./capacityFixture.ts";

test("a cancel while the start is being launched leaves no running row and no prompt", async () => {
  const { pool, row } = await database();
  const free = { gib: 8 };
  const { manager, launches, close } = runtime(pool, free);
  const wake = deferred();
  manager.shards = { wake: () => wake.promise.then(() => ({})), awakeHandle: () => null };
  manager.launch = async (r: any) => { manager.assertStartWanted(r.id); launches.push({ resuming: false, prompt: "spawned" }); };
  const started = manager.resume(U, {}, A);
  const rejected = assert.rejects(started, /cancelled/);
  await settle();
  const cancelled = manager.cancelQueued(U, A);
  await settle();
  wake.resolve();
  await rejected;
  assert.equal(await cancelled, true);
  assert.deepEqual(launches, []);
  assert.equal((await row()).queued_prompt, null);
  assert.equal((await row()).state, "sleeping");
  close();
});

test("an ordinary resume beside a drained start launches once and the queue does not lose it", async () => {
  const { pool } = await database();
  const free = { gib: 0.5 };
  const { manager, launches, close } = runtime(pool, free);
  await manager.resume(U, {}, A);
  const connected = deferred();
  let hold = true;
  manager.assertProviderConnected = async () => { if (hold) { hold = false; await connected.promise; } };
  free.gib = 8;
  const drain = manager.memory.drain();
  await settle();
  const manual = manager.resume(U, {}, A);
  await settle();
  connected.resolve();
  await Promise.all([drain, manual]);
  assert.equal(launches.length, 1);
  assert.equal(manager.memory.queuedCount, 0);
  close();
});

test("a kill between the claim and the process shows as not started; only the person sends the prompt again", async () => {
  const { pool, row } = await database();
  const free = { gib: 8 };
  const before = runtime(pool, free);
  const spawn = deferred();
  before.manager.launch = () => spawn.promise;
  void before.manager.resume(U, {}, A);
  await settle();
  assert.ok((await row()).starting_at);
  assert.equal((await row()).queued_prompt, PROMPT);
  before.close();

  await new Promise((resolve) => setTimeout(resolve, 5));
  const after = runtime(pool, free);
  assert.equal(await after.manager.restoreQueue(async () => ({})), 0);
  assert.equal((await row()).sleep_reason, START_INTERRUPTED);
  await assert.rejects(after.manager.resume(U, {}, A, { byAgent: true }), /did not start/);
  await assert.rejects(after.manager.resume(U, {}, A, { boot: true }), /did not start/);
  assert.deepEqual(after.launches, []);
  await after.manager.resume(U, {}, A);
  assert.deepEqual(after.launches, [{ resuming: false, prompt: PROMPT }]);
  assert.equal((await row()).starting_at, null);
  assert.equal((await row()).queued_prompt, null);
  after.close();
});

test("dismissing an interrupted start deletes its prompt", async () => {
  const { db, pool, row } = await database();
  await db.query("UPDATE agent_sessions SET sleep_reason = $2 WHERE id = $1", [A, START_INTERRUPTED]);
  const { manager, close } = runtime(pool, { gib: 8 });
  assert.equal(await manager.cancelQueued(U, A), true);
  assert.equal((await row()).queued_prompt, null);
  close();
});

test("a restored start cancelled or archived after it was read is not launched", async () => {
  for (const change of ["queued_at = NULL", "archived_at = now()", "queued_at = now() + interval '1 second'"]) {
    const { db, pool } = await database();
    await db.query("UPDATE agent_sessions SET queued_at = now(), sleep_reason = $2 WHERE id = $1", [A, WAITING_FOR_MEMORY]);
    const free = { gib: 0.5 };
    const { manager, launches, close } = runtime(pool, free);
    await manager.restoreQueue(async () => ({}));
    await db.query("UPDATE agent_sessions SET " + change + " WHERE id = $1", [A]);
    free.gib = 8;
    await manager.memory.drain();
    assert.deepEqual(launches, [], change);
    close();
  }
});

test("a failed sleep write still leaves the process signalled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail = true;
  const manager = Object.create(SessionManager.prototype) as any;
  const written: unknown[] = [];
  Object.assign(manager, { live: new Map(), pool: { query: async (_s: string, p: unknown[]) => { if (fail) throw new Error("db down"); written.push(p[0]); return { rows: [] }; } } });
  await manager.recordSleep(["a", "idle", 0, false, false]);
  fail = false;
  t.mock.timers.tick(1_000);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(written, ["a"]);
});

test("typed just before: the agent is not put to sleep", () => {
  const manager = Object.create(SessionManager.prototype) as any;
  const session = { id: "a", userId: "u", isAlive: true, provider: "claude", inputCount: 1, lastInputAt: Date.now() };
  Object.assign(manager, { config: { memoryAdmission: true }, live: new Map([["a", session]]), logins: new Map(), fallback: null, liveStatus: () => "idle", screenStatus: () => "idle", readAgentTurn: () => null });
  assert.equal(manager.mayAutoSleep(session), false);
  session.lastInputAt = Date.now() - 61_000;
  assert.equal(manager.mayAutoSleep(session), true);
  void GiB;
});
