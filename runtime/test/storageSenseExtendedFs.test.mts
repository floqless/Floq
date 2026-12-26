import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS, DEFAULT_CONFIG as SHIPPED, type StorageSenseConfig } from "../src/storageSense/plan.js";
import { StorageSense, sessionIndex, type SessionRow, type StorageSenseHost, type WorkspaceRow } from "../src/storageSense/service.js";

/** Conversations and uploads are off by default; these tests check their rules with the limits a user would pick. */
const DEFAULT_CONFIG = { ...SHIPPED, historyDays: 60, attachmentDays: 60 };

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
const id = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(id);
const FUTURE = Date.now() + 200 * DAY_MS;
const MB = 1024 * 1024;

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "floq-ss2-")));
  const repo = join(home, ".floq/projects/p1");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "init");
  const bare = join(home, "remote.git");
  git(home, "init", "-q", "--bare", bare);
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", "main");
  const workspaces: WorkspaceRow[] = [{ id: "ws-main", projectId: "p1", cwd: ".floq/projects/p1", projectCwd: ".floq/projects/p1", isWorktree: false, available: true, createdMs: 1 }];
  const sessions: SessionRow[] = [];
  const host: StorageSenseHost = {
    awakeUserIds: () => ["u"], homeOf: () => home,
    sessions: async () => sessions, workspaces: async () => workspaces,
    // Like the real runner (a pty), stderr is merged into stdout.
    git: async (_u, cwd, args) => { const r = spawnSync("git", args, { cwd: join(home, cwd), env: GIT_ENV, encoding: "utf8" }); return { stdout: String(r.stdout ?? "") + String(r.stderr ?? ""), exitCode: r.status ?? 1 }; },
    withProject: (_u, _p, fn) => fn(), withActivity: (_u, fn) => fn(),
    markWorkspaceUnavailable: async () => undefined,
    freePercent: async () => 50, disk: async () => ({ totalBytes: 100, freeBytes: 50 }),
  };
  const put = (rel: string, size = 10) => { mkdirSync(join(home, rel, ".."), { recursive: true }); writeFileSync(join(home, rel), Buffer.alloc(size, 1)); };
  return { home, repo, bare, workspaces, sessions, host, put, svc: new StorageSense(host) };
}
type Fx = ReturnType<typeof fixture>;
const run = (f: Fx, config: Partial<StorageSenseConfig> = {}, dryRun = false) => f.svc.run("u", { ...DEFAULT_CONFIG, ...config }, { dryRun, trigger: "manual", now: FUTURE });
const find = (r: NonNullable<Awaited<ReturnType<typeof run>>>, label: string) => r.entries.find((e) => e.label.includes(label));
const only = (cfg: Partial<StorageSenseConfig>): Partial<StorageSenseConfig> => ({ worktreeDays: 0, branchDays: 0, scratchpadDays: 0, buildDays: 0, attachmentDays: 0, tmpDays: 0, historyDays: 0, checkpointDays: 0, cacheMaxMB: 0, orphanDays: 0, siblingDays: 0, gradleDays: 0, idleCheckoutDays: 0, ...cfg });

test("sessionIndex: provider ids resolve to the session, a live session wins over an ended one sharing an id", () => {
  const m = sessionIndex([
    { id: A, workspaceId: null, state: "sleeping", lastActiveMs: 5, providerIds: [B.toUpperCase()] },
    { id: C, workspaceId: null, state: "stopped", lastActiveMs: 9, providerIds: [B] },
    { id: D, workspaceId: null, state: "starting", lastActiveMs: 10 },
    { id: E, workspaceId: null, state: "exited", lastActiveMs: 11 },
    { id: "11111111-2222-4333-8444-555555555556", workspaceId: null, state: "sleeping", lastActiveMs: 12, dismissedAtMs: 12 },
  ]);
  assert.equal(m.get(B)!.live, true);
  assert.equal(m.get(A)!.sleeping, true);
  assert.equal(m.get(C)!.live, false);
  assert.equal(m.get(D)!.live, true, "starting sessions are still protected");
  assert.equal(m.get(E)!.live, false, "exited sessions are ended");
  assert.equal(m.get("11111111-2222-4333-8444-555555555556")!.live, false, "dismissed sessions are ended even if their stored state is sleeping");
});

