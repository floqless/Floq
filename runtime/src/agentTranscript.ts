/**
 * Turns the record an agent CLI keeps of its own conversation into the entries the chat shows: what was said, every tool
 * call with its result, file changes, plans, questions and notices. One shape for Claude Code, Codex, Antigravity and
 * OpenCode, so the UI knows nothing about their formats.
 *
 * The records are written by the agent, so they are untrusted: unknown or broken rows are skipped, everything is size
 * capped, and nothing here touches the disk. Their formats are internal to each CLI and change without notice.
 */

export type ToolKind = "command" | "read" | "edit" | "search" | "list" | "web" | "plan" | "question" | "agent" | "mcp" | "other";
/** "stopped": the call never got a result because the turn was interrupted. "declined": the user said no. */
export type ToolStatus = "running" | "done" | "failed" | "declined" | "stopped";
export interface FileChange { path: string; change: "added" | "edited" | "deleted" | "renamed"; added: number; removed: number; /** Each line starts with "+", "-" or " "; "@" separates two places of the file. */ lines: string[]; cut: boolean }
export interface PlanItem { text: string; state: "todo" | "doing" | "done" }
export interface AskedQuestion { question: string; options: string[]; answer: string | null }
export interface ToolCall {
  name: string; kind: ToolKind; status: ToolStatus;
  /** What it acts on: a file, a search, an address. */
  target: string | null;
  /** What the agent said the call is for. */
  title: string | null;
  command: string | null; output: string | null; outputCut: boolean;
  files: FileChange[]; plan: PlanItem[]; questions: AskedQuestion[];
}
export type TranscriptEntry =
  | { id: string; at: string | null; type: "user" | "text" | "thinking"; text: string; images: number }
  | { id: string; at: string | null; type: "notice"; level: "info" | "error"; text: string; detail: string | null; /** News of background work or of another agent: part of the work, not of the conversation. */ background: boolean }
  | { id: string; at: string | null; type: "tool"; tool: ToolCall };

export type TranscriptProvider = "claude" | "codex" | "antigravity" | "opencode";
export const isTranscriptProvider = (value: unknown): value is TranscriptProvider => value === "claude" || value === "codex" || value === "antigravity" || value === "opencode";

const MAX_TEXT = 20_000;
const MAX_COMMAND = 4_000;
const OUTPUT_HEAD = 2_000;
const OUTPUT_TAIL = 4_000;
const MAX_DIFF_LINES = 300;
const MAX_FILES = 20;
export const MAX_ENTRIES = 400;
export const MAX_RESPONSE_CHARS = 700_000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? v as Obj : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const first = (o: Obj, ...keys: string[]): string | null => { for (const k of keys) { const v = str(o[k]); if (v) return v; } return null; };
const json = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };
// Terminal colours and control characters mean nothing outside a terminal.
const plain = (s: string): string => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max) + "…" : s);
const time = (v: unknown): string | null => {
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : typeof v === "string" && v ? new Date(/^\d{4}-\d\d-\d\d \d/.test(v) ? v.replace(" ", "T") + "Z" : v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};

/** Text of a tool result: a string, a list of parts, or an object that holds one of them. */
function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((part) => { const p = obj(part); return typeof part === "string" ? part : /image/i.test(String(p?.type)) ? "[image]" : p ? str(p.text) ?? str(p.content) ?? "" : ""; }).filter(Boolean).join("\n");
  const o = obj(value);
  return o ? str(o.text) ?? str(o.output) ?? (o.content !== undefined ? resultText(o.content) : JSON.stringify(o)) : "";
}

/* ------------------------------------------------------------------------------------------------ file changes */

const countChange = (path: string, change: FileChange["change"], lines: string[]): FileChange => ({
  path, change, added: lines.filter((l) => l[0] === "+").length, removed: lines.filter((l) => l[0] === "-").length,
  lines: lines.slice(0, MAX_DIFF_LINES).map((l) => clip(plain(l), 500)), cut: lines.length > MAX_DIFF_LINES,
});
const split = (text: string): string[] => { const l = text.split("\n"); if (l[l.length - 1] === "") l.pop(); return l; };
/** Old and new text of one place. Lines both share at the start and the end stay as context. */
function replaced(before: string, after: string): string[] {
  const a = split(before), b = split(after);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return [...a.slice(0, head).slice(-3).map((l) => " " + l), ...a.slice(head, a.length - tail).map((l) => "-" + l), ...b.slice(head, b.length - tail).map((l) => "+" + l), ...a.slice(a.length - tail).slice(0, 3).map((l) => " " + l)];
}
const joined = (places: string[][]): string[] => places.flatMap((lines, i) => (i ? ["@", ...lines] : lines));

