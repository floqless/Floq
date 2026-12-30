import { splitChatAttachments } from "../../lib/chat-attachments.ts";
// Pure rules that put an agent's own record (what its CLI wrote) and Floq's messages into one conversation.
// Dependency-free so Node unit tests can import it (e2e/transcript-model.unit.mts).
import { normalizeAgentText, splitRelayedMessage } from "./agent-text.ts";
import { chatBlocks, type ChatBlock, type ChatMessage } from "./chat-model.ts";

/** Same shapes as runtime/src/agentTranscript.ts. */
export type ToolKind = "command" | "read" | "edit" | "search" | "list" | "web" | "plan" | "question" | "agent" | "mcp" | "other";
export type ToolStatus = "running" | "done" | "failed" | "declined" | "stopped";
export interface FileChange { path: string; change: "added" | "edited" | "deleted" | "renamed"; added: number; removed: number; lines: string[]; cut: boolean }
export interface PlanItem { text: string; state: "todo" | "doing" | "done" }
export interface AskedQuestion { question: string; options: string[]; answer: string | null }
export interface ToolCall {
  name: string; kind: ToolKind; status: ToolStatus; target: string | null; title: string | null; command: string | null;
  output: string | null; outputCut: boolean; files: FileChange[]; plan: PlanItem[]; questions: AskedQuestion[];
}
export type TranscriptEntry =
  | { id: string; at: string | null; type: "user" | "text" | "thinking"; text: string; images: number }
  | { id: string; at: string | null; type: "notice"; level: "info" | "error"; text: string; detail: string | null; background: boolean }
  | { id: string; at: string | null; type: "tool"; tool: ToolCall };
export type AgentActivity = "working" | "idle" | "waiting-for-input" | "exited" | "asleep";
export interface TranscriptAnswer { state: "ok" | "same" | "none" | "asleep"; status: AgentActivity; stamp: string | null; entries: TranscriptEntry[]; cut: boolean }

export type Step =
  | { type: "tool"; id: string; tool: ToolCall }
  | { type: "thinking"; id: string; text: string }
  | { type: "note"; id: string; text: string; detail: string | null; failed: boolean };
type Placed = { id: string; at: string };
export type TimelineBlock<T extends ChatMessage> =
  | Exclude<ChatBlock<T>, { type: "work" }>
  | Placed & { type: "user"; text: string; images: number }
  | Placed & { type: "peer"; from: string; text: string }
  | Placed & { type: "text"; text: string }
  | Placed & { type: "notice"; level: "info" | "error"; text: string; detail: string | null }
  | Placed & { type: "question"; tool: ToolCall }
  | Placed & { type: "proposal"; tool: ToolCall }
  /** Everything done between two messages, in one line that opens. `live`: still going on. */
  | Placed & { type: "steps"; steps: Step[]; live: boolean }
  /** All files a finished turn changed. */
  | Placed & { type: "changes"; files: FileChange[] }
  /** Where the plan of the running turn stands. */
  | Placed & { type: "plan"; plan: PlanItem[] };

const words = (text: string) => normalizeAgentText(text).replace(/\s+/g, " ").trim();
/** A message may wait in a queue before it is typed, and gets a wrapper or file paths around it. */
const SAME_WITHIN_MS = 30 * 60_000;

/** User rows of the record that Floq already stores as a message, with that message, so they are not shown twice. */
export function alreadyStored<T extends ChatMessage>(entries: readonly TranscriptEntry[], messages: readonly T[]): Map<string, T> {
  const free = messages.filter((m) => m.kind === "message" && m.body.trim()).map((m) => ({ message: m, text: words(splitRelayedMessage(normalizeAgentText(m.body)).text), at: Date.parse(m.createdAt) }));
  const twice = new Map<string, T>();
  for (const entry of entries) {
    if (entry.type !== "user") continue;
    const text = words(entry.text);
    const { text: caption, files } = splitChatAttachments(entry.text);
    const legacy = files.length ? words(caption + "\n\nAttached: " + files.map((f) => f.name).join(", ")) : null;
    const at = entry.at ? Date.parse(entry.at) : NaN;
    const match = free.findIndex((m) => (m.text === text || m.text === legacy || (!legacy && m.text.length >= 12 && text.includes(m.text))) && (Number.isNaN(at) || Math.abs(at - m.at) < SAME_WITHIN_MS));
    if (match >= 0) { twice.set(entry.id, free[match]!.message); free.splice(match, 1); }
  }
  return twice;
}

