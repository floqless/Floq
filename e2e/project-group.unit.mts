import assert from "node:assert/strict";
import test from "node:test";
import { groupBlocks, markMentions, mentionAt, mentionChoices, mentionedMembers, mentionSlots, splitMentions, withSteered } from "../src/lib/project-group.ts";

const member = (name: string) => ({ id: name, name, botId: name, sessionId: null, provider: "claude" as const });
const people = [member("Nova"), member("Nova Two"), member("Rex")];

test("a name is being written after an @ that starts a word", () => {
  assert.deepEqual(mentionAt("hi @no", 6), { from: 3, query: "no" });
  assert.deepEqual(mentionAt("@", 1), { from: 0, query: "" });
  assert.equal(mentionAt("me@no", 5), null);
  assert.equal(mentionAt("@no\nx", 5), null);
  assert.equal(mentionAt("@ no", 4), null);
});
test("choices match the start of any word of a name, and everyone is one of them", () => {
  assert.deepEqual(mentionChoices(people, "tw"), ["Nova Two"]);
  assert.deepEqual(mentionChoices(people, ""), ["Nova", "Nova Two", "Rex", "everyone"]);
  assert.deepEqual(mentionChoices([member("Nova")], ""), ["Nova"]);
});
test("names stand out, the longest one, and code is left alone", () => {
  assert.equal(markMentions("@Nova Two, see `@Rex` and @rex!", people), "**@Nova Two**, see `@Rex` and **@rex**!");
  assert.equal(markMentions("mail me@rex.io", people), "mail me@rex.io");
});
test("a line splits into text and members", () => {
  assert.deepEqual(splitMentions("hi @nova two, ask @Rex", people), [{ text: "hi " }, { text: "@Nova Two", name: "Nova Two" }, { text: ", ask " }, { text: "@Rex", name: "Rex" }]);
  assert.deepEqual(splitMentions("", people), []);
  assert.deepEqual(mentionedMembers("@Rex @everyone @rex", people).map((m) => m.name), ["Rex"]);
});
test("only names of the group become a place for a chip", () => {
  assert.equal(mentionSlots("<strong>@rex</strong> <strong>@Bob</strong> <strong>Rex</strong>", people), '<span data-mention="Rex"></span> <strong>@Bob</strong> <strong>Rex</strong>');
  assert.equal(mentionSlots("<strong>@A&amp;&quot;B</strong>", [member('A&"B')]), '<span data-mention="A&amp;&quot;B"></span>');
});
test("one speaker's messages close together are one block", () => {
  const m = (id: string, authorId: string | null, at: string, threadId: string | null = null) => ({ id, seq: 1, authorKind: authorId ? "agent" as const : "user" as const, authorId, body: id, mentions: [], createdAt: at, threadId });
  const blocks = groupBlocks([m("a", null, "2026-01-01T12:00:00Z"), m("b", "x", "2026-01-01T12:01:00Z"), m("c", "x", "2026-01-01T12:02:00Z"), m("t", "x", "2026-01-01T12:02:30Z", "thread"), m("d", "x", "2026-01-01T12:20:00Z"), m("e", "y", "2026-01-01T12:20:10Z")]);
  assert.deepEqual(blocks.map((b) => b.messages.map((x) => x.id)), [["a"], ["b", "c"], ["d"], ["e"]]);
});

test("a message written during the work stands after the work done until then", () => {
  const nova = { ...member("Nova"), sessionId: "s" }, rex = { ...member("Rex"), sessionId: "r" };
  const at = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();
  const said = (seq: number, body: string, authorId: string | null = null) => ({ id: `m${seq}`, seq, authorKind: authorId ? "agent" as const : "user" as const, authorId, body, mentions: [], createdAt: at(seq) });
  const turn = (id: string, n: number) => ({ id, at: at(n), blocks: [1] });
  const place = (messages: ReturnType<typeof said>[], turns: ReturnType<typeof turn>[], posted: string[] = []) => withSteered(messages, new Map([["s", turns]]), [nova, rex], (_, t) => posted.includes(t.id)).messages.map((m) => m.id);
  // Not read yet, then read, then answered.
  assert.deepEqual(place([said(1, "@Nova find"), said(9, "and install")], [turn("a", 2)]), ["m1", "turn:s:a", "m9"]);
  assert.deepEqual(place([said(1, "@Nova find"), said(9, "and install")], [turn("a", 2), turn("b", 11)]), ["m1", "turn:s:a", "m9"]);
  assert.deepEqual(place([said(1, "@Nova find"), said(9, "and install"), said(20, "Done", "s")], [turn("a", 2), turn("b", 11)], ["b"]), ["m1", "turn:s:a", "m9", "m20"]);
  // Nothing added, a word to someone else, or work an answer shows: no piece.
  assert.deepEqual(place([said(1, "@Nova find")], [turn("a", 2)]), ["m1"]);
  assert.deepEqual(place([said(1, "@Nova find"), said(9, "@Rex hi")], [turn("a", 2)]), ["m1", "m9"]);
  assert.deepEqual(place([said(1, "@Nova find"), said(5, "Found", "s"), said(9, "thanks")], [turn("a", 2)], ["a"]), ["m1", "m5", "m9"]);
});

