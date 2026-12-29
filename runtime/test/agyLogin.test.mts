import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { AgyAccounts, agyGrant, agyLoginEmail } from "../dist/agyAccounts.js";
import { migrateApp } from "../dist/db.js";
import { SessionManager } from "../dist/manager.js";

const cfg = { providers: { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy", shell: "bash" }, models: { claude: [], codex: [], opencode: [], antigravity: [] }, passHostEnv: false, sessionEnvAllow: [], cacheDisable: false, outputBufferBytes: 65536 };
const profile = { opencodeAutoApprove: false, antigravityAutoApprove: false, gitName: null, gitEmail: null, gitCoauthor: "", githubToken: null };

/** A fake `agy acp --login`: prints the URL, reads one line (the code), writes the token file under $HOME and exits with `exit`. */
function fakePty(mount: string, script: string, env: Record<string, string>) {
  const child = spawn(process.execPath, [script], { env: { ...env, HOME: mount, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, stdio: ["pipe", "pipe", "pipe"] });
  const dataCbs: Array<(d: string) => void> = [];
  const exitCbs: Array<(e: { exitCode: number; signal?: number }) => void> = [];
  child.stdout.on("data", (d) => dataCbs.forEach((cb) => cb(String(d))));
  child.on("exit", (code) => exitCbs.forEach((cb) => cb({ exitCode: code ?? 0 })));
  return { pid: child.pid, onData: (cb: any) => dataCbs.push(cb), onExit: (cb: any) => exitCbs.push(cb), write: (d: string) => child.stdin.write(d), resize() {}, kill: () => child.kill(), pause() {}, resume() {} };
}

function setup(token: string | null, email = "") {
  const mount = mkdtempSync(join(tmpdir(), "floq-agy-"));
  const script = join(mount, "fake-agy.cjs");
  writeFileSync(script, `
const fs = require("fs"), path = require("path");
console.log("Open this link in a browser to log in with Google:");
console.log("  https://accounts.google.com/o/oauth2/auth?client_id=x");
console.log("Then paste the authorization code, or the full URL of the page you land on, and press Enter:");
process.stdin.once("data", () => {
  const file = path.join(process.env.HOME, ".gemini/antigravity-cli/antigravity-oauth-token");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ${token === null ? "" : `fs.writeFileSync(file, ${JSON.stringify(token)});`}
  ${email ? `process.stdout.write("\\x1b[9;1HLogged in as ${email}.\\x1b[10;1HBye");` : ""}
  setTimeout(() => process.exit(0), 50);
});
`);
  const handle = { userId: "u1", uid: process.getuid?.() ?? 0, mountPath: mount };
  const driver = {
    name: "local",
    hostPath: (_h: unknown, rel: string) => join(mount, rel),
    homePath: () => mount,
    spawn: (_h: unknown, o: { env: Record<string, string>; homeRel: string }) => {
      assert.equal(o.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "true", "never the system keyring, which Floq cannot see");
      return fakePty(join(mount, o.homeRel), script, o.env);
    },
  };
  const manager = Object.create(SessionManager.prototype) as any;
  Object.assign(manager, {
    config: cfg,
    lifecycle: { close() {} },
    loginTasks: new Map(),
    logins: new Map(),
    loginResults: new Map(),
    live: new Map(),
    lockTimers: new Map(),
    credMtime: new Map(),
    agyConnected: new Map(),
    agyExpired: new Set(),
    shards: { wake: async () => handle, awakeHandle: () => handle, driver },
    scheduleLock() {},
    cancelLock() {},
    assertLifecycleOpen() {},
  });
  return { manager, mount, handle };
}

const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail("timed out");
};

for (const [name, token] of [["JSON token", JSON.stringify({ access_token: "ya29.x", refresh_token: "1//r" })], ["opaque token file (exit 0 + fresh non-empty file)", "ZW5jb2RlZC10b2tlbg=="]] as const) {
  test("antigravity login: " + name + " finishes, then disconnect removes the token and scope file", async () => {
    const { manager, mount } = setup(token);
    const summary = await manager.startLogin("u1", "antigravity", profile);
    const session = manager.live.get(summary.id);
    let out = "";
    session.subscribe((f: any) => { if (f.type === "output") out += f.data; });
    await waitFor(() => /authorization code/.test(out));
    assert.match(out, /accounts\.google\.com/);
    assert.equal(await manager.antigravityConnected("u1"), false);
    session.write("4/0code\r");
    await waitFor(async () => (await manager.antigravityConnected("u1")) === true || manager.agyConnected.get("u1") === true);
    const tokenFile = join(mount, ".gemini/antigravity-cli/antigravity-oauth-token");
    assert.ok(existsSync(tokenFile));
    
    mkdirSync(join(mount, ".config/antigravity"), { recursive: true });
    writeFileSync(join(mount, ".config/antigravity/credential-user-scope"), "x");
    await waitFor(() => !manager.logins.has(summary.id), 5000);
    assert.deepEqual(manager.loginStatus("u1", summary.id), { state: "connected", accountId: "primary" });
    await waitFor(() => !existsSync(join(mount, ".floq/login-antigravity-" + summary.id)));
    await manager.disconnectProvider("u1", "antigravity");
    assert.ok(!existsSync(tokenFile));
    assert.ok(!existsSync(join(mount, ".config/antigravity/credential-user-scope")));
    assert.equal(await manager.antigravityConnected("u1"), false);
    rmSync(mount, { recursive: true, force: true });
  });
}

test("antigravity status never wakes a sleeping shard, and an expired login is not trusted", async () => {
  const { manager } = setup(null);
  let wakes = 0;
  manager.shards.awakeHandle = () => undefined;
  manager.shards.wake = async () => { wakes++; return {}; };
  assert.equal(await manager.antigravityConnected("u1"), false);
  manager.agyConnected.set("u1", true);
  assert.equal(await manager.antigravityConnected("u1"), true);
  manager.markAgyLoginLost("u1");
  assert.equal(await manager.antigravityConnected("u1"), false);
  assert.equal(wakes, 0);
});

const token = (grant: string, access = "ya29.a") => JSON.stringify({ token: { access_token: access, refresh_token: grant }, auth_method: "consumer" });

test("the address is read from what agy says", () => {
  assert.equal(agyLoginEmail("ok\nLogged in as some.one+x@example.co.uk.\nBye"), "some.one+x@example.co.uk");
  assert.equal(agyLoginEmail("Logged in as someone"), null);
  assert.equal(agyGrant(token("1//r", "old")), agyGrant(token("1//r", "new")), "a renewed access token is the same login");
});

async function accounts() {
  const database = new PGlite();
  const query = async (sql: string, params?: unknown[]) => {
    if (params?.length) { const r = await database.query(sql, params); return { ...r, rowCount: r.affectedRows || r.rows.length }; }
    return (await database.exec(sql)).at(-1);
  };
  const pool = { query, async connect() { return { query, release() {} }; } } as never;
  await database.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  await migrateApp(pool);
  await database.query("INSERT INTO \"user\" (id) VALUES ('u1'), ('u2')");
  return { database, store: new AgyAccounts(pool, { encryptionKey: Buffer.alloc(32, 5) }) };
}

test("several Google accounts: added in reserve, renewed, switched, and a running agent cannot switch back", async (t) => {
  const { database, store } = await accounts();
  t.after(() => database.close());
  const names = async () => (await store.list("u1")).map((a) => [a.label, a.active]);
  // The login from before Floq kept several is taken in as it is, then gets its address when it signs in again.
  assert.equal(await store.reconcile("u1", token("one")), null);
  assert.deepEqual(await names(), [["Google account", true]]);
  const first = await store.save("u1", { text: token("one-b"), email: "a@x.test", addAccount: false, file: token("one") });
  assert.deepEqual([first.renewed, first.active, first.label], [true, true, "a@x.test"]);
  const second = await store.save("u1", { text: token("two"), email: "b@x.test", addAccount: true, file: token("one-b") });
  assert.deepEqual([second.renewed, second.active], [false, false]);
  // The browser gave the same account again.
  const again = await store.save("u1", { text: token("two-b"), email: "B@x.test", addAccount: true, file: token("one-b") });
  assert.deepEqual([again.renewed, again.id], [true, second.id]);
  assert.deepEqual(await names(), [["a@x.test", true], ["b@x.test", false]]);
  // Switching first keeps what agy renewed meanwhile.
  assert.equal(await store.activate("u1", second.id, token("one-b", "fresh")), token("two-b"));
  // An agent still running on the first account writes its token: kept there, and the active one goes back.
  assert.equal(await store.reconcile("u1", token("one-b", "fresher")), token("two-b"));
  assert.equal(await store.activate("u1", first.id, token("two-b")), token("one-b", "fresher"));
  // Stored encrypted, and nobody else's.
  const { rows } = await database.query<{ data_enc: string }>("SELECT data_enc FROM antigravity_accounts");
  assert.ok(rows.every((row) => !row.data_enc.includes("one-b") && !row.data_enc.includes("two-b")));
  assert.deepEqual(await store.list("u2"), []);
  await assert.rejects(store.activate("u2", first.id, null), { status: 404 });
  // Removing the active one hands over; the last one says so.
  assert.deepEqual(await store.remove("u1", first.id, token("one-b")), { last: false, next: token("two-b") });
  assert.deepEqual(await names(), [["b@x.test", true]]);
  assert.deepEqual(await store.remove("u1", second.id, token("two-b")), { last: true, next: null });
});

test("adding a Google account leaves the one in use alone until it is chosen", async (t) => {
  const { database, store } = await accounts();
  t.after(() => database.close());
  const { manager, mount } = setup(token("two"), "b@x.test");
  t.after(() => rmSync(mount, { recursive: true, force: true }));
  manager.agyAccounts = store;
  manager.agyCatalog ??= { invalidate() {} };
  const file = join(mount, ".gemini/antigravity-cli/antigravity-oauth-token");
  mkdirSync(join(mount, ".gemini/antigravity-cli"), { recursive: true });
  writeFileSync(file, token("one"));
  const login = async () => {
    const summary = await manager.startLogin("u1", "antigravity", profile, true);
    assert.deepEqual(manager.loginStatus("u1", summary.id), { state: "pending" });
    let out = "";
    manager.live.get(summary.id).subscribe((f: any) => { if (f.type === "output") out += f.data; });
    await waitFor(() => /authorization code/.test(out));
    manager.live.get(summary.id).write("4/0code\r");
    await waitFor(() => !manager.logins.has(summary.id));
    return manager.loginStatus("u1", summary.id);
  };
  const added = await login();
  assert.deepEqual([added.state, added.renewed, added.label], ["connected", false, "b@x.test"]);
  assert.equal(readFileSync(file, "utf8"), token("one"));
  assert.equal((await login()).renewed, true);
  await manager.activateAgyAccount("u1", added.accountId);
  assert.equal(readFileSync(file, "utf8"), token("two"));
  assert.deepEqual((await manager.listAgyAccounts("u1")).map((a: any) => [a.label, a.active, a.state]), [["Google account", false, "connected"], ["b@x.test", true, "connected"]]);
  await manager.disconnectProvider("u1", "antigravity");
  assert.ok(!existsSync(file));
  assert.deepEqual(await manager.listAgyAccounts("u1"), []);
});
