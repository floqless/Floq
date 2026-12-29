import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbScriptCommand } from "../src/agySwarmMirror.js";
import { OPENCODE_SCRIPT, STOPPED, antigravityEntries, claudeEntries, codexEntries, describeCall, newestEntries, opencodeEntries, parsePatch, type ToolCall, type TranscriptEntry } from "../src/agentTranscript.js";

const at = "2026-12-25T10:00:00.000Z";
const jl = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const tools = (entries: TranscriptEntry[]): ToolCall[] => entries.flatMap((e) => (e.type === "tool" ? [e.tool] : []));
const brief = (entries: TranscriptEntry[]) => entries.map((e) => (e.type === "tool" ? `tool:${e.tool.kind}:${e.tool.status}` : `${e.type}:${e.text}`));

let n = 0;
const claude = (type: string, content: unknown, extra: object = {}) => ({ type, uuid: "u" + ++n, timestamp: at, message: { role: type, content }, ...extra });
const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const got = (id: string, content: unknown, extra: object = {}) => ({ type: "tool_result", tool_use_id: id, content, ...extra });

test("Claude: messages, thinking, tools with their results, and file changes", () => {
  const entries = claudeEntries(jl(
    claude("user", "Fix the build <system-reminder>secret context</system-reminder>"),
    claude("assistant", [{ type: "thinking", thinking: "Look first", signature: "x" }, { type: "text", text: "I will look." }]),
    claude("assistant", [use("t1", "Bash", { command: "npm test", description: "Run the tests" })]),
    claude("user", [got("t1", [{ type: "text", text: "\u001b[31m1 failed\u001b[0m" }], { is_error: true })]),
    claude("assistant", [use("t2", "Edit", { file_path: "/w/a.ts", old_string: "a", new_string: "b" })]),
    claude("user", [got("t2", "ok")], { toolUseResult: { filePath: "/w/a.ts", structuredPatch: [{ lines: [" x", "-a", "+b"] }, { lines: ["+c"] }] } }),
    claude("assistant", [use("t3", "mcp__github__list_issues", { query: "open" })]),
    "not a row", { type: "mode" },
  ));
  assert.deepEqual(brief(entries), ["user:Fix the build", "thinking:Look first", "text:I will look.", "tool:command:failed", "tool:edit:done", "tool:mcp:running"]);
  const [bash, edit, mcp] = tools(entries);
  assert.deepEqual([bash!.command, bash!.title, bash!.output], ["npm test", "Run the tests", "1 failed"]);
  assert.deepEqual(edit!.files, [{ path: "/w/a.ts", change: "edited", added: 2, removed: 1, lines: [" x", "-a", "+b", "@", "+c"], cut: false }]);
  assert.equal(mcp!.name, "github: list issues");
});

test("Claude: what the CLI writes in the user's name is not shown as the user's words", () => {
  const entries = claudeEntries(jl(
    claude("user", "<command-name>/compact</command-name><command-args>keep the plan</command-args>"),
    claude("user", "<local-command-stdout>Compacted</local-command-stdout>"),
    claude("user", "<local-command-caveat>ignore</local-command-caveat>"),
    claude("user", "<task-notification><status>failed</status><summary>Build failed</summary></task-notification>"),
    claude("user", "Skill text", { isMeta: true }),
    claude("user", "This session is being continued", { isCompactSummary: true }),
    claude("user", "from a subagent", { isSidechain: true }),
    { type: "system", subtype: "compact_boundary", uuid: "s1", timestamp: at },
    { type: "system", subtype: "api_error", uuid: "s2", timestamp: at, error: { message: "timeout" } },
    { type: "system", subtype: "api_error", uuid: "s3", timestamp: at, error: { message: "timeout" } },
    { type: "attachment", uuid: "a1", timestamp: at, attachment: { type: "queued_command", commandMode: "prompt", prompt: "also this" } },
    claude("assistant", [{ type: "text", text: "You've hit your limit" }], { isApiErrorMessage: true }),
  ));
  assert.deepEqual(brief(entries), ["user:/compact keep the plan", "notice:Command output", "notice:Build failed", "notice:Earlier messages were summarized to make room", "notice:Could not reach Claude: timeout. Trying again.", "user:also this", "notice:You've hit your limit"]);
});

