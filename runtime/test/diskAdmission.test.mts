import assert from "node:assert/strict";
import { test } from "node:test";
import { assessDiskSpace, applyDiskSpaceHysteresis, DEFAULT_DISK_SPACE_LIMITS, readHostFreeBytes, type DiskSpaceLevel } from "../dist/diskAdmission.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../dist/config.js";

test("disk admission warns before refusing agents and marks critical space", () => {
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
    FLOQ_TMP_MAX_BYTES: "0",
  });
  assert.deepEqual(config.diskSpace, {
    warnBytes: 8 * 1024 ** 3,
    refuseBytes: 3 * 1024 ** 3,
    criticalBytes: 1024 ** 3,
    reserveBytes: 512 * 1024 ** 2,
  });
  assert.equal(config.tmpMaxBytes, 0, "zero disables size cleanup");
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
  assert.equal(loadConfig(env).tmpMaxBytes, 5 * 1024 ** 3);
});

test("host free-space telemetry is accepted only while its timestamp is fresh", () => {
  const dir = mkdtempSync(join(tmpdir(), "floq-host-free-"));
  const path = join(dir, "host-disk-space.json");
  try {
    writeFileSync(path, JSON.stringify({ freeBytes: 6_000, timestamp: 100_000 }));
    assert.equal(readHostFreeBytes(path, 100_000 + 5 * 60_000), 6_000);
    assert.equal(readHostFreeBytes(path, 100_001 + 5 * 60_000), null);
    writeFileSync(path, JSON.stringify({ freeBytes: 6_000, timestamp: 200_000 }));
    assert.equal(readHostFreeBytes(path, 100_000), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("recovery waits until free space is one GiB above the previous level threshold", () => {
  const { refuseBytes, criticalBytes } = DEFAULT_DISK_SPACE_LIMITS;
  assert.equal(applyDiskSpaceHysteresis("critical", assessDiskSpace(null), DEFAULT_DISK_SPACE_LIMITS).level, "unknown", "unknown measurements remain fail-open");
  assert.equal(applyDiskSpaceHysteresis("critical", assessDiskSpace(criticalBytes + 1), DEFAULT_DISK_SPACE_LIMITS).level, "critical");
  assert.equal(applyDiskSpaceHysteresis("critical", assessDiskSpace(criticalBytes + 1024 ** 3), DEFAULT_DISK_SPACE_LIMITS).level, "refuse");
  assert.equal(applyDiskSpaceHysteresis("refuse", assessDiskSpace(refuseBytes + 1), DEFAULT_DISK_SPACE_LIMITS).level, "refuse");
  assert.equal(applyDiskSpaceHysteresis("refuse", assessDiskSpace(refuseBytes + 1024 ** 3), DEFAULT_DISK_SPACE_LIMITS).level, "warning");
});

test("disk hysteresis escalates immediately and recovers one threshold at a time", () => {
  const GiB = 1024 ** 3;
  const sequence: Array<[number, string]> = [
    [30, "ok"], [9, "warning"], [4, "refuse"], [1.5, "critical"], [0.5, "critical"],
    [2.5, "critical"], [3.5, "refuse"], [5.5, "refuse"], [6.5, "warning"], [10.5, "warning"], [11.5, "ok"],
  ];
  let previous: DiskSpaceLevel = "unknown";
  for (const [freeGiB, expected] of sequence) {
    const result = applyDiskSpaceHysteresis(previous, assessDiskSpace(freeGiB * GiB), DEFAULT_DISK_SPACE_LIMITS);
    assert.equal(result.level, expected, `${freeGiB} GiB after ${previous}`);
    previous = result.level;
  }
});
