import assert from "node:assert/strict";
import test from "node:test";
import { GiB, MemoryAdmission, AGE_MS, DRAIN_MS } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise<void>((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

/** A real Session on a PTY that records what it is typed. */
function realSession(id: string, provider = "claude") {
  const typed: string[] = [];
  let exit: (e: { exitCode: number }) => void = () => {};
  const pty = { pid: 1, onData: () => ({ dispose() {} }), onExit: (cb: any) => { exit = cb; return { dispose() {} }; }, write: (d: string) => { typed.push(d); }, resize() {}, kill: () => { queueMicrotask(() => exit({ exitCode: 0 })); } };
  const session = new Session({ id, userId: "u", provider: provider as never, title: id, cwd: ".", cols: 80, rows: 24, outputBufferBytes: 4096, pty: pty as never });
  return { session, typed };
}

/** The real sleepSession and eligibility rules; every await in them can be held. */
function sleeper(provider = "claude", options: { turn?: unknown; screen?: string | null } = {}) {
  const { session, typed } = realSession("a", provider);
  const gates: Partial<Record<"wake" | "capture" | "flush" | "update", ReturnType<typeof deferred>>> = {};
  const revoked: string[] = [];
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission: true, maxSessions: 16 }, live: new Map([["a", session]]), logins: new Map(), fallback: null,
    stoppingSessions: new Map(), intentionalSleep: new Set(), nativeTitleSessions: new Map(), cliProbes: new Map(), checkpointStamps: new Map(), credMtime: new Map(),
    vault: { revokeSession: (id: string) => { revoked.push(id); } },
    shards: { wake: async () => { await gates.wake?.promise; return {}; } },
    captureCodexId: async () => { await gates.capture?.promise; return true; },
    checkpoints: { flush: async () => { await gates.flush?.promise; }, forget() {} },
    pool: { query: async () => { await gates.update?.promise; return { rows: [] }; } },
    readAgentTurn: () => ("turn" in options ? options.turn : { status: "idle", mtimeMs: 0 }),
    screenStatus: () => options.screen ?? null,
    stopCodexPoll() {}, releaseAgyGate() {}, scheduleLock() {}, syncCodexCredential: async () => {}, codexAuthPath: () => "x", removeHome() {},
  });
  const sleep = () => manager.sleepIdleAgents("memory-pressure", { enough: () => false }) as Promise<void>;
  return { manager, session, typed, gates, revoked, sleep };
}

for (const [gate, provider] of [["wake", "codex"], ["capture", "codex"], ["flush", "claude"]] as const) {
  test(`input arriving while the sleep waits on ${gate} aborts it and takes nothing from the agent`, async () => {
    const t = sleeper(provider);
    t.gates[gate] = deferred();
    const done = t.sleep();
    await settle();
    t.session.write("do this now\r");
    t.gates[gate]!.resolve();
    await done;
    assert.ok(t.manager.live.has("a"));
    assert.ok(t.session.isAlive);
    assert.deepEqual(t.revoked, []);
    assert.deepEqual(t.typed, ["do this now\r"]);
  });
}

test("an approval, a usage-limit wait or a new turn that appears during the sleep aborts it", async () => {
  for (const change of ["approval", "limit", "working"] as const) {
    const t = sleeper();
    t.gates.flush = deferred();
    const done = t.sleep();
    await settle();
    if (change === "approval") t.manager.pendingApprovals = () => [{ requester: { id: "a" } }];
    if (change === "limit") t.manager.fallback = { waitingSince: () => 1 };
    if (change === "working") t.manager.readAgentTurn = () => ({ status: "working", mtimeMs: Date.now() });
    t.gates.flush.resolve();
    await done;
    assert.ok(t.manager.live.has("a"), change);
  }
});

test("what is typed during the last step is kept and typed into the next process", async () => {
  const t = sleeper();
  t.gates.update = deferred();
  const done = t.sleep();
  await settle();
  assert.equal(t.manager.live.has("a"), false);
  t.session.write("and this\r");
  t.gates.update.resolve();
  await done;
  t.session.write("too\r");
  assert.deepEqual(t.typed, []);
  const next = realSession("a");
  Object.defineProperty(t.manager, "paintedSessions", { value: new WeakSet() });
  t.manager.waitReady = async () => true;
  // As launch() does for a session with something held.
  t.manager.live.set("a", next.session);
  t.manager.holdInput(next.session);
  await t.manager.readyFlow(next.session);
  assert.deepEqual(next.typed, ["and this\rtoo\r"]);
});

test("a quiet agent whose state cannot be told is left alone", async () => {
  for (const provider of ["opencode", "antigravity", "claude", "codex"]) {
    const t = sleeper(provider, { turn: null });
    (t.session as any)._lastActivity = 0;
    await t.sleep();
    assert.ok(t.manager.live.has("a"), provider);
  }
  const seen = sleeper("claude", { turn: null, screen: "idle" });
  await seen.sleep();
  assert.equal(seen.manager.live.has("a"), false);
});

