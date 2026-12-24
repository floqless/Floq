import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// node-pty's native binding may be missing (CI/dev boxes): replace the module before dist/pty.js loads it.
const requireCjs = createRequire(import.meta.url);
const captured: Array<{ file: string; args: string[] }> = [];
const ptyId = requireCjs.resolve("node-pty");
requireCjs.cache[ptyId] = { id: ptyId, filename: ptyId, loaded: true, children: [], paths: [], exports: { spawn: (file: string, args: string[]) => { captured.push({ file, args }); return { pid: 1 }; } } } as any;
const { BOOT_RESUME_NOTICE, SessionManager } = await import("../dist/manager.js");

type Listener = (frame: { type: string }) => void;

function fakeSession(id: string, over: Record<string, unknown> = {}) {
  const listeners = new Set<Listener>();
  const written: string[] = [];
  return {
    id, userId: "u1", provider: "claude", isAlive: true, hasExited: false, written,
    toSummary: () => ({ id, seq: 7 }),
    broadcast() {}, dispose() {},
    subscribe(l: Listener) { listeners.add(l); return () => listeners.delete(l); },
    emit(frame: { type: string }) { for (const l of [...listeners]) l(frame); },
    write(d: string) { written.push(d); },
    ...over,
  } as any;
}

function shutdownManager(sessions: any[], working: Set<string>, queries: Array<{ sql: string; params: unknown[] }>) {
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    lifecycle: { close() {} },
    reaper: setTimeout(() => {}, 0),
    lockTimers: new Map(),
    checkpointSweepTimers: [],
    checkpointStamps: new Map(),
    bootRetryTimers: new Set(),
    shardActivities: new Set(),
    restartTasks: new Map(),
    live: new Map(sessions.map((s) => [s.id, s])),
    stoppingSessions: new Map(),
    intentionalSleep: new Set(),
    nativeTitleSessions: new Map(),
    codexPollers: new Map(),
    cliProbes: new Map(),
    logins: new Map(),
    vault: { revokeSession() {} },
    checkpoints: { async flush() {}, forget() {} },
    scheduleLock() {},
    shards: { sleepAll: async () => {} },
    pool: { async query(sql: string, params: unknown[]) { queries.push({ sql, params }); return { rows: [] }; } },
    readAgentTurn: (id: string) => (working.has(id) ? { status: "working" } : { status: "idle" }),
  });
  return manager;
}

test("shutdown marks every running session resume-on-boot and records which were mid-turn", async () => {
  const busy = fakeSession("busy");
  const idle = fakeSession("idle");
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const manager = shutdownManager([busy, idle], new Set(["busy"]), queries);
  await manager.shutdown();
  assert.match(queries[0].sql, /SET resume_on_boot = TRUE WHERE id = ANY/, "all live sessions are flagged in one UPDATE before any per-session sleep");
  assert.deepEqual([...(queries[0].params[0] as string[])].sort(), ["busy", "idle"]);
  const byId = new Map(queries.filter((q) => q.sql.includes("state = 'sleeping'")).map((q) => [q.params[0], q.params]));
  assert.deepEqual(byId.get("busy"), ["busy", "shutdown", 7, true, true]);
  assert.deepEqual(byId.get("idle"), ["idle", "shutdown", 7, true, false]);
});

test("a normal sleep (idle, user) never sets resume_on_boot", async () => {
  const s = fakeSession("s1");
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const manager = shutdownManager([s], new Set(), queries);
  await manager.sleepSession("s1", "user");
  const q = queries.find((x) => x.sql.includes("state = 'sleeping'"))!;
  assert.deepEqual(q.params, ["s1", "user", 7, false, false]);
});

function bootManager(rows: any[], resumed: string[], opts: { fail?: Set<string>; live?: Set<string> } = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let running = 0;
  let maxRunning = 0;
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    shuttingDown: false,
    bootRetryTimers: new Set(),
    bootResumeDeferred: false,
    live: new Map([...(opts.live ?? [])].map((id) => [id, {}])),
    pool: {
      async query(sql: string, params: unknown[]) {
        queries.push({ sql, params });
        return { rows: sql.startsWith("SELECT") ? rows : [] };
      },
    },
    resume: async (userId: string, _profile: unknown, id: string) => {
      running++; maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      if (opts.fail?.has(id)) throw Object.assign(new Error("locked"), { code: "unavailable" });
      resumed.push(id);
      return {};
    },
  });
  return { manager, queries, maxRunning: () => maxRunning };
}

