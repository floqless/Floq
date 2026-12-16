// Pure helpers for Storage Sense: formatting, sorting, plain-English explanations, virtual windowing, and throttling.
// Dependency-free so unit tests can import it directly under `node --experimental-strip-types --test`.

export type CategoryId =
  | "worktree"
  | "branch"
  | "scratchpad"
  | "attachment"
  | "tmp"
  | "build"
  | "history"
  | "checkpoint"
  | "pkgcache"
  | "orphan"
  | "sibling"
  | "gradle"
  | "idleCheckout";

export interface Entry {
  category: string;
  label: string;
  action: "removed" | "would-remove" | "kept" | "failed";
  reason: string;
  detail: string;
  bytes?: number;
  bytesApprox?: boolean;
  attention?: boolean;
}

export interface CategoryProgress {
  status: "done" | "partial" | "skipped" | "off" | "timeout";
  scanned: number;
  removed: number;
  kept: number;
  bytes: number;
  ms: number;
}

export interface ByCategorySummary {
  category?: string;
  count: number;
  bytes: number;
  truncated?: boolean;
}

export interface Report {
  at: string;
  dryRun: boolean;
  trigger: string;
  durationMs: number;
  partial: boolean;
  cancelled?: boolean;
  freedBytes: number;
  scanned?: number;
  byCategory?: Record<string, ByCategorySummary>;
  counts: { removed: number; kept: number; failed: number; attention: number };
  progress?: Record<string, CategoryProgress>;
  entries: Entry[];
}

export interface UsageItem {
  key: string;
  label: string;
  bytes: number;
  protected: boolean;
  partial?: boolean;
}

export interface FolderEntry {
  label: string;
  path: string;
  bytes: number;
  root: "home" | "tmp";
}

export interface TopFolders {
  at: number;
  entries: FolderEntry[];
  partial: boolean;
  unreadable: number;
  durationMs: number;
}

export interface Thresholds {
  worktreeDays: number;
  branchDays: number;
  scratchpadDays: number;
  buildDays: number;
  attachmentDays: number;
  tmpDays: number;
  historyDays: number;
  checkpointDays: number;
  cacheMaxMB: number;
  orphanDays: number;
  siblingDays?: number;
  gradleDays?: number;
  idleCheckoutDays?: number;
  lowSpacePercent: number;
}

export interface HistoryItem {
  at: string;
  trigger: string;
  dryRun: boolean;
  status: "ok" | "partial" | "failed" | "error" | "cancelled";
  durationMs: number;
  scanned: number;
  removed: number;
  failed: number;
  freedBytes: number;
  freeBefore: number | null;
  freeAfter: number | null;
  cancelled?: boolean;
  error?: string;
}

export interface StorageSenseState {
  mode: "off" | "report" | "clean";
  awake: boolean;
  freePercent: number | null;
  disk: { totalBytes: number; freeBytes: number } | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  report: Report | null;
  analysis: { at: string; report: Report } | null;
  usage: { at: number; items: UsageItem[]; totalBytes: number; pending?: string[] } | null;
  config?: Thresholds;
  folders?: TopFolders | null;
  history: HistoryItem[];
  lastError: { at: string; trigger: string; message: string } | null;
  activity: {
    kind: "clean" | "preview" | "scan";
    trigger: string;
    startedAt: number;
    progress?: Record<string, CategoryProgress>;
  } | null;
  lowSpace: boolean;
  lowSpaceUnfixable?: boolean;
}

export interface ReportEventPayload {
  running?: boolean;
  phase?: "usage" | "analyze" | "clean" | "idle";
  category?: string;
  categoriesDone?: number;
  categoriesTotal?: number;
  items?: number;
  bytes?: number;
  freedBytes?: number;
  startedAt?: number;
  at?: number | string;
  cancelled?: boolean;
  error?: string;
}

export interface CategoryMeta {
  key: CategoryId;
  label: string;
  description: string;
  settingKey: keyof Thresholds;
  unit: "days" | "MB";
  defaultValue: number;
  defaultOff?: boolean;
}

