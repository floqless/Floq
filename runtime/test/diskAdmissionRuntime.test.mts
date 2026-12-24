import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import test from "node:test";
import { SessionManager } from "../dist/manager.js";
import { createRuntimeServer } from "../dist/server.js";

test("critical disk space leaves a second user's working agent and API available", async (t) => {
  const sleeps: string[] = [];
  const manager = Object.create(SessionManager.prototype) as any;
  const active = {
    id: "working-agent", userId: "user-b", provider: "claude", state: "running", isAlive: true,
    lastActivity: Date.now(), lastInputAt: Date.now(), replaySince: () => ({ chunks: [] }),
  };
  Object.assign(manager, {
    config: {
      shardRoot: "/tmp",
      diskSpace: { warnBytes: Number.MAX_SAFE_INTEGER, refuseBytes: Number.MAX_SAFE_INTEGER - 2, criticalBytes: Number.MAX_SAFE_INTEGER - 3, reserveBytes: 0 },
    },
    live: new Map([[active.id, active]]), logins: new Map(), fallback: null,
    diskSpaceLevel: "unknown", diskSpaceListeners: [], bootResumeDeferred: false,
    readAgentTurn: () => ({ status: "working", mtimeMs: Date.now() }),
    sleepSession: async (id: string) => { sleeps.push(id); },
  });
  const assessment = await (manager as any).observeDiskSpace(true);
  assert.equal(assessment.level, "critical");
  assert.deepEqual(sleeps, [], "working agents are never slept for disk pressure");
  assert.notEqual(manager.shuttingDown, true, "critical pressure does not close the runtime lifecycle");

  const port = await new Promise<number>((resolve) => {
    const listener = createNetServer();
    listener.listen(0, "127.0.0.1", () => { const address = listener.address(); listener.close(() => resolve(typeof address === "object" && address ? address.port : 0)); });
  });
  const config = { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y" };
  const auth = { handler() {}, api: { getSession: async () => ({ user: { id: "user-b" } }) } };
  const server = createRuntimeServer({ config, manager: { activeCount: 1 }, auth, settings: {}, github: {}, vault: {}, orchestrator: {}, pool: { query: async () => ({ rows: [] }) }, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: {} });
  await server.listen();
  t.after(async () => { await server.close(); });
  const response = await fetch(`http://127.0.0.1:${port}/v1/agent-roles`);
  assert.equal(response.status, 200);
});
