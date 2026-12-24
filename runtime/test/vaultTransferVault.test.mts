import test from "node:test";
import assert from "node:assert/strict";
import { Vault } from "../dist/vault.js";
import { encryptSecret, decryptSecret } from "../dist/crypto.js";
import { encryptVaultExport } from "../dist/vaultTransfer.js";

const userId = "transfer-user"; const encryptionKey = Buffer.alloc(32, 9); const passphrase = "test-only transfer passphrase";
function fakeVault(initial: { name: string; expose: "tool" | "env"; value: string }[] = []) {
  const rows = new Map(initial.map((s) => [s.name, { user_id: userId, name: s.name, description: "old", expose: s.expose, value_enc: encryptSecret(encryptionKey, s.value, `${userId}:vault:${s.name}`), created_at: new Date(), updated_at: new Date(), last_used_at: null }]));
  const audit: unknown[][] = []; let writes = 0; let failAt = 0; let snapshot: Map<string, any> | null = null;
  const pool = {
    async connect() { return { async query(sql: string, values: any[] = []) {
      if (sql === "BEGIN") { snapshot = new Map([...rows].map(([k, v]) => [k, { ...v }])); return { rows: [] }; }
      if (sql === "COMMIT") { snapshot = null; return { rows: [] }; }
      if (sql === "ROLLBACK") { if (snapshot) { rows.clear(); for (const [k, v] of snapshot) rows.set(k, v); } return { rows: [] }; }
      if (sql.startsWith("SELECT name,expose")) return { rows: [...rows.values()].filter((r) => r.user_id === values[0]).map((r) => ({ name: r.name, expose: r.expose })) };
      if (sql.startsWith("INSERT INTO vault_secrets")) { writes++; if (failAt && writes === failAt) throw new Error("injected write failure"); const [, name, description, expose, value_enc] = values; rows.set(name, { user_id: userId, name, description, expose, value_enc, created_at: new Date(), updated_at: new Date(), last_used_at: null }); return { rows: [] }; }
      throw new Error(`unexpected transaction query ${sql}`);
    }, release() {} }; },
    async query(sql: string, values: any[] = []) {
      if (sql.startsWith("SELECT name, description, expose")) return { rows: [...rows.values()].filter((r) => r.user_id === values[0]).map((r) => ({ name: r.name, description: r.description, expose: r.expose, created_at: r.created_at, updated_at: r.updated_at, last_used_at: r.last_used_at })) };
      if (sql.startsWith("INSERT INTO vault_audit")) { audit.push(values); return { rows: [] }; }
      throw new Error(`unexpected query ${sql}`);
    },
  };
  return { vault: new Vault(pool as any, { encryptionKey }), rows, audit, failAt: (n: number) => { writes = 0; failAt = n; } };
}

test("null exposure is explicit in preview, preserves existing exposure, and defaults new secrets to tool", async () => {
  const f = fakeVault([{ name: "EXISTING_KEY", expose: "env", value: "old-value" }]);
  const file = await encryptVaultExport([
    { name: "EXISTING_KEY", description: "updated", expose: null, value: "new-value" },
    { name: "NEW_KEY", description: "fresh", expose: null, value: "new-secret" },
  ], passphrase);
  const preview = await f.vault.importPreview(userId, file, passphrase);
  assert.deepEqual(preview.items.map((x) => [x.name, x.status, x.expose, x.reason]), [
    ["EXISTING_KEY", "exists", null, "Exposure was not recorded; existing secrets keep their exposure and new secrets use tool."],
    ["NEW_KEY", "new", null, "Exposure was not recorded; existing secrets keep their exposure and new secrets use tool."],
  ]);
  const skipped = await f.vault.import(userId, file, passphrase, ["EXISTING_KEY", "NEW_KEY"], "skip");
  assert.deepEqual(skipped.imported, ["NEW_KEY"]); assert.deepEqual(skipped.skipped, ["EXISTING_KEY"]);
  assert.equal(f.rows.get("EXISTING_KEY")?.expose, "env"); assert.equal(f.rows.get("NEW_KEY")?.expose, "tool");
  await f.vault.import(userId, file, passphrase, ["EXISTING_KEY"], "overwrite");
  assert.equal(f.rows.get("EXISTING_KEY")?.expose, "env");
  assert.equal(decryptSecret(encryptionKey, f.rows.get("EXISTING_KEY")!.value_enc, `${userId}:vault:EXISTING_KEY`), "new-value");
  assert.ok(f.audit.every((entry) => entry[3] === "import"));
  assert.equal(JSON.stringify(f.audit).includes("new-value"), false);
});

test("multi-secret imports roll back every write after a failure", async () => {
  const f = fakeVault(); const file = await encryptVaultExport([
    { name: "FIRST_KEY", description: "one", expose: null, value: "one-value" },
    { name: "SECOND_KEY", description: "two", expose: "env", value: "two-value" },
  ], passphrase);
  f.failAt(2);
  await assert.rejects(f.vault.import(userId, file, passphrase, ["FIRST_KEY", "SECOND_KEY"], "skip"));
  assert.equal(f.rows.size, 0); assert.equal(f.audit.length, 0);
});
