import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node-pty";
import { SessionManager } from "../dist/manager.js";
import { Session } from "../dist/session.js";

function make(lockMs = 20) {
  const slept: string[] = [];
  const stopped: string[] = [];
  const shards = { sleep: async (id: string) => { stopped.push("order:" + (stopped.length)); slept.push(id); }, driver: { name: "local" } };
  const m = new SessionManager({ shardLockDelayMs: lockMs, models: { codex: [] } } as never, { query: async () => ({ rows: [] }) } as never, shards as never, {} as never);
  const browser: { stop(u: string, r?: string): Promise<void>; onActivity?: (u: string, r: boolean) => void } = { stop: async (u, r) => { stopped.push(`stop:${u}:${r}`); } };
  m.attachBrowser(browser);
  return { m, browser, slept, stopped };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("running browser holds the shard awake; the lock follows once it stops, browser stopped first", async (t) => {
  const { m, browser, slept, stopped } = make();
  t.after(() => clearInterval((m as never as { reaper: NodeJS.Timeout }).reaper));
  browser.onActivity!("u1", true);
  (m as never as { scheduleLock(u: string): void }).scheduleLock("u1");
  await wait(60);
  assert.deepEqual(slept, []);
  browser.onActivity!("u1", true); // idempotent
  browser.onActivity!("u1", false);
  await wait(80);
  assert.deepEqual(slept, ["u1"]);
  assert.equal(stopped[0], "stop:u1:sleep");
});

test("sleepUser stops the browser before the shard sleeps", async (t) => {
  const { m, slept, stopped } = make();
  t.after(() => clearInterval((m as never as { reaper: NodeJS.Timeout }).reaper));
  await m.sleepUser("u2", "logout");
  assert.equal(stopped[0], "stop:u2:sleep");
  assert.deepEqual(slept, ["u2"]);
});

test("remove does not end browser sessions when provider switch refuses as busy", async () => {
  const manager = Object.create(SessionManager.prototype) as SessionManager & {
    logins: Map<string, unknown>;
    manualProviderSwitches: Set<string>;
    browserMcp: { endAgent(userId: string, agentSessionId: string): Promise<void> };
    row(id: string, userId: string): Promise<unknown>;
  };
  let ended = 0;
  manager.logins = new Map();
  manager.manualProviderSwitches = new Set(["user:agent"]);
  manager.browserMcp = { endAgent: async () => { ended++; } };
  manager.row = async () => ({ provider: "claude" });
  await assert.rejects(manager.remove("agent", "user"), (error: unknown) => (error as { code?: string }).code === "session_busy");
  assert.equal(ended, 0);
});

test("a dismissed agent's conversation id is read before its process ends", async () => {
  const order: string[] = [];
  const manager = Object.create(SessionManager.prototype) as SessionManager & Record<string, unknown>;
  Object.defineProperty(manager, "memory", { value: { release: () => undefined } });
  Object.assign(manager, {
    discardInput: () => undefined, scheduleLock: () => undefined, secretDir: () => "/nowhere",
    shards: { awakeHandle: () => ({ mountPath: "/nowhere" }) },
    vault: { revokeSession: () => { order.push("revoked"); } },
    cliProbes: new Map([["agent", {}]]), intentionalSleep: new Set(),
    live: new Map([["agent", { dispose: () => { order.push("ended"); } }]]),
    pool: { query: async () => { order.push("archived"); return { rows: [] }; } },
    captureCodexId: async (_id: string, _handle: unknown, final: boolean) => { order.push("captured:" + final); return true; },
  });
  await (manager as unknown as { removeOwned(id: string, user: string, row: object): Promise<void> }).removeOwned("agent", "user", { provider: "opencode", provider_session_id: null });
  assert.deepEqual(order, ["revoked", "captured:true", "revoked", "ended", "archived"]);
});

test("late exit from a replaced PTY does not close the new launch's browser sessions", async (t) => {
  const oldPty = spawn("bash", ["--noprofile", "--norc", "-i"], {
    name: "xterm-256color", cols: 80, rows: 24, cwd: process.cwd(), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color" },
  });
  const newPty = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    name: "xterm-256color", cols: 80, rows: 24, cwd: process.cwd(), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color" },
  });
  const makeSession = (pty: typeof oldPty, id: string) => new Session({
    id, userId: "replace-test", provider: "shell", title: id, cwd: process.cwd(), cols: 80, rows: 24, outputBufferBytes: 4096, pty,
  });
  const oldSession = makeSession(oldPty, "same-agent-id");
  const newSession = makeSession(newPty, "same-agent-id");
  const manager = Object.create(SessionManager.prototype) as SessionManager & {
    live: Map<string, Session>;
    browserMcp: { endAgent(userId: string, agentSessionId: string): Promise<void> };
  };
  const ended: string[] = [];
  manager.live = new Map([[oldSession.id, oldSession]]);
  manager.browserMcp = { endAgent: async (_user, id) => { ended.push(id); } };
  (manager as unknown as { endBrowserSessionsWhenCurrentSessionExits(session: Session): void }).endBrowserSessionsWhenCurrentSessionExits(oldSession);
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => { markReady = resolve; });
  const unsubscribe = oldSession.subscribe((frame) => { if (frame.type === "output" && frame.data.includes("OLD_PTY_READY")) markReady(); });
  oldSession.write("trap '' TERM; printf 'OLD_PTY_READY\\n'\n");
  await Promise.race([ready, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("old PTY did not install its SIGTERM handler")), 2_000))]);
  oldSession.dispose();
  manager.live.set(newSession.id, newSession);

  try {
    await Promise.race([oldSession.whenExited(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("old PTY did not exit after SIGTERM escalation")), 7_000))]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(ended, []);
  } finally {
    unsubscribe();
    newSession.dispose(0);
    if (!oldSession.hasExited) oldPty.kill("SIGKILL");
    await Promise.all([oldSession.whenExited(), newSession.whenExited()]);
  }
});
