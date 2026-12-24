import test from "node:test";
import assert from "node:assert/strict";
import { decryptVaultExport, encryptVaultExport, validateVaultExportFileSize } from "../dist/vaultTransfer.js";

const passphrase = "a long test-only passphrase 123";
const secrets = [
  { name: "UNICODE_KEY", description: "accented café and 雪", expose: "env" as const, value: "line one\nline two — 🔐" },
  { name: "TOOL_KEY", description: "second", expose: null, value: "test-only-value" },
];

test("vault export round trips Unicode and multiline values", async () => {
  const file = await encryptVaultExport(secrets, passphrase);
  assert.deepEqual(await decryptVaultExport(file, passphrase), secrets);
});

test("wrong passphrase and authenticated header tampering have the same unreadable error", async () => {
  const file = await encryptVaultExport(secrets, passphrase);
  await assert.rejects(decryptVaultExport(file, "wrong test passphrase"), (error: any) => {
    assert.equal(error.code, "import_unreadable"); assert.equal(error.message.includes("wrong test passphrase"), false); return true;
  });
  await assert.rejects(decryptVaultExport({ ...file, format: "other-format" }, passphrase), { code: "import_unsupported" });
  await assert.rejects(decryptVaultExport({ ...file, version: 2 }, passphrase), { code: "import_unsupported" });
  await assert.rejects(decryptVaultExport({ ...file, extra: true }, passphrase), { code: "import_unreadable" });
  for (const [field, value] of [["createdAt", "2025-01-01T00:00:00.000Z"], ["count", 1]] as const) {
    await assert.rejects(decryptVaultExport({ ...file, [field]: value }, passphrase), { code: "import_unreadable" });
  }
  await assert.rejects(decryptVaultExport({ ...file, kdf: { ...file.kdf, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }, passphrase), { code: "import_unreadable" });
  await assert.rejects(decryptVaultExport({ ...file, kdf: { ...file.kdf, name: "pbkdf2" } }, passphrase), { code: "import_unsupported" });
  for (const [field, value] of [["N", 2 ** 20], ["r", 16], ["p", 2]] as const) await assert.rejects(decryptVaultExport({ ...file, kdf: { ...file.kdf, [field]: value } }, passphrase), { code: "import_unsupported" });
  for (const [field, value] of [["iv", "AAAAAAAAAAAAAAAA"], ["tag", "AAAAAAAAAAAAAAAAAAAAAA"], ["name", "aes-128-gcm"]] as const) {
    await assert.rejects(decryptVaultExport({ ...file, cipher: { ...file.cipher, [field]: value } }, passphrase), field === "name" ? { code: "import_unsupported" } : { code: "import_unreadable" });
  }
});

test("hostile KDF parameters are rejected before deriving a key", async () => {
  const file = await encryptVaultExport(secrets, passphrase);
  for (const n of [1, 1 << 20]) await assert.rejects(decryptVaultExport({ ...file, kdf: { ...file.kdf, N: n } }, passphrase), { code: "import_unsupported" });
});

test("oversized files are refused", () => {
  assert.throws(() => validateVaultExportFileSize({ data: "x".repeat(4 * 1024 * 1024) }), { code: "import_too_large" });
});