test("a sleeping member that wakes to other news keeps that work on the screen when it reads the group", () => {
  const nova = { ...member("Nova"), sessionId: "s" };
  const at = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();
  const chat = [{ id: "m1", seq: 1, authorKind: "user" as const, authorId: null, body: "@Nova go on", mentions: [], createdAt: at(1) }];
  const place = (second: object) => withSteered(chat, new Map([["s", [{ id: "report", at: at(6), blocks: [1] }, { id: "read", at: at(30), blocks: [1], ...second }]]]), [nova], () => false, new Set(["s"])).messages.map((m) => m.id);
  assert.deepEqual(place({ group: true }), ["m1", "turn:s:report"]);
  assert.deepEqual(place({}), ["m1"]);
});

test("what the user wrote to a member directly stays in the group, with the work and the answer", () => {
  const nova = { ...member("Nova"), sessionId: "s" };
  const at = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();
  const said = (seq: number, body: string, authorId: string | null = null) => ({ id: `m${seq}`, seq, authorKind: authorId ? "agent" as const : "user" as const, authorId, body, mentions: [], createdAt: at(seq) });
  const turn = (id: string, n: number, direct?: string) => ({ id, at: at(n), blocks: [1], direct });
  const chat = [said(1, "nice"), said(3, "Glad you like it", "s")];
  const place = (turns: ReturnType<typeof turn>[], posted: string[] = [], running: string[] = []) => withSteered(chat, new Map([["s", turns]]), [nova], (_, t) => posted.includes(t.id), new Set(running));
  const done = place([turn("a", 2), turn("b", 9, "why not all?")], ["a"]);
  assert.deepEqual(done.messages.map((m) => [m.id, m.authorKind, m.body]), [["m1", "user", "nice"], ["m3", "agent", "Glad you like it"], ["told:s:b", "user", "why not all?"], ["turn:s:b", "agent", ""]]);
  assert.deepEqual([...done.pieces.keys()], ["turn:s:b"]);
  // At work: the message is there, the work shows below as it happens. The next turn changes nothing about it.
  assert.deepEqual(place([turn("a", 2), turn("b", 9, "why?")], ["a"], ["s"]).messages.map((m) => m.id), ["m1", "m3", "told:s:b"]);
  assert.deepEqual(place([turn("a", 2), turn("b", 9, "why?"), turn("c", 12, "ok")], ["a"], ["s"]).messages.map((m) => m.id), ["m1", "m3", "told:s:b", "turn:s:b", "told:s:c"]);
  // The task of a recruit, and what came before the group, are not part of it.
  assert.deepEqual(place([turn("task", 2, "Do this")]).messages.map((m) => m.id), ["m1", "m3"]);
  assert.deepEqual(place([turn("x", -9), turn("early", -5, "hello")]).messages.map((m) => m.id), ["m1", "m3"]);
});

test("reports of helpers that follow each other are one row, apart from the bots", async () => {
  const { foldHelpers } = await import("../src/lib/project-group.ts");
  const b = (key: string, kind: string, authorId: string | null) => ({ key, kind, authorId });
  const rows = foldHelpers([b("1", "user", null), b("2", "agent", "win"), b("3", "agent", "gpu"), b("4", "agent", "nova"), b("5", "agent", "win"), b("6", "system", "win")], (id) => id === "win" || id === "gpu");
  assert.deepEqual(rows.map((r) => [r.helpers, r.blocks.map((x) => x.key).join("")]), [[false, "1"], [true, "23"], [false, "4"], [true, "5"], [false, "6"]]);
});
