import assert from "node:assert/strict";
import test from "node:test";
import { groupBlocks, markMentions, mentionAt, mentionChoices, mentionedMembers, mentionSlots, splitMentions } from "../src/lib/project-group.ts";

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
