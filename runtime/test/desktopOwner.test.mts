import assert from "node:assert/strict";
import test from "node:test";
import { DESKTOP_OWNER_EMAIL, desktopOwnerConfig, ensureDesktopOwner } from "../dist/desktopOwner.js";

const PASSWORD = "a".repeat(64);

function fakeDb(users: string[] = []) {
  const names: unknown[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith("SELECT 1 FROM public.\"user\"")) {
      const rows = users.filter((email) => !values.length || email === values[0]).map(() => ({}));
      return { rowCount: rows.length, rows };
    }
    if (sql.startsWith('INSERT INTO public."user"')) { users.push(String(values[2])); names.push(values[1]); }
    return { rowCount: 1, rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release: () => undefined }) } as never;
  const auth = { $context: Promise.resolve({ password: { hash: async (value: string) => `hash:${value}` } }) } as never;
  return { users, names, pool, auth };
}

test("the desktop's owner is off by default and never mixes with a server's administrator", () => {
  assert.equal(desktopOwnerConfig({}), null);
  assert.deepEqual(desktopOwnerConfig({ FLOQ_LOCAL_OWNER_PASSWORD: PASSWORD }), { password: PASSWORD, name: "You" });
  assert.equal(desktopOwnerConfig({ FLOQ_LOCAL_OWNER_PASSWORD: PASSWORD, FLOQ_LOCAL_OWNER_NAME: " Ana " })?.name, "Ana");
  assert.throws(() => desktopOwnerConfig({ FLOQ_LOCAL_OWNER_PASSWORD: "short" }), /32-128/);
  assert.throws(() => desktopOwnerConfig({ FLOQ_LOCAL_OWNER_PASSWORD: PASSWORD, FLOQ_BOOTSTRAP_ADMIN_EMAIL: "a@b.co" }), /desktop app only/);
});

test("the owner is created once, and never beside an existing account", async () => {
  const db = fakeDb();
  assert.equal(await ensureDesktopOwner(db.auth, db.pool, { password: PASSWORD, name: "Ana" }), true);
  assert.deepEqual(db.users, [DESKTOP_OWNER_EMAIL]);
  assert.deepEqual(db.names, ["Ana"]);
  assert.equal(await ensureDesktopOwner(db.auth, db.pool, { password: PASSWORD, name: "Ana" }), false);
  const older = fakeDb(["person@example.test"]);
  assert.equal(await ensureDesktopOwner(older.auth, older.pool, { password: PASSWORD, name: "Ana" }), false);
  assert.deepEqual(older.users, ["person@example.test"]);
});
