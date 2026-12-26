import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeServer } from "../dist/server.js";
import { ModelRouting } from "../dist/modelRouting/service.js";
import { PluginHost } from "../dist/plugins/host.js";
import { BUILTIN_PLUGINS } from "../dist/plugins/index.js";
import { Vault } from "../dist/vault.js";
import { fakePool, closeAll } from "./fixtures/plugins/pgPool.mts";
import { createNetServer } from "./fixtures/plugins/freePort.mts";

test.after(closeAll);

async function harness(t: any) {
  const f = await fakePool();
  await f.addUser("admin");
  await f.addUser("member");
  // What the old plugin left: on for the member, with a setting.
  await f.db.exec(`INSERT INTO floq_plugins (id, enabled, version, status) VALUES ('jev-router', TRUE, '1.0.0', 'enabled');
    INSERT INTO floq_plugin_user_settings (plugin_id, user_id, enabled, settings) VALUES ('jev-router', 'member', TRUE, '{"timeoutMs": 900}')`);
  const encryptionKey = Buffer.alloc(32, 9);
  const plugins = new PluginHost(f.pool as never, { plugins: BUILTIN_PLUGINS, encryptionKey, sink: () => undefined });
  await plugins.load();
  const tokens: Record<string, string> = { "admin-token": "admin", "member-token": "member" };
  const auth = { handler() {}, api: { getSession: async ({ headers }: any) => { const u = tokens[(headers.get("authorization") ?? "").replace("Bearer ", "")]; return u ? { user: { id: u } } : null; } } };
  const port = await createNetServer();
  const config = { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y", bootstrapAdminEmail: null };
  const server = createRuntimeServer({ config, manager: { activeCount: 0 }, auth, settings: {}, github: {}, vault: new Vault(f.pool as never, { encryptionKey } as never), orchestrator: {}, pool: f.pool, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: {}, plugins, modelRouting: new ModelRouting({ pool: f.pool as never, encryptionKey }) } as never);
  await server.listen();
  t.after(async () => { await server.close(); });
  return async (token: string | null, method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, json: text ? JSON.parse(text) : {} };
  };
}

test("GET and PUT /v1/model-routing: signed-in users only, each their own, keys as booleans", async (t) => {
  const call = await harness(t);
  assert.equal((await call(null, "GET", "/v1/model-routing")).status, 401);
  assert.equal((await call(null, "PUT", "/v1/model-routing", { enabled: true })).status, 401);
  const adopted = await call("member-token", "GET", "/v1/model-routing");
  assert.equal(adopted.status, 200);
  assert.deepEqual(adopted.json, { enabled: true, provider: null, model: "typesafe/jev-1.14", confidenceFloor: 0.6, timeoutMs: 900, applyEffort: true, sendRole: true, keys: { JEV_API_KEY: false, OPENROUTER_API_KEY: false } });
  // No administrator is needed: every user decides for their own agents.
  const put = await call("member-token", "PUT", "/v1/model-routing", { keys: { JEV_API_KEY: "secret-value-123" }, sendRole: false });
  assert.equal(put.status, 200);
  assert.deepEqual([put.json.keys, put.json.sendRole, put.json.enabled], [{ JEV_API_KEY: true, OPENROUTER_API_KEY: false }, false, true]);
  assert.ok(!put.text.includes("secret-value-123"));
  assert.deepEqual((await call("admin-token", "GET", "/v1/model-routing")).json.keys, { JEV_API_KEY: false, OPENROUTER_API_KEY: false });
  assert.equal((await call("admin-token", "GET", "/v1/model-routing")).json.enabled, false);
  assert.equal((await call("member-token", "PUT", "/v1/model-routing", { timeoutMs: "fast" })).status, 400);
  assert.equal((await call("member-token", "DELETE", "/v1/model-routing")).status, 405);
});

test("the old jev-router plugin is no longer a plugin", async (t) => {
  const call = await harness(t);
  assert.ok(!(await call("admin-token", "GET", "/v1/plugins")).json.plugins.some((p: any) => p.id === "jev-router"));
  assert.equal((await call("admin-token", "POST", "/v1/plugins/jev-router/enable")).status, 404);
  assert.equal((await call("admin-token", "POST", "/v1/plugins/jev-router/purge", { confirm: "jev-router" })).status, 404);
  assert.equal((await call("member-token", "GET", "/v1/model-routing")).json.enabled, true);
});
