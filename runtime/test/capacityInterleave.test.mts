import assert from "node:assert/strict";
import test from "node:test";
import { GiB } from "../dist/capacity.js";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";
import { database, U } from "./capacityFixture.ts";

/**
 * Random start, resume, automatic sleep, person's sleep, cancel, delete and typing on a few sessions, through the real
 * manager methods, gate, queue and database. Only the process itself and what surrounds it (homes, vault, CLI) are fake.
 */
const IDS = [1, 2, 3, 4].map((n) => `${n}0000000-0000-4000-8000-000000000000`);
const EXPECTED = new Set(["start_cancelled", "session_stopping", "not_found"]);

async function world(seed: number) {
  let state = seed;
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000;
  const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)]!;
  const later = async () => { for (let i = Math.floor(rand() * 4); i > 0; i--) await new Promise((r) => setTimeout(r, 1)); };

  const { db, pool } = await database();
  await db.query("DELETE FROM agent_sessions");
  for (const id of IDS) {
    await db.query("INSERT INTO agent_sessions (id, user_id, provider, title, cwd, state, cols, rows) VALUES ($1,$2,'claude','A','proj','sleeping',80,24)", [id, U]);
  }

  const sockets = new Map<string, Session[]>(IDS.map((id) => [id, []]));
  const delivered = new Map<string, string>(IDS.map((id) => [id, ""]));
  const discarded = new Map<string, string>(IDS.map((id) => [id, ""]));
  const typed = new Map<string, number[]>(IDS.map((id) => [id, []]));
  const alive = new Map<string, number>(IDS.map((id) => [id, 0]));
  const deleted = new Set<string>();
  const parked = new Set<string>();
  const failures: string[] = [];
  const clock = { t: Date.now() };
  const free = { gib: 8 };
  let launches = 0;

  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: { memoryAdmission: true, maxSessions: 16 }, pool, bootedAt: new Date(),
    live: new Map(), logins: new Map(), stoppingSessions: new Map(), resumeTasks: new Map(), restartTasks: new Map(), fallback: null,
    intentionalSleep: new Set(), nativeTitleSessions: new Map(), cliProbes: new Map(), checkpointStamps: new Map(), credMtime: new Map(),
    memoryHooks: { read: () => ({ available: free.gib * GiB, pressured: false }), measure: () => [], now: () => clock.t },
    lifecycle: { assertOpen() {} },
    checkpoints: { flush: later, forget() {} },
    vault: { revokeSession() {} },
    shards: { wake: async () => { await later(); return {}; }, awakeHandle: () => null },
    capacityReservations: { reserve: () => () => {} },
    row: async (id: string) => {
      const found = (await pool.query("SELECT * FROM agent_sessions WHERE id = $1", [id])).rows[0];
      if (!found) throw Object.assign(new Error("Session not found"), { code: "not_found" });
      return found;
    },
    assertProviderConnected: later, assertDiskAdmission: async () => {},
    stopCodexPoll() {}, releaseAgyGate() {}, scheduleLock() {}, notifyUser() {},
    liveStatus: () => "idle", screenStatus: () => "idle", readAgentTurn: () => null,
    waitReady: async () => { await later(); return true; },
    // The order of the real launch(): the wanted check, setup, the check again, publication, the row, the ready flow.
    launch: async (row: any) => {
      manager.assertStartWanted(row.id);
      await later();
      if (manager.gate.revoked(row.id)) throw Object.assign(new Error("cancelled"), { code: "start_cancelled" });
      if (deleted.has(row.id)) failures.push("launched a deleted session");
      let exited: (event: { exitCode: number }) => void = () => {};
      alive.set(row.id, alive.get(row.id)! + 1);
      if (alive.get(row.id)! > 1) failures.push("two processes for one session");
      launches++;
      let running = true;
      const pty = {
        pid: launches,
        write: (data: string) => { delivered.set(row.id, delivered.get(row.id)! + data); },
        resize() {},
        kill: () => { if (!running) return; running = false; alive.set(row.id, alive.get(row.id)! - 1); setImmediate(() => exited({ exitCode: 0 })); },
        onData: () => ({ dispose() {} }),
        onExit: (callback: typeof exited) => { exited = callback; return { dispose() {} }; },
      };
      const session = new Session({ id: row.id, userId: U, provider: "claude", title: "A", cwd: ".", cols: 80, rows: 24, outputBufferBytes: 1024, pty: pty as never } as never);
      sockets.get(row.id)!.push(session);
      manager.live.set(row.id, session);
      if (manager.inputs?.has(row.id)) manager.holdInput(session);
      await pool.query("UPDATE agent_sessions SET state = 'running', sleep_reason = NULL WHERE id = $1", [row.id]);
      void manager.readyFlow(session);
      return session;
    },
  });
  const discard = manager.discardInput;
  manager.discardInput = function (userId: string, id: string) {
    discarded.set(id, discarded.get(id)! + (this.inputs?.get(id)?.text ?? ""));
    return discard.call(this, userId, id);
  };
  return { db, manager, rand, pick, sockets, delivered, discarded, typed, alive, deleted, parked, failures, clock, free, count: () => launches };
}

