import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { realpathSync } from "node:fs";

type Rpc = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
type Content = { type: string; text?: string; [key: string]: unknown };

const argv = process.argv.slice(2);
const marker = argv.indexOf("--");
const agentCommand = marker >= 0 ? argv[marker + 1] : undefined;
const agentArgs = marker >= 0 ? argv.slice(marker + 2) : [];
if (!agentCommand) { process.stderr.write("ACP bridge requires an agent command after --\n"); process.exit(2); }

const child = spawn(agentCommand, agentArgs, { cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32" });
let nextId = 1;
let inputBuffer = "";
let promptActive = false;
let sessionId = process.env.FLOQ_ACP_SESSION_ID ?? "";
let supportsLoad = false;
const promptQueue: string[] = [];
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

const send = (message: Rpc) => child.stdin.write(JSON.stringify(message) + "\n");
function request(method: string, params: Record<string, unknown>): Promise<unknown> {
  const id = nextId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolvePromise, reject) => pending.set(id, { resolve: resolvePromise, reject }));
}
function respond(id: number | string, result: unknown): void { send({ jsonrpc: "2.0", id, result }); }
function error(id: number | string, message: string): void { send({ jsonrpc: "2.0", id, error: { code: -32601, message } }); }
function display(text: string): void { if (text) process.stdout.write(text); }
function reportStatus(status: "working" | "idle"): void { display(`\x1b]0;FLOQ_ACP_STATUS=${status}\x07`); }

function permissionOptions(params: Record<string, unknown>): Array<{ optionId: string; name: string }> {
  const options = Array.isArray(params.options) ? params.options : [];
  return options.filter((option): option is Record<string, unknown> => !!option && typeof option === "object" && typeof (option as Record<string, unknown>).optionId === "string").map((option) => ({ optionId: String(option.optionId), name: String(option.name ?? option.kind ?? option.optionId) }));
}

async function handleRequest(msg: Rpc): Promise<void> {
  const id = msg.id!;
  const params = msg.params ?? {};
  if (msg.method === "session/request_permission") {
    const options = permissionOptions(params);
    if (process.env.FLOQ_ACP_AUTO_APPROVE === "1") {
      const allow = options.find((item) => /allow|approve|once/i.test(item.name + " " + item.optionId));
      if (allow) return respond(id, { outcome: { outcome: "selected", optionId: allow.optionId } });
    }
    display("\nPermission requested\n" + options.map((item, index) => `  ${index + 1}. ${item.name}`).join("\n") + "\nSelect an option: ");
    const choice = await readLine();
    const selected = options[Number(choice.trim()) - 1];
    return respond(id, selected ? { outcome: { outcome: "selected", optionId: selected.optionId } } : { outcome: { outcome: "cancelled" } });
  }
  if (msg.method === "fs/read_text_file") {
    const path = withinCwd(String(params.path ?? ""));
    try { return respond(id, { content: await import("node:fs/promises").then((fs) => fs.readFile(path, "utf8")) }); }
    catch (cause) { return respond(id, { content: "", error: String(cause) }); }
  }
  if (msg.method === "fs/write_text_file") {
    const path = withinCwd(String(params.path ?? ""));
    try { const fs = await import("node:fs/promises"); await fs.mkdir(resolve(path, ".."), { recursive: true }); await fs.writeFile(path, String(params.content ?? "")); return respond(id, {}); }
    catch (cause) { return error(id, String(cause)); }
  }
  if (msg.method === "terminal/create") return respond(id, { terminalId: "unsupported" });
  error(id, `Unsupported ACP client method: ${msg.method ?? "unknown"}`);
}

function withinCwd(path: string): string {
  const root = realpathSync(process.cwd());
  const target = resolve(root, path);
  if (target !== root && !target.startsWith(root + "/")) throw new Error("ACP path is outside the session directory");
  let existing = target;
  while (true) {
    try {
      const actual = realpathSync(existing);
      if (actual !== root && !actual.startsWith(root + "/")) throw new Error("ACP path is outside the session directory");
      break;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      const parent = resolve(existing, "..");
      if (parent === existing) throw cause;
      existing = parent;
    }
  }
  return target;
}

let lineResolve: ((value: string) => void) | null = null;
function readLine(): Promise<string> { return new Promise((resolveLine) => { lineResolve = resolveLine; }); }

async function handleUpdate(params: Record<string, unknown>): Promise<void> {
  const update = params.update as Record<string, unknown> | undefined;
  if (!update) return;
  switch (update.sessionUpdate) {
    case "agent_message_chunk": case "agent_message":
      if (typeof (update.content as Content)?.text === "string") display((update.content as Content).text!);
      break;
    case "agent_thought_chunk": case "agent_thought":
      if (typeof (update.content as Content)?.text === "string") display("\x1b[2m" + (update.content as Content).text + "\x1b[0m");
      break;
    case "tool_call": case "tool_call_update":
      display(`\n[${String(update.status ?? "tool")}] ${String(update.title ?? update.kind ?? "Working")}\n`);
      break;
    case "plan":
      display("\nPlan updated\n");
      break;
    case "current_mode_update": case "session_info_update": break;
    default: break;
  }
}

