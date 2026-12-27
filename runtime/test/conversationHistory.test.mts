import test from "node:test";
import assert from "node:assert/strict";
import { conversationMarkdown, joinConversations, providerSwitchPrompt } from "../src/conversationHistory.ts";
import type { TranscriptEntry } from "../src/agentTranscript.ts";

const say = (id: string, type: "user" | "text", text: string, at: string | null) => ({ id, type, text, at, ...(type === "user" ? { images: 0 } : {}) }) as unknown as TranscriptEntry;
const tool = (id: string, command: string, status = "done") => ({ id, type: "tool", at: "2026-01-01T00:00:03Z", tool: { name: "Bash", kind: "command", title: null, target: null, command, status, files: [], questions: [], plan: [], output: "x".repeat(50_000) } }) as unknown as TranscriptEntry;

test("a chat moved between providers reads as one, says where it moved, and hides the handoff message", () => {
  const joined = joinConversations([
    { provider: "claude", entries: [say("a", "user", "Hello", "2026-01-01T00:00:01Z"), say("b", "text", "Hi", null)] },
    { provider: "codex", entries: [say("c", "user", providerSwitchPrompt("claude", "/h/x.md", false), "2026-01-01T00:01:00Z"), say("d", "text", "Ready", "2026-01-01T00:01:05Z")] },
  ]);
  assert.deepEqual(joined.map((e) => (e as { text: string }).text), ["Hello", "Hi", "Moved from Claude Code to Codex. The chat came along.", "Ready"]);
});

test("the move shows before the new provider has said anything", () => {
  const joined = joinConversations([{ provider: "codex", entries: [say("a", "user", "Hello", "2026-01-01T00:00:01Z")] }, { provider: "claude", entries: [] }]);
  assert.match((joined.at(-1) as { text: string }).text, /^Moved from Codex to Claude Code/);
});

test("the written conversation has what was said and done, without output, and keeps the first request when it is cut", () => {
  const text = conversationMarkdown([say("a", "user", "Build the login", null), tool("t", "npm test", "failed"), say("b", "text", "Done", null)]);
  assert.equal(text, "# The chat so far\n\n### User\nBuild the login\n\n- ran `npm test` (failed)\n\n### You\nDone");
  const long = conversationMarkdown([say("a", "user", "Build the login", null), ...Array.from({ length: 200 }, (_, i) => say(`n${i}`, "text", `step ${i} ${"y".repeat(900)}`, null))], 20_000);
  assert.ok(long.length < 21_000);
  assert.match(long, /Build the login\n\n\[\d+ earlier steps left out\]/);
  assert.match(long, /step 199 /);
  assert.doesNotMatch(long, /step 5 /);
  assert.equal(conversationMarkdown([]), "The chat had no messages yet.");
});