test("Claude: an interrupted call stops, a refused one is declined, a question keeps its answer, a plan stays readable", () => {
  const entries = claudeEntries(jl(
    claude("assistant", [use("q", "AskUserQuestion", { questions: [{ question: "Color?", options: [{ label: "Red" }, { label: "Blue" }] }] })]),
    claude("user", [got("q", "answered")], { toolUseResult: { answers: { "Color?": "Blue" } } }),
    claude("assistant", [use("p", "ExitPlanMode", { plan: "# Plan\n1. Do it" })]), claude("user", [got("p", "User has approved your plan")]),
    claude("assistant", [use("d", "Bash", { command: "rm x" })]), claude("user", [got("d", "The user doesn't want to proceed with this tool use.", { is_error: true })]),
    claude("assistant", [use("r", "Bash", { command: "sleep 9" })]), claude("user", [{ type: "text", text: "[Request interrupted by user for tool use]" }]),
    claude("assistant", [use("l", "TodoWrite", { todos: [{ content: "One", status: "completed" }, { content: "Two", status: "in_progress" }] })]),
  ));
  const [q, p, d, r, l] = tools(entries);
  assert.deepEqual(q!.questions, [{ question: "Color?", options: ["Red", "Blue"], answer: "Blue" }]);
  assert.equal(p!.output, "# Plan\n1. Do it");
  assert.deepEqual([d!.status, r!.status, l!.status], ["declined", "stopped", "running"]);
  assert.deepEqual(l!.plan, [{ text: "One", state: "done" }, { text: "Two", state: "doing" }]);
  assert.ok(entries.some((e) => e.type === "notice" && e.text === STOPPED));
});

const event = (payload: object, ts = at) => ({ type: "event_msg", timestamp: ts, payload });
const item = (payload: object, ts = at) => ({ type: "response_item", timestamp: ts, payload });

test("Codex: each message once although it is recorded twice, without the added context", () => {
  const entries = codexEntries(jl(
    { type: "session_meta", timestamp: at, payload: { id: "x", cwd: "/w" } },
    item({ type: "message", role: "developer", content: [{ type: "input_text", text: "rules" }] }),
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /w" }, { type: "input_text", text: "<environment_context>\n<cwd>/w</cwd>\n</environment_context>" }] }),
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "Fix it" }] }), event({ type: "user_message", message: "Fix it", images: [] }),
    event({ type: "agent_reasoning", text: "**Checking**" }), item({ type: "reasoning", summary: [{ type: "summary_text", text: "**Checking**" }] }),
    event({ type: "agent_message", message: "Done." }), item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] }),
    event({ type: "item_completed", item: { type: "AgentMessage", content: [{ type: "Text", text: "Done." }] } }),
    event({ type: "user_message", message: "Fix it" }, "2026-12-25T10:05:00.000Z"),
    event({ type: "error", message: "You've hit your usage limit." }), event({ type: "turn_aborted", reason: "interrupted" }), { type: "compacted", timestamp: at, payload: { message: "" } },
  ));
  assert.deepEqual(brief(entries), ["user:Fix it", "thinking:**Checking**", "text:Done.", "user:Fix it", "notice:You've hit your usage limit.", "notice:" + STOPPED, "notice:Earlier messages were summarized to make room"]);
});