test("an agent woken by a message is spared, unless the person's start has nothing else", async () => {
  const t = sleeper();
  t.manager.wokenAt = new Map([["a", Date.now()]]);
  await t.sleep();
  await t.manager.sleepIdleAgents("memory-pressure", { enough: () => false, byUser: false });
  assert.ok(t.manager.live.has("a"));
  await t.manager.sleepIdleAgents("memory-pressure", { enough: () => false, byUser: true });
  assert.equal(t.manager.live.has("a"), false);
});

function admission(free = 8) {
  const state = { free: free * GiB, pressured: false, now: 1_000_000, ran: [] as string[] };
  const hooks: any = { makeRoom: async () => {}, agentPids: () => [], measure: () => [], read: () => ({ available: state.free, pressured: state.pressured }), now: () => state.now };
  const memory = new MemoryAdmission(true, hooks);
  const start = (id: string, byUser = true) => ({ id, userId: "u", byUser, run: async () => { state.ran.push(id); } });
  return { memory, state, hooks, start };
}

test("cancel reaches a start that left the queue but has no process, and an old ticket cannot touch a newer one", async () => {
  const { memory, state, start } = admission(0.5);
  const gate = deferred();
  const seen: boolean[] = [];
  await memory.admit({ ...start("a"), run: async () => { await gate.promise; seen.push(true); } });
  state.free = 8 * GiB;
  const draining = memory.drain();
  await settle();
  // Admitted and not yet a process: locking the home still finds it, so its gate can be revoked.
  assert.deepEqual(memory.pending("u"), ["a"]);
  gate.resolve();
  await draining;
  assert.deepEqual(seen, [true]);

  const first = (await memory.admit(start("b"))) as any;
  first.admitted.failed();
  const second = (await memory.admit(start("b"))) as any;
  first.admitted.failed();
  first.admitted.started();
  assert.deepEqual(memory.pending("u"), ["b"]);
  assert.equal(memory.settling("b"), true);
  second.admitted.started();
  memory.close();
});

test("the same id twice never gets two starts; close during makeRoom starts and queues nothing", async () => {
  const { memory, state, hooks, start } = admission(8);
  assert.ok("admitted" in (await memory.admit(start("a"))));
  assert.ok("starting" in (await memory.admit(start("a"))));

  state.free = 0;
  const room = deferred();
  hooks.makeRoom = async () => { await room.promise; state.free = 8 * GiB; };
  const pending = memory.admit(start("b"));
  await settle();
  memory.close();
  room.resolve();
  await assert.rejects(pending, /shutting down/);
  await memory.drain();
  assert.deepEqual(state.ran, []);
  assert.equal(memory.queuedCount, 0);
  await assert.rejects(memory.admit(start("c")), /shutting down/);
});

test("the timer alone drains the queue", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { memory, state, start } = admission(0.5);
  await memory.admit(start("a"));
  state.free = 8 * GiB;
  t.mock.timers.tick(DRAIN_MS);
  await settle();
  assert.deepEqual(state.ran, ["a"]);
  memory.close();
});

test("unreadable memory admits under pressure; an agent's start ages into the person's class", async () => {
  const unknown = admission();
  unknown.hooks.read = () => ({ available: null, pressured: true });
  assert.ok("admitted" in (await unknown.memory.admit(unknown.start("a"))));

  const { memory, state, start } = admission(0);
  await memory.admit(start("agent", false));
  await memory.admit(start("user-1"));
  assert.equal(memory.position("agent"), 2);
  state.now += AGE_MS;
  await memory.admit(start("user-2"));
  assert.equal(memory.position("agent"), 1);
  memory.close();
});

test("a temporary limit keeps the place; a replacement counts against new starts without being refused", async () => {
  const { memory, state, hooks, start } = admission(0.5);
  const failures: string[] = [];
  let limited = true;
  hooks.retryable = (error: unknown) => (error as Error).message === "limit";
  hooks.onStartFailed = (s: { id: string }) => failures.push(s.id);
  await memory.admit({ ...start("a"), run: async () => { if (limited) throw new Error("limit"); state.ran.push("a"); } });
  state.free = 8 * GiB;
  await memory.drain();
  assert.equal(memory.position("a"), 1);
  limited = false;
  state.now += 4 * DRAIN_MS;
  await memory.drain();
  assert.deepEqual([state.ran, failures], [["a"], []]);

  state.free = GiB;
  memory.hold("replacement-1", "u");
  memory.hold("replacement-2", "u");
  assert.ok("queued" in (await memory.admit(start("new"))));
  memory.close();
});