/**
 * The user's messages that the agent has not read yet: it went on with other work after they were sent, and its record does
 * not have them. Coding CLIs keep such a message until the step they are at is over.
 */
export function unreadMessages(messages: readonly ChatMessage[], entries: readonly TranscriptEntry[], turn: TurnState): Set<string> {
  if (turn !== "working") return new Set();
  const read = new Set([...alreadyStored(entries, messages).values()].map((m) => m.id));
  const times = (list: readonly TranscriptEntry[]) => list.reduce((last, e) => Math.max(last, e.at ? Date.parse(e.at) : 0), 0);
  const lastRead = times(entries.filter((e) => e.type === "user"));
  const lastWork = times(entries);
  return new Set(messages.filter((m) => m.direction === "user" && !read.has(m.id) && Date.parse(m.createdAt) > lastRead && Date.parse(m.createdAt) < lastWork).map((m) => m.id));
}

/** One change per file over a turn. */
export function mergeChanges(tools: readonly ToolCall[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const tool of tools) {
    if (tool.status !== "done") continue;
    for (const file of tool.files) {
      const known = files.get(file.path);
      if (!known) { files.set(file.path, { ...file, lines: [...file.lines] }); continue; }
      known.added += file.added;
      known.removed += file.removed;
      known.cut ||= file.cut;
      if (file.lines.length) known.lines.push(...(known.lines.length ? ["@"] : []), ...file.lines);
      if (file.change === "deleted") known.change = "deleted";
    }
  }
  return [...files.values()];
}

/** The last turn: the agent is at it, it waits for the user in the middle of it, or it is over. */
export type TurnState = "working" | "waiting" | "over";

