import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { WebSocket } from "ws";
import { createAuth, migrateAuth } from "../dist/auth.js";
import { loadConfig } from "../dist/config.js";
import { migrateApp } from "../dist/db.js";
import { LOCAL_OWNER, LocalMode, PROOF_LABELS, assertUsersMatchMode, ensureLocalOwner, localProof, readLocalSecret } from "../dist/localMode.js";
import { createRuntimeServer } from "../dist/server.js";
import { SettingsStore } from "../dist/settings.js";
import { LinuxShardDriver } from "../dist/shard.js";

const root = mkdtempSync(join(tmpdir(), "floq-local-"));
const SECRET = "s3cr3t-".repeat(6);
const secretFile = join(root, "local-secret");
writeFileSync(secretFile, SECRET + "\n", { mode: 0o600 });
const secret = Buffer.from(SECRET);

const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const baseEnv = (port) => ({
  DATABASE_URL: "postgres://floq:x@127.0.0.1:1/floq", BETTER_AUTH_SECRET: "k9Qz-7fLp2mXv8RtYb4NcWd6HjSg1AeU3xZo5Ti0", BETTER_AUTH_URL: "http://127.0.0.1:" + port,
  FLOQ_ENCRYPTION_KEY: "11".repeat(32), FLOQ_HOST: "127.0.0.1", FLOQ_PORT: String(port), FLOQ_WORKSPACE_ROOT: root,
});
const localEnv = (port) => ({ ...baseEnv(port), FLOQ_LOCAL_MODE: "1", FLOQ_LOCAL_SECRET_FILE: secretFile });

/** PGlite as the pg.Pool that better-auth (kysely) and the runtime use. */
function pglitePool(db) {
  let tail = Promise.resolve();
  const run = async (sql, params) => {
    if (!params?.length) { const r = await db.exec(sql); const last = r[r.length - 1]; const rows = last?.rows ?? []; return { rows, rowCount: last?.affectedRows || rows.length }; }
    const r = await db.query(sql, params);
    return { rows: r.rows, rowCount: r.affectedRows || r.rows.length };
  };
  // One connection: whole transactions take turns.
  return { query: run, end: async () => {}, async connect() { let release; const previous = tail; tail = new Promise((r) => { release = r; }); await previous; return { query: run, release }; } };
}

async function database(config) {
  const db = new PGlite();
  const pool = pglitePool(db);
  const dir = join(import.meta.dirname, "..", "prisma", "migrations");
  for (const name of readdirSync(dir).filter((n) => /^\d+_/.test(n)).sort()) await db.exec(readFileSync(join(dir, name, "migration.sql"), "utf8"));
  const auth = createAuth(config, pool);
  await migrateAuth(auth);
  await migrateApp(pool);
  return { db, pool, auth };
}

async function start(config, auth, pool, agentCalls = []) {
  const manager = { activeCount: 0, displays: { subscribe: () => () => {} }, codexModels: async () => [], cliModels: async () => [], shownModels: async () => ({ codex: [], opencode: [], antigravity: [] }), workingAgentCount: async (userId, approvals) => (userId === LOCAL_OWNER.id && Array.isArray(approvals()) ? "unknown" : 0) };
  const vault = { list: async () => [], view: async () => "value", authenticate: (header) => { agentCalls.push(header); return { userId: LOCAL_OWNER.id, sessionId: "s" }; } };
  const server = createRuntimeServer({ config, manager, auth, settings: { profile: async () => ({ acpAgents: [] }) }, github: {}, vault, orchestrator: {}, links: { hub: { subscribe: () => () => {} } }, pool, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: {} });
  await server.listen();
  return server;
}

let port, config, db, pool, auth, server;
const agentCalls = [];
const output = [];
const realWrites = [process.stdout.write, process.stderr.write];

before(async () => {
  port = await freePort();
  config = loadConfig(localEnv(port));
  ({ db, pool, auth } = await database(config));
  await ensureLocalOwner(pool);
  server = await start(config, auth, pool, agentCalls);
});
after(async () => { await server.close(); await db.close(); rmSync(root, { recursive: true, force: true }); });

