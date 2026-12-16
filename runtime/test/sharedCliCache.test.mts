import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linkSharedCliCache } from "../src/sharedCliCache.js";

test("CLI cache linking is idempotent, migrates a real cache, and shares concurrent session setup", async () => {
  const root = mkdtempSync(join(tmpdir(), "floq-shared-cache-"));
  try {
    mkdirSync(join(root, ".floq/codex/a/cache"), { recursive: true });
    writeFileSync(join(root, ".floq/codex/a/cache/catalog.json"), "preserve");
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/catalog.json"), "utf8"), "preserve");
    assert.equal(realpathSync(join(root, ".floq/codex/a/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    linkSharedCliCache(root, ".floq/codex/a", ".floq/codex-shared");
    mkdirSync(join(root, ".floq/codex/b"), { recursive: true });
    mkdirSync(join(root, ".floq/codex/c"), { recursive: true });
    await Promise.all(["b", "c"].map((id) => new Promise<void>((resolve, reject) => setImmediate(() => {
      try { linkSharedCliCache(root, `.floq/codex/${id}`, ".floq/codex-shared"); resolve(); } catch (e) { reject(e); }
    }))));
    assert.equal(realpathSync(join(root, ".floq/codex/b/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    assert.equal(realpathSync(join(root, ".floq/codex/c/cache")), realpathSync(join(root, ".floq/codex-shared/cache")));
    writeFileSync(join(root, ".floq/codex/b/cache/writable"), "yes");
    assert.equal(readFileSync(join(root, ".floq/codex-shared/cache/writable"), "utf8"), "yes");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
