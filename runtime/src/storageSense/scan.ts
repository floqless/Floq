import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { openHomeDir, removeHomeTree } from "../shard.js";
import { buildLimitMs, type FsCandidate, type PkgCacheCandidate } from "./plan.js";
import { isHeld, type ProcUse } from "./procUse.js";
import { duBytes } from "./usage.js";

/** Bounds for one candidate's inspection; hitting either keeps the candidate (never deletes on a partial view). */
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 10;
const LOCK_NAME = /(^|\.)(lock|pid)$|^\.?lock$|^lockfile$/i;

export interface WalkResult { newestMs: number | null; hasLock: boolean; hasGit: boolean; bytes: number; sameDevice: boolean; isSymlink: boolean; isDirectory: boolean }

const yieldLoop = () => new Promise<void>((done) => setImmediate(done));

/**
 * Inspect one entry without following any link: newest of mtime and ctime anywhere inside (tmpfiles.d ages an entry by its most recent
 * timestamp; ctime catches renames and chmods), whether a lock or pid file lives in it, its size, and whether the whole tree stays on
 * `device`. A nested symlink is counted as a leaf and never entered.
 */
export async function inspectEntry(path: string, device: number, deadline: number, maxEntries = MAX_ENTRIES): Promise<WalkResult> {
  let top;
  try { top = await lstat(path); } catch { return { newestMs: null, hasLock: false, hasGit: false, bytes: 0, sameDevice: true, isSymlink: false, isDirectory: false }; }
  const result: WalkResult = { newestMs: Math.max(top.mtimeMs, top.ctimeMs), hasLock: false, hasGit: path.split("/").pop() === ".git", bytes: 0, sameDevice: top.dev === device, isSymlink: top.isSymbolicLink(), isDirectory: top.isDirectory() };
  if (result.isSymlink || !result.sameDevice || !result.isDirectory) { result.bytes = result.isDirectory ? 0 : top.size; if (!result.isDirectory && !result.isSymlink && LOCK_NAME.test(path.split("/").pop() ?? "")) result.hasLock = true; return result; }
  let left = maxEntries;
  const visit = async (dir: string, depth: number): Promise<boolean> => {
    if (depth > MAX_DEPTH || Date.now() > deadline) return false;
    let names: string[];
    try { names = await readdir(dir); } catch { return false; }
    for (const name of names) {
      if (--left < 0) return false;
      if (left % 200 === 0) await yieldLoop();
      const child = join(dir, name);
      let st;
      try { st = await lstat(child); } catch { return false; }
      if (st.dev !== device) { result.sameDevice = false; return false; }
      result.newestMs = Math.max(result.newestMs ?? 0, st.mtimeMs, st.ctimeMs);
      if (LOCK_NAME.test(name)) result.hasLock = true;
      if (name === ".git") result.hasGit = true;
      if (st.isDirectory()) { if (!(await visit(child, depth + 1))) return false; }
      else result.bytes += st.size;
    }
    return true;
  };
  if (!(await visit(path, 0))) result.newestMs = null;
  return result;
}

export interface ScanStat { found: number; partial: boolean; ms: number }

export interface ScanContext {
  home: string;
  /** session id -> state, for scratchpads; any existing session owns its scratchpad even while sleeping. */
  sessions: Map<string, { live: boolean; lastActiveMs: number; dismissedAtMs?: number | null; sleeping?: boolean }>;
  /** When the whole scan must be over. Each category gets its own slice of what is left, so a slow one cannot starve the rest. */
  deadline: number;
  attachmentsEnabled: boolean;
  tmpEnabled: boolean;
  scratchpadsEnabled: boolean;
  buildEnabled?: boolean;
  historyEnabled?: boolean;
  checkpointEnabled?: boolean;
  pkgcacheEnabled?: boolean;
  gradleEnabled?: boolean;
  idleCheckoutEnabled?: boolean;
  agentCacheEnabled?: boolean;
  removedHomesEnabled?: boolean;
  /** Registered worktree checkouts, excluding project main checkouts. Paths are home relative. */
  checkouts?: Array<{ path: string; mainPath: string; workspaceId: string }>;
  /** Home-relative cwd paths for live manager sessions. */
  liveCwds?: string[];
  /** Workspace ids referenced by live manager sessions. */
  liveWorkspaceIds?: string[];
  /** What processes hold open right now (see procUse.ts); without it nothing is judged in use. */
  use?: ProcUse;
  /** Idle limit per category in ms. An entry whose own times are younger than this is never walked: it cannot be old. */
  limits?: Partial<Record<FsCandidate["category"], number>>;
  /** Only look at this one home-relative entry (the re-check right before a removal). */
  only?: string;
  /** Per category: what the scan found and whether its slice ran out. Filled in by scanFs. */
  stats?: Record<string, ScanStat>;
  /** Clock for the age checks (tests). */
  now?: number;
}

