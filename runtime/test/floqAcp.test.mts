import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { after, test } from "node:test";

const script = new URL("../dist/image/floq-acp.mjs", import.meta.url);
let server: Server;
let baseUrl: string;
let behavior: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
const requests: Array<{ body: Record<string, unknown>; authorization?: string }> = [];
server = createServer((req, res) => {
  const chunks: Buffer[] = []; req.on("data", (chunk: Buffer) => chunks.push(chunk)); req.on("end", () => {
    requests.push({ body: JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>, authorization: req.headers.authorization });
    behavior(req, res);
  });
});
after(async () => { server.close(); await once(server, "close"); });

type Rpc = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };
async function setup(): Promise<{ child: ChildProcess; next: () => Promise<Rpc> }> {
  requests.length = 0;
  if (!server.listening) { server.listen(0, "127.0.0.1"); await once(server, "listening"); }
  const address = server.address(); assert(address && typeof address === "object"); baseUrl = `http://127.0.0.1:${address.port}`;
  const child = spawn(process.execPath, [script.pathname, "--url", baseUrl, "--agent", "12345678-1234-1234-1234-123456789012"], { env: { ...process.env, FLOQ_AGUI_TOKEN: "test-token" }, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = ""; const lines: Rpc[] = []; const waiters: Array<(rpc: Rpc) => void> = [];
  child.stdout!.setEncoding("utf8"); child.stdout!.on("data", (part: string) => {
    buffer += part;
    for (;;) { const end = buffer.indexOf("\n"); if (end < 0) break; const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (!line) continue; const rpc = JSON.parse(line) as Rpc; const waiter = waiters.shift(); if (waiter) waiter(rpc); else lines.push(rpc); }
  });
  return { child, next: () => lines.length ? Promise.resolve(lines.shift()!) : new Promise((resolve) => waiters.push(resolve)) };
}
function send(child: ChildProcess, id: number, method: string, params: Record<string, unknown> = {}): void { child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); }
async function stop(child: ChildProcess): Promise<void> { child.kill(); await once(child, "exit"); }

test("floq-acp speaks ACP and streams AG-UI text", async () => {
  behavior = (_req, res) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(`data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", delta: "Hello " })}\n\ndata: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", delta: "from Floq" })}\n\ndata: ${JSON.stringify({ type: "RUN_FINISHED" })}\n\n`); };
  const { child, next } = await setup();
  send(child, 1, "initialize", { protocolVersion: 1 }); assert.equal((await next()).result?.protocolVersion, 1);
  send(child, 2, "session/new"); const created = await next(); const sessionId = String(created.result?.sessionId); assert.ok(sessionId);
  send(child, 3, "session/prompt", { sessionId, prompt: [{ type: "text", text: "Hi" }, { type: "image", data: "ignored" }, { type: "text", text: " there" }] });
  const update1 = await next(); const update2 = await next(); const completed = await next();
  assert.equal((update1.params?.update as Record<string, unknown>).sessionUpdate, "agent_message_chunk");
  assert.equal(((update1.params?.update as Record<string, unknown>).content as Record<string, unknown>).text, "Hello ");
  assert.equal(((update2.params?.update as Record<string, unknown>).content as Record<string, unknown>).text, "from Floq");
  assert.deepEqual(completed.result, { stopReason: "end_turn" });
  assert.equal(requests[0]?.authorization, "Bearer test-token");
  assert.deepEqual(requests[0]?.body.messages, [{ id: (requests[0]?.body.messages as Array<Record<string, unknown>>)[0]?.id, role: "user", content: "Hi there" }]);
  await stop(child);
});

test("floq-acp cancels an active prompt", async () => {
  behavior = (_req, res) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.flushHeaders(); };
  const { child, next } = await setup(); send(child, 1, "session/new"); const sessionId = String((await next()).result?.sessionId);
  send(child, 2, "session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
  while (requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  send(child, 3, "session/cancel", { sessionId }); assert.deepEqual((await next()).result, {});
  assert.deepEqual((await next()).result, { stopReason: "cancelled" }); await stop(child);
});

test("floq-acp reports unauthorized AG-UI access", async () => {
  behavior = (_req, res) => { res.writeHead(401); res.end("unauthorized"); };
  const { child, next } = await setup(); send(child, 1, "session/new"); const sessionId = String((await next()).result?.sessionId);
  send(child, 2, "session/prompt", { sessionId, prompt: [{ type: "text", text: "Hi" }] });
  const update = await next(); const complete = await next();
  assert.match(String(((update.params?.update as Record<string, unknown>).content as Record<string, unknown>).text), /401/);
  assert.deepEqual(complete.result, { stopReason: "end_turn" }); await stop(child);
});
