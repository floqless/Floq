import test from "node:test";
import assert from "node:assert/strict";

const {
  VAULT_EXPORT_FORMAT,
  VAULT_EXPORT_VERSION,
  VAULT_EXPORT_EXTENSION,
  VAULT_EXPORT_MAX_BYTES,
  VAULT_PASSPHRASE_MIN,
  VAULT_PASSPHRASE_MAX,
  VAULT_ERROR_MESSAGES,
  vaultTransferErrorMessage,
  getErrorCode,
  isVaultLockedError,
  validatePassphrase,
  validatePassphrasePair,
  isVaultFileExtension,
  validateImportFileMeta,
  parseVaultExportJson,
  formatByteSize,
  defaultExportSelection,
  defaultImportSelection,
  toggleSelection,
  setAllSelection,
  summarizePreview,
  resolveImportPlan,
  formatImportResultSummary,
} = await import("../src/lib/vault-transfer.ts");

function makeEnvelope(overrides = {}) {
  return {
    format: VAULT_EXPORT_FORMAT,
    version: VAULT_EXPORT_VERSION,
    createdAt: "2026-12-24T20:00:00.000Z",
    count: 2,
    kdf: { name: "scrypt", N: 131072, r: 8, p: 1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
    cipher: { name: "aes-256-gcm", iv: "AAAAAAAAAAAAAAAA", tag: "AAAAAAAAAAAAAAAAAAAAAA" },
    data: "AAAA",
    ...overrides,
  };
}

test("contract constants match specification", () => {
  assert.equal(VAULT_EXPORT_FORMAT, "floq-vault-export");
  assert.equal(VAULT_EXPORT_VERSION, 1);
  assert.equal(VAULT_EXPORT_EXTENSION, ".floqvault");
  assert.equal(VAULT_EXPORT_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(VAULT_PASSPHRASE_MIN, 12);
  assert.equal(VAULT_PASSPHRASE_MAX, 1024);
});

test("validatePassphrase enforces 12..1024 character bounds", () => {
  assert.ok(validatePassphrase(""));
  assert.ok(validatePassphrase("a".repeat(11)));
  assert.equal(validatePassphrase("a".repeat(12)), null);
  assert.equal(validatePassphrase("a".repeat(1024)), null);
  assert.ok(validatePassphrase("a".repeat(1025)));
});

test("validatePassphrasePair checks length and confirmation match", () => {
  assert.deepEqual(validatePassphrasePair("short", "short"), {
    passphraseError: "Passphrase must be at least 12 characters.",
    confirmError: null,
    valid: false,
  });

  const mismatch = validatePassphrasePair("correct-horse", "wrong-horse!");
  assert.equal(mismatch.passphraseError, null);
  assert.equal(mismatch.confirmError, "Passphrases do not match.");
  assert.equal(mismatch.valid, false);

  const missingConfirm = validatePassphrasePair("correct-horse", "");
  assert.equal(missingConfirm.passphraseError, null);
  assert.equal(missingConfirm.confirmError, null);
  assert.equal(missingConfirm.valid, false);

  const ok = validatePassphrasePair("correct-horse-battery", "correct-horse-battery");
  assert.equal(ok.passphraseError, null);
  assert.equal(ok.confirmError, null);
  assert.equal(ok.valid, true);
});

test("validateImportFileMeta checks extension, empty file, and 4 MB limit", () => {
  assert.equal(isVaultFileExtension("backup.floqvault"), true);
  assert.equal(isVaultFileExtension("backup.FLOQVAULT"), true);
  assert.equal(isVaultFileExtension("backup.json"), false);

  assert.equal(validateImportFileMeta({ name: "vault.floqvault", size: 128 }), null);
  assert.equal(validateImportFileMeta({ name: "vault.floqvault", size: VAULT_EXPORT_MAX_BYTES }), null);
  assert.ok(validateImportFileMeta({ name: "vault.json", size: 128 }));
  assert.ok(validateImportFileMeta({ name: "vault.floqvault", size: 0 }));
  assert.equal(
    validateImportFileMeta({ name: "vault.floqvault", size: VAULT_EXPORT_MAX_BYTES + 1 }),
    VAULT_ERROR_MESSAGES.import_too_large,
  );
});

test("parseVaultExportJson handles valid, malformed, and unsupported envelopes", () => {
  const valid = parseVaultExportJson(JSON.stringify(makeEnvelope()));
  assert.equal(valid.error, null);
  assert.equal(valid.file?.format, VAULT_EXPORT_FORMAT);
  assert.equal(valid.file?.count, 2);

  assert.equal(parseVaultExportJson("not-json").error, VAULT_ERROR_MESSAGES.import_unreadable);
  assert.equal(parseVaultExportJson("[]").error, VAULT_ERROR_MESSAGES.import_unreadable);
  assert.equal(parseVaultExportJson("null").error, VAULT_ERROR_MESSAGES.import_unreadable);

  assert.equal(
    parseVaultExportJson(JSON.stringify(makeEnvelope({ format: "other" }))).error,
    VAULT_ERROR_MESSAGES.import_unsupported,
  );
  assert.equal(
    parseVaultExportJson(JSON.stringify(makeEnvelope({ version: 2 }))).error,
    VAULT_ERROR_MESSAGES.import_unsupported,
  );

  assert.equal(
    parseVaultExportJson(JSON.stringify(makeEnvelope({ count: -1 }))).error,
    VAULT_ERROR_MESSAGES.import_unreadable,
  );
  assert.equal(
    parseVaultExportJson(JSON.stringify(makeEnvelope({ data: 123 }))).error,
    VAULT_ERROR_MESSAGES.import_unreadable,
  );
});

test("vaultTransferErrorMessage maps every contract error code and falls back otherwise", () => {
  for (const code of [
    "vault_locked",
    "invalid_passphrase",
    "import_unreadable",
    "import_unsupported",
    "import_too_large",
  ]) {
    assert.equal(vaultTransferErrorMessage(code, "fallback"), VAULT_ERROR_MESSAGES[code]);
  }
  assert.equal(vaultTransferErrorMessage("unknown_code", "fallback"), "fallback");
  assert.equal(vaultTransferErrorMessage(null, "fallback"), "fallback");
  assert.equal(vaultTransferErrorMessage(undefined, "fallback"), "fallback");

  assert.equal(getErrorCode({ code: "vault_locked" }), "vault_locked");
  assert.equal(getErrorCode(new Error("boom")), null);
  assert.equal(isVaultLockedError({ code: "vault_locked" }), true);
  assert.equal(isVaultLockedError({ code: "import_unreadable" }), false);
});

test("selection, preview summary, overwrite confirmation, and result formatting", () => {
  assert.deepEqual(defaultExportSelection([{ name: "A" }, { name: "B" }]), ["A", "B"]);
  assert.deepEqual(
    defaultImportSelection([
      { name: "NEW_KEY", status: "new" },
      { name: "OLD_KEY", status: "exists" },
      { name: "BAD_KEY", status: "invalid" },
    ]),
    ["NEW_KEY", "OLD_KEY"],
  );

  let selected = setAllSelection(["A", "B"], true);
  assert.deepEqual([...selected], ["A", "B"]);
  selected = toggleSelection(selected, "A");
  assert.deepEqual([...selected], ["B"]);
  selected = toggleSelection(selected, "A");
  assert.equal(selected.has("A"), true);
  selected = setAllSelection(["A", "B"], false);
  assert.equal(selected.size, 0);

  const items = [
    { name: "NEW_KEY", status: "new" },
    { name: "OLD_KEY", status: "exists" },
    { name: "OLD_KEY_2", status: "exists" },
    { name: "BAD_KEY", status: "invalid" },
  ];

  assert.deepEqual(summarizePreview(items), {
    total: 4,
    newCount: 1,
    existsCount: 2,
    invalidCount: 1,
  });

  const skipPlan = resolveImportPlan(items, new Set(["NEW_KEY", "OLD_KEY", "BAD_KEY"]), "skip");
  assert.deepEqual(skipPlan, {
    selectedNames: ["NEW_KEY", "OLD_KEY"],
    addCount: 1,
    replaceCount: 0,
    skipCount: 1,
    needsOverwriteConfirm: false,
  });

  const overwritePlan = resolveImportPlan(items, new Set(["NEW_KEY", "OLD_KEY", "OLD_KEY_2"]), "overwrite");
  assert.deepEqual(overwritePlan, {
    selectedNames: ["NEW_KEY", "OLD_KEY", "OLD_KEY_2"],
    addCount: 1,
    replaceCount: 2,
    skipCount: 0,
    needsOverwriteConfirm: true,
  });

  const overwriteNewOnly = resolveImportPlan(items, new Set(["NEW_KEY"]), "overwrite");
  assert.equal(overwriteNewOnly.needsOverwriteConfirm, false);

  assert.equal(formatImportResultSummary({ imported: ["A"], skipped: [] }), "1 secret imported.");
  assert.equal(formatImportResultSummary({ imported: ["A", "B"], skipped: ["C"] }), "2 secrets imported, 1 skipped.");
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(2048), "2.0 KB");
  assert.equal(formatByteSize(1024 * 1024), "1.00 MB");
});
