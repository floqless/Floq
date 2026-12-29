import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { CredentialBroker, codexCredentialStamp, refreshTokenOf } from "../src/credentials.ts";
import { encryptSecret } from "../src/crypto.ts";
import { migrateApp } from "../src/db.ts";
import { SessionManager } from "../src/manager.ts";

const user = "codex-user";
const otherUser = "other-user";
const key = Buffer.alloc(32, 13);
const jwt = (claims: object) => "dummy." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".dummy";
const now = Math.floor(Date.now() / 1000);
const auth = (identity: string, grant: string, exp = now + 7200) => ({
  auth_mode: "chatgpt",
  tokens: {
    account_id: "workspace",
    id_token: jwt({ sub: identity, email: identity + "@example.test" }),
    access_token: jwt({ sub: identity, exp, grant }),
    refresh_token: grant,
  },
  last_refresh: new Date().toISOString(),
});

let database: PGlite;
type PgPool = ConstructorParameters<typeof CredentialBroker>[0];
let pool: PgPool;
const config = { encryptionKey: key, oauth: { codex: { tokenUrl: "https://oauth.example.test", clientId: "test" } } } as never;

test.before(async () => {
  database = new PGlite();
  const query = async (sql: string, params?: unknown[]) => {
    if (!params?.length) return (await database.exec(sql)).at(-1);
    return database.query(sql, params);
  };
  pool = { query, async connect() { return { query, release() {} }; } } as unknown as PgPool;
  await database.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  await migrateApp(pool);
  await database.query('INSERT INTO "user" (id) VALUES ($1), ($2)', [user, otherUser]);
});
test.after(async () => { await database?.close(); });

test.beforeEach(async () => {
  await database.exec("DELETE FROM codex_accounts; DELETE FROM provider_credentials");
});

test("legacy primary is retained and linking/reauthentication persist distinct encrypted accounts", async () => {
  const broker = new CredentialBroker(pool, config);
  const primary = auth("primary-user", "primary-grant");
  const legacy = encryptSecret(key, JSON.stringify(primary), user + ":codex_oauth");
  await database.query("INSERT INTO provider_credentials (user_id, provider, data_enc) VALUES ($1, 'codex', $2)", [user, legacy]);
  assert.deepEqual(await broker.get(user, "codex"), primary);
  const slot = await broker.importCodexLogin(user, auth("secondary-user", "secondary-grant"), true);
  assert.notEqual(slot, "primary");
  assert.equal(await broker.importCodexLogin(user, auth("secondary-user", "relabeled-grant"), true), slot);
  assert.equal(await broker.importCodexLogin(user, auth("primary-user", "new-primary-grant"), true), "primary");
  const restarted = new CredentialBroker(pool, config);
  const accounts = await restarted.listCodexAccounts(user);
  assert.deepEqual(accounts.map(({ id, state, label }) => [id, state, label]), [
    ["primary", "connected", "primary-user@example.test"],
    [slot, "connected", "secondary-user@example.test"],
  ]);
  assert.equal(refreshTokenOf("codex", (await restarted.get(user, "codex"))!), "new-primary-grant");
  assert.equal(refreshTokenOf("codex", (await restarted.get(user, "codex", undefined, slot))!), "relabeled-grant");
  assert.equal(await restarted.get(otherUser, "codex", undefined, slot), null);
  assert.deepEqual(await restarted.listCodexAccounts(otherUser), []);
  const { rows: [raw] } = await database.query<{ data_enc: string }>("SELECT data_enc FROM codex_accounts WHERE user_id = $1 AND account_id = $2", [user, slot]);
  assert.ok(raw?.data_enc.startsWith("v1."));
  assert.equal(raw.data_enc.includes("relabeled-grant"), false);
  await database.query("INSERT INTO codex_accounts(user_id, account_id, data_enc) VALUES ($1,$2,$3), ($4,$5,$3)", [otherUser, slot, raw.data_enc, user, "different-slot"]);
  await assert.rejects(restarted.get(otherUser, "codex", undefined, slot));
  await assert.rejects(restarted.get(user, "codex", undefined, "different-slot"));
  assert.equal((await restarted.listCodexAccounts(user)).find((account) => account.id === "different-slot")?.state, "disconnected");
});

