// Pure list, filter and unread helpers of the Inbox.
// Dependency-free so Node unit tests (`node --experimental-strip-types --test e2e/inbox.unit.mts`) can import it directly.

import { agentPreviewText } from "./agent-text.ts";
import { groupNotices, isNoticeRowId, type NoticeThread } from "./notice-groups.ts";

export type InboxItemKind = "agent-message" | "decision" | "approval" | "notification";
export type InboxItemLevel = "info" | "success" | "warning" | "error";

export interface InboxItem {
  id: string;
  kind: InboxItemKind;
  title: string;
  body: string | null;
  createdAt: string;
  read: boolean;
  pending: boolean;
  sessionId: string | null;
  sessionTitle: string | null;
  /** Agent provider, also for agents no longer on the canvas (older runtimes omit it). */
  provider?: "claude" | "codex" | "opencode" | "antigravity" | "acp" | "shell" | null;
  projectId: string | null;
  level: InboxItemLevel | null;
  category: string | null;
  refId: string;
  /** How a decision or approval ended, or "pending" (older runtimes omit it). */
  status?: string;
  /** An explicit grouping key for repeated notices (plugin tag), when the runtime provides one. */
  tag?: string | null;
}

export type InboxFilter = "needs-you" | "all";
export const INBOX_FILTERS: ReadonlyArray<{ id: InboxFilter; label: string }> = [
  { id: "needs-you", label: "Needs you" },
  { id: "all", label: "All" },
];

/** One conversation with an agent: its messages and the requests that still wait. */
export interface AgentThread {
  rowId: string;
  sessionId: string;
  title: string;
  provider: InboxItem["provider"];
  projectId: string | null;
  lastAt: string;
  preview: string;
  unread: number;
  needsYou: boolean;
  /** Oldest first. */
  items: InboxItem[];
}

export type InboxRow =
  | { type: "agent"; rowId: string; sortAt: string; unread: number; agent: AgentThread }
  | { type: "item"; rowId: string; sortAt: string; unread: number; item: InboxItem }
  | { type: "notice"; rowId: string; sortAt: string; unread: number; thread: NoticeThread<InboxItem> };

const isRequest = (item: Pick<InboxItem, "kind">) => item.kind === "decision" || item.kind === "approval";
const agentPreview = (item: InboxItem) => (item.body ? agentPreviewText(item.body) : "") || item.title.slice(0, 200);
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Every word of the query is somewhere in the texts. Case and accents do not matter. */
function matches(query: string, texts: readonly (string | null | undefined)[]): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  const hay = fold(texts.map((t) => t ?? "").join("\n"));
  return q.split(/\s+/).every((part) => hay.includes(part));
}

export function compareTimeDesc(aIso: string, bIso: string): number {
  const aMs = Date.parse(aIso);
  const bMs = Date.parse(bIso);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) return bMs - aMs;
  return aIso === bIso ? 0 : bIso.localeCompare(aIso);
}

export const AGENT_ROW_PREFIX = "agent:";
export const agentRowId = (sessionId: string) => AGENT_ROW_PREFIX + sessionId;
/** The session of an agent row id, or null for any other row. */
export const agentOfRow = (rowId: string | null): string | null => (rowId?.startsWith(AGENT_ROW_PREFIX) ? rowId.slice(AGENT_ROW_PREFIX.length) : null);

/** Groups reports and pending requests into one conversation per session. Closed requests do not create rows. */
export function groupAgentItems(items: readonly InboxItem[]): AgentThread[] {
  const groups = new Map<string, InboxItem[]>();
  for (const item of items) {
    if (!item.sessionId || (item.kind !== "agent-message" && !(isRequest(item) && item.pending))) continue;
    const group = groups.get(item.sessionId);
    if (group) group.push(item); else groups.set(item.sessionId, [item]);
  }
  return [...groups].map(([sessionId, entries]) => {
    const sorted = [...entries].sort((a, b) => compareTimeDesc(b.createdAt, a.createdAt) || a.id.localeCompare(b.id));
    const latest = sorted[sorted.length - 1]!;
    const named = entries.find((entry) => entry.kind === "agent-message") ?? entries[0]!;
    return {
      rowId: agentRowId(sessionId),
      sessionId,
      title: named.sessionTitle || named.title || "Agent",
      provider: named.provider ?? null,
      projectId: named.projectId,
      lastAt: latest.createdAt,
      preview: agentPreview(latest),
      unread: entries.filter((entry) => !entry.read).length,
      needsYou: entries.some((entry) => isRequest(entry) && entry.pending),
      items: sorted,
    };
  }).sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || compareTimeDesc(a.lastAt, b.lastAt) || a.rowId.localeCompare(b.rowId));
}

