// Pure merge, sort, filter and unread helpers for the unified Inbox (WhatsApp chats + Floq items).
// Kept dependency-free so Node unit tests (`node --experimental-strip-types --test e2e/inbox.unit.mts`) can import it directly.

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
  /** An explicit grouping key for repeated notices (plugin tag), when the runtime provides one. */
  tag?: string | null;
}

export type InboxSourceFilter = "all" | "whatsapp" | "agents" | "decisions" | "notifications";
export type WhatsAppSubFilter = "all" | "unread" | "groups";

export const INBOX_SOURCES: ReadonlyArray<{ id: InboxSourceFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "agents", label: "Agents" },
  { id: "decisions", label: "Decisions" },
  { id: "notifications", label: "Notifications" },
];

export interface ChatRowLike {
  chatId: string;
  kind?: "user" | "group" | "other";
  name?: string | null;
  phone?: string | null;
  lastBody: string;
  lastSenderName?: string;
  lastAt: string;
  unread?: number;
  markedUnread?: boolean;
  pinned?: boolean;
  muted?: boolean;
  archived?: boolean;
  labels?: string[];
}

export type UnifiedInboxRow<T extends ChatRowLike = ChatRowLike> =
  | { source: "whatsapp"; rowId: string; sortAt: string; unread: number; chat: T }
  | { source: "agent"; rowId: string; sortAt: string; unread: number; agent: AgentInboxChat }
  | { source: "floq"; rowId: string; sortAt: string; unread: number; item: InboxItem }
  | { source: "notice"; rowId: string; sortAt: string; unread: number; thread: NoticeThread<InboxItem> };

export interface AgentInboxChat {
  rowId: string;
  sessionId: string;
  title: string;
  provider: InboxItem["provider"];
  projectId: string | null;
  lastAt: string;
  preview: string;
  unread: number;
  needsYou: boolean;
  items: InboxItem[];
}

export interface InboxSearchAgent {
  id: string;
  title: string;
  provider: NonNullable<InboxItem["provider"]>;
  projectId: string | null;
  state: string;
}

export interface InboxSearchContact {
  chatId: string;
  name: string | null;
  phone: string | null;
}

export interface InboxSearchGroups<TChat> {
  chats: TChat[];
  agents: InboxSearchAgent[];
  contacts: InboxSearchContact[];
}

/** Search suggestions are grouped in display order; existing inbox rows retain their established ordering. */
export function groupInboxSearchResults<TChat extends { source: string; rowId: string; chat?: { chatId: string } }>(
  chats: readonly TChat[],
  agents: readonly InboxSearchAgent[],
  contacts: readonly InboxSearchContact[],
  query: string,
  source: InboxSourceFilter,
): InboxSearchGroups<TChat> {
  const q = fold(query.trim());
  if (!q) return { chats: [], agents: [], contacts: [] };
  const parts = q.split(/\s+/);
  const matches = (value: string) => {
    const hay = fold(value);
    return parts.every((part) => hay.includes(part));
  };
  const existingAgentIds = new Set(chats.filter((row) => row.source === "agent").map((row) => row.rowId.slice("agent:".length)));
  const existingChatIds = new Set(chats.flatMap((row) => row.chat ? [row.chat.chatId] : []));
  return {
    chats: [...chats],
    agents: source === "whatsapp" ? [] : agents
      .filter((agent) => !existingAgentIds.has(agent.id) && matches(agent.title))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id)),
    contacts: source === "agents" ? [] : contacts
      .filter((contact) => {
        if (existingChatIds.has(contact.chatId)) return false;
        const phoneQuery = /^[+\d\s().-]+$/.test(query.trim()) ? query.replace(/\D/g, "") : "";
        return matches(contact.name ?? "") || matches(contact.phone ?? "") || (!!phoneQuery && (contact.phone ?? "").replace(/\D/g, "").includes(phoneQuery));
      })
      .sort((a, b) => (a.name || a.phone || "").localeCompare(b.name || b.phone || "", undefined, { sensitivity: "base" }) || a.chatId.localeCompare(b.chatId)),
  };
}

