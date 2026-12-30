import test from "node:test";
import assert from "node:assert/strict";
import { liveLabel, mergeChanges, stepsLabel, timeline, toolLabel, unreadMessages, type Step, type ToolCall, type TranscriptEntry } from "../src/components/inbox/transcript-model.ts";
import type { ChatMessage } from "../src/components/inbox/chat-model.ts";

const at = (min: number) => new Date(Date.UTC(2026, 11, 25, 10, min)).toISOString();
const tool = (kind: ToolCall["kind"], over: Partial<ToolCall> = {}): ToolCall => ({ name: kind, kind, status: "done", target: null, title: null, command: null, output: null, outputCut: false, files: [], plan: [], questions: [], ...over });
const call = (id: string, min: number, t: ToolCall): TranscriptEntry => ({ id, at: at(min), type: "tool", tool: t });
const say = (type: "user" | "text" | "thinking", id: string, min: number, text = id): TranscriptEntry => ({ id, at: at(min), type, text, images: 0 });
const stored = (id: string, min: number, body: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, kind: "message", eventKind: "composer", body, status: null, direction: "user", createdAt: at(min), data: null, ...over });
const file = (path: string, added = 1, removed = 0) => ({ path, change: "edited" as const, added, removed, lines: ["+x"], cut: false });

test("a message sent from Floq is shown once, and the work goes under it", () => {
  const entries = [say("user", "e1", 1, "Fix the build please"), say("thinking", "t", 2), call("a", 3, tool("command")), say("text", "x", 4), call("b", 5, tool("read"))];
  const blocks = timeline([stored("m1", 0, "Fix the build  please"), stored("ap", 6, "Push", { kind: "approval", direction: "agent" })], entries, "over");
  assert.deepEqual(blocks.map((b) => b.type), ["mine", "steps", "text", "steps", "request"]);
  assert.deepEqual(timeline([stored("m1", 3, "Fix the build please")], entries.slice(0, 3), "over").map((b) => b.type), ["mine", "steps"], "saved late, still above the work it started");
  assert.equal(timeline([stored("m1", 0, "yes")], [say("user", "e1", 0, "yes"), say("user", "e2", 1, "yes")], "over").length, 2, "the same word sent twice stays twice");
  assert.equal(timeline([stored("m1", 0, "Fix the build please")], [say("user", "e1", 50, "Fix the build please")], "over").length, 2, "an hour later it is another message");
});

test("progress reports and background news join the steps; other agents are told apart", () => {
  const blocks = timeline([stored("p", 2, "Halfway", { kind: "progress", status: "working", direction: null })], [call("a", 1, tool("command")), { id: "n", at: at(3), type: "notice", level: "error", text: "Build failed", detail: null, background: true },
    say("user", "r", 4, "[Message from agent Lead (session 3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11)] Ship it")], "over");
  assert.deepEqual(blocks.map((b) => b.type), ["steps", "peer"]);
  assert.equal(blocks[0]!.type === "steps" && blocks[0]!.steps.length, 3);
});

test("a finished turn lists its files once; a running one shows the plan instead", () => {
  const plan = tool("plan", { plan: [{ text: "One", state: "done" }, { text: "Two", state: "doing" }] });
  const entries = [say("user", "u", 0), call("a", 1, tool("edit", { files: [file("a.ts")] })), call("b", 2, tool("edit", { files: [file("a.ts", 2, 1), file("b.ts")] })), call("c", 3, tool("edit", { status: "failed", files: [file("c.ts")] })), call("p", 4, plan)];
  const done = timeline([], entries, "over");
  assert.deepEqual(done.map((b) => b.type), ["user", "steps", "changes"]);
  const changes = done[2]!;
  assert.deepEqual(changes.type === "changes" && changes.files.map((f) => [f.path, f.added, f.removed]), [["a.ts", 3, 1], ["b.ts", 1, 0]]);
  assert.deepEqual(timeline([], entries, "waiting").map((b) => b.type), ["user", "steps"], "nothing goes under a request that waits");
  const running = timeline([], entries, "working");
  assert.deepEqual(running.map((b) => b.type), ["user", "steps", "plan"]);
  assert.equal(running[1]!.type === "steps" && running[1]!.live, true);
  assert.equal(entries[1]!.type === "tool" && entries[1]!.tool.files[0]!.added, 1, "the input is not changed");
  assert.deepEqual(mergeChanges([]), []);
});

