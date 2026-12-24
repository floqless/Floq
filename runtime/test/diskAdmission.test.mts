import assert from "node:assert/strict";
import { test } from "node:test";
import { assessDiskSpace, DEFAULT_DISK_SPACE_LIMITS } from "../dist/diskAdmission.js";
import { loadConfig } from "../dist/config.js";

test("disk admission warns before refusing new agents and reaches critical stop below the reserve", () => {
  assert.equal(assessDiskSpace(9 * 1024 ** 3).level, "warning");
  assert.equal(assessDiskSpace(4 * 1024 ** 3).level, "refuse");
  assert.equal(assessDiskSpace(1024 ** 3).level, "critical");
});

test("unknown disk readings do not block, and an optional host reading limits effective free space", () => {
  assert.equal(assessDiskSpace(null).level, "unknown");
  assert.equal(assessDiskSpace(12 * 1024 ** 3, 4 * 1024 ** 3).level, "refuse");
  assert.equal(assessDiskSpace(9 * 1024 ** 3, null).level, "warning");
});

test("disk space limits are configurable and keep the default reserve", () => {
  const env = {
    ...process.env,
    DATABASE_URL: "postgres://localhost/floq",
    BETTER_AUTH_SECRET: "a".repeat(32),
    BETTER_AUTH_URL: "http://localhost:8787",
    FLOQ_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("hex"),
  };
  const config = loadConfig({
    ...env,
    FLOQ_DISK_WARN_BYTES: String(8 * 1024 ** 3),
    FLOQ_DISK_REFUSE_BYTES: String(3 * 1024 ** 3),
    FLOQ_DISK_CRITICAL_BYTES: String(1024 ** 3),
    FLOQ_DISK_RESERVE_BYTES: String(512 * 1024 ** 2),
    FLOQ_HOST_FREE_BYTES: String(6 * 1024 ** 3),
  });
  assert.deepEqual(config.diskSpace, {
    warnBytes: 8 * 1024 ** 3,
    refuseBytes: 3 * 1024 ** 3,
    criticalBytes: 1024 ** 3,
    reserveBytes: 512 * 1024 ** 2,
    hostFreeBytes: 6 * 1024 ** 3,
  });
  assert.equal(DEFAULT_DISK_SPACE_LIMITS.reserveBytes, 1024 ** 3);
});

test("disk space threshold order is validated", () => {
  const env = {
    ...process.env,
    DATABASE_URL: "postgres://localhost/floq",
    BETTER_AUTH_SECRET: "a".repeat(32),
    BETTER_AUTH_URL: "http://localhost:8787",
    FLOQ_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("hex"),
  };
  assert.throws(() => loadConfig({ ...env, FLOQ_DISK_WARN_BYTES: "100", FLOQ_DISK_REFUSE_BYTES: "200" }), /FLOQ_DISK_WARN_BYTES/);
  assert.equal(loadConfig({ ...env, FLOQ_HOST_FREE_BYTES: "invalid" }).diskSpace.hostFreeBytes, null);
});
