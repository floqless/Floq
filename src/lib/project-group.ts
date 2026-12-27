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

/** Names of members stand out. Code stays as it is. */
export function markMentions(text: string, members: readonly GroupMember[]): string {
  const names = [...new Set([...members.map((m) => m.name), EVERYONE])].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const mention = new RegExp(`(^|[^\\w*.+-])@(${names.join("|")})(?![\\w])`, "gi");
  return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(mention, "$1**@$2**"))).join("");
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
