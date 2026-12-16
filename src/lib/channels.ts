import type { Channel, ChannelAuthorKind, ChannelMessage, ChannelRoutine, ChannelThreadInfo, SessionSummary, ThreadPriority, ThreadStatus } from "./runtime/types.ts";
import { describeSchedule, dropPosition } from "./project-tasks.ts";

export const CHANNELS_UNAVAILABLE_MESSAGE = "Channels need runtime v1.0.72 or newer";
export const MAX_CHANNEL_NAME_LEN = 80;
export const CHANNEL_POLL_INTERVAL_MS = 1500;
export const CHANNEL_GROUP_WINDOW_MS = 5 * 60_000;

/** Older runtimes without Channels routes respond with HTTP 404. */
export function isChannelsUnavailableError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error && (error as { status: unknown }).status === 404;
}

/** Active non-shell agents eligible to join a channel (orchestrators first, then oldest first). */
export function selectableChannelAgents(sessions: readonly SessionSummary[], projectId?: string | null): SessionSummary[] {
  return sessions
    .filter((session) => session.provider !== "shell" && !session.archived && (!projectId || session.projectId === projectId))
    .sort((a, b) => {
      const aOrch = a.role === "orchestrator" ? 1 : 0;
      const bOrch = b.role === "orchestrator" ? 1 : 0;
      if (aOrch !== bOrch) return bOrch - aOrch;
      return a.createdAt.localeCompare(b.createdAt) || a.title.localeCompare(b.title);
    });
}

export function normalizeChannelName(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

export function validateChannelForm(input: { name: string; memberIds: readonly string[]; ownerId: string }): string | null {
  const name = normalizeChannelName(input.name);
  if (!name) return "Enter a channel name.";
  if (/[\r\n\0]/.test(name)) return "Channel name cannot contain line breaks.";
  if (name.length > MAX_CHANNEL_NAME_LEN) return `Channel name must be ${MAX_CHANNEL_NAME_LEN} characters or fewer.`;
  if (input.memberIds.length === 0) return "Select at least one agent.";
  if (!input.ownerId || !input.memberIds.includes(input.ownerId)) return "Choose an owner from the selected members.";
  return null;
}

/**
 * Resolves @mentions in a channel message body against the channel's members.
 * Supports `@Title` (case-insensitive, longest title wins) and `@<uuid>`.
 */
export function parseChannelMentions(
  body: string,
  members: readonly Pick<SessionSummary, "id" | "title">[],
): string[] {
  if (!body || members.length === 0) return [];
  const candidates: Array<{ token: string; lower: string; id: string }> = [];
  for (const member of members) {
    const id = member.id.trim();
    if (id) candidates.push({ token: id, lower: id.toLowerCase(), id: member.id });
    const title = member.title.trim();
    if (title) candidates.push({ token: title, lower: title.toLowerCase(), id: member.id });
  }
  candidates.sort((a, b) => b.lower.length - a.lower.length);

  const lowerBody = body.toLowerCase();
  const seen = new Set<string>();
  const matched: string[] = [];

  let i = 0;
  while (i < body.length) {
    if (body[i] !== "@") {
      i++;
      continue;
    }
    if (i > 0 && /[a-z0-9_.+-]/i.test(body[i - 1])) {
      i++;
      continue;
    }
    let hit: { id: string; len: number } | null = null;
    for (const candidate of candidates) {
      const end = i + 1 + candidate.lower.length;
      if (end > body.length) continue;
      if (lowerBody.slice(i + 1, end) !== candidate.lower) continue;
      if (end < body.length && /[a-z0-9_-]/i.test(body[end])) continue;
      hit = { id: candidate.id, len: candidate.lower.length };
      break;
    }
    if (hit) {
      if (!seen.has(hit.id)) {
        seen.add(hit.id);
        matched.push(hit.id);
      }
      i += 1 + hit.len;
    } else {
      i++;
    }
  }
  return matched;
}

/** Determines which channel members a user message will route to: @mentions if present, else the owner. */
export function resolveChannelRoute(
  body: string,
  ownerId: string | null | undefined,
  members: readonly Pick<SessionSummary, "id" | "title">[],
): { mode: "mentions" | "owner"; targetIds: string[] } {
  const mentioned = parseChannelMentions(body, members);
  if (mentioned.length > 0) return { mode: "mentions", targetIds: mentioned };
  return { mode: "owner", targetIds: ownerId ? [ownerId] : [] };
}

export interface ChannelMessageGroup {
  key: string;
  authorKind: ChannelAuthorKind;
  authorId: string | null;
  createdAt: string;
  messages: ChannelMessage[];
}

/** Groups consecutive channel messages by the same author within `windowMs`. System messages stay ungrouped. */
export function groupChannelMessages(
  messages: readonly ChannelMessage[],
  windowMs = CHANNEL_GROUP_WINDOW_MS,
): ChannelMessageGroup[] {
  if (messages.length === 0) return [];
  const sorted = [...messages].sort((a, b) => Number(a.seq) - Number(b.seq));
  const groups: ChannelMessageGroup[] = [];

  for (const msg of sorted) {
    const prevGroup = groups[groups.length - 1];
    const prevMsg = prevGroup?.messages[prevGroup.messages.length - 1];
    const canMerge =
      prevGroup &&
      prevMsg &&
      msg.authorKind !== "system" &&
      prevGroup.authorKind === msg.authorKind &&
      (msg.authorKind === "user" || prevGroup.authorId === msg.authorId) &&
      withinWindow(prevMsg.createdAt, msg.createdAt, windowMs);

    if (canMerge) {
      prevGroup.messages.push(msg);
    } else {
      groups.push({
        key: msg.id || `seq-${msg.seq}`,
        authorKind: msg.authorKind,
        authorId: msg.authorId,
        createdAt: msg.createdAt,
        messages: [msg],
      });
    }
  }
  return groups;
}

function withinWindow(prevIso: string, nextIso: string, windowMs: number): boolean {
  const prevMs = Date.parse(prevIso);
  const nextMs = Date.parse(nextIso);
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) return false;
  return nextMs - prevMs >= 0 && nextMs - prevMs <= windowMs;
}