test("Codex: commands, patches, plans and searches", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n x\n-a\n+b\n@@\n+c\n*** Add File: new.md\n+hello\n*** Delete File: old.md\n*** End Patch";
  const entries = codexEntries(jl(
    item({ type: "function_call", name: "exec_command", call_id: "1", arguments: '{"cmd":"npm test"}' }),
    item({ type: "function_call_output", call_id: "1", output: "Chunk ID: ab\nWall time: 1.2 seconds\nProcess exited with code 1\nOutput:\nboom" }),
    item({ type: "function_call", name: "shell", call_id: "2", arguments: '{"command":["bash","-lc","ls -la"]}' }),
    item({ type: "function_call_output", call_id: "2", output: '{"output":"a.ts\\n","metadata":{"exit_code":0}}' }),
    item({ type: "custom_tool_call", name: "apply_patch", call_id: "3", input: patch }), item({ type: "custom_tool_call_output", call_id: "3", output: "Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess" }),
    item({ type: "function_call", name: "update_plan", call_id: "4", arguments: '{"plan":[{"step":"One","status":"completed"},{"step":"Two","status":"pending"}]}' }), item({ type: "function_call_output", call_id: "4", output: "Plan updated" }),
    item({ type: "web_search_call", status: "completed", action: { type: "search", query: "tauri 2" } }),
    item({ type: "function_call", name: "exec_command", call_id: "6", arguments: '{"cmd":"sleep 60"}' }),
  ));
  const [test1, ls, edit, plan, web, open] = tools(entries);
  assert.deepEqual([test1!.status, test1!.output, test1!.command], ["failed", "boom", "npm test"]);
  assert.deepEqual([ls!.status, ls!.output, ls!.command], ["done", "a.ts", "ls -la"]);
  assert.deepEqual(edit!.files.map((f) => [f.path, f.change, f.added, f.removed]), [["src/a.ts", "edited", 2, 1], ["new.md", "added", 1, 0], ["old.md", "deleted", 0, 0]]);
  assert.deepEqual(plan!.plan.map((p) => p.state), ["done", "todo"]);
  assert.deepEqual([web!.kind, web!.target, web!.status, open!.status], ["web", "tauri 2", "done", "running"]);
  assert.equal(parsePatch("*** Update File: a\n*** Move to: b\n@@\n-x")[0]!.change, "renamed");
});

test("Antigravity: results are matched to calls in order, and the last row of a step counts", () => {
  const step = (step_index: number, type: string, extra: object = {}) => ({ step_index, type, status: "DONE", created_at: at, ...extra });
  const entries = antigravityEntries(jl(
    step(0, "USER_INPUT", { source: "USER_EXPLICIT", content: "<USER_REQUEST>\nFix it\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>" }),
    step(1, "PLANNER_RESPONSE", { thinking: "**Reading**", content: "Reading.", tool_calls: [{ name: "view_file", args: { AbsolutePath: '"/w/a.ts"' } }, { name: "run_command", args: JSON.stringify({ CommandLine: "npm test", toolSummary: "Run tests" }) }] }),
    step(2, "VIEW_FILE", { content: "file text" }), step(3, "RUN_COMMAND", { status: "RUNNING" }), step(3, "RUN_COMMAND", { status: "ERROR", content: "boom" }),
    step(4, "PLANNER_RESPONSE", { tool_calls: [{ name: "replace_file_content", args: { TargetFile: "/w/a.ts", TargetContent: "a", ReplacementContent: "b" } }] }),
    step(5, "ERROR_MESSAGE", { error: "RESOURCE_EXHAUSTED" }),
  ));
  assert.deepEqual(brief(entries), ["user:Fix it", "thinking:**Reading**", "text:Reading.", "tool:read:done", "tool:command:failed", "tool:edit:running", "notice:RESOURCE_EXHAUSTED"]);
  const [read, run, edit] = tools(entries);
  assert.deepEqual([read!.target, run!.command, run!.title, run!.output], ["/w/a.ts", "npm test", "Run tests", "boom"]);
  assert.deepEqual(edit!.files[0]!.lines, ["-a", "+b"]);
});

