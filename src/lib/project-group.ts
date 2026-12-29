import type { ChannelMessage, GroupMember } from "./runtime/types.ts";

/** What stands before the caret when a name is being written: "@no" gives "no". Null when it is not a name. */
export function mentionAt(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && /[\w.+-]/.test(before[at - 1]!))) return null;
  const query = before.slice(at + 1);
  return query.length > 40 || /[\n@]/.test(query) || /^\s|\s\s/.test(query) ? null : { from: at, query };
}

export const EVERYONE = "everyone";
export function mentionChoices(members: readonly GroupMember[], query: string): string[] {
  const q = query.toLowerCase();
  const names = [...new Set(members.map((m) => m.name))];
  const all = names.length > 1 ? [...names, EVERYONE] : names;
  return all.filter((n) => n.toLowerCase().startsWith(q) || n.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)));
}

/** Finds "@Name" of a member, or everyone, as a whole word. Longer names first. */
function named(members: readonly GroupMember[]): RegExp {
  const names = [...new Set([...members.map((m) => m.name), EVERYONE])].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(^|[^\\w*.+-])@(${names.join("|")})(?![\\w])`, "gi");
}

/** Names of members stand out. Code stays as it is. */
export function markMentions(text: string, members: readonly GroupMember[]): string {
  const mention = named(members);
  return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(mention, "$1**@$2**"))).join("");
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** The marked names in the finished HTML, as empty places that a chip goes into. Only names of the group are taken. */
export function mentionSlots(html: string, members: readonly GroupMember[]): string {
  const places = new Map([...members.map((m) => m.name), EVERYONE].map((n) => [escaped(n).toLowerCase(), escaped(n)]));
  return html.replace(/<strong>@([^<]+)<\/strong>/g, (all, name: string) => { const known = places.get(name.toLowerCase()); return known ? `<span data-mention="${known}"></span>` : all; });
}

/** One line of text in pieces; a piece with a name is a member. */
export function splitMentions(line: string, members: readonly GroupMember[]): { text: string; name?: string }[] {
  const out: { text: string; name?: string }[] = [];
  let end = 0;
  for (const m of line.matchAll(named(members))) {
    const start = m.index + m[1]!.length;
    if (start > end) out.push({ text: line.slice(end, start) });
    const name = members.find((x) => x.name.toLowerCase() === m[2]!.toLowerCase())?.name ?? EVERYONE;
    out.push({ text: `@${name}`, name });
    end = m.index + m[0].length;
  }
  if (end < line.length) out.push({ text: line.slice(end) });
  return out;
}

/** The members a text names, in the order they appear. */
export function mentionedMembers(text: string, members: readonly GroupMember[]): GroupMember[] {
  const names = new Set(splitMentions(text, members).flatMap((p) => (p.name ? [p.name] : [])));
  return [...names].flatMap((n) => members.find((m) => m.name === n) ?? []);
}

export interface GroupTurn { id: string; at: string; blocks: readonly unknown[]; direct?: string; group?: true }
/**
 * What the user writes while a member works stands where it was written: after the work so far. `turns`: what each session did,
 * from its own record, which begins a new turn where it read the message. Returns the messages with a place (`turn:` + id) for
 * each such piece of work, and those pieces. Work that a posted answer shows already is left to that answer.
 * What the user wrote to a member directly (on the canvas, for example) is part of the conversation too, with what came of it.
 * `running`: sessions at work, whose last turn stands at the end of the chat and gets no second place.
 * `later`: sessions whose record was read from the middle, so that its first turn is not where they began.
 */
export function withSteered<T extends GroupTurn>(messages: readonly ChannelMessage[], turns: ReadonlyMap<string, readonly T[]>, members: readonly GroupMember[], posted: (sessionId: string, turn: T) => boolean, running: ReadonlySet<string> = new Set(), later: ReadonlySet<string> = new Set()): { messages: ChannelMessage[]; pieces: Map<string, T> } {
  const pieces = new Map<string, T>();
  const placed: ChannelMessage[] = [];
  const began = messages[0] ? Date.parse(messages[0].createdAt) : Infinity;
  for (const [sessionId, list] of turns) {
    const me = members.find((m) => m.sessionId === sessionId);
    const told = messages.filter((m) => {
      if (m.authorKind !== "user" || m.threadId) return false;
      const to = mentionedMembers(m.body, members);
      return !to.length || (!!me && to.some((t) => t.id === me.id));
    }).map((m) => Date.parse(m.createdAt));
    list.forEach((turn, i) => {
      const from = Date.parse(turn.at), until = list[i + 1] ? Date.parse(list[i + 1]!.at) : Infinity;
      if (from < began) return; // before anyone wrote here
      const key = `turn:${sessionId}:${turn.id}`;
      // The first turn of a recruited agent is its task, written by its recruiter.
      const direct = i > 0 || later.has(sessionId) ? turn.direct : undefined;
      if (direct) placed.push({ id: `told:${sessionId}:${turn.id}`, seq: 0, authorKind: "user", authorId: null, body: direct, mentions: [], createdAt: turn.at, threadId: null });
      // It woke to other news and read the message of the group, written just before, while it was at it.
      const early = !turn.group && !!list[i + 1]?.group && told.some((at) => at <= from && from - at < 2 * 60_000);
      const over = !!direct && !(until === Infinity && running.has(sessionId));
      if (!turn.blocks.length || !(over || early || told.some((at) => at > from && at <= until)) || posted(sessionId, turn)) return;
      pieces.set(key, turn);
      placed.push({ id: key, seq: 0, authorKind: "agent", authorId: sessionId, body: "", mentions: [], createdAt: turn.at, threadId: null });
    });
  }
  if (!placed.length) return { messages: [...messages], pieces };
  placed.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const out: ChannelMessage[] = [];
  let next = 0;
  for (const m of messages) {
    while (next < placed.length && Date.parse(placed[next]!.createdAt) < Date.parse(m.createdAt)) out.push(placed[next++]!);
    out.push(m);
  }
  return { messages: [...out, ...placed.slice(next)], pieces };
}

/** Neighbouring blocks of helpers become one row, so that what the bots say stands out. */
export function foldHelpers<B extends { key: string; authorId: string | null; kind: string }>(blocks: readonly B[], helper: (authorId: string | null) => boolean): { key: string; helpers: boolean; blocks: B[] }[] {
  const out: { key: string; helpers: boolean; blocks: B[] }[] = [];
  for (const b of blocks) {
    const helpers = b.kind === "agent" && helper(b.authorId);
    const last = out[out.length - 1];
    if (helpers && last?.helpers) last.blocks.push(b);
    else out.push({ key: b.key, helpers, blocks: [b] });
  }
  return out;
}

/** Consecutive messages of one speaker within five minutes are one block under one name. */
export function groupBlocks(messages: readonly ChannelMessage[]): { key: string; kind: ChannelMessage["authorKind"]; authorId: string | null; at: string; messages: ChannelMessage[] }[] {
  const out: ReturnType<typeof groupBlocks> = [];
  for (const m of messages) {
    if (m.threadId) continue;
    const last = out[out.length - 1];
    const near = last && Date.parse(m.createdAt) - Date.parse(last.messages[last.messages.length - 1]!.createdAt) < 5 * 60_000 && new Date(m.createdAt).toDateString() === new Date(last.at).toDateString();
    if (last && near && last.kind === m.authorKind && last.authorId === m.authorId) last.messages.push(m);
    else out.push({ key: m.id, kind: m.authorKind, authorId: m.authorId, at: m.createdAt, messages: [m] });
  }
  return out;
}
