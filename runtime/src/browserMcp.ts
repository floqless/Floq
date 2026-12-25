import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { JSONRPCMessage, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { BrowserService } from "./browser.js";
import { PLAYWRIGHT_MCP_TOOLS } from "./browserMcpTools.js";
import { log } from "./logger.js";
import type { ShardService } from "./shards.js";

const WORKER_PATH = "/usr/local/bin/floq-browser-mcp-worker";
const WORKER_IDLE_MS = 60_000;
const CALL_TIMEOUT_MS = 120_000;
const MAX_SESSIONS_PER_AGENT = 8;
const STOP_WAIT_MS = 500;
const tools = PLAYWRIGHT_MCP_TOOLS as Tool[];
const allowedToolNames = new Set(tools.map((tool) => tool.name));
let sdkPromise: Promise<typeof import("@modelcontextprotocol/sdk/server/index.js") & typeof import("@modelcontextprotocol/sdk/server/streamableHttp.js") & typeof import("@modelcontextprotocol/sdk/types.js")> | undefined;

function loadMcpSdk() {
  sdkPromise ??= Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]).then(([server, transport, types]) => ({ ...server, ...transport, ...types }));
  return sdkPromise;
}

interface Binding {
  id: string;
  userId: string;
  agentSessionId: string;
  transport: StreamableHTTPServerTransport;
}

interface WorkerReply { id: string; message?: JSONRPCMessage; error?: string }
interface Pending { resolve(message: JSONRPCMessage): void; reject(error: Error): void; cleanup(): void }
interface UserWorker {
  userId: string;
  child: ReturnType<ShardService["driver"]["spawnPipe"]>;
  pending: Map<string, Pending>;
  nextId: number;
  idleTimer?: NodeJS.Timeout;
  sessions: Set<string>;
  retiring?: Promise<void>;
}

class BrowserMcpError extends Error {}

export class BrowserMcpService {
  private readonly sessions = new Map<string, Binding>();
  private readonly workers = new Map<string, UserWorker>();

  constructor(
    private readonly shards: ShardService,
    private readonly browser: BrowserService,
    private readonly idleMs = WORKER_IDLE_MS,
    private readonly workspaceRoot: (userId: string, agentSessionId: string) => Promise<string | null> = async () => null,
    private readonly workerPath = WORKER_PATH,
  ) {}

  async handleRequest(req: IncomingMessage, res: ServerResponse, body: unknown, userId: string, agentSessionId: string): Promise<void> {
    const suppliedId = header(req, "mcp-session-id");
    if (suppliedId) {
      const binding = this.sessions.get(suppliedId);
      if (!binding) return sendError(res, 404, "Unknown MCP session");
      if (binding.userId !== userId || binding.agentSessionId !== agentSessionId) return sendError(res, 403, "MCP session belongs to another agent");
      await binding.transport.handleRequest(req, res, body);
      return;
    }
    if (req.method !== "POST" || !isInitialize(body)) return sendError(res, 400, "Initialize the MCP session first");
    if ([...this.sessions.values()].filter((binding) => binding.userId === userId && binding.agentSessionId === agentSessionId).length >= MAX_SESSIONS_PER_AGENT) {
      return sendError(res, 429, "Too many browser MCP sessions for this agent");
    }

    const { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema } = await loadMcpSdk();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    const binding: Binding = { id: "", userId, agentSessionId, transport };
    const server = new Server({ name: "floq-browser", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      try {
        if (!allowedToolNames.has(request.params.name)) throw new Error("Browser tool is not allowed");
        return await this.callTool(binding, request.params.name, request.params.arguments ?? {}, extra.signal);
      } catch (error) {
        // Tool errors can contain connection headers or page content; keep credentials out of runtime logs.
        log.warn("browser.mcp_call_failed", { userId, sessionId: agentSessionId, tool: request.params.name });
        const text = error instanceof BrowserMcpError ? error.message : "Browser tool request failed. Try again or reopen the Browser node.";
        return { isError: true, content: [{ type: "text", text }] };
      }
    });
    transport.onclose = () => {
      if (binding.id) this.sessions.delete(binding.id);
      this.closeWorkerSession(userId, binding.id);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    if (transport.sessionId) {
      binding.id = transport.sessionId;
      this.sessions.set(binding.id, binding);
    }
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((binding) => binding.transport.close().catch(() => undefined)));
    this.sessions.clear();
    const workers = [...this.workers.values()];
    this.workers.clear();
    for (const worker of workers) {
      clearTimeout(worker.idleTimer);
      worker.child.kill("SIGTERM");
    }
    await Promise.all(workers.map(async (worker) => {
      if (worker.child.exitCode !== null || worker.child.signalCode !== null) return;
      const exited = await waitForExit(worker.child, STOP_WAIT_MS);
      if (!exited && worker.child.exitCode === null && worker.child.signalCode === null) {
        worker.child.kill("SIGKILL");
        await waitForExit(worker.child);
      }
    }));
  }

