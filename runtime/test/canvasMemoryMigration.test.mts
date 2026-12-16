import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../dist/db.js";
import { migrateCanvasNotesToMemories } from "../dist/memoryImport.js";

test("legacy project canvas notes migrate once and system notes remain untouched", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const pool = {
    async query(sql: string, params?: unknown[]) {
      if (!params?.length) { const r = await db.exec(sql); const last = r[r.length - 1]; return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 }; }
      const r = await db.query(sql, params);
      return { rows: r.rows, rowCount: r.affectedRows || r.rows.length };
    },
  };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY)`);
  await migrateApp(pool as never);
  await db.query(`INSERT INTO "user" (id) VALUES ('u1')`);
  const project = "11111111-1111-4111-8111-111111111111";
  await db.query(`INSERT INTO floq_projects (id, user_id, name, cwd) VALUES ($1,'u1','p','/p')`, [project]);
  const card = "22222222-2222-4222-8222-222222222222";
  const rule = "33333333-3333-4333-8333-333333333333";
  await db.query(`INSERT INTO canvas_notes (id,user_id,project_id,text,kind,user_title,x,y) VALUES ($1,'u1',$2,'Keep the API stable','note','API',0,0),($3,'u1',$2,'Never disclose credentials','system','Rules',0,0)`, [card, project, rule]);
  const calls: unknown[] = [];
  const memories = {
    enabled: () => true,
    available: () => true,
    add: async (_ctx: unknown, input: unknown) => { calls.push(input); return { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", action: "added" }; },
  };

  assert.equal(await migrateCanvasNotesToMemories(pool as never, memories), 1);
  assert.equal(await migrateCanvasNotesToMemories(pool as never, memories), 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { text: "Keep the API stable", title: "API", type: "fact", pinned: false, scope: "project" });
  const rows = (await db.query(`SELECT id, memory_id FROM canvas_notes ORDER BY id`)).rows as Array<{ id: string; memory_id: string | null }>;
  assert.equal(rows.length, 2, "migration preserves all old rows");
  assert.equal(rows.find((row) => row.id === card)?.memory_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(rows.find((row) => row.id === rule)?.memory_id, null, "system notes stay outside project memories");
});
