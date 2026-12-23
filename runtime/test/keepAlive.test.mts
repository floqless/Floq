import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { Agent, request } from "node:http";
import { createRuntimeServer } from "../dist/server.js";

/** Traefik's default idleConnTimeout towards a backend. */
const PROXY_IDLE_SECONDS = 90;

test("idle connections outlive the reverse proxy's, so a POST never lands on a connection being closed", async (t) => {
  const port = await new Promise((resolve) => { const s = createNetServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const config = { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y" };
  const auth = { handler() {}, api: { getSession: async () => null } };
  const server = createRuntimeServer({ config, manager: { activeCount: 0 }, auth, settings: {}, github: {}, vault: {}, orchestrator: {}, pool: { query: async () => ({ rows: [] }) }, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: {} });
  await server.listen();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(async () => { agent.destroy(); await server.close(); });
  const post = () => new Promise((resolve, reject) => {
    const req = request({ port, host: "127.0.0.1", path: "/v1/projects", method: "POST", agent }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode, keepAlive: String(res.headers["keep-alive"]), reused: req.reusedSocket })); });
    req.on("error", reject);
    req.end("{}");
  });
  const first = await post();
  assert.equal(first.status, 401);
  assert.ok(Number(/timeout=(\d+)/.exec(first.keepAlive)?.[1]) > PROXY_IDLE_SECONDS, first.keepAlive);
  await new Promise((r) => setTimeout(r, 7000)); // past Node's 5 s default
  const second = await post();
  assert.deepEqual([second.status, second.reused], [401, true]);
});
