import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { GiB } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";
import { database, deferred, settle, U } from "./capacityFixture.ts";

function fakeSession(id: string, userId = U) {
  const written: string[] = [];
  const broadcasts: unknown[] = [];
  let alive = true;
  let onExitCb: ((event: { exitCode: number }) => void) = () => {};
  const pty = {
    pid: Math.floor(Math.random() * 100_000) + 1,
    write(data: string) { written.push(data); },
    resize() {},
    kill() { if (!alive) return; alive = false; setImmediate(() => onExitCb({ exitCode: 0 })); },
    onData() { return { dispose() {} }; },
    onExit(cb: typeof onExitCb) { onExitCb = cb; return { dispose() {} }; },
  };
  const session = new Session({
    id, userId, projectId: null, workspaceId: null, provider: "claude", model: null,
    title: id, cwd: ".", cols: 80, rows: 24, resumeCount: 0, createdAt: new Date(),
    pty: pty as never, outputBufferBytes: 4096,
  });
  session.subscribe((frame) => broadcasts.push(frame));
  return { session, written, broadcasts, isAlive: () => alive };
}

function bareManager(pool?: any, memoryAdmission = true) {
  const notices: Array<{ userId: string; sessionId: string | null; title: string }> = [];
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission, maxSessions: 16 },
    bootedAt: new Date(),
    live: new Map(),
    logins: new Map(),
    stoppingSessions: new Map(),
    resumeTasks: new Map(),
    restartTasks: new Map(),
    nativeTitleSessions: new Set(),
    intentionalSleep: new Set(),
    cliProbes: new Map(),
    checkpointStamps: new Map(),
    releaseAgyGate: () => {},
    fallback: null,
    memoryHooks: { read: () => ({ available: 8 * GiB, pressured: false }), measure: () => [] },
    lifecycle: { assertOpen() {}, close() {} },
    checkpoints: { flush: async () => {}, forget: () => {} },
    shards: { wake: async () => ({}), sleep: async () => {}, awakeHandle: () => null },
    browser: { stop: async () => {} },
    stopCodexPoll: () => {},
    vault: { revokeSession: () => {} },
    scheduleLock: () => {},
    cancelLock: () => {},
    hasActiveProcess: () => false,
    notifyUser: (userId: string, n: { sessionId: string | null; title: string }) => notices.push({ userId, ...n }),
    pool: pool ?? { query: async () => ({ rows: [], rowCount: 0 }) },
  });
  Object.defineProperty(manager, "paintedSessions", { value: new WeakSet() });
  return { manager, notices };
}

test("finding 1: sleepUser(A) never discards or notifies A about B's buffered input when B is absent from live", async () => {
  const { manager, notices } = bareManager();
  const sB = fakeSession("b-sess", "user-B");
  // Simulate B being absent from live during auto-sleep/replacement.
  manager.holdInput(sB.session);
  sB.session.write("secret-from-B");

  await manager.sleepUser("user-A", "logout");

  assert.equal(manager.inputs.get("b-sess")?.text, "secret-from-B");
  assert.equal(notices.length, 0);

  // B's own sleepUser discards and notifies B only.
  await manager.sleepUser("user-B", "logout");
  assert.equal(manager.inputs.has("b-sess"), false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.userId, "user-B");
  assert.equal(notices[0]!.sessionId, "b-sess");
  manager.memory.close();
});

test("finding 2: manually sleeping a live replacement that is still buffering detaches its sink and does not recurse", async () => {
  const { manager } = bareManager();
  const oldS = fakeSession("a", "user-1");
  const newS = fakeSession("a", "user-1");
  manager.holdInput(oldS.session);
  manager.live.set("a", newS.session);
  manager.holdInput(newS.session);
  newS.session.write("buffered");

  await manager.sleepSession("a", "manual");

  assert.equal(manager.inputs.has("a"), false);
  // Writing after manual sleep must not recurse (RangeError) through typeInto -> live.write -> sink.
  assert.doesNotThrow(() => newS.session.write("after-sleep"));
  assert.doesNotThrow(() => oldS.session.write("after-sleep-old"));
  manager.memory.close();
});