const agentOut = createInterface({ input: child.stdout });
agentOut.on("line", (line) => {
  let message: Rpc;
  try { message = JSON.parse(line) as Rpc; } catch { return; }
  if (message.id !== undefined && message.method) { void handleRequest(message).catch((cause) => error(message.id!, String(cause))); return; }
  if (typeof message.id === "number" && pending.has(message.id)) {
    const waiter = pending.get(message.id)!; pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
    return;
  }
  if (message.method === "session/update") void handleUpdate(message.params ?? {});
});

child.on("error", (cause) => { display(`\nFailed to start ACP agent: ${cause.message}\n`); process.exitCode = 1; });
child.on("exit", (code) => { display(`\nACP agent exited (${code ?? "signal"})\n`); process.exit(code ?? 1); });

async function start(): Promise<void> {
  const init = await request("initialize", { protocolVersion: 1, clientInfo: { name: "floq", version: "1" }, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }) as Record<string, unknown>;
  const caps = init.agentCapabilities as Record<string, unknown> | undefined;
  supportsLoad = Boolean(caps?.loadSession);
  const info = process.env.FLOQ_ACP_SESSION_ID;
  if (info && supportsLoad) sessionId = info;
  if (sessionId && supportsLoad) {
    await request("session/load", { sessionId, cwd: process.cwd(), mcpServers: [] });
  } else {
    const created = await request("session/new", { cwd: process.cwd(), mcpServers: [] }) as Record<string, unknown>;
    sessionId = String(created.sessionId ?? "");
  }
  if (sessionId) display(`\x1b]0;FLOQ_ACP_SESSION_ID=${sessionId}\x07`);
  display("\nACP agent ready. Enter sends a prompt; Ctrl-C cancels a running turn.\n> ");
  reportStatus("idle");
  promptActive = true;
  const initial = process.env.FLOQ_ACP_INITIAL_PROMPT;
  if (initial) { delete process.env.FLOQ_ACP_INITIAL_PROMPT; submitPrompt(initial); }
  else drainPromptQueue();
}

function submitPrompt(text: string): void {
  if (!text.trim()) { display("\n> "); return; }
  if (!sessionId || !promptActive) { promptQueue.push(text); return; }
  promptActive = false;
  reportStatus("working");
  display("\n");
  void request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }).then(() => {
    display("\n\n> "); promptActive = true; reportStatus("idle"); drainPromptQueue();
  }).catch((cause) => { display(`\nACP prompt failed: ${String(cause)}\n> `); promptActive = true; reportStatus("idle"); drainPromptQueue(); });
}

function drainPromptQueue(): void {
  if (promptActive && sessionId && promptQueue.length) submitPrompt(promptQueue.shift()!);
}

process.stdin.on("data", (data: Buffer) => {
  inputBuffer += data.toString("utf8");
  for (;;) {
    const start = inputBuffer.indexOf("\x1b[200~");
    if (start >= 0) {
      const end = inputBuffer.indexOf("\x1b[201~", start + 6);
      if (end < 0) break;
      const text = inputBuffer.slice(start + 6, end);
      inputBuffer = inputBuffer.slice(end + 6).replace(/^(?:\r\n|\r|\n)/, "");
      submitPrompt(text);
      continue;
    }
    const newline = inputBuffer.search(/[\r\n]/);
    if (newline < 0) {
      const ctrlC = inputBuffer.indexOf("\u0003");
      if (ctrlC >= 0) {
        inputBuffer = inputBuffer.replace("\u0003", "");
        if (!promptActive) void request("session/cancel", { sessionId }).catch(() => undefined); else child.kill("SIGINT");
        continue;
      }
      break;
    }
    const line = inputBuffer.slice(0, newline);
    inputBuffer = inputBuffer.slice(newline + 1).replace(/^\n/, "");
    if (lineResolve) { const done = lineResolve; lineResolve = null; done(line); }
    else submitPrompt(line);
  }
});

process.on("SIGINT", () => {
  if (!promptActive && sessionId) void request("session/cancel", { sessionId }).catch(() => undefined);
  else display("\n> ");
});
process.on("SIGTERM", () => {
  try { if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGTERM"); else child.kill("SIGTERM"); } catch { /* already stopped */ }
});

void start().catch((cause) => { display(`\nACP initialization failed: ${String(cause)}\n`); process.exitCode = 1; child.kill(); });
