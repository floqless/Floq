// Run: node --experimental-strip-types --test e2e/bots.unit.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentName, applyTemplate, botProblems, botRow, botRows, byLastUsed, conversationName, freeName, partners, starters, statusLine, templateText, titleFromMessage } from "../src/lib/bots.ts";

const bot = (id: string, extra = {}) => ({ id, name: id.toUpperCase(), job: "", instructions: "", avatarSeed: id, provider: "claude", model: null, effort: null, canRecruit: true, projectId: null, createdAt: "", updatedAt: "", ...extra }) as never;
const s = (id: string, botId: string | null, state: string, min: number, extra = {}) => ({ id, botId, title: id, provider: "claude", state, createdAt: new Date(min * 60000).toISOString(), startedAt: null, endedAt: null, exitCode: null, ...extra }) as never;
const none = { requests: new Set<string>(), questions: new Set<string>() };

test("a bot's row says what the user must know first and points at that conversation", () => {
  const sessions = [s("old", "a", "running", 1), s("busy", "a", "running", 3, { activity: "working" }), s("other", "b", "running", 9), s("plain", null, "running", 9), s("gone", "a", "sleeping", 9, { archived: true })];
  const working = botRow(bot("a"), sessions, none);
  assert.equal(working.state, "working");
  assert.deepEqual(working.conversations.map((c) => c.id), ["busy", "old"]);
  const asks = botRow(bot("a"), sessions, { requests: new Set(), questions: new Set(["old"]) });
  assert.deepEqual([asks.state, asks.focus?.id], ["question", "old"]);
  const both = botRow(bot("a"), sessions, { requests: new Set(["busy"]), questions: new Set(["old"]) });
  assert.deepEqual([both.state, both.focus?.id], ["request", "busy"]);
});

test("only the latest conversation makes a bot failed; without conversations it is ready", () => {
  assert.equal(botRow(bot("a"), [s("x", "a", "failed", 5), s("y", "a", "sleeping", 1)], none).state, "failed");
  assert.equal(botRow(bot("a"), [s("x", "a", "failed", 1), s("y", "a", "sleeping", 5)], none).state, "ready");
  assert.deepEqual(botRow(bot("a"), [], none), { bot: bot("a"), state: "ready", conversations: [], focus: null });
});

test("bots keep their order in the sidebar; the picker puts the last used first", () => {
  const bots = [bot("a"), bot("b"), bot("c"), bot("d")];
  const sessions = [s("1", "c", "sleeping", 5), s("2", "b", "running", 9, { activity: "working" })];
  assert.deepEqual(botRows(bots, sessions, none).map((r) => r.bot.id), ["a", "b", "c", "d"]);
  assert.deepEqual(byLastUsed(bots, sessions).map((b) => b.id), ["b", "c", "a", "d"]);
});

test("names: the bot for an agent, the first message for a conversation", () => {
  assert.equal(agentName(s("Fix login", "a", "running", 1), [bot("a")]), "A");
  assert.equal(agentName(s("Fix login", "deleted", "running", 1), [bot("a")]), "Fix login");
  assert.equal(titleFromMessage("\n  Fix   the login test\nand more"), "Fix the login test");
  assert.equal(titleFromMessage(" \n "), undefined);
  const long = titleFromMessage("Please look at the checkout page and tell me why the total is wrong for some orders")!;
  assert.ok(long.length <= 60 && long.endsWith("…") && !long.includes("  "), long);
  assert.equal(titleFromMessage("x".repeat(90))!.length, 60);
  assert.equal(conversationName({ title: "A" }, { name: "A" }), "Untitled conversation");
  assert.equal(conversationName({ title: "Fix login" }, { name: "A" }), "Fix login");
});

test("another template never overwrites what the user wrote", () => {
  const first = { name: "Assistant", job: "Helps", instructions: "Be kind." };
  const next = { name: "Reviewer", job: "Reviews", instructions: "Be strict." };
  assert.deepEqual(applyTemplate({ name: "", job: "", instructions: "" }, null, first), { text: first, kept: [] });
  assert.deepEqual(applyTemplate(first, first, next), { text: next, kept: [] });
  assert.deepEqual(applyTemplate({ ...first, name: "Robin" }, first, next), { text: { ...next, name: "Robin" }, kept: ["name"] });
});

test("the form: free names, limits and required name", () => {
  const bots = [{ name: "Builder" }, { name: "builder 2" }];
  assert.equal(freeName("Builder", bots), "Builder 3");
  assert.equal(freeName("Tester", bots), "Tester");
  assert.ok(freeName("x".repeat(40), [{ name: "x".repeat(40) }]).length <= 40);
  assert.equal(templateText({ id: "b", name: "Builder", job: "j", instructions: "i", summary: "s" }, bots).name, "Builder 3");
  const builder = { id: "builder", name: "Builder", job: "j", instructions: "i", summary: "s" };
  assert.equal(templateText(builder, []).name, "Forge");
  assert.equal(templateText(builder, [{ name: "forge" }]).name, "Rivet");
  assert.equal(templateText(builder, ["Forge", "Rivet", "Mason"].map((name) => ({ name }))).name, "Forge 2");
  assert.deepEqual(botProblems({ name: "Robin", job: "", instructions: "" }), {});
  assert.deepEqual(Object.keys(botProblems({ name: " ", job: "x".repeat(81), instructions: "x".repeat(8001) })), ["name", "job", "instructions"]);
});

