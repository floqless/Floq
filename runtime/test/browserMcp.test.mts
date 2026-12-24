import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { PLAYWRIGHT_MCP_TOOLS, PLAYWRIGHT_MCP_VERSION } from "../src/browserMcpTools.js";
import { BrowserMcpService, validateBrowserMcpHostOrigin } from "../dist/browserMcp.js";

const packageJson = new URL("../image/browser/package.json", import.meta.url);
const lockJson = new URL("../image/browser/package-lock.json", import.meta.url);
const require = createRequire(packageJson);
const installed = require("@playwright/mcp") as { createConnection(config: unknown, contextGetter: () => Promise<never>): Promise<{ connect(transport: unknown): Promise<void>; close(): Promise<void> }> };

test("generated browser tools match the pinned Playwright MCP tools/list without opening a browser", async () => {
  const lock = JSON.parse(readFileSync(lockJson, "utf8")) as { packages?: Record<string, { version?: string }> };
  const pinned = lock.packages?.["node_modules/@playwright/mcp"]?.version;
  assert.equal(pinned, PLAYWRIGHT_MCP_VERSION, "update the generated tool list and its pinned version together");
  assert.ok(!PLAYWRIGHT_MCP_TOOLS.some((tool) => tool.name === "browser_run_code_unsafe"));
  const installedPackage = require("@playwright/mcp/package.json") as { version: string };
  assert.equal(installedPackage.version, pinned);

  const server = await installed.createConnection(
    { browser: { browserName: "chromium" }, imageResponses: "omit" },
    async () => { throw new Error("tools/list must not ask for a browser context"); },
  );
  let resolveResponse!: (message: Record<string, unknown>) => void;
  let response = new Promise<Record<string, unknown>>((resolve) => { resolveResponse = resolve; });
  const transport = {
    onmessage: undefined as ((message: Record<string, unknown>) => void) | undefined,
    onerror: undefined as ((error: Error) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    async start() {},
    async close() {},
    async send(message: Record<string, unknown>) {
      if (message.id !== undefined) resolveResponse(message);
    },
    receive(message: Record<string, unknown>) { this.onmessage?.(message); },
  };
  try {
    await server.connect(transport);
    transport.receive({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "floq-tool-list-test", version: "1" } } });
    await response;
    response = new Promise<Record<string, unknown>>((resolve) => { resolveResponse = resolve; });
    transport.receive({ jsonrpc: "2.0", method: "notifications/initialized" });
    transport.receive({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const result = await response;
    const packageTools = (result.result as { tools: Array<{ name: string }> }).tools.filter((tool) => tool.name !== "browser_run_code_unsafe");
    assert.deepEqual(packageTools, PLAYWRIGHT_MCP_TOOLS);
  } finally {
    await server.close();
  }
});

test("shared browser MCP tools/list is immediate and does not start the browser", async (t) => {
  let browserStarts = 0;
  const service = new BrowserMcpService({} as never, { async ensure() { browserStarts++; throw new Error("must not start for tools/list"); } } as never);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    let body: unknown;
    try { if (raw) body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
    await service.handleRequest(req, res, body, "user-1", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await service.shutdown(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const initialized = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) });
  assert.equal(initialized.status, 200);
  const sessionId = initialized.headers.get("mcp-session-id");
  assert.ok(sessionId);
  const sessionHeaders = { ...headers, "mcp-session-id": sessionId };
  const notified = await fetch(url, { method: "POST", headers: sessionHeaders, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  assert.equal(notified.status, 202);
  const listed = await fetch(url, { method: "POST", headers: sessionHeaders, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) });
  assert.equal(listed.status, 200);
  const event = (await listed.text()).split("\n").find((line) => line.startsWith("data: "));
  assert.ok(event);
  const result = JSON.parse(event.slice("data: ".length)) as { result: { tools: unknown[] } };
  assert.deepEqual(result.result.tools, PLAYWRIGHT_MCP_TOOLS);
  assert.equal(browserStarts, 0);
  const refused = await fetch(url, { method: "POST", headers: sessionHeaders, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_run_code_unsafe", arguments: { code: "process.exit(0)" } } }) });
  const refusedEvent = (await refused.text()).split("\n").find((line) => line.startsWith("data: "));
  assert.ok(refusedEvent);
  assert.equal((JSON.parse(refusedEvent.slice("data: ".length)) as { result?: { isError?: boolean } }).result?.isError, true);
  assert.equal(browserStarts, 0, "unsafe tools are rejected before worker/browser startup");
});

test("browser MCP host and origin validation rejects remote hosts and cross-origin requests", () => {
  const request = (host: string, origin?: string) => ({ headers: { host, ...(origin ? { origin } : {}) } }) as never;
  assert.equal(validateBrowserMcpHostOrigin(request("127.0.0.1:8787"), 8787, "0.0.0.0"), true);
  assert.equal(validateBrowserMcpHostOrigin(request("10.255.255.1:8787"), 8787, "0.0.0.0"), true);
  assert.equal(validateBrowserMcpHostOrigin(request("evil.example:8787"), 8787, "0.0.0.0"), false);
  assert.equal(validateBrowserMcpHostOrigin(request("127.0.0.1:8787", "http://evil.example:8787"), 8787, "0.0.0.0"), false);
});
