import readline from "node:readline";

const input = readline.createInterface({ input: process.stdin });
let nextId = 10;
let pendingPrompt = null;
function send(message) { process.stdout.write(JSON.stringify(message) + "\n"); }
input.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize") return send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (message.method === "session/new") return send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "fake-session" } });
  if (message.method === "session/load") { process.stderr.write("loaded:" + message.params.sessionId + "\n"); return send({ jsonrpc: "2.0", id: message.id, result: { sessionId: message.params.sessionId } }); }
  if (message.method === "session/prompt") {
    pendingPrompt = message.id;
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `received:${message.params.prompt[0].text}` } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "streamed reply" } } } });
    if (process.env.FAKE_HOLD === "1") return;
    if (process.env.FAKE_PERMISSION === "1") {
      send({ jsonrpc: "2.0", id: nextId++, method: "session/request_permission", params: { sessionId: message.params.sessionId, options: [{ optionId: "deny", name: "Reject" }, { optionId: "allow-once", name: "Allow once" }] } });
      return;
    }
    return send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }
  if (message.method === "session/cancel") {
    if (pendingPrompt !== null) send({ jsonrpc: "2.0", id: pendingPrompt, result: { stopReason: "cancelled" } });
    pendingPrompt = null;
    return send({ jsonrpc: "2.0", id: message.id, result: {} });
  }
  if (message.id !== undefined && message.method === undefined && message.result?.outcome) {
    const selected = message.result.outcome.optionId;
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: process.env.FLOQ_ACP_AUTO_APPROVE === "1" ? "permission:auto-approved" : `permission:selected:${selected}` } } } });
    if (pendingPrompt !== null) send({ jsonrpc: "2.0", id: pendingPrompt, result: { stopReason: "end_turn" } });
    pendingPrompt = null;
    return;
  }
  if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
