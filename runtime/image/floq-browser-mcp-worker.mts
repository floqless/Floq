#!/usr/bin/env node
// One lazy Playwright MCP worker per user. Runtime sends authorization only over stdin, never argv or a file.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { getOrCreateSession } from "./browser-mcp-session-cache.mjs";
import { closeWorkerSessions, ensureBrowserContext, PendingWorkerCalls, SerialToolQueue, type SessionLifecycle } from "./browser-mcp-worker-state.mjs";

const require = createRequire("/opt/floq/playwright-mcp/package.json");
const playwrightMcp = require("@playwright/mcp") as { createConnection(config: unknown, contextGetter: () => Promise<unknown>): Promise<{ connect(transport: unknown): Promise<void>; close(): Promise<void> }> };
const playwright = require("playwright-core") as { chromium: { connectOverCDP(endpoint: string, options: { headers: Record<string, string> }): Promise<{ contexts(): Array<unknown>; isConnected(): boolean; close(): Promise<void> }> } };

interface Request {
  id: string;
  op: "call" | "close" | "cancel";
  mcpSessionId: string;
  requestId?: string;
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
  inflight: Map<string, string>;
  callQueue: SerialToolQueue;
  lifecycle: SessionLifecycle;
  endpoint: string;
  token: string;
  workspaceRoot: string;
  browser?: { contexts(): Array<unknown>; isConnected(): boolean; close(): Promise<void> };
  context?: unknown;
  contextConnect?: Promise<unknown>;
}

const sessions = new Map<string, McpSession>();
const creating = new Map<string, Promise<McpSession>>();
const pendingCalls = new PendingWorkerCalls();
const ALLOWED_TOOL_NAMES = new Set([
  "browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_emulate_media",
  "browser_evaluate", "browser_file_upload", "browser_drop", "browser_find", "browser_fill_form", "browser_press_key",
  "browser_type", "browser_navigate", "browser_navigate_back", "browser_network_requests", "browser_network_request",
  "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag", "browser_hover", "browser_select_option",
  "browser_tabs", "browser_wait_for",
]);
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

function rpc(session: McpSession, method: string, params?: unknown, callerId?: string): Promise<Rpc> {
  const id = String(++session.nextRpcId);
  if (callerId) session.inflight.set(callerId, id);
  const response = new Promise<Rpc>((resolve, reject) => session.pending.set(id, { resolve, reject }));
  session.transport.receive({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  return callerId ? response.finally(() => session.inflight.delete(callerId)) : response;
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
    inflight: new Map<string, string>(),
    callQueue: new SerialToolQueue(),
    lifecycle: "connecting",
    endpoint: request.endpoint!,
    token: request.token!,
    workspaceRoot: request.workspaceRoot!,
    browser: undefined,
  };
  state.transport = localTransport(state);
  state.server = await playwrightMcp.createConnection({ browser: { browserName: "chromium", cdpEndpoint: state.endpoint, cdpHeaders: { Authorization: "Bearer " + state.token } }, outputDir, imageResponses: "omit" }, async () => {
    return ensureBrowserContext(state, async () => {
      const browser = await playwright.chromium.connectOverCDP(state.endpoint, { headers: { Authorization: "Bearer " + state.token } });
      const context = browser.contexts()[0];
      if (!context) {
        await browser.close().catch(() => undefined);
        throw new Error("Persistent browser context is unavailable");
      }
      return { browser, context };
    });
  });
  await state.server.connect(state.transport);
  await (async () => {
    await rpc(state, "initialize", { protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: false } }, clientInfo: { name: "floq-browser-worker", version: "1" } });
    state.transport.receive({ jsonrpc: "2.0", method: "notifications/initialized" });
  })();
  state.lifecycle = "connected";
  return state;
}

async function closeSession(id: string, closePages = true): Promise<void> {
  await creating.get(id)?.catch(() => undefined);
  const session = sessions.get(id);
  if (!session) return;
  session.lifecycle = "closing";
  session.callQueue.close(new Error("Browser session closed"));
  for (const rpcId of session.inflight.values()) session.transport.receive({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: rpcId, reason: "browser session closed" } });
  sessions.delete(id);
  if (closePages && session.browser?.isConnected()) {
    await Promise.all((session.browser.contexts()[0] as { pages?(): Array<{ close(): Promise<void> }> } | undefined)?.pages?.().map((page) => page.close().catch(() => undefined)) ?? []);
  }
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
    if (request.op === "cancel") {
      const session = sessions.get(request.mcpSessionId);
      const queuedOrRunning = request.requestId ? session?.callQueue.cancel(request.requestId) : false;
      const requestId = queuedOrRunning && request.requestId ? session?.inflight.get(request.requestId) : undefined;
      if (session && queuedOrRunning) {
        if (requestId) session.transport.receive({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, reason: "caller cancelled" } });
      } else if (request.requestId) {
        pendingCalls.cancel(request.mcpSessionId, request.requestId);
      }
      return;
    }
    pendingCalls.begin(request.mcpSessionId, request.id);
    try {
      if (!ALLOWED_TOOL_NAMES.has(request.name ?? "")) throw new Error("Browser tool is not allowed");
      let session = sessions.get(request.mcpSessionId);
      if (session && ((request.endpoint && session.endpoint !== request.endpoint) || (request.token && session.token !== request.token) || (request.workspaceRoot && session.workspaceRoot !== request.workspaceRoot) || session.lifecycle === "disconnected" || session.lifecycle === "closing")) {
        await closeSession(request.mcpSessionId, false);
        session = undefined;
      }
      if (!session) {
        if (!request.endpoint || !request.token || !request.workspaceRoot) throw new Error("Browser connection is unavailable");
        session = await getOrCreateSession(request.mcpSessionId, sessions, creating, () => makeSession(request));
      }
      if (pendingCalls.takeCancellation(request.mcpSessionId, request.id)) throw new Error("Browser call was cancelled");
      let message: Rpc | undefined;
      await session.callQueue.enqueue(request.id, async () => {
        message = await rpc(session!, "tools/call", { name: request.name, arguments: request.arguments ?? {} }, request.id);
      });
      if (!message) throw new Error("Browser worker returned no message");
      reply(request.id, { message });
    } catch (error) {
      reply(request.id, { error: error instanceof Error ? error.message.slice(0, 300) : "Browser worker failed" });
    } finally {
      pendingCalls.finish(request.mcpSessionId, request.id);
    }
  })();
});

process.on("SIGTERM", () => {
  void closeWorkerSessions([...sessions.keys()], closeSession).finally(() => process.exit(0));
});
