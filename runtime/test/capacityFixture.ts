import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { GiB, WAITING_FOR_MEMORY } from "../src/capacity.ts";
import { migrateApp } from "../src/db.ts";
import { SessionManager } from "../dist/manager.js";

export const U = "user-1";
export const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const PROMPT = "fix the bug in the parser";

const databases: PGlite[] = [];
test.after(async () => { for (const db of databases) await db.close(); });

export async function database() {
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
export function runtime(pool: any, free: { gib: number }, options: { fail?: boolean } = {}) {
  const launches: Array<{ resuming: boolean; prompt: string | undefined }> = [];
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission: true, maxSessions: 16 }, pool,
    bootedAt: new Date(),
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

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
/** PGlite answers on real timers, not only microtasks. */
export const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5)); };