const CACHEDIR_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
/** Time one entry's deep walk may take, and how many entries it may visit, before the entry is judged by its top-level times instead. */
const ENTRY_WALK_MS = 2_500;
const ENTRY_WALK_MAX = 3_000;
/** Names examined per folder when ordering by age; the oldest of these are looked at first. */
const ORDER_CAP = 600;

/** Newest mtime of a folder and its entries two levels down (cargo touches target/<profile>/.fingerprint on every build).
 * This walk is only a freshness hint, so it must never hold up the category scan or make a partial result look complete. */
export async function shallowNewest(path: string, deadline = Date.now() + 1_500, maxEntries = 2_000): Promise<number | null> {
  let newest = 0;
  let visited = 0;
  const walk = async (dir: string, depth: number) => {
    if (Date.now() > deadline || visited >= maxEntries) return false;
    visited++;
    let names: string[] = [];
    try { const st = await lstat(dir); newest = Math.max(newest, st.mtimeMs); if (!st.isDirectory() || depth >= 2) return true; names = await readdir(dir); } catch { return false; }
    if (names.length > 500) return false;
    for (const n of names.slice(0, 500)) {
      if (Date.now() > deadline) return false;
      if (!(await walk(join(dir, n), depth + 1))) return false;
    }
    return Date.now() <= deadline;
  };
  return (await walk(path, 0)) ? newest : null;
}

/** Newest mtime/ctime of an entry and of its direct children (at most 2000, never deeper): the cheap stand-in for a deep walk of a huge tree. null when unreadable. */
export async function topNewest(path: string, deadline: number): Promise<number | null> {
  let top;
  try { top = await lstat(path); } catch { return null; }
  let newest = Math.max(top.mtimeMs, top.ctimeMs);
  if (!top.isDirectory() || top.isSymbolicLink()) return newest;
  let names: string[];
  try { names = await readdir(path); } catch { return null; }
  let i = 0;
  for (const name of names.slice(0, 2_000)) {
    if (Date.now() > deadline) return null;
    if (++i % 100 === 0) await yieldLoop();
    try { const st = await lstat(join(path, name)); newest = Math.max(newest, st.mtimeMs, st.ctimeMs); } catch { /* gone */ }
  }
  return names.length > 2_000 ? null : newest;
}

async function children(home: string, rel: string): Promise<{ names: string[]; device: number; dir: string } | null> {
  let held;
  try { held = openHomeDir(home, join(home, rel)); } catch { return null; }
  if (!held) return null;
  try {
    // stat, not lstat: held.path is a /proc/self/fd link to the pinned directory, and its device is the directory's own.
    const st = await stat(held.path);
    return { names: (await readdir(held.path)).sort(), device: st.dev, dir: join(home, rel) };
  } catch { return null; } finally { held.close(); }
}

/** Names ordered oldest first by their own mtime, so a slice that runs out has already looked at what is most likely to be removable. */
async function oldestFirst(home: string, rel: string, names: string[], deadline: number): Promise<string[]> {
  const head = names.slice(0, ORDER_CAP);
  const stamped: { name: string; ms: number }[] = [];
  let i = 0;
  for (const name of head) {
    if (Date.now() > deadline) { stamped.push({ name, ms: Number.MAX_SAFE_INTEGER }); continue; }
    if (++i % 100 === 0) await yieldLoop();
    try { stamped.push({ name, ms: (await lstat(join(home, rel, name))).mtimeMs }); } catch { /* gone */ }
  }
  stamped.sort((a, b) => a.ms - b.ms);
  return [...stamped.map((x) => x.name), ...names.slice(ORDER_CAP)];
}

