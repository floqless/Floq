import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linkSharedCliCache } from "../src/sharedCliCache.js";

test("CLI cache linking is idempotent, migrates a real cache, and shares concurrent session setup", async () => {
  const root = mkdtempSync(join(tmpdir(), "floq-shared-cache-"));
  try {
    mkdirSync(join(root, ".floq/codex/a/cache"), { recursive: true });
    writeFileSync(join(root, ".floq/codex/a/cache/catalog.json"), "preserve");
    mkdirSync(join(root, ".floq/codex/a/cache/remote_plugin_catalog"), { recursive: true });
    writeFileSync(join(root, ".floq/codex/a/cache/remote_plugin_catalog/catalog.json"), "shared catalog");
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/catalog.json"), "utf8"), "preserve");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/remote_plugin_catalog/catalog.json"), "utf8"), "shared catalog");
    assert.equal(realpathSync(join(root, ".floq/codex/a/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared");
    mkdirSync(join(root, ".floq/codex/b"), { recursive: true });
    mkdirSync(join(root, ".floq/codex/c"), { recursive: true });
    mkdirSync(join(root, ".floq/codex/b/cache/remote_plugin_catalog"), { recursive: true });
    writeFileSync(join(root, ".floq/codex/b/cache/remote_plugin_catalog/catalog.json"), "duplicate catalog");
    await Promise.all(["b", "c"].map((id) => new Promise<void>((resolve, reject) => setImmediate(() => {
      try { linkSharedCliCache(root, `.floq/codex/${id}`, ".floq/codex-shared"); resolve(); } catch (e) { reject(e); }
    }))));
    assert.equal(realpathSync(join(root, ".floq/codex/b/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    assert.equal(realpathSync(join(root, ".floq/codex/c/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/remote_plugin_catalog/catalog.json"), "utf8"), "shared catalog");
    writeFileSync(join(root, ".floq/codex/b/cache/writable"), "yes");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/writable"), "utf8"), "yes");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an active session's old private cache is left untouched until its next inactive start", () => {
  const root = mkdtempSync(join(tmpdir(), "floq-shared-cache-active-"));
  try {
    const cache = join(root, ".floq/codex/a/cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "remote_plugin_catalog"), "in use");
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared", { migrateExisting: false });
    assert.equal(readFileSync(join(cache, "remote_plugin_catalog"), "utf8"), "in use");
    assert.equal(lstatSync(cache).isSymbolicLink(), false);
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/remote_plugin_catalog"), "utf8"), "in use");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