/** Merges newly polled messages by id/seq and returns `existing` unchanged when nothing was added or updated. */
export function mergeChannelMessages(
  existing: readonly ChannelMessage[],
  incoming: readonly ChannelMessage[],
): ChannelMessage[] {
  if (incoming.length === 0) return existing as ChannelMessage[];
  const byKey = new Map<string, ChannelMessage>();
  for (const m of existing) byKey.set(m.id, m);
  let changed = false;
  for (const m of incoming) {
    const prev = byKey.get(m.id);
    if (!prev || prev.body !== m.body || Number(prev.seq) !== Number(m.seq) || reactionsKey(prev.reactions) !== reactionsKey(m.reactions)) {
      byKey.set(m.id, m);
      changed = true;
    }
  }
  if (!changed) return existing as ChannelMessage[];
  return [...byKey.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
}

export function lastChannelSeq(messages: readonly ChannelMessage[]): number {
  let max = 0;
  for (const m of messages) {
    const seq = Number(m.seq);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max;
}

export function sortChannels(channels: readonly Channel[]): Channel[] {
  return [...channels].sort((a, b) => {
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    const aTime = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const bTime = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    if (aTime !== bTime) return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    return a.name.localeCompare(b.name);
  });
}

export function formatChannelActivity(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 7 * 86_400) return `${Math.floor(diffSec / 86_400)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatMessageTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// ---------- reactions ----------

export const REACTION_AUTHOR_USER = "user";
/** The quick set in the hover bar. Any other emoji can be added through "More". */
export const DEFAULT_REACTIONS = ["👍", "✅", "👀", "❤️", "🎉"] as const;

export type Reactions = Record<string, string[]>;

function reactionsKey(reactions: Reactions | undefined): string {
  if (!reactions) return "";
  return Object.keys(reactions).sort().map((emoji) => `${emoji}:${(reactions[emoji] ?? []).slice().sort().join(",")}`).join("|");
}

/** Adds or removes `author` on `emoji`. Pure: returns a new map and drops emptied emoji. */
export function toggleReaction(reactions: Reactions | undefined, emoji: string, author = REACTION_AUTHOR_USER): Reactions {
  const next: Reactions = {};
  for (const [key, authors] of Object.entries(reactions ?? {})) next[key] = [...authors];
  const authors = next[emoji] ?? [];
  if (authors.includes(author)) {
    const rest = authors.filter((a) => a !== author);
    if (rest.length > 0) next[emoji] = rest;
    else delete next[emoji];
  } else {
    next[emoji] = [...authors, author];
  }
  return next;
}

export interface ReactionChip { emoji: string; count: number; mine: boolean; authors: string[] }

/** Chips under a message, in the order the emoji were first used. Emoji without authors are skipped. */
export function reactionChips(reactions: Reactions | undefined, me = REACTION_AUTHOR_USER): ReactionChip[] {
  return Object.entries(reactions ?? {})
    .filter(([, authors]) => authors.length > 0)
    .map(([emoji, authors]) => ({ emoji, count: authors.length, mine: authors.includes(me), authors }));
}

// ---------- threads ----------

export const THREAD_STATUSES: readonly ThreadStatus[] = ["open", "in_progress", "blocked", "done", "cancelled"];
/** Board columns. Cancelled threads are archived off the board. */
export const THREAD_BOARD_STATUSES = ["open", "in_progress", "blocked", "done"] as const;
export type ThreadBoardStatus = (typeof THREAD_BOARD_STATUSES)[number];
export const THREAD_PRIORITIES: readonly ThreadPriority[] = ["low", "normal", "high", "urgent"];

export const THREAD_STATUS_LABEL: Record<ThreadStatus, string> = {
  open: "Open", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled",
};
export const THREAD_PRIORITY_LABEL: Record<ThreadPriority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
const PRIORITY_RANK: Record<ThreadPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** Board order: explicit position first, then priority, then oldest first. Threads without a position sort after those with one. */
export function sortThreads(threads: readonly ChannelThreadInfo[]): ChannelThreadInfo[] {
  return [...threads].sort((a, b) => {
    const ap = a.position ?? Number.POSITIVE_INFINITY;
    const bp = b.position ?? Number.POSITIVE_INFINITY;
    if (ap !== bp) return ap < bp ? -1 : 1;
    return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  });
}

export function groupThreadsByStatus(threads: readonly ChannelThreadInfo[]): Record<ThreadBoardStatus, ChannelThreadInfo[]> {
  const out: Record<ThreadBoardStatus, ChannelThreadInfo[]> = { open: [], in_progress: [], blocked: [], done: [] };
  for (const thread of sortThreads(threads)) if (thread.status in out) out[thread.status as ThreadBoardStatus].push(thread);
  return out;
}

/** The PATCH for dropping `thread` at `index` of column `status` (index counts the column without the moved thread). */
export function threadMovePatch(
  threads: readonly ChannelThreadInfo[],
  thread: Pick<ChannelThreadInfo, "id">,
  status: ThreadStatus,
  index?: number,
): { status: ThreadStatus; position: number } {
  const column = sortThreads(threads).filter((t) => t.status === status && t.id !== thread.id);
  const at = index === undefined ? column.length : Math.max(0, Math.min(index, column.length));
  return { status, position: dropPosition(column.map((t) => ({ position: t.position ?? 0 })), at) };
}

/** Position updates for a board drop. Reindexes the destination column so equal positions from separate channels
 * cannot defeat the user's requested insertion order through the priority/date tie-breakers. */
export function threadMovePatches(
  threads: readonly ChannelThreadInfo[],
  thread: Pick<ChannelThreadInfo, "id">,
  status: ThreadStatus,
  index?: number,
): Array<{ threadId: string; channelId: string; status: ThreadStatus; position: number }> {
  const column = sortThreads(threads).filter((t) => t.status === status && t.id !== thread.id);
  const moving = threads.find((t) => t.id === thread.id);
  if (!moving) return [];
  const at = index === undefined ? column.length : Math.max(0, Math.min(index, column.length));
  const ordered = [...column];
  ordered.splice(at, 0, moving);
  return ordered.map((item, position) => ({
    threadId: item.id,
    channelId: item.channelId,
    status: item.id === moving.id ? status : item.status,
    position,
  }));
}

export function isThreadClosed(status: ThreadStatus): boolean {
  return status === "done" || status === "cancelled";
}

export function isThreadOverdue(thread: Pick<ChannelThreadInfo, "dueAt" | "status">, now = Date.now()): boolean {
  return !!thread.dueAt && !isThreadClosed(thread.status) && Date.parse(thread.dueAt) < now;
}

/** True while a thread waits for its run_at (the scheduler delivers it then). */
export function isThreadScheduled(thread: Pick<ChannelThreadInfo, "runAt" | "status">, now = Date.now()): boolean {
  return thread.status === "open" && !!thread.runAt && Date.parse(thread.runAt) > now;
}

/** Messages of the main timeline only. */
export function mainTimelineMessages(messages: readonly ChannelMessage[]): ChannelMessage[] {
  return messages.filter((m) => !m.threadId);
}

export type TimelineItem =
  | { kind: "group"; group: ChannelMessageGroup }
  | { kind: "thread"; thread: ChannelThreadInfo };

/**
 * The main timeline: message groups with a thread preview at the moment each thread was started.
 * Threads that began before the first loaded message come first; threads without a parseable date go last.
 */
export function buildTimeline(messages: readonly ChannelMessage[], threads: readonly ChannelThreadInfo[]): TimelineItem[] {
  const main = [...mainTimelineMessages(messages)].sort((a, b) => Number(a.seq) - Number(b.seq));
  const pending = [...threads].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const items: TimelineItem[] = [];
  let segment: ChannelMessage[] = [];
  const flush = () => {
    for (const group of groupChannelMessages(segment)) items.push({ kind: "group", group });
    segment = [];
  };
  let next = 0;
  for (const message of main) {
    while (next < pending.length && pending[next].createdAt <= message.createdAt) {
      flush();
      items.push({ kind: "thread", thread: pending[next++] });
    }
    segment.push(message);
  }
  flush();
  while (next < pending.length) items.push({ kind: "thread", thread: pending[next++] });
  return items;
}

/** Who a thread message goes to: @mentions, then the assignee, then the owner. */
export function resolveThreadRoute(
  body: string,
  assigneeId: string | null | undefined,
  ownerId: string | null | undefined,
  members: readonly Pick<SessionSummary, "id" | "title">[],
): { mode: "mentions" | "assignee" | "owner" | "none"; targetIds: string[] } {
  const mentioned = parseChannelMentions(body, members);
  if (mentioned.length > 0) return { mode: "mentions", targetIds: mentioned };
  if (assigneeId) return { mode: "assignee", targetIds: [assigneeId] };
  if (ownerId) return { mode: "owner", targetIds: [ownerId] };
  return { mode: "none", targetIds: [] };
}

/** The channel quick add and "floq task" use: the flagged default, else null. */
export function defaultChannelFor(channels: readonly Channel[], projectId: string | null): Channel | null {
  const live = channels.filter((c) => !c.archived && c.isDefault);
  return live.find((c) => c.projectId === projectId) ?? (projectId ? null : live[0] ?? null);
}

export function newThreadTarget(
  liveChannels: readonly Channel[],
  projectId: string | null,
  selected: Channel | null,
  source: "palette" | "view",
): string | null {
  if (source === "view" && selected && !selected.archived) return selected.id;
  return defaultChannelFor(liveChannels, projectId)?.id ?? liveChannels[0]?.id ?? null;
}

// ---------- quick add intent ----------

/** The command palette asks Channels to open "New thread" (the view may not be mounted yet, so the request is parked). */
export const NEW_THREAD_INTENT_KEY = "floq.channels.intent.newThread";
export const NEW_THREAD_EVENT = "floq:new-thread";

export function requestNewThread(): void {
  try { sessionStorage.setItem(NEW_THREAD_INTENT_KEY, "1"); } catch { /* optional */ }
  try { window.dispatchEvent(new Event(NEW_THREAD_EVENT)); } catch { /* not in a browser */ }
}

/** True once per request. */
export function consumeNewThreadIntent(): boolean {
  try {
    if (sessionStorage.getItem(NEW_THREAD_INTENT_KEY) !== "1") return false;
    sessionStorage.removeItem(NEW_THREAD_INTENT_KEY);
    return true;
  } catch { return false; }
}

// ---------- routines ----------

/** One line for the routine list: when it runs. */
export function routineSummary(routine: Pick<ChannelRoutine, "schedule">): string {
  return describeSchedule(routine.schedule);
}

export function routineLastStatusLabel(status: string | null): string {
  if (!status) return "Never ran";
  if (status.startsWith("error")) return status.replace(/^error:?\s*/, "Error: ") || "Error";
  const known: Record<string, string> = {
    ok: "Last run started a thread", manual: "Last run was started by hand", caught_up: "Caught up after downtime", skipped: "A missed run was skipped",
  };
  return known[status] ?? status;
}

/** "Standup - 2026-12-16", the title the runtime gives a routine's thread. Used only for the preview in the editor. */
export function routineThreadTitle(title: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${title.trim() || "Routine"} - ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
