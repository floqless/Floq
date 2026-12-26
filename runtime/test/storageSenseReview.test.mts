import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import plugin from "../src/plugins/storage-sense/index.js";
import { usableDisk } from "../src/diskAdmission.js";
import { countLocalFiles, isIgnoredByGit, isPreciousName } from "../src/storageSense/localFiles.js";
import { DEFAULT_CONFIG, decidePkgCaches, decideWorktree, effectiveFreePercent, lowSpaceConfig, reviewConfig, trimEntries, type ReportEntry, type WorktreeCandidate } from "../src/storageSense/plan.js";

const GB = 1024 ** 3;

test("conversations and uploads are never removed by default, but are offered in a check by hand", () => {
  assert.equal(DEFAULT_CONFIG.historyDays, 0);
  assert.equal(DEFAULT_CONFIG.attachmentDays, 0);
  const review = reviewConfig(DEFAULT_CONFIG);
  assert.deepEqual([review.historyDays, review.attachmentDays, review.idleCheckoutDays], [60, 60, 7]);
  assert.equal(review.worktreeDays, DEFAULT_CONFIG.worktreeDays);
  assert.equal(reviewConfig({ ...DEFAULT_CONFIG, tmpDays: 0, historyDays: 10 }).tmpDays, 3, "a category that is off is still looked at");
  assert.equal(reviewConfig({ ...DEFAULT_CONFIG, historyDays: 10 }).historyDays, 10, "the user's own limit wins");
});

test("by hand, package caches are offered below the cap, but never while in use", () => {
  const cache = { category: "pkgcache" as const, path: ".npm/_cacache", isSymlink: false, isDirectory: true, sameDevice: true, newestMs: 1, hasLock: false, bytes: GB, inUse: false };
  assert.equal(decidePkgCaches([cache], DEFAULT_CONFIG, 2)[0].reason, "under_cap");
  assert.equal(decidePkgCaches([cache], reviewConfig(DEFAULT_CONFIG), 2)[0].action, "remove");
  assert.equal(decidePkgCaches([{ ...cache, inUse: true }], reviewConfig(DEFAULT_CONFIG), 2)[0].reason, "in_use");
});

test("low space: what can be made again goes sooner; git work, conversations and anything off stay as they are", () => {
  const low = lowSpaceConfig({ ...DEFAULT_CONFIG, gradleDays: 0 });
  assert.equal(low.buildDays, 3); assert.equal(low.cacheMaxMB, 512); assert.equal(low.gradleDays, 0);
  for (const key of ["worktreeDays", "branchDays", "siblingDays", "orphanDays", "historyDays", "attachmentDays", "scratchpadDays", "tmpDays"] as const) assert.equal(low[key], DEFAULT_CONFIG[key], key);
});

test("a large disk with plenty of room is not low, and a WSL disk is only as large as the drive under it", () => {
  assert.equal(effectiveFreePercent(12, 300 * GB), 100);
  assert.equal(effectiveFreePercent(12, 20 * GB), 12);
  assert.equal(effectiveFreePercent(null, 300 * GB), null);
  const st = { blocks: 1000, bfree: 900, bavail: 850, bsize: GB };
  assert.deepEqual(usableDisk(st, null), { totalBytes: 1000 * GB, freeBytes: 850 * GB });
  assert.deepEqual(usableDisk(st, 25 * GB), { totalBytes: 125 * GB, freeBytes: 25 * GB });
});

test("trimEntries never drops something removable or needing attention for a larger kept item", () => {
  const e = (label: string, action: ReportEntry["action"], bytes: number, attention?: boolean): ReportEntry => ({ category: "tmp", label, action, reason: "eligible", detail: "", bytes, attention });
  assert.deepEqual(trimEntries([e("big", "kept", 99), e("go", "would-remove", 1), e("look", "kept", 0, true)], 2).map((x) => x.label), ["go", "look"]);
});

