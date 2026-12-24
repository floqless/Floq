import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { createRuntimeServer } from "../dist/server.js";
import { Vault } from "../dist/vault.js";
import { VaultUnlock } from "../dist/vaultUnlock.js";
import { encryptSecret } from "../dist/crypto.js";

const key = Buffer.alloc(32, 9);
const PASSWORD = "correct horse battery";
const VALUE = "private-token-value";

async function harness(t) {
  const audits = [];
  const statements = [];
  const pool = {
    connect: async () => { throw new Error("unused"); },
    query: async (sql, params) => {
      statements.push(sql);
      if (/^SELECT value_enc FROM vault_secrets/.test(sql)) return { rows: params[0] === "owner" && params[1] === "API_KEY" ? [{ value_enc: encryptSecret(key, VALUE, "owner:vault:API_KEY") }] : [] };
      if (/INSERT INTO vault_audit/.test(sql)) audits.push(params);
      return { rows: [], rowCount: 0 };
    },
  };
  const vault = new Vault(pool, { encryptionKey: key });
  const people = { "Bearer one": ["owner", "auth-1"], "Bearer two": ["owner", "auth-2"], "Bearer other": ["other", "auth-3"] };
  const auth = { handler() {}, api: {
    getSession: async ({ headers }) => { const p = people[headers.get("authorization")]; return p ? { user: { id: p[0] }, session: { id: p[1] } } : null; },
    verifyPassword: async ({ body }) => { if (body.password !== PASSWORD) throw Object.assign(new Error("bad"), { body: { code: "INVALID_PASSWORD" } }); return { status: true }; },
  } };
  const port = await new Promise((resolve) => { const s = createNetServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const config = { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y" };
  const server = createRuntimeServer({ config, manager: { activeCount: 0 }, auth, settings: {}, github: {}, vault, orchestrator: {}, pool, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: {} });
  await server.listen();
  t.after(() => server.close());
  const post = async (token, path, body = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text), cache: r.headers.get("cache-control") };
  };
  return { post, audits, statements, agentToken: vault.issueToken("owner", "s-a") };
}

test("the owner sees a value only after their password; it is audited and is not a use", async (t) => {
  const { post, audits, statements } = await harness(t);
  const locked = await post("one", "/v1/vault/API_KEY/view");
  assert.deepEqual([locked.status, locked.json.error.code], [403, "vault_locked"]);
  const wrong = await post("one", "/v1/vault/unlock", { password: "nope" });
  assert.deepEqual([wrong.status, wrong.json.error.code], [403, "wrong_password"]);
  const { unlockToken } = (await post("one", "/v1/vault/unlock", { password: PASSWORD })).json;
  const seen = await post("one", "/v1/vault/API_KEY/view", { unlockToken });
  assert.deepEqual([seen.status, seen.json, seen.cache], [200, { value: VALUE }, "no-store"]);
  assert.deepEqual(audits, [["owner", null, "API_KEY", "view"]]);
  assert.ok(!statements.some((sql) => /last_used_at = now/.test(sql)));
  assert.equal((await post("one", "/v1/vault/MISSING/view", { unlockToken })).status, 404);
  // The grant belongs to this sign-in: not to another device of the same user, nor to another user.
  assert.equal((await post("two", "/v1/vault/API_KEY/view", { unlockToken })).status, 403);
  assert.equal((await post("other", "/v1/vault/API_KEY/view", { unlockToken })).status, 403);
});

test("an agent token cannot unlock or view, even with the password or a live grant", async (t) => {
  const { post, agentToken, audits } = await harness(t);
  const { unlockToken } = (await post("one", "/v1/vault/unlock", { password: PASSWORD })).json;
  for (const [path, body] of [
    ["/v1/vault/unlock", { password: PASSWORD }], ["/v1/vault/API_KEY/view", { unlockToken }],
    ["/v1/vault/export", { unlockToken, passphrase: "test-only passphrase" }],
    ["/v1/vault/import/preview", { unlockToken, file: {}, passphrase: "test-only passphrase" }],
    ["/v1/vault/import", { unlockToken, file: {}, passphrase: "test-only passphrase", names: [], onConflict: "skip" }],
  ]) {
    const r = await post(agentToken, path, body);
    assert.equal(r.status, 401, path);
    assert.ok(!r.text.includes(VALUE));
  }
  assert.equal((await post(agentToken, "/internal/vault/unlock", { password: PASSWORD })).status, 404);
  assert.equal((await post(agentToken, "/internal/vault/view", { unlockToken })).status, 404);
  assert.deepEqual(audits, []);
});

test("vault transfer routes require the unlock grant for each request", async (t) => {
  const { post } = await harness(t);
  const requests = [
    ["/v1/vault/export", { passphrase: "test-only passphrase" }],
    ["/v1/vault/import/preview", { file: {}, passphrase: "test-only passphrase" }],
    ["/v1/vault/import", { file: {}, passphrase: "test-only passphrase", names: [], onConflict: "skip" }],
  ] as const;
  for (const [path, body] of requests) {
    const result = await post("one", path, body);
    assert.deepEqual([result.status, result.json.error.code], [403, "vault_locked"]);
  }
});

test("grants expire and password guesses are limited, parallel ones included", async () => {
  let now = 0;
  const unlock = new VaultUnlock(() => now);
  const { unlockToken } = await unlock.unlock("u", "a", async () => true);
  unlock.require("u", "a", unlockToken);
  now = 5 * 60_000;
  assert.throws(() => unlock.require("u", "a", unlockToken), { code: "vault_locked" });
  let checked = 0;
  const guesses = await Promise.allSettled(Array.from({ length: 8 }, () => unlock.unlock("u", "a", async () => { checked += 1; return false; })));
  assert.equal(checked, 5);
  assert.equal(guesses.filter((g) => g.status === "rejected" && g.reason.status === 429).length, 3);
  await assert.rejects(unlock.unlock("u", "a", async () => true), { status: 429 });
  now += 60_000;
  await unlock.unlock("u", "a", async () => true);
});