test("another account never replaces a working primary, only one that must sign in again", async () => {
  const broker = new CredentialBroker(pool, config);
  await broker.importCodexLogin(user, auth("primary-user", "one"), false);
  const other = await broker.importCodexLogin(user, auth("secondary-user", "two"), false);
  assert.notEqual(other, "primary");
  assert.equal(refreshTokenOf("codex", (await broker.get(user, "codex"))!), "one");
  await database.query("UPDATE provider_credentials SET status = 'disconnected' WHERE user_id = $1", [user]);
  assert.equal(await broker.importCodexLogin(user, auth("third-user", "three"), false), "primary");
});

test("refresh and file adoption target the selected slot and reject stale or mismatched auth files", async (t) => {
  const broker = new CredentialBroker(pool, config);
  const primary = auth("primary-user", "primary-grant");
  const secondary = auth("secondary-user", "secondary-grant");
  assert.equal(await broker.importCodexLogin(user, primary, true), "primary");
  const slot = await broker.importCodexLogin(user, secondary, true);
  const cliRotation = auth("secondary-user", "cli-rotation", now + 7300);
  assert.equal(await broker.adopt(user, "codex", cliRotation, null, codexCredentialStamp(primary)), false);
  assert.equal(await broker.adopt(user, "codex", cliRotation, slot, codexCredentialStamp(secondary)), true);
  assert.equal(await broker.adopt(user, "codex", auth("secondary-user", "stale-rotation", now + 7400), slot, codexCredentialStamp(secondary)), false);
  const changes: string[] = [];
  broker.onChange = (_user, _provider, _data, accountId) => { changes.push(accountId ?? "primary"); };
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const { refresh_token } = JSON.parse(options.body as string);
    requests.push(refresh_token);
    if (refresh_token === "cli-rotation") return Response.json({ access_token: auth("secondary-user", "server-rotation").tokens.access_token, refresh_token: "server-rotation" });
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  });
  await broker.refresh(user, "codex", true, slot);
  assert.deepEqual(requests, ["cli-rotation"]);
  assert.deepEqual(changes, [slot]);
  assert.equal(refreshTokenOf("codex", (await broker.get(user, "codex", undefined, slot))!), "server-rotation");
  assert.deepEqual(await broker.get(user, "codex"), primary);
  await broker.refresh(user, "codex", true, slot);
  assert.equal(await broker.get(user, "codex", undefined, slot), null);
  assert.deepEqual(await broker.get(user, "codex"), primary);
  assert.deepEqual((await broker.listCodexAccounts(user)).map(({ state }) => state), ["connected", "disconnected"]);
  const oldGrant = { ...cliRotation, tokens: { ...cliRotation.tokens, access_token: auth("secondary-user", "server-rotation").tokens.access_token, refresh_token: "server-rotation" } };
  assert.equal(await broker.adopt(user, "codex", auth("secondary-user", "recovered-grant", now + 7500), slot, codexCredentialStamp(oldGrant)), true);
  await broker.remove(user, "codex");
  assert.equal(await broker.adopt(user, "codex", cliRotation, slot, codexCredentialStamp(oldGrant)), false);
  assert.deepEqual(await broker.listCodexAccounts(user), []);
});

test("manager distributes and adopts Codex credentials only for the session's launch slot", async () => {
  const broker = new CredentialBroker(pool, config);
  const primary = auth("primary-user", "primary-grant");
  const secondary = auth("secondary-user", "secondary-grant");
  await broker.importCodexLogin(user, primary, false);
  const slot = await broker.importCodexLogin(user, secondary, true);
  const handle = {};
  const shards = { isAwake: () => true, wake: async () => handle, driver: { hostPath: (_handle: object, rel: string) => rel } };
  const manager = new SessionManager({ models: { codex: [] } } as never, pool, shards as never, {} as never);
  manager.credentials = broker;
  const internal = manager as unknown as {
    live: Map<string, object>;
    writeCredFile: (handle: object, path: string, content: string) => void;
    readHomeJson: (handle: object, path: string) => { mtimeMs: number; value: object } | null;
    syncBack: () => Promise<void>;
  };
  for (const [id, accountId, userId] of [["primary-pty", "primary", user], ["secondary-pty", slot, user], ["foreign-pty", slot, otherUser]]) {
    internal.live.set(id, { id, userId, provider: "codex", codexAccountId: accountId, isAlive: true });
  }
  const files = new Map<string, object>();
  internal.writeCredFile = (_handle, path, value) => files.set(path, JSON.parse(value));
  internal.readHomeJson = (_handle, path) => files.has(path) ? { mtimeMs: 1, value: files.get(path)! } : null;
  const primaryPath = ".floq/codex/primary-pty/auth.json";
  const secondaryPath = ".floq/codex/secondary-pty/auth.json";
  await manager.distribute(user, "codex", primary);
  assert.deepEqual([...files.keys()], [primaryPath]);
  await manager.distribute(user, "codex", secondary, slot);
  assert.deepEqual([...files.keys()], [primaryPath, secondaryPath]);
  const rotated = auth("secondary-user", "rotation", now + 7300);
  files.set(primaryPath, rotated);
  files.set(secondaryPath, rotated);
  await internal.syncBack();
  assert.deepEqual(await broker.get(user, "codex"), primary);
  assert.deepEqual(await broker.get(user, "codex", undefined, slot), rotated);
});