async function candidate(ctx: ScanContext, category: FsCandidate["category"], rel: string, device: number, session?: FsCandidate["session"]): Promise<FsCandidate> {
  const abs = join(ctx.home, rel);
  const now = ctx.now ?? Date.now();
  // (Homes of removed agents have a second, shorter limit for large ones, so their size is always looked at.)
  const limit = category === "build" && ctx.limits?.build ? buildLimitMs(rel, ctx.limits.build) : ctx.limits?.[category] ?? 0;
  let top;
  try { top = await lstat(abs); } catch { top = null; }
  const topMs = top?.mtimeMs;
  let w: WalkResult;
  let approx = false;
  if (top && limit > 0 && top.isDirectory() && !top.isSymbolicLink() && now - Math.max(top.mtimeMs, top.ctimeMs) < limit) {
    // Younger than the limit by its own times: it cannot be old, whatever is inside. No walk.
    w = { newestMs: Math.max(top.mtimeMs, top.ctimeMs), hasLock: false, hasGit: false, bytes: 0, sameDevice: top.dev === device, isSymlink: false, isDirectory: true };
    approx = true;
  } else {
    w = await inspectEntry(abs, device, Math.min(ctx.deadline, Date.now() + ENTRY_WALK_MS), ENTRY_WALK_MAX);
    if (w.isDirectory && !w.isSymlink && w.sameDevice && w.newestMs === null && Date.now() <= ctx.deadline) {
      w.newestMs = await topNewest(abs, Math.min(ctx.deadline, Date.now() + 1_500));
      approx = true;
    } else if (w.isDirectory && w.newestMs === null) approx = true;
    // The size decides which limit applies, and a cut-short walk only knows a part of it.
    if (approx && category === "removedHomes") w.bytes = Math.max(w.bytes, (await duBytes(abs, Math.max(500, Math.min(5_000, ctx.deadline - Date.now())))).bytes);
  }
  return { category, path: rel, isSymlink: w.isSymlink, isDirectory: w.isDirectory, sameDevice: w.sameDevice, newestMs: w.newestMs, hasLock: w.hasLock, hasGit: w.hasGit, bytes: w.bytes, session, topMs, inUse: ctx.use ? isHeld(ctx.use, ctx.home, rel) : undefined, approx: approx || undefined };
}