/** Codex's own patch format ("*** Update File: a.ts"). */
export function parsePatch(text: string): FileChange[] {
  const files: FileChange[] = [];
  let at: { path: string; change: FileChange["change"]; lines: string[] } | null = null;
  const close = () => { if (at) files.push(countChange(at.path, at.change, at.lines)); at = null; };
  for (const line of text.split("\n")) {
    const head = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line.trimEnd());
    if (head) { close(); at = { path: head[2]!.trim(), change: head[1] === "Add" ? "added" : head[1] === "Delete" ? "deleted" : "edited", lines: [] }; continue; }
    const current = at as { path: string; change: FileChange["change"]; lines: string[] } | null;
    if (!current) continue;
    const move = /^\*\*\* Move to: (.+)$/.exec(line.trimEnd());
    if (move) { current.path = move[1]!.trim(); current.change = "renamed"; }
    else if (line.startsWith("*** End")) close();
    else if (line.startsWith("@@")) { if (current.lines.length) current.lines.push("@"); }
    else if (/^[ +-]/.test(line)) current.lines.push(line);
  }
  close();
  return files.slice(0, MAX_FILES);
}

/** Lines of a unified diff of one file, without its headers. */
function unifiedLines(text: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("@@")) { if (inside) out.push("@"); inside = true; }
    else if (/^(?:diff |index |Index: |={5,})/.test(line)) inside = false;
    else if (inside && /^[ +-]/.test(line)) out.push(line);
  }
  return out;
}

/** What a call of an editing tool changes, from its own input. */
function changesOf(name: string, input: Obj): FileChange[] {
  const patch = first(input, "patch", "patchText", "input");
  if (patch?.includes("*** Begin Patch")) return parsePatch(patch);
  const path = first(input, "file_path", "filePath", "notebook_path", "TargetFile", "AbsolutePath", "path");
  if (!path) return [];
  const chunks = [...list(input.edits), ...list(input.ReplacementChunks)].map(obj).filter((x): x is Obj => !!x);
  const pair = (o: Obj): string[] | null => {
    const before = o.old_string ?? o.oldString ?? o.TargetContent, after = o.new_string ?? o.newString ?? o.ReplacementContent;
    return typeof before === "string" || typeof after === "string" ? replaced(typeof before === "string" ? before : "", typeof after === "string" ? after : "") : null;
  };
  const places = (chunks.length ? chunks : [input]).map(pair).filter((x): x is string[] => !!x);
  if (places.length) return [countChange(path, "edited", joined(places))];
  const whole = input.content ?? input.CodeContent ?? input.new_source;
  return [typeof whole === "string" ? countChange(path, /edit/i.test(name) || input.Overwrite === true ? "edited" : "added", split(whole).map((l) => "+" + l)) : countChange(path, "edited", [])];
}

/* -------------------------------------------------------------------------------------------------- tool calls */

const KINDS: Array<[ToolKind, RegExp]> = [
  ["command", /^(?:bash|powershell|shell|shell_command|local_shell|exec|exec_command|write_stdin|run_command|send_command_input|command_status|bashoutput|killshell|killbash|monitor|js_repl)$/],
  ["edit", /^(?:edit|write|multiedit|notebookedit|apply_patch|patch|write_to_file|replace_file_content|multi_replace_file_content|edit_file|create_file|write_file)$/],
  ["read", /^(?:read|read_file|notebookread|view_image|view_file|view_file_outline|view_code_item|view_content_chunk)$/],
  ["search", /^(?:grep|glob|grep_search|find_by_name|codebase_search|toolsearch|tool_search|lsp|codesearch|file_search)$/],
  ["list", /^(?:ls|list|list_dir)$/],
  ["web", /^(?:websearch|webfetch|web_search|web_fetch|search_web|read_url_content|web_search_call)$/],
  ["plan", /^(?:todowrite|todoread|update_plan|exitplanmode|enterplanmode|taskcreate|taskupdate|tasklist|taskget|plan_exit)$/],
  ["question", /^(?:askuserquestion|question|request_user_input|ask_user|ask_question)$/],
  ["agent", /^(?:agent|task|spawn_agent|send_input|wait_agent|wait|close_agent|resume_agent|sendmessage|taskoutput|taskstop|invoke_subagent|define_subagent|swarm_\w+)$/],
];
const planState = (v: unknown): PlanItem["state"] => (v === "completed" || v === "done" ? "done" : v === "in_progress" ? "doing" : "todo");

