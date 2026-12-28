// Static checks of the desktop root filesystem (runtime/wsl). Booting it needs Docker: .github/workflows/build-windows.yml.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\r/g, "");
const dockerfile = read("Dockerfile");
const runtimeUnit = read("wsl/units/floq-runtime.service");
const envFile = new Map(read("wsl/etc/runtime.env").split("\n").filter((l) => /^[A-Z]/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

function stage(name: string): string {
  const start = dockerfile.indexOf(` AS ${name}\n`);
  assert.ok(start > 0, "stage " + name);
  const end = dockerfile.indexOf("\nFROM ", start);
  return dockerfile.slice(start, end < 0 ? undefined : end);
}

/** Every KEY=value of the ENV instructions (the Dockerfile writes them as KEY=value pairs). */
function imageEnv(text: string): [string, string][] {
  const joined = text.replace(/\\\n\s*/g, " ");
  return [...joined.matchAll(/^ENV (.+)$/gm)].flatMap((m) =>
    [...m[1].matchAll(/([A-Z0-9_]+)=("[^"]*"|\S+)/g)].map((p): [string, string] => [p[1], p[2].replace(/^"|"$/g, "")]));
}

test("the env file repeats every ENV of the image", () => {
  const env = [...imageEnv(stage("runtime")), ...imageEnv(stage("wsl"))];
  assert.ok(env.length >= 8, "ENV parsing found " + env.length);
  for (const [name, value] of new Map(env)) assert.equal(envFile.get(name), value, name);
});

test("the runtime unit runs the image's start command", () => {
  assert.ok(runtimeUnit.includes("'./node_modules/.bin/prisma migrate deploy && exec node dist/index.js'"));
  assert.match(runtimeUnit, /^TasksMax=4096$/m);
});

test("the data location is set in one place", () => {
  assert.match(read("wsl/etc/data.env"), /^FLOQ_DATA_SOURCE=\/mnt\/wsl\/floq-data$/m);
  for (const file of ["wsl/floq-data", "wsl/etc/runtime.env", "wsl/etc/postgresql.conf", "wsl/units/floq-postgres.service", "Dockerfile"]) {
    assert.ok(!read(file).includes("/mnt/wsl/floq-data"), file);
  }
});

const linux = process.platform === "linux";
const secrets = fileURLToPath(new URL("../wsl/floq-secrets", import.meta.url));

// The loader asks `stat` for the filesystem type; a stub stands in for the tmpfs that test machines may not offer.
function load(input: string, filesystem = "tmpfs") {
  const root = mkdtempSync(join(tmpdir(), "floq-secrets-"));
  writeFileSync(join(root, "stat"), "#!/bin/sh\necho " + filesystem + "\n", { mode: 0o755 });
  const dir = join(root, "run");
  mkdirSync(dir);
  const result = spawnSync("sh", [secrets, "--no-start"], { input, encoding: "utf8", env: { ...process.env, PATH: root + ":" + process.env.PATH, FLOQ_RUN_DIR: dir } });
  return { root, dir, result };
}

test("secrets: stdin goes to root-only files in memory and is never echoed", { skip: !linux }, (t) => {
  const { root, dir, result } = load("BETTER_AUTH_SECRET=aaa+/=\r\nFLOQ_ENCRYPTION_KEY=bbb\r\nFLOQ_LOCAL_SECRET=ccc\r\nFLOQ_PORT=9000");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, "");
  assert.equal(readFileSync(join(dir, "env"), "utf8"), "BETTER_AUTH_SECRET=aaa+/=\nFLOQ_ENCRYPTION_KEY=bbb\nFLOQ_PORT=9000\nBETTER_AUTH_URL=http://127.0.0.1:9000\n");
  assert.equal(readFileSync(join(dir, "local-secret"), "utf8"), "ccc");
  for (const file of ["env", "local-secret"]) assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600, file);
});

test("secrets: the user's memory database is passed on, and nothing that could mean more", { skip: !linux }, (t) => {
  const keys = "BETTER_AUTH_SECRET=a\nFLOQ_ENCRYPTION_KEY=b\nFLOQ_REDIS_URL=";
  for (const url of ["redis://localhost:6379", "rediss://user:p%40s$s!*(1)@db.example.com:6380/0", "redis://:pw@[::1]:6379"]) {
    const { root, dir, result } = load(keys + url);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(readFileSync(join(dir, "env"), "utf8").endsWith(`\nFLOQ_REDIS_URL=${url}\n`), url);
  }
  for (const url of ["", "http://zzz", "redis://", "redis://zzz zzz", 'redis://"zzz', "redis://'zzz", "redis://zzz\\n"]) {
    const { root, dir, result } = load(keys + url);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    assert.notEqual(result.status, 0, url);
    assert.ok(!result.stderr.includes("zzz"), result.stderr);
    assert.equal(existsSync(join(dir, "env")), false);
  }
});

test("secrets: rejects bad input without writing or echoing it", { skip: !linux }, (t) => {
  for (const input of ["BETTER_AUTH_SECRET=zzz", "BETTER_AUTH_SECRET=zzz\nFLOQ_ENCRYPTION_KEY=$(id)", "BETTER_AUTH_SECRET=zzz\nFLOQ_ENCRYPTION_KEY=k\nNODE_OPTIONS=zzz", "zzz"]) {
    const { root, dir, result } = load(input);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    assert.notEqual(result.status, 0, input);
    assert.ok(!result.stderr.includes("zzz"), result.stderr);
    assert.equal(existsSync(join(dir, "env")), false);
  }
});

test("secrets: refuses a directory that is not in memory", { skip: !linux }, (t) => {
  const { root, dir, result } = load("BETTER_AUTH_SECRET=a\nFLOQ_ENCRYPTION_KEY=b", "ext2/ext3");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(dir, "env")), false);
});
