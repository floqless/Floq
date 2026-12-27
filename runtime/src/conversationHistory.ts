import type { TranscriptEntry } from "./agentTranscript.js";

/**
 * One conversation across providers. When the user moves an agent from, say, Claude to Codex, the new CLI cannot open the
 * other one's records. So Floq writes the whole conversation down for it to read, and the chat goes on showing it all.
 */
export const CONVERSATION_MAX_CHARS = 90_000;
const FIRST_CHARS = 6_000;
const NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity", acp: "an ACP agent" };
const nameOf = (provider: string) => NAMES[provider] ?? provider;

const SWITCHED = "[Floq] The user moved this chat from ";
/** First messages Floq writes to a provider that takes over. They are for the agent, not part of what was said. */
const FLOQ_FIRST = [SWITCHED, "[Floq] This is a manual provider handoff", "[Floq] You are taking over a task from a "];

export function providerSwitchPrompt(from: string, file: string, interrupted: boolean): string {
  return `${SWITCHED}${nameOf(from)} to you. You go on as the same teammate, in the same folder. First read all of ${file}: it is this chat so far, what the user said and what you answered and did. ` +
    (interrupted
      ? "The move cut off the last request: check how far it got, then finish it. Do not redo finished steps."
      : "Then answer with one short sentence, in the language of the chat, that you are ready to go on, and wait for the user. Do not redo finished work.");
}

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) + `\n[cut: ${text.length - max} more characters]` : text);

function block(entry: TranscriptEntry): string | null {
  if (entry.type === "user") return `### User\n${cut(entry.text, 12_000)}${entry.images ? `\n[${entry.images} image(s), not carried over]` : ""}`;
  if (entry.type === "text") return `### You\n${cut(entry.text, 12_000)}`;
  if (entry.type !== "tool") return null;
  const { tool } = entry;
  const files = tool.files.map((f) => `${f.change} ${f.path} (+${f.added} -${f.removed})`).join(", ");
  const what = files || (tool.command ? "ran `" + cut(tool.command.replace(/\s+/g, " "), 300) + "`" : [tool.title ?? tool.name, tool.target].filter(Boolean).join(": "));
  const answers = tool.questions.map((q) => `asked "${q.question}"${q.answer ? `, answer: ${q.answer}` : ""}`).join("; ");
  const plan = tool.plan.map((p) => `[${p.state === "done" ? "x" : p.state === "doing" ? "~" : " "}] ${p.text}`).join("; ");
  return `- ${cut(answers || (plan ? "plan: " + plan : what), 1_500)}${tool.status === "done" ? "" : ` (${tool.status})`}`;
}

/** The conversation as text: the first request always, then as much of the newest part as fits. */
export function conversationMarkdown(entries: readonly TranscriptEntry[], max = CONVERSATION_MAX_CHARS): string {
  const blocks = entries.map(block).filter((x): x is string => x !== null);
  if (!blocks.length) return "The chat had no messages yet.";
  const first = entries.findIndex((e) => e.type === "user");
  const start = first < 0 ? "" : cut(block(entries[first]!)!, FIRST_CHARS);
  let room = max - start.length;
  let from = blocks.length;
  while (from > 0 && (room -= blocks[from - 1]!.length + 2) >= 0) from--;
  const newest = blocks.slice(from).join("\n\n");
  return "# The chat so far\n\n" + (from === 0 ? newest : `${start}\n\n[${from} earlier steps left out]\n\n${newest}`);
}

/** Puts the parts in the order they happened and says where the provider changed. */
export function joinConversations(parts: ReadonlyArray<{ provider: string; entries: readonly TranscriptEntry[] }>): TranscriptEntry[] {
  const all = parts.flatMap(({ provider, entries }, part) => {
    let at = "";
    return entries.filter((e) => !(e.type === "user" && FLOQ_FIRST.some((start) => e.text.includes(start)))).map((entry) => ({ entry, provider, part, at: (at = entry.at && entry.at > at ? entry.at : at) }));
  });
  // Without a time an entry stays in its part. Sorting is stable.
  if (all.every((x) => x.at)) all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.part - b.part));
  const out: TranscriptEntry[] = [];
  let before: string | null = null;
  const say = (from: string, to: string, at: string | null) => out.push({ id: `switch:${out.length}`, at, type: "notice", level: "info", text: `Moved from ${nameOf(from)} to ${nameOf(to)}. The chat came along.`, detail: null, background: false });
  for (const { entry, provider } of all) {
    if (before && before !== provider) say(before, provider, entry.at);
    before = provider;
    out.push(entry);
  }
  const now = parts[parts.length - 1]?.provider;
  if (before && now && before !== now) say(before, now, null);
  return out;
}
