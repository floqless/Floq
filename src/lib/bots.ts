/** Bots: lasting teammates, and the conversations (ordinary agent sessions with a botId) they have. Pure and React free: runs under plain node tests. */
import { isErroredSession, isWorkingSession } from "./project-status.ts";
import type { Bot, BotTemplate, SessionSummary } from "@/lib/runtime/types";

export const BOTS_CAPABILITY = "bots";
/** The page of a bot that does not exist yet: `navigate("bot", NEW_BOT)`. */
export const NEW_BOT = "new";
export const BOT_LIMITS = { name: 40, job: 80, instructions: 8000 } as const;

export type BotState = "request" | "question" | "working" | "starting" | "failed" | "ready" | /** Recruited for a task and sent away since; its conversations are kept. */ "dismissed";
export interface BotRow { bot: Bot; state: BotState; /** Newest activity first; without removed ones, except for a dismissed agent: it has only those. */ conversations: SessionSummary[]; /** The conversation the state is about. */ focus: SessionSummary | null }
export interface Asks { requests: ReadonlySet<string>; questions: ReadonlySet<string> }

const time = (value: string | null | undefined) => (value ? Date.parse(value) || 0 : 0);
/** When something last happened in a conversation, as far as the session list tells. */
export const lastActivity = (s: Pick<SessionSummary, "createdAt" | "startedAt" | "endedAt">): number => Math.max(time(s.createdAt), time(s.startedAt), time(s.endedAt));

/** A bot's conversations, the latest first. */
export function botConversations(botId: string, sessions: readonly SessionSummary[]): SessionSummary[] {
  return sessions.filter((s) => s.botId === botId && !s.archived).sort((a, b) => lastActivity(b) - lastActivity(a));
}

const LIVE: Exclude<BotState, "failed" | "ready" | "dismissed">[] = ["request", "question", "working", "starting"];

export function conversationState(s: SessionSummary, asks: Asks): BotState {
  return asks.requests.has(s.id) ? "request"
    : asks.questions.has(s.id) ? "question"
    : isWorkingSession(s) ? "working"
    : s.state === "starting" ? "starting"
    : isErroredSession(s) ? "failed"
    : "ready";
}

/** Conversations at work at the last look, and the ones that ended their work since the user last opened them. */
export interface Finishes { working: ReadonlySet<string>; finished: ReadonlySet<string> }
export const NO_FINISHES: Finishes = { working: new Set(), finished: new Set() };

/** The next look at the session list. `viewing`: the conversation on screen, which the user sees finish. Returns `before` when nothing changed. */
export function trackFinishes(before: Finishes, sessions: readonly SessionSummary[], viewing: string | null): Finishes {
  const working = new Set<string>();
  const finished = new Set<string>();
  for (const s of sessions) {
    if (!s.botId || s.archived) continue;
    if (isWorkingSession(s)) working.add(s.id);
    else if (s.id !== viewing && !isErroredSession(s) && (before.working.has(s.id) || before.finished.has(s.id))) finished.add(s.id);
  }
  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));
  return same(working, before.working) && same(finished, before.finished) ? before : { working, finished };
}

/**
 * A bot's blank start page is open until a chat starts, also when it starts somewhere else: in a group, on the canvas, by another agent.
 * Then the bot opens on that chat. `before`: the chats each bot had when its blank page was chosen. The page on screen stays, the user may be writing on it.
 */
export function settleBlank(open: Record<string, string | null>, before: ReadonlyMap<string, ReadonlySet<string>>, sessions: readonly SessionSummary[], onScreen: string | null): { open: Record<string, string | null>; blank: Map<string, ReadonlySet<string>> } {
  const blank = new Map<string, ReadonlySet<string>>();
  const next = { ...open };
  let changed = false;
  for (const botId of Object.keys(open)) {
    if (open[botId] !== null) continue;
    const ids = botConversations(botId, sessions).map((s) => s.id);
    const had = before.get(botId) ?? new Set(ids);
    if (botId !== onScreen && ids.some((id) => !had.has(id))) { delete next[botId]; changed = true; }
    else blank.set(botId, had);
  }
  return { open: changed ? next : open, blank };
}