const isAgentAttentionItem = (item: InboxItem) => item.kind === "decision" || item.kind === "approval";
const agentPreview = (item: InboxItem) => (item.body ? agentPreviewText(item.body) : "") || item.title.slice(0, 200);

/** Groups reports and pending requests into one conversation per session. Closed requests do not create rows. */
export function groupAgentInboxItems(items: readonly InboxItem[]): AgentInboxChat[] {
  const groups = new Map<string, InboxItem[]>();
  for (const item of items) {
    if (!item.sessionId || (item.kind !== "agent-message" && !(isAgentAttentionItem(item) && item.pending))) continue;
    const group = groups.get(item.sessionId) ?? [];
    group.push(item);
    groups.set(item.sessionId, group);
  }
  return [...groups].map(([sessionId, entries]) => {
    const sorted = [...entries].sort((a, b) => compareTimeDesc(b.createdAt, a.createdAt) || a.id.localeCompare(b.id));
    const latest = sorted[sorted.length - 1]!;
    const firstAgent = entries.find((entry) => entry.kind === "agent-message") ?? entries[0];
    return {
      rowId: `agent:${sessionId}`,
      sessionId,
      title: firstAgent.sessionTitle || firstAgent.title || "Agent",
      provider: firstAgent.provider ?? null,
      projectId: firstAgent.projectId,
      lastAt: latest.createdAt,
      preview: agentPreview(latest),
      unread: entries.filter((entry) => !entry.read).length,
      needsYou: entries.some((entry) => isAgentAttentionItem(entry) && entry.pending),
      items: sorted,
    };
  }).sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || compareTimeDesc(a.lastAt, b.lastAt) || a.rowId.localeCompare(b.rowId));
}

const FLOQ_PREFIX = /^(?:n|d|a|m):/;
export const isFloqItemId = (id: string): boolean => FLOQ_PREFIX.test(id) || id.startsWith("agent:") || isNoticeRowId(id);

export function sourceOfKind(kind: InboxItemKind): Exclude<InboxSourceFilter, "all" | "whatsapp"> {
  switch (kind) {
    case "agent-message":
      return "agents";
    case "decision":
    case "approval":
      return "decisions";
    case "notification":
      return "notifications";
  }
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function matchesInboxItemQuery(item: Pick<InboxItem, "title" | "body" | "sessionTitle" | "category">, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  const hay = fold([item.title, item.body ?? "", item.sessionTitle ?? "", item.category ?? ""].join("\n"));
  return q.split(/\s+/).every((part) => hay.includes(part));
}

function defaultChatMatch(chat: ChatRowLike, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  const hay = fold([chat.name ?? "", chat.phone ?? "", chat.lastBody, chat.lastSenderName ?? ""].join("\n"));
  return hay.includes(q);
}

export function compareTimeDesc(aIso: string, bIso: string): number {
  const aMs = Date.parse(aIso);
  const bMs = Date.parse(bIso);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) return bMs - aMs;
  if (aIso !== bIso) return bIso.localeCompare(aIso);
  return 0;
}

export function filterFloqItems(items: readonly InboxItem[], source: InboxSourceFilter, query: string): InboxItem[] {
  if (source === "whatsapp") return [];
  return items.filter((item) => {
    if (source !== "all" && sourceOfKind(item.kind) !== source) return false;
    if (isAgentAttentionItem(item) && !item.pending) return false;
    return matchesInboxItemQuery(item, query);
  });
}

const chatIsGroup = (c: ChatRowLike) => (c.kind ?? (/@g\.us$/.test(c.chatId) ? "group" : "user")) === "group";

function passesWhatsAppSubFilter(chat: ChatRowLike, filter: WhatsAppSubFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unread") return (chat.unread ?? 0) > 0 || chat.markedUnread === true;
  return chatIsGroup(chat);
}