function sessionOf(sessions: ScanContext["sessions"], id: string): NonNullable<FsCandidate["session"]> {
  const known = sessions.get(id.toLowerCase());
  if (!known) return { state: "missing", lastActiveMs: null };
  return { state: known.live || known.sleeping ? "live" : "ended", lastActiveMs: known.lastActiveMs };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wants = (ctx: ScanContext, rel: string): boolean => ctx.only === undefined || ctx.only === rel;
const mayDescend = (ctx: ScanContext, rel: string): boolean => ctx.only === undefined || ctx.only === rel || ctx.only.startsWith(rel + "/");

type Scanner = { name: string; enabled: boolean; run: (ctx: ScanContext, out: FsCandidate[]) => Promise<void> };

/**
 * Everything under the persistent /tmp, attachments, agent scratchpads, build output, history, checkpoints, package caches and Gradle
 * data that could be cleaned, as plain facts. Each category runs in its own slice of the time left (an equal share of it, at least 2 s),
 * so one slow tree on a slow mount cannot starve the others; a category whose slice ran out is reported as partial, and what it found
 * before that is still returned and acted on.
 */
export async function scanFs(ctx: ScanContext): Promise<FsCandidate[]> {
  const out: FsCandidate[] = [];
  const scanners: Scanner[] = [
    { name: "attachment", enabled: ctx.attachmentsEnabled, run: scanAttachments },
    { name: "tmp", enabled: ctx.tmpEnabled || ctx.scratchpadsEnabled, run: scanTmp },
    { name: "build", enabled: Boolean(ctx.buildEnabled), run: scanBuild },
    { name: "history", enabled: Boolean(ctx.historyEnabled), run: scanHistory },
    { name: "checkpoint", enabled: Boolean(ctx.checkpointEnabled), run: scanCheckpoints },
    { name: "pkgcache", enabled: Boolean(ctx.pkgcacheEnabled), run: async (c, o) => { o.push(...(await scanPackageCaches(c))); } },
    { name: "gradle", enabled: Boolean(ctx.gradleEnabled), run: scanGradle },
    { name: "idleCheckout", enabled: Boolean(ctx.idleCheckoutEnabled), run: scanIdleCheckouts },
    { name: "agentCache", enabled: Boolean(ctx.agentCacheEnabled), run: scanAgentCaches },
    { name: "removedHomes", enabled: Boolean(ctx.removedHomesEnabled), run: scanRemovedHomes },
  ];
  const active = scanners.filter((x) => x.enabled);
  for (let i = 0; i < active.length; i++) {
    const scanner = active[i];
    const started = Date.now();
    const left = ctx.deadline - started;
    const slice = Math.min(ctx.deadline, started + Math.max(2_000, left / (active.length - i)));
    const before = out.length;
    try { await scanner.run({ ...ctx, deadline: slice }, out); } catch { /* one category failing must not stop the others */ }
    const ms = Date.now() - started;
    if (ctx.stats) ctx.stats[scanner.name] = { found: out.length - before, partial: Date.now() >= slice, ms };
  }
  return out;
}

const GENERATED_DIRS = new Set(["node_modules", ".next", ".turbo", "dist", "target"]);

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Scan registered non-main checkouts only. Every decision is conservative: bounded or unreadable scans yield no candidates. */
async function scanIdleCheckouts(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  const liveCwds = (ctx.liveCwds ?? []).map((p) => isAbsolute(p) ? resolve(p) : resolve(ctx.home, p));
  const seen = new Set<string>();
  for (const checkout of ctx.checkouts ?? []) {
    if (Date.now() >= ctx.deadline) return;
    let root: string;
    try { root = resolve(ctx.home, checkout.path); } catch { continue; }
    const rootRel = relative(resolve(ctx.home), root);
    if (!rootRel || rootRel.startsWith("..") || isAbsolute(rootRel)) continue;
    try { const st = await lstat(root); if (!st.isDirectory() || st.isSymbolicLink()) continue; } catch { continue; }
    if (resolve(ctx.home, checkout.mainPath) === root) continue;
    if (ctx.liveWorkspaceIds?.includes(checkout.workspaceId) || liveCwds.some((cwd) => inside(root, cwd))) continue;

    let newestOutside = 0;
    let complete = true;
    let visited = 0;
    const targets: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (Date.now() >= ctx.deadline || ++visited > 20_000) { complete = false; return; }
      let names: import("node:fs").Dirent<string>[];
      try { names = await readdir(dir, { withFileTypes: true }); } catch { complete = false; return; }
      for (const ent of names) {
        if (Date.now() >= ctx.deadline || visited > 20_000) { complete = false; return; }
        const abs = join(dir, ent.name);
        if (ent.isSymbolicLink()) {
          try { const st = await lstat(abs); newestOutside = Math.max(newestOutside, st.mtimeMs, st.ctimeMs); } catch { complete = false; }
          continue;
        }
        if (ent.isDirectory() && GENERATED_DIRS.has(ent.name)) { targets.push(abs); continue; }
        let st;
        try { st = await lstat(abs); } catch { complete = false; continue; }
        newestOutside = Math.max(newestOutside, st.mtimeMs, st.ctimeMs);
        if (ent.isDirectory()) await walk(abs);
      }
    };
    await walk(root);
    if (!complete) continue;
    for (const abs of targets) {
      const rel = relative(ctx.home, abs);
      if (seen.has(rel) || (ctx.only !== undefined && ctx.only !== rel)) continue;
      seen.add(rel);
      const parent = relative(ctx.home, join(abs, ".."));
      const dir = await children(ctx.home, parent);
      if (!dir) continue;
      const c = await candidate({ ...ctx, deadline: Math.min(ctx.deadline, Date.now() + 1_500) }, "idleCheckout", rel, dir.device);
      c.idleCheckoutSafe = true;
      // Dependency folders hold far more files than the bounded walk visits: without this a 2 GB node_modules counted as "under 50 MB".
      c.bytes = Math.max(c.bytes, (await duBytes(abs, Math.max(500, Math.min(8_000, ctx.deadline - Date.now())))).bytes);
      c.newestMs = newestOutside;
      c.approx = false;
      out.push(c);
    }
  }
}

async function scanAttachments(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  const root = await children(ctx.home, ".floq/attachments");
  if (!root) return;
  for (const name of await oldestFirst(ctx.home, ".floq/attachments", root.names.filter((n) => UUID.test(n)), ctx.deadline)) {
    if (Date.now() > ctx.deadline) return;
    const rel = `.floq/attachments/${name}`;
    if (wants(ctx, rel)) out.push(await candidate(ctx, "attachment", rel, root.device));
  }
}