const waits = (row: InboxRow) => (row.type === "agent" ? row.agent.needsYou : row.type === "item" && isRequest(row.item));

/** The request of a row that waits the longest, to answer it on its own. */
export const waitingRequest = (items: readonly InboxItem[], sessionId: string): InboxItem | null =>
  items.filter((x) => x.sessionId === sessionId && isRequest(x) && x.pending).sort((a, b) => compareTimeDesc(b.createdAt, a.createdAt))[0] ?? null;

/** The rows of the list: agents, requests without an agent, and notices. What waits for the user is on top, then newest first. */
export function inboxRows(items: readonly InboxItem[], filter: InboxFilter, query = ""): InboxRow[] {
  const rows: InboxRow[] = [];
  for (const agent of groupAgentItems(items)) {
    if (!matches(query, [agent.title, ...agent.items.flatMap((x) => [x.title, x.body])])) continue;
    rows.push({ type: "agent", rowId: agent.rowId, sortAt: agent.lastAt, unread: agent.unread, agent });
  }
  const alone = items.filter((item) => item.kind === "notification" || (!item.sessionId && (item.kind === "agent-message" || item.pending)));
  const { threads, rest } = groupNotices(alone.filter((item) => matches(query, [item.title, item.body, item.sessionTitle, item.category])));
  for (const thread of threads) rows.push({ type: "notice", rowId: thread.rowId, sortAt: thread.lastAt, unread: thread.unread, thread });
  for (const item of rest) rows.push({ type: "item", rowId: item.id, sortAt: item.createdAt, unread: item.read ? 0 : 1, item });
  return rows
    .filter((row) => filter === "all" || waits(row))
    .sort((a, b) => Number(waits(b)) - Number(waits(a)) || compareTimeDesc(a.sortAt, b.sortAt) || b.rowId.localeCompare(a.rowId));
}

/** Agents that match the search and have no row yet, so a conversation can start from the search. */
export function searchAgents<T extends { id: string; title: string }>(agents: readonly T[], rows: readonly InboxRow[], query: string): T[] {
  if (!query.trim()) return [];
  const listed = new Set(rows.map((row) => row.rowId));
  return agents
    .filter((agent) => !listed.has(agentRowId(agent.id)) && matches(query, [agent.title]))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
}

/** Unread items behind a row id. The id of one notice in a thread stands for the whole thread. */
export function unreadIdsOf(items: readonly InboxItem[], rowId: string): string[] {
  const sessionId = agentOfRow(rowId);
  const own = sessionId
    ? items.filter((x) => x.sessionId === sessionId && x.kind !== "notification")
    : groupNotices(items).threads.find((t) => t.rowId === rowId || t.items.some((x) => x.id === rowId))?.items ?? (isNoticeRowId(rowId) ? [] : items.filter((x) => x.id === rowId));
  return own.filter((x) => !x.read).map((x) => x.id);
}

/** A request that ended never waits again: what was read before the answer was stored must not bring its buttons back. */
export function keepEnded(known: readonly InboxItem[], incoming: InboxItem): InboxItem {
  if (!incoming.pending) return incoming;
  const ended = known.find((x) => x.id === incoming.id && !x.pending);
  return ended ? { ...incoming, pending: false, read: incoming.read || ended.read, status: ended.status } : incoming;
}

export function upsertInboxItem(items: readonly InboxItem[], incoming: InboxItem, limit = 200): InboxItem[] {
  return [keepEnded(items, incoming), ...items.filter((x) => x.id !== incoming.id)]
    .sort((a, b) => compareTimeDesc(a.createdAt, b.createdAt) || b.id.localeCompare(a.id))
    .slice(0, limit);
}

export function markItemsRead(items: readonly InboxItem[], ids: readonly string[] | "all"): InboxItem[] {
  if (ids === "all") return items.map((item) => (item.read ? item : { ...item, read: true }));
  const set = new Set(ids);
  return items.map((item) => (set.has(item.id) && !item.read ? { ...item, read: true } : item));
}

/** Unread items for the badge. A request that is already closed does not count. */
export function countUnread(items: readonly (Pick<InboxItem, "read"> & Partial<Pick<InboxItem, "kind" | "pending">>)[]): number {
  return items.reduce((n, item) => n + (item.read || ((item.kind === "decision" || item.kind === "approval") && item.pending === false) ? 0 : 1), 0);
}
