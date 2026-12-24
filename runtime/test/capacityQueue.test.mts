import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { GiB, WAITING_FOR_MEMORY } from "../src/capacity.ts";
import { migrateApp } from "../src/db.ts";
import { SessionManager } from "../dist/manager.js";

const U = "user-1";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROMPT = "fix the bug in the parser";

const databases: PGlite[] = [];
test.after(async () => { for (const db of databases) await db.close(); });

async function database() {
  const db = new PGlite();
  databases.push(db);
  const pool = {
    async query(sql: string, params?: unknown[]) {
      if (!params?.length) { const r = await db.exec(sql); const last = r[r.length - 1]; return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 }; }
      const r = await db.query(sql, params);
      return { rows: r.rows as any[], rowCount: r.affectedRows || r.rows.length };
    },
  };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY)`);
  const migrations = join(import.meta.dirname, "..", "prisma", "migrations");
  for (const name of readdirSync(migrations).filter((n) => /^\d+_/.test(n)).sort()) await db.exec(readFileSync(join(migrations, name, "migration.sql"), "utf8"));
  await migrateApp(pool as never);
  await db.exec(`INSERT INTO "user" (id) VALUES ('${U}')`);
  // As create() leaves a queued agent: never started, its first prompt on the row.
  await db.query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows, queued_fresh, queued_prompt) VALUES ($1,$2,'claude','A','proj','sleeping',80,24,TRUE,$3)", [A, U, PROMPT]);
  const row = async () => (await db.query("SELECT * FROM agent_sessions WHERE id = $1", [A])).rows[0] as any;
  return { db, pool, row };
}

/** One "process" of the runtime on that database: a new one is a restart. */
function runtime(pool: any, free: { gib: number }, options: { fail?: boolean } = {}) {
  const launches: Array<{ resuming: boolean; prompt: string | undefined }> = [];
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission: true, maxSessions: 16 }, pool,
    live: new Map(), logins: new Map(), stoppingSessions: new Map(), resumeTasks: new Map(), restartTasks: new Map(), fallback: null,
    memoryHooks: { read: () => ({ available: free.gib * GiB, pressured: false }), measure: () => [] },
    lifecycle: { assertOpen() {} },
    row: async (id: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [id])).rows[0],
    assertProviderConnected: async () => {}, assertDiskAdmission: async () => {},
    capacityReservations: { reserve: () => () => {} },
    shards: { wake: async () => ({}) },
    notifyUser: () => {},
    launch: async (r: any, _p: unknown, _h: unknown, resuming: boolean, prompt?: string) => {
      if (options.fail) throw new Error("spawn failed");
      launches.push({ resuming, prompt });
      await pool.query("UPDATE agent_sessions SET state = 'running', sleep_reason = NULL WHERE id = $1", [r.id]);
      return { resumeCount: 1, toSummary: () => ({ id: r.id, state: "running" }) };
    },
  });
  return { manager, launches, close: () => manager.memory.close() };
}

test("a queued start and its first prompt survive a restart and run exactly once", async () => {
  const { pool, row } = await database();
  const free = { gib: 0.5 };
  const before = runtime(pool, free);
  assert.equal((await before.manager.resume(U, {}, A)).sleepReason, WAITING_FOR_MEMORY);
  assert.ok((await row()).queued_at);
  before.close();

  const after = runtime(pool, free);
  assert.equal(await after.manager.restoreQueue(async () => ({})), 1);
  await after.manager.memory.drain();
  assert.deepEqual(after.launches, [], "still no memory");
  free.gib = 8;
  await after.manager.memory.drain();
  assert.deepEqual(after.launches, [{ resuming: false, prompt: PROMPT }]);
  const started = await row();
  assert.equal(started.queued_prompt, null);
  assert.equal(started.queued_at, null);
  after.close();

  const again = runtime(pool, free);
  assert.equal(await again.manager.restoreQueue(async () => ({})), 0);
  again.close();
});

test("cancelling deletes the stored prompt, and only the owner can cancel", async () => {
  const { pool, row } = await database();
  const { manager, close } = runtime(pool, { gib: 0.5 });
  await manager.resume(U, {}, A);
  assert.equal(await manager.cancelQueued("someone-else", A), false);
  assert.equal((await row()).queued_prompt, PROMPT);
  assert.equal(await manager.cancelQueued(U, A), true);
  const after = await row();
  assert.equal(after.queued_prompt, null);
  assert.equal(after.queued_at, null);
  assert.equal(after.sleep_reason, "manual");
  assert.deepEqual(manager.memoryCapacity(U).waiting, []);
  close();
});

test("a failed start keeps the prompt for a manual resume and is not queued again at boot", async () => {
  const { pool, row } = await database();
  const free = { gib: 0.5 };
  const failing = runtime(pool, free, { fail: true });
  await failing.manager.resume(U, {}, A);
  free.gib = 8;
  await failing.manager.memory.drain();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const failed = await row();
  assert.equal(failed.sleep_reason, "start-failed");
  assert.equal(failed.queued_at, null);
  assert.equal(failed.queued_prompt, PROMPT);
  failing.close();

  const next = runtime(pool, free);
  await next.manager.resume(U, {}, A);
  assert.deepEqual(next.launches, [{ resuming: false, prompt: PROMPT }]);
  next.close();
});

test("a boot resume that is queued is neither counted nor reported as resumed", async () => {
  const { db, pool } = await database();
  await db.query("UPDATE agent_sessions SET resume_on_boot = TRUE, queued_fresh = FALSE, queued_prompt = NULL WHERE id = $1", [A]);
  const { manager, launches, close } = runtime(pool, { gib: 0.5 });
  manager.bootRetryTimers = new Set();
  assert.equal(await manager.restoreQueue(async () => ({})), 0, "interrupted agents are left to the boot resume");
  const result = await manager.resumeAfterBoot(async () => ({}));
  assert.deepEqual(result, { resumed: 0, skipped: 0 });
  assert.deepEqual(launches, []);
  assert.equal(manager.memoryCapacity(U).waiting.length, 1);
  close();
});