async function scanTmp(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  const tmp = await children(ctx.home, ".floq/tmp");
  if (!tmp) return;
  const plain = tmp.names.filter((n) => !/^claude-\d+$/.test(n) && !n.startsWith("."));
  // Scratchpads first (small and cheap to judge by their session), then the other temp entries oldest first.
  for (const name of tmp.names.filter((n) => /^claude-\d+$/.test(n))) {
    if (!ctx.scratchpadsEnabled || !mayDescend(ctx, `.floq/tmp/${name}`)) continue;
    const projects = await children(ctx.home, `.floq/tmp/${name}`);
    for (const project of projects?.names ?? []) {
      if (!mayDescend(ctx, `.floq/tmp/${name}/${project}`)) continue;
      const sessions = await children(ctx.home, `.floq/tmp/${name}/${project}`);
      for (const id of sessions?.names ?? []) {
        if (Date.now() > ctx.deadline) return;
        if (!UUID.test(id)) continue;
        const rel = `.floq/tmp/${name}/${project}/${id}`;
        if (wants(ctx, rel)) out.push(await candidate(ctx, "scratchpad", rel, tmp.device, sessionOf(ctx.sessions, id)));
      }
    }
  }
  if (!ctx.tmpEnabled) return;
  for (const name of await oldestFirst(ctx.home, ".floq/tmp", plain, ctx.deadline)) {
    if (Date.now() > ctx.deadline) return;
    const rel = `.floq/tmp/${name}`;
    if (wants(ctx, rel)) out.push(await candidate(ctx, "tmp", rel, tmp.device));
  }
}

async function scanBuild(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  // Build folders marked with a CACHEDIR.TAG (Rust target/, and other tools that follow the convention), up to 3 levels into each
  // project checkout, workspace and agent scratchpad (also of a running or sleeping agent: they are rebuilt on demand). Only the folder holding the tag is a candidate.
  const tagged = async (rel: string): Promise<boolean> => { try { return (await readFile(join(ctx.home, rel, "CACHEDIR.TAG"), "utf8")).startsWith(CACHEDIR_SIGNATURE); } catch { return false; } };
  const make = async (rel: string, device: number): Promise<void> => {
    const c = await candidate({ ...ctx, deadline: Math.min(ctx.deadline, Date.now() + 2_000) }, "build", rel, device);
    c.cacheTag = true;
    c.newestMs = c.newestMs ?? null;
    c.topMs = (await shallowNewest(join(ctx.home, rel), Math.min(ctx.deadline, Date.now() + 1_500))) ?? undefined;
    out.push(c);
  };
  if (ctx.only !== undefined) {
    // The re-check of one known folder: no search, just verify it again.
    const parent = ctx.only.split("/").slice(0, -1).join("/");
    const dir = await children(ctx.home, parent);
    if (dir && await tagged(ctx.only)) await make(ctx.only, dir.device);
    return;
  }
  const bases = [".floq/projects", "workspace"];
  const tmp = await children(ctx.home, ".floq/tmp");
  for (const name of tmp?.names.filter((n) => /^claude-\d+$/.test(n)) ?? []) {
    for (const project of (await children(ctx.home, `.floq/tmp/${name}`))?.names ?? []) bases.push(`.floq/tmp/${name}/${project}`);
  }
  for (const base of bases) {
    const roots = await children(ctx.home, base);
    for (const project of roots?.names ?? []) {
      const queue: { rel: string; depth: number }[] = [{ rel: `${base}/${project}`, depth: 0 }];
      while (queue.length && Date.now() <= ctx.deadline) {
        const { rel, depth } = queue.shift()!;
        const dir = await children(ctx.home, rel);
        if (!dir) continue;
        if (depth > 0 && dir.names.includes("CACHEDIR.TAG") && await tagged(rel)) { await make(rel, roots!.device); continue; }
        if (depth >= 3) continue;
        for (const name of dir.names) if (!name.startsWith(".") && name !== "node_modules") {
          try { if ((await lstat(join(ctx.home, rel, name))).isDirectory()) queue.push({ rel: `${rel}/${name}`, depth: depth + 1 }); } catch { /* gone */ }
        }
      }
    }
  }
}

