import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// An empty or cut-off index.ts compiles, passes every other test and exits 0: this is the one that starts it.
test("the engine really runs: without its settings it refuses to start and says which one is missing", () => {
  const { DATABASE_URL: _d, BETTER_AUTH_SECRET: _s, ...env } = process.env;
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url))], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout + run.stderr, /runtime\.start_refused.*BETTER_AUTH_SECRET is required/);
});