test("questions and proposed plans are cards", () => {
  const blocks = timeline([], [call("q", 1, tool("question", { questions: [{ question: "Color?", options: ["Red"], answer: null }] })), call("p", 2, tool("plan", { name: "ExitPlanMode", output: "# Plan" }))], "over");
  assert.deepEqual(blocks.map((b) => b.type), ["question", "proposal"]);
});

test("steps are told in words", () => {
  const s = (t: ToolCall, id = "x"): Step => ({ type: "tool", id, tool: t });
  assert.equal(stepsLabel([s(tool("command", { command: "npm test" }))]), "Ran npm test");
  assert.equal(stepsLabel([s(tool("command")), s(tool("command", { status: "failed" })), s(tool("read", { target: "/a.ts" })), s(tool("read", { target: "/a.ts" })), s(tool("edit", { target: "/b.ts", files: [file("/b.ts")] }))]), "Edited 1 file, ran 2 commands, read 1 file, 1 failed");
  assert.equal(stepsLabel([s(tool("search")), s(tool("command", { status: "declined" }))]), "Searched once, 1 declined");
  assert.equal(stepsLabel([{ type: "thinking", id: "t", text: "hm" }]), "Thought about it");
  assert.equal(liveLabel([s(tool("read", { target: "/w/a.ts", status: "running" })), { type: "thinking", id: "t", text: "" }]), "Reading a.ts");
  assert.deepEqual(toolLabel(tool("edit", { target: "C:\\w\\new.md", files: [{ ...file("C:\\w\\new.md"), change: "added" }] })), { verb: "Created", object: "new.md", mono: false });
  assert.equal(toolLabel(tool("read", { target: "/x/y.ts", status: "failed" })).verb, "Tried to read");
});

test("a message the working agent has not read yet is known as waiting", () => {
  const first = stored("m1", 0, "Fix the build please");
  const second = stored("m2", 3, "And write a test");
  const entries = [say("user", "e1", 1, "Fix the build please"), call("a", 2, tool("command")), call("b", 4, tool("read"))];
  assert.deepEqual([...unreadMessages([first, second], entries, "working")], ["m2"]);
  assert.deepEqual([...unreadMessages([first, second], entries.slice(0, 2), "working")], [], "just sent: nothing says yet that it waits");
  assert.deepEqual([...unreadMessages([first, second], entries, "over")], []);
  assert.deepEqual([...unreadMessages([first, second], [...entries, say("user", "e2", 5, "And write a test")], "working")], []);
  assert.deepEqual([...unreadMessages([stored("old", -90, "Long ago"), first], entries, "working")], [], "older than what the record holds");
});

test("tools run from a script are named by what they are for", () => {
  const use = (id: string, name: string, status: ToolCall["status"], title: string | null, output: string | null): TranscriptEntry => ({ id, at: "2026-01-01T00:00:00Z", type: "tool", tool: { name, kind: "other", status, target: title, title, command: null, output, outputCut: false, files: [], plan: [], questions: [] } });
  const steps = (entries: TranscriptEntry[]) => timeline([], entries, "working").flatMap((b) => (b.type === "steps" ? b.steps : []));
  const script = use("1", "REPL", "done", "Find the scanner", "(dispatched #1)");
  const waiting = steps([script, use("2", "Poll", "running", null, null)]);
  assert.equal(liveLabel(waiting), "Find the scanner");
  const over = steps([script, use("2", "Poll", "done", null, "x"), use("3", "REPL", "done", null, "42")]);
  assert.deepEqual(over.map((s) => s.type === "tool" && [toolLabel(s.tool).verb, toolLabel(s.tool).object, s.tool.output]), [["Find the scanner", "", null], ["Ran", "a script", "42"]]);
  assert.equal(stepsLabel(over), "Ran 2 commands");
});

test("legacy attachment labels recover the matching upload in one bubble", () => {
  const body = "hi\n\nAttached files:\n\x27/home/.floq/attachments/605dd3bc-3a87-49f3-bc22-d35d4b33fd79/image.png\x27";
  const entries = [say("user", "e", 1, body)];
  const blocks = timeline([stored("m", 1, "hi\n\nAttached: image.png")], entries, "over");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type === "mine" && blocks[0].message.body, body);
  assert.equal(timeline([stored("m", 1, "hi\n\nAttached: other.png")], entries, "over").length, 2);
});