/** Saved agent history: a Codex session's CODEX_HOME and Claude Code conversations (<id>.jsonl plus its <id>/ folder). Never a project's memory/ folder. */
async function scanHistory(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  const codex = await children(ctx.home, ".floq/codex");
  for (const name of codex?.names ?? []) {
    if (Date.now() > ctx.deadline) return;
    const rel = `.floq/codex/${name}`;
    if (UUID.test(name) && wants(ctx, rel)) out.push(await candidate(ctx, "history", rel, codex!.device, sessionOf(ctx.sessions, name)));
  }
  const projects = await children(ctx.home, ".claude/projects");
  for (const project of projects?.names ?? []) {
    if (!mayDescend(ctx, `.claude/projects/${project}`)) continue;
    const dir = await children(ctx.home, `.claude/projects/${project}`);
    for (const entry of await oldestFirst(ctx.home, `.claude/projects/${project}`, dir?.names ?? [], ctx.deadline)) {
      if (Date.now() > ctx.deadline) return;
      const id = entry.endsWith(".jsonl") ? entry.slice(0, -6) : entry;
      if (!UUID.test(id)) continue;
      const rel = `.claude/projects/${project}/${entry}`;
      if (wants(ctx, rel)) out.push(await candidate(ctx, "history", rel, dir!.device, sessionOf(ctx.sessions, id)));
    }
  }
}

async function scanAgentCaches(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  for (const provider of ["codex", "opencode"]) {
    const root = await children(ctx.home, `.floq/${provider}`);
    for (const id of root?.names ?? []) {
      if (!UUID.test(id)) continue;
      const rel = `.floq/${provider}/${id}/cache`;
      if (!mayDescend(ctx, rel)) continue;
      const dir = await children(ctx.home, rel);
      for (const name of dir?.names ?? []) {
        const path = `${rel}/${name}`;
        if (!isCliCacheName(name) || !wants(ctx, path)) continue;
        out.push(await candidate(ctx, "agentCache", path, dir!.device, sessionOf(ctx.sessions, id)));
      }
    }
    const sharedRel = `.floq/${provider}-shared/cache`;
    const shared = await children(ctx.home, sharedRel);
    const anySessionLive = [...ctx.sessions.values()].some((session) => session.live);
    const session: NonNullable<FsCandidate["session"]> = anySessionLive
      ? { state: "live", lastActiveMs: Math.max(0, ...[...ctx.sessions.values()].filter((s) => s.live).map((s) => s.lastActiveMs)) }
      : { state: "missing", lastActiveMs: null };
    for (const name of shared?.names ?? []) {
      const path = `${sharedRel}/${name}`;
      if (!isCliCacheName(name) || !wants(ctx, path)) continue;
      out.push(await candidate(ctx, "agentCache", path, shared!.device, session));
    }
  }
}

function isCliCacheName(name: string): boolean {
  return name === "remote_plugin_catalog" || name === "codex_apps_tools" || name === "models_cache.json" || /^[A-Za-z0-9_.-]+$/.test(name);
}

async function scanRemovedHomes(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  for (const provider of ["codex", "opencode"]) {
    const root = await children(ctx.home, `.floq/${provider}`);
    for (const id of root?.names ?? []) {
      if (Date.now() > ctx.deadline) return;
      if (!UUID.test(id)) continue;
      const rel = `.floq/${provider}/${id}`;
      if (wants(ctx, rel)) {
        const known = ctx.sessions.get(id.toLowerCase());
        const oldDismissal = known?.dismissedAtMs != null && (ctx.now ?? Date.now()) - known.dismissedAtMs >= (ctx.limits?.removedHomes ?? 30 * 24 * 3600 * 1000);
        const session = !known || oldDismissal ? { state: "missing" as const, lastActiveMs: null } : sessionOf(ctx.sessions, id);
        out.push(await candidate(ctx, "removedHomes", rel, root!.device, session));
      }
    }
  }
}