test("idle checkout generated dirs are previewed by default, protected when live, and removed only after opting in", async () => {
  const f = fixture();
  try {
    const checkout = ".floq/projects/p1-wt-idle";
    const target = join(f.home, checkout, "node_modules");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "bundle.bin"), Buffer.alloc(51 * MB, 1));
    writeFileSync(join(f.home, checkout, "source.ts"), "old source");
    git(join(f.home, checkout), "init", "-q");
    writeFileSync(join(f.home, checkout, ".gitignore"), "node_modules\ndist\n");
    const small = join(f.home, checkout, "dist");
    mkdirSync(small, { recursive: true });
    writeFileSync(join(small, "small.js"), "small");
    mkdirSync(join(f.repo, "node_modules"), { recursive: true });
    writeFileSync(join(f.repo, "node_modules", "main.js"), Buffer.alloc(51 * MB, 1));
    f.workspaces.push({ id: "ws-idle", projectId: "p1", cwd: checkout, projectCwd: ".floq/projects/p1", isWorktree: true, available: true, createdMs: 1 });

    const recent = (await f.svc.run("u", { ...DEFAULT_CONFIG, ...only({}) }, { dryRun: true, trigger: "manual", now: Date.now() }))!;
    assert.equal(find(recent, "p1-wt-idle/node_modules")!.reason, "too_recent", "recent changes outside generated folders protect the checkout");
    const preview = (await run(f, only({}), true))!;
    assert.equal(find(preview, "p1-wt-idle/node_modules")!.action, "would-remove");
    assert.equal(preview.progress!.idleCheckout!.status, "done", "the preview category runs by default even with other categories off");
    assert.equal(find(preview, "p1-wt-idle/dist")!.reason, "under_cap", "generated directories smaller than 50 MB are kept");
    assert.equal(find(preview, "projects/p1/node_modules"), undefined, "the main checkout is excluded");
    writeFileSync(join(f.home, checkout, ".gitignore"), "dist\n");
    assert.equal(find((await run(f, only({}), true))!, "p1-wt-idle/node_modules")!.reason, "not_ignored", "a folder git does not ignore may be the user's own");
    writeFileSync(join(f.home, checkout, ".gitignore"), "node_modules\ndist\n");
    git(join(f.home, checkout), "add", "-f", "node_modules/bundle.bin");
    assert.equal(find((await run(f, only({}), true))!, "p1-wt-idle/node_modules")!.reason, "not_ignored", "committed files inside protect it too");
    git(join(f.home, checkout), "rm", "-q", "--cached", "-r", "node_modules");
    const longerThreshold = (await run(f, only({ idleCheckoutDays: 300 }), true))!;
    assert.equal(find(longerThreshold, "p1-wt-idle/node_modules")!.reason, "too_recent", "the configured idle threshold is honored");
    const defaultClean = (await run(f, only({}), false))!;
    assert.equal(defaultClean.progress!.idleCheckout!.status, "off");
    assert.equal(existsSync(target), true);

    const cleaned = (await run(f, only({ idleCheckoutDays: 7 }), false))!;
    assert.equal(find(cleaned, "p1-wt-idle/node_modules")!.action, "removed");
    assert.equal(existsSync(target), false);

    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "bundle.bin"), Buffer.alloc(51 * MB, 1));
    f.sessions.push({ id: A, workspaceId: null, state: "running", lastActiveMs: Date.now(), cwd: checkout });
    const protectedRun = (await f.svc.run("u", { ...DEFAULT_CONFIG, ...only({ idleCheckoutDays: 7 }) }, { dryRun: true, trigger: "manual", now: FUTURE }))!;
    assert.equal(find(protectedRun, "p1-wt-idle/node_modules"), undefined, "live worktrees are not scanned for cleanup");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("history: ended and unknown sessions are removed, sleeping/running ones (found by provider id too) are kept, memory/ is never touched", async () => {
  const f = fixture();
  try {
    f.sessions.push({ id: A, workspaceId: null, state: "sleeping", lastActiveMs: 1, providerIds: [B] }, { id: D, workspaceId: null, state: "stopped", lastActiveMs: 1 });
    f.put(`.floq/codex/${A}/sessions/r.jsonl`, MB);       // sleeping session, by its Floq id
    f.put(`.floq/codex/${D}/sessions/r.jsonl`, MB);       // ended
    f.put(`.floq/codex/${E}/sessions/r.jsonl`, MB);       // no such session
    f.put(`.claude/projects/p/${B}.jsonl`, MB);          // sleeping session's conversation, by provider id
    f.put(`.claude/projects/p/${B}/tool-results/x.txt`);
    f.put(`.claude/projects/p/${C}.jsonl`, MB);          // no such session
    f.put(".claude/projects/p/memory/MEMORY.md");
    const dry = (await run(f, only({ historyDays: 60 }), true))!;
    assert.equal(find(dry, D)!.action, "would-remove");
    assert.equal(existsSync(join(f.home, `.floq/codex/${D}`)), true, "a preview deletes nothing");
    const r = (await run(f, only({ historyDays: 60 })))!;
    assert.equal(find(r, `codex/${D}`)!.action, "removed");
    assert.equal(find(r, `codex/${E}`)!.action, "removed");
    assert.equal(find(r, `${C}.jsonl`)!.action, "removed");
    assert.equal(find(r, `codex/${A}`)!.reason, "agent_live");
    assert.equal(find(r, `${B}.jsonl`)!.reason, "agent_live");
    assert.equal(find(r, `projects/p/${B}`)?.reason ?? "agent_live", "agent_live");
    assert.equal(existsSync(join(f.home, `.floq/codex/${A}/sessions/r.jsonl`)), true);
    assert.equal(existsSync(join(f.home, `.claude/projects/p/${B}.jsonl`)), true);
    assert.equal(existsSync(join(f.home, `.claude/projects/p/${B}/tool-results/x.txt`)), true);
    assert.equal(existsSync(join(f.home, `.floq/codex/${D}`)), false);
    assert.equal(existsSync(join(f.home, `.claude/projects/p/${C}.jsonl`)), false);
    assert.equal(existsSync(join(f.home, ".claude/projects/p/memory/MEMORY.md")), true);
    const off = (await run(f, only({ historyDays: 0 })))!;
    assert.equal(off.entries.filter((e) => e.category === "history").length, 0, "0 = the category is not even scanned");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("history: a recently used transcript of an ended session is kept", async () => {
  const f = fixture();
  try {
    f.sessions.push({ id: D, workspaceId: null, state: "stopped", lastActiveMs: FUTURE - 3 * DAY_MS });
    f.put(`.claude/projects/p/${D}.jsonl`, 100);
    const r = (await run(f, only({ historyDays: 60 })))!;
    assert.equal(find(r, D)!.reason, "too_recent");
    assert.equal(existsSync(join(f.home, `.claude/projects/p/${D}.jsonl`)), true);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("checkpoints: folders of vanished sessions go; superseded generations go, the newest generation and the meta file stay", async () => {
  const f = fixture();
  try {
    f.sessions.push({ id: A, workspaceId: null, state: "running", lastActiveMs: 1 });
    const dir = `.floq/checkpoints/${A}`;
    f.put(`${dir}/${A}.jsonl`, 100); f.put(`${dir}/${A}.g1.jsonl`, 100); f.put(`${dir}/${A}.g2.jsonl`, 100);
    writeFileSync(join(f.home, dir, `${A}.meta.json`), JSON.stringify({ v: 1, generation: 2, offset: 0 }));
    f.put(`.floq/checkpoints/${E}/${E}.jsonl`, 100);
    const r = (await run(f, only({ checkpointDays: 30 })))!;
    assert.equal(find(r, `checkpoints/${E}`)!.action, "removed");
    assert.deepEqual(readdirSync(join(f.home, dir)).sort(), [`${A}.g2.jsonl`, `${A}.meta.json`].sort());
    assert.equal(existsSync(join(f.home, `.floq/checkpoints/${E}`)), false);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("package caches: removed only over the cap and when not in use; a running process holding one keeps it", async () => {
  const f = fixture();
  try {
    f.put(".npm/_cacache/content/a", 3 * MB);
    f.put(".npm/_npx/abc123/node_modules/x", 1 * MB);
    f.put(".cache/pip/http/b", MB / 2);
    const under = (await run(f, only({ cacheMaxMB: 100 })))!;
    assert.equal(under.entries.filter((e) => e.category === "pkgcache").every((e) => e.reason === "under_cap"), true);
    assert.equal(existsSync(join(f.home, ".npm/_cacache/content/a")), true);

    // A process sitting inside the npx entry keeps it while the rest is trimmed to the cap.
    const holder = spawn("sleep", ["30"], { cwd: join(f.home, ".npm/_npx/abc123") });
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = (await run(f, only({ cacheMaxMB: 1 })))!;
      assert.equal(find(r, ".npm/_npx/abc123")!.reason, "in_use");
      assert.equal(find(r, ".npm/_cacache")!.action, "removed");
      assert.equal(existsSync(join(f.home, ".npm/_npx/abc123/node_modules/x")), true);
      assert.equal(existsSync(join(f.home, ".npm/_cacache")), false);
    } finally { holder.kill("SIGKILL"); }
    const again = (await run(f, only({ cacheMaxMB: 1 })))!;
    assert.equal(find(again, ".npm/_npx/abc123")!.action, "removed", "free now, and the remainder is still over the cap");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("orphaned worktree folders: pushed and unmodified goes; unpushed commits, uncommitted files and no-branch folders are kept (and reported)", async () => {
  const f = fixture();
  try {
    const mk = (n: string) => { const dir = join(f.home, ".floq/worktrees", n); git(f.repo, "worktree", "add", "-q", "-b", `floq/${n}`, dir, "HEAD"); return dir; };
    const orphanIt = (n: string) => { const admin = join(f.repo, ".git/worktrees"); for (const e of readdirSync(admin)) if (e === n) rmSync(join(admin, e), { recursive: true, force: true }); };
    const pushed = mk(A); writeFileSync(join(pushed, "a2.txt"), "pushed work\n"); git(pushed, "add", "."); git(pushed, "commit", "-qm", "w"); git(pushed, "push", "-q", "origin", `floq/${A}`);
    const unpushed = mk(B); writeFileSync(join(unpushed, "b.txt"), "local only\n"); git(unpushed, "add", "."); git(unpushed, "commit", "-qm", "local");
    const dirty = mk(C); git(dirty, "push", "-q", "origin", `floq/${C}`); writeFileSync(join(dirty, "wip.txt"), "uncommitted\n");
    const nobranch = mk(D); git(f.repo, "update-ref", "-d", `refs/heads/floq/${D}`);
    for (const n of [A, B, C, D]) orphanIt(n);
    assert.equal(git(f.repo, "worktree", "list", "--porcelain").includes(A), false, "git no longer lists them");

    const dry = (await run(f, only({ orphanDays: 14 }), true))!;
    assert.equal(find(dry, A)!.action, "would-remove");
    assert.equal(existsSync(pushed), true);

    const r = (await run(f, only({ orphanDays: 14 })))!;
    assert.equal(find(r, A)!.action, "removed"); assert.equal(existsSync(pushed), false);
    const b = find(r, B)!; assert.equal(b.reason, "unpushed"); assert.equal(b.attention, true); assert.equal(existsSync(join(unpushed, "b.txt")), true);
    const c = find(r, C)!; assert.equal(c.reason, "unsaved_work"); assert.equal(c.attention, true); assert.equal(existsSync(join(dirty, "wip.txt")), true);
    assert.equal(find(r, D)!.reason, "unverifiable"); assert.equal(existsSync(nobranch), true);
    assert.equal(r.counts.attention, 2);
    assert.equal(git(f.repo, "branch", "--list", `floq/${B}`).length > 0, true, "the unpushed branch is untouched");
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("orphaned worktrees: git worktree prune drops records of folders that are gone (preview only reports it)", async () => {
  const f = fixture();
  try {
    const dir = join(f.home, ".floq/worktrees", A);
    git(f.repo, "worktree", "add", "-q", "-b", `floq/${A}`, dir, "HEAD");
    rmSync(dir, { recursive: true, force: true });
    assert.ok(git(f.repo, "worktree", "list", "--porcelain").includes(A));
    const dry = (await run(f, only({ orphanDays: 14 }), true))!;
    assert.ok(dry.entries.some((e) => e.label.startsWith("git worktree prune") && e.action === "would-remove"));
    assert.ok(git(f.repo, "worktree", "list", "--porcelain").includes(A), "preview changes nothing");
    const r = (await run(f, only({ orphanDays: 14 })))!;
    assert.ok(r.entries.some((e) => e.label.startsWith("git worktree prune") && e.action === "removed"));
    assert.equal(git(f.repo, "worktree", "list", "--porcelain").includes(A), false);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test("temp files: an old folder with a stale lock file nobody holds is now cleaned; one a process holds is kept", async () => {
  const f = fixture();
  try {
    f.put(".floq/tmp/profile-old/SingletonLock", 1); f.put(".floq/tmp/profile-old/data", 1000);
    f.put(".floq/tmp/profile-busy/lock", 1);
    const holder = spawn("sleep", ["30"], { cwd: join(f.home, ".floq/tmp/profile-busy") });
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = (await run(f, only({ tmpDays: 3 })))!;
      assert.equal(find(r, "profile-old")!.action, "removed");
      assert.equal(find(r, "profile-busy")!.reason, "in_use");
    } finally { holder.kill("SIGKILL"); }
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});
