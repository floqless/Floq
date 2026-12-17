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

import { agentPreviewText, normalizeAgentText, splitRelayedMessage } from "../src/plugins/whatsapp/agent-text.ts";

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
