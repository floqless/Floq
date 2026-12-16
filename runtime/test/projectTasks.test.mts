import test from "node:test";
import assert from "node:assert/strict";
import { ProjectTasks, buildDispatchText, cleanTaskInput, decideDispatch, DISPATCH_BACKOFF_MS } from "../src/projectTasks.ts";
import { Automations, checkSchedule } from "../src/automations.ts";
import { TaskScheduler, SCHEDULER_LOCK_KEY } from "../src/taskScheduler.ts";
import { HttpError } from "../src/errors.ts";

const NOW = new Date("2026-06-19T12:00:00Z");
const P = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const L = "33333333-3333-4333-8333-333333333333";
const base = { status: "todo", runAt: null, autoAgent: true, now: NOW, assigneeSessionId: null, settingsAgentSessionId: null, leadSessionId: L, recentFailure: false };

test("decideDispatch: only todo tasks of auto-agent projects at/after run_at, to assignee > settings agent > lead", () => {
  assert.deepEqual(decideDispatch(base), { action: "dispatch", targetSessionId: L });
  assert.deepEqual(decideDispatch({ ...base, settingsAgentSessionId: A }), { action: "dispatch", targetSessionId: A });
  assert.deepEqual(decideDispatch({ ...base, settingsAgentSessionId: A, assigneeSessionId: P }), { action: "dispatch", targetSessionId: P });
  assert.equal(decideDispatch({ ...base, autoAgent: false }).reason, "auto_off");
  for (const status of ["in_progress", "blocked", "done", "cancelled"]) assert.equal(decideDispatch({ ...base, status }).reason, "not_todo");
  assert.equal(decideDispatch({ ...base, runAt: new Date("2026-06-19T12:00:01Z") }).reason, "scheduled");
  assert.equal(decideDispatch({ ...base, runAt: new Date("2026-06-19T12:00:00Z") }).action, "dispatch"); // at the instant
  assert.equal(decideDispatch({ ...base, runAt: new Date("2026-06-01T00:00:00Z") }).action, "dispatch");
  assert.equal(decideDispatch({ ...base, recentFailure: true }).reason, "backoff");
  assert.equal(decideDispatch({ ...base, leadSessionId: null }).reason, "no_target");
});

test("buildDispatchText carries id, title, description and the CLI to report with", () => {
  const text = buildDispatchText({ id: P, title: "Pay invoices", description: "all of them", priority: "high", dueAt: null, createdBy: "user" });
  for (const part of [P, "Pay invoices", "all of them", "Priority: high", `floq task done ${P}`, `floq task update ${P}`]) assert.ok(text.includes(part), part);
  assert.ok(!text.includes("\n"));
});

test("cleanTaskInput validates and leaves absent fields absent", () => {
  assert.deepEqual(cleanTaskInput({}), {});
  assert.equal(cleanTaskInput({ title: "  a   b " }).title, "a b");
  assert.equal(cleanTaskInput({ dueAt: null }).dueAt, null);
  assert.equal(cleanTaskInput({ runAt: "2026-06-19T12:00:00+02:00" }).runAt, "2026-06-19T10:00:00.000Z");
  const bad = (input, code) => assert.throws(() => cleanTaskInput(input), (e) => e instanceof HttpError && e.status === 400 && e.code === code, JSON.stringify(input));
  bad({ title: "" }, "invalid_title");
  bad({ title: 5 }, "invalid_title");
  bad({ title: "x".repeat(201) }, "invalid_title");
  bad({ description: 1 }, "invalid_description");
  bad({ status: "finished" }, "invalid_status");
  bad({ priority: "asap" }, "invalid_priority");
  bad({ dueAt: "tomorrow" }, "invalid_dueAt");
  bad({ runAt: 12 }, "invalid_runAt");
  bad({ assigneeSessionId: "not-a-uuid" }, "invalid_assignee");
  bad({ position: "1" }, "invalid_position");
});