export const ACTIVITY_MAX_MS = 15 * 60_000;
export const ANALYSIS_MAX_AGE_MS = 30 * 60_000;

/** True when an existing report should be refreshed after the visible panel opens. */
export function analysisNeedsRefresh(
  analysis: { at: string } | null | undefined,
  now = Date.now(),
  maxAgeMs = ANALYSIS_MAX_AGE_MS,
): boolean {
  if (!analysis) return false;
  const at = Date.parse(analysis.at);
  return !Number.isFinite(at) || now - at >= maxAgeMs;
}

export const CATEGORY_LIST: readonly CategoryMeta[] = [
  {
    key: "idleCheckout",
    label: "Idle checkout build data",
    description: "node_modules, .next, .turbo, dist, and target folders in inactive worktrees.",
    settingKey: "idleCheckoutDays",
    unit: "days",
    defaultValue: 7,
    defaultOff: true,
  },
  {
    key: "worktree",
    label: "Merged worktrees",
    description: "Ended agent worktrees whose changes are already merged.",
    settingKey: "worktreeDays",
    unit: "days",
    defaultValue: 30,
  },
  {
    key: "sibling",
    label: "Sibling worktrees",
    description: "Linked git worktrees beside your checkouts with no unsaved work.",
    settingKey: "siblingDays",
    unit: "days",
    defaultValue: 7,
  },
  {
    key: "orphan",
    label: "Leftover worktree folders",
    description: "Old worktree folders that git no longer tracks and have no unpushed commits.",
    settingKey: "orphanDays",
    unit: "days",
    defaultValue: 14,
  },
  {
    key: "branch",
    label: "Orphan branches",
    description: "Merged agent branches that no longer belong to any session.",
    settingKey: "branchDays",
    unit: "days",
    defaultValue: 30,
  },
  {
    key: "build",
    label: "Build output",
    description: "Cached build folders (such as Rust target/) that regenerate on the next build.",
    settingKey: "buildDays",
    unit: "days",
    defaultValue: 14,
  },
  {
    key: "pkgcache",
    label: "Package caches",
    description: "Shared npm, npx, and pip caches when they grow above your size cap.",
    settingKey: "cacheMaxMB",
    unit: "MB",
    defaultValue: 2048,
  },
  {
    key: "gradle",
    label: "Gradle caches",
    description: "Older Gradle cache generations, daemon logs, and wrapper distributions.",
    settingKey: "gradleDays",
    unit: "days",
    defaultValue: 30,
  },
  {
    key: "scratchpad",
    label: "Agent scratchpads",
    description: "Temporary task output left behind by sessions that have finished.",
    settingKey: "scratchpadDays",
    unit: "days",
    defaultValue: 7,
  },
  {
    key: "tmp",
    label: "Temporary files",
    description: "Unused entries in persistent /tmp not opened by any running process.",
    settingKey: "tmpDays",
    unit: "days",
    defaultValue: 3,
  },
  {
    key: "checkpoint",
    label: "Old checkpoints",
    description: "Superseded checkpoints and checkpoints for deleted sessions (newest always kept).",
    settingKey: "checkpointDays",
    unit: "days",
    defaultValue: 30,
  },
  {
    key: "history",
    label: "Session history",
    description: "Saved transcripts from inactive sessions after your retention period.",
    settingKey: "historyDays",
    unit: "days",
    defaultValue: 60,
  },
  {
    key: "attachment",
    label: "Uploaded attachments",
    description: "Older uploaded files from past conversations.",
    settingKey: "attachmentDays",
    unit: "days",
    defaultValue: 60,
  },
];

export const CATEGORY_BY_KEY: Record<string, CategoryMeta> = Object.fromEntries(
  CATEGORY_LIST.map((item) => [item.key, item]),
);

export const CATEGORY: Record<string, string> = Object.fromEntries(
  CATEGORY_LIST.map((item) => [item.key, item.label]),
);

export function formatBytes(n?: number | null): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const size = formatBytes;