/** Checkpoints: a whole folder when its session no longer exists, and superseded generation files (below the generation recorded in the meta file) of the others. */
async function scanCheckpoints(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  const root = await children(ctx.home, ".floq/checkpoints");
  if (!root) return;
  for (const id of await oldestFirst(ctx.home, ".floq/checkpoints", root.names.filter((n) => UUID.test(n)), ctx.deadline)) {
    if (Date.now() > ctx.deadline) return;
    const session = sessionOf(ctx.sessions, id);
    const rel = `.floq/checkpoints/${id}`;
    if (!mayDescend(ctx, rel)) continue;
    if (session.state === "missing") { if (wants(ctx, rel)) out.push(await candidate(ctx, "checkpoint", rel, root.device, session)); continue; }
    const dir = await children(ctx.home, rel);
    const generation = new Map<string, number>();
    for (const name of dir?.names ?? []) {
      const m = /^([A-Za-z0-9_-]+)\.meta\.json$/.exec(name);
      if (!m) continue;
      try { const g = JSON.parse(await readFile(join(ctx.home, rel, name), "utf8"))?.generation; if (Number.isInteger(g) && g > 0) generation.set(m[1], g); } catch { /* unreadable meta: nothing is stale */ }
    }
    for (const name of dir?.names ?? []) {
      const m = /^([A-Za-z0-9_-]+)(?:\.snapshot)?(?:\.g(\d+))?\.(?:jsonl|json)$/.exec(name);
      if (!m) continue;
      const current = generation.get(m[1]);
      if (current === undefined || Number(m[2] ?? 0) >= current) continue;
      if (!wants(ctx, `${rel}/${name}`)) continue;
      const c = await candidate(ctx, "checkpoint", `${rel}/${name}`, dir!.device, session);
      c.staleGeneration = true;
      out.push(c);
    }
  }
}

/** npm's cache, each npx install and pip's cache, sized with du (they hold far more files than a bounded walk may visit). */
async function scanPackageCaches(ctx: ScanContext): Promise<PkgCacheCandidate[]> {
  const rels: string[] = [];
  const npm = await children(ctx.home, ".npm");
  if (npm?.names.includes("_cacache")) rels.push(".npm/_cacache");
  const npx = await children(ctx.home, ".npm/_npx");
  for (const n of npx?.names ?? []) if (/^[A-Za-z0-9]+$/.test(n)) rels.push(`.npm/_npx/${n}`);
  const cache = await children(ctx.home, ".cache");
  if (cache?.names.includes("pip")) rels.push(".cache/pip");
  const out: PkgCacheCandidate[] = [];
  for (const rel of rels) {
    if (Date.now() > ctx.deadline) break;
    let st;
    try { st = await lstat(join(ctx.home, rel)); } catch { continue; }
    const held = ctx.use ? (ctx.use.packageToolRunning ? true : isHeld(ctx.use, ctx.home, rel)) : undefined;
    const size = st.isDirectory() && !st.isSymbolicLink() ? await duBytes(join(ctx.home, rel), Math.max(1000, Math.min(20_000, ctx.deadline - Date.now()))) : { bytes: 0, partial: false };
    const top = await shallowNewest(join(ctx.home, rel), Math.min(ctx.deadline, Date.now() + 1_500));
    out.push({ category: "pkgcache", path: rel, isSymlink: st.isSymbolicLink(), isDirectory: st.isDirectory(), sameDevice: true, newestMs: top, hasLock: false, bytes: size.bytes, topMs: top ?? undefined, inUse: size.partial ? true : held, approx: size.partial || undefined });
  }
  return out;
}

const GRADLE_FAMILIES: { dir: string; family: (name: string) => string | null; order: (name: string) => number[] }[] = [
  { dir: ".gradle/caches", family: (n) => (/^(transforms|jars|build-cache)-\d+$/.exec(n)?.[1] ?? (/^\d+\.\d+(\.\d+)?(-[A-Za-z0-9.]+)?$/.test(n) ? "version" : null)), order: versionKey },
  { dir: ".gradle/daemon", family: (n) => (/^\d+\.\d+(\.\d+)?(-[A-Za-z0-9.]+)?$/.test(n) ? "daemon" : null), order: versionKey },
  { dir: ".gradle/wrapper/dists", family: (n) => (/^gradle-[A-Za-z0-9.-]+$/.test(n) ? "dist" : null), order: versionKey },
];
/** Numbers of a name, so 8.10 sorts after 8.9 and transforms-4 after transforms-3. */
function versionKey(name: string): number[] { return (name.match(/\d+/g) ?? []).map(Number); }
const cmp = (a: number[], b: number[]): number => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; } return 0; };