/** Claude Code can run its tools from a script: "REPL" starts it, "Poll" waits for what it brings. Neither name says anything to the user. */
const isScript = (t: ToolCall) => t.name === "REPL";
const isWait = (t: ToolCall) => t.name === "Poll" && t.kind === "other";
/** A wait that is over is no step, and a script's receipt is no output. */
function readable(entry: TranscriptEntry): TranscriptEntry | null {
  if (entry.type !== "tool") return entry;
  if (isWait(entry.tool) && entry.tool.status === "done") return null;
  return isScript(entry.tool) && /^\(dispatched #\d+\)$/.test(entry.tool.output?.trim() ?? "") ? { ...entry, tool: { ...entry.tool, output: null } } : entry;
}

export function timeline<T extends ChatMessage>(messages: readonly T[], entries: readonly TranscriptEntry[], turn: TurnState): TimelineBlock<T>[] {
  const twice = alreadyStored(entries, messages);
  type Item = { at: string; stored: ChatBlock<T> } | { at: string; entry: TranscriptEntry };
  const items: Item[] = [];
  let last = entries.find((e) => e.at)?.at ?? messages[0]?.createdAt ?? new Date(0).toISOString();
  for (const raw of entries) {
    const entry = readable(raw);
    if (!entry) continue;
    last = entry.at && entry.at > last ? entry.at : last;
    // Floq saves a message after it was typed, when the agent may already be at work: its place is where the agent read it.
    const message = twice.get(entry.id);
    const display = message && message.direction === "user" && entry.type === "user" && splitChatAttachments(entry.text).files.length ? { ...message, body: entry.text } : message;
    if (display) items.push(...chatBlocks([display]).map((stored) => ({ at: last, stored })));
    else items.push({ at: last, entry });
  }
  // Both lists are in order; a stored message goes before what the agent did at the same moment.
  const merged: Item[] = [];
  let next = 0;
  const placed = new Set(twice.values());
  for (const block of chatBlocks(messages.filter((m) => !placed.has(m)))) {
    while (next < items.length && items[next]!.at < block.at) merged.push(items[next++]!);
    merged.push({ at: block.at, stored: block });
  }
  merged.push(...items.slice(next));

  const blocks: TimelineBlock<T>[] = [];
  let done: ToolCall[] = [];
  const step = (at: string, value: Step) => {
    const before = blocks[blocks.length - 1];
    if (before?.type === "steps") before.steps.push(value);
    else blocks.push({ type: "steps", id: "steps:" + value.id, at, steps: [value], live: false });
  };
  const endTurn = () => {
    const files = mergeChanges(done);
    const before = blocks[blocks.length - 1];
    if (files.length && before) blocks.push({ type: "changes", id: "changes:" + before.id, at: before.at, files });
    done = [];
  };
  for (const item of merged) {
    if ("stored" in item) {
      const block = item.stored;
      if (block.type === "work") for (const m of block.messages) step(block.at, { type: "note", id: m.id, text: words(m.body), detail: null, failed: false });
      else { if (block.type === "mine" || block.type === "relayed") endTurn(); blocks.push(block); }
      continue;
    }
    const { entry, at } = item;
    const placed = { id: entry.id, at };
    if (entry.type === "tool") {
      done.push(entry.tool);
      if (entry.tool.kind === "question" && entry.tool.questions.length) blocks.push({ ...placed, type: "question", tool: entry.tool });
      else if (entry.tool.kind === "plan" && entry.tool.output && !entry.tool.plan.length && /exitplan/i.test(entry.tool.name)) blocks.push({ ...placed, type: "proposal", tool: entry.tool });
      else step(at, { type: "tool", id: entry.id, tool: entry.tool });
    } else if (entry.type === "thinking") step(at, { type: "thinking", id: entry.id, text: entry.text });
    else if (entry.type === "notice") {
      if (entry.background) step(at, { type: "note", id: entry.id, text: entry.text, detail: entry.detail, failed: entry.level === "error" });
      else blocks.push({ ...placed, type: "notice", level: entry.level, text: entry.text, detail: entry.detail });
    } else if (entry.type === "user") {
      endTurn();
      const peer = splitRelayedMessage(normalizeAgentText(entry.text));
      blocks.push(peer.from ? { ...placed, type: "peer", from: peer.from, text: peer.text } : { ...placed, type: "user", text: peer.text, images: entry.images });
    } else blocks.push({ ...placed, type: "text", text: entry.text });
  }
  if (turn === "over") endTurn();
  if (turn !== "working") return blocks;
  const end = blocks[blocks.length - 1];
  if (end?.type === "steps") end.live = true;
  const plan = [...done].reverse().find((t) => t.plan.length)?.plan;
  if (plan && end) blocks.push({ type: "plan", id: "plan", at: end.at, plan });
  return blocks;
}

const MAX_KEPT = 6_000;
/**
 * The runtime sends the end of a long record. What was already read before it stays, so nothing said disappears from the chat
 * while the agent goes on. The first entry can be older than the rest: the message its turn began with.
 */
export function keepEarlier(known: readonly TranscriptEntry[], next: readonly TranscriptEntry[]): TranscriptEntry[] {
  const first = next[0];
  if (!first) return [...known];
  const place = (e: TranscriptEntry | undefined) => (e ? known.findIndex((k) => k.id === e.id) : -1);
  const second = place(next[1]);
  if (second > 0) {
    const before = known.slice(0, second);
    return [...before, ...(before.some((e) => e.id === first.id) ? next.slice(1) : next)].slice(-MAX_KEPT);
  }
  const at = place(first);
  return at > 0 ? [...known.slice(0, at), ...next].slice(-MAX_KEPT) : [...next];
}

/** One request to the agent and everything it did for it. */
export interface TurnWork { id: string; at: string; blocks: TimelineBlock<ChatMessage>[]; answer: string; /** What the user wrote to the agent itself: on the canvas, in its own chat or in its terminal, not through a group. */ direct?: string; /** It began with a message of the group chat. */ group?: true; /** When the newest entry was written. */ until: string }
export function turnsOf(entries: readonly TranscriptEntry[], turn: TurnState): TurnWork[] {
  const turns: TurnWork[] = [];
  // What Floq types itself begins with a mark in brackets.
  const typed = new Set(entries.flatMap((e) => (e.type === "user" && e.text.trim() && !/^\s*\[/.test(e.text) ? [e.id] : [])));
  const grouped = new Set(entries.flatMap((e) => (e.type === "user" && /^\s*(?:\[Message from [^\]]*\]\s*)?\[Group chat of the project /.test(e.text) ? [e.id] : [])));
  for (const block of timeline<ChatMessage>([], entries, turn)) {
    if (block.type === "user" || block.type === "peer") { turns.push({ id: block.id, at: block.at, until: block.at, blocks: [], answer: "", ...(grouped.has(block.id) ? { group: true as const } : {}), ...(block.type === "user" && typed.has(block.id) ? { direct: block.text } : {}) }); continue; }
    const now = turns[turns.length - 1];
    if (!now) continue; // the record begins in the middle of a turn
    now.blocks.push(block);
    if (block.type === "text") now.answer = block.text;
  }
  const last = turns[turns.length - 1];
  if (last) last.until = entries.reduce((end, e) => (e.at && Date.parse(e.at) > Date.parse(end) ? e.at : end), last.until);
  return turns;
}
/** The turn that ended with this message. The two ways to read an answer may cut its beginning differently. */
export function turnThatSaid(turns: readonly TurnWork[], body: string): TurnWork | undefined {
  const said = words(body);
  return [...turns].reverse().find((t) => { const answer = words(t.answer); return !!answer && (answer === said || (Math.min(answer.length, said.length) > 40 && (answer.endsWith(said) || said.endsWith(answer)))); });
}

/* ---------------------------------------------------------------------------------------------------- wording */

export const fileName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const count = (n: number, one: string, many = one + "s") => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const times = (n: number) => (n === 1 ? "once" : `${n} times`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const VERBS: Record<Exclude<ToolKind, "mcp" | "other" | "plan" | "question">, [doing: string, did: string, tried: string]> = {
  command: ["Running", "Ran", "Tried to run"], read: ["Reading", "Read", "Tried to read"], edit: ["Editing", "Edited", "Tried to edit"],
  search: ["Searching for", "Searched for", "Tried to search for"], list: ["Listing", "Listed", "Tried to list"],
  web: ["Looking up", "Looked up", "Tried to look up"], agent: ["Working with an agent:", "Worked with an agent:", "Tried to work with an agent:"],
};
const CHANGE_VERB: Record<FileChange["change"], string> = { added: "Created", edited: "Edited", deleted: "Deleted", renamed: "Renamed" };

/** "Edited" + "app.tsx". `mono`: the object is code. */
export function toolLabel(tool: ToolCall): { verb: string; object: string; mono: boolean } {
  const tense = tool.status === "running" ? 0 : tool.status === "done" ? 1 : 2;
  if (tool.kind === "plan") return { verb: tool.plan.length ? "Updated the plan" : tool.target ? "Updated a task" : "Checked the plan", object: tool.plan.length ? `${tool.plan.filter((p) => p.state === "done").length} of ${tool.plan.length} done` : tool.target && !/^\d+$/.test(tool.target) ? tool.target : "", mono: false };
  if (tool.kind === "question") return { verb: "Asked a question", object: "", mono: false };
  if (isWait(tool)) return { verb: tense === 0 ? "Waiting for results" : "Waited for results", object: "", mono: false };
  if (isScript(tool)) return { verb: tool.title ?? ["Running", "Ran", "Tried to run"][tense]!, object: tool.title ? "" : "a script", mono: false };
  if (tool.kind === "mcp" || tool.kind === "other") return { verb: ["Using", "Used", "Tried to use"][tense]!, object: tool.title ? `${tool.name} · ${tool.title}` : tool.target ? `${tool.name} · ${tool.target}` : tool.name, mono: false };
  const verb = VERBS[tool.kind][tense]!;
  if (tool.kind === "command") return tool.title ? { verb: tool.title, object: "", mono: false } : { verb, object: (tool.command ?? "a command").split("\n")[0]!, mono: !!tool.command };
  if (tool.kind === "edit") return { verb: tense === 1 && tool.files.length === 1 ? CHANGE_VERB[tool.files[0]!.change] : verb, object: tool.files.length > 1 ? count(tool.files.length, "file") : tool.target ? fileName(tool.target) : "a file", mono: false };
  if (tool.kind === "read" || tool.kind === "list") return { verb, object: tool.target ? fileName(tool.target) : tool.kind === "read" ? "a file" : "files", mono: false };
  return { verb, object: tool.target ?? (tool.kind === "agent" ? tool.name : "something"), mono: tool.kind === "search" };
}

/** "Ran 3 commands, edited 2 files, read 4 files". What failed is counted at the end. */
export function stepsLabel(steps: readonly Step[]): string {
  const tools = steps.flatMap((s) => (s.type === "tool" ? [s.tool] : []));
  if (tools.length === 1 && steps.length === 1) { const l = toolLabel(tools[0]!); return [l.verb, l.object].filter(Boolean).join(" "); }
  const of = (kind: ToolKind) => tools.filter((t) => t.kind === kind && t.status !== "declined");
  const files = (kind: "read" | "edit") => new Set(of(kind).flatMap((t) => (t.files.length ? t.files.map((f) => f.path) : [t.target ?? t.name]))).size;
  const scripts = of("other").filter(isScript).length;
  const other = of("mcp").length + of("other").length - scripts;
  const parts = [
    files("edit") && `edited ${count(files("edit"), "file")}`,
    of("command").length + scripts && `ran ${count(of("command").length + scripts, "command")}`,
    files("read") && `read ${count(files("read"), "file")}`,
    of("search").length + of("list").length && `searched ${times(of("search").length + of("list").length)}`,
    of("web").length && `looked up ${count(of("web").length, "page")}`,
    of("agent").length && `worked with agents ${times(of("agent").length)}`,
    other && `used ${count(other, "tool")}`,
    of("plan").length && "updated the plan",
  ].filter((p): p is string => !!p);
  const ended = (["failed", "declined"] as const).map((s) => [s, tools.filter((t) => t.status === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`);
  if (!parts.length && ended.length) return ended.join(", ");
  if (!parts.length) { const note = steps.find((s) => s.type === "note"); return note && steps.length === 1 ? note.text : note ? count(steps.length, "update") + " while working" : "Thought about it"; }
  return capital([...parts.slice(0, 4), ...ended].join(", "));
}

/** What is happening right now, from the newest step. */
export function liveLabel(steps: readonly Step[]): string {
  const now = [...steps].reverse().find((s) => s.type === "tool" && s.tool.status === "running") ?? steps[steps.length - 1];
  if (!now || now.type === "thinking") return "Thinking";
  if (now.type === "note") return now.text;
  // What it waits for says more than that it waits.
  const script = isWait(now.tool) ? [...steps].reverse().find((s) => s.type === "tool" && isScript(s.tool)) : undefined;
  const l = toolLabel(script?.type === "tool" ? script.tool : now.tool);
  return [l.verb, l.object].filter(Boolean).join(" ");
}