test("starters follow the job, then the name", () => {
  assert.match(starters({ name: "Robin", job: "Reviews changes before they ship" })[0], /Review/);
  assert.match(starters({ name: "Tester", job: "" })[0], /tests/);
  assert.equal(starters({ name: "Robin", job: "" }).length, 3);
});

test("the line under a name says the state, or what the bot is for", () => {
  const line = (sessions: never[], asks = none) => statusLine(botRow(bot("a", { job: "Builder" }), sessions, asks));
  assert.equal(line([]), "Builder");
  assert.equal(line([s("Rate limits", "a", "running", 1, { activity: "working" })]), "Rate limits");
  assert.equal(line([s("x", "a", "running", 1)], { ...none, questions: new Set(["x"]) }), "Asks a question");
  assert.equal(line([s("x", "a", "failed", 1, { exitCode: 1 })]), "Stopped with an error");
});

test("partners are the helpers a bot started and the agent that started it, each once", () => {
  const own = s("own", "a", "running", 5, { parentSessionId: "boss" });
  const all = [own, s("boss", null, "running", 1), s("h1", "b", "exited", 2, { parentSessionId: "own" }), s("h2", "b", "running", 3, { parentSessionId: "own" }), s("stranger", null, "running", 9), s("child", "a", "running", 9, { parentSessionId: "boss" })];
  assert.deepEqual(partners([own], all).map((x) => x.id), ["h2", "boss"]);
});

test("a chat that ends its work while the user is elsewhere stays marked until it is opened", async () => {
  const { NO_FINISHES, trackFinishes } = await import("../src/lib/bots.ts");
  const chat = (id: string, activity: string, more: object = {}) => ({ id, botId: "b", state: "running", activity, ...more }) as never;
  const working = trackFinishes(NO_FINISHES, [chat("a", "working"), chat("b", "idle")], null);
  assert.deepEqual([...working.finished], []);
  const done = trackFinishes(working, [chat("a", "idle"), chat("b", "idle")], null);
  assert.deepEqual([...done.finished], ["a"], "a chat that never worked is not news");
  assert.equal(trackFinishes(done, [chat("a", "idle"), chat("b", "idle")], null), done, "nothing changed, nothing to draw");
  assert.deepEqual([...trackFinishes(done, [chat("a", "idle")], "a").finished], [], "opened");
  assert.deepEqual([...trackFinishes(working, [chat("a", "idle")], "a").finished], [], "the user saw it finish");
  assert.deepEqual([...trackFinishes(done, [chat("a", "working")], null).finished], [], "at work again");
  assert.deepEqual([...trackFinishes(working, [chat("a", "idle", { state: "exited", exitCode: 1 })], null).finished], [], "a failure is not a finish");
  assert.deepEqual([...trackFinishes(done, [], null).finished], [], "removed");
});

test("a recruited agent without a chat of its own left is dismissed, and its last chat can still be read", () => {
  const scout = bot("a", { recruitedBy: "n" });
  const gone = [s("old", "a", "sleeping", 1, { archived: true }), s("last", "a", "sleeping", 5, { archived: true }), s("else", "b", "sleeping", 9, { archived: true })];
  const row = botRow(scout, [], none, gone);
  assert.deepEqual([row.state, row.focus?.id, row.conversations.map((c) => c.id)], ["dismissed", "last", ["last", "old"]]);
  assert.equal(statusLine(row), "Dismissed");
  // At work again, only just recruited, or a bot of the user whose chats were removed: not dismissed.
  assert.equal(botRow(scout, [s("now", "a", "running", 9)], none, gone).state, "ready");
  assert.equal(botRow(scout, [], none, []).state, "ready");
  assert.deepEqual([botRow(bot("a"), [], none, gone).state, botRow(bot("a"), [], none, gone).conversations], ["ready", []]);
});

test("a bot's blank start page gives way to a chat that started somewhere else", async () => {
  const { settleBlank } = await import("../src/lib/bots.ts");
  // A bot was just made: its page is blank, then a message in a group starts its first chat.
  const made = settleBlank({ a: null, b: "kept" }, new Map(), [], "a");
  assert.equal(made.open.a, null);
  const chat = [s("group", "a", "running", 5)];
  assert.deepEqual(settleBlank(made.open, made.blank, chat, null).open, { b: "kept" });
  // While the user is on the blank page it stays, and gives way once they left.
  const writing = settleBlank(made.open, made.blank, chat, "a");
  assert.equal(writing.open, made.open);
  assert.deepEqual(settleBlank(writing.open, writing.blank, chat, null).open, { b: "kept" });
  // "New chat" on a bot that already has chats stays blank until another one starts.
  const again = settleBlank({ a: null }, new Map(), chat, "a");
  assert.equal(settleBlank(again.open, again.blank, chat, null).open.a, null);
  assert.deepEqual(settleBlank(again.open, again.blank, [...chat, s("second", "a", "running", 9)], null).open, {});
});