/** What the user must know first wins. An old failure is history: only the latest conversation can make a bot "failed". `archived`: conversations that were removed or whose agent was dismissed. */
export function botRow(bot: Bot, sessions: readonly SessionSummary[], asks: Asks, archived: readonly SessionSummary[] = []): BotRow {
  const conversations = botConversations(bot.id, sessions);
  if (bot.recruitedBy && !conversations.length) {
    const kept = archived.filter((s) => s.botId === bot.id).sort((a, b) => lastActivity(b) - lastActivity(a));
    if (kept.length) return { bot, state: "dismissed", conversations: kept, focus: kept[0] };
  }
  const states = conversations.map((s) => conversationState(s, asks));
  for (const state of LIVE) {
    const at = states.indexOf(state);
    if (at >= 0) return { bot, state, conversations, focus: conversations[at] };
  }
  return { bot, state: states[0] === "failed" ? "failed" : "ready", conversations, focus: conversations[0] ?? null };
}

/** Bots keep their place (oldest first), so a row never moves under the pointer. */
export function botRows(bots: readonly Bot[], sessions: readonly SessionSummary[], asks: Asks, archived: readonly SessionSummary[] = []): BotRow[] {
  return bots.map((bot) => botRow(bot, sessions, asks, archived));
}

/** An agent that a bot brought in for a task, told apart from the bots the user made. Undefined for those. */
export const recruitedBy = (bot: Pick<Bot, "recruitedBy"> | undefined, bots: readonly Bot[]): string | undefined =>
  bot?.recruitedBy ? `Recruited by ${bots.find((b) => b.id === bot.recruitedBy)?.name ?? "a bot"}` : undefined;

/** For "Who should do it?": the bots used last come first, the ones never used keep their order after them. */
export function byLastUsed(bots: readonly Bot[], sessions: readonly SessionSummary[]): Bot[] {
  const used = new Map<string, number>();
  for (const s of sessions) if (s.botId) used.set(s.botId, Math.max(used.get(s.botId) ?? 0, lastActivity(s)));
  return [...bots].sort((a, b) => (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0));
}

/** Name of the agent behind a session: its bot, or the session's own title. */
export const agentName = (session: Pick<SessionSummary, "title" | "botId">, bots: readonly Bot[]): string => bots.find((b) => b.id === session.botId)?.name ?? session.title;

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "") || text.slice(0, max - 1)}…`);

/** A conversation is named after what was asked first. Undefined without a message: the runtime then uses the bot's name. */
export function titleFromMessage(message: string): string | undefined {
  const line = message.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean);
  return line ? cut(line, 60) : undefined;
}

/** A title that only repeats the bot's name says nothing in the bot's own list. */
export const conversationName = (session: Pick<SessionSummary, "title">, bot: Pick<Bot, "name">): string => {
  const title = session.title.trim();
  return title && title !== bot.name ? title : "Untitled conversation";
};

// --- the form ---

export interface BotText { name: string; job: string; instructions: string }
const FIELDS = ["name", "job", "instructions"] as const;

/** Teammates have names, not job titles. The first one still free is suggested. */
const NAMES: Record<string, string[]> = {
  assistant: ["Nova", "Milo", "Iris"], builder: ["Forge", "Rivet", "Mason"], reviewer: ["Lint", "Hawk", "Argus"],
  researcher: ["Radar", "Scout", "Sage"], planner: ["Atlas", "Juno", "Pilot"], tester: ["Probe", "Pixel", "Dash"],
};

/** "Builder", then "Builder 2": two teammates with one name cannot be told apart. */
export function freeName(name: string, bots: readonly Pick<Bot, "name">[]): string {
  const taken = new Set(bots.map((b) => b.name.trim().toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const next = `${name.slice(0, BOT_LIMITS.name - ` ${n}`.length)} ${n}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

