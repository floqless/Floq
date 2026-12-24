#!/usr/bin/env node
// One lazy Playwright MCP worker per user. Runtime sends authorization only over stdin, never argv or a file.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const require = createRequire("/opt/floq/playwright-mcp/package.json");
const playwrightMcp = require("@playwright/mcp") as { createConnection(config: unknown, contextGetter: () => Promise<unknown>): Promise<{ connect(transport: unknown): Promise<void>; close(): Promise<void> }> };
const playwright = require("playwright-core") as { chromium: { connectOverCDP(endpoint: string, options: { headers: Record<string, string> }): Promise<{ contexts(): Array<unknown>; close(): Promise<void> }> } };

interface Request {
  id: string;
  op: "call" | "close";
  mcpSessionId: string;
  agentSessionId?: string;
  endpoint?: string;
  token?: string;
  workspaceRoot?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}
interface Rpc { jsonrpc: "2.0"; id?: string | number; method?: string; params?: unknown; result?: unknown; error?: { message?: string } }
interface InternalTransport {
  onmessage?: (message: Rpc) => void;
  onerror?: (error: Error) => void;
  onclose?: () => void;
  start(): Promise<void>;
  close(): Promise<void>;
  send(message: Rpc): Promise<void>;
  receive(message: Rpc): void;
}
interface McpSession {
  server: { connect(transport: unknown): Promise<void>; close(): Promise<void> };
  transport: InternalTransport;
  nextRpcId: number;
  pending: Map<string, { resolve(message: Rpc): void; reject(error: Error): void }>;
  endpoint: string;
  token: string;
  workspaceRoot: string;
  browser?: { contexts(): Array<unknown>; close(): Promise<void> };
  context?: unknown;
  initialize?: Promise<void>;
}

const sessions = new Map<string, McpSession>();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = (id: string, value: Omit<{ id: string; message?: Rpc; error?: string }, "id">) => process.stdout.write(JSON.stringify({ id, ...value }) + "\n");

function localTransport(session: McpSession): InternalTransport {
  return {
    async start() {},
    async close() {},
    async send(message) {
      if (message.method === "roots/list" && message.id !== undefined) {
        session.transport.receive({ jsonrpc: "2.0", id: message.id, result: { roots: [{ uri: pathToFileURL(session.workspaceRoot).href, name: "project workspace" }] } });
        return;
      }
      if (message.id === undefined) return;
      const pending = session.pending.get(String(message.id));
      if (!pending) return;
      session.pending.delete(String(message.id));
      pending.resolve(message);
    },
    receive(message) { this.onmessage?.(message); },
  };
}

function rpc(session: McpSession, method: string, params?: unknown): Promise<Rpc> {
  const id = String(++session.nextRpcId);
  const response = new Promise<Rpc>((resolve, reject) => session.pending.set(id, { resolve, reject }));
  session.transport.receive({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  return response;
}

async function makeSession(request: Request): Promise<McpSession> {
  const mcpSessionId = request.mcpSessionId;
  const outputDir = join(process.env.HOME || homedir(), ".floq", "browser", "output", mcpSessionId);
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  const state: McpSession = {
    server: undefined as unknown as McpSession["server"],
    transport: undefined as unknown as InternalTransport,
    nextRpcId: 0,
    pending: new Map<string, { resolve(message: Rpc): void; reject(error: Error): void }>(),
    endpoint: request.endpoint!,
    token: request.token!,
    workspaceRoot: request.workspaceRoot!,
    browser: undefined as McpSession["browser"],
    context: undefined,
  };
  state.transport = localTransport(state);
  state.server = await playwrightMcp.createConnection({ browser: { browserName: "chromium", cdpEndpoint: state.endpoint, cdpHeaders: { Authorization: "Bearer " + state.token } }, outputDir, imageResponses: "omit" }, async () => {
    if (!state.context) {
      state.browser = await playwright.chromium.connectOverCDP(state.endpoint, { headers: { Authorization: "Bearer " + state.token } });
      state.context = state.browser.contexts()[0];
      if (!state.context) throw new Error("Persistent browser context is unavailable");
    }
    return state.context;
  });
  await state.server.connect(state.transport);
  state.initialize = (async () => {
    await rpc(state, "initialize", { protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: false } }, clientInfo: { name: "floq-browser-worker", version: "1" } });
    state.transport.receive({ jsonrpc: "2.0", method: "notifications/initialized" });
  })();
  await state.initialize;
  return state;
}

async function closeSession(id: string): Promise<void> {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  await Promise.all((session.browser?.contexts()[0] as { pages?(): Array<{ close(): Promise<void> }> } | undefined)?.pages?.().map((page) => page.close().catch(() => undefined)) ?? []);
  await session.server.close().catch(() => undefined);
  // Browser.close disconnects a connectOverCDP client; the daemon and persistent context remain running.
  await session.browser?.close().catch(() => undefined);
}

input.on("line", (line) => {
  void (async () => {
    let request: Request;
    try { request = JSON.parse(line) as Request; } catch { return; }
    if (request.op === "close") {
      await closeSession(request.mcpSessionId);
      reply(request.id, {});
      return;
    }
    try {
      let session = sessions.get(request.mcpSessionId);
      if (!session) {
        if (!request.endpoint || !request.token) throw new Error("Browser connection is unavailable");
        session = await makeSession(request);
        sessions.set(request.mcpSessionId, session);
      }
      if (request.endpoint) session.endpoint = request.endpoint;
      if (request.token) session.token = request.token;
      const message = await rpc(session, "tools/call", { name: request.name, arguments: request.arguments ?? {} });
      reply(request.id, { message });
    } catch (error) {
      reply(request.id, { error: error instanceof Error ? error.message.slice(0, 300) : "Browser worker failed" });
    }
  })();
});

process.on("SIGTERM", () => {
  void Promise.all([...sessions.keys()].map((id) => closeSession(id))).finally(() => process.exit(0));
});
