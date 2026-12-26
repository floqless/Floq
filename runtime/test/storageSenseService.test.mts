import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS, DEFAULT_CONFIG as SHIPPED } from "../src/storageSense/plan.js";
import { restrictConfig } from "../src/storageSense/schedule.js";
import { StorageSense, type SessionRow, type StorageSenseHost, type WorkspaceRow } from "../src/storageSense/service.js";

/** Conversations and uploads are off by default; these tests check their rules with the limits a user would pick. */
const DEFAULT_CONFIG = { ...SHIPPED, historyDays: 60, attachmentDays: 60 };

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "aaaaaaaa-0000-4000-8000-000000000002", C = "aaaaaaaa-0000-4000-8000-000000000003", D = "aaaaaaaa-0000-4000-8000-000000000004", E = "aaaaaaaa-0000-4000-8000-000000000005";
const FUTURE = Date.now() + 120 * DAY_MS;

function fixture(withRemote = true) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "floq-ss-")));
  const repo = join(home, ".floq/projects/p1");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "init");
  const remote = join(home, "remote.git");
  if (withRemote) {
    git(repo, "init", "--bare", remote);
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-qu", "origin", "main");
  }
  const workspaces: WorkspaceRow[] = [];
  const sessions: SessionRow[] = [];
  const addWt = (id: string) => {
    git(repo, "worktree", "add", "-q", "-b", `floq/${id}`, join(home, ".floq/worktrees", id), "HEAD");
    workspaces.push({ id: "ws-" + id, projectId: "p1", cwd: `.floq/worktrees/${id}`, projectCwd: ".floq/projects/p1", isWorktree: true, available: true, createdMs: 1 });
    return join(home, ".floq/worktrees", id);
  };
  const unavailable: string[] = [];
  const host: StorageSenseHost = {
    awakeUserIds: () => ["u"], homeOf: () => home,
    sessions: async () => sessions, workspaces: async () => workspaces,
    git: async (_u, cwd, args) => { try { return { stdout: execFileSync("git", args, { cwd: join(home, cwd), env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), exitCode: 0 }; } catch (e) { const err = e as { status?: number; stdout?: string; stderr?: string }; return { stdout: String(err.stdout ?? "") + String(err.stderr ?? ""), exitCode: err.status ?? 1 }; } },
    withProject: (_u, _p, fn) => fn(), withActivity: (_u, fn) => fn(),
    markWorkspaceUnavailable: async (_u, _p, id) => { unavailable.push(id); const w = workspaces.find((x) => x.id === id); if (w) w.available = false; },
    freePercent: async () => 50,
    disk: async () => ({ totalBytes: 100, freeBytes: 50 }),
  };
  return { home, repo, remote, workspaces, sessions, addWt, host, unavailable, svc: new StorageSense(host) };
}
const run = (f: ReturnType<typeof fixture>, dryRun = false) => f.svc.run("u", DEFAULT_CONFIG, { dryRun, trigger: "manual", now: FUTURE });
const find = (r: NonNullable<Awaited<ReturnType<typeof run>>>, label: string) => r.entries.find((e) => e.label.includes(label));