test("boot resumes flagged sleeping sessions, requeues transient failures, skips deleted projects and bounds concurrency", async () => {
  const rows = ["a", "b", "c", "d", "e"].map((id) => ({ id, user_id: "u1", provider: "claude", interrupted_turn: false, project_gone: false }));
  rows.push({ id: "gone", user_id: "u1", provider: "claude", interrupted_turn: false, project_gone: true });
  const resumed: string[] = [];
  const { manager, queries, maxRunning } = bootManager(rows, resumed, { fail: new Set(["c"]) });
  const result = await manager.resumeAfterBoot(async () => ({}), 3);
  assert.deepEqual(resumed.sort(), ["a", "b", "d", "e"]);
  assert.deepEqual(result, { resumed: 4, skipped: 1 });
  assert.ok(maxRunning() <= 3 && maxRunning() > 1, "bounded, parallel concurrency: " + maxRunning());
  const select = queries.find((q) => q.sql.startsWith("SELECT"))!.sql;
  assert.match(select, /resume_on_boot = TRUE AND s\.state = 'sleeping'/, "user-slept or exited sessions are never selected");
  const cleared = queries.filter((q) => q.sql.includes("resume_on_boot = FALSE") && q.sql.includes("WHERE id = $1")).map((q) => q.params[0]).sort();
  assert.deepEqual(cleared, ["gone"], "the deleted project is cleared; the transient failure keeps its boot-resume flag for retry");
  assert.equal(manager.bootRetryTimers.size, 1, "the transient failure is scheduled for retry");
});

test("boot: interrupted agents get the notice queued, idle ones and shells do not", async () => {
  const rows = [
    { id: "busy", user_id: "u1", provider: "claude", interrupted_turn: true, project_gone: false },
    { id: "idle", user_id: "u1", provider: "claude", interrupted_turn: false, project_gone: false },
    { id: "shell", user_id: "u1", provider: "shell", interrupted_turn: true, project_gone: false },
  ];
  const resumed: string[] = [];
  const { manager } = bootManager(rows, resumed);
  const seen = new Map<string, string | undefined>();
  const original = manager.resume;
  manager.resume = async (u: string, p: unknown, id: string) => { seen.set(id, manager.bootNotices?.get(id)); return original(u, p, id); };
  await manager.resumeAfterBoot(async () => ({}), 1);
  assert.equal(seen.get("busy"), BOOT_RESUME_NOTICE);
  assert.equal(seen.get("idle"), undefined);
  assert.equal(seen.get("shell"), undefined);
  assert.match(BOOT_RESUME_NOTICE, /^\[Floq\] The runtime restarted while you were working/);
});

test("boot: a session already live is not resumed twice", async () => {
  const rows = [{ id: "x", user_id: "u1", provider: "claude", interrupted_turn: true, project_gone: false }];
  const resumed: string[] = [];
  const { manager } = bootManager(rows, resumed, { live: new Set(["x"]) });
  assert.deepEqual(await manager.resumeAfterBoot(async () => ({})), { resumed: 0, skipped: 1 });
  assert.deepEqual(resumed, []);
});

function readyManager() {
  const manager = Object.create(SessionManager.prototype) as any;
  manager.readyTiming = { quietMs: 20, timeoutMs: 500 };
  return manager;
}