test("added login uses its temporary Codex home and reports completion for each attempt", async (t) => {
  const mount = mkdtempSync(join(tmpdir(), "floq-codex-login-"));
  const handle = { mountPath: mount, uid: process.getuid?.() ?? 0, userId: user };
  let finishPty: (data: ReturnType<typeof auth>) => void;
  const driver = {
    hostPath: (_handle: unknown, rel: string) => join(mount, rel),
    homePath: () => mount,
    spawn: (_handle: unknown, { args, env }: { args: string[]; env: Record<string, string> }) => {
      assert.deepEqual(args.slice(-2), ["login", "--device-auth"]);
      let exit: (result: { exitCode: number }) => void;
      finishPty = (data) => {
        writeFileSync(join(env.CODEX_HOME, "auth.json"), JSON.stringify(data));
        exit({ exitCode: 0 });
      };
      return { onData() {}, onExit(cb: typeof exit) { exit = cb; }, kill() {} };
    },
  };
  const shards = { wake: async () => handle, awakeHandle: () => handle, isAwake: () => false, driver };
  const manager = new SessionManager({
    models: { codex: [] }, providers: { codex: "codex" }, sessionEnvAllow: [], outputBufferBytes: 16_384, shardLockDelayMs: 60_000,
  } as never, pool, shards as never, {} as never);
  const internal = manager as unknown as { endLogin(id: string): void; logins: Map<string, unknown> };
  t.after(() => {
    for (const id of internal.logins.keys()) internal.endLogin(id);
    rmSync(mount, { recursive: true, force: true });
  });
  const broker = new CredentialBroker(pool, config);
  manager.credentials = broker;
  const primary = auth("primary-user", "primary-grant");
  await broker.importCodexLogin(user, primary, false);
  mkdirSync(join(mount, ".codex"));

  const complete = async (data: ReturnType<typeof auth>) => {
    const session = await manager.startLogin(user, "codex", {} as never, true);
    writeFileSync(join(mount, ".codex/auth.json"), JSON.stringify(primary));
    assert.deepEqual(manager.loginStatus(user, session.id), { state: "pending" });
    assert.throws(() => manager.loginStatus(otherUser, session.id), { status: 404 });
    finishPty(data);
    for (let i = 0; internal.logins.has(session.id) && i < 100; i++) await delay(20);
    assert.equal(existsSync(join(mount, ".floq/login-codex-" + session.id)), false);
    const result = manager.loginStatus(user, session.id);
    assert.equal(result.state, "connected");
    return { id: session.id, accountId: result.accountId, renewed: result.renewed, label: result.label };
  };
  const first = await complete(auth("secondary-user", "new-grant"));
  const second = await complete(auth("secondary-user", "reauth-grant"));
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.accountId, "primary");
  assert.equal(first.accountId, second.accountId);
  // The browser was still signed in to the same account: nothing new was added, and the app can say so.
  assert.deepEqual([first.renewed, second.renewed, second.label], [false, true, "secondary-user@example.test"]);
  assert.deepEqual(await broker.get(user, "codex"), primary);
  assert.equal(refreshTokenOf("codex", (await broker.get(user, "codex", undefined, second.accountId))!), "reauth-grant");
  const canceled = await manager.startLogin(user, "codex", {} as never, true);
  internal.endLogin(canceled.id);
  assert.deepEqual(manager.loginStatus(user, canceled.id), { state: "failed" });
});