test("OpenCode: the reader script and its parts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "floq-oc-"));
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const file = join(dir, "opencode.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE message(id TEXT, session_id TEXT, time_created INT, data TEXT); CREATE TABLE part(id TEXT, message_id TEXT, session_id TEXT, time_created INT, data TEXT)");
    const message = (id: string, t: number, data: object, session = "ses_1") => db.prepare("INSERT INTO message VALUES(?,?,?,?)").run(id, session, t, JSON.stringify(data));
    const part = (id: string, mid: string, data: object) => db.prepare("INSERT INTO part VALUES(?,?,?,?,?)").run(id, mid, "ses_1", 1766656800000, JSON.stringify(data));
    message("m1", 1, { role: "user" }); part("p1", "m1", { type: "text", text: "Fix it" }); part("p2", "m1", { type: "text", text: "hidden", synthetic: true });
    message("m2", 2, { role: "assistant" }); part("p3", "m2", { type: "reasoning", text: "Hmm" });
    part("p4", "m2", { type: "tool", tool: "bash", callID: "c1", state: { status: "completed", input: { command: "npm test" }, output: "boom", title: "Run tests", metadata: { exit: 1 } } });
    part("p5", "m2", { type: "tool", tool: "edit", callID: "c2", state: { status: "completed", input: { filePath: "/w/a.ts", oldString: "a", newString: "b" }, output: "ok", metadata: { diff: "Index: a\n===\n--- a\n+++ a\n@@ -1 +1 @@\n x\n-a\n+b\n" } } });
    part("p6", "m2", { type: "tool", tool: "bash", callID: "c3", state: { status: "running", input: { command: "sleep 9" } } });
    message("m3", 3, { role: "assistant", error: { name: "APIError", data: { message: "Rate limited" } } });
    message("m4", 4, { role: "user" }, "ses_other");
    db.close();
    const read = (limit: string) => JSON.parse(execFileSync(process.execPath, ["-e", OPENCODE_SCRIPT, file, "ses_1", limit], { encoding: "utf8" })) as unknown[];
    const entries = opencodeEntries(read("100"));
    if (process.platform === "win32") {
      const cmd = dbScriptCommand("node", OPENCODE_SCRIPT, file, "ses_1", "100");
      const result = execFileSync(cmd.file, cmd.args, { encoding: "utf8", env: { PATH: "" } });
      assert.deepEqual(opencodeEntries(JSON.parse(result)), entries);
    }
    assert.deepEqual(brief(entries), ["user:Fix it", "thinking:Hmm", "tool:command:failed", "tool:edit:done", "tool:command:running", "notice:Rate limited"]);
    const [bash, edit] = tools(entries);
    assert.deepEqual([bash!.title, bash!.output, edit!.files[0]!.lines], ["Run tests", "boom", [" x", "-a", "+b"]]);
    assert.equal(read("2").length, 2, "the newest rows are kept");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("broken and huge input is survived and capped", () => {
  for (const decode of [claudeEntries, codexEntries, antigravityEntries]) assert.deepEqual(decode('{"type":"user","message":null}\n[1]\nnull\n{"type":"response_item","payload":{"type":"message"}}\n{torn'), []);
  assert.deepEqual(opencodeEntries([null, 1, { message: "x" }, { message: "{}", data: "{" }]), []);
  for (const args of [null, 5, [], "free text", { command: 5 }, { edits: [null] }, { todos: "x" }]) for (const name of ["Bash", "Edit", "TodoWrite", "AskUserQuestion", "x"]) assert.ok(describeCall(name, args));
  const big = claudeEntries(jl(claude("assistant", [use("b", "Bash", { command: "x" })]), claude("user", [got("b", "a".repeat(100_000))])));
  assert.ok(tools(big)[0]!.outputCut && tools(big)[0]!.output!.length < 7_000);
  const many = claudeEntries(jl(...Array.from({ length: 30 }, (_, i) => claude("user", "m" + i))));
  const page = newestEntries(many, 10);
  assert.deepEqual([page.entries.length, page.cut, (page.entries[9] as { text: string }).text], [10, true, "m29"]);
  assert.equal(newestEntries(many, 100, 1).entries.length, 1, "at least the newest one");
  // Long work keeps the message it began with, or the chat would lose both.
  const long = claudeEntries(jl(claude("user", "early"), claude("user", "asked"), ...Array.from({ length: 30 }, (_, i) => claude("assistant", [{ type: "text", text: "t" + i }]))));
  const end = newestEntries(long, 5);
  assert.deepEqual(end.entries.map((e) => (e as { text: string }).text), ["asked", "t25", "t26", "t27", "t28", "t29"]);
  // Only the end of a long Codex record is read: a row keeps its name when the lines before it are gone.
  const rows = Array.from({ length: 6 }, (_, i) => JSON.stringify({ timestamp: `2026-01-01T00:00:${i * 5 + 10}.000Z`, type: "event_msg", payload: { type: "agent_message", message: "m" + i } }));
  assert.deepEqual(codexEntries(rows.slice(3).join("\n")).map((e) => e.id), codexEntries(rows.join("\n")).slice(3).map((e) => e.id));
});
