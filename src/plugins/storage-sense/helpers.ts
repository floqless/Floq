// Pure helpers for Storage Sense: what the engine reports, grouped and worded for people.
// Dependency-free so unit tests can import it directly under `node --experimental-strip-types --test`.

export type CategoryId =
  | "worktree" | "branch" | "scratchpad" | "attachment" | "tmp" | "build" | "history" | "checkpoint"
  | "pkgcache" | "orphan" | "sibling" | "gradle" | "idleCheckout" | "agentCache" | "removedHomes";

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

export interface Report {
  at: string;
  dryRun: boolean;
  trigger: string;
  partial: boolean;
  cancelled?: boolean;
  freedBytes: number;
  byCategory?: Record<string, { count: number; bytes: number; truncated?: boolean }>;
  counts: { removed: number; kept: number; failed: number; attention: number };
  entries: Entry[];
}

export interface UsageItem { key: string; label: string; bytes: number; protected: boolean; partial?: boolean }
export interface FolderEntry { label: string; path: string; bytes: number; root: "home" | "tmp" }

export interface HistoryItem {
  at: string;
  trigger: string;
  dryRun: boolean;
  status: "ok" | "partial" | "failed" | "error" | "cancelled";
  removed: number;
  failed: number;
  freedBytes: number;
  error?: string;
}

export type Mode = "off" | "report" | "clean";
export type SettingKey =
  | "worktreeDays" | "branchDays" | "scratchpadDays" | "buildDays" | "attachmentDays" | "tmpDays" | "historyDays" | "checkpointDays"
  | "cacheMaxMB" | "orphanDays" | "siblingDays" | "gradleDays" | "idleCheckoutDays" | "agentCacheDays" | "removedHomesDays";
export type Limits = Partial<Record<SettingKey | "lowSpacePercent", number>>;

export interface StorageSenseState {
  mode: Mode;
  awake: boolean;
  freePercent: number | null;
  disk: { totalBytes: number; freeBytes: number } | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  report: Report | null;
  analysis: { at: string; report: Report } | null;
  usage: { at: number; items: UsageItem[]; totalBytes: number; pending?: string[] } | null;
  config?: Limits;
  folders?: { at: number; entries: FolderEntry[]; partial: boolean; unreadable: number } | null;
  history: HistoryItem[];
  lastError: { at: string; trigger: string; message: string } | null;
  activity: { kind: "clean" | "preview" | "scan"; trigger: string; startedAt: number } | null;
  lowSpace: boolean;
  lowSpaceUnfixable?: boolean;
}

export interface ProgressEvent {
  running?: boolean;
  phase?: "usage" | "analyze" | "clean" | "idle";
  categoriesDone?: number;
  categoriesTotal?: number;
  freedBytes?: number;
  startedAt?: number;
}

export type GroupId = "work" | "temp" | "build" | "leftovers" | "packages" | "dependencies" | "conversations" | "uploads";

export interface Group {
  id: GroupId;
  label: string;
  /** What it is, in the clean up list. */
  description: string;
  /** "leftover": ticked from the start. "choice": the user's own content, or slow to get back: ticked only by the user. */
  kind: "leftover" | "choice";
  /** The engine's categories in this group, with their setting and the recommended limit. */
  parts: { category: CategoryId; setting: SettingKey; recommended: number }[];
  unit: "days" | "MB";
  /** Off for automatic cleanups until the user turns it on. */
  offByDefault?: boolean;
}

/** The engine works with 15 categories; people decide about these eight. */
export const GROUPS: readonly Group[] = [
  {
    id: "work", label: "Finished agent work", kind: "leftover", unit: "days",
    description: "Working copies and branches of agents that are done. Only when everything is saved in git.",
    parts: [
      { category: "worktree", setting: "worktreeDays", recommended: 30 },
      { category: "sibling", setting: "siblingDays", recommended: 7 },
      { category: "orphan", setting: "orphanDays", recommended: 14 },
      { category: "branch", setting: "branchDays", recommended: 30 },
    ],
  },
  {
    id: "build", label: "Build output", kind: "leftover", unit: "days",
    description: "Compiled files that the next build makes again.",
    parts: [
      { category: "build", setting: "buildDays", recommended: 14 },
      { category: "gradle", setting: "gradleDays", recommended: 30 },
    ],
  },
  {
    id: "temp", label: "Temporary files", kind: "leftover", unit: "days",
    description: "Files agents wrote while working and no longer use.",
    parts: [
      { category: "tmp", setting: "tmpDays", recommended: 3 },
      { category: "scratchpad", setting: "scratchpadDays", recommended: 7 },
    ],
  },
  {
    id: "leftovers", label: "Data of removed agents", kind: "leftover", unit: "days",
    description: "Settings, caches and old restore points that no agent needs any more.",
    parts: [
      { category: "agentCache", setting: "agentCacheDays", recommended: 3 },
      { category: "checkpoint", setting: "checkpointDays", recommended: 30 },
      { category: "removedHomes", setting: "removedHomesDays", recommended: 30 },
    ],
  },
  {
    id: "packages", label: "Downloaded packages", kind: "choice", unit: "MB",
    description: "npm and pip downloads. The next install fetches them again and takes longer.",
    parts: [{ category: "pkgcache", setting: "cacheMaxMB", recommended: 2048 }],
  },
  {
    id: "dependencies", label: "Dependencies in unused working copies", kind: "choice", unit: "days", offByDefault: true,
    description: "node_modules and similar folders. You need to install again before using that copy.",
    parts: [{ category: "idleCheckout", setting: "idleCheckoutDays", recommended: 7 }],
  },
  {
    id: "conversations", label: "Old conversations", kind: "choice", unit: "days", offByDefault: true,
    description: "What was said with agents that stopped long ago. You cannot open or continue them afterwards.",
    parts: [{ category: "history", setting: "historyDays", recommended: 60 }],
  },
  {
    id: "uploads", label: "Old uploads", kind: "choice", unit: "days", offByDefault: true,
    description: "Files you attached to messages long ago.",
    parts: [{ category: "attachment", setting: "attachmentDays", recommended: 60 }],
  },
];