test("service rejects bad input with 400 before touching the database (REST validation)", async () => {
  const queries = [];
  const pool = { query: async (sql) => { queries.push(sql); return { rows: [{ ok: 1 }] }; } };
  const svc = new ProjectTasks(pool);
  await assert.rejects(svc.create("u", P, {}), (e) => e.status === 400 && e.code === "invalid_title");
  await assert.rejects(svc.create("u", P, { title: "ok", priority: "nope" }), (e) => e.status === 400 && e.code === "invalid_priority");
  await assert.rejects(svc.putSettings("u", P, { autoAgent: "yes" }), (e) => e.status === 400);
  await assert.rejects(svc.putSettings("u", P, { autoAgent: true, agentSessionId: "x" }), (e) => e.status === 400);
  await assert.rejects(svc.comment("u", P, A, "   "), (e) => e.status === 404 || e.status === 400);
  await assert.rejects(svc.requireProject("u", "not-a-uuid"), (e) => e.status === 404);
  assert.ok(queries.every((q) => !/INSERT INTO project_tasks/.test(q)));
});

test("automation schedule validation is a 400 naming the field", () => {
  assert.throws(() => checkSchedule({ kind: "once", at: "2020-01-01T00:00:00Z" }, NOW), (e) => e instanceof HttpError && e.status === 400 && e.details?.field === "schedule.at");
  assert.throws(() => checkSchedule({ kind: "recurring", freq: "daily", time: "9", timezone: "UTC", startDate: "2026-01-01" }, NOW), (e) => e.details?.field === "schedule.time");
  assert.equal(checkSchedule({ kind: "recurring", freq: "monthly", monthDay: 19, time: "09:00", timezone: "America/Sao_Paulo", startDate: "2026-01-01" }, NOW).interval, 1);
});

// Legacy write and dispatch paths are now inert; channel threads own scheduled work.
test("legacy project-task dispatcher is disabled without touching task storage or delivery", async () => {
  const pool = { query: async () => { throw new Error("legacy dispatcher must not query"); } };
  let delivered = false;
  assert.equal(await new ProjectTasks(pool).dispatchDue(NOW, { deliver: async () => { delivered = true; return "delivered"; }, notify: async () => undefined }), 0);
  assert.equal(delivered, false);
});

test("legacy automation ticking is disabled without creating project tasks", async () => {
  const pool = { connect: async () => { throw new Error("legacy automation tick must not connect"); }, query: async () => { throw new Error("legacy automation tick must not query"); } };
  assert.equal(await new Automations(pool, new ProjectTasks(pool)).tickDue(NOW, { notify: async () => undefined }), 0);
});

test("scheduler runs channel routines and scheduled threads under the shared advisory lock", async () => {
  const calls = [];
  let lock = true;
  const client = { query: async (sql) => { calls.push(/try_advisory_lock/.test(sql) ? "lock" : /advisory_unlock/.test(sql) ? "unlock" : sql); return { rows: [{ ok: lock }] }; }, release: () => calls.push("release") };
  const pool = { connect: async () => client };
  const routines = { tickDue: async () => { calls.push("routines"); return 2; } };
  const threads = { tick: async () => { calls.push("threads"); return 3; } };
  const scheduler = new TaskScheduler(pool, routines, threads, {});
  assert.deepEqual(await scheduler.tick(NOW), { routines: 2, threads: 3 });
  assert.deepEqual(calls, ["lock", "routines", "threads", "unlock", "release"]);
  calls.length = 0; lock = false;
  assert.equal(await scheduler.tick(NOW), null);
  assert.deepEqual(calls, ["lock", "release"]);
  assert.ok(Number.isSafeInteger(SCHEDULER_LOCK_KEY));
});

test("scheduler releases its lock after a channel phase fails and prevents overlapping ticks", async () => {
  const calls = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = { query: async (sql) => { calls.push(/try/.test(sql) ? "lock" : /advisory_unlock/.test(sql) ? "unlock" : "?"); return { rows: [{ ok: true }] }; }, release: () => undefined };
  const scheduler = new TaskScheduler({ connect: async () => client }, { tickDue: async () => { await gate; throw new Error("phase failed"); } }, { tick: async () => 0 }, {});
  const first = scheduler.tick(NOW);
  assert.equal(await scheduler.tick(NOW), null);
  release();
  await assert.rejects(first, /phase failed/);
  assert.deepEqual(calls, ["lock", "unlock"]);
});