  async endAgent(userId: string, agentSessionId: string): Promise<void> {
    const bindings = [...this.sessions.values()].filter((binding) => binding.userId === userId && binding.agentSessionId === agentSessionId);
    await Promise.all(bindings.map((binding) => binding.transport.close().catch(() => undefined)));
  }

  private async callTool(binding: Binding, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean; [key: string]: unknown }> {
    if (!allowedToolNames.has(name)) throw new BrowserMcpError("Browser tool is not allowed");
    const workspace = await this.workspaceRoot(binding.userId, binding.agentSessionId);
    if (!workspace) throw new BrowserMcpError("Agent project workspace is unavailable");
    const browser = await this.browser.ensure(binding.userId, { agentId: binding.agentSessionId });
    const handle = this.shards.awakeHandle(binding.userId);
    if (!handle) throw new BrowserMcpError("User sandbox is not awake");
    let worker = this.workers.get(binding.userId);
    if (worker?.retiring) {
      await worker.retiring;
      worker = this.workers.get(binding.userId);
    }
    try {
      if (!worker || worker.child.exitCode !== null || worker.child.signalCode !== null) worker = this.startWorker(binding.userId, handle);
    } catch {
      throw new BrowserMcpError("Shared browser worker could not start. Retry the browser action.");
    }
    clearTimeout(worker.idleTimer);
    worker.sessions.add(binding.id);
    const id = String(++worker.nextId);
    const response = new Promise<JSONRPCMessage>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout;
      const finish = () => {
        if (settled) return false;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        worker!.pending.delete(id);
        this.armWorkerIdle(worker!);
        return true;
      };
      const cancel = () => this.writeWorker(worker!, { id: String(++worker!.nextId), op: "cancel", mcpSessionId: binding.id, requestId: id });
      const onAbort = () => {
        if (!finish()) return;
        cancel();
        reject(new BrowserMcpError("Browser tool request was cancelled."));
      };
      timer = setTimeout(() => {
        if (!finish()) return;
        cancel();
        reject(new BrowserMcpError("Browser tool request timed out. Retry the browser action."));
      }, CALL_TIMEOUT_MS);
      timer.unref?.();
      worker!.pending.set(id, {
        resolve: (message) => { if (finish()) resolve(message); },
        reject: (error) => { if (finish()) reject(error); },
        cleanup: () => { finish(); },
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    if (!signal?.aborted) this.writeWorker(worker, {
      id,
      op: "call",
      mcpSessionId: binding.id,
      agentSessionId: binding.agentSessionId,
      workspaceRoot: workspace,
      endpoint: browser.wsEndpoint,
      token: browser.token,
      name,
      arguments: args,
    });
    const message = await response;
    if ("error" in message && message.error) throw new Error(message.error.message);
    const result = "result" in message ? message.result : undefined;
    if (!result || typeof result !== "object" || !Array.isArray((result as { content?: unknown }).content)) throw new Error("Browser worker returned an invalid tool result");
    return result as { content: Array<{ type: "text"; text: string }>; isError?: boolean; [key: string]: unknown };
  }

  private writeWorker(worker: UserWorker, request: Record<string, unknown>): void {
    const child = worker.child;
    if (!child.stdin || child.exitCode !== null || child.signalCode !== null) {
      const pending = worker.pending.get(String(request.id));
      pending?.reject(new BrowserMcpError("Shared browser worker stopped. Retry the browser action."));
      return;
    }
    try {
      child.stdin.write(JSON.stringify(request) + "\n", (error) => {
        if (!error) return;
        worker.pending.get(String(request.id))?.reject(new BrowserMcpError("Shared browser worker pipe failed. Retry the browser action."));
      });
    } catch {
      worker.pending.get(String(request.id))?.reject(new BrowserMcpError("Shared browser worker pipe failed. Retry the browser action."));
    }
  }

  private startWorker(userId: string, handle: Awaited<ReturnType<ShardService["wake"]>>): UserWorker {
    const child = this.shards.driver.spawnPipe(handle, {
      file: this.workerPath,
      args: [],
      cwd: ".",
      stdin: true,
      env: { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" },
    });
    const worker: UserWorker = { userId, child, pending: new Map(), nextId: 0, sessions: new Set() };
    this.workers.set(userId, worker);
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      if (Buffer.byteLength(line, "utf8") > 16 * 1024 * 1024) {
        const id = /^\{"id":"([^"\\]+)"/.exec(line)?.[1];
        const error = new BrowserMcpError("Browser worker reply exceeded 16 MiB and was rejected.");
        if (id) worker.pending.get(id)?.reject(error);
        else this.retireWorker(worker, new BrowserMcpError("Browser worker sent an oversized reply without a readable request id."));
        return;
      }
      let reply: WorkerReply;
      try { reply = JSON.parse(line) as WorkerReply; } catch { return; }
      const pending = worker.pending.get(reply.id);
      if (!pending) return;
      worker.pending.delete(reply.id);
      if (reply.error) pending.reject(new Error(reply.error));
      else if (reply.message) pending.resolve(reply.message);
      else pending.reject(new Error("Browser worker returned no message"));
    });
    child.on("exit", () => {
      lines.close();
      clearTimeout(worker.idleTimer);
      for (const pending of worker.pending.values()) pending.reject(new BrowserMcpError("Shared browser worker stopped unexpectedly. Retry the browser action."));
      worker.pending.clear();
      if (this.workers.get(userId) === worker) this.workers.delete(userId);
    });
    child.on("error", () => {
      clearTimeout(worker.idleTimer);
      for (const pending of worker.pending.values()) pending.reject(new BrowserMcpError("Shared browser worker failed. Retry the browser action."));
      worker.pending.clear();
      if (this.workers.get(userId) === worker) this.workers.delete(userId);
    });
    child.stdin?.on("error", () => {
      this.retireWorker(worker, new BrowserMcpError("Shared browser worker pipe failed. Retry the browser action."));
    });
    child.stderr?.resume();
    return worker;
  }