export const ACTIVITY_MAX_MS = 15 * 60_000;
export const ANALYSIS_MAX_AGE_MS = 30 * 60_000;

/** Whether opening the panel should start a check: there is none yet, or it is old. */
export function needsCheck(state: Pick<StorageSenseState, "analysis" | "awake" | "activity">, now = Date.now()): boolean {
  if (!state.awake || state.activity) return false;
  const at = state.analysis ? Date.parse(state.analysis.at) : NaN;
  return !Number.isFinite(at) || now - at >= ANALYSIS_MAX_AGE_MS;
}

export function formatBytes(n?: number | null): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  if (Math.round(v) >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")} ${units[i]}`;
}

export function formatAgo(ms: number, now = Date.now()): string {
  if (!Number.isFinite(ms)) return "";
  const min = Math.max(0, Math.round((now - ms) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export interface GroupRow {
  group: Group;
  bytes: number;
  count: number;
  /** A size in it is only a lower bound. */
  approx: boolean;
  /** What can go, largest first. */
  items: Entry[];
}

const bySize = (a: Entry, b: Entry): number => (b.bytes ?? 0) - (a.bytes ?? 0) || a.label.localeCompare(b.label);

/** The groups that have something to remove, largest first within "leftover" and "choice". */
export function groupRows(report: Report | null | undefined): GroupRow[] {
  if (!report) return [];
  const rows = GROUPS.map((group): GroupRow => {
    const items = report.entries.filter((e) => e.action === "would-remove" && group.parts.some((p) => p.category === e.category)).sort(bySize);
    let bytes = 0;
    let count = 0;
    for (const { category } of group.parts) {
      const mine = items.filter((e) => e.category === category);
      // The list may be cut short; the summary is not.
      const sum = report.byCategory?.[category];
      count += Math.max(sum?.count ?? 0, mine.length);
      bytes += Math.max(sum?.bytes ?? 0, mine.reduce((n, e) => n + (e.bytes ?? 0), 0));
    }
    return { group, bytes, count, approx: items.some((e) => e.bytesApprox), items };
  });
  return rows.filter((r) => r.count > 0).sort((a, b) => b.bytes - a.bytes);
}

/** Kept on purpose because the user may still need them: worth a look, never removed. */
export function keptForUser(report: Report | null | undefined): Entry[] {
  return (report?.entries ?? []).filter((e) => e.action === "kept" && e.attention).sort(bySize);
}

export function defaultPicks(rows: GroupRow[]): GroupId[] {
  return rows.filter((r) => r.group.kind === "leftover").map((r) => r.group.id);
}

export function categoriesOf(ids: Iterable<GroupId>): CategoryId[] {
  const wanted = new Set(ids);
  return GROUPS.filter((g) => wanted.has(g.id)).flatMap((g) => g.parts.map((p) => p.category));
}

export interface DiskView { totalBytes: number; freeBytes: number; usedPercent: number; /** Share of the disk the current selection would free. */ pickedPercent: number }

export function diskView(state: Pick<StorageSenseState, "disk">, pickedBytes: number): DiskView | null {
  const disk = state.disk;
  if (!disk || disk.totalBytes <= 0) return null;
  const free = Math.min(disk.totalBytes, Math.max(0, disk.freeBytes));
  const used = disk.totalBytes - free;
  const picked = Math.min(used, Math.max(0, pickedBytes));
  const pct = (n: number): number => Math.round((n / disk.totalBytes) * 1000) / 10;
  return { totalBytes: disk.totalBytes, freeBytes: free, usedPercent: pct(used), pickedPercent: pct(picked) };
}

/** One sentence under the disk bar. */
export function statusLine(state: StorageSenseState, rows: GroupRow[], now = Date.now()): { tone: "normal" | "attention" | "error"; text: string } {
  if (!state.awake) return { tone: "normal", text: "Your workspace is asleep. This is what the last check found." };
  if (state.lastError) return { tone: "error", text: `The last cleanup stopped ${formatAgo(Date.parse(state.lastError.at), now)}. ${explainError(state.lastError.message)}` };
  if (state.lowSpace && state.analysis && rows.length === 0) return { tone: "attention", text: "Space is low, but nothing here can be removed safely. See what uses the most space." };
  if (state.lowSpace) return { tone: "attention", text: "Space is low. Agents may stop working when the disk is full." };
  const last = lastCleanup(state.history);
  if (last) return { tone: "normal", text: last.freedBytes > 0 ? `Last cleanup ${formatAgo(Date.parse(last.at), now)} freed ${formatBytes(last.freedBytes)}.` : `Last cleanup ${formatAgo(Date.parse(last.at), now)}. Nothing needed removing.` };
  return { tone: "normal", text: state.mode === "clean" ? "Floq cleans up once a day." : "Floq does not clean up by itself." };
}

/** Real cleanups only: checks and runs that ended in an error freed nothing. */
export function lastCleanup(history: HistoryItem[]): HistoryItem | null {
  return history.find((h) => !h.dryRun && h.status !== "error") ?? null;
}

export function historyText(h: HistoryItem): string {
  if (h.status === "error") return "Stopped by an error";
  const freed = h.freedBytes > 0 ? `Freed ${formatBytes(h.freedBytes)}` : h.removed > 0 ? `Removed ${h.removed} ${h.removed === 1 ? "item" : "items"}` : "Nothing to remove";
  if (h.failed > 0) return `${freed}, ${h.failed} could not be removed`;
  return h.status === "partial" ? `${freed}, not finished` : freed;
}

export function triggerText(trigger: string): string {
  return trigger === "manual" ? "By you" : trigger === "low-space" ? "Space was low" : "Daily";
}

export function explainError(raw: string): string {
  const text = (raw ?? "").trim();
  if (/home_asleep|asleep or locked/i.test(text)) return "Your workspace is asleep. Open a project, then try again.";
  if (/already_running|already running/i.test(text)) return "A cleanup is already running.";
  if (/not responding|timed out|timeout/i.test(text)) return "The disk or git took too long to answer.";
  if (/EACCES|EPERM|permission denied/i.test(text)) return "Some files could not be read.";
  if (/ENOSPC|no space/i.test(text)) return "The disk is completely full.";
  return text || "Something went wrong.";
}

/** A path as people know it: /tmp for the persistent temp folder, ~ for the home, and long ids cut to their start. */
export function prettyPath(label: string): string {
  const short = label.replace(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "$1");
  if (short.startsWith(".floq/tmp/")) return `/tmp/${short.slice(10)}`;
  return /^(\.|workspace\/)/.test(short) ? `~/${short}` : short;
}

export type LimitChoice = "off" | "recommended" | "custom" | number;

/** What the "Automatic" tab shows for a group: off, the recommended limits, one limit for all of it, or a mix set elsewhere. */
export function limitChoice(group: Group, config: Limits | undefined): LimitChoice {
  const values = group.parts.map((p) => config?.[p.setting] ?? (group.offByDefault ? 0 : p.recommended));
  if (values.every((v) => v <= 0)) return "off";
  if (group.parts.every((p, i) => values[i] === p.recommended)) return "recommended";
  return values.every((v) => v === values[0]) ? values[0]! : "custom";
}

export function limitSettings(group: Group, choice: "off" | "recommended" | number): Partial<Record<SettingKey, number>> {
  return Object.fromEntries(group.parts.map((p) => [p.setting, choice === "off" ? 0 : choice === "recommended" ? p.recommended : choice]));
}

export function limitLabel(group: Group, value: number): string {
  return group.unit === "MB" ? `When over ${formatBytes(value * 1024 * 1024)}` : `Unused for ${value} ${value === 1 ? "day" : "days"}`;
}

/** The choices of a group's menu. A single limit names itself; several different ones are just "Recommended". */
export function limitOptions(group: Group): number[] {
  const all = group.unit === "MB" ? [512, 1024, 2048, 5120, 10240] : [1, 3, 7, 14, 30, 60, 90];
  return group.parts.length === 1 ? all.filter((v) => v !== group.parts[0]!.recommended) : all;
}
export function recommendedLabel(group: Group): string {
  return group.parts.length === 1 ? `${limitLabel(group, group.parts[0]!.recommended)}` : "Recommended";
}
