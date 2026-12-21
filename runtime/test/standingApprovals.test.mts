import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrateApp } from "../src/db.ts";
import { StandingApprovals } from "../src/standingApprovals.ts";
import { Approvals } from "../src/approvals.ts";
import { dangerTokens, STANDING_DANGER } from "../src/approvalText.ts";

const U = "user-1", A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
async function setup() {
  const db = new PGlite();
  const pool = { async query(sql: string, params?: unknown[]) { if (!params?.length) { const r = await db.exec(sql); const x = r.at(-1); return { rows: x?.rows ?? [], rowCount: x?.rows?.length ?? 0 }; } const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; } };
  await db.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY)`); await migrateApp(pool as never); await db.exec(`INSERT INTO "user" VALUES ('${U}')`);
  await db.exec(`INSERT INTO agent_sessions(id,user_id,provider,title,cwd,state,cols,rows,parent_session_id) VALUES ('${A}','${U}','claude','Lead','/','running',80,24,NULL),('${B}','${U}','claude','Child','/','running',80,24,'${A}'),('${C}','${U}','claude','Other','/','running',80,24,NULL)`);
  return { db, pool, sa: new StandingApprovals(pool as never) };
}
const valid = (extra = {}) => ({ sessionId: A, patterns: ["git push origin *"], expiresAt: new Date(Date.now() + 60_000).toISOString(), ...extra });

test("danger tokens exported and a wildcard cannot satisfy a literal danger token", async (t) => {
  assert.ok(STANDING_DANGER.includes("main")); assert.deepEqual(dangerTokens("git push origin main"), ["main"]);
  const { db, pool, sa } = await setup(); t.after(() => db.close());
  await sa.create(U, valid({ patterns: ["git push origin *"] }));
  assert.equal(await sa.grant(U, A, A, "git push origin main", "approval1"), null);
  await sa.create(U, valid({ patterns: ["git push origin main"] }));
  assert.ok(await sa.grant(U, A, A, "git push origin main", "approval2"));
  void pool;
});

test("subagent coverage covers requester and target; uncovered requester cannot ask on behalf", async (t) => {
  const { db, sa } = await setup(); t.after(() => db.close());
  await sa.create(U, valid({ includeSubagents: true }));
  assert.ok(await sa.grant(U, B, B, "git push origin feature", "approval1"));
  assert.equal(await sa.grant(U, C, B, "git push origin feature", "approval2"), null);
  assert.equal(await sa.grant(U, A, C, "git push origin feature", "approval3"), null);
});

test("expiry, revoke, atomic maxUses and restart persistence", async (t) => {
  const { db, pool, sa } = await setup(); t.after(() => db.close());
  const created = await sa.create(U, valid({ patterns: ["deploy *"], maxUses: 1 }));
  const id = created.standingApproval.id;
  const grants = await Promise.all([sa.grant(U, A, A, "deploy preview", "approval1"), sa.grant(U, A, A, "deploy preview", "approval2")]);
  assert.equal(grants.filter(Boolean).length, 1);
  const restarted = new StandingApprovals(pool as never);
  assert.equal((await restarted.list(U)).standingApprovals[0].status, "used_up");
  const other = await restarted.create(U, valid({ patterns: ["run *"] }));
  await restarted.revoke(U, other.standingApproval.id);
  assert.equal(await restarted.grant(U, A, A, "run task", "approval3"), null);
  assert.equal((await restarted.list(U)).standingApprovals.find((x) => x.id === other.standingApproval.id)?.status, "revoked");
  assert.equal((await restarted.create(U, { ...valid(), expiresAt: new Date(Date.now() + 25 * 3600_000).toISOString() }).catch((e) => { assert.match(e.message, /24 hours/); return { standingApproval: null as never }; })).standingApproval, null);
});

test("automatic grants are normal single-use approvals and verify --consume remains single-use", async (t) => {
  const { db, pool, sa } = await setup(); t.after(() => db.close());
  await sa.create(U, valid({ patterns: ["deploy *"], maxUses: 3 }));
  const approvals = new Approvals({ standingGrant: (u, r, target, action, approval) => sa.grant(u, r, target, action, approval) });
  const who = { id: A, name: "Lead", provider: "claude" as const, projectId: null, projectName: null };
  const result = await approvals.request(U, { requester: who, target: who, action: "deploy preview" });
  assert.equal(result.status, "granted"); assert.ok(result.standing);
  assert.equal((await approvals.verify(U, A, result.id, { consume: true, action: "deploy preview" })).valid, true);
  assert.equal((await approvals.verify(U, A, result.id, { consume: true, action: "deploy preview" })).status, "CONSUMED");
});
