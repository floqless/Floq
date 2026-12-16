import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";

const userId = "u-migration";
const projectId = "11111111-1111-4111-8111-111111111111";
const ownerId = "22222222-2222-4222-8222-222222222222";
const assigneeId = "33333333-3333-4333-8333-333333333333";
const taskId = "44444444-4444-4444-8444-444444444444";
const routineId = "55555555-5555-4555-8555-555555555555";

async function fixture(t: test.TestContext) {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql: string, params?: unknown[]) => {
    if (!params?.length) {
      const result = await db.exec(sql);
      const last = result[result.length - 1];
      return { rows: last?.rows ?? [], rowCount: last?.rows?.length ?? 0 };
    }
    const result = await db.query(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query };
  await db.exec(`
    CREATE TABLE "user" (id TEXT PRIMARY KEY, name TEXT, email TEXT, "emailVerified" BOOLEAN DEFAULT false);
    CREATE SCHEMA collaboration;
    CREATE TABLE collaboration.organizations (
      id UUID PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE, created_by TEXT NOT NULL,
      personal_owner_id TEXT UNIQUE
    );
    CREATE TABLE collaboration.organization_members (
      organization_id UUID NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL,
      PRIMARY KEY (organization_id, user_id)
    );
    INSERT INTO "user" (id, name, email) VALUES ('${userId}', 'Migration', 'migration@example.test');
  `);
  await migrateApp(pool as never);
  await db.exec(`
    INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows) VALUES
      ('${ownerId}','${userId}','claude','Owner','/p','sleeping',80,24),
      ('${assigneeId}','${userId}','claude','Assignee','/p','sleeping',80,24);
    INSERT INTO floq_projects(id,user_id,name,cwd) VALUES ('${projectId}','${userId}','Project','/p');
    INSERT INTO project_task_settings(project_id,agent_session_id) VALUES ('${projectId}','${ownerId}');
    INSERT INTO automations(id,user_id,project_id,title,instructions,schedule) VALUES
      ('${routineId}','${userId}','${projectId}','Routine','Do the thing','{"kind":"daily"}');
    INSERT INTO project_tasks(id,user_id,project_id,title,description,assignee_session_id,created_by)
      VALUES ('${taskId}','${userId}','${projectId}','Task','Legacy description','${assigneeId}','user');
    INSERT INTO task_events(task_id,actor,kind,text) VALUES
      ('${taskId}','Owner','comment','Legacy event'),
      ('${taskId}','Assignee','comment','Second legacy event');
  `);
  return { db, pool };
}

async function counts(db: PGlite) {
  const result = await db.query<{ threads: number; messages: number; routines: number; members: number }>(`
    SELECT
      (SELECT count(*)::int FROM floq_channel_threads WHERE legacy_task_id='${taskId}') AS threads,
      (SELECT count(*)::int FROM floq_channel_messages WHERE thread_id='${taskId}') AS messages,
      (SELECT count(*)::int FROM floq_channel_routines WHERE legacy_automation_id='${routineId}') AS routines,
      (SELECT count(*)::int FROM floq_channel_members m JOIN floq_channels c ON c.id=m.channel_id
        WHERE c.project_id='${projectId}') AS members
  `);
  return result.rows[0]!;
}

test("legacy channel data copies once and startup preserves later user changes", async (t) => {
  const { db, pool } = await fixture(t);

  await migrateApp(pool as never);
  assert.deepEqual(await counts(db), { threads: 1, messages: 3, routines: 1, members: 2 });
  assert.deepEqual((await db.query<{ body: string }>(`SELECT body FROM floq_channel_messages WHERE thread_id='${taskId}' AND author_kind='system' ORDER BY seq`)).rows.map((row) => row.body), [
    "Owner: Legacy event",
    "Assignee: Second legacy event",
  ]);

  await migrateApp(pool as never);
  assert.deepEqual(await counts(db), { threads: 1, messages: 3, routines: 1, members: 2 });

  await db.exec(`
    DELETE FROM floq_channel_routines WHERE legacy_automation_id='${routineId}';
    DELETE FROM floq_channel_members WHERE session_id='${assigneeId}';
    UPDATE floq_channels SET is_default=FALSE WHERE project_id='${projectId}';
    INSERT INTO floq_channels(id,user_id,project_id,name,owner_session_id,is_default)
      VALUES ('66666666-6666-4666-8666-666666666666','${userId}','${projectId}','New default',NULL,TRUE);
  `);
  await migrateApp(pool as never);

  assert.deepEqual(await counts(db), { threads: 1, messages: 3, routines: 0, members: 1 });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM project_tasks WHERE id='${taskId}'`)).rows[0]!.n, 1,
    "legacy source tables remain intact");
});
