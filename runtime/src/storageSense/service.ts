import { lstat } from "node:fs/promises";
import { join, relative } from "node:path";
import { assertCanDelete, defaultBranch, deleteWorktree, inspectWorktree, parseWorktrees, type RunGit } from "../worktreeDelete.js";
import { safeRelative } from "../shard.js";
import { DAY_MS, summarizeByCategory, decideBranch, decideFs, decideOrphan, decidePkgCaches, decideSibling, decideWorktree, isFloqBranch, isManagedWorktreePath, isSiblingWorktreePath, trimEntries, type BranchCandidate, type Category, type CategoryProgress, type Decision, type FsCandidate, type PkgCacheCandidate, type ReportEntry, type SiblingCandidate, type StorageSenseConfig, type StorageSenseReport, type WorktreeCandidate } from "./plan.js";
import { mayHoldGit, removeFsEntry, scanFs, scanSiblingDirs, topNewest, type ScanContext, type ScanStat } from "./scan.js";
import { duBytes } from "./usage.js";
import { CATEGORY_KEY } from "./schedule.js";
import { gatherOrphans } from "./orphans.js";
import { countLocalFiles, isIgnoredByGit } from "./localFiles.js";
import { isHeld, scanProcUse, type ProcUse } from "./procUse.js";

export interface SessionRow {
  id: string; workspaceId: string | null; state: string; lastActiveMs: number; dismissedAtMs?: number | null; cwd?: string;
  /** Ids the provider files use for this session (Claude conversation id, Codex or other provider session id). Scratch folders and transcripts are named after these, not after the Floq id. */
  providerIds?: string[];
}
export interface WorkspaceRow { id: string; projectId: string; cwd: string; projectCwd: string; isWorktree: boolean; available: boolean; createdMs: number }

/** What the cleanup needs from the runtime. Implemented by the session manager; faked in tests. */
export interface StorageSenseHost {
  awakeUserIds(): string[];
  /** Host path of the user's mounted home while the shard is awake; null when asleep (sleeping shards are never woken for cleanup). */
  homeOf(userId: string): string | null;
  sessions(userId: string): Promise<SessionRow[]>;
  workspaces(userId: string): Promise<WorkspaceRow[]>;
  /** Runs git in the user's sandbox with `cwd` relative to the home (the same runner the worktree delete uses). */
  git(userId: string, cwd: string, args: string[]): ReturnType<RunGit>;
  /** Keeps the shard from locking and serializes branch work for a project while `fn` runs. */
  withProject<T>(userId: string, projectId: string, fn: () => Promise<T>): Promise<T>;
  withActivity<T>(userId: string, fn: () => Promise<T>): Promise<T>;
  markWorkspaceUnavailable(userId: string, projectId: string, workspaceId: string): Promise<void>;
  freePercent(userId: string): Promise<number | null>;
  disk(userId: string): Promise<{ totalBytes: number; freeBytes: number } | null>;
}

export interface RunOptions { dryRun: boolean; trigger: StorageSenseReport["trigger"]; budgetMs?: number; now?: number; /** Called after each category group with how far the run is (for a live panel). */ /** Tests: shortest slice a category group gets, and how long a group may overrun its slice before it is abandoned. Defaults 5 s and 20 s. */ minSliceMs?: number; sectionGraceMs?: number; onProgress?: (progress: NonNullable<StorageSenseReport["progress"]>) => void; /** Hard cap on the whole run, including git and filesystem calls that hang (e.g. a stuck mount). Default budget + 60 s. */ hardTimeoutMs?: number }

export class StorageSenseTimeout extends Error {
  constructor(ms: number) { super(`Storage Sense stopped after ${Math.round(ms / 1000)} s without finishing (a git command or the filesystem is not responding)`); this.name = "StorageSenseTimeout"; }
}

const LIVE = new Set(["running", "starting", "sleeping"]);
const DEFAULT_BUDGET_MS = 240_000;

/** Count of commits on `tip` whose patch is not in `base` (git cherry '+'): a cherry-picked commit is '-', so it counts as merged. */
async function unmergedPatches(run: RunGit, cwd: string, base: string | null, tips: string[]): Promise<number | null> {
  if (!base) return null;
  let total = 0;
  for (const tip of tips) {
    const r = await run(cwd, ["cherry", `refs/heads/${base}`, tip]);
    if (r.exitCode !== 0) return null;
    total += r.stdout.split(/\r?\n/).filter((l) => l.startsWith("+ ")).length;
  }
  return total;
}

export class StorageSense {
  private readonly running = new Map<string, symbol>();
  private readonly cancelRequested = new Set<string>();
  isRunning(userId: string): boolean { return this.running.has(userId); }
  cancel(userId: string): boolean { if (!this.running.has(userId)) return false; this.cancelRequested.add(userId); return true; }
  constructor(private readonly host: StorageSenseHost) {}