export function formatRelativeTime(ms: number, now = Date.now()): string {
  if (!Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const ago = formatRelativeTime;

export function formatAbsoluteDate(
  input: number | string | null | undefined,
  opts: { locale?: string; timeZone?: string } = {},
): string {
  if (input === null || input === undefined || input === "") return "—";
  const ms = typeof input === "number" ? input : Date.parse(input);
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  try {
    return new Intl.DateTimeFormat(opts.locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: opts.timeZone,
    }).format(new Date(ms));
  } catch {
    return "—";
  }
}

export function formatDuration(ms?: number | null): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return "< 1 s";
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec < 10 ? totalSec.toFixed(1) : Math.round(totalSec)} s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  if (mins < 60) return remSec > 0 ? `${mins} min ${remSec} s` : `${mins} min`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hours} h ${remMin} min` : `${hours} h`;
}

export function formatWhen(ms: number, now = Date.now(), locale?: string): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms - now < 60_000) return "soon";
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date(now).toDateString();
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(d);
  if (sameDay) return `today at ${time}`;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" }).format(d);
  return `${weekday} ${time}`;
}

export function getThresholdValue(key: string, config: Thresholds | undefined): number | undefined {
  if (!config) return undefined;
  const meta = CATEGORY_BY_KEY[key];
  if (!meta) return undefined;
  const v = config[meta.settingKey];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function rule(key: string, config: Thresholds | undefined): string | null {
  const v = getThresholdValue(key, config);
  if (v === undefined) return null;
  if (v <= 0) return "Off";
  const meta = CATEGORY_BY_KEY[key];
  if (meta?.unit === "MB") return `Over ${formatBytes(v * 1024 * 1024)}`;
  return `After ${v} ${v === 1 ? "day" : "days"}`;
}

export function isCategoryAutoCleanEnabled(key: string, config: Thresholds | undefined): boolean {
  const v = getThresholdValue(key, config);
  if (v === undefined) {
    return !CATEGORY_BY_KEY[key]?.defaultOff;
  }
  return v > 0;
}

export function explainEntryReason(entry: Entry): string {
  const detail = (entry.detail ?? "").trim();
  if (entry.action === "would-remove") {
    return detail ? `Ready to clean — ${lowercaseFirst(detail)}` : "Ready to clean";
  }
  if (entry.action === "removed") {
    return detail ? `Cleaned — ${lowercaseFirst(detail)}` : "Cleaned";
  }
  if (entry.action === "failed") {
    return detail ? `Could not clean — ${lowercaseFirst(detail)}` : "Could not clean";
  }

  // action === "kept": always frame clearly as "Kept because..."
  if (detail) {
    if (/^kept because\b/i.test(detail)) return detail;
    if (/^kept[:\s—-]+/i.test(detail)) {
      return `Kept because ${lowercaseFirst(detail.replace(/^kept[:\s—-]+/i, ""))}`;
    }
    const reasonPrefix = mapKeptDetail(entry.reason, detail);
    if (reasonPrefix) return reasonPrefix;
  }

  const fallback: Record<string, string> = {
    disabled: "Kept because automatic cleanup is turned off for this category",
    too_recent: "Kept because it was used recently",
    agent_live: "Kept because an active session or process is using it",
    agent_exists: "Kept because its session or workspace still exists",
    unsaved_work: "Kept because it has uncommitted or unsaved work",
    not_merged: "Kept because it has commits not merged into the base branch",
    unpushed: "Kept because it has commits not pushed to a remote",
    unknown_state: "Kept because its safety state could not be verified",
    symlink: "Kept because symbolic links are never removed",
    other_device: "Kept because it lives on a different filesystem",
    walk_incomplete: "Kept because the folder was too large to verify in one pass",
    lock_file: "Kept because a lock file indicates it may be in use",
    protected_path: "Kept because this location is protected",
    checked_out: "Kept because this branch is currently checked out",
    in_use: "Kept because a running process has files open here",
    under_cap: "Kept because it is under the size threshold",
    unverifiable: "Kept because its history could not be verified against a branch",
    newest_kept: "Kept because the newest generation is always preserved",
    deferred: "Kept for now because the run hit its time limit",
  };
  return fallback[entry.reason] ?? "Kept for safety";
}

function mapKeptDetail(reason: string, detail: string): string {
  const lower = lowercaseFirst(detail);
  switch (reason) {
    case "unsaved_work":
    case "not_merged":
    case "unpushed":
      if (/^has unsaved work:\s*/i.test(detail)) {
        return `Kept because it ${lower}`;
      }
      return `Kept because ${lower}`;
    case "too_recent":
      if (/^(used|active|changed|last commit)\b/i.test(detail)) {
        return `Kept because it was ${lower}`;
      }
      return `Kept because ${lower}`;
    case "agent_live":
    case "in_use":
    case "agent_exists":
      return `Kept because ${lower}`;
    case "newest_kept":
      return "Kept because the newest version of its kind is always preserved";
    case "under_cap":
      return `Kept because ${lower}`;
    case "deferred":
      return "Kept for now because the run reached its time limit";
    default:
      return `Kept because ${lower}`;
  }
}

function lowercaseFirst(s: string): string {
  if (!s) return s;
  // Preserve leading acronyms/paths/tokens like "Git", "Cargo", "Gradle", "node_modules", ".floq"
  if (/^(Git|Gradle|Cargo|Artifacts|Floq|npm|npx|pip|node_modules|\.|\/|~)/.test(s)) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

export function explainError(raw: string): { summary: string; detail?: string } {
  const text = (raw ?? "").trim();
  if (!text) return { summary: "Something went wrong during the last run. Try again." };
  if (/home_asleep|asleep or locked/i.test(text)) {
    return { summary: "Your workspace is asleep or locked. Wake it up, then retry." };
  }
  if (/already_running|already running/i.test(text)) {
    return { summary: "A scan or cleanup is already in progress. Wait a moment or cancel it first." };
  }
  if (/not responding|timed out|timeout/i.test(text)) {
    return {
      summary: "The scan timed out because the filesystem or git took too long to respond. Try analyzing again.",
      detail: text,
    };
  }
  if (/EACCES|permission denied/i.test(text)) {
    return {
      summary: "Some folders could not be read due to file permissions.",
      detail: text,
    };
  }
  return { summary: text };
}

export interface DiskSummary {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
  freePercent: number;
  level: "ok" | "warning" | "critical";
}

export function computeDiskSummary(state: StorageSenseState): DiskSummary | null {
  if (state.disk && state.disk.totalBytes > 0) {
    const totalBytes = state.disk.totalBytes;
    const freeBytes = Math.max(0, Math.min(totalBytes, state.disk.freeBytes));
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPercent = Math.round((usedBytes / totalBytes) * 1000) / 10;
    const freePercent = state.freePercent !== null ? Math.round(state.freePercent * 10) / 10 : Math.round((100 - usedPercent) * 10) / 10;
    const level: DiskSummary["level"] =
      state.lowSpace || usedPercent >= 90 ? "critical" : usedPercent >= 80 ? "warning" : "ok";
    return { totalBytes, freeBytes, usedBytes, usedPercent, freePercent, level };
  }
  if (state.freePercent !== null) {
    const freePercent = Math.round(state.freePercent * 10) / 10;
    const usedPercent = Math.round((100 - freePercent) * 10) / 10;
    const level: DiskSummary["level"] =
      state.lowSpace || usedPercent >= 90 ? "critical" : usedPercent >= 80 ? "warning" : "ok";
    return { totalBytes: 0, freeBytes: 0, usedBytes: 0, usedPercent, freePercent, level };
  }
  return null;
}

export interface CategoryRowModel {
  key: CategoryId;
  label: string;
  description: string;
  reclaimableBytes: number;
  reclaimableCount: number;
  keptCount: number;
  attentionCount: number;
  truncated: boolean;
  autoCleanEnabled: boolean;
  /** True when the user can include this category in a real cleanup right now (enabled in settings and has reclaimable items). */
  canCleanNow: boolean;
  /** True when preview found items for a category whose auto-clean switch is currently off (e.g. idleCheckout by default). */
  previewOnly: boolean;
  ruleText: string | null;
  progress?: CategoryProgress;
  entries: Entry[];
}

/** The biggest reclaimable categories first, for the compact popover summary. */
export function topReclaimable(rows: CategoryRowModel[], limit = 3): { top: CategoryRowModel[]; more: number } {
  const withBytes = rows.filter((r) => r.reclaimableBytes > 0).sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return { top: withBytes.slice(0, limit), more: Math.max(0, withBytes.length - limit) };
}

/** One short status sentence for the compact popover. */
export function compactStatusLine(input: {
  awake: boolean;
  lowSpace: boolean;
  lowSpaceUnfixable: boolean;
  hasAnalysis: boolean;
  selectedBytes: number;
  previewOnlyBytes: number;
}): string {
  const low = input.lowSpace ? "Low on space. " : "";
  if (!input.awake) return "Workspace is asleep. Showing cached data.";
  if (input.lowSpaceUnfixable) return "Low on space, and nothing of yours is safe to remove.";
  if (input.selectedBytes > 0) return `${low}${formatBytes(input.selectedBytes)} can be freed.`;
  if (input.hasAnalysis) {
    if (input.previewOnlyBytes > 0) return `${low}${formatBytes(input.previewOnlyBytes)} found, preview only.`;
    return `${low}Nothing to clean right now.`;
  }
  return `${low}Analyze to see what can be freed.`;
}

export function sortEntriesLargestFirst(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const bytesA = typeof a.bytes === "number" && Number.isFinite(a.bytes) ? a.bytes : -1;
    const bytesB = typeof b.bytes === "number" && Number.isFinite(b.bytes) ? b.bytes : -1;
    if (bytesB !== bytesA) return bytesB - bytesA;
    const rank = (e: Entry) => (e.action === "would-remove" ? 0 : e.attention ? 1 : e.action === "failed" ? 2 : 3);
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    return a.label.localeCompare(b.label);
  });
}

export function buildCategoryRows(
  state: StorageSenseState,
  progressMap?: Record<string, CategoryProgress> | null,
): CategoryRowModel[] {
  const analysis = state.analysis?.report ?? null;
  const entriesByCat = new Map<string, Entry[]>();
  if (analysis?.entries) {
    for (const entry of analysis.entries) {
      const list = entriesByCat.get(entry.category) ?? [];
      list.push(entry);
      entriesByCat.set(entry.category, list);
    }
  }

  const rows: CategoryRowModel[] = CATEGORY_LIST.map((meta) => {
    const rawEntries = entriesByCat.get(meta.key) ?? [];
    const sortedEntries = sortEntriesLargestFirst(rawEntries);
    const summary = analysis?.byCategory?.[meta.key];

    let fallbackReclaimBytes = 0;
    let fallbackReclaimCount = 0;
    let keptCount = 0;
    let attentionCount = 0;
    for (const e of sortedEntries) {
      if (e.action === "would-remove" || e.action === "removed") {
        fallbackReclaimCount++;
        fallbackReclaimBytes += e.bytes ?? 0;
      } else if (e.action === "kept") {
        keptCount++;
      }
      if (e.attention) attentionCount++;
    }

    const reclaimableCount = summary ? summary.count : fallbackReclaimCount;
    const reclaimableBytes = summary ? summary.bytes : fallbackReclaimBytes;
    const truncated = Boolean(summary?.truncated);
    const autoCleanEnabled = isCategoryAutoCleanEnabled(meta.key, state.config);
    const canCleanNow = autoCleanEnabled && reclaimableCount > 0;
    const previewOnly = !autoCleanEnabled && reclaimableCount > 0;

    return {
      key: meta.key,
      label: meta.label,
      description: meta.description,
      reclaimableBytes,
      reclaimableCount,
      keptCount,
      attentionCount,
      truncated,
      autoCleanEnabled,
      canCleanNow,
      previewOnly,
      ruleText: rule(meta.key, state.config),
      progress: progressMap?.[meta.key],
      entries: sortedEntries,
    };
  });

  // Sort: largest reclaimable first, then categories with kept/preview items, then empty enabled, then empty off
  return rows.sort((a, b) => {
    if (b.reclaimableBytes !== a.reclaimableBytes) return b.reclaimableBytes - a.reclaimableBytes;
    if (b.reclaimableCount !== a.reclaimableCount) return b.reclaimableCount - a.reclaimableCount;
    if (b.entries.length !== a.entries.length) return b.entries.length - a.entries.length;
    if (a.autoCleanEnabled !== b.autoCleanEnabled) return a.autoCleanEnabled ? -1 : 1;
    return 0;
  });
}

export interface VirtualRange {
  start: number;
  end: number;
  offsetTop: number;
  totalHeight: number;
}

export function computeVirtualRange(input: {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  overscan?: number;
}): VirtualRange {
  const totalCount = Math.max(0, Math.floor(input.totalCount));
  const rowHeight = Math.max(1, input.rowHeight);
  const overscan = Math.max(0, input.overscan ?? 4);
  const totalHeight = totalCount * rowHeight;
  if (totalCount === 0) {
    return { start: 0, end: 0, offsetTop: 0, totalHeight: 0 };
  }
  const scrollTop = Math.max(0, input.scrollTop);
  const viewportHeight = Math.max(rowHeight, input.viewportHeight);
  const rawStart = Math.floor(scrollTop / rowHeight);
  const visibleCount = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, rawStart - overscan);
  const end = Math.min(totalCount, rawStart + visibleCount + overscan);
  return {
    start,
    end,
    offsetTop: start * rowHeight,
    totalHeight,
  };
}

export function partitionCategoryRows(
  rows: CategoryRowModel[],
  hasAnalysis: boolean,
): { active: CategoryRowModel[]; empty: CategoryRowModel[] } {
  if (!hasAnalysis) {
    return { active: rows, empty: [] };
  }
  const active: CategoryRowModel[] = [];
  const empty: CategoryRowModel[] = [];
  for (const row of rows) {
    if (row.reclaimableCount > 0 || row.reclaimableBytes > 0 || row.entries.length > 0) {
      active.push(row);
    } else {
      empty.push(row);
    }
  }
  return { active, empty };
}

export interface FullStatusMessage {
  tone: "critical" | "warning" | "error" | "muted" | "normal";
  text: string;
  isError?: boolean;
}

export function fullViewStatusLine(input: {
  awake: boolean;
  lowSpace: boolean;
  lowSpaceUnfixable: boolean;
  hasAnalysis: boolean;
  selectedBytes: number;
  selectedCategories: number;
  previewOnlyBytes: number;
  lastError: { at: string; trigger: string; message: string } | null;
  now?: number;
}): FullStatusMessage {
  if (input.lastError) {
    const explained = explainError(input.lastError.message);
    const when = formatRelativeTime(Date.parse(input.lastError.at), input.now);
    return {
      tone: "error",
      isError: true,
      text: `${triggerLabel(input.lastError.trigger)} failed (${when}): ${explained.summary}`,
    };
  }
  if (!input.awake) {
    return {
      tone: "muted",
      text: "Your workspace is asleep or locked. Showing cached results until it wakes up.",
    };
  }
  if (input.lowSpaceUnfixable) {
    return {
      tone: "critical",
      text: "Disk space is low, and nothing of yours is safe to remove. Space is held by protected folders (Projects, Artifacts) or other users sharing this disk.",
    };
  }
  if (input.lowSpace) {
    if (input.selectedBytes > 0) {
      return {
        tone: "critical",
        text: `Disk space is low — ${formatBytes(input.selectedBytes)} can be freed safely below.`,
      };
    }
    if (input.previewOnlyBytes > 0) {
      return {
        tone: "critical",
        text: `Disk space is low — ${formatBytes(input.previewOnlyBytes)} found in preview-only categories. Enable auto-clean on a category to include it.`,
      };
    }
    return {
      tone: "critical",
      text: "Disk space is low. Run Analyze to see what unused agent data can be freed.",
    };
  }
  if (input.selectedBytes > 0) {
    const catCount = input.selectedCategories;
    return {
      tone: "normal",
      text: `${formatBytes(input.selectedBytes)} ready to clean across ${catCount} ${catCount === 1 ? "category" : "categories"}.`,
    };
  }
  if (input.hasAnalysis) {
    if (input.previewOnlyBytes > 0) {
      return {
        tone: "muted",
        text: `Nothing auto-cleanable right now — ${formatBytes(input.previewOnlyBytes)} found in preview-only categories.`,
      };
    }
    return {
      tone: "muted",
      text: "Nothing to clean right now.",
    };
  }
  return {
    tone: "muted",
    text: "Run Analyze to find safe-to-remove agent leftovers.",
  };
}

export function formatLastRunLine(state: StorageSenseState, now = Date.now()): string | null {
  const lastReport = state.report;
  const lastHistory = state.history.find((h) => !h.dryRun) ?? state.history[0] ?? null;
  if (lastReport) {
    const freed =
      lastReport.freedBytes > 0 ? `freed ${formatBytes(lastReport.freedBytes)}` : "nothing needed removing";
    const statusNote = lastReport.cancelled
      ? "cancelled"
      : lastReport.partial
        ? "partial"
        : lastReport.counts.failed > 0
          ? `${lastReport.counts.failed} failed`
          : freed;
    return `Last run ${formatRelativeTime(Date.parse(lastReport.at), now)} (${statusNote})`;
  }
  if (lastHistory) {
    if (lastHistory.status === "error") {
      if (state.lastError) return null;
      return `Last run failed ${formatRelativeTime(Date.parse(lastHistory.at), now)}`;
    }
    if (lastHistory.cancelled) {
      return `Last run cancelled ${formatRelativeTime(Date.parse(lastHistory.at), now)}`;
    }
    if (lastHistory.status === "partial") {
      return `Last run ${formatRelativeTime(Date.parse(lastHistory.at), now)} (partial)`;
    }
    const freed =
      lastHistory.freedBytes > 0 ? `freed ${formatBytes(lastHistory.freedBytes)}` : "nothing removed";
    return `Last run ${formatRelativeTime(Date.parse(lastHistory.at), now)} (${freed})`;
  }
  if (state.lastError) return null;
  return "No cleanup has run yet";
}

export interface ThrottledFn<T extends (...args: never[]) => void> {
  (...args: Parameters<T>): void;
  cancel: () => void;
  flush: () => void;
}

/**
 * Leading + trailing throttle (default 250ms = max 4 updates/sec) for high-frequency progress events.
 */
export function createThrottle<T extends (...args: never[]) => void>(
  fn: T,
  intervalMs = 250,
  nowFn: () => number = () => Date.now(),
): ThrottledFn<T> {
  let lastRunAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: Parameters<T> | null = null;

  const invoke = (args: Parameters<T>) => {
    lastRunAt = nowFn();
    fn(...args);
  };

  const throttled = ((...args: Parameters<T>) => {
    const elapsed = nowFn() - lastRunAt;
    if (elapsed >= intervalMs) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pendingArgs = null;
      invoke(args);
      return;
    }
    pendingArgs = args;
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        if (pendingArgs) {
          const next = pendingArgs;
          pendingArgs = null;
          invoke(next);
        }
      }, Math.max(0, intervalMs - elapsed));
    }
  }) as ThrottledFn<T>;

  throttled.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingArgs = null;
  };

  throttled.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingArgs) {
      const next = pendingArgs;
      pendingArgs = null;
      invoke(next);
    }
  };

  return throttled;
}

export function triggerLabel(trigger: string): string {
  switch (trigger) {
    case "schedule":
      return "Daily run";
    case "low-space":
      return "Low-space run";
    case "manual":
      return "Manual";
    default:
      return trigger || "Run";
  }
}