/** node:http rather than fetch, which does not let a test choose the Host header. */
function call(method, path, { headers = {}, body, at = port } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: at, method, path, headers, agent: false }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, json: text && String(res.headers["content-type"]).includes("json") ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const bearer = (token) => ({ authorization: "Bearer " + token });
const challenge = async () => (await call("GET", "/v1/local/challenge")).json.nonce;
const exchange = (nonce, proof) => call("POST", "/v1/local/session", { body: { nonce, proof } });
async function signIn() {
  const nonce = await challenge();
  const res = await exchange(nonce, localProof(secret, PROOF_LABELS.session, nonce));
  assert.equal(res.status, 200);
  return res.json;
}
/** "open", or the HTTP status that refused the upgrade. */
function socket(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/events`, ["floq.v1"], { headers });
    ws.on("open", () => { ws.close(); resolve("open"); });
    ws.on("unexpected-response", (req, res) => { req.destroy(); resolve(res.statusCode); });
    ws.on("error", () => {});
  });
}

test("the owner: fixed id, admin, personal organization, no password, created once", async () => {
  await ensureLocalOwner(pool);
  const users = (await pool.query('SELECT id, name, email, "emailVerified" FROM "user"')).rows;
  assert.deepEqual(users, [{ id: LOCAL_OWNER.id, name: "You", email: "owner@floq.invalid", emailVerified: true }]);
  assert.deepEqual((await pool.query("SELECT role FROM collaboration.user_roles")).rows, [{ role: "admin" }]);
  assert.equal((await pool.query("SELECT 1 FROM collaboration.organizations WHERE personal_owner_id = $1", [LOCAL_OWNER.id])).rows.length, 1);
  assert.equal((await pool.query("SELECT 1 FROM account")).rows.length, 0);
});

test("an app session is a bearer token on /v1 and on WebSockets, and it expires after an hour", async (t) => {
  const { token, expiresAt } = await signIn();
  const life = (Date.parse(expiresAt) - Date.now()) / 1000;
  assert.ok(life > 3590 && life <= 3600, String(life));
  const info = await call("GET", "/v1/info", { headers: bearer(token) });
  assert.equal(info.status, 200);
  assert.ok(info.json.server.capabilities.includes("local-mode"));
  assert.equal(await socket(bearer(token)), "open");
  assert.equal(await socket(), 401);

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3601_000 });
  assert.equal((await call("GET", "/v1/info", { headers: bearer(token) })).status, 401);
  assert.equal(await socket(bearer(token)), 401);
});

test("expired sessions are removed when the app signs in again", async () => {
  await signIn();
  await pool.query('UPDATE session SET "expiresAt" = now() - interval \'2 hours\'');
  await signIn();
  assert.equal((await pool.query("SELECT 1 FROM session")).rows.length, 1);
});

test("a proof is refused when wrong, reused, late, under another label or for another nonce", async (t) => {
  const refused = async (nonce, proof) => assert.equal((await exchange(nonce, proof)).status, 401);
  const nonce = await challenge();
  const good = localProof(secret, PROOF_LABELS.session, nonce);
  await refused(nonce, localProof(Buffer.from("x".repeat(42)), PROOF_LABELS.session, nonce));
  await refused(nonce, localProof(secret, PROOF_LABELS.health, nonce));
  await refused(nonce, localProof(secret, PROOF_LABELS.vault, nonce));
  await refused(nonce, good.slice(2));
  await refused(nonce, "zz".repeat(32));
  await refused(nonce, undefined);
  await refused(await challenge(), good);
  const forged = nonce.replace(/\.\d+\./, "." + (Date.now() + 3600_000) + ".");
  await refused(forged, localProof(secret, PROOF_LABELS.session, forged));
  await refused("made-up", localProof(secret, PROOF_LABELS.session, "made-up"));

  const both = await Promise.all([exchange(nonce, good), exchange(nonce, good)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 401]);
  await refused(nonce, good);

  const late = await challenge();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 30_001 });
  await refused(late, localProof(secret, PROOF_LABELS.session, late));
});

test("asking for challenges stores nothing, and the session body is small", async () => {
  const mode = new LocalMode(config, auth);
  for (let i = 0; i < 5000; i++) await mode.answer("GET", "/v1/local/challenge", async () => ({}));
  assert.equal(mode["spent"].size, 0);
  assert.equal((await call("POST", "/v1/local/session", { body: { nonce: "n".repeat(2000) } })).status, 413);
});

test("Host must be the loopback address, on requests and upgrades; agents' routes are not affected", async () => {
  const { token } = await signIn();
  for (const host of ["evil.example:" + port, "127.0.0.1", "127.0.0.1:1", "[::1]:" + port, "10.0.2.2:" + port]) {
    for (const path of ["/healthz", "/v1/info", "/v1/local/challenge", "/dav/x"]) assert.equal((await call("GET", path, { headers: { host, ...bearer(token) } })).status, 403, host + path);
    assert.equal(await socket({ host, ...bearer(token) }), 403, host);
  }
  assert.equal((await call("GET", "/v1/info", { headers: { host: "LOCALHOST:" + port, ...bearer(token) } })).status, 200);
  const before = agentCalls.length;
  const agent = await call("POST", "/internal/nothing", { headers: { host: "10.0.2.2:" + port, ...bearer("agent-token") }, body: {} });
  assert.notEqual(agent.status, 403);
  assert.equal(agentCalls.length, before + 1);
  // A path that only looks internal does not skip the check.
  assert.equal((await call("GET", "/internal/../v1/info", { headers: { host: "evil.example", ...bearer(token) } })).status, 403);
});

test("only the desktop app's origins; no Origin still needs the token", async () => {
  const { token } = await signIn();
  for (const origin of ["http://localhost:1420", "http://evil.example", "http://127.0.0.1:" + port, "null"]) {
    assert.equal((await call("GET", "/v1/info", { headers: { origin, ...bearer(token) } })).status, 403, origin);
    assert.equal((await call("GET", "/v1/local/challenge", { headers: { origin } })).status, 403, origin);
    assert.equal(await socket({ origin, ...bearer(token) }), 403, origin);
  }
  for (const origin of ["tauri://localhost", "http://tauri.localhost"]) {
    assert.equal((await call("GET", "/v1/info", { headers: { origin, ...bearer(token) } })).status, 200, origin);
    assert.equal((await call("OPTIONS", "/v1/info", { headers: { origin } })).status, 204, origin);
    assert.equal(await socket({ origin, ...bearer(token) }), "open", origin);
  }
  assert.equal((await call("GET", "/v1/info")).status, 401);
  assert.equal((await call("GET", "/healthz")).status, 200);
});

test("accounts, sign-in, setup and invitations do not exist", async () => {
  const { token } = await signIn();
  const routes = [
    ["POST", "/api/auth/sign-in/email"], ["POST", "/api/auth/sign-up/email"], ["GET", "/api/auth/get-session"], ["POST", "/api/auth/sign-out"],
    ["POST", "/v1/setup/lookup"], ["POST", "/v1/setup/admin"], ["POST", "/v1/organization-invitations/register"],
    ["POST", "/v1/organization-invitations/accept"], ["POST", "/v1/organization-invitations/abc/decline"],
    ["GET", "/v1/me/organization-invitations"], ["POST", "/v1/organizations/abc/invitations"],
  ];
  for (const [method, path] of routes) assert.equal((await call(method, path, { headers: bearer(token), body: {} })).status, 404, path);
});

test("secret, proofs, nonces and tokens are never written to the log", async (t) => {
  for (const [i, stream] of [process.stdout, process.stderr].entries()) {
    stream.write = (chunk, ...rest) => { output.push(String(chunk)); return realWrites[i].call(stream, chunk, ...rest); };
  }
  t.after(() => { [process.stdout.write, process.stderr.write] = realWrites; });
  const nonce = await challenge();
  const proof = localProof(secret, PROOF_LABELS.session, nonce);
  const { token } = (await exchange(nonce, proof)).json;
  await exchange(nonce, proof);
  await call("GET", "/v1/info", { headers: { host: "evil.example", ...bearer(token) } });
  await socket(bearer(token + "x"));
  const written = output.join("");
  for (const value of [SECRET, proof, nonce, token]) assert.ok(!written.includes(value));
});

test("the secret file is refused when missing, empty, short, open to others or a link", () => {
  const at = (name, text, mode = 0o600) => { const path = join(root, name); writeFileSync(path, text); chmodSync(path, mode); return path; };
  assert.throws(() => readLocalSecret(join(root, "absent")), /missing/);
  assert.throws(() => readLocalSecret(at("empty", "\n")), /is empty/);
  assert.throws(() => readLocalSecret(at("short", "a".repeat(31) + "\n")), /too short/);
  for (const mode of [0o640, 0o604, 0o660]) assert.throws(() => readLocalSecret(at("open" + mode, SECRET, mode)), /readable by others/);
  symlinkSync(secretFile, join(root, "link"));
  assert.throws(() => readLocalSecret(join(root, "link")), /missing or cannot be read/);
  assert.throws(() => readLocalSecret(root), /not a regular file|readable by others/);
  assert.deepEqual(readLocalSecret(secretFile), secret);
  assert.throws(() => createRuntimeServer({ config: { ...config, localMode: { secretFile: join(root, "absent") } }, auth, manager: {}, pool }), /secret file/);
});

test("a sandbox cannot see the secret: it lives under /run, which every sandbox replaces", () => {
  assert.equal(loadConfig({ ...localEnv(port), FLOQ_LOCAL_SECRET_FILE: "" }).localMode.secretFile, "/run/floq/local-secret");
  const driver = Object.create(LinuxShardDriver.prototype);
  const home = "/mnt/floq/40001";
  // hostPath = the home itself, so nothing is created on disk and only the bwrap arguments are built.
  Object.assign(driver, { netns: null, metaRoot: root, mountRoot: "/mnt/floq", hostPath: () => home, claudeManagedDir: () => join(root, "none"), tmpPath: () => root });
  const { args } = driver.sandboxLaunch({ userId: LOCAL_OWNER.id, uid: 40001, mountPath: home }, { file: "true", args: [], env: {}, cwd: "." });
  const run = args.findIndex((a, i) => a === "--tmpfs" && args[i + 1] === "/run");
  assert.ok(run > 0);
  assert.ok(args.every((a) => a !== "/run/floq" && !a.startsWith("/run/")));
});

test("healthz proves the runtime to the app, and that answer buys no session", async () => {
  assert.deepEqual((await call("GET", "/healthz")).json, { ok: true });
  const nonce = "A1-_".repeat(8);
  const health = await call("GET", "/healthz?nonce=" + nonce);
  assert.deepEqual(health.json, { ok: true, proof: localProof(secret, PROOF_LABELS.health, nonce) });
  assert.equal((await exchange(await challenge(), health.json.proof)).status, 401);
  assert.equal((await exchange(nonce, health.json.proof)).status, 401);
  // A session nonce, a "|" or a wrong length cannot even be asked about.
  for (const bad of ["", "a".repeat(15), "a".repeat(129), "a".repeat(16) + "%7Cx", await challenge()]) {
    assert.equal((await call("GET", "/healthz?nonce=" + bad)).status, 400, bad);
  }
  assert.equal((await call("GET", "/healthz?nonce=" + nonce, { headers: { host: "evil.example:" + port } })).status, 403);
});

test("without the agent sandbox, local mode starts only under the development opt-in, with a warning", (t) => {
  assert.equal(loadConfig(localEnv(port)).localMode.unsandboxed, false);
  assert.equal(loadConfig({ ...localEnv(port), FLOQ_SHARD_DRIVER: "linux" }).localMode.unsandboxed, false);
  const env = { ...localEnv(port), FLOQ_SHARD_DRIVER: "local" };
  assert.throws(() => loadConfig(env), /FLOQ_SHARD_DRIVER must resolve to linux/);
  for (const off of ["", "0", "false"]) assert.throws(() => loadConfig({ ...env, FLOQ_LOCAL_ALLOW_UNSANDBOXED: off }), /FLOQ_SHARD_DRIVER/);
  const allowed = loadConfig({ ...env, FLOQ_LOCAL_ALLOW_UNSANDBOXED: "1" });
  assert.equal(allowed.localMode.unsandboxed, true);
  const warned = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk, ...rest) => { warned.push(String(chunk)); return write.call(stream, chunk, ...rest); };
    t.after(() => { stream.write = write; });
  }
  new LocalMode(allowed, auth);
  assert.match(warned.join(""), /local\.unsandboxed/);
});

test("the vault unlocks with a proof bound to the calling session, once, for five minutes", async (t) => {
  const app = await signIn(), other = await signIn();
  const sign = (nonce, sessionId = app.sessionId, label = PROOF_LABELS.vault) => localProof(secret, label, nonce, sessionId);
  const unlock = (body, token = app.token) => call("POST", "/v1/vault/unlock", { headers: bearer(token), body });
  const view = (unlockToken, token = app.token) => call("POST", "/v1/vault/API_KEY/view", { headers: bearer(token), body: { unlockToken } });
  // Each group stays within the five attempts a minute that unlock allows; a success clears the count.
  const refused = async (body, token) => { const res = await unlock(body, token); assert.equal(res.status, 403); assert.equal(res.json.error.code, "invalid_proof"); };
  const succeed = async () => { const nonce = await challenge(); const res = await unlock({ nonce, proof: sign(nonce) }); assert.equal(res.status, 200); return { nonce, ...res.json }; };

  assert.equal((await view("guess")).status, 403);
  const nonce = await challenge();
  await refused({ nonce, proof: localProof(Buffer.from("x".repeat(42)), PROOF_LABELS.vault, nonce, app.sessionId) });
  await refused({ nonce, proof: localProof(secret, PROOF_LABELS.session, nonce) });
  await refused({ nonce, proof: sign(nonce, app.sessionId, PROOF_LABELS.health) });
  await refused({ nonce, proof: sign(nonce, other.sessionId) });
  const first = await succeed();
  // Another session's proof for this one, and this one's proof sent by another.
  await refused({ nonce, proof: sign(nonce) }, other.token);
  await refused({ nonce: first.nonce, proof: sign(first.nonce) });
  assert.equal((await view(first.unlockToken)).json.value, "value");
  assert.equal((await view(first.unlockToken, other.token)).status, 403);
  assert.ok(Math.abs(Date.parse(first.expiresAt) - Date.now() - 300_000) < 5000);

  // One nonce, one use, whichever of the two comes first.
  await succeed();
  const spentOnSession = await challenge();
  assert.equal((await exchange(spentOnSession, localProof(secret, PROOF_LABELS.session, spentOnSession))).status, 200);
  await refused({ nonce: spentOnSession, proof: sign(spentOnSession) });
  const spentOnVault = await succeed();
  assert.equal((await exchange(spentOnVault.nonce, localProof(secret, PROOF_LABELS.session, spentOnVault.nonce))).status, 401);

  const password = await unlock({ password: "a-long-password" });
  assert.deepEqual([password.status, password.json.error.code], [400, "password_not_accepted"]);
  const late = await challenge();
  const { unlockToken } = await succeed();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 30_001 });
  await refused({ nonce: late, proof: sign(late) });
  // Expiry of the grant itself is VaultUnlock's, the same as with a password (vaultView.test.mts).
  assert.equal((await view(unlockToken)).status, 200);
});

test("an agent token never unlocks the vault", async () => {
  const app = await signIn();
  const nonce = await challenge();
  const body = { nonce, proof: localProof(secret, PROOF_LABELS.vault, nonce, app.sessionId) };
  for (const path of ["/v1/vault/unlock", "/v1/vault/API_KEY/view"]) assert.equal((await call("POST", path, { headers: bearer("agent-token"), body })).status, 401, path);
  assert.equal((await call("POST", "/internal/vault/unlock", { headers: bearer("agent-token"), body })).status, 404);
});

test("the working-agent count is read with the app's token only", async () => {
  const { token } = await signIn();
  assert.deepEqual((await call("GET", "/v1/working-agents", { headers: bearer(token) })).json, { working: "unknown", clients: 0 });
  assert.equal((await call("GET", "/v1/working-agents", { headers: bearer("agent-token") })).status, 401);
  // The interrupted-turn query, on the real schema.
  assert.equal((await pool.query("SELECT 1 FROM agent_sessions WHERE user_id = $1 AND resume_on_boot = TRUE AND interrupted_turn = TRUE AND state = 'sleeping' LIMIT 1", [LOCAL_OWNER.id])).rows.length, 0);
});

test("local mode refuses every server setting", () => {
  assert.deepEqual(loadConfig(localEnv(port)).allowedOrigins, ["tauri://localhost", "http://tauri.localhost"]);
  assert.equal(loadConfig({ ...localEnv(port), FLOQ_ALLOWED_ORIGINS: "tauri://localhost,http://localhost:1420" }).allowedOrigins.length, 2);
  const cases = [
    [{ FLOQ_HOST: "0.0.0.0" }, /FLOQ_HOST/], [{ FLOQ_HOST: "" }, /FLOQ_HOST/], [{ FLOQ_HOST: "192.168.0.2" }, /FLOQ_HOST/], [{ FLOQ_HOST: "::1" }, /FLOQ_HOST/], [{ BETTER_AUTH_URL: "http://[::1]:8787" }, /BETTER_AUTH_URL/],
    [{ BETTER_AUTH_URL: "https://127.0.0.1" }, /BETTER_AUTH_URL/], [{ BETTER_AUTH_URL: "http://floq.example" }, /BETTER_AUTH_URL/], [{ BETTER_AUTH_URL: "http://127.0.0.1.evil.example" }, /BETTER_AUTH_URL/],
    [{ FLOQ_PUBLIC_URL: "https://floq.example" }, /FLOQ_PUBLIC_URL/], [{ FLOQ_TRUST_PROXY: "true" }, /FLOQ_TRUST_PROXY/],
    [{ FLOQ_ALLOW_SIGNUP: "1" }, /FLOQ_ALLOW_SIGNUP/], [{ FLOQ_BOOTSTRAP_ADMIN_EMAIL: "a@b.co" }, /FLOQ_BOOTSTRAP_ADMIN_EMAIL/],
    [{ FLOQ_ALLOWED_ORIGINS: "https://floq.example" }, /FLOQ_ALLOWED_ORIGINS/],
  ];
  for (const [change, expected] of cases) assert.throws(() => loadConfig({ ...localEnv(port), ...change }), expected, JSON.stringify(change));
});

/** The runtime service's environment in a server compose file, with its defaults and stand-ins for the required values. */
function composeEnv(file) {
  const text = readFileSync(join(import.meta.dirname, "..", file), "utf8");
  const service = text.slice(text.search(/^  runtime:$/m));
  const block = service.slice(service.search(/^    environment:$/m)).split("\n").slice(1);
  const env = {};
  for (const line of block) {
    if (/^ {0,4}\S/.test(line)) break;
    const found = /^      ([A-Z_]+): (.*)$/.exec(line);
    if (!found) continue;
    env[found[1]] = found[2].replace(/^"(.*)"$/, "$1").replace(/\$\{[A-Z_]+(?::?-([^}]*)|:\?[^}]*)?\}/g, (_, fallback) => fallback ?? "");
  }
  return { ...env, BETTER_AUTH_SECRET: "a".repeat(40), BETTER_AUTH_URL: env.BETTER_AUTH_URL || "https://floq.example", FLOQ_ENCRYPTION_KEY: "11".repeat(32), FLOQ_WORKSPACE_ROOT: root };
}

test("a server compose file with the flag added does not start", () => {
  for (const file of ["docker-compose.yml", "docker-compose.local.yml"]) {
    const env = composeEnv(file);
    assert.equal(env.FLOQ_HOST, "0.0.0.0", file);
    assert.equal(loadConfig(env).localMode, null, file);
    const run = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "index.js")], { env: { PATH: process.env.PATH, ...env, FLOQ_LOCAL_MODE: "1", FLOQ_LOCAL_SECRET_FILE: secretFile }, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 1, file);
    assert.match(run.stdout + run.stderr, /FLOQ_LOCAL_MODE is for the desktop app only/, file);
    assert.doesNotMatch(run.stdout + run.stderr, /runtime\.listening/, file);
  }
});

test("local mode without its secret file does not start", () => {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "index.js")], { env: { PATH: process.env.PATH, ...localEnv(port), FLOQ_LOCAL_SECRET_FILE: join(root, "absent") }, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /secret file .* is missing/);
});

test("a database belongs to one mode", async () => {
  await assertUsersMatchMode(pool, true);
  await assert.rejects(assertUsersMatchMode(pool, false), /cannot run as a server/);
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (\'u2\', \'Ana\', \'ana@example.com\', true, now(), now())');
  await assert.rejects(assertUsersMatchMode(pool, true), /database with user accounts/);
  await pool.query('DELETE FROM "user" WHERE id = $1', [LOCAL_OWNER.id]);
  await assertUsersMatchMode(pool, false);
  await assert.rejects(assertUsersMatchMode(pool, true), /database with user accounts/);
  await pool.query("DELETE FROM \"user\" WHERE id = 'u2'");
  await ensureLocalOwner(pool);
});

test("git never gets the owner's placeholder name or .invalid address", async () => {
  const settings = new SettingsStore(pool, config);
  const profile = await settings.profile(LOCAL_OWNER.id);
  assert.deepEqual([profile.gitName, profile.gitEmail], [null, null]);
  await settings.saveGithub(LOCAL_OWNER.id, "octo", "token", "repo", 7, "Octo");
  const linked = await settings.profile(LOCAL_OWNER.id);
  assert.deepEqual([linked.gitName, linked.gitEmail], ["Octo", "7+octo@users.noreply.github.com"]);
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (\'u3\', \'Bo\', \'bo@example.com\', true, now(), now())');
  const other = await settings.profile("u3");
  assert.deepEqual([other.gitName, other.gitEmail], ["Bo", "bo@example.com"]);
  await pool.query("DELETE FROM \"user\" WHERE id = 'u3'");
});

test("server mode: no local routes, no capability, any Host, sign-in still served", async (t) => {
  const at = await freePort();
  const serverConfig = loadConfig({ ...baseEnv(at), FLOQ_ALLOW_SIGNUP: "1" });
  assert.equal(serverConfig.localMode, null);
  const { db: other, pool: otherPool, auth: otherAuth } = await database(serverConfig);
  const plain = await start(serverConfig, otherAuth, otherPool);
  t.after(async () => { await plain.close(); await other.close(); });
  // A server takes the account password, never a proof.
  const { token } = await otherAuth.api.signUpEmail({ body: { email: "s@example.com", password: "a-long-password", name: "S" } });
  const proofOnServer = await call("POST", "/v1/vault/unlock", { at, headers: bearer(token), body: { nonce: "n", proof: "0".repeat(64) } });
  assert.deepEqual([proofOnServer.status, proofOnServer.json.error.code], [400, "invalid_password"]);
  const health = await call("GET", "/healthz?nonce=" + "a".repeat(32), { at, headers: { host: "floq.example" } });
  assert.deepEqual([health.status, health.json], [200, { ok: true }]);
  assert.equal((await call("GET", "/v1/local/challenge", { at })).status, 401);
  assert.equal((await call("GET", "/api/auth/get-session", { at })).status, 200);
  assert.equal(otherAuth.options.emailAndPassword.enabled, true);
  assert.equal(otherAuth.options.session.expiresIn, 60 * 60 * 24 * 7);
});

test("fixed HMAC vectors shared with the Rust desktop side", () => {
  const fixed = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
  assert.equal(localProof(fixed, PROOF_LABELS.health, "nonce-1"), "13c3547ed399621900a69737abed530242d7890ef31932eaac6866e1dad2eea3");
  assert.equal(localProof(fixed, PROOF_LABELS.session, "nonce-1"), "4172e7fe3b45626c3e4acb6b9220a17b0328a298b9ad46ca9bb0ae1a4e1be593");
  assert.equal(localProof(fixed, PROOF_LABELS.vault, "nonce-1", "export"), "4046e86dc15aab605114f8a43b1d9977098ce6bf05b8a97527d941f0d1c2657b");
});