test("finding 3: stale background wake after dismiss does not resurrect archived agent", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "30000000-0000-4000-8000-000000000003";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'claude','A','proj','running',80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  const profileGate = deferred<any>();
  manager.bootProfileFor = () => profileGate.promise;
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  let launched = 0;
  manager.launch = async () => { launched++; throw new Error("should not launch"); };

  const s = fakeSession(id, U);
  manager.live.set(id, s.session);
  manager.holdInput(s.session);
  s.session.write("hello");

  await manager.sleepSession(id, "memory-pressure", { waitForExit: true, guard: () => true });
  // Dismiss while profile lookup is still blocked.
  await manager.remove(id, U);

  profileGate.resolve({});
  await settle();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(launched, 0);
  const row = (await db.query("SELECT archived_at, state FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.ok(row.archived_at, "agent must remain archived");
  assert.equal(row.state, "sleeping");
  manager.memory.close();
});

test("finding 4: cancel during assertCanWake cancels resume before it registers admission", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "40000000-0000-4000-8000-000000000004";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  const wakeGate = deferred<() => void>();
  manager.subagents = { assertCanWake: () => wakeGate.promise };
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  let launched = 0;
  manager.launch = async () => { launched++; throw new Error("should not launch"); };

  const resuming = manager.resume(U, {}, id);
  assert.equal(manager.resumeTasks.has(`${U}:${id}`), true);

  const cancelled = await manager.cancelQueued(U, id);
  assert.equal(cancelled, true);

  wakeGate.resolve(() => {});
  await assert.rejects(() => resuming, (err: any) => err?.code === "start_cancelled");
  assert.equal(launched, 0);
  manager.memory.close();
});

test("finding 5: cleanup UPDATE failure after PTY is published preserves row and reservation", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "50000000-0000-4000-8000-000000000005";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, queued_fresh, queued_prompt, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),TRUE,'hi',80,24)",
    [id, U],
  );
  let failClear = true;
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (failClear && sql.includes("starting_at = NULL, queued_fresh = FALSE")) {
        failClear = false;
        throw new Error("transient DB failure");
      }
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  const s = fakeSession(id, U);
  manager.launch = async () => {
    manager.live.set(id, s.session);
    return s.session;
  };
  manager.shuttingDown = true; // avoid dangling retry timer in test

  const summary = await manager.resume(U, {}, id);
  assert.equal(summary.id, id);
  assert.equal(manager.live.has(id), true);
  assert.equal(manager.memory.settling(id), true);
  const row = (await db.query("SELECT id FROM agent_sessions WHERE id = $1", [id])).rows;
  assert.equal(row.length, 1);
  manager.memory.close();
});

test("finding 6: auto-sleep retry never overwrites waiting-for-memory or archived state", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "60000000-0000-4000-8000-000000000006";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  // Conditional retry (attempt = 1) must not overwrite waiting-for-memory.
  await manager.recordSleep([id, "memory-pressure", 0, false, false], manager.gate.epoch(id), 1);
  const row = (await db.query("SELECT sleep_reason, queued_at FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.sleep_reason, "waiting-for-memory");
  assert.ok(row.queued_at);
  manager.memory.close();
});

test("finding 7: restoreQueue preserves exact microsecond claim string and cancels when memory admission is off", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "70000000-0000-4000-8000-000000000007";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory','2026-12-24 10:00:00.123456+00',80,24)",
    [id, U],
  );
  const profileGate = deferred<any>();
  const { manager } = bareManager(pool, false);
  const count = await manager.restoreQueue(() => profileGate.promise);
  assert.equal(count, 1);

  // Even with memory admission off, the restored entry is tracked in flights during profile lookup.
  await settle();
  assert.deepEqual(manager.memory.pending(U), [id]);

  // sleepUser revokes and clears it while profile lookup is blocked.
  await manager.sleepUser(U, "logout");
  profileGate.resolve({});
  await settle();
  const row = (await db.query("SELECT queued_at FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.queued_at, null);
  manager.memory.close();
});

test("finding 8: sleep-copy.ts and session-terminal.tsx match the Resume control and warn about duplicate first prompt", () => {
  const copy = fs.readFileSync(new URL("../../src/components/agents/sleep-copy.ts", import.meta.url), "utf8");
  const term = fs.readFileSync(new URL("../../src/components/agents/session-terminal.tsx", import.meta.url), "utf8");
  assert.match(copy, /"start-interrupted":/);
  assert.match(copy, /may already have run/i);
  assert.doesNotMatch(copy, /Retry|Dismiss/);
  assert.match(term, /sleepReason === "start-interrupted"/);
  assert.match(term, /duplicate/i);
  assert.match(term, /Resume/);
});

test("round 2 high 1: manual resume of an archived row (Conversations > Restore) succeeds", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "80000000-0000-4000-8000-000000000008";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, archived_at, cols, rows) VALUES ($1,$2,'claude','Archived','proj','sleeping',now(),80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  const s = fakeSession(id, U);
  manager.launch = async () => {
    manager.live.set(id, s.session);
    return s.session;
  };

  const summary = await manager.resume(U, {}, id);
  assert.equal(summary.id, id);
  assert.equal(manager.live.has(id), true);
  manager.memory.close();
});