test("Storage Sense preview lists only stale removed CLI homes and cache entries, keeping homes of existing sessions", async () => {
  const f = fixture();
  try {
    const stale = join(f.home, ".floq/codex", A, "cache/remote_plugin_catalog");
    const retained = join(f.home, ".floq/opencode", B, "cache/models");
    mkdirSync(stale, { recursive: true }); writeFileSync(join(stale, "catalog"), "cache");
    mkdirSync(retained, { recursive: true }); writeFileSync(join(retained, "state"), "cache");
    mkdirSync(join(f.home, ".floq/codex", A), { recursive: true });
    utimesSync(stale, new Date(1), new Date(1));
    utimesSync(retained, new Date(1), new Date(1));
    f.sessions.push({ id: B, workspaceId: null, state: "running", lastActiveMs: Date.now() });
    const config = restrictConfig(DEFAULT_CONFIG, ["agentCache", "removedHomes"]);
    const r = (await f.svc.run("u", config, { dryRun: true, trigger: "manual", now: FUTURE }))!;
    assert.ok(!r.entries.some((e) => e.category === "agentCache" && e.label.includes(A)), "its cache goes with the home and is not counted twice");
    assert.ok(r.entries.some((e) => e.category === "agentCache" && e.label.includes(B) && e.reason === "agent_live"));
    assert.ok(r.entries.some((e) => e.category === "removedHomes" && e.label.includes(A) && e.action === "would-remove"));
    assert.ok(r.entries.some((e) => e.category === "removedHomes" && e.label.includes(B) && e.reason === "agent_live"));
    assert.equal(existsSync(stale), true, "planning does not remove files");
    assert.equal(existsSync(join(f.home, "Artifacts")), false, "Artifacts are not scanned");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("Storage Sense cleans the shared CLI cache only when no agent session is active", async () => {
  const f = fixture();
  try {
    const stale = join(f.home, ".floq/codex-shared/cache/remote_plugin_catalog");
    mkdirSync(stale, { recursive: true }); writeFileSync(join(stale, "catalog"), "shared");
    utimesSync(stale, new Date(1), new Date(1));
    const config = restrictConfig(DEFAULT_CONFIG, ["agentCache"]);
    f.sessions.push({ id: A, workspaceId: null, state: "running", lastActiveMs: Date.now() });
    const active = (await f.svc.run("u", config, { dryRun: true, trigger: "manual", now: FUTURE }))!;
    assert.equal(find(active, "remote_plugin_catalog")!.reason, "agent_live");
    f.sessions.length = 0;
    const inactive = (await f.svc.run("u", config, { dryRun: true, trigger: "manual", now: FUTURE }))!;
    assert.equal(find(inactive, "remote_plugin_catalog")!.action, "would-remove");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("worktrees: local refs retain unmerged commits; dirty and live-agent worktrees stay; cherry-picked counts as merged", async () => {
  const f = fixture();
  try {
    const clean = f.addWt(A);
    const dirty = f.addWt(B); writeFileSync(join(dirty, "new.txt"), "wip\n");
    const unmerged = f.addWt(C); writeFileSync(join(unmerged, "c.txt"), "c\n"); git(unmerged, "add", "."); git(unmerged, "commit", "-qm", "work");
    const live = f.addWt(D);
    f.sessions.push({ id: "s1", workspaceId: "ws-" + D, state: "sleeping", lastActiveMs: 1 });
    const picked = f.addWt(E); writeFileSync(join(picked, "e.txt"), "e\n"); git(picked, "add", "."); git(picked, "commit", "-qm", "feature");
    git(f.repo, "cherry-pick", `floq/${E}`); // different commit id, same patch: not an ancestor of main
    git(f.repo, "push", "-q", "origin", "main");

    const dry = (await run(f, true))!;
    assert.equal(existsSync(clean), true, "dry run removes nothing");
    assert.equal(find(dry, A)!.action, "would-remove");

    const r = (await run(f))!;
    assert.equal(find(r, A)!.action, "removed");
    assert.equal(existsSync(clean), false);
    assert.equal(git(f.repo, "branch", "--list", `floq/${A}`), "", "its branch is deleted too");
    assert.equal(find(r, B)!.reason, "unsaved_work"); assert.equal(existsSync(join(dirty, "new.txt")), true);
    assert.equal(find(r, C)!.action, "removed"); assert.equal(existsSync(unmerged), false, "the shared local branch retains its unmerged commit");
    assert.equal(find(r, D)!.reason, "agent_live"); assert.equal(existsSync(live), true);
    assert.equal(find(r, E)!.action, "removed", "cherry-picked content is merged"); assert.equal(existsSync(picked), false);
    assert.equal(r.counts.attention, 2, "dirty files and the retained unmerged branch both need attention");
    assert.deepEqual(f.unavailable.sort(), ["ws-" + A, "ws-" + C, "ws-" + E].sort());
    // Idempotent: a second run has nothing left to remove.
    const again = (await run(f))!;
    assert.equal(again.counts.removed, 0);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("worktrees: retained local branches and shared stashes do not block cleanup; detached commits stay protected", async () => {
  const f = fixture();
  try {
    const unpushed = f.addWt(A);
    writeFileSync(join(unpushed, "new.txt"), "local commit\n"); git(unpushed, "add", "."); git(unpushed, "commit", "-qm", "unpublished");
    const r = (await run(f))!;
    assert.equal(find(r, A)!.action, "removed"); assert.equal(existsSync(unpushed), false, "the shared local branch retains the commit");
  } finally { rmSync(f.home, { recursive: true, force: true }); }

  const detached = fixture();
  try {
    const worktree = detached.addWt(B);
    writeFileSync(join(worktree, "local.txt"), "detached commit\n"); git(worktree, "add", "."); git(worktree, "commit", "-qm", "detached");
    git(worktree, "checkout", "--detach", "-q");
    const r = (await run(detached))!;
    assert.equal(find(r, B)!.reason, "unpushed"); assert.equal(find(r, B)!.action, "kept"); assert.equal(existsSync(worktree), true);
    assert.match(git(detached.repo, "branch", "--list", `floq/${B}`), new RegExp(`floq/${B}`), "the existing floq branch is not enough to remove a detached worktree");
  } finally { rmSync(detached.home, { recursive: true, force: true }); }

  const stashed = fixture();
  try {
    const worktree = stashed.addWt(B);
    writeFileSync(join(worktree, "a.txt"), "stash me\n"); git(worktree, "stash", "push", "-qm", "keep me");
    const r = (await run(stashed))!;
    assert.equal(find(r, B)!.action, "removed"); assert.equal(existsSync(worktree), false);
    assert.match(git(stashed.repo, "stash", "list"), /keep me/, "the stash remains in the shared repository");
  } finally { rmSync(stashed.home, { recursive: true, force: true }); }

  const noRemote = fixture(false);
  try {
    const worktree = noRemote.addWt(C);
    const r = (await run(noRemote))!;
    assert.equal(find(r, C)!.action, "removed", "the linked worktree's local branch keeps the commits"); assert.equal(existsSync(worktree), false);
  } finally { rmSync(noRemote.home, { recursive: true, force: true }); }

  const unreadable = fixture();
  try {
    const worktree = unreadable.addWt(D);
    const normalGit = unreadable.host.git;
    unreadable.host.git = async (userId, cwd, args) => args[0] === "status"
      ? { stdout: "status unavailable", exitCode: 1 }
      : normalGit(userId, cwd, args);
    const r = (await run(unreadable))!;
    assert.equal(find(r, D)!.reason, "unknown_state"); assert.equal(existsSync(worktree), true);
  } finally { rmSync(unreadable.home, { recursive: true, force: true }); }
});

test("worktrees: recent activity keeps even a clean merged worktree", async () => {
  const f = fixture();
  try {
    const wt = f.addWt(A);
    const r = (await f.svc.run("u", DEFAULT_CONFIG, { dryRun: false, trigger: "manual" }))!;
    assert.equal(find(r, A)!.reason, "too_recent");
    assert.equal(existsSync(wt), true);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("orphan branches: merged removed, unmerged and agent-owned kept", async () => {
  const f = fixture();
  try {
    f.workspaces.push({ id: "ws-main", projectId: "p1", cwd: ".floq/projects/p1", projectCwd: ".floq/projects/p1", isWorktree: false, available: true, createdMs: 1 });
    git(f.repo, "branch", `floq/${A}`);
    git(f.repo, "checkout", "-q", "-b", `floq/${B}`); writeFileSync(join(f.repo, "b.txt"), "b\n"); git(f.repo, "add", "."); git(f.repo, "commit", "-qm", "b"); git(f.repo, "checkout", "-q", "main");
    git(f.repo, "branch", `floq/${C}`);
    f.sessions.push({ id: C, workspaceId: null, state: "exited", lastActiveMs: 1 });
    const r = (await run(f))!;
    assert.equal(find(r, A)!.action, "removed");
    assert.equal(find(r, B)!.reason, "not_merged");
    assert.equal(find(r, C)!.reason, "agent_exists");
    assert.equal(git(f.repo, "branch", "--list", "floq/*").split("\n").map((s) => s.trim()).sort().join(","), `floq/${B},floq/${C}`);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("files: stale attachments and scratchpads go; symlinks, Artifacts, checkpoints and recent data stay", async () => {
  const f = fixture();
  try {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "floq-ss-out-")));
    writeFileSync(join(outside, "precious.txt"), "keep");
    const att = (id: string) => join(f.home, ".floq/attachments", id);
    mkdirSync(att(A), { recursive: true }); writeFileSync(join(att(A), "f.bin"), "x".repeat(100));
    symlinkSync(outside, att(B)); // a symlink where an attachment dir is expected
    mkdirSync(att(C), { recursive: true }); symlinkSync(outside, join(att(C), "link")); // nested link
    const pad = (sid: string) => join(f.home, ".floq/tmp/claude-1000/-proj", sid, "scratchpad");
    mkdirSync(pad(D), { recursive: true }); writeFileSync(join(pad(D), "x"), "1");
    mkdirSync(pad(E), { recursive: true }); writeFileSync(join(pad(E), "x"), "1");
    f.sessions.push({ id: E, workspaceId: null, state: "running", lastActiveMs: 1 });
    mkdirSync(join(f.home, "Artifacts/x"), { recursive: true }); writeFileSync(join(f.home, "Artifacts/x/report.md"), "keep");
    mkdirSync(join(f.home, ".floq/checkpoints/s"), { recursive: true }); writeFileSync(join(f.home, ".floq/checkpoints/s/t.jsonl"), "keep");
    mkdirSync(join(f.home, ".floq/tmp/venv"), { recursive: true }); writeFileSync(join(f.home, ".floq/tmp/venv/pip.lock"), "");

    const r = (await run(f))!;
    assert.equal(find(r, `attachments/${A}`)!.action, "removed"); assert.equal(existsSync(att(A)), false);
    assert.equal(find(r, `attachments/${B}`)!.reason, "symlink"); assert.equal(existsSync(join(outside, "precious.txt")), true);
    assert.equal(find(r, `attachments/${C}`)!.action, "removed"); // removing the dir unlinks the nested link; its target survives
    assert.equal(readFileSync(join(outside, "precious.txt"), "utf8"), "keep");
    assert.equal(find(r, D)!.action, "removed"); assert.equal(existsSync(join(f.home, ".floq/tmp/claude-1000/-proj", D)), false);
    assert.equal(find(r, E)!.reason, "agent_live"); assert.equal(existsSync(pad(E)), true);
    // A lock file only protects an idle entry while a process may hold it; /proc shows nobody does, so it is cleaned (see the in-use test in storageSenseExtendedFs).
    assert.equal(find(r, "tmp/venv")!.action, "removed");
    assert.equal(readFileSync(join(f.home, "Artifacts/x/report.md"), "utf8"), "keep");
    assert.equal(readFileSync(join(f.home, ".floq/checkpoints/s/t.jsonl"), "utf8"), "keep");
    assert.ok(r.freedBytes >= 100);
    rmSync(outside, { recursive: true, force: true });
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("a second run for the same user is refused while one is in flight", async () => {
  const f = fixture();
  try {
    const first = run(f);
    const second = await run(f);
    assert.equal(second, null);
    assert.ok(await first);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("a run that hangs is cut off by the hard timeout, releases the lock and reports why; the report carries per-category sizes", async () => {
  const f = fixture();
  try {
    mkdirSync(join(f.home, ".floq/attachments", A), { recursive: true });
    writeFileSync(join(f.home, ".floq/attachments", A, "f.bin"), Buffer.alloc(4096));
    const real = f.host.sessions;
    f.host.sessions = () => new Promise(() => undefined); // wedged database / mount: never settles
    await assert.rejects(f.svc.run("u", DEFAULT_CONFIG, { dryRun: false, trigger: "schedule", hardTimeoutMs: 50, now: FUTURE }), /stopped after/);
    assert.equal(f.svc.isRunning("u"), false, "the lock is released");
    f.host.sessions = real;
    const r = (await run(f))!;
    assert.equal(r.byCategory?.attachment?.count, 1);
    assert.ok((r.byCategory?.attachment?.bytes ?? 0) >= 4096);
    assert.ok((r.scanned ?? 0) >= 1);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});