test("files git ignores that exist only in a worktree keep it; a copy of the main checkout's .env does not", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "floq-local-")));
  try {
    const run = async (cwd: string, args: string[]) => {
      try { return { stdout: execFileSync("git", args, { cwd: join(home, cwd), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), exitCode: 0 }; }
      catch (error) { return { stdout: "", exitCode: (error as { status?: number }).status ?? 1 }; }
    };
    for (const dir of ["main", "wt/node_modules", "wt/dist", "wt/target"]) mkdirSync(join(home, dir), { recursive: true });
    await run("wt", ["init", "-q"]);
    writeFileSync(join(home, "wt/.gitignore"), ".env\nnode_modules\ndist\n*.log\n");
    writeFileSync(join(home, "wt/node_modules/.env"), "x"); writeFileSync(join(home, "wt/debug.log"), "x");
    writeFileSync(join(home, "wt/dist/a.js"), "x"); writeFileSync(join(home, "wt/target/a.ts"), "x");
    assert.equal(await countLocalFiles(run, home, "wt", "main"), 0, "dependencies and logs are no loss");
    writeFileSync(join(home, "main/.env"), "KEY=1"); writeFileSync(join(home, "wt/.env"), "KEY=1");
    assert.equal(await countLocalFiles(run, home, "wt", "main"), 0, "an identical copy is no loss");
    writeFileSync(join(home, "wt/.env"), "KEY=2");
    assert.equal(await countLocalFiles(run, home, "wt", "main"), 1);
    assert.equal(await countLocalFiles(run, home, "main", null), null, "not a repository: unknown");

    assert.equal(await isIgnoredByGit(run, "wt", "dist"), true);
    assert.equal(await isIgnoredByGit(run, "wt", "target"), false, "a source folder that happens to be called target");
    await run("wt", ["add", "-f", "dist/a.js"]);
    assert.equal(await isIgnoredByGit(run, "wt", "dist"), false, "a committed build folder");
  } finally { rmSync(home, { recursive: true, force: true }); }
  for (const name of [".env", "apps/web/.env.local", "certs/dev.pem", "data/app.sqlite", "local.properties"]) assert.equal(isPreciousName(name), true, name);
  for (const name of ["node_modules/", "debug.log", "environment.ts", ".DS_Store"]) assert.equal(isPreciousName(name), false, name);

  const wt = (localFiles: number | null | undefined): WorktreeCandidate => ({ category: "worktree", workspaceId: "w", projectId: "p", path: ".floq/worktrees/aaaaaaaa-0000-4000-8000-000000000001", activeSessions: 0, lastActivityMs: 0, git: { uncommittedFiles: 0, localFiles, unmergedPatches: 0, unpushedCommits: 0, branchRetained: true, hasRemote: true, missing: false } });
  const now = 400 * 24 * 3600_000;
  assert.equal(decideWorktree(wt(0), DEFAULT_CONFIG, now).action, "remove");
  assert.equal(decideWorktree(wt(1), DEFAULT_CONFIG, now).reason, "local_files");
  assert.equal(decideWorktree(wt(1), DEFAULT_CONFIG, now).attention, true);
  assert.equal(decideWorktree(wt(null), DEFAULT_CONFIG, now).reason, "unknown_state");
});

test("totals count only what can go, a cleanup takes over from a running check, and what it removed is no longer offered", async () => {
  const kv = new Map<string, unknown>();
  const routes = new Map<string, (a: { userId: string; body?: unknown }) => Promise<any>>();
  const runs: { dryRun: boolean; config: typeof DEFAULT_CONFIG }[] = [];
  let hold = false, stop = false;
  const entry = (label: string, action: string, bytes: number) => ({ category: "tmp", label, action, reason: "eligible", detail: "", bytes });
  const ctx: any = {
    kv: { get: async (_u: string, k: string) => kv.get(k), set: async (_u: string, k: string, v: unknown) => { kv.set(k, structuredClone(v)); } },
    settings: { get: async () => ({}) }, enabledUserIds: async () => [], events: { publish: () => undefined },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    routes: { get: (p: string, h: any) => routes.set("GET" + p, h), post: (p: string, h: any) => routes.set("POST" + p, h) },
    schedule: () => () => undefined, httpError: (_s: number, c: string) => new Error(c),
    storageSense: {
      awakeUserIds: () => ["u"], freePercent: async () => 10, disk: async () => ({ totalBytes: 2000 * GB, freeBytes: 200 * GB }), notify: async () => undefined,
      cancel: () => { stop = true; return true; },
      run: async (_u: string, config: typeof DEFAULT_CONFIG, o: { dryRun: boolean; trigger: string }) => {
        runs.push({ dryRun: o.dryRun, config });
        while (hold && !stop) await new Promise((r) => setTimeout(r, 5));
        const entries = o.dryRun ? [entry("/tmp/a", "would-remove", 5), entry("/tmp/b", "would-remove", 7), entry("/tmp/c", "kept", 1000)] : [entry("/tmp/a", "removed", 5)];
        return { at: new Date().toISOString(), dryRun: o.dryRun, trigger: o.trigger, durationMs: 1, partial: stop, cancelled: stop || undefined, freedBytes: o.dryRun ? 0 : 5, freePercentBefore: 10, counts: { removed: o.dryRun ? 2 : 1, kept: 1, failed: 0, attention: 0 }, byCategory: { tmp: o.dryRun ? { count: 2, bytes: 12 } : { count: 1, bytes: 5 } }, entries };
      },
    },
  };
  try {
    await plugin.start!(ctx);
    const state = () => routes.get("GET/state")!({ userId: "u" });
    await routes.get("POST/run")!({ userId: "u", body: { dryRun: true } });
    assert.deepEqual((await state()).analysis.report.byCategory.tmp, { count: 2, bytes: 12 }, "the kept 1000 bytes are not \"can be freed\"");
    assert.equal(runs[0].config.historyDays, 60, "a check by hand looks at conversations too");
    assert.equal((await state()).lowSpace, false, "10 % of 2 TB is plenty of room");

    hold = true;
    await routes.get("POST/scan")!({ userId: "u" });
    for (let i = 0; i < 50 && runs.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    const cleaning = routes.get("POST/run")!({ userId: "u", body: { dryRun: false, categories: ["tmp"] } });
    await new Promise((r) => setTimeout(r, 150)); hold = false; stop = false;
    const report = await cleaning;
    assert.equal(report.freedBytes, 5);
    const clean = runs.find((r) => !r.dryRun)!;
    assert.equal(clean.config.tmpDays, 3); assert.equal(clean.config.historyDays, 0, "only what was ticked");
    assert.equal(kv.get("lastRunAt"), undefined, "cleaning one category is not the daily run");
    assert.equal(kv.get("lastResult"), undefined);
  } finally { hold = false; await plugin.stop?.(); }
});
