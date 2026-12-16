import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

type Rpc = { jsonrpc: "2.0"; id?: string | number; method?: string; params?: Record<string, unknown> };
const args = process.argv.slice(2);
function arg(name: string): string | undefined { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; }
const baseUrl = arg("--url")?.replace(/\/$/, "");
const agentId = arg("--agent");
let token = process.env.FLOQ_AGUI_TOKEN ?? "";
const tokenFile = arg("--token-file");
if (!token && tokenFile) token = (await readFile(tokenFile, "utf8")).trim();
if (!baseUrl || !agentId || !token) {
  process.stderr.write("Usage: node floq-acp.mjs --url URL --agent UUID [--token-file PATH] (or set FLOQ_AGUI_TOKEN)\n");
  process.exit(2);
}

const input = createInterface({ input: process.stdin });
let sessionId = "";
let active: { sessionId: string; controller: AbortController } | undefined;
const write = (message: unknown): void => { process.stdout.write(`${JSON.stringify(message)}\n`); };
const result = (id: string | number, value: unknown) => write({ jsonrpc: "2.0", id, result: value });
const rpcError = (id: string | number, message: string) => write({ jsonrpc: "2.0", id, error: { code: -32601, message } });
const chunk = (sid: string, text: string) => write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

async function prompt(id: string | number, params: Record<string, unknown>): Promise<void> {
  const sid = String(params.sessionId ?? "");
  if (!sid || sid !== sessionId) return rpcError(id, "Unknown session");
  const blocks = Array.isArray(params.prompt) ? params.prompt : [];
  const text = blocks.filter((b): b is Record<string, unknown> => !!b && typeof b === "object" && (b as Record<string, unknown>).type === "text").map((b) => String(b.text ?? "")).join("");
  const controller = new AbortController(); active = { sessionId: sid, controller };
  try {
    const response = await fetch(`${baseUrl}/v1/ag-ui/agents/${encodeURIComponent(agentId!)}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ threadId: sid, runId: randomUUID(), messages: [{ id: randomUUID(), role: "user", content: text }], tools: [], context: [], state: {}, forwardedProps: {} }), signal: controller.signal,
    });
    if (!response.ok) {
      const explanation = response.status === 401 ? "Floq AG-UI token is invalid or expired (401)." : response.status === 403 ? "Floq AG-UI token is not authorized for this agent (403)." : response.status === 429 ? "Floq AG-UI rate limit reached (429); retry shortly." : `Floq request failed (${response.status}).`;
      chunk(sid, explanation); result(id, { stopReason: "end_turn" }); return;
    }
    if (!response.body) throw new Error("Floq returned an empty event stream");
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
    while (true) {
      const { done, value } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data || data === "[DONE]") continue;
        let event: Record<string, unknown>; try { event = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
        if (event.type === "TEXT_MESSAGE_CONTENT" && typeof event.delta === "string") chunk(sid, event.delta);
        if (event.type === "RUN_ERROR") { if (typeof event.message === "string") chunk(sid, event.message); result(id, { stopReason: "end_turn" }); active = undefined; return; }
        if (event.type === "RUN_FINISHED") { result(id, { stopReason: "end_turn" }); active = undefined; return; }
      }
      if (done) break;
    }
    result(id, { stopReason: "end_turn" });
  } catch (cause) {
    if (controller.signal.aborted) result(id, { stopReason: "cancelled" });
    else { process.stderr.write(`Floq ACP prompt failed: ${cause instanceof Error ? cause.message : String(cause)}\n`); chunk(sid, "The Floq agent request failed."); result(id, { stopReason: "end_turn" }); }
  } finally { if (active?.controller === controller) active = undefined; }
}

input.on("line", (line) => {
  let message: Rpc; try { message = JSON.parse(line) as Rpc; } catch { process.stderr.write("Ignoring malformed JSON-RPC input\n"); return; }
  if (message.id === undefined || !message.method) return;
  const id = message.id; const params = message.params ?? {};
  if (message.method === "initialize") return result(id, { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { text: true } }, agentInfo: { name: "floq-acp", version: "1.0.0" } });
  if (message.method === "session/new") { sessionId = randomUUID(); return result(id, { sessionId }); }
  if (message.method === "session/prompt") { void prompt(id, params); return; }
  if (message.method === "session/cancel") {
    if (active && String(params.sessionId ?? "") === active.sessionId) active.controller.abort();
    return result(id, {});
  }
  rpcError(id, `Method not found: ${message.method}`);
});
