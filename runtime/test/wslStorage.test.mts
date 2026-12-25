import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_DISK_SPACE_LIMITS, readHostFreeBytes } from "../src/diskAdmission.ts";

const script = fileURLToPath(new URL("../wsl/floq-storage", import.meta.url));
const skip = process.platform !== "linux";
const GiB = 1024 ** 3;

// The home directory is a real disk; the temporary directory may be in memory, which the backend refuses.
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "floq-storage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, FLOQ_SHARD_ROOT: join(dir, "shards"), FLOQ_RUN_DIR: join(dir, "run") };
  const call = (...args: string[]) => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
    return { status: result.status, body: JSON.parse(result.stdout) as Record<string, any> };
  };
  return { dir, env, call };
}

test("storage: probe, format, start, status and stop", { skip }, (t) => {
  const { env, call } = setup(t);
  assert.deepEqual(call("probe"), { status: 0, body: { backend: "local", supported: true, reason: null } });
  assert.deepEqual(call("status").body, { backend: "local", mounted: false, totalBytes: null, freeBytes: null });
  const early = call("start");
  assert.equal(early.status, 1);
  assert.equal(early.body.error.code, "not-formatted");

  assert.deepEqual(call("format").body, { backend: "local", formatted: true, changed: true });
  assert.equal(statSync(env.FLOQ_SHARD_ROOT).mode & 0o777, 0o700);
  writeFileSync(join(env.FLOQ_SHARD_ROOT, "keep"), "data");
  writeFileSync(join(env.FLOQ_SHARD_ROOT, ".floq-write-test"), "preserve");
  assert.equal(call("format").body.changed, false);
  assert.equal(readFileSync(join(env.FLOQ_SHARD_ROOT, "keep"), "utf8"), "data");

  assert.deepEqual(call("start").body, { backend: "local", started: true });
  assert.equal(readFileSync(join(env.FLOQ_SHARD_ROOT, ".floq-write-test"), "utf8"), "preserve");
  const status = call("status").body;
  assert.ok(status.mounted && status.totalBytes >= status.freeBytes && status.freeBytes > 0);
  assert.deepEqual(call("stop"), { status: 0, body: { backend: "local", stopped: true } });
});

test("storage: check uses the tighter reading, with the runtime's thresholds", { skip }, (t) => {
  const { dir, env, call } = setup(t);
  assert.equal(call("check").status, 1, "not formatted");
  call("format");
  const file = join(env.FLOQ_RUN_DIR, "host-disk-space.json");
  const limits = DEFAULT_DISK_SPACE_LIMITS;
  const cases: [number, string][] = [
    [limits.criticalBytes - 1, "critical"], [limits.criticalBytes, "refuse"], [limits.refuseBytes - 1, "refuse"],
    [limits.refuseBytes, "warning"], [limits.warnBytes - 1, "warning"],
  ];
  for (const [free, level] of cases) {
    assert.deepEqual(call("host-space", String(free)).body, { backend: "local", recorded: true });
    assert.equal(readHostFreeBytes(file), free, "the runtime reads what the script writes");
    const check = call("check");
    assert.equal(check.body.level, level, String(free));
    assert.equal(check.body.hostFreeBytes, free);
    assert.equal(check.body.quota, "off");
    assert.equal(check.status, level === "warning" ? 0 : 1);
  }
  // A stale reading is ignored, so the level comes from the filesystem alone.
  writeFileSync(file, JSON.stringify({ freeBytes: 1, timestamp: Date.now() - 6 * 60_000 }));
  const stale = call("check").body;
  assert.equal(stale.hostFreeBytes, null);
  assert.ok(stale.freeBytes > 0 && existsSync(dir));
});

test("storage: bad input is a usage error and writes nothing", { skip }, (t) => {
  const { env, call } = setup(t);
  for (const args of [[], ["destroy"], ["probe", "x"], ["host-space"], ["host-space", "-1"], ["host-space", "1e9"], ["__proto__"]]) {
    const result = call(...args);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.body.error.code, "usage");
  }
  assert.equal(existsSync(env.FLOQ_RUN_DIR), false);
});