function questionsOf(input: Obj): AskedQuestion[] {
  const asked = list(input.questions).length ? list(input.questions) : input.question ? [input] : [];
  return asked.map(obj).filter((q): q is Obj => !!q && !!str(q.question)).slice(0, 8).map((q) => ({
    question: clip(plain(String(q.question)), 1_000), answer: null,
    options: list(q.options).map((o) => clip(plain(typeof o === "string" ? o : str(obj(o)?.label) ?? ""), 200)).filter(Boolean).slice(0, 12),
  }));
}

/** Describes a call the same way for every CLI. Arguments may be an object, JSON text, or free text (a patch, a script). */
export function describeCall(rawName: string, args: unknown): ToolCall {
  let input = obj(args);
  if (!input && typeof args === "string") input = obj(json(args)) ?? { input: args };
  input ??= {};
  // Antigravity writes each argument as JSON text of its own.
  input = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" && /^"[\s\S]*"$/.test(v) ? json(v) ?? v : v]));
  const mcp = /^mcp__(.+?)__(.+)$/.exec(rawName);
  const base = rawName.replace(/^functions[._]/, "").toLowerCase();
  const kind: ToolKind = mcp ? "mcp" : KINDS.find(([, test]) => test.test(base))?.[0] ?? "other";
  const cmd = input.command ?? input.cmd ?? input.CommandLine ?? obj(input.action)?.command;
  const words = Array.isArray(cmd) ? cmd.map(String) : null;
  // ["bash", "-lc", "npm test"] is "npm test" to a reader.
  const command = kind === "command" ? (words ? (/^(?:bash|sh|zsh|\/bin\/\w+|powershell(?:\.exe)?|pwsh)$/.test(words[0] ?? "") && words.length > 2 ? words.slice(2).join(" ") : words.join(" ")) : str(cmd) ?? first(input, "input", "code", "chars", "Input")) : null;
  const files = kind === "edit" ? changesOf(base, input) : [];
  const plan = [...list(input.todos), ...list(input.plan)].map(obj).filter((x): x is Obj => !!x)
    .map((x) => ({ text: clip(plain(first(x, "content", "step", "text") ?? ""), 500), state: planState(x.status) })).filter((x) => x.text).slice(0, 60);
  const target = kind === "edit" ? files[0]?.path ?? null
    : kind === "command" ? null
    : kind === "agent" ? first(input, "description", "subject", "task_name", "name", "Role", "to", "target", "message", "prompt")
    : kind === "plan" ? first(input, "subject", "taskId")
    : first(input, "file_path", "filePath", "path", "AbsolutePath", "File", "notebook_path", "pattern", "Pattern", "query", "Query", "url", "Url", "SearchDirectory", "DirectoryPath", "SearchPath", "skill", "name", "description")
      ?? first(obj(input.action) ?? {}, "query", "url");
  return {
    name: clip(plain(mcp ? `${mcp[1]!.replace(/_/g, " ")}: ${mcp[2]!.replace(/_/g, " ")}` : rawName), 120), kind, status: "running",
    target: target ? clip(plain(target).replace(/\s+/g, " ").trim(), 400) : null,
    title: (kind === "command" || kind === "mcp" || kind === "other") && first(input, "description", "toolSummary", "toolAction", "justification") ? clip(plain(first(input, "description", "toolSummary", "toolAction", "justification")!), 200) : null,
    command: command ? clip(plain(command), MAX_COMMAND) : null,
    output: base === "exitplanmode" && str(input.plan) ? clip(plain(String(input.plan)), MAX_TEXT) : null, outputCut: false,
    files, plan, questions: kind === "question" ? questionsOf(input) : [],
  };
}

