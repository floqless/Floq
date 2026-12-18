// Pure grouping for system notices in the Inbox: repeats of the same notice collapse into one thread.
// Dependency-free so Node unit tests can import it (`node --experimental-strip-types --test e2e/notice-groups.unit.mts`).

export type NoticeLevel = "info" | "success" | "warning" | "error";

export interface NoticeLike {
  id: string;
  kind: string;
  title: string;
  createdAt: string;
  read: boolean;
  level: NoticeLevel | null;
  category: string | null;
  sessionId: string | null;
  projectId: string | null;
  /** An explicit grouping key the runtime may provide (plugin tag). */
  tag?: string | null;
}

export interface NoticeThread<T extends NoticeLike = NoticeLike> {
  rowId: string;
  key: string;
  /** Oldest first, so the thread reads top to bottom like a chat. */
  items: T[];
  latest: T;
  count: number;
  unread: number;
  /** Level of the newest notice: "Disk almost full" after "Disk filling up" shows as an error. */
  level: NoticeLevel;
  lastAt: string;
}

export const NOTICE_ROW_PREFIX = "notice:";
export const isNoticeRowId = (id: string): boolean => id.startsWith(NOTICE_ROW_PREFIX);

const LEVELS: readonly NoticeLevel[] = ["info", "success", "warning", "error"];
/** Unknown or missing levels read as info. */
export const noticeLevel = (level: string | null | undefined): NoticeLevel => (LEVELS as readonly string[]).includes(level ?? "") ? (level as NoticeLevel) : "info";

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/**
 * The title family: the first word of the title with numbers, percentages and punctuation removed.
 * "Disk filling up 89.7%" and "Disk almost full" share the family "disk"; "Build failed" does not join "Disk almost full".
 */
export function noticeFamily(title: string): string {
  const words = fold(title).replace(/[0-9]+([.,][0-9]+)?\s*%?/g, " ").replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return words[0] ?? "";
}

/** Same explicit tag wins; otherwise category + session + project + title family. Agent messages, decisions and approvals never group here. */
export function noticeGroupKey(item: NoticeLike): string | null {
  if (item.kind !== "notification") return null;
  if (item.tag) return "tag:" + item.tag;
  const family = noticeFamily(item.title);
  if (!family) return null;
  return ["cat:" + (item.category ?? "custom"), "s:" + (item.sessionId ?? ""), "p:" + (item.projectId ?? ""), "f:" + family].join("|");
}

const time = (iso: string) => { const n = Date.parse(iso); return Number.isFinite(n) ? n : 0; };

/** Splits items into threads (notifications) and the rest. Threads are newest first; a one-notice thread is a normal row. */
export function groupNotices<T extends NoticeLike>(items: readonly T[]): { threads: NoticeThread<T>[]; rest: T[] } {
  const groups = new Map<string, T[]>();
  const rest: T[] = [];
  for (const item of items) {
    const key = noticeGroupKey(item);
    if (key === null) { rest.push(item); continue; }
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const threads = [...groups].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => time(a.createdAt) - time(b.createdAt) || a.id.localeCompare(b.id));
    const latest = sorted[sorted.length - 1]!;
    // A lone notice keeps its own item id as the row id; a repeat joins a thread whose id derives from the key.
    return { rowId: sorted.length === 1 ? latest.id : NOTICE_ROW_PREFIX + key, key, items: sorted, latest, count: sorted.length, unread: sorted.filter((x) => !x.read).length, level: noticeLevel(latest.level), lastAt: latest.createdAt };
  }).sort((a, b) => time(b.lastAt) - time(a.lastAt) || a.rowId.localeCompare(b.rowId));
  return { threads, rest };
}

/** Finds the thread behind a row id (a thread id, or the id of any notification in it) among the current items. */
export function findNoticeThread<T extends NoticeLike>(items: readonly T[], rowId: string): NoticeThread<T> | null {
  return groupNotices(items).threads.find((t) => t.rowId === rowId || t.items.some((x) => x.id === rowId)) ?? null;
}

/** True when the row id opens a notice thread: a thread id, or a notification that is part of one. */
export function isNoticeRow(items: readonly NoticeLike[], rowId: string): boolean {
  return isNoticeRowId(rowId) || items.some((x) => x.id === rowId && noticeGroupKey(x) !== null);
}

/** Day separators for a thread (oldest first). */
export function splitByDay<T extends { createdAt: string }>(items: readonly T[]): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const d = new Date(item.createdAt);
    const day = Number.isNaN(d.getTime()) ? item.createdAt : d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(item); else out.push({ day, items: [item] });
  }
  return out;
}
