import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";

test("small stdio adapter forwards MCP messages to the shared HTTP endpoint", async (t) => {
  const seen: Array<{ method: string; session?: string }> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const message = raw ? JSON.parse(raw) as { method: string; id?: number } : { method: "" };
    assert.equal(req.headers.authorization, "Bearer test-only-token");
    seen.push({ method: message.method, session: req.headers["mcp-session-id"] as string | undefined });
    if (message.method === "initialize") {
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "test-session" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "test", version: "1" } } })}\n\n`);
    } else if (message.method === "tools/list") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "browser_test" }] } })}\n\n`);
    } else res.writeHead(202).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const child = spawn(process.execPath, [new URL("../dist/image/floq-browser-mcp.mjs", import.meta.url).pathname], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", FLOQ_API_URL: `http://127.0.0.1:${address.port}`, FLOQ_AGENT_TOKEN: "test-only-token" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const output: string[] = [];
  let buffered = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffered += chunk;
    for (;;) {
      const end = buffered.indexOf("\n");
      if (end < 0) break;
      output.push(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
    }
  });
  const waitForOutput = async (count: number): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 2_000;
    while (output.length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(output.length >= count, "adapter response timed out");
    return JSON.parse(output[count - 1]) as Record<string, unknown>;
  };
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null) await Promise.race([new Promise<void>((resolve) => child.once("exit", () => resolve())), new Promise<void>((resolve) => setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 1_500))]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  assert.equal((await waitForOutput(1)).id, 1);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  const listed = await waitForOutput(2);
  assert.equal(listed.id, 2);
  assert.deepEqual((listed.result as { tools: unknown[] }).tools, [{ name: "browser_test" }]);
  assert.deepEqual(seen, [
    { method: "initialize", session: undefined },
    { method: "notifications/initialized", session: "test-session" },
    { method: "tools/list", session: "test-session" },
  ]);
});