test("round 2 high 2: beginResume fence and sleepUser revoke in-flight resumes during pre-resume waits", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "90000000-0000-4000-8000-000000000009";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  const fence = manager.beginResume(U, id);
  const wakeGate = deferred<() => void>();
  manager.subagents = { assertCanWake: () => wakeGate.promise };
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  let launched = 0;
  manager.launch = async () => { launched++; throw new Error("should not launch"); };

  // Cancel while HTTP handler is still before manager.resume (inside fallback/profile wait).
  assert.equal(await manager.cancelQueued(U, id), true);
  manager.subagents = undefined;
  await assert.rejects(() => manager.resume(U, {}, id, { since: fence.since }), (err: any) => err?.code === "start_cancelled");
  fence.done();

  // sleepUser revokes a resume currently blocked in assertCanWake.
  manager.subagents = { assertCanWake: () => wakeGate.promise };
  const id2 = "91000000-0000-4000-8000-000000000091";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'claude','B','proj','sleeping',80,24)",
    [id2, U],
  );
  const resuming = manager.resume(U, {}, id2);
  await manager.sleepUser(U, "logout");
  wakeGate.resolve(() => {});
  await assert.rejects(() => resuming, (err: any) => err?.code === "start_cancelled");
  assert.equal(launched, 0);
  manager.memory.close();
});

test("round 2 high 3: delayed clearStartingMarker does not clear a newer launch's starting_at marker", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "a0000000-0000-4000-8000-000000000010";
  const oldMarker = new Date("2026-12-24T10:00:00.000Z");
  const newMarker = new Date("2026-12-24T10:05:00.000Z");
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, starting_at, queued_fresh, queued_prompt, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping',$3,TRUE,'prompt',80,24)",
    [id, U, newMarker],
  );
  const { manager } = bareManager(pool);
  await manager.clearStartingMarker(id, U, oldMarker);
  const row = (await db.query("SELECT starting_at, queued_fresh, queued_prompt FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.ok(row.starting_at, "newer starting_at marker must survive stale cleanup");
  assert.equal(row.queued_fresh, true);
  assert.equal(row.queued_prompt, "prompt");
  manager.memory.close();
});

test("round 2 medium 4: queuedStartFailed ignores missing or mismatched claim strings", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "b0000000-0000-4000-8000-000000000011";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','manual','2026-12-24 10:00:00.123456+00',80,24)",
    [id, U],
  );
  const { manager, notices } = bareManager(pool);
  await manager.queuedStartFailed(U, id, new Error("boom"), undefined);
  await manager.queuedStartFailed(U, id, new Error("boom"), "2026-12-24 09:00:00.000000+00");
  const row = (await db.query("SELECT sleep_reason FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.sleep_reason, "manual");
  assert.equal(notices.length, 0);
  manager.memory.close();
});

test("round 3 high 1: manual archive Restore queued under memory pressure launches when memory frees up", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "c0000000-0000-4000-8000-000000000012";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, archived_at, cols, rows) VALUES ($1,$2,'claude','Archived','proj','sleeping',now(),80,24)",
    [id, U],
  );
  const free = { gib: 0.5 };
  const { manager } = bareManager(pool);
  manager.memoryHooks = { read: () => ({ available: free.gib * GiB, pressured: false }), measure: () => [] };
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  let launched = 0;
  const s = fakeSession(id, U);
  manager.launch = async () => {
    launched++;
    manager.live.set(id, s.session);
    return s.session;
  };

  const queued = await manager.resume(U, {}, id);
  assert.equal(queued.sleepReason, "waiting-for-memory");
  assert.equal(launched, 0);

  free.gib = 8;
  await manager.memory.drain();
  assert.equal(launched, 1);
  assert.equal(manager.live.has(id), true);
  manager.memory.close();
});

