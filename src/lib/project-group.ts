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