  /** One cleanup pass for one user. Never throws for a single bad item; concurrent runs for a user are refused. */
  async run(userId: string, config: StorageSenseConfig, options: RunOptions): Promise<StorageSenseReport | null> {
    if (this.running.has(userId)) return null;
    const home = this.host.homeOf(userId);
    if (!home) return null;
    // A run that hangs (stuck mount, wedged git) must not hold the lock forever: after the hard timeout the lock is released and the
    // caller gets an error it can store. The abandoned work stops at its next deadline check and its late result is dropped.
    const token = Symbol(userId);
    this.running.set(userId, token);
    const hardMs = options.hardTimeoutMs ?? (options.budgetMs ?? DEFAULT_BUDGET_MS) + 60_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const inner = this.runLocked(userId, home, config, options, () => this.running.get(userId) !== token || this.cancelRequested.has(userId));
      inner.catch(() => undefined); // an abandoned run that fails later must not become an unhandled rejection
      return await Promise.race([
        inner,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StorageSenseTimeout(hardMs)), hardMs); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      this.cancelRequested.delete(userId);
      if (this.running.get(userId) === token) this.running.delete(userId);
    }
  }

  private async runLocked(userId: string, home: string, config: StorageSenseConfig, options: RunOptions, cancelled: () => boolean): Promise<StorageSenseReport> {
    const started = Date.now();
    const now = options.now ?? started;
    const deadline = started + (options.budgetMs ?? DEFAULT_BUDGET_MS);
    {
      return await this.host.withActivity(userId, async () => {
        const entries: ReportEntry[] = [];
        let freed = 0;
        let partial = false;
        const record = (d: Decision, outcome: "removed" | "failed" | null, extra?: string): void => {
          const action = outcome ?? (d.action === "remove" ? (options.dryRun ? "would-remove" : "failed") : "kept");
          entries.push({ category: d.category, label: d.label, action, reason: outcome === "failed" ? "error" : d.reason, detail: extra ?? d.detail, bytes: d.bytes, bytesApprox: (d.item as { approx?: boolean } | null)?.approx || undefined, attention: d.attention || undefined });
          if (outcome === "removed" && d.bytes) freed += d.bytes;
        };
        const [sessions, workspaces] = await Promise.all([this.host.sessions(userId), this.host.workspaces(userId)]);
        const freeBefore = await this.host.freePercent(userId).catch(() => null);

        // Every category group gets its own slice of the time left (an equal share, at least 5 s) and its own guard: a group that hangs
        // is abandoned, marked "timeout", and the run goes on with the next one. What a group proved safe before running out is acted on.
        interface Section { deadline: number; stalled: boolean; hit: boolean; timeUp: () => boolean }
        const fileStats: Record<string, ScanStat> = {};
        const on = (c: Category): boolean => c === "idleCheckout" && options.dryRun || (config[CATEGORY_KEY[c]] as number) > 0;
        const groups: { cats: Category[]; run: (s: Section) => Promise<void> }[] = [
          { cats: ["attachment", "scratchpad", "tmp", "build", "history", "checkpoint", "pkgcache", "gradle", "idleCheckout", "agentCache", "removedHomes"], run: (s) => this.files(userId, home, config, options, sessions, workspaces, now, s.deadline, record, s.timeUp, fileStats) },
          { cats: ["sibling"], run: (s) => this.siblings(userId, home, config, options, workspaces, now, record, s.timeUp) },
          { cats: ["worktree"], run: (s) => this.worktrees(userId, home, config, options, sessions, workspaces, now, record, s.timeUp) },
          { cats: ["orphan"], run: (s) => this.orphans(userId, home, config, options, sessions, workspaces, now, s.deadline, record, s.timeUp) },
          { cats: ["branch"], run: (s) => this.branches(userId, config, options, sessions, workspaces, now, record, s.timeUp) },
        ];
        const progress: Partial<Record<Category, CategoryProgress>> = {};
        const statKey = (c: Category): string => (c === "scratchpad" ? "tmp" : c);
        for (let i = 0; i < groups.length; i++) {
          const g = groups[i];
          const enabled = g.cats.filter(on);
          for (const c of g.cats) if (!on(c)) progress[c] = { status: "off", scanned: 0, removed: 0, kept: 0, bytes: 0, ms: 0 };
          if (!enabled.length) continue;
          const t0 = Date.now();
          if (t0 >= deadline || cancelled()) { for (const c of enabled) progress[c] = { status: "skipped", scanned: 0, removed: 0, kept: 0, bytes: 0, ms: 0 }; partial = true; continue; }
          const left = groups.slice(i).filter((x) => x.cats.some(on)).length;
          const end = Math.min(deadline, t0 + Math.max(options.minSliceMs ?? 5_000, (deadline - t0) / left));
          const sec: Section = { deadline: end, stalled: false, hit: false, timeUp: () => { if (cancelled() || sec.stalled || Date.now() > end) { sec.hit = true; return true; } return false; } };
          const from = entries.length;
          const work = g.run(sec).then(() => "ok" as const, () => "failed" as const);
          let timer: ReturnType<typeof setTimeout> | undefined;
          const guard = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), Math.max(0, end - Date.now()) + (options.sectionGraceMs ?? 20_000)); });
          const outcome = await Promise.race([work, guard]);
          if (timer) clearTimeout(timer);
          if (outcome === "timeout") sec.stalled = true;
          for (const c of enabled) {
            const mine = entries.slice(from).filter((e) => e.category === c);
            const status: CategoryProgress["status"] = outcome === "timeout" ? "timeout" : outcome === "failed" || sec.hit || fileStats[statKey(c)]?.partial ? "partial" : "done";
            progress[c] = { status, scanned: mine.length, removed: mine.filter((e) => e.action === "removed" || e.action === "would-remove").length, kept: mine.filter((e) => e.action === "kept").length, bytes: mine.reduce((s, e) => s + (e.action === "removed" || e.action === "would-remove" ? e.bytes ?? 0 : 0), 0), ms: Date.now() - t0 };
            if (status !== "done") partial = true;
          }
          try { options.onProgress?.({ ...progress }); } catch { /* a listener must not stop the run */ }
        }

        const counts = { removed: 0, kept: 0, failed: 0, attention: 0 };
        for (const e of entries) {
          if (e.action === "removed" || e.action === "would-remove") counts.removed++;
          else if (e.action === "failed") counts.failed++;
          else counts.kept++;
          if (e.attention) counts.attention++;
        }
        const wasCancelled = cancelled();
        return { at: new Date(started).toISOString(), dryRun: options.dryRun, trigger: options.trigger, durationMs: Date.now() - started, partial: partial || wasCancelled, cancelled: wasCancelled || undefined, freedBytes: freed, freePercentBefore: freeBefore, counts, scanned: entries.length, byCategory: summarizeByCategory(entries), progress, entries: trimEntries(entries) };
      });
    }
  }

  private async worktrees(userId: string, home: string, config: StorageSenseConfig, options: RunOptions, sessions: SessionRow[], workspaces: WorkspaceRow[], now: number, record: (d: Decision, o: "removed" | "failed" | null, extra?: string) => void, timeUp: () => boolean): Promise<void> {
    if (!(config.worktreeDays > 0)) return;
    const run: RunGit = (cwd, args) => this.host.git(userId, cwd, args);
    let sizeBudget = 20_000;
    for (const w of workspaces) {
      if (timeUp()) return;
      if (!w.isWorktree || !w.available) continue;
      let cwd: string, projectCwd: string;
      try { cwd = safeRelative(w.cwd); projectCwd = safeRelative(w.projectCwd); } catch { continue; }
      if (!isManagedWorktreePath(cwd)) continue;
      try {
        const facts = await this.worktreeFacts(userId, home, w, cwd, projectCwd, sessions, run);
        const decision = decideWorktree(facts, config, now);
        if (decision.action === "remove" && !facts.git?.missing && sizeBudget > 500) {
          const t = Date.now();
          const size = await duBytes(join(home, cwd), Math.min(8_000, sizeBudget));
          sizeBudget -= Date.now() - t;
          facts.bytes = decision.bytes = size.bytes;
        }
        if (decision.action === "keep" || options.dryRun) { record(decision, null); continue; }
        // Remove: under the project lock, from fresh facts, with the same refusal rules as the user's own delete.
        const outcome = await this.host.withProject<{ kept: Decision } | { removed: Awaited<ReturnType<typeof deleteWorktree>> }>(userId, w.projectId, async () => {
          const fresh = await this.host.sessions(userId);
          const again = decideWorktree(await this.worktreeFacts(userId, home, w, cwd, projectCwd, fresh, run), config, now);
          if (again.action !== "remove") return { kept: again };
          const context = { home, projectCwd, cwd, run };
          const inspection = await inspectWorktree(context);
          assertCanDelete(inspection, false, true);
          const result = await deleteWorktree(context, inspection, false, true);
          await this.host.markWorkspaceUnavailable(userId, w.projectId, w.id);
          return { removed: result };
        });
        if ("kept" in outcome) record(outcome.kept, null);
        else record(decision, "removed", decision.detail + (outcome.removed.branchNote ? ` (${outcome.removed.branchNote})` : ""));
      } catch (error) {
        record(decideWorktree({ category: "worktree", workspaceId: w.id, projectId: w.projectId, path: cwd, activeSessions: 0, lastActivityMs: now, git: null }, config, now), "failed", `Could not remove: ${msg(error)}`);
      }
    }
  }

  private async worktreeFacts(userId: string, home: string, w: WorkspaceRow, cwd: string, projectCwd: string, sessions: SessionRow[], run: RunGit): Promise<WorktreeCandidate> {
    const mine = sessions.filter((s) => s.workspaceId === w.id);
    const dir = join(home, cwd);
    let dirMtime = 0;
    try { dirMtime = (await lstat(dir)).mtimeMs; } catch { /* missing: handled by inspect */ }
    const base: Omit<WorktreeCandidate, "git"> = {
      category: "worktree", workspaceId: w.id, projectId: w.projectId, path: cwd,
      activeSessions: mine.filter((s) => LIVE.has(s.state)).length,
      lastActivityMs: Math.max(w.createdMs, dirMtime, ...mine.map((s) => s.lastActiveMs)),
    };
    if (base.activeSessions > 0) return { ...base, git: null };
    try {
      const inspection = await inspectWorktree({ home, projectCwd, cwd, run });
      const tips: string[] = [];
      if (!inspection.missing) {
        const head = await run(cwd, ["rev-parse", "--verify", "HEAD"]);
        if (head.exitCode === 0) tips.push(head.stdout.trim());
      }
      if (inspection.floqBranch) tips.push(`refs/heads/${inspection.floqBranch}`);
      const patches = tips.length ? await unmergedPatches(run, projectCwd, inspection.baseBranch, tips) : inspection.baseBranch ? 0 : null;
      const remote = await run(projectCwd, ["remote"]);
      const hasRemote = remote.exitCode === 0 ? remote.stdout.trim().length > 0 : null;
      return { ...base, git: {
        uncommittedFiles: inspection.uncommittedFiles,
        localFiles: inspection.missing ? 0 : await countLocalFiles(run, home, cwd, projectCwd),
        unmergedPatches: patches,
        unpushedCommits: hasRemote ? (inspection.unsavedCommits > 0 ? inspection.unpushedCommits : 0) : null,
        // A floq/<id> ref may still exist in Git, but the checked-out worktree is detached. Keep it until it is
        // attached to a local branch so removing this checkout cannot silently discard its own state.
        branchRetained: inspection.branch !== null,
        hasRemote,
        missing: inspection.missing,
      } };
    } catch { return { ...base, git: null }; }
  }

  private async branches(userId: string, config: StorageSenseConfig, options: RunOptions, sessions: SessionRow[], workspaces: WorkspaceRow[], now: number, record: (d: Decision, o: "removed" | "failed" | null, extra?: string) => void, timeUp: () => boolean): Promise<void> {
    if (!(config.branchDays > 0)) return;
    const run: RunGit = (cwd, args) => this.host.git(userId, cwd, args);
    const known = new Set(sessions.map((s) => s.id.toLowerCase()));
    const projects = new Map<string, string>();
    for (const w of workspaces) { try { projects.set(w.projectId, safeRelative(w.projectCwd)); } catch { /* skip */ } }
    for (const [projectId, projectCwd] of projects) {
      if (timeUp()) return;
      try {
        const listed = await run(projectCwd, ["for-each-ref", "--format=%(objectname) %(committerdate:unix) %(refname:short)", "refs/heads/floq/"]);
        if (listed.exitCode !== 0) continue;
        const { base } = await defaultBranch(run, projectCwd);
        for (const line of listed.stdout.split(/\r?\n/)) {
          if (timeUp()) return;
          const m = /^([0-9a-f]{40,64}) (\d+) (floq\/.+)$/.exec(line.trim());
          if (!m || !isFloqBranch(m[3])) continue;
          const [, sha, ts, branch] = m;
          const checkedOut = async () => parseWorktrees((await run(projectCwd, ["worktree", "list", "--porcelain"])).stdout).some((e) => e.branch === branch);
          const facts: BranchCandidate = {
            category: "branch", projectId, branch, agentId: branch.slice(5), sessionExists: known.has(branch.slice(5).toLowerCase()),
            checkedOutSomewhere: await checkedOut(), lastCommitMs: Number(ts) * 1000,
            unmergedPatches: await unmergedPatches(run, projectCwd, base, [sha]),
          };
          const decision = decideBranch(facts, config, now);
          if (decision.action === "keep" || options.dryRun) { record(decision, null); continue; }
          try {
            const outcome = await this.host.withProject(userId, projectId, async () => {
              // Compare-and-delete: update-ref only removes the ref while it still points at the commit we verified.
              if (await checkedOut()) return false;
              const del = await run(projectCwd, ["update-ref", "-d", `refs/heads/${branch}`, sha]);
              return del.exitCode === 0;
            });
            if (outcome) record(decision, "removed"); else record(decision, "failed", "Branch changed while cleaning; kept");
          } catch (error) { record(decision, "failed", `Could not delete: ${msg(error)}`); }
        }
      } catch { /* project not reachable: skip */ }
    }
  }

  private async files(userId: string, home: string, config: StorageSenseConfig, options: RunOptions, sessions: SessionRow[], workspaces: WorkspaceRow[], now: number, deadline: number, record: (d: Decision, o: "removed" | "failed" | null, extra?: string) => void, timeUp: () => boolean, stats: Record<string, ScanStat>): Promise<void> {
    const sessionMap = sessionIndex(sessions);
    const effective = options.dryRun && config.idleCheckoutDays === 0 ? { ...config, idleCheckoutDays: 7 } : config;
    const limits = fsLimits(effective);
    const checkouts = workspaces.filter((w) => w.isWorktree).map((w) => ({ path: w.cwd, mainPath: w.projectCwd, workspaceId: w.id }));
    const live = sessions.filter((s) => LIVE.has(s.state));
    const common = { checkouts, liveCwds: live.flatMap((s) => s.cwd ? [s.cwd] : []), liveWorkspaceIds: live.flatMap((s) => s.workspaceId ? [s.workspaceId] : []) };
    const flags = (only?: string): Pick<ScanContext, "attachmentsEnabled" | "tmpEnabled" | "scratchpadsEnabled" | "buildEnabled" | "historyEnabled" | "checkpointEnabled" | "pkgcacheEnabled" | "gradleEnabled" | "idleCheckoutEnabled" | "agentCacheEnabled" | "removedHomesEnabled" | "checkouts" | "liveCwds" | "liveWorkspaceIds"> => ({
      attachmentsEnabled: config.attachmentDays > 0 && (!only || only === "attachment"), tmpEnabled: config.tmpDays > 0 && (!only || only === "tmp"), scratchpadsEnabled: config.scratchpadDays > 0 && (!only || only === "scratchpad"),
      buildEnabled: config.buildDays > 0 && (!only || only === "build"), historyEnabled: config.historyDays > 0 && (!only || only === "history"), checkpointEnabled: config.checkpointDays > 0 && (!only || only === "checkpoint"), pkgcacheEnabled: config.cacheMaxMB > 0 && (!only || only === "pkgcache"), gradleEnabled: config.gradleDays > 0 && (!only || only === "gradle"),
      idleCheckoutEnabled: (effective.idleCheckoutDays > 0 || options.dryRun) && (!only || only === "idleCheckout"), ...common,
      agentCacheEnabled: config.agentCacheDays > 0 && (!only || only === "agentCache"), removedHomesEnabled: config.removedHomesDays > 0 && (!only || only === "removedHomes"),
    });
    // The scan gets the first 60 % of this group's slice; the rest is for acting on what it proved safe, so a slow scan never means
    // "nothing was removed".
    const scanEnd = Date.now() + Math.max(2_000, (deadline - Date.now()) * 0.6);
    let use = await scanProcUse(Math.min(deadline, Date.now() + 5_000));
    let useAt = Date.now();
    const candidates = await scanFs({ home, sessions: sessionMap, deadline: scanEnd, use, limits, stats, now: options.now, ...flags() });
    const caches = candidates.filter((c): c is PkgCacheCandidate => c.category === "pkgcache");
    const cacheDecisions = new Map<FsCandidate, Decision<FsCandidate>>(decidePkgCaches(caches, config, now).map((d) => [d.item, d]));
    const decided = candidates.map((c) => ({ c, decision: c.category === "pkgcache" ? cacheDecisions.get(c)! : decideFs(c, effective, now) }));
    const git: RunGit = (cwd, args) => bounded(this.host.git(userId, cwd, args), 15_000);
    let sizeBudget = Math.min(20_000, Math.max(0, deadline - Date.now()) / 2);
    for (const d of decided) {
      if (d.decision.action !== "remove") continue;
      if (d.c.category === "idleCheckout" && !(await this.regenerable(git, d.c.path, checkouts))) {
        d.decision = { ...d.decision, action: "keep", reason: "not_ignored", detail: "Git does not ignore this folder, so it may hold your own files" };
        continue;
      }
      // A walk that was cut short knows only a part of the size; the user decides by it, so measure what can go.
      if (d.c.approx && d.c.isDirectory && sizeBudget > 500) {
        const t = Date.now();
        const size = await duBytes(join(home, d.c.path), Math.min(5_000, sizeBudget));
        sizeBudget -= Date.now() - t;
        if (size.bytes >= d.c.bytes) { d.c.bytes = d.decision.bytes = size.bytes; if (!size.partial && size.bytes > 0) d.c.approx = undefined; }
      }
    }
    // The same folder can qualify twice (a removed agent's home is also its history, and holds its cache): count and remove it once.
    const going = decided.filter((d) => d.decision.action === "remove").map((d) => d.c);
    const covered = (c: FsCandidate): boolean => going.some((o) => o !== c && (c.path.startsWith(o.path + "/") || (o.path === c.path && going.indexOf(o) < going.indexOf(c))));
    const nested = new Set(going.filter(covered));
    for (let i = decided.length - 1; i >= 0; i--) if (nested.has(decided[i].c)) decided.splice(i, 1);
    // Largest proven removals first: when time runs short, the most space is freed.
    decided.sort((x, y) => Number(y.decision.action === "remove") - Number(x.decision.action === "remove") || (y.decision.bytes ?? 0) - (x.decision.bytes ?? 0));
    for (const { c, decision } of decided) {
      if (decision.action === "keep" || options.dryRun) { record(decision, null); continue; }
      if (Date.now() > deadline || timeUp()) { record({ ...decision, action: "keep", reason: "deferred", detail: "Postponed: out of time, the next run continues", attention: false }, null); continue; }
      try {
        // Re-inspect right before deleting: a file touched since the scan postpones the removal to the next run.
        if (Date.now() - useAt > 15_000) { use = await scanProcUse(Math.min(deadline, Date.now() + 5_000)); useAt = Date.now(); }
        const fresh = await this.recheck(userId, home, c, effective, sessionMap, deadline, options.now ?? Date.now(), flags(c.category), use, limits);
        if (!fresh) continue; // gone in the meantime: nothing to do and nothing to report
        if (fresh.action !== "remove") { record(fresh, null); continue; }
        if (c.category === "idleCheckout" && !(await this.regenerable(git, c.path, checkouts))) continue;
        // Package caches hold .git folders of their own and are judged by size, not as someone's work.
        if (fresh.item.isDirectory && c.category !== "pkgcache" && await mayHoldGit(join(home, c.path), Math.min(deadline, Date.now() + 10_000))) {
          record({ ...fresh, action: "keep", reason: "contains_git_metadata", detail: "Contains a Git repository, or is too large to rule one out", attention: false }, null);
          continue;
        }
        removeFsEntry(home, c.path);
        record(decision, "removed");
      } catch (error) { record(decision, "failed", `Could not remove: ${msg(error)}`); }
    }
  }

  /** A generated folder of a checkout may go only when git ignores it and tracks nothing inside. */
  private async regenerable(run: RunGit, path: string, checkouts: Array<{ path: string }>): Promise<boolean> {
    for (const { path: raw } of checkouts) {
      let root: string;
      try { root = safeRelative(raw); } catch { continue; }
      if (path.startsWith(root + "/")) return isIgnoredByGit(run, root, path.slice(root.length + 1)).catch(() => false);
    }
    return false;
  }

  private async recheck(userId: string, home: string, c: FsCandidate, config: StorageSenseConfig, sessions: ScanContext["sessions"], deadline: number, now: number, flags: Partial<ScanContext>, use: ProcUse, limits: ScanContext["limits"]): Promise<Decision<FsCandidate> | null> {
    const stop = Math.max(Date.now() + 2_000, Math.min(deadline, Date.now() + 10_000));
    if (c.category === "idleCheckout") {
      const [latestSessions, workspaces] = await Promise.all([this.host.sessions(userId), this.host.workspaces(userId)]);
      const live = latestSessions.filter((s) => LIVE.has(s.state));
      flags = {
        ...flags,
        checkouts: workspaces.filter((w) => w.isWorktree).map((w) => ({ path: w.cwd, mainPath: w.projectCwd, workspaceId: w.id })),
        liveCwds: live.flatMap((s) => s.cwd ? [s.cwd] : []),
        liveWorkspaceIds: live.flatMap((s) => s.workspaceId ? [s.workspaceId] : []),
      };
    }
    if (c.category === "pkgcache") {
      const all = await scanFs({ home, sessions, deadline: stop, use, limits, attachmentsEnabled: false, tmpEnabled: false, scratchpadsEnabled: false, ...flags });
      const decided = decidePkgCaches(all.filter((x): x is PkgCacheCandidate => x.category === "pkgcache"), config, now);
      return decided.find((d) => d.item.path === c.path) ?? null;
    }
    // Only this one entry is looked at again (not its whole category).
    const all = await scanFs({ home, sessions, deadline: stop, use, limits, only: c.path, attachmentsEnabled: false, tmpEnabled: false, scratchpadsEnabled: false, ...flags });
    const fresh = all.find((x) => x.path === c.path);
    return fresh ? decideFs(fresh, config, now) : null;
  }

  /**
   * Linked git worktrees beside the project checkouts (wt-*, *-wt-*, markets-*, cockpit-wt-*) that nothing in Floq refers to: removed with
   * `git worktree remove` (never forced) when clean, every commit is pushed or merged, nothing runs there and they sat idle. Anything else
   * is kept; unsaved work is flagged for attention.
   */
  private async siblings(userId: string, home: string, config: StorageSenseConfig, options: RunOptions, workspaces: WorkspaceRow[], now: number, record: (d: Decision, o: "removed" | "failed" | null, extra?: string) => void, timeUp: () => boolean): Promise<void> {
    if (!(config.siblingDays > 0)) return;
    const run: RunGit = (cwd, args) => bounded(this.host.git(userId, cwd, args), 30_000);
    const referenced = new Set<string>();
    for (const w of workspaces) for (const p of [w.cwd, w.projectCwd]) { try { referenced.add(safeRelative(p)); } catch { /* skip */ } }
    const found = await scanSiblingDirs(home, Date.now() + 15_000, isSiblingWorktreePath);
    const use = await scanProcUse(Date.now() + 5_000);
    let sizeBudget = 20_000;
    for (const f of found) {
      if (timeUp()) return;
      try {
        const facts = await this.siblingFacts(home, f, referenced, use, run);
        const decision = decideSibling(facts, config, now);
        if (decision.action === "remove") {
          const t = Date.now();
          const size = sizeBudget > 500 ? await duBytes(join(home, f.path), Math.min(8_000, sizeBudget)) : { bytes: 0, partial: true };
          sizeBudget -= Date.now() - t;
          facts.bytes = size.bytes; decision.bytes = size.bytes;
          if (size.partial) decision.detail += " (size is a lower bound)";
        }
        if (decision.action === "keep" || options.dryRun) { record(decision, null); continue; }
        // Remove: from fresh facts, with git's own refusal rules (no --force).
        const mainRepo = facts.git!.mainRepo!;
        const again = decideSibling(await this.siblingFacts(home, f, referenced, await scanProcUse(Date.now() + 5_000), run), config, options.now ?? Date.now());
        if (again.action !== "remove") { record(again, null); continue; }
        const args = ["worktree", "remove", "--", relative(mainRepo, f.path)];
        let removed = await run(mainRepo, args);
        if (removed.exitCode !== 0 && /does not point back to/i.test(removed.stdout)) {
          if ((await run(mainRepo, ["worktree", "repair", "--", relative(mainRepo, f.path)])).exitCode === 0) removed = await run(mainRepo, args);
        }
        if (removed.exitCode !== 0) record(decision, "failed", `Git could not remove it: ${removed.stdout.replace(/\s+/g, " ").trim().slice(0, 200)}`);
        else record(decision, "removed");
      } catch (error) { record({ category: "sibling", label: f.path, action: "keep", reason: "unknown_state", detail: "", attention: false, item: null } as Decision, "failed", `Could not remove: ${msg(error)}`); }
    }
  }

  private async siblingFacts(home: string, f: Awaited<ReturnType<typeof scanSiblingDirs>>[number], referenced: Set<string>, use: ProcUse, run: RunGit): Promise<SiblingCandidate> {
    const base: SiblingCandidate = { category: "sibling", path: f.path, isSymlink: f.isSymlink, sameDevice: true, linked: f.linked, referenced: referenced.has(f.path), inUse: isHeld(use, home, f.path), lastActivityMs: null, git: null };
    if (!f.linked || f.isSymlink || base.referenced || base.inUse !== false) return base;
    try {
      const top = await topNewest(join(home, f.path), Date.now() + 5_000);
      const [status, commit, unpushed, remotes, branch] = await Promise.all([
        run(f.path, ["status", "--porcelain", "--untracked-files=normal"]),
        run(f.path, ["log", "-1", "--format=%ct"]),
        run(f.path, ["rev-list", "--count", "HEAD", "--not", "--remotes"]),
        run(f.path, ["remote"]),
        run(f.path, ["rev-parse", "--abbrev-ref", "HEAD"]),
      ]);
      const commitMs = commit.exitCode === 0 && /^\d+$/.test(commit.stdout.trim()) ? Number(commit.stdout.trim()) * 1000 : null;
      // An unreadable folder time makes the idle time unknown (kept), never "old".
      base.lastActivityMs = top === null || commitMs === null ? null : Math.max(top, commitMs, f.topMs ?? 0);
      let unmerged: number | null = null;
      if (f.mainRepo) {
        const { base: baseBranch } = await defaultBranch(run, f.mainRepo);
        unmerged = await unmergedPatches(run, f.path, baseBranch, ["HEAD"]);
      }
      base.git = {
        uncommittedFiles: status.exitCode === 0 ? status.stdout.split(/\r?\n/).filter(Boolean).length : null,
        unpushed: branch.exitCode === 0 && Boolean(branch.stdout.trim()) && branch.stdout.trim() !== "HEAD" ? 0 : remotes.exitCode === 0 && remotes.stdout.trim().length > 0 && unpushed.exitCode === 0 && /^\d+$/.test(unpushed.stdout.trim()) ? Number(unpushed.stdout.trim()) : null,
        localFiles: await countLocalFiles(run, home, f.path, f.mainRepo),
        unmerged, mainRepo: f.mainRepo,
        hasRemote: remotes.exitCode === 0 ? remotes.stdout.trim().length > 0 : null,
        branchRetained: branch.exitCode === 0 ? Boolean(branch.stdout.trim()) && branch.stdout.trim() !== "HEAD" : null,
        stashes: 0,
      };
    } catch { base.git = null; }
    return base;
  }

  /** Leftover folders in .floq/worktrees that git no longer lists. `git worktree prune` first (it only drops git's records of folders that are gone), then judge each folder. */
  private async orphans(userId: string, home: string, config: StorageSenseConfig, options: RunOptions, sessions: SessionRow[], workspaces: WorkspaceRow[], now: number, deadline: number, record: (d: Decision, o: "removed" | "failed" | null, extra?: string) => void, timeUp: () => boolean): Promise<void> {
    if (!(config.orphanDays > 0)) return;
    const run: RunGit = (cwd, args) => this.host.git(userId, cwd, args);
    const projects = new Map<string, string>();
    const referenced = new Set<string>();
    for (const w of workspaces) {
      try { projects.set(w.projectId, safeRelative(w.projectCwd)); if (isManagedWorktreePath(safeRelative(w.cwd))) referenced.add(safeRelative(w.cwd)); } catch { /* skip */ }
    }
    for (const [projectId, projectCwd] of projects) {
      if (timeUp()) return;
      try {
        const args = options.dryRun ? ["worktree", "prune", "--dry-run", "-v"] : ["worktree", "prune", "-v"];
        const pruned = options.dryRun ? await run(projectCwd, args) : await this.host.withProject(userId, projectId, () => run(projectCwd, args));
        const lines = pruned.stdout.split(/\r?\n/).filter((l) => /^Removing worktrees\//.test(l));
        if (pruned.exitCode === 0 && lines.length) {
          const d: Decision = { category: "orphan", label: `git worktree prune (${projectCwd})`, action: "remove", reason: "eligible", detail: `Drops git's records of ${lines.length} worktree folder(s) that are gone`, attention: false, item: null };
          record(d, options.dryRun ? null : "removed");
        }
      } catch { /* project not reachable */ }
    }
    const found = await gatherOrphans({ home, projects: [...new Set(projects.values())], referenced, run, deadline });
    for (const c of found) {
      if (timeUp()) return;
      const decision = decideOrphan(c, config, now);
      if (decision.action === "keep" || options.dryRun) { record(decision, null); continue; }
      try {
        const [fresh] = await gatherOrphans({ home, projects: [...new Set(projects.values())], referenced, run, deadline, only: c.path });
        const again = fresh ? decideOrphan(fresh, config, options.now ?? Date.now()) : null;
        if (!again || again.action !== "remove") { record(again ?? decision, null); continue; }
        removeFsEntry(home, c.path);
        record(decision, "removed");
      } catch (error) { record(decision, "failed", `Could not remove: ${msg(error)}`); }
    }
    void sessions;
  }
}