  private retireWorker(worker: UserWorker, error: Error): void {
    if (worker.retiring) return;
    clearTimeout(worker.idleTimer);
    let finishRetirement!: () => void;
    worker.retiring = new Promise<void>((resolve) => { finishRetirement = resolve; });
    for (const pending of worker.pending.values()) pending.reject(error);
    worker.pending.clear();
    void (async () => {
      try {
        if (worker.child.exitCode === null && worker.child.signalCode === null) {
          worker.child.kill("SIGTERM");
          const exited = await waitForExit(worker.child, STOP_WAIT_MS);
          if (!exited && worker.child.exitCode === null && worker.child.signalCode === null) {
            worker.child.kill("SIGKILL");
            await waitForExit(worker.child);
          }
        }
      } finally {
        if (this.workers.get(worker.userId) === worker) this.workers.delete(worker.userId);
        finishRetirement();
      }
    })();
  }

  private closeWorkerSession(userId: string, mcpSessionId: string): void {
    const worker = this.workers.get(userId);
    if (!worker) return;
    worker.sessions.delete(mcpSessionId);
    const id = String(++worker.nextId);
    worker.child.stdin?.write(JSON.stringify({ id, op: "close", mcpSessionId }) + "\n");
    this.armWorkerIdle(worker);
  }

  private armWorkerIdle(worker: UserWorker): void {
    clearTimeout(worker.idleTimer);
    if (worker.retiring || worker.sessions.size > 0 || worker.pending.size > 0) return;
    worker.idleTimer = setTimeout(() => {
      if (this.workers.get(worker.userId) !== worker) return;
      if (worker.sessions.size > 0 || worker.pending.size > 0) return;
      this.retireWorker(worker, new BrowserMcpError("Shared browser worker was retired."));
    }, this.idleMs);
    worker.idleTimer.unref?.();
  }
}

function waitForExit(child: UserWorker["child"], timeoutMs?: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const onExit = () => {
      if (timer) clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        child.off("exit", onExit);
        resolve(false);
      }, timeoutMs);
    }
  });
}

export function validateBrowserMcpHostOrigin(req: IncomingMessage, port: number, configuredHost: string): boolean {
  const rawHost = header(req, "host");
  if (!rawHost) return false;
  let requestUrl: URL;
  try { requestUrl = new URL("http://" + rawHost); } catch { return false; }
  if (requestUrl.host !== rawHost.toLowerCase() || requestUrl.port !== String(port)) return false;
  const allowed = new Set(["127.0.0.1", "localhost", "10.255.255.1", "::1"]);
  if (configuredHost && configuredHost !== "0.0.0.0" && configuredHost !== "::") allowed.add(configuredHost.toLowerCase());
  if (!allowed.has(requestUrl.hostname.toLowerCase())) return false;
  const origin = header(req, "origin");
  if (!origin) return true;
  try { return new URL(origin).origin === requestUrl.origin; } catch { return false; }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}
function isInitialize(body: unknown): body is { method: "initialize" } {
  return Boolean(body && typeof body === "object" && (body as { method?: unknown }).method === "initialize");
}
function sendError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ error: message }));
}
