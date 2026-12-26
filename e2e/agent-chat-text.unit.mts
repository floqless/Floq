import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "../src/lib/markdown-lite.ts";

test("chat breaks keep single newlines; paragraphs still split", () => {
  assert.equal(markdownToHtml("Status: done\nFiles: a.ts", { breaks: true }), "<p>Status: done<br>Files: a.ts</p>");
  assert.equal(markdownToHtml("one\ntwo"), "<p>one two</p>");
});

test("asterisks inside paths and globs are not italics; real emphasis still is", () => {
  const html = markdownToHtml("node --test test/inbox*.test.mts and e2e/*.unit.mts");
  assert.ok(!html.includes("<em>"), html);
  assert.match(markdownToHtml("this is *important* now"), /<em>important<\/em>/);
  assert.match(markdownToHtml("**bold** text"), /<strong>bold<\/strong>/);
});

import { chatBlocks, looksLikeCommand, nextWaiting, type ChatMessage } from "../src/components/inbox/chat-model.ts";
import { agentPreviewText, normalizeAgentText, splitPlan, splitRelayedMessage } from "../src/components/inbox/agent-text.ts";

test("literal \\n from shell arguments become line breaks", () => {
  assert.equal(normalizeAgentText("Handoff\\nStatus: done"), "Handoff\nStatus: done");
  assert.equal(normalizeAgentText("real\nbreak and C:\\notes"), "real\nbreak and C:\\notes");
});

test("relayed agent messages show the text and the sender", () => {
  const r = splitRelayedMessage("[Message from agent Floq Orchestrator (session f5c99767-acbe-4949-b0a2-3bf68d66d854)] Please commit. (Reply path: floq ask f5c99767-acbe-4949-b0a2-3bf68d66d854 \"your reply\" --no-wait)");
  assert.deepEqual(r, { from: "Floq Orchestrator", text: "Please commit." });
  assert.deepEqual(splitRelayedMessage("plain"), { from: null, text: "plain" });
});

test("list previews are one plain line", () => {
  assert.equal(agentPreviewText("Handoff\\nStatus: Done; local commit 29c19b6"), "Handoff Status: Done; local commit 29c19b6");
  assert.equal(agentPreviewText("## Done\n- **Fixed** the `api` route"), "Done Fixed the api route");
  assert.equal(agentPreviewText("[Message from agent Lead (session f5c99767-acbe-4949-b0a2-3bf68d66d854)] Ship it. (Reply path: floq ask x \"y\" --no-wait)"), "Lead: Ship it.");
});

test("a plan is a run of two or more tasks; the text around it stays", () => {
  assert.deepEqual(splitPlan("Here is the plan:\n- [x] Read **files**\n- [ ] Write `code`\nOk?"), { before: "Here is the plan:", steps: [{ done: true, text: "Read files" }, { done: false, text: "Write code" }], after: "Ok?" });
  assert.deepEqual(splitPlan("- [ ] one task"), { before: "- [ ] one task", steps: [], after: "" });
});

const say = (id: string, kind: string, direction: ChatMessage["direction"], over: Partial<ChatMessage> = {}): ChatMessage => ({ id, kind, eventKind: null, body: id, status: null, direction, createdAt: "2026-12-16T10:00:00.000Z", data: null, ...over });
test("a conversation folds working reports and tells other agents apart", () => {
  const blocks = chatBlocks([
    say("1", "message", "user"), say("2", "progress", null, { status: "working" }), say("3", "progress", null, { status: "working" }), say("4", "progress", null, { status: "done" }),
    say("5", "message", "agent", { data: { fromId: "x", fromTitle: "Reviewer" } }), say("6", "approval", "agent", { status: "pending" }), say("7", "progress", null, { status: "working", eventKind: "question" }),
    say("8", "message", "agent", { body: "[Message from agent Lint (session 3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11)] Hi" }),
  ]);
  assert.deepEqual(blocks.map((b) => b.type), ["mine", "work", "agent", "relayed", "request", "agent", "relayed"]);
  assert.equal(blocks[1]!.type === "work" && blocks[1]!.messages.length, 2);
  assert.deepEqual(blocks.flatMap((b) => (b.type === "relayed" ? [[b.from, b.fromId]] : [])), [["Reviewer", "x"], ["Lint", null]]);
});

test("a command is not a sentence", () => {
  for (const yes of ["git push origin main", "npm publish", "./deploy.sh prod", "$ rm -rf dist"]) assert.equal(looksLikeCommand(yes), true, yes);
  for (const no of ["Restart the shop server", "Push the migration to production", ""]) assert.equal(looksLikeCommand(no), false, no);
});

test("Next goes on after the open row, starts over, and stops when nothing else waits", () => {
  const rows = [{ rowId: "a" }, { rowId: "b" }, { rowId: "c" }];
  assert.equal(nextWaiting(rows, "a")?.rowId, "b");
  assert.equal(nextWaiting(rows, "c")?.rowId, "a");
  assert.equal(nextWaiting(rows, "other")?.rowId, "a");
  assert.equal(nextWaiting([{ rowId: "a" }], "a"), null);
  assert.equal(nextWaiting([], null), null);
});