/** Every id a provider file can be named after (Floq session id, Claude conversation id, provider session id) -> the session's state. */
export function sessionIndex(sessions: SessionRow[]): ScanContext["sessions"] {
  const map: ScanContext["sessions"] = new Map();
  for (const s of sessions) {
    const info = { live: LIVE.has(s.state) && s.dismissedAtMs == null, sleeping: s.state === "sleeping" && s.dismissedAtMs == null, lastActiveMs: s.lastActiveMs, dismissedAtMs: s.dismissedAtMs };
    for (const id of [s.id, ...(s.providerIds ?? [])]) {
      const key = id.toLowerCase();
      const prev = map.get(key);
      // The same id on two sessions: any live one wins, otherwise the most recently active.
      if (!prev || (info.live && !prev.live) || (info.live === prev.live && info.lastActiveMs > prev.lastActiveMs)) map.set(key, info);
    }
  }
  return map;
}

function msg(error: unknown): string { return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 200); }

/** The idle limit of each file category in ms (0 = off), so the scanner can skip walking entries that are younger than that. */
export function fsLimits(config: StorageSenseConfig): NonNullable<ScanContext["limits"]> {
  return { attachment: config.attachmentDays * DAY_MS, tmp: config.tmpDays * DAY_MS, scratchpad: config.scratchpadDays * DAY_MS, build: config.buildDays * DAY_MS, history: config.historyDays * DAY_MS, checkpoint: config.checkpointDays * DAY_MS, gradle: config.gradleDays * DAY_MS };
}

/** A call that may hang on a stuck mount: after `ms` it resolves as a failed command instead of never. */
function bounded(p: ReturnType<RunGit>, ms: number): ReturnType<RunGit> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ stdout: string; exitCode: number }>((resolve) => { timer = setTimeout(() => resolve({ stdout: "timed out", exitCode: 124 }), ms); });
  return Promise.race([p, late]).finally(() => { if (timer) clearTimeout(timer); }) as ReturnType<RunGit>;
}