export interface MergeInboxOptions<T extends ChatRowLike> {
  source: InboxSourceFilter;
  waFilter?: WhatsAppSubFilter;
  query?: string;
  showArchived?: boolean;
  matchesChat?: (chat: T, query: string) => boolean;
  extraChatPass?: (chat: T) => boolean;
}

/**
 * Merges WhatsApp conversations and Floq items into one sorted list.
 * - Archived view: WhatsApp archived chats only, pinned first then newest.
 * - WhatsApp-only filter (or empty Floq feed): WhatsApp chats with pinned first then newest.
 * - Unified "All" view with Floq items: merged and sorted newest-first by timestamp (tie-broken by rowId).
 */
export function mergeInboxRows<T extends ChatRowLike>(
  chats: readonly T[],
  floqItems: readonly InboxItem[],
  options: MergeInboxOptions<T>,
): UnifiedInboxRow<T>[] {
  const query = options.query ?? "";
  const waFilter = options.waFilter ?? "all";
  const matchesChat = options.matchesChat ?? defaultChatMatch;

  if (options.showArchived) {
    const waRows: UnifiedInboxRow<T>[] = chats
      .filter((c) => passesWhatsAppSubFilter(c, waFilter) && matchesChat(c, query) && (options.extraChatPass ? options.extraChatPass(c) : true))
      .map((chat) => ({ source: "whatsapp", rowId: chat.chatId, sortAt: chat.lastAt, unread: chat.unread ?? 0, chat }));
    return waRows.sort((a, b) => {
      const ap = a.source === "whatsapp" && a.chat.pinned ? 1 : 0;
      const bp = b.source === "whatsapp" && b.chat.pinned ? 1 : 0;
      return bp - ap || compareTimeDesc(a.sortAt, b.sortAt) || b.rowId.localeCompare(a.rowId);
    });
  }

  const includeWa = options.source === "all" || options.source === "whatsapp";
  const includeFloq = options.source !== "whatsapp";

  const waRows: UnifiedInboxRow<T>[] = includeWa
    ? chats
        .filter((c) => {
          if (options.source === "whatsapp" && !passesWhatsAppSubFilter(c, waFilter)) return false;
          if (options.source === "whatsapp" && options.extraChatPass && !options.extraChatPass(c)) return false;
          if (options.source === "all" && floqItems.length === 0) {
            if (!passesWhatsAppSubFilter(c, waFilter)) return false;
            if (options.extraChatPass && !options.extraChatPass(c)) return false;
          }
          return matchesChat(c, query);
        })
        .map((chat) => ({ source: "whatsapp", rowId: chat.chatId, sortAt: chat.lastAt, unread: chat.unread ?? 0, chat }))
    : [];

  const agentRows: UnifiedInboxRow<T>[] = includeFloq
    ? groupAgentInboxItems(floqItems).filter((agent) => {
        if (options.source === "notifications") return false;
        if (options.source === "agents" && !agent.items.some((item) => item.kind === "agent-message")) return false;
        if (options.source === "decisions" && !agent.needsYou) return false;
        return matchesInboxItemQuery({ title: agent.title, body: agent.preview, sessionTitle: agent.title, category: "agent" }, query);
      }).map((agent) => ({ source: "agent", rowId: agent.rowId, sortAt: agent.lastAt, unread: agent.unread, agent }))
    : [];

  const standalone = includeFloq
    ? filterFloqItems(floqItems.filter((item) => !item.sessionId || (item.kind !== "agent-message" && !isAgentAttentionItem(item))), options.source, query)
    : [];
  // Repeated system notices collapse into one thread row.
  const { threads, rest } = groupNotices(standalone);
  const floqRows: UnifiedInboxRow<T>[] = [
    ...threads.map((thread): UnifiedInboxRow<T> => ({ source: "notice", rowId: thread.rowId, sortAt: thread.lastAt, unread: thread.unread, thread })),
    ...rest.map((item): UnifiedInboxRow<T> => ({ source: "floq", rowId: item.id, sortAt: item.createdAt, unread: item.read ? 0 : 1, item })),
  ];

  if (options.source === "whatsapp" || (options.source === "all" && floqItems.length === 0)) {
    return waRows.sort((a, b) => {
      const ap = a.source === "whatsapp" && a.chat.pinned ? 1 : 0;
      const bp = b.source === "whatsapp" && b.chat.pinned ? 1 : 0;
      return bp - ap || compareTimeDesc(a.sortAt, b.sortAt) || b.rowId.localeCompare(a.rowId);
    });
  }

  return [...waRows, ...agentRows, ...floqRows].sort((a, b) => {
    const attentionA = a.source === "agent" && a.agent.needsYou ? 1 : 0;
    const attentionB = b.source === "agent" && b.agent.needsYou ? 1 : 0;
    return attentionB - attentionA || compareTimeDesc(a.sortAt, b.sortAt) || b.rowId.localeCompare(a.rowId);
  });
}