export const templateText = (template: BotTemplate, bots: readonly Pick<Bot, "name">[]): BotText => {
  const names = NAMES[template.id] ?? [template.name];
  const taken = new Set(bots.map((b) => b.name.trim().toLowerCase()));
  return { name: names.find((n) => !taken.has(n.toLowerCase())) ?? freeName(names[0], bots), job: template.job, instructions: template.instructions };
};

/** Fills in a template without losing what the user wrote: only empty fields and fields that still hold the last template's text change. */
export function applyTemplate(current: BotText, last: BotText | null, next: BotText): { text: BotText; /** Fields that kept the user's own text. */ kept: (keyof BotText)[] } {
  const text = { ...current };
  const kept: (keyof BotText)[] = [];
  for (const field of FIELDS) {
    if (!current[field].trim() || current[field] === last?.[field]) text[field] = next[field];
    else if (current[field] !== next[field]) kept.push(field);
  }
  return { text, kept };
}

/** What stops the form from being saved, per field. */
export function botProblems(text: BotText): Partial<Record<keyof BotText, string>> {
  const problems: Partial<Record<keyof BotText, string>> = {};
  if (!text.name.trim()) problems.name = "Give your bot a name.";
  for (const field of FIELDS) if (text[field].trim().length > BOT_LIMITS[field]) problems[field] = `Use at most ${BOT_LIMITS[field].toLocaleString("en-US")} characters.`;
  return problems;
}

// --- first words ---

const STARTERS: { match: RegExp; lines: [string, string, string] }[] = [
  { match: /review/i, lines: ["Review the changes on this branch", "Look for bugs in the last commit", "Which part of this code is the riskiest?"] },
  { match: /\btest/i, lines: ["Run the tests and explain what fails", "Find important code without tests", "Write tests for the last change"] },
  { match: /research|investigat/i, lines: ["Explain how this project is built", "Compare two ways to do something", "Find where a feature is implemented"] },
  { match: /\bplan/i, lines: ["Plan the next feature with me", "Split a big task into steps", "What should we do first here?"] },
  { match: /build|cod(e|ing)|develop|engineer/i, lines: ["Fix a bug I describe", "Add a small feature", "Clean up a file that got messy"] },
];
const GENERAL: [string, string, string] = ["Give me a tour of this project", "What changed here lately?", "Help me with a small fix"];

/** Three things to say first, chosen by what the bot is for. The job counts before the name. */
export function starters(bot: Pick<Bot, "name" | "job">): string[] {
  for (const text of [bot.job, bot.name]) {
    const hit = STARTERS.map((s) => ({ s, at: text.search(s.match) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at)[0];
    if (hit) return [...hit.s.lines];
  }
  return [...GENERAL];
}

// --- what the lists say ---

/** One short line under a bot's name. */
export function statusLine(row: BotRow): string {
  switch (row.state) {
    case "request": return "Waiting for your OK";
    case "question": return "Asks a question";
    case "working": { const name = row.focus && conversationName(row.focus, row.bot); return name && name !== "Untitled conversation" ? name : "Working"; }
    case "starting": return "Starting";
    case "failed": return "Stopped with an error";
    case "dismissed": return "Dismissed";
    default: return row.bot.job || "Ready";
  }
}
export const waitsForUser = (state: string): boolean => state === "request" || state === "question";

/** The agents a bot works with right now or lately: those its conversations started, and the one that started them. */
export function partners(conversations: readonly SessionSummary[], sessions: readonly SessionSummary[], max = 4): SessionSummary[] {
  const own = new Set(conversations.map((s) => s.id));
  const parents = new Set(conversations.map((s) => s.parentSessionId));
  const seen = new Set<string>();
  return sessions
    .filter((s) => !s.archived && s.provider !== "shell" && !own.has(s.id) && (parents.has(s.id) || (s.parentSessionId != null && own.has(s.parentSessionId))))
    .sort((a, b) => lastActivity(b) - lastActivity(a))
    .filter((s) => { const who = s.botId ?? s.id; if (seen.has(who)) return false; seen.add(who); return true; })
    .slice(0, max);
}