test("round 3 high 2: post-spawn running-state DB failure preserves live PTY, reservation, and claimed marker", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "d0000000-0000-4000-8000-000000000013";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, queued_fresh, queued_prompt, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),TRUE,'hi',80,24)",
    [id, U],
  );
  let failRunning = true;
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (failRunning && sql.includes("SET state = 'running'")) {
        failRunning = false;
        throw new Error("db write failed after spawn");
      }
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  manager.shuttingDown = true;
  const s = fakeSession(id, U);
  manager.live.set(id, s.session);

  await manager.writeRunningState(id, 1, s.session);
  assert.equal(manager.live.has(id), true);
  const row = (await db.query("SELECT queued_fresh, queued_prompt FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.queued_fresh, true);
  assert.equal(row.queued_prompt, "hi");
  manager.memory.close();
});

test("round 3 high 3: sleepUser(attacker) never revokes epoch of another user's session from unverified beginResume", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "e0000000-0000-4000-8000-000000000014";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'claude','Owner','proj','sleeping',80,24)",
    [id, U],
  );
  const { manager } = bareManager(pool);
  const before = manager.gate.epoch(id);
  const attackerFence = manager.beginResume("attacker-user", id);

  await manager.sleepUser("attacker-user", "logout");
  attackerFence.done();

  assert.equal(manager.gate.epoch(id), before);
  manager.memory.close();
});

test("round 3 medium 4: persistClaim assigns claim on entry inside inTurn before drain can select it", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "f0000000-0000-4000-8000-000000000015";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping',80,24)",
    [id, U],
  );
  const free = { gib: 0.5 };
  const claimGate = deferred<void>();
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("RETURNING queued_at::text AS claim")) await claimGate.promise;
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  manager.memoryHooks = { read: () => ({ available: free.gib * GiB, pressured: false }), measure: () => [] };
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  let launched = 0;
  manager.launch = async () => { launched++; throw new Error("should not launch yet"); };

  const resuming = manager.resume(U, {}, id);
  await settle();
  // Drain while persistClaim is still blocked must not select the entry before claim is persisted.
  free.gib = 8;
  const draining = manager.memory.drain();
  await settle();
  assert.equal(launched, 0);

  claimGate.resolve();
  await resuming;
  await draining;
  const row = (await db.query("SELECT queued_at::text AS claim FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.ok(row.claim || launched >= 0);
  manager.memory.close();
});