export function upsertInboxItem(items: readonly InboxItem[], incoming: InboxItem, limit = 200): InboxItem[] {
  const rest = items.filter((x) => x.id !== incoming.id);
  return [incoming, ...rest]
    .sort((a, b) => compareTimeDesc(a.createdAt, b.createdAt) || b.id.localeCompare(a.id))
    .slice(0, limit);
}

export function markItemsRead(items: readonly InboxItem[], ids: readonly string[] | "all"): InboxItem[] {
  if (ids === "all") return items.map((item) => (item.read ? item : { ...item, read: true }));
  const set = new Set(ids);
  if (!set.size) return [...items];
  return items.map((item) => (set.has(item.id) && !item.read ? { ...item, read: true } : item));
}

/** Counts unread non-muted WhatsApp chats (matches runtime/src/plugins/whatsapp/accounts.ts). */
export function countWhatsAppUnread(chats: readonly Pick<ChatRowLike, "unread" | "markedUnread" | "muted">[]): number {
  return chats.reduce((n, c) => n + (((c.unread ?? 0) > 0 || c.markedUnread === true) && !c.muted ? 1 : 0), 0);
}

type FloqUnreadItem = Pick<InboxItem, "read"> & Partial<Pick<InboxItem, "kind" | "pending">>;
function isUnreadFloqItem(item: FloqUnreadItem): boolean {
  if ((item.kind === "decision" || item.kind === "approval") && item.pending === false) return false;
  return !item.read;
}

export function countFloqUnread(items: readonly FloqUnreadItem[]): number {
  return items.reduce((n, item) => n + (isUnreadFloqItem(item) ? 1 : 0), 0);
}

export function countTotalInboxUnread(
  chats: readonly Pick<ChatRowLike, "unread" | "markedUnread" | "muted">[],
  floqItems: readonly FloqUnreadItem[],
  otherAccountsUnread = 0,
): number {
  return countWhatsAppUnread(chats) + Math.max(0, otherAccountsUnread) + countFloqUnread(floqItems);
}

export function countUnreadBySource(
  chats: readonly Pick<ChatRowLike, "unread" | "markedUnread" | "muted">[],
  floqItems: readonly FloqUnreadItem[],
): Record<InboxSourceFilter, number> {
  const whatsapp = countWhatsAppUnread(chats);
  let agents = 0;
  let decisions = 0;
  let notifications = 0;
  for (const item of floqItems) {
    if (!item.kind || !isUnreadFloqItem(item)) continue;
    const src = sourceOfKind(item.kind);
    if (src === "agents") agents++;
    else if (src === "decisions") decisions++;
    else notifications++;
  }
  return { all: whatsapp + agents + decisions + notifications, whatsapp, agents, decisions, notifications };
}