const DECLINED = /^(?:The user doesn't want to (?:proceed|take this action)|User rejected|.{0,40}rejected by (?:the )?user|Permission (?:to use|denied by user))/i;

/** Collects entries in order and pairs each result with its call. */
class Log {
  readonly entries: TranscriptEntry[] = [];
  private readonly calls = new Map<string, ToolCall>();

  say(type: "user" | "text" | "thinking", id: string, at: string | null, text: string, images = 0): void {
    const body = plain(text).trim();
    if (body || images) this.entries.push({ id, at, type, text: clip(body, MAX_TEXT), images });
  }
  notice(id: string, at: string | null, text: string, level: "info" | "error" = "info", detail: string | null = null, background = false): void {
    const more = detail && plain(detail).trim();
    this.entries.push({ id, at, type: "notice", level, text: clip(plain(text).trim(), 1_000), detail: more ? clip(more, OUTPUT_HEAD + OUTPUT_TAIL) : null, background });
  }
  /** The agent retries by itself: one line that is replaced, not a line per attempt. */
  retry(id: string, at: string | null, text: string): void {
    const last = this.entries[this.entries.length - 1];
    if (last?.type === "notice" && last.level === "error" && last.id.startsWith("retry:")) this.entries.pop();
    this.notice("retry:" + id, at, text, "error");
  }
  call(callId: string, at: string | null, name: string, args: unknown): ToolCall {
    const known = this.calls.get(callId);
    if (known) return known;
    const tool = describeCall(name, args);
    this.calls.set(callId, tool);
    this.entries.push({ id: "tool:" + callId, at, type: "tool", tool });
    return tool;
  }
  has(callId: string): boolean { return this.calls.has(callId); }
  result(callId: string, output: string, status: ToolStatus, files: FileChange[] = []): ToolCall | null {
    const tool = this.calls.get(callId);
    if (!tool) return null;
    const text = plain(output).trimEnd();
    tool.status = status === "failed" && DECLINED.test(text) ? "declined" : status;
    if (files.length) tool.files = files.slice(0, MAX_FILES);
    // An approved plan stays readable: its result only says that it was approved.
    if (!(tool.output && tool.kind === "plan")) {
      tool.outputCut = text.length > OUTPUT_HEAD + OUTPUT_TAIL;
      tool.output = !text ? null : tool.outputCut ? text.slice(0, OUTPUT_HEAD) + "\n…\n" + text.slice(-OUTPUT_TAIL) : text;
    }
    return tool;
  }
  finish(): TranscriptEntry[] {
    // Whatever still waits for a result when the user writes again, or stops the turn, never gets one.
    let over = false;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i]!;
      if (e.type === "tool" ? over && e.tool.status === "running" : false) (e as { tool: ToolCall }).tool.status = "stopped";
      if (e.type === "user" || (e.type === "notice" && e.text === STOPPED)) over = true;
    }
    return this.entries;
  }
}
export const STOPPED = "Stopped by you";

function records(text: string): Obj[] {
  const out: Obj[] = [];
  for (const line of text.split("\n")) { if (line.trim()) { const r = obj(json(line)); if (r) out.push(r); } }
  return out;
}

/* ------------------------------------------------------------------------------------------------- Claude Code */

const inside = (text: string, tag: string): string | null => new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? null;

/** User rows also carry what the CLI itself adds: commands, their output, finished background work, reminders. */
function claudeUserText(log: Log, id: string, at: string | null, raw: string, images = 0): void {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<\/?pasted_content(?:\s[^>]*)?>/g, "").trim();
  if (/^\[Request interrupted by user/.test(text)) return log.notice(id, at, STOPPED);
  if (/^<local-command-caveat>/.test(text)) return;
  if (/^<command-(?:name|message)>/.test(text)) return log.say("user", id, at, [inside(text, "command-name"), inside(text, "command-args")].filter(Boolean).join(" "));
  if (/^<task-notification>/.test(text)) return log.notice(id, at, inside(text, "summary") ?? "Background work finished", inside(text, "status") === "failed" ? "error" : "info", inside(text, "result") ?? inside(text, "event"), true);
  const peer = /^<(?:agent|cross-session|teammate)-message(?:\s[^>]*?(?:from|from-name|teammate_id)="([^"]*)")?[^>]*>([\s\S]*?)(?:<\/[a-z-]+-message>|$)/.exec(text);
  if (peer) return log.notice(id, at, `Message from ${peer[1] || "another agent"}`, "info", peer[2]!, true);
  if (/^<bash-input>/.test(text)) return log.say("user", id, at, "! " + (inside(text, "bash-input") ?? ""));
  if (/^<(?:local-command|bash)-std(?:out|err)>/.test(text)) {
    const out = ["local-command-stdout", "local-command-stderr", "bash-stdout", "bash-stderr"].map((tag) => inside(text, tag)).filter(Boolean).join("\n");
    if (out && out !== "(no content)") log.notice(id, at, "Command output", "info", out);
    return;
  }
  log.say("user", id, at, text, images);
}