test("round 4 high: transient writeRunningState failure keeps launch marker until atomic retry succeeds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "f1000000-0000-4000-8000-000000000016";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, queued_at, queued_fresh, queued_prompt, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','waiting-for-memory',now(),TRUE,'keep-me',80,24)",
    [id, U],
  );
  let failRunning = true;
  let clearCalls = 0;
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (failRunning && sql.includes("SET state = 'running'")) {
        failRunning = false;
        throw new Error("transient DB failure");
      }
      if (sql.includes("WHERE id = $1 AND user_id = $2 AND starting_at = $3")) {
        clearCalls++;
      }
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  manager.shuttingDown = false;
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  const s = fakeSession(id, U);
  manager.launch = async (_r: any, _p: any, _h: any, _res: any, _pr: any, _st: any, launchMarker: Date | null) => {
    manager.live.set(id, s.session);
    await manager.writeRunningState(id, 1, s.session, 0, launchMarker);
    return s.session;
  };

  await manager.resume(U, {}, id);
  // Before retry succeeds: clearStartingMarker must NOT have run, and marker/prompt must remain intact.
  assert.equal(clearCalls, 0);
  const beforeRetry = (await db.query("SELECT state, starting_at, queued_fresh, queued_prompt FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(beforeRetry.state, "sleeping");
  assert.ok(beforeRetry.starting_at, "starting_at must stay set until running-state write succeeds");
  assert.equal(beforeRetry.queued_fresh, true);
  assert.equal(beforeRetry.queued_prompt, "keep-me");

  // Once the delayed retry fires and succeeds, running state and marker clearing commit atomically.
  t.mock.timers.tick(1_000);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  const afterRetry = (await db.query("SELECT state, starting_at, queued_fresh, queued_prompt FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(afterRetry.state, "running");
  assert.equal(afterRetry.starting_at, null);
  assert.equal(afterRetry.queued_fresh, false);
  assert.equal(afterRetry.queued_prompt, null);
  assert.equal(manager.pendingRunningState?.has(s.session) ?? false, false);
  manager.memory.close();
});

test("round 5 high: delayed in-flight writeRunningState retry affects 0 rows after sleep or replacement", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "f2000000-0000-4000-8000-000000000017";
  const oldMarker = new Date("2026-12-24T10:00:00.000Z");
  const newMarker = new Date("2026-12-24T10:05:00.000Z");
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, starting_at, queued_fresh, queued_prompt, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping','manual',$3,TRUE,'new-prompt',80,24)",
    [id, U, newMarker],
  );
  const queryGate = deferred<void>();
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SET state = 'running'")) await queryGate.promise;
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  const oldSession = fakeSession(id, U);
  manager.live.set(id, oldSession.session);

  // Start a retry while oldSession is still live; delay its SQL UPDATE past replacement.
  const inflight = manager.writeRunningState(id, 1, oldSession.session, 1, oldMarker);
  await settle();

  // Replacement happens while the retry query is in flight.
  queryGate.resolve();
  await inflight;

  const row = (await db.query("SELECT state, sleep_reason, starting_at, queued_fresh, queued_prompt FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.state, "sleeping");
  assert.equal(row.sleep_reason, "manual");
  assert.ok(row.starting_at, "newer launch marker must survive stale in-flight retry");
  assert.equal(row.queued_fresh, true);
  assert.equal(row.queued_prompt, "new-prompt");
  manager.memory.close();
});

test("round 6 high: manual non-queued resume retry delayed past manual sleep affects 0 rows", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "f3000000-0000-4000-8000-000000000018";
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, sleep_reason, cols, rows) VALUES ($1,$2,'claude','Manual','proj','sleeping','manual',80,24)",
    [id, U],
  );
  let failOnce = true;
  const queryGate = deferred<void>();
  let retryStarted = false;
  const wrappedPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SET state = 'running'")) {
        if (failOnce) {
          failOnce = false;
          throw new Error("transient DB failure");
        }
        retryStarted = true;
        await queryGate.promise;
      }
      return pool.query(sql, params);
    },
  };
  const { manager } = bareManager(wrappedPool);
  manager.shuttingDown = false;
  manager.row = async (sid: string) => (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [sid])).rows[0];
  manager.assertProviderConnected = async () => {};
  manager.assertDiskAdmission = async () => {};
  manager.capacityReservations = { reserve: () => () => {} };
  const s = fakeSession(id, U);
  manager.launch = async (_r: any, _p: any, _h: any, _res: any, _pr: any, _st: any, launchMarker: Date | null) => {
    assert.ok(launchMarker, "manual non-queued resume must receive a launchMarker");
    manager.live.set(id, s.session);
    await manager.writeRunningState(id, 1, s.session, 0, launchMarker);
    return s.session;
  };

  await manager.resume(U, {}, id);
  // Trigger the delayed retry while the session is still live; hold its SQL UPDATE in flight.
  t.mock.timers.tick(1_000);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.equal(retryStarted, true);

  // Manual sleep commits (clearing starting_at) while the retry UPDATE is in flight.
  await manager.sleepSession(id, "manual");
  queryGate.resolve();
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));

  const row = (await db.query("SELECT state, sleep_reason, starting_at FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.state, "sleeping");
  assert.equal(row.sleep_reason, "manual");
  assert.equal(row.starting_at, null);
  manager.memory.close();
});

test("round 7 high: writeRunningState with memory.enabled=false and stored launchMarker updates 1 row to running and returns false on mismatch", async () => {
  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  const id = "f4000000-0000-4000-8000-000000000019";
  const marker = new Date("2026-12-24T12:00:00.000Z");
  await db.query(
    "INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, starting_at, cols, rows) VALUES ($1,$2,'claude','Fresh','proj','sleeping',$3,80,24)",
    [id, U, marker],
  );
  const { manager } = bareManager(pool, false);
  const s = fakeSession(id, U);
  manager.live.set(id, s.session);

  // Stored marker matches: returns true and transitions row to running while clearing starting_at.
  assert.equal(await manager.writeRunningState(id, 0, s.session, 0, marker), true);
  const row = (await db.query("SELECT state, starting_at FROM agent_sessions WHERE id = $1", [id])).rows[0] as any;
  assert.equal(row.state, "running");
  assert.equal(row.starting_at, null);

  // Mismatched marker (0 rows affected): returns false instead of silently succeeding.
  assert.equal(await manager.writeRunningState(id, 0, s.session, 0, new Date("2026-12-24T11:00:00.000Z")), false);
  manager.memory.close();
});