/**
 * Gradle's own re-creatable data: per family (generation folders of caches/, daemon folders, wrapper distributions) the newest is always
 * kept and older ones are candidates; modules-2 (the dependency store) is left to Gradle's own cleanup. Judged by the folders' own times
 * and their direct children, never by a deep walk.
 */
async function scanGradle(ctx: ScanContext, out: FsCandidate[]): Promise<void> {
  for (const spec of GRADLE_FAMILIES) {
    const root = await children(ctx.home, spec.dir);
    if (!root) continue;
    const groups = new Map<string, string[]>();
    for (const name of root.names) { const f = spec.family(name); if (f) groups.set(f, [...(groups.get(f) ?? []), name]); }
    for (const [, names] of groups) {
      names.sort((a, b) => cmp(spec.order(a), spec.order(b)));
      for (let i = 0; i < names.length; i++) {
        if (Date.now() > ctx.deadline) return;
        const rel = `${spec.dir}/${names[i]}`;
        if (!wants(ctx, rel)) continue;
        const c = await candidate(ctx, "gradle", rel, root.device);
        c.newestOfFamily = i === names.length - 1;
        out.push(c);
      }
    }
  }
}

export interface SiblingFound { path: string; device: number; /** .git is a file pointing into <repo>/.git/worktrees/<name>: a linked worktree (a submodule's .git file points into .git/modules). */ linked: boolean; /** Home-relative root of the repository it belongs to; null if unknown. */ mainRepo: string | null; isSymlink: boolean; topMs: number | null }

/** Folders named like worktrees (wt-*, *-wt-*, markets-*, ...) directly under .floq/projects and inside each project folder there, with whether their .git is a file. */
export async function scanSiblingDirs(home: string, deadline: number, isCandidate: (rel: string) => boolean, only?: string): Promise<SiblingFound[]> {
  const found: SiblingFound[] = [];
  const bases = [".floq/projects"];
  const top = await children(home, ".floq/projects");
  if (!top) return found;
  for (const n of top.names) if (UUID.test(n)) bases.push(`.floq/projects/${n}`);
  for (const base of bases) {
    if (Date.now() > deadline) break;
    const dir = base === ".floq/projects" ? top : await children(home, base);
    if (!dir) continue;
    for (const name of dir.names) {
      const rel = `${base}/${name}`;
      if (!isCandidate(rel) || (only !== undefined && only !== rel)) continue;
      if (Date.now() > deadline) break;
      try {
        const st = await lstat(join(home, rel));
        if (!st.isDirectory() && !st.isSymbolicLink()) continue;
        let linked = false;
        let mainRepo: string | null = null;
        try {
          const text = await readFile(join(home, rel, ".git"), "utf8");
          const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
          const m = gitdir ? /^(.*)\/\.git\/worktrees\/[^/]+\/?$/.exec(gitdir) : null;
          if (m) {
            linked = true;
            const abs = isAbsolute(m[1]) ? m[1] : resolve(join(home, rel), m[1]);
            // As the sandbox sees it (/home/agent/...) or as the host does.
            const rel2 = abs.startsWith("/home/agent/") ? abs.slice("/home/agent/".length) : relative(home, abs);
            mainRepo = rel2 && !rel2.startsWith("..") && !isAbsolute(rel2) ? rel2 : null;
          }
        } catch { /* no .git file */ }
        found.push({ path: rel, device: dir.device, linked, mainRepo, isSymlink: st.isSymbolicLink(), topMs: st.mtimeMs });
      } catch { /* gone */ }
    }
  }
  return found;
}

/** Remove one verified entry through descriptor-pinned unlinks; a swapped link can only make this unlink the link itself. */
/**
 * Whether a folder holds a .git anywhere. The scan's walk is capped, so its "no .git" only covers what it visited; this one
 * goes to the end, right before a removal. Anything it cannot finish or read counts as "yes": the entry is kept.
 */
export async function mayHoldGit(path: string, deadline: number): Promise<boolean> {
  for (const queue = [path]; queue.length;) {
    if (Date.now() > deadline) return true;
    const dir = queue.pop()!;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return true; }
    for (const entry of entries) {
      if (entry.name === ".git") return true;
      if (entry.isDirectory()) queue.push(join(dir, entry.name));
    }
  }
  return false;
}

export function removeFsEntry(home: string, rel: string): boolean {
  return removeHomeTree(home, join(home, rel));
}
