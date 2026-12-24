import assert from "node:assert/strict";
import test from "node:test";
import { GiB } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";
import { deferred, settle } from "./capacityFixture.ts";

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

test("randomised interleaving of start, resume, sleep, cancel, delete and type keeps all invariants", async () => {
  // Deterministic LCG so failures are reproducible.
  let seed = 0x51a7c0de;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)]!;

  const { manager } = bareManager(6 * GiB);
  const ids = ["s1", "s2", "s3", "s4"];
  const now = { t: 1_000 };
  manager.memoryHooks = {
    read: () => ({ available: 6 * GiB, pressured: false }),
    measure: () => [],
    now: () => now.t,
  };
  manager.sleepIdleAgents = async () => 0;

  interface FakeProc { id: string; token: number; alive: boolean; written: string[]; redirect?: (d: string) => void }
  const activeProcs = new Map<string, FakeProc[]>();
  const liveProc = new Map<string, FakeProc>();
  const deleted = new Set<string>();
  const cancelled = new Set<string>();
  const deliveredTokens = new Map<string, string[]>();
  const discardedTokens = new Map<string, string[]>();
  const allTypedTokens = new Map<string, string[]>();
  const bufferedTokens = new Map<string, string[]>();
  let nextProc = 1;
  let nextTok = 1;

  for (const id of ids) {
    activeProcs.set(id, []);
    deliveredTokens.set(id, []);
    discardedTokens.set(id, []);
    allTypedTokens.set(id, []);
    bufferedTokens.set(id, []);
  }

  const checkInvariants = (step: number) => {
    for (const id of ids) {
      const alive = (activeProcs.get(id) ?? []).filter((p) => p.alive);
      assert.ok(alive.length <= 1, `step ${step}: session ${id} has ${alive.length} live processes`);
      if (deleted.has(id) || cancelled.has(id)) {
        assert.equal(alive.length, 0, `step ${step}: deleted/cancelled session ${id} has a live process`);
      }
      // Every reservation corresponds to either an active process (settling) or an in-flight start.
      const held = (manager.memory as any).reservations.has(id);
      const flight = (manager.memory as any).flights.has(id);
      if (flight) assert.ok(held, `step ${step}: flight ${id} without reservation`);

      // Typed text: delivered + discarded + buffered === all typed, in exact order, no duplicates.
      const combined = [...deliveredTokens.get(id)!, ...discardedTokens.get(id)!, ...bufferedTokens.get(id)!];
      assert.equal(combined.length, allTypedTokens.get(id)!.length, `step ${step}: token count mismatch for ${id}`);
      const delivered = deliveredTokens.get(id)!;
      for (let i = 1; i < delivered.length; i++) {
        const prev = Number(delivered[i - 1]!.slice(1));
        const curr = Number(delivered[i]!.slice(1));
        assert.ok(curr > prev, `step ${step}: out-of-order or duplicate delivery for ${id}: ${delivered.join(",")}`);
      }
    }
    // Reservation count must equal total settling + in-flight entries (never leaked above live + flights).
    const resCount = (manager.memory as any).reservations.size;
    const flightCount = (manager.memory as any).flights.size;
    const liveCount = liveProc.size;
    assert.ok(resCount <= liveCount + flightCount, `step ${step}: leaked reservation (res=${resCount}, live=${liveCount}, flights=${flightCount})`);
  };

  const pause = () => new Promise<void>((r) => setImmediate(r));
  const pending: Promise<unknown>[] = [];

  for (let step = 0; step < 300; step++) {
    const id = pick(ids);
    const op = pick(["start", "resume", "auto-sleep", "manual-sleep", "cancel", "delete", "type", "drain"]);

    if (op === "start" || op === "resume") {
      if (deleted.has(id)) continue;
      cancelled.delete(id);
      const since = manager.gate.epoch(id);
      pending.push((async () => {
        const adm = await manager.memory.admit({
          id, userId: "u", byUser: rand() < 0.7,
          run: async () => {
            await manager.gate.run(id, async () => {
              await pause();
              if (manager.gate.revoked(id) || deleted.has(id) || cancelled.has(id)) throw Object.assign(new Error("cancelled"), { code: "start_cancelled" });
              if (liveProc.has(id)) return;
              const proc: FakeProc = { id, token: nextTok++, alive: true, written: [] };
              liveProc.set(id, proc);
              activeProcs.get(id)!.push(proc);
              // Drain buffered text before new writes.
              const buf = bufferedTokens.get(id)!;
              while (buf.length) {
                const tok = buf.shift()!;
                proc.written.push(tok);
                deliveredTokens.get(id)!.push(tok);
              }
            }, since);
          },
        });
        if (!("admitted" in adm)) return;
        const ticket = adm.admitted;
        try {
          await manager.gate.run(id, async () => {
            await pause();
            if (manager.gate.revoked(id) || deleted.has(id) || cancelled.has(id)) throw Object.assign(new Error("cancelled"), { code: "start_cancelled" });
            if (liveProc.has(id)) { ticket.failed(); return; }
            const proc: FakeProc = { id, token: nextTok++, alive: true, written: [] };
            liveProc.set(id, proc);
            activeProcs.get(id)!.push(proc);
            const buf = bufferedTokens.get(id)!;
            while (buf.length) {
              const tok = buf.shift()!;
              proc.written.push(tok);
              deliveredTokens.get(id)!.push(tok);
            }
            ticket.started();
          }, since);
        } catch {
          ticket.failed();
        }
      })());
    } else if (op === "auto-sleep") {
      pending.push(manager.gate.run(id, async () => {
        const proc = liveProc.get(id);
        if (!proc) return;
        proc.alive = false;
        liveProc.delete(id);
        manager.memory.release(id);
        await pause();
      }));
    } else if (op === "manual-sleep" || op === "cancel" || op === "delete") {
      if (op === "cancel") cancelled.add(id);
      if (op === "delete") deleted.add(id);
      manager.gate.revoke(id);
      manager.memory.cancel(id);
      pending.push(manager.gate.run(id, async () => {
        const proc = liveProc.get(id);
        if (proc) {
          proc.alive = false;
          liveProc.delete(id);
          manager.memory.release(id);
        }
        const buf = bufferedTokens.get(id)!;
        while (buf.length) discardedTokens.get(id)!.push(buf.shift()!);
        await pause();
      }));
    } else if (op === "type") {
      if (deleted.has(id)) continue;
      const tok = `t${nextTok++}`;
      allTypedTokens.get(id)!.push(tok);
      const proc = liveProc.get(id);
      if (proc && !manager.gate.busy(id) && bufferedTokens.get(id)!.length === 0) {
        proc.written.push(tok);
        deliveredTokens.get(id)!.push(tok);
      } else {
        bufferedTokens.get(id)!.push(tok);
      }
    } else if (op === "drain") {
      now.t += 61_000; // expire settle timers as time advances
      pending.push(manager.memory.drain());
    }

    if (step % 25 === 24) {
      await Promise.allSettled(pending.splice(0));
      checkInvariants(step);
    }
  }

  await Promise.allSettled(pending);
  checkInvariants(300);
  manager.memory.close();
});