/** ": Overloaded" out of '529 {"type":"error","error":{"message":"Overloaded"}}'. */
function apiReason(message: unknown): string {
  const text = str(message);
  const inner = text && obj(obj(json(text.slice(Math.max(0, text.indexOf("{")))))?.error);
  const reason = (inner && str(inner.message)) ?? text?.replace(/\s*\{[\s\S]*$/, "");
  return reason ? ": " + clip(reason.replace(/[.\s]+$/, ""), 200) : "";
}

function hunkLines(hunks: unknown): string[] {
  return joined(list(hunks).map((h) => list(obj(h)?.lines).filter((l): l is string => typeof l === "string" && /^[ +-]/.test(l))).filter((l) => l.length));
}
function claudeFiles(result: Obj | null): FileChange[] {
  if (!result) return [];
  const path = str(result.filePath);
  if (path && Array.isArray(result.structuredPatch)) {
    const lines = hunkLines(result.structuredPatch);
    if (lines.length) return [countChange(path, "edited", lines)];
    if (result.type === "create" && typeof result.content === "string") return [countChange(path, "added", split(result.content).map((l) => "+" + l))];
  }
  // Files a shell command changed.
  return list(obj(result.bashEditDiff)?.files).map(obj).filter((f): f is Obj => !!f && !!str(f.filePath)).map((f) => countChange(String(f.filePath), "edited", hunkLines(f.hunks)));
}

export function claudeEntries(text: string): TranscriptEntry[] {
  const log = new Log();
  const seen = new Set<string>();
  records(text).forEach((r, n) => {
    if (r.isSidechain === true) return;
    const id = str(r.uuid) ?? "row" + n;
    if (seen.has(id)) return;
    seen.add(id);
    const at = time(r.timestamp);
    if (r.type === "system") {
      if (r.subtype === "compact_boundary") log.notice(id, at, "Earlier messages were summarized to make room");
      else if (r.subtype === "api_error") log.retry(id, at, `Could not reach Claude${apiReason(obj(r.error)?.message)}. Trying again.`);
      else if (r.subtype === "local_command" && str(r.content)) claudeUserText(log, id, at, String(r.content));
      else if (r.subtype === "informational" && (r.level === "warning" || r.level === "error") && str(r.content)) log.notice(id, at, String(r.content), r.level === "error" ? "error" : "info");
      return;
    }
    if (r.type === "attachment") {
      // Written while the agent was working.
      const a = obj(r.attachment);
      if (a?.type === "queued_command") claudeUserText(log, id, at, resultText(a.prompt));
      return;
    }
    const content = obj(r.message)?.content;
    if (r.type === "user") {
      if (r.isCompactSummary === true) return;
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : list(content);
      const said: string[] = [];
      let images = 0;
      for (const b of blocks.map(obj)) {
        if (b?.type === "tool_result" && str(b.tool_use_id)) {
          const extra = obj(r.toolUseResult);
          const tool = log.result(String(b.tool_use_id), resultText(b.content), b.is_error === true ? "failed" : "done", claudeFiles(extra));
          const answers = obj(extra?.answers);
          if (tool && answers) for (const q of tool.questions) q.answer = str(answers[q.question]) ? clip(plain(String(answers[q.question])), 1_000) : null;
        } else if (b?.type === "text" && str(b.text)) said.push(String(b.text));
        else if (b?.type === "image") images++;
      }
      if (r.isMeta !== true && (said.length || images)) claudeUserText(log, id, at, said.join("\n\n"), images);
      return;
    }
    if (r.type !== "assistant") return;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : list(content);
    blocks.map(obj).forEach((b, i) => {
      if (!b) return;
      if (b.type === "text" && str(b.text)) {
        if (r.isApiErrorMessage === true) log.notice(`${id}:${i}`, at, String(b.text), "error");
        else if (b.text !== "No response requested.") log.say("text", `${id}:${i}`, at, String(b.text));
      } else if (b.type === "thinking" && str(b.thinking)) log.say("thinking", `${id}:${i}`, at, String(b.thinking));
      else if ((b.type === "tool_use" || b.type === "server_tool_use" || b.type === "mcp_tool_use") && str(b.name)) log.call(str(b.id) ?? `${id}:${i}`, at, String(b.name), b.input);
      else if (typeof b.type === "string" && b.type.endsWith("_tool_result") && str(b.tool_use_id)) log.result(String(b.tool_use_id), resultText(b.content), "done");
    });
  });
  return log.finish();
}

/* ------------------------------------------------------------------------------------------------------- Codex */

/** Codex puts the exit code in the text: '{"output":…,"metadata":{"exit_code":1}}' or "Process exited with code 1 … Output:". */
function codexResult(value: unknown): { text: string; failed: boolean } {
  const o = obj(value);
  let text = resultText(value);
  let failed = o?.success === false || o?.is_error === true;
  const wrapped = text.startsWith("{") ? obj(json(text)) : null;
  if (wrapped && typeof wrapped.output === "string") {
    const code = obj(wrapped.metadata)?.exit_code;
    failed ||= typeof code === "number" && code !== 0;
    text = wrapped.output;
  }
  const head = /^(?:[^\n]*\n){0,6}?Output:\n/.exec(text)?.[0];
  if (head && /(?:Exit code|exited with code|Wall time|Chunk ID)/i.test(head)) {
    const code = /(?:Exit code:?|exited with code)\s*(-?\d+)/i.exec(head)?.[1];
    failed ||= !!code && code !== "0";
    text = text.slice(head.length);
  }
  return { text, failed };
}
/** Context Codex adds in the user's name: "<environment_context>…", the project's instructions, expanded skills. */
const CODEX_CONTEXT = /^\s*(?:<([A-Za-z_][\w-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$|# AGENTS\.md instructions|<INSTRUCTIONS>|<skill>)/;

export function codexEntries(text: string): TranscriptEntry[] {
  const log = new Log();
  const said: Array<{ type: string; text: string; ms: number }> = [];
  // The same message is recorded as an event, as a response item and, in newer versions, as a completed item.
  const say = (type: "user" | "text" | "thinking", id: string, at: string | null, value: string, images = 0): void => {
    const body = plain(value).trim();
    if (type === "user" && CODEX_CONTEXT.test(body)) return;
    const ms = at ? Date.parse(at) : 0;
    if (said.slice(-12).some((s) => s.type === type && s.text === body && Math.abs(s.ms - ms) < 3_000)) return;
    said.push({ type, text: body, ms });
    log.say(type, id, at, body, images);
  };
  const parts = (content: unknown): { text: string; images: number } => {
    let images = 0;
    const texts: string[] = [];
    for (const p of list(content).map(obj)) {
      if (!p) continue;
      if (/image/i.test(String(p.type))) images++;
      else if (str(p.text) && !CODEX_CONTEXT.test(String(p.text))) texts.push(String(p.text));
    }
    return { text: texts.join("\n\n"), images };
  };
  const summary = (v: unknown): string => list(v).map((s) => (typeof s === "string" ? s : str(obj(s)?.text) ?? "")).filter(Boolean).join("\n\n");
  // Only the end of a long record is read, so a row is named by its time and not by its place.
  const sameTime = new Map<string, number>();
  records(text).forEach((r) => {
    const p = obj(r.payload) ?? r;
    const at = time(r.timestamp);
    const stamp = str(r.timestamp) ?? "";
    const n = sameTime.get(stamp) ?? 0;
    sameTime.set(stamp, n + 1);
    const id = "c" + (str(p.id) ?? `${stamp}:${n}`);
    const callId = str(p.call_id) ?? id;
    if (r.type === "compacted") return log.notice(id, at, "Earlier messages were summarized to make room");
    if (r.type === "event_msg") {
      if (p.type === "user_message") say("user", id, at, str(p.message) ?? "", list(p.images).length + list(p.local_images).length);
      else if (p.type === "agent_message") say("text", id, at, str(p.message) ?? "");
      else if (p.type === "agent_reasoning") say("thinking", id, at, str(p.text) ?? "");
      else if (p.type === "turn_aborted") log.notice(id, at, p.reason === "replaced" ? "Replaced by a new message" : STOPPED);
      else if (p.type === "error") log.notice(id, at, str(p.message) ?? "Codex reported an error", "error");
      else if (p.type === "stream_error") log.retry(id, at, (str(p.message) ?? "The connection to Codex was lost") + ". Trying again.");
      else if (p.type === "patch_apply_end" && log.has(callId) && p.success === false) log.result(callId, [str(p.stdout), str(p.stderr)].filter(Boolean).join("\n"), "failed");
      else if (p.type === "item_completed") {
        const item = obj(p.item);
        const body = parts(item?.content);
        if (item?.type === "UserMessage") say("user", id, at, body.text, body.images);
        else if (item?.type === "AgentMessage") say("text", id, at, body.text);
        else if (item?.type === "Reasoning") say("thinking", id, at, summary(item.summary_text));
      }
      return;
    }
    if (r.type !== "response_item" && r.payload !== undefined) return;
    if (p.type === "message") {
      const body = parts(p.content);
      if (p.role === "user") { if (body.text || body.images) say("user", id, at, body.text, body.images); }
      else if (p.role === "assistant") say("text", id, at, body.text);
    } else if (p.type === "reasoning") say("thinking", id, at, summary(p.summary));
    else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call" || p.type === "tool_search_call") {
      const name = str(p.name) ?? (p.type === "local_shell_call" ? "local_shell" : p.type === "tool_search_call" ? "tool_search" : "tool");
      const server = str(p.namespace);
      log.call(callId, at, server?.startsWith("mcp__") ? `${server.replace(/__$/, "")}__${name}` : name, p.arguments ?? p.input ?? p.action);
    } else if (p.type === "web_search_call") { log.call(callId, at, "web_search", { action: p.action }); log.result(callId, "", p.status === "failed" ? "failed" : "done"); }
    else if (p.type === "function_call_output" || p.type === "custom_tool_call_output" || p.type === "tool_search_output") { const out = codexResult(p.output ?? p.tools); log.result(callId, out.text, out.failed ? "failed" : "done"); }
  });
  return log.finish();
}

/* ------------------------------------------------------------------------------------------------- Antigravity */

const AGY_QUIET = new Set(["USER_INPUT", "REQUEST", "PLANNER_RESPONSE", "ERROR_MESSAGE", "SYSTEM_MESSAGE", "EPHEMERAL_MESSAGE", "CHECKPOINT", "CONVERSATION_HISTORY", "KNOWLEDGE_ARTIFACTS", "TASK_BOUNDARY"]);

export function antigravityEntries(text: string): TranscriptEntry[] {
  // A step is written again when it changes: the last row of each step counts.
  const steps = new Map<number, Obj>();
  let next = 0;
  for (const r of records(text)) {
    const index = Number(r.step_index ?? next);
    if (!Number.isInteger(index)) continue;
    next = index + 1;
    steps.set(index, r);
  }
  const log = new Log();
  /** Calls whose result step has not come yet, oldest first: the record has no call ids. */
  let open: string[] = [];
  for (const [index, r] of [...steps].sort((a, b) => a[0] - b[0])) {
    const id = "s" + index, at = time(r.created_at), type = String(r.type ?? "");
    const err = typeof r.error === "string" ? r.error : str(obj(r.error)?.message) ?? "";
    const body = first(r, "content", "text", "response") ?? "";
    if (type === "USER_INPUT" || type === "REQUEST") {
      open = [];
      log.say("user", id, at, /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(body)?.[1] ?? body.replace(/<ADDITIONAL_METADATA>[\s\S]*$/, ""));
    } else if (type === "PLANNER_RESPONSE") {
      if (str(r.thinking)) log.say("thinking", id + ":t", at, String(r.thinking));
      if (body) log.say("text", id, at, body);
      list(r.tool_calls).slice(0, 40).map(obj).forEach((c, i) => { if (c && str(c.name)) { log.call(`${id}:${i}`, at, String(c.name), c.args); open.push(`${id}:${i}`); } });
      if (err) log.notice(id + ":e", at, err, "error");
    } else if (type === "ERROR_MESSAGE") log.notice(id, at, err || body || "Antigravity reported an error", "error");
    else if (!AGY_QUIET.has(type)) {
      const callId = open.shift();
      const status: ToolStatus = r.status === "ERROR" || err ? "failed" : r.status === "RUNNING" || r.status === "PENDING" ? "running" : r.status === "CANCELED" || r.status === "CANCELLED" ? "stopped" : "done";
      if (callId) log.result(callId, [body, err].filter(Boolean).join("\n"), status);
    }
  }
  return log.finish();
}

/* ---------------------------------------------------------------------------------------------------- OpenCode */

/** Rows of OpenCode's database: one per part, with the data of its message. */
export interface OpencodeRow { id: string; message_id: string; at: number; message: string; data: string }

export function opencodeEntries(rows: readonly unknown[]): TranscriptEntry[] {
  const log = new Log();
  const failed = new Set<string>();
  for (const raw of rows) {
    const row = obj(raw);
    const message = typeof row?.message === "string" ? obj(json(row.message)) : null;
    if (!row || !message) continue;
    const mid = String(row.message_id), id = str(row.id) ?? mid, at = time(row.at);
    const p = typeof row.data === "string" ? obj(json(row.data)) : null;
    if (p?.type === "text" && p.synthetic !== true && p.ignored !== true) log.say(message.role === "user" ? "user" : "text", id, at, str(p.text) ?? "");
    else if (p?.type === "reasoning") log.say("thinking", id, at, str(p.text) ?? "");
    else if (p?.type === "file" && message.role === "user" && String(p.mime).startsWith("image/")) log.say("user", id, at, "", 1);
    else if (p?.type === "compaction") log.notice(id, at, "Earlier messages were summarized to make room");
    else if (p?.type === "retry") log.retry(id, at, `${str(obj(obj(p.error)?.data)?.message) ?? "The model did not answer"}. Trying again.`);
    else if (p?.type === "tool" && str(p.tool)) {
      const state = obj(p.state) ?? {}, meta = obj(state.metadata) ?? {}, callId = str(p.callID) ?? id;
      const tool = log.call(callId, at, String(p.tool), state.input);
      if (tool.kind === "command" && !tool.title && str(state.title) && state.title !== tool.command) tool.title = clip(plain(String(state.title)), 200);
      if (state.status === "completed" || state.status === "error") {
        const diffs = [meta, ...list(meta.files)].map(obj).filter((d): d is Obj => !!d && !!str(d.diff ?? d.patch));
        const files = diffs.map((d) => countChange(first(d, "filepath", "filePath", "relativePath", "file") ?? tool.files[0]?.path ?? "file", d.type === "add" ? "added" : d.type === "delete" ? "deleted" : tool.files[0]?.change ?? "edited", unifiedLines(String(d.diff ?? d.patch))));
        const bad = state.status === "error" || (typeof meta.exit === "number" && meta.exit !== 0);
        log.result(callId, state.status === "error" ? str(state.error) ?? "" : resultText(state.output), bad ? "failed" : "done", files);
        list(meta.answers).forEach((a, i) => { const q = tool.questions[i]; if (q) q.answer = clip(plain(Array.isArray(a) ? a.join(", ") : String(a)), 1_000); });
      }
    }
    const error = obj(message.error);
    if (error && !failed.has(mid)) {
      failed.add(mid);
      if (error.name === "MessageAbortedError") log.notice(mid + ":e", at, STOPPED);
      else log.notice(mid + ":e", at, str(obj(error.data)?.message) ?? str(error.name) ?? "OpenCode reported an error", "error");
    }
  }
  return log.finish();
}

/**
 * Newest parts of one OpenCode conversation, oldest first. Runs in the child process of agySwarmMirror's reader, inside the
 * user's sandbox: the database is agent-writable. Parts over 200 KB are left out.
 */
export const OPENCODE_SCRIPT = `
try {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1], { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    db.exec("PRAGMA busy_timeout = 100");
    const real = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('message', 'part')").get().n === 2;
    const rows = real ? db.prepare("SELECT m.id AS message_id, m.time_created AS mt, m.data AS message, p.id AS id, p.time_created AS at, CASE WHEN length(p.data) < 200000 THEN p.data ELSE NULL END AS data FROM message m LEFT JOIN part p ON p.message_id = m.id WHERE m.session_id = ? AND length(m.data) < 200000 ORDER BY m.time_created DESC, m.id DESC, p.id DESC LIMIT ?").all(process.argv[2], Number(process.argv[3])) : [];
    const out = []; let size = 0;
    for (const r of rows) {
      let message = "{}";
      try { const m = JSON.parse(r.message); message = JSON.stringify({ role: m.role, error: m.error }); } catch {}
      const row = { id: r.id || r.message_id, message_id: r.message_id, at: r.at || r.mt, message, data: r.data || "" };
      size += row.data.length + message.length;
      if (size > 1800000) break;
      out.push(row);
    }
    process.stdout.write(JSON.stringify(out.reverse()));
  } finally { try { db.close(); } catch {} }
} catch { process.stdout.write("[]"); }
`;

/* ------------------------------------------------------------------------------------------------------------- */

const DECODERS = { claude: claudeEntries, codex: codexEntries, antigravity: antigravityEntries };
export const decodeTranscript = (provider: keyof typeof DECODERS, text: string): TranscriptEntry[] => DECODERS[provider](text);

/**
 * The newest entries that fit in one answer. `cut` says that older ones were left out. When they begin inside a turn, the
 * message that started the turn comes first, so that long work never loses what it was asked.
 */
export function newestEntries(entries: readonly TranscriptEntry[], max = MAX_ENTRIES, maxChars = MAX_RESPONSE_CHARS): { entries: TranscriptEntry[]; cut: boolean } {
  let size = 0;
  let from = entries.length;
  while (from > 0 && entries.length - from < max) {
    size += JSON.stringify(entries[from - 1]).length;
    if (size > maxChars && from < entries.length) break;
    from--;
  }
  const page = entries.slice(from);
  if (from > 0 && page[0]?.type !== "user") {
    const asked = entries.slice(0, from).reverse().find((e) => e.type === "user");
    if (asked) page.unshift(asked);
  }
  return { entries: page, cut: from > 0 };
}
