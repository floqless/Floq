import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { closeWorkerSessions, ensureBrowserContext, PendingWorkerCalls, SerialToolQueue } from "../dist/image/browser-mcp-worker-state.mjs";

test("the packaged worker's relative session-cache import is installed beside the worker", async (t) => {
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../dist/image/floq-browser-mcp-worker.mjs", import.meta.url), "utf8");
  assert.match(dockerfile, /COPY --from=build \/app\/dist\/image\/browser-mcp-session-cache\.mjs \/usr\/local\/bin\/browser-mcp-session-cache\.mjs/);
  assert.match(dockerfile, /COPY --from=build \/app\/dist\/image\/browser-mcp-worker-state\.mjs \/usr\/local\/bin\/browser-mcp-worker-state\.mjs/);
  assert.match(worker, /from "\.\/browser-mcp-session-cache\.mjs"/);
  const installDir = mkdtempSync(join(tmpdir(), "floq-browser-worker-install-"));
  t.after(() => rmSync(installDir, { recursive: true, force: true }));
  cpSync(new URL("../dist/image/browser-mcp-session-cache.mjs", import.meta.url), join(installDir, "browser-mcp-session-cache.mjs"));
  const installed = await import(pathToFileURL(join(installDir, "browser-mcp-session-cache.mjs")).href) as typeof import("../dist/image/browser-mcp-session-cache.mjs");
  const sessions = new Map<string, { ok: boolean }>();
  const creating = new Map<string, Promise<{ ok: boolean }>>();
  assert.deepEqual(await installed.getOrCreateSession("installed", sessions, creating, async () => ({ ok: true })), { ok: true });
});

test("queued tool cancellation skips dispatch and session close rejects remaining queued calls", async () => {
  const queue = new SerialToolQueue();
  let releaseFirst!: () => void;
  let firstStarted!: () => void;
  const started = new Promise<void>((resolve) => { firstStarted = resolve; });
  const first = queue.enqueue("first", async () => {
    firstStarted();
    await new Promise<void>((resolve) => { releaseFirst = resolve; });
  });
  await started;
  let secondRan = false;
  const second = queue.enqueue("second", async () => { secondRan = true; });
  assert.equal(queue.cancel("second"), true);
  await assert.rejects(second, /cancelled/);
  releaseFirst();
  await first;
  assert.equal(secondRan, false);

  let releaseActive!: () => void;
  let markActive!: () => void;
  const activeStarted = new Promise<void>((resolve) => { markActive = resolve; });
  const active = queue.enqueue("active", async () => new Promise<void>((resolve) => { releaseActive = resolve; markActive(); }));
  await activeStarted;
  const queued = queue.enqueue("waiting", async () => { throw new Error("closed queue dispatched a waiting call"); });
  queue.close(new Error("session replaced"));
  await assert.rejects(queued, /session replaced/);
  releaseActive();
  await active;
  await assert.rejects(queue.enqueue("after-close", async () => undefined), /session replaced/);
});

test("cancellation during MCP session creation prevents later tool dispatch", async () => {
  const pending = new PendingWorkerCalls();
  pending.begin("mcp-session", "request-1");
  let finishCreation!: () => void;
  const creatingSession = new Promise<void>((resolve) => { finishCreation = resolve; });
  let dispatched = false;
  const call = (async () => {
    try {
      await creatingSession;
      if (pending.takeCancellation("mcp-session", "request-1")) return;
      dispatched = true;
    } finally {
      pending.finish("mcp-session", "request-1");
    }
  })();
  assert.equal(pending.cancel("mcp-session", "request-1"), true);
  finishCreation();
  await call;
  assert.equal(dispatched, false);
  assert.equal(pending.cancel("mcp-session", "request-1"), false, "completed request cancellation state is cleaned up");
});

test("overlapping tool requests share the in-progress CDP connection", async () => {
  const browser = { connected: true, isConnected() { return this.connected; }, async close() { this.connected = false; } };
  const context = { id: "persistent-context" };
  const state: { lifecycle: "connecting" | "connected" | "disconnected" | "closing"; browser?: typeof browser; context?: typeof context; contextConnect?: Promise<typeof context> } = { lifecycle: "connected" };
  let connectCount = 0;
  let finishConnect!: (result: { browser: typeof browser; context: typeof context }) => void;
  const connect = () => {
    connectCount++;
    return new Promise<{ browser: typeof browser; context: typeof context }>((resolve) => { finishConnect = resolve; });
  };
  const first = ensureBrowserContext(state, connect);
  assert.equal(state.lifecycle, "connecting");
  const second = ensureBrowserContext(state, connect);
  assert.equal(connectCount, 1);
  finishConnect({ browser, context });
  assert.equal(await first, context);
  assert.equal(await second, context);
  assert.equal(state.lifecycle, "connected");
  assert.equal(connectCount, 1);
});

test("worker shutdown disconnects CDP clients without closing persistent pages", async () => {
  const calls: Array<[string, boolean]> = [];
  await closeWorkerSessions(["session-a", "session-b"], async (id, closePages) => { calls.push([id, closePages]); });
  assert.deepEqual(calls, [["session-a", false], ["session-b", false]]);
});
