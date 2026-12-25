import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { BrowserMcpService } from "../dist/browserMcp.js";

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  constructor(private readonly onExit?: () => void, private readonly onCall?: (id: string) => void) {
    super();
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        try {
          const request = JSON.parse(String(chunk)) as { id: string; op: string };
          if (request.op === "call") this.onCall?.(request.id);
        } catch { /* test fixture only receives JSON lines */ }
        callback();
      },
    });
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false;
    setTimeout(() => {
      this.signalCode = signal;
      this.onExit?.();
      this.emit("exit", null, signal);
    }, 60);
    return true;
  }
}

test("replacement worker waits for the retiring worker to exit", async (t) => {
  const order: string[] = [];
  const oldChild = new FakeChild(() => order.push("old-exit"));
  const spawned: FakeChild[] = [];
  const service = new BrowserMcpService(
    { awakeHandle: () => ({ userId: "owner" }), driver: { spawnPipe: () => {
      order.push("replacement-spawn");
      const child = new FakeChild(undefined, (id) => child.stdout.write(JSON.stringify({ id, message: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } } }) + "\n"));
      spawned.push(child);
      return child;
    } } } as never,
    { ensure: async () => ({ wsEndpoint: "ws://127.0.0.1/devtools/browser", token: "test" }) } as never,
    60_000,
    async () => "/workspace",
  );
  t.after(() => service.shutdown());
  type Internals = {
    workers: Map<string, any>;
    retireWorker(worker: any, error: Error): void;
    callTool(binding: { id: string; userId: string; agentSessionId: string }, name: string, args: Record<string, unknown>): Promise<{ content: Array<{ text: string }> }>;
  };
  const internal = service as unknown as Internals;
  const retiring = { userId: "owner", child: oldChild, pending: new Map(), nextId: 0, sessions: new Set<string>() };
  internal.workers.set("owner", retiring);
  internal.retireWorker(retiring, new Error("worker failed"));

  const call = internal.callTool({ id: "session", userId: "owner", agentSessionId: "agent" }, "browser_tabs", { action: "list" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(spawned.length, 0, "replacement is not started while the previous worker is alive");
  assert.equal(internal.workers.get("owner"), retiring, "retiring worker remains the cache entry until exit");
  const result = await call;
  assert.equal(result.content[0]?.text, "ok");
  assert.deepEqual(order, ["old-exit", "replacement-spawn"]);
});
