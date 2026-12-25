import assert from "node:assert/strict";
import test from "node:test";
import { GiB } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";
import { database, deferred, settle, U } from "./capacityFixture.ts";

function fakeSession(id: string, userId = "u") {
  const written: string[] = [];
  const broadcasts: unknown[] = [];
  const pty = {
    pid: Math.floor(Math.random() * 100_000) + 1,
    write(data: string) { written.push(data); },
    resize() {},
    kill() {},
    onData() { return { dispose() {} }; },
    onExit() { return { dispose() {} }; },
  };
  const session = new Session({
    id, userId, projectId: null, workspaceId: null, provider: "claude", model: null,
    title: id, cwd: ".", cols: 80, rows: 24, resumeCount: 0, createdAt: new Date(),
    pty: pty as never, outputBufferBytes: 4096,
  });
  session.subscribe((frame) => broadcasts.push(frame));
  return { session, written, broadcasts };
}

function bareManager(available = 8 * GiB) {
  const notices: Array<{ sessionId: string | null; title: string }> = [];
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission: true, maxSessions: 16 },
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
    memoryHooks: { read: () => ({ available, pressured: false }), measure: () => [] },
    lifecycle: { assertOpen() {}, close() {} },
    checkpoints: { flush: async () => {}, forget: () => {} },
    stopCodexPoll: () => {},
    vault: { revokeSession: () => {} },
    scheduleLock: () => {},
    notifyUser: (_u: string, n: { sessionId: string | null; title: string }) => notices.push(n),
    pool: { query: async () => ({ rows: [], rowCount: 0 }) },
  });
  Object.defineProperty(manager, "paintedSessions", { value: new WeakSet() });
  return { manager, notices };
}

test("typed text from old socket A and new socket B while readyFlow awaits arrives once in order, and late A writes reach new PTY", async () => {
  const { manager } = bareManager();
  const oldS = fakeSession("a");
  manager.live.set("a", oldS.session);
  manager.holdInput(oldS.session);

  // Old socket A writes while session is stopping.
  oldS.session.write("older ");

  // New session starts and is redirected because inputs has "a".
  const newS = fakeSession("a");
  manager.live.set("a", newS.session);
  manager.holdInput(newS.session);

  const ready = deferred<boolean>();
  manager.waitReady = () => ready.promise;
  const draining = manager.readyFlow(newS.session);

  // New socket B writes while readyFlow is awaiting waitReady.
  newS.session.write("newer\r");
  assert.deepEqual(newS.written, []);

  ready.resolve(true);
  await draining;

  // Both arrived in order before any new write.
  assert.equal(newS.written.join(""), "older newer\r");

  // Late write on old socket A still routes through the manager to the new PTY.
  oldS.session.write("late\r");
  assert.equal(newS.written.join(""), "older newer\rlate\r");
  manager.memory.close();
});

test("delete, manual sleep and shutdown discard held input and report it as not delivered", async () => {
  for (const mode of ["delete", "manual", "shutdown"] as const) {
    const { manager, notices } = bareManager();
    const s = fakeSession("a");
    manager.live.set("a", s.session);
    manager.holdInput(s.session);
    s.session.write("lost text");

    if (mode === "delete") {
      manager.row = async () => ({ id: "a", user_id: "u", provider: "claude" });
      manager.shards = { awakeHandle: () => null };
      await manager.remove("a", "u");
    } else if (mode === "manual") {
      await manager.sleepSession("a", "manual");
    } else {
      manager.discardInput("u", "a");
    }

    assert.equal(manager.inputs?.has("a") ?? false, false, mode);
    assert.ok(s.broadcasts.some((f: any) => f.type === "error" && f.code === "input_not_delivered"), mode);
    assert.ok(notices.some((n) => n.sessionId === "a" && /not delivered/i.test(n.title)), mode);
    assert.deepEqual(s.written, [], mode);
    manager.memory.close();
  }
});

test("replacement reserves memory before releasing the old process so a concurrent start cannot steal it", async () => {
  const free = { bytes: 1.0 * GiB };
  const { manager } = bareManager();
  manager.memoryHooks = {
    read: () => ({ available: free.bytes, pressured: false }),
    measure: () => [],
  };
  manager.sleepIdleAgents = async () => 0;

  const stopDone = deferred();
  let concurrentAdmission: unknown;
  const replacing = manager.replacing("u", "a", async () => {
    // Release old process's memory inside the replacement, while the replacement ticket is held.
    manager.memory.release("a");
    // Another start tries to grab memory right now in the gap.
    concurrentAdmission = await manager.memory.admit({ id: "b", userId: "u", byUser: true, run: async () => {} });
    await stopDone.promise;
    return "replaced";
  });

  await settle();
  stopDone.resolve();
  assert.equal(await replacing, "replaced");
  assert.ok(concurrentAdmission && "queued" in (concurrentAdmission as object), "unrelated start must queue while replacement holds its reservation");
  assert.equal(manager.memory.settling("a"), true);
  manager.memory.close();
});

test("an open port request protects an agent from automatic sleep", () => {
  const { manager } = bareManager();
  const s = fakeSession("a");
  s.session.lastInputAt; // ensure getter works
  // Backdate lastInputAt beyond RECENT_INPUT_MS so only pendingApprovals protects it.
  Object.defineProperty(s.session, "lastInputAt", { value: Date.now() - 120_000 });
  manager.live.set("a", s.session);
  manager.liveStatus = () => "idle";
  manager.screenStatus = () => "idle";
  manager.readAgentTurn = () => null;
  manager.pendingApprovals = () => [{ requester: { id: "a" } }];
  assert.equal(manager.mayAutoSleep(s.session), false);
  manager.pendingApprovals = () => [];
  assert.equal(manager.mayAutoSleep(s.session), true);
  manager.memory.close();
});