test("onSessionReady fires after the first output goes quiet, not before", async () => {
  const manager = readyManager();
  const fired: string[] = [];
  manager.onSessionReady((u: string, id: string) => fired.push(u + ":" + id));
  const s = fakeSession("s1");
  const flow = manager.readyFlow(s);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(fired, [], "no output yet");
  s.emit({ type: "output" });
  await new Promise((r) => setTimeout(r, 10));
  s.emit({ type: "output" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(fired, [], "still painting");
  await flow;
  assert.deepEqual(fired, ["u1:s1"]);
});

test("onSessionReady falls back to the timeout when the TUI never prints", async () => {
  const manager = readyManager();
  manager.readyTiming = { quietMs: 20, timeoutMs: 60 };
  const fired: string[] = [];
  manager.onSessionReady((_u: string, id: string) => fired.push(id));
  await manager.readyFlow(fakeSession("silent"));
  assert.deepEqual(fired, ["silent"]);
});

test("boot-resumed interrupted session: notice is typed first, then onSessionReady fires; idle sessions get no notice", async () => {
  const manager = readyManager();
  const order: string[] = [];
  const busy = fakeSession("busy", { write(d: string) { order.push("write:" + d.slice(0, 12)); } });
  const typed = () => order.filter((e) => e.startsWith("write:")).join("");
  const idle = fakeSession("idle", { write(d: string) { order.push("idle-write"); } });
  manager.bootNotices = new Map([["busy", BOOT_RESUME_NOTICE]]);
  manager.onSessionReady((_u: string, id: string) => order.push("ready:" + id));
  const a = manager.readyFlow(busy);
  const b = manager.readyFlow(idle);
  busy.emit({ type: "output" });
  idle.emit({ type: "output" });
  await Promise.all([a, b]);
  assert.match(typed(), /\[Floq\] The r/, "notice typed: " + order.join(","));
  const lastWrite = Math.max(...order.map((e, i) => (e.startsWith("write:") ? i : -1)));
  assert.ok(lastWrite < order.indexOf("ready:busy"), "notice (incl. Enter) fully typed before the ready callback");
  assert.ok(order.includes("ready:idle"));
  assert.ok(!order.includes("idle-write"), "idle session got no notice");
  assert.equal(manager.bootNotices.has("busy"), false, "notice is consumed");
});

test("a session that exited before it was ready does not fire onSessionReady", async () => {
  const manager = readyManager();
  const fired: string[] = [];
  manager.onSessionReady((_u: string, id: string) => fired.push(id));
  const s = fakeSession("dead");
  const flow = manager.readyFlow(s);
  s.isAlive = false;
  s.emit({ type: "exit" });
  await flow;
  assert.deepEqual(fired, []);
});

test("sandbox args bind the per-user /tmp from inside the encrypted home (not tmpfs), keep /run as tmpfs, and users never share it", async () => {
  const { LinuxShardDriver } = await import("../dist/shard.js");
  // Built without the constructor: it creates /mnt/... which an unprivileged test run cannot.
  const driver = Object.create(LinuxShardDriver.prototype) as any;
  Object.assign(driver, { cipherRoot: "/var/lib/floq/shards/cipher", mountRoot: "/mnt/floq", metaRoot: "/var/lib/floq/shards/meta", netns: null });
  captured.length = 0;
  for (const uid of [40001, 40002]) {
    driver.spawn({ userId: "u" + uid, uid, mountPath: "/mnt/floq/" + uid }, { file: "/bin/true", args: [], env: {}, cwd: ".", cols: 80, rows: 24 });
  }
  const [one, two] = captured.map((c) => c.args);
  const tmpBind = (args: string[]) => { const i = args.findIndex((a, n) => a === "--bind" && args[n + 2] === "/tmp"); return i < 0 ? null : args[i + 1]; };
  assert.equal(tmpBind(one), "/mnt/floq/40001/.floq/tmp");
  assert.equal(tmpBind(two), "/mnt/floq/40002/.floq/tmp");
  assert.ok(!one.some((a, n) => a === "--tmpfs" && one[n + 1] === "/tmp"), "/tmp is no longer a tmpfs");
  assert.ok(one.some((a, n) => a === "--tmpfs" && one[n + 1] === "/run"), "/run stays a tmpfs");
  assert.ok(!one.some((a) => a.includes("40002")), "never sees another user's directory");
});

test("prepareTmp creates <home>/.floq/tmp as sticky 1777 and prunes unused entries", async () => {
  const { LinuxShardDriver, TMP_MAX_AGE_MS, pruneHomeEntriesAsync } = await import("../dist/shard.js");
  const home = mkdtempSync(join(tmpdir(), "floq-home-"));
  try {
    const driver = Object.create(LinuxShardDriver.prototype) as any;
    const handle = { userId: "u", uid: process.getuid!(), mountPath: home };
    const dir = driver.tmpPath(handle);
    assert.equal(dir, join(home, ".floq/tmp"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "old"), "x");
    writeFileSync(join(dir, "keep"), "x");
    const past = new Date(Date.now() - TMP_MAX_AGE_MS - 3600_000);
    const future = new Date(Date.now() + TMP_MAX_AGE_MS + 3600_000);
    utimesSync(join(dir, "old"), past, past);
    utimesSync(join(dir, "keep"), future, future);
    await driver.prepareTmp(handle);
    await pruneHomeEntriesAsync(home, dir, TMP_MAX_AGE_MS, Date.now() + TMP_MAX_AGE_MS + 60_000, 0);
    assert.equal(statSync(dir).mode & 0o7777, 0o1777);
    assert.equal(existsSync(join(dir, "old")), false);
    assert.equal(existsSync(join(dir, "keep")), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("persistent tmp enforces a byte cap by pruning oldest entries while the shard is inactive", async () => {
  const { pruneHomeEntriesAsync, TMP_CAP_MIN_AGE_MS } = await import("../dist/shard.js");
  const home = mkdtempSync(join(tmpdir(), "floq-tmp-cap-"));
  const dir = join(home, ".floq/tmp");
  try {
    mkdirSync(join(dir, "older"), { recursive: true });
    mkdirSync(join(dir, "newer"), { recursive: true });
    writeFileSync(join(dir, "older/data"), "12");
    writeFileSync(join(dir, "newer/data"), "34");
    const now = Date.now() + TMP_CAP_MIN_AGE_MS + 60_000;
    const older = new Date(now - TMP_CAP_MIN_AGE_MS - 20_000), newer = new Date(now - TMP_CAP_MIN_AGE_MS - 10_000);
    utimesSync(join(dir, "older/data"), older, older); utimesSync(join(dir, "older"), older, older);
    utimesSync(join(dir, "newer/data"), newer, newer); utimesSync(join(dir, "newer"), newer, newer);
    const removed = await pruneHomeEntriesAsync(home, dir, Number.MAX_SAFE_INTEGER, now, 3);
    assert.equal(removed, 1);
    assert.equal(existsSync(join(dir, "older")), false);
    assert.equal(existsSync(join(dir, "newer")), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("persistent tmp size cleanup skips recent entries, git trees and session scratchpads, and zero disables the cap", async () => {
  const { pruneHomeEntriesAsync, TMP_CAP_MIN_AGE_MS, tmpTreeInfo } = await import("../dist/shard.js");
  const home = mkdtempSync(join(tmpdir(), "floq-tmp-protect-"));
  const dir = join(home, ".floq/tmp");
  const now = Date.now() + TMP_CAP_MIN_AGE_MS + 60_000;
  try {
    mkdirSync(join(dir, "aged"), { recursive: true }); writeFileSync(join(dir, "aged/data"), "1234");
    mkdirSync(join(dir, "recent"), { recursive: true }); writeFileSync(join(dir, "recent/data"), "1234567890");
    mkdirSync(join(dir, "git-tree/.git"), { recursive: true }); writeFileSync(join(dir, "git-tree/.git/config"), "gitdir: ../repo"); writeFileSync(join(dir, "git-tree/data"), "1234567890");
    mkdirSync(join(dir, "claude-42/project/00000000-0000-4000-8000-000000000001"), { recursive: true });
    writeFileSync(join(dir, "claude-42/project/00000000-0000-4000-8000-000000000001/scratch"), "1234567890");
    const aged = new Date(now - TMP_CAP_MIN_AGE_MS - 1), recent = new Date(now - TMP_CAP_MIN_AGE_MS + 1);
    utimesSync(join(dir, "aged/data"), aged, aged); utimesSync(join(dir, "aged"), aged, aged);
    utimesSync(join(dir, "recent/data"), recent, recent); utimesSync(join(dir, "recent"), recent, recent);
    utimesSync(join(dir, "git-tree/data"), aged, aged); utimesSync(join(dir, "git-tree/.git/config"), aged, aged); utimesSync(join(dir, "git-tree/.git"), aged, aged);
    utimesSync(join(dir, "claude-42"), aged, aged);
    assert.equal(tmpTreeInfo(join(dir, "gone"), { left: 20 }), null, "an unreadable/missing walk is unknown rather than throwing");
    await pruneHomeEntriesAsync(home, dir, Number.MAX_SAFE_INTEGER, now, 1);
    assert.equal(existsSync(join(dir, "aged")), false);
    assert.equal(existsSync(join(dir, "recent")), true);
    assert.equal(existsSync(join(dir, "git-tree")), true);
    assert.equal(existsSync(join(dir, "claude-42")), true);

    mkdirSync(join(dir, "disabled"), { recursive: true }); writeFileSync(join(dir, "disabled/data"), "1234");
    const veryOld = new Date(now - TMP_CAP_MIN_AGE_MS - 10_000); utimesSync(join(dir, "disabled"), veryOld, veryOld); utimesSync(join(dir, "disabled/data"), veryOld, veryOld);
    await pruneHomeEntriesAsync(home, dir, Number.MAX_SAFE_INTEGER, now, 0);
    assert.equal(existsSync(join(dir, "disabled")), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("persistent tmp gives each entry a bounded size walk and still prunes measured entries when another is unknown", async () => {
  const { pruneHomeEntriesAsync, TMP_CAP_MIN_AGE_MS } = await import("../dist/shard.js");
  const home = mkdtempSync(join(tmpdir(), "floq-tmp-budget-"));
  const dir = join(home, ".floq/tmp");
  const unknown: string[] = [];
  const now = Date.now() + TMP_CAP_MIN_AGE_MS + 60_000;
  try {
    let deep = join(dir, "0-too-deep");
    for (let i = 0; i < 8; i++) deep = join(deep, `d${i}`);
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "payload"), "too deep to measure");
    const eligible = join(dir, "1-measured");
    mkdirSync(eligible, { recursive: true });
    writeFileSync(join(eligible, "payload"), "measured payload");
    const aged = new Date(now - TMP_CAP_MIN_AGE_MS - 10_000);
    for (const path of [dir, eligible]) utimesSync(path, aged, aged);
    utimesSync(join(eligible, "payload"), aged, aged);
    const removed = await pruneHomeEntriesAsync(home, dir, Number.MAX_SAFE_INTEGER, now, 1, undefined, (entry, count) => { unknown.push(`${entry ?? "overflow"}:${count}`); });
    assert.equal(removed, 1, "the measured eligible sibling is still removed to enforce the cap");
    assert.deepEqual(unknown, ["0-too-deep:1"]);
    assert.equal(existsSync(join(dir, "0-too-deep")), true, "the incomplete tree is kept");
    assert.equal(existsSync(eligible), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("reconcile marks rows left 'running' by a killed process as resume-on-boot AND interrupted", async () => {
  const { ShardService } = await import("../dist/shards.js");
  const queries: string[] = [];
  const svc = Object.create(ShardService.prototype) as any;
  svc.pool = { async query(sql: string) { queries.push(sql); return { rows: [] }; } };
  await svc.reconcile();
  const q = queries.find((x) => x.includes("agent_sessions"))!;
  assert.match(q, /state = 'sleeping'/);
  assert.match(q, /resume_on_boot = TRUE, interrupted_turn = TRUE WHERE state = 'running'/);
});

test("pruneOldEntries uses the newest mtime inside an entry, keeps entries when the walk bound is hit, never follows symlinks", async () => {
  const { pruneOldEntries, TMP_MAX_AGE_MS } = await import("../dist/shard.js");
  const dir = mkdtempSync(join(tmpdir(), "floq-prune-"));
  try {
    const past = new Date(Date.now() - TMP_MAX_AGE_MS - 3600_000);
    const old = (p: string) => utimesSync(p, past, past);
    // wholly old tree
    mkdirSync(join(dir, "old-venv/bin"), { recursive: true });
    writeFileSync(join(dir, "old-venv/bin/py"), "x");
    for (const p of ["old-venv/bin/py", "old-venv/bin", "old-venv"]) old(join(dir, p));
    // long-lived scratchpad: old top-level dirs, one recent file deep inside
    mkdirSync(join(dir, "claude-1/proj/sess/scratchpad"), { recursive: true });
    writeFileSync(join(dir, "claude-1/proj/sess/scratchpad/notes.md"), "x");
    for (const p of ["claude-1/proj/sess/scratchpad", "claude-1/proj/sess", "claude-1/proj", "claude-1"]) old(join(dir, p));
    // too deep to inspect: kept even though everything we can see is old
    let deep = join(dir, "deep");
    for (let i = 0; i < 9; i++) deep = join(deep, "d" + i);
    mkdirSync(deep, { recursive: true });
    old(join(dir, "deep"));
    writeFileSync(join(dir, "old.txt"), "x"); old(join(dir, "old.txt"));
    writeFileSync(join(dir, "fresh.txt"), "x");
    symlinkSync("/etc", join(dir, "link"));
    pruneOldEntries(dir, TMP_MAX_AGE_MS);
    assert.equal(existsSync(join(dir, "old-venv")), false);
    assert.equal(existsSync(join(dir, "old.txt")), false);
    assert.equal(existsSync(join(dir, "claude-1")), true, "recent file deep inside keeps the whole entry");
    assert.equal(existsSync(join(dir, "deep")), true, "bound hit: keep");
    assert.equal(existsSync(join(dir, "fresh.txt")), true);
    assert.equal(existsSync("/etc"), true, "symlink targets are never followed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