const tokens = (text: string) => [...text.matchAll(/(\d+);/g)].map((m) => Number(m[1]));

for (const seed of [0x51a7c0de, 7, 1234567, 99991]) {
  test(`random interleaving through the real manager keeps its invariants (seed ${seed})`, async () => {
    const w = await world(seed);
    const { manager, rand, pick } = w;
    const pending: Promise<unknown>[] = [];
    const run = (step: number, op: string, work: Promise<unknown>) => pending.push(work.catch((error) => {
      if (!EXPECTED.has(error?.code)) w.failures.push(`step ${step} ${op}: ${error?.message}`);
    }));
    let token = 0;

    const quiet = async (step: number) => {
      for (let i = 0; i < 3; i++) {
        await Promise.all(pending.splice(0));
        await manager.memory.drain();
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.deepEqual(w.failures, [], `step ${step}`);
      assert.equal(manager.memory.flights.size, 0, `step ${step}: a start never finished`);
      for (const id of manager.memory.reservations.keys()) assert.ok(manager.live.has(id), `step ${step}: reservation without a process`);
      const waiting = new Set(manager.memory.waiting(U).map((entry: { id: string }) => entry.id));
      for (const id of IDS) {
        const running = manager.live.has(id);
        assert.equal(w.alive.get(id), running ? 1 : 0, `step ${step}: processes of ${id}`);
        assert.ok(!(running && waiting.has(id)), `step ${step}: running and queued`);
        if (w.deleted.has(id) || w.parked.has(id)) assert.ok(!running && !waiting.has(id), `step ${step}: deleted, cancelled or slept by the person, yet running or queued`);
        const stored = (await w.db.query("SELECT state FROM agent_sessions WHERE id = $1", [id])).rows[0] as { state: string };
        assert.equal(stored.state, running ? "running" : "sleeping", `step ${step}: stored state of ${id}`);
        const got = tokens(w.delivered.get(id)!), lost = tokens(w.discarded.get(id)!), held = tokens(manager.inputs?.get(id)?.text ?? "");
        assert.deepEqual(got, [...got].sort((a, b) => a - b), `step ${step}: delivered out of order`);
        assert.deepEqual([...got, ...lost, ...held].sort((a, b) => a - b), w.typed.get(id), `step ${step}: typed text of ${id} is neither delivered once nor accounted for`);
      }
    };

    for (let step = 1; step <= 160; step++) {
      // Deleting is rare and late, so there stays something to race.
      const id = pick(IDS);
      const op = step > 60 && rand() < 0.02 ? "delete" : pick(["resume", "resume", "resume", "auto-sleep", "sleep", "cancel", "type", "type", "type", "memory"]);
      if (op === "delete" && !w.deleted.has(id)) {
        w.deleted.add(id);
        run(step, op, manager.remove(id, U));
      } else if (w.deleted.has(id)) continue;
      else if (op === "resume") {
        // Ordered after an earlier cancel or sleep of this session, as two requests of one person are.
        if (w.parked.has(id)) await Promise.all(pending.splice(0));
        w.parked.delete(id);
        run(step, op, manager.resume(U, {}, id, { byAgent: rand() < 0.3 }));
      } else if (op === "auto-sleep") {
        const session = manager.live.get(id);
        if (session) session._lastInputAt = 0;
        let slept = 0;
        run(step, op, manager.sleepIdleAgents("memory-pressure", { enough: () => slept > 0, onSlept: () => slept++ }));
      } else if (op === "sleep" || op === "cancel") {
        // The route behind "sleep": cancel a waiting start, otherwise stop the process.
        w.parked.add(id);
        run(step, op, manager.cancelQueued(U, id).then((cancelled: boolean) => (cancelled || op === "cancel" ? undefined : manager.sleepSession(id, "manual"))));
        if (op === "cancel" && manager.live.has(id)) w.parked.delete(id);
      } else if (op === "type") {
        // The socket of the running process, or an older one still open while the session stops or starts.
        const current = manager.live.get(id);
        const older = w.sockets.get(id)!;
        const socket = manager.inputs?.has(id) && older.length ? pick(older) : current;
        if (!socket || (manager.inputs?.has(id) && socket !== current && !(socket as any).sink)) continue;
        w.typed.get(id)!.push(++token);
        socket.write(`${token};`);
      } else if (op === "memory") {
        w.free.gib = rand() < 0.5 ? 0.5 : 8;
        w.clock.t += 61_000;
        run(step, op, manager.memory.drain());
      }
      if (rand() < 0.5) await new Promise((r) => setTimeout(r, 1));
      if (step % 20 === 0) await quiet(step);
    }
    w.free.gib = 8;
    w.clock.t += 61_000;
    await quiet(161);
    assert.ok(w.count() >= 5, "the run started too few processes to mean anything: " + w.count());
    manager.memory.close();
  });
}
