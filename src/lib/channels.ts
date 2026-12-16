import type { Channel, ChannelAuthorKind, ChannelMessage, SessionSummary } from "./runtime/types.ts";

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
  ownerId: string,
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
    if (!prev || prev.body !== m.body || Number(prev.seq) !== Number(m.seq)) {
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
