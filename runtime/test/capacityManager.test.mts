import assert from "node:assert/strict";
import test from "node:test";
import { GiB, WAITING_FOR_MEMORY } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";

/** A manager with only what admission touches: rows, live sessions, and a launch that records what it started. */
function fixture(options: { enabled?: boolean; freeGiB?: number; live?: Array<{ id: string; lastActivity?: number; status?: string }> } = {}) {
  const state = { free: (options.freeGiB ?? 8) * GiB, launched: [] as string[], slept: [] as string[] };
  const rows = new Map<string, any>();
  const statuses = new Map<string, string>();
  const manager = Object.create(SessionManager.prototype) as any;
  const session = (id: string, lastActivity: number) => ({ id, userId: "u", provider: "claude", state: "running", isAlive: true, lastActivity, toSummary: () => ({ id, pid: null }) });
  const live = new Map((options.live ?? []).map((s) => { statuses.set(s.id, s.status ?? "idle"); return [s.id, session(s.id, s.lastActivity ?? 0)]; }));
  Object.assign(manager, {
    config: { memoryAdmission: options.enabled ?? true, maxSessions: 16 },
    live, logins: new Map(), stoppingSessions: new Map(), fallback: null, resumeTasks: new Map(), restartTasks: new Map(),
    memoryHooks: { read: () => ({ available: state.free, pressured: false }), measure: () => [] },
    lifecycle: { assertOpen() {} },
    pool: { query: async (sql: string, params: any[]) => {
      const row = rows.get(params[0]);
      if (row && sql.includes("sleep_reason = $3")) row.sleep_reason = params[2];
      return { rows: row ? [row] : [] };
    } },
    row: async (id: string) => rows.get(id),
    liveStatus: (s: { id: string }) => statuses.get(s.id),
    readAgentTurn: () => null,
    sleepSession: async (id: string) => { state.slept.push(id); live.delete(id); state.free += GiB; },
  });
  return { manager, state, rows, statuses, live };
}

test("an agent start that fits is admitted; one that does not is queued and marked, not failed", async () => {
  const { manager, state, rows } = fixture({ freeGiB: 0.5 });
  rows.set("a", { id: "a", user_id: "u", provider: "claude", sleep_reason: null, state: "sleeping", created_at: new Date() });
  const result = await manager.admitStart("u", "a", true, async () => { state.launched.push("a"); });
  assert.equal(result.queued.sleepReason, WAITING_FOR_MEMORY);
  assert.deepEqual(manager.memoryCapacity("u"), { agents: 0, waiting: [{ id: "a", position: 1 }] });
  state.free = 8 * GiB;
  await manager.memory.drain();
  assert.deepEqual(state.launched, ["a"]);
  assert.deepEqual(manager.memoryCapacity("u").waiting, []);
  manager.memory.close();
});

test("room is made from the longest idle agents only, never a working or asking one", async () => {
  const { manager, state } = fixture({
    freeGiB: 0.5,
    live: [{ id: "new-idle", lastActivity: 3000 }, { id: "old-working", lastActivity: 1, status: "working" }, { id: "old-asking", lastActivity: 2 },
      { id: "at-prompt", lastActivity: 3, status: "waiting-for-input" }, { id: "old-idle", lastActivity: 1000 }],
  });
  manager.pendingApprovals = () => [{ requester: { id: "old-asking" } }];
  const result = await manager.admitStart("u", "a", true, async () => {});
  assert.ok(result.ticket, "one sleep freed enough");
  assert.deepEqual(state.slept, ["old-idle"]);
  manager.memory.close();
});

test("with admission off (servers by default) nothing is read, slept or queued", async () => {
  const { manager, state } = fixture({ enabled: false, freeGiB: 0, live: [{ id: "idle" }] });
  manager.memoryHooks = { read: () => { throw new Error("must not read"); } };
  const result = await manager.admitStart("u", "a", false, async () => {});
  assert.ok(result.ticket);
  assert.deepEqual(state.slept, []);
  assert.deepEqual(manager.memoryCapacity("u"), { agents: "unknown", waiting: [] });
});

test("resume queues an agent without waking its home, and starts it once when memory frees up", async () => {
  const { manager, state, rows } = fixture({ freeGiB: 0.5 });
  rows.set("a", { id: "a", user_id: "u", provider: "claude", sleep_reason: "idle", state: "sleeping", created_at: new Date(), resume_count: 0 });
  let wakes = 0;
  Object.assign(manager, {
    stoppingSessions: new Map(),
    assertProviderConnected: async () => {}, assertDiskAdmission: async () => {},
    capacityReservations: { reserve: () => () => {} },
    shards: { wake: async () => { wakes++; return {}; } },
    launch: async (row: any) => { state.launched.push(row.id); return { resumeCount: 1, toSummary: () => ({ id: row.id, state: "running" }) }; },
  });
  const queued = await manager.resume("u", {}, "a");
  assert.equal(queued.sleepReason, WAITING_FOR_MEMORY);
  assert.equal((await manager.resume("u", {}, "a")).sleepReason, WAITING_FOR_MEMORY, "asking again keeps one place");
  assert.equal(wakes, 0);
  assert.equal(manager.memoryCapacity("u").waiting.length, 1);
  state.free = 8 * GiB;
  await manager.memory.drain();
  assert.deepEqual(state.launched, ["a"]);
  manager.memory.close();
});

test("sleeping a queued agent takes it out of the queue, and locking the home drops the user's queue", async () => {
  const { manager, state, rows } = fixture({ freeGiB: 0.5 });
  delete manager.sleepSession;
  rows.set("a", { id: "a", user_id: "u", provider: "claude", sleep_reason: null, state: "sleeping", created_at: new Date() });
  await manager.admitStart("u", "a", true, async () => { state.launched.push("a"); });
  await manager.sleepSession("a", "manual");
  rows.set("b", { ...rows.get("a"), id: "b" });
  await manager.admitStart("u", "b", false, async () => { state.launched.push("b"); });
  manager.memory.cancelUser("u");
  state.free = 8 * GiB;
  await manager.memory.drain();
  assert.deepEqual(state.launched, []);
  manager.memory.close();
});
