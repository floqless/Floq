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
const STOP_WAIT_MS = 500;
const tools = PLAYWRIGHT_MCP_TOOLS as Tool[];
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
interface Pending { resolve(message: JSONRPCMessage): void; reject(error: Error): void }
interface UserWorker {
  userId: string;
  child: ReturnType<ShardService["driver"]["spawnPipe"]>;
  pending: Map<string, Pending>;
  nextId: number;
  idleTimer?: NodeJS.Timeout;
  sessions: Set<string>;
}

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

    const { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema } = await loadMcpSdk();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    const binding: Binding = { id: "", userId, agentSessionId, transport };
    const server = new Server({ name: "floq-browser", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        return await this.callTool(binding, request.params.name, request.params.arguments ?? {});
      } catch (error) {
        // Tool errors can contain connection headers or page content; keep credentials out of runtime logs.
        log.warn("browser.mcp_call_failed", { userId, sessionId: agentSessionId, tool: request.params.name });
        return { isError: true, content: [{ type: "text", text: "Browser tool request failed. Try again or reopen the Browser node." }] };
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

  private async callTool(binding: Binding, name: string, args: Record<string, unknown>): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean; [key: string]: unknown }> {
    const workspace = await this.workspaceRoot(binding.userId, binding.agentSessionId);
    if (!workspace) throw new Error("Agent project workspace is unavailable");
    const browser = await this.browser.ensure(binding.userId, { agentId: binding.agentSessionId });
    const handle = this.shards.awakeHandle(binding.userId);
    if (!handle) throw new Error("User sandbox is not awake");
    let worker = this.workers.get(binding.userId);
    if (!worker || worker.child.exitCode !== null || worker.child.signalCode !== null) worker = this.startWorker(binding.userId, handle);
    clearTimeout(worker.idleTimer);
    worker.sessions.add(binding.id);
    const id = String(++worker.nextId);
    const response = new Promise<JSONRPCMessage>((resolve, reject) => worker!.pending.set(id, { resolve, reject }));
    worker.child.stdin?.write(JSON.stringify({
      id,
      op: "call",
      mcpSessionId: binding.id,
      agentSessionId: binding.agentSessionId,
      workspaceRoot: workspace,
      endpoint: browser.wsEndpoint,
      token: browser.token,
      name,
      arguments: args,
    }) + "\n");
    const message = await response;
    this.armWorkerIdle(worker);
    if ("error" in message && message.error) throw new Error(message.error.message);
    const result = "result" in message ? message.result : undefined;
    if (!result || typeof result !== "object" || !Array.isArray((result as { content?: unknown }).content)) throw new Error("Browser worker returned an invalid tool result");
    return result as { content: Array<{ type: "text"; text: string }>; isError?: boolean; [key: string]: unknown };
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
      if (Buffer.byteLength(line, "utf8") > 16 * 1024 * 1024) return;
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
      for (const pending of worker.pending.values()) pending.reject(new Error("Browser worker stopped"));
      worker.pending.clear();
      if (this.workers.get(userId) === worker) this.workers.delete(userId);
    });
    child.stderr?.resume();
    return worker;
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
    worker.idleTimer = setTimeout(() => {
      if (this.workers.get(worker.userId) !== worker) return;
      this.workers.delete(worker.userId);
      worker.child.kill("SIGTERM");
      const force = setTimeout(() => worker.child.kill("SIGKILL"), STOP_WAIT_MS);
      force.unref?.();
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
