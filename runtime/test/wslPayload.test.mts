import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

// floq-payload against a real PostgreSQL: a stub systemctl "starts" the version the link points to, which applies that
// version's migration and then answers the health check (or not).
const script = fileURLToPath(new URL("../wsl/floq-payload", import.meta.url));
// FLOQ_TEST_PG_BIN points at an unpacked server where none is installed.
const pgBin = [process.env.FLOQ_TEST_PG_BIN ?? "", ...["17", "16", "15"].map((v) => "/usr/lib/postgresql/" + v + "/bin")].find((dir) => dir && existsSync(join(dir, "initdb")));
const skip = process.platform !== "linux" || !pgBin ? "needs Linux and a local PostgreSQL installation" : false;

let server = "";
let healthy = () => false;

before(async () => {
  if (skip) return;
  server = mkdtempSync(join(tmpdir(), "fp-pg-"));
  const run = (tool: string, ...args: string[]) => {
    const result = spawnSync(join(pgBin!, tool), args, { stdio: "ignore" });
    assert.equal(result.status, 0, tool);
  };
  run("initdb", "-D", join(server, "data"), "--auth=trust", "-U", userInfo().username);
  run("pg_ctl", "-D", join(server, "data"), "-w", "-l", join(server, "log"), "-o", "-k " + server + " -c listen_addresses= -c fsync=off", "start");
});
after(() => {
  if (!server) return;
  spawnSync(join(pgBin!, "pg_ctl"), ["-D", join(server, "data"), "-m", "immediate", "stop"], { stdio: "ignore" });
  rmSync(server, { recursive: true, force: true });
});

function allocatePort(): number {
  const out = spawnSync(process.execPath, ["-e", 'const n=require("net"),s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  return Number(out.stdout.trim());
}

const stub = `#!/bin/sh
case $1 in
  is-active) cat "$STUB/state" 2>/dev/null || echo inactive ;;
  show)
    state=$(cat "$STUB/state" 2>/dev/null || echo inactive)
    pid=$(cat "$STUB/pid" 2>/dev/null || echo 0)
    printf 'ActiveState=%s\\nMainPID=%s\\nControlGroup=\\n' "$state" "$pid" ;;
  stop)
    if [ -f "$STUB/pid" ]; then kill "$(cat "$STUB/pid")" 2>/dev/null || true; sleep 0.05; rm -f "$STUB/pid"; fi
    echo inactive >"$STUB/state"
    rm -f "$STUB/healthy" ;;
  start)
    # Match systemd: starting an already-active unit is a no-op and does not re-run ExecStartPre.
    if [ "$(cat "$STUB/state" 2>/dev/null || echo inactive)" = "active" ]; then exit 0; fi
    node "$FLOQ_PAYLOAD_SCRIPT" recover --boot >/dev/null || exit 1
    target=$(readlink -f "$FLOQ_APP_ROOT/current") || exit 1
    echo "start $(readlink "$FLOQ_APP_ROOT/current")" >>"$STUB/log"
    port=$(sed -n 's/^FLOQ_PORT=//p' "$FLOQ_RUN_DIR/env" | head -n1)
    if [ -z "$port" ]; then port=8787; fi
    cd "$target" || exit 1
    if [ -f migration.sql ]; then psql -h "$FLOQ_PG_HOST" -d "$FLOQ_DB_NAME" -v ON_ERROR_STOP=1 -qf migration.sql >/dev/null 2>&1; fi
    if [ -f broken ]; then rm -f "$STUB/healthy"; else : >"$STUB/healthy"; fi
    (cd "$target" && exec node -e 'const http=require("http"),fs=require("fs");http.createServer((q,r)=>{r.statusCode=fs.existsSync(process.argv[1])?200:503;r.end()}).listen(Number(process.argv[2]),"127.0.0.1")' "$STUB/healthy" "$port") </dev/null >/dev/null 2>&1 &
    echo $! >"$STUB/pid"
    # As systemd reports it: the unit is "activating" until its ExecStartPost has ended.
    echo activating >"$STUB/state"
    node "$FLOQ_PAYLOAD_SCRIPT" recover --confirm --health-timeout 3 >/dev/null; confirmed=$?
    echo active >"$STUB/state"
    [ "$confirmed" = 0 ] || exit 1 ;;
  *) : ;;
esac
`;

let databases = 0;
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "fp-"));
  const db = "floq_" + ++databases;
  const dirs = { app: join(root, "app"), base: join(root, "base"), run: join(root, "run"), backups: join(root, "backups"), stub: join(root, "stub") };
  t.after(() => {
    try {
      const pid = Number(readFileSync(join(dirs.stub, "pid"), "utf8").trim());
      if (pid) process.kill(pid, "SIGKILL");
    } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  for (const dir of Object.values(dirs)) if (dir !== dirs.backups) mkdirSync(dir);
  const port = allocatePort();
  mkdirSync(join(dirs.base, "node_modules"));
  writeFileSync(join(dirs.base, "package.json"), JSON.stringify({ version: "1.0.0", dependencies: { a: "1" } }));
  symlinkSync(dirs.base, join(dirs.app, "current"));
  writeFileSync(join(dirs.run, "env"), "BETTER_AUTH_SECRET=x\nFLOQ_PORT=" + port + "\n");
  writeFileSync(join(dirs.stub, "systemctl"), stub, { mode: 0o755 });
  writeFileSync(join(dirs.stub, "state"), "active\n");
  healthy = () => existsSync(join(dirs.stub, "healthy"));
  const env = {
    ...process.env, PATH: dirs.stub + ":" + pgBin + ":" + process.env.PATH, STUB: dirs.stub, FLOQ_PAYLOAD_SCRIPT: script,
    FLOQ_APP_ROOT: dirs.app, FLOQ_BASE_APP: dirs.base, FLOQ_RUN_DIR: dirs.run, FLOQ_BACKUP_DIR: dirs.backups,
    FLOQ_DB_NAME: db, FLOQ_DB_OWNER: userInfo().username, FLOQ_PG_HOST: server, FLOQ_PG_BIN: pgBin!, FLOQ_PG_RUNAS: "",
  };
  const psql = (database: string, statement: string) => {
    const result = spawnSync(join(pgBin!, "psql"), ["-h", server, "-d", database, "-v", "ON_ERROR_STOP=1", "-tAqc", statement], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  psql("postgres", "CREATE DATABASE " + db);
  psql(db, "CREATE TABLE notes (id int primary key, body text); INSERT INTO notes SELECT i, md5(i::text) FROM generate_series(1, 500) i");

  /** Schema and contents: what a rollback must give back unchanged. */
  const snapshot = () => psql(db, "SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name = 'notes'")
    + " " + psql(db, "SELECT count(*) || ':' || md5(string_agg(id || body, '' ORDER BY id)) FROM notes");

  function payload(version: string, options: { broken?: boolean; migration?: string; dependencies?: object; extra?: (tree: string) => void; random?: number } = {}) {
    const tree = mkdtempSync(join(root, "tree-"));
    mkdirSync(join(tree, "dist"));
    mkdirSync(join(tree, "prisma"));
    writeFileSync(join(tree, "manifest.json"), JSON.stringify({ format: 1, version }));
    writeFileSync(join(tree, "package.json"), JSON.stringify({ version, dependencies: options.dependencies ?? { a: "1" } }));
    for (const file of ["dist/index.js", "prisma.config.ts", "prisma/schema.prisma"]) writeFileSync(join(tree, file), "");
    // The migration a new version would run: it changes the schema and destroys data the old one needs.
    writeFileSync(join(tree, "migration.sql"), options.migration ?? "ALTER TABLE notes ADD COLUMN added_" + version.replace(/\W/g, "_") + " int; DELETE FROM notes WHERE id > 10;");
    if (options.broken) writeFileSync(join(tree, "broken"), "");
    if (options.random) writeFileSync(join(tree, "dist/blob"), Buffer.from(Array.from({ length: options.random }, () => Math.random() * 256)));
    options.extra?.(tree);
    const file = tree + ".tar.gz";
    assert.equal(spawnSync("tar", ["-czf", file, "-C", tree, "."]).status, 0);
    const bytes = readFileSync(file);
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  function call(args: string[], options: { input?: Buffer; env?: Record<string, string>; shell?: string } = {}) {
    const command = options.shell ? ["sh", "-c", options.shell + "; exec \"$0\" \"$@\"", process.execPath, script, ...args] : [process.execPath, script, ...args];
    return new Promise<{ status: number | null; body: any; stderr: string }>((resolve) => {
      const child = spawn(command[0], command.slice(1), { env: { ...env, ...options.env } });
      let out = "", err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.stdin.on("error", () => {});
      child.stdin.end(options.input ?? "");
      child.on("close", (status) => resolve({ status, body: out.trim() ? JSON.parse(out.trim().split("\n").at(-1)!) : null, stderr: err }));
    });
  }
  const apply = (p: { bytes: Buffer; sha256: string }, options: { env?: Record<string, string>; shell?: string } = {}) =>
    call(["apply", "--sha256", p.sha256, "--health-timeout", "3"], { input: p.bytes, ...options });
  const current = () => readlinkSync(join(dirs.app, "current"));
  const journal = () => existsSync(join(dirs.app, "journal.json"));
  const backups = () => (existsSync(dirs.backups) ? readdirSync(dirs.backups).filter((n) => n.endsWith(".dump")).sort() : []);
  const running = () => readFileSync(join(dirs.stub, "state"), "utf8").trim() === "active";
  return { root, dirs, env, db, port, psql, snapshot, payload, call, apply, current, journal, backups, running };
}

test("payload: a healthy update migrates, switches and keeps the previous version and copy", { skip }, async (t) => {
  const s = setup(t);
  const first = await s.apply(s.payload("1.1.0"));
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.body.current.version, "1.1.0");
  assert.equal(first.body.previous.version, "1.0.0");
  assert.match(s.current(), /^1\.1\.0-[0-9a-f]{8}-[0-9a-f]{8}$/);
  assert.match(s.snapshot(), /^added_1_1_0,body,id 10:/);
  assert.equal(readlinkSync(join(s.dirs.app, s.current(), "node_modules")), join(s.dirs.base, "node_modules"));
  assert.deepEqual(s.backups(), [first.body.backup]);
  assert.ok(s.running() && !s.journal());

  const again = await s.apply(s.payload("1.1.0"));
  assert.deepEqual([again.status, again.body.changed], [0, false]);

  for (const version of ["1.2.0", "1.3.0"]) assert.equal((await s.apply(s.payload(version))).status, 0);
  const entries = readdirSync(s.dirs.app).sort();
  assert.equal(entries.length, 4, "only the current and previous version stay: " + entries.join(","));
  assert.ok(entries.some((e) => e.startsWith("1.2.0-")) && entries.some((e) => e.startsWith("1.3.0-")));
  assert.ok(entries.includes("current") && entries.includes("state.json"));
  assert.equal(s.backups().length, 2);
  const status = await s.call(["status"]);
  assert.deepEqual([status.body.current.version, status.body.previous.version, status.body.pending], ["1.3.0", "1.2.0", null]);
});

test("payload: a version that does not become healthy is rolled back with its database", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  const result = await s.apply(s.payload("2.0.0", { broken: true }));
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.body.error.code, "rolled-back");
  assert.equal(s.current(), s.dirs.base);
  assert.equal(s.snapshot(), before);
  assert.ok(s.running() && healthy() && !s.journal());
  assert.equal(existsSync(join(s.dirs.app, "2.0.0")), false);
  assert.equal(s.backups().length, 1, "the copy is kept");
});

test("payload: a payload that is not the expected, safe, compatible one changes nothing", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  const good = s.payload("1.1.0");
  const cases: [string, { bytes: Buffer; sha256: string }][] = [
    ["hash-mismatch", { bytes: good.bytes, sha256: "0".repeat(64) }],
    ["hash-mismatch", { bytes: good.bytes.subarray(0, 100), sha256: good.sha256 }],
    ["needs-base", s.payload("1.1.0", { dependencies: { a: "2" } })],
    ["bad-payload", s.payload("../x")],
    ["bad-payload", s.payload("current")],
    ["unsafe-archive", s.payload("1.1.0", { extra: (tree) => symlinkSync("/etc", join(tree, "dist/link")) })],
  ];
  for (const [code, payload] of cases) {
    const result = await s.apply(payload);
    assert.deepEqual([result.status, result.body.error.code], [5, code], result.stderr);
  }
  assert.equal(s.current(), s.dirs.base);
  assert.equal(s.snapshot(), before);
  assert.deepEqual([readdirSync(s.dirs.app), s.backups(), s.running()], [["current"], [], true]);
});

// Every named step of an update, in order, and what recovery owes the user after dying there.
const updateSteps: [string, "old" | "new"][] = [
  ["payload-write", "old"], ["verified", "old"], ["extract", "old"], ["installed", "old"], ["prepared", "old"], ["stopped", "old"],
  ["backup-write", "old"], ["backed-up", "old"], ["marked", "old"], ["switched", "old"], ["healthy", "old"],
  ["committed", "new"], ["committed-state", "new"],
];

test("payload: killed at every step, recovery ends in one whole version", { skip }, async (t) => {
  for (const [point, outcome] of updateSteps) {
    for (const boot of [false, true]) {
      const s = setup(t);
      const before = s.snapshot();
      const killed = await s.apply(s.payload("1.1.0"), { env: { FLOQ_PAYLOAD_DIE_AT: point } });
      const label = point + (boot ? " (boot)" : "");
      assert.equal(killed.status, 137, label + " " + killed.stderr);
      const recovered = await s.call(["recover", ...(boot ? ["--boot"] : ["--health-timeout", "3"])]);
      assert.equal(recovered.status, 0, label + " " + recovered.stderr);
      if (outcome === "old") {
        assert.equal(s.current(), s.dirs.base, label);
        assert.equal(s.snapshot(), before, label);
        if (boot && s.journal()) {
          // Boot recovery keeps phase=restored until startup readiness is confirmed by recover --confirm.
          assert.equal((await s.call(["status"])).body.pending?.phase, "restored", label);
          assert.equal(spawnSync(join(s.dirs.stub, "systemctl"), ["stop", "floq-runtime.service"], { env: s.env }).status, 0, label);
          assert.equal(spawnSync(join(s.dirs.stub, "systemctl"), ["start", "floq-runtime.service"], { env: s.env }).status, 0, label);
        }
      } else {
        assert.match(s.current(), /^1\.1\.0-[0-9a-f]{8}-[0-9a-f]{8}$/, label);
        assert.match(s.snapshot(), /^added_1_1_0,body,id 10:/, label);
      }
      assert.equal(s.journal(), false, label);
      assert.equal(existsSync(join(s.dirs.app, ".staging")), false, label);
      // The interrupted update can simply be tried again.
      const retry = await s.apply(s.payload("1.2.0"));
      assert.equal(retry.status, 0, label + " " + retry.stderr);
    }
  }
});

test("payload: killed at every step of a rollback, recovery finishes it", { skip }, async (t) => {
  for (const point of ["undo-start", "restore-dropped", "restore-load", "undo-restored", "undo-linked"]) {
    const s = setup(t);
    const before = s.snapshot();
    const killed = await s.apply(s.payload("2.0.0", { broken: true }), { env: { FLOQ_PAYLOAD_DIE_AT: point } });
    assert.equal(killed.status, 137, point + " " + killed.stderr);
    const recovered = await s.call(["recover", "--health-timeout", "3"]);
    assert.equal(recovered.status, 0, point + " " + recovered.stderr);
    assert.equal(recovered.body.recovered, "rolled-back", point);
    assert.equal(s.current(), s.dirs.base, point);
    assert.equal(s.snapshot(), before, point);
    assert.ok(!s.journal() && healthy(), point);
  }
});

test("payload: a full disk at any step leaves the previous version running", { skip }, async (t) => {
  for (const [point, outcome] of updateSteps) {
    const s = setup(t);
    const before = s.snapshot();
    const result = await s.apply(s.payload("1.1.0"), { env: { FLOQ_PAYLOAD_FAIL_AT: point } });
    if (outcome === "new") {
      // Already committed: the update stands, and what was not tidied up is finished later.
      assert.equal(result.status, point === "committed" ? 0 : 0, point + " " + result.stderr);
      assert.match(s.current(), /^1\.1\.0-[0-9a-f]{8}-[0-9a-f]{8}$/, point);
      assert.equal((await s.call(["recover"])).status, 0, point);
    } else {
      assert.ok(result.status === 1 || result.status === 3, point + " " + result.status + " " + result.stderr);
      assert.equal(s.current(), s.dirs.base, point);
      assert.equal(s.snapshot(), before, point);
      assert.ok(s.running(), point);
    }
    assert.equal(s.journal(), false, point);
  }
});

test("payload: a real write failure (file size limit) changes nothing", { skip }, async (t) => {
  // 8 blocks of 512 or 1024 bytes: the archive copy fails; 24: the archive fits and the database copy fails.
  for (const [blocks, random] of [[8, 60_000], [24, 0]]) {
    const s = setup(t);
    const before = s.snapshot();
    const result = await s.apply(s.payload("1.1.0", { random }), { shell: "trap '' XFSZ; ulimit -f " + blocks });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(s.current(), s.dirs.base);
    assert.equal(s.snapshot(), before);
    assert.ok(s.running() && !s.journal(), result.stderr);
    assert.deepEqual(s.backups(), []);
  }
});

test("payload: a failed rollback keeps the journal and the copy, and stops the runtime", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  const result = await s.apply(s.payload("2.0.0", { broken: true }), { env: { FLOQ_PAYLOAD_FAIL_AT: "restore-load" } });
  assert.deepEqual([result.status, result.body.error.code], [4, "rollback-incomplete"], result.stderr);
  assert.ok(s.journal() && !s.running());
  assert.equal(s.backups().length, 1);
  assert.equal((await s.call(["backup"])).body.error.code, "pending");
  assert.equal((await s.call(["recover", "--boot"])).status, 0);
  assert.equal(s.snapshot(), before);
  assert.equal(s.current(), s.dirs.base);
});

test("payload: a damaged copy is never used to replace the database", { skip }, async (t) => {
  const s = setup(t);
  assert.equal((await s.apply(s.payload("2.0.0"), { env: { FLOQ_PAYLOAD_DIE_AT: "healthy" } })).status, 137);
  const migrated = s.snapshot();
  writeFileSync(join(s.dirs.backups, s.backups()[0]), "garbage");
  const result = await s.call(["recover", "--boot"]);
  assert.deepEqual([result.status, result.body.error.code], [4, "backup-damaged"], result.stderr);
  assert.equal(s.snapshot(), migrated);
  assert.ok(s.journal());
});

test("payload: backup and restore for a base change, only with the runtime stopped", { skip }, async (t) => {
  const s = setup(t);
  assert.equal((await s.call(["backup"])).body.error.code, "runtime-running");
  writeFileSync(join(s.dirs.stub, "state"), "inactive\n");
  const before = s.snapshot();
  const taken = await s.call(["backup"]);
  assert.equal(taken.status, 0, taken.stderr);
  s.psql(s.db, "DELETE FROM notes");
  const restored = await s.call(["restore", taken.body.backup.name]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(s.snapshot(), before);
  assert.equal((await s.call(["restore", "../x.dump"])).status, 2);
  assert.equal((await s.call(["restore", "none.dump"])).body.error.code, "no-backup");
});

test("payload: one update at a time, and only the lock holder's authorized start may proceed", { skip }, async (t) => {
  const s = setup(t);
  const holder = spawn("flock", [join(s.dirs.run, "payload.lock"), "sh", "-c", "echo held; sleep 30"], { detached: true });
  t.after(() => process.kill(-holder.pid!, "SIGKILL"));
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  assert.equal((await s.apply(s.payload("1.1.0"))).status, 6);
  // Unrelated locker with no start-auth is rejected.
  assert.equal((await s.call(["recover", "--boot"])).status, 6);
  const journal = (phase: string, pid: number, to = "9") => writeFileSync(join(s.dirs.app, "journal.json"), JSON.stringify({ from: s.dirs.base, to, phase, pid }));
  const auth = (pid: number, target: string) => writeFileSync(join(s.dirs.run, "start-auth.json"), JSON.stringify({ pid, token: "tok", target, issuedAt: Date.now() }));
  // prepared (even with auth) is rejected while the lock is held.
  journal("prepared", process.pid);
  auth(process.pid, s.dirs.base);
  assert.equal((await s.call(["recover", "--boot"])).status, 6);
  rmSync(join(s.dirs.run, "start-auth.json"), { force: true });
  // restoring is rejected.
  journal("restoring", process.pid);
  assert.equal((await s.call(["recover", "--boot"])).status, 6);
  // switched with wrong target or dead pid is rejected.
  journal("switched", 2 ** 22 + 1, "new");
  auth(2 ** 22 + 1, join(s.dirs.app, "new"));
  assert.equal((await s.call(["recover", "--boot"])).status, 6);
  // switched with matching current link, live pid, and auth is allowed ONCE.
  mkdirSync(join(s.dirs.app, "new"));
  rmSync(join(s.dirs.app, "current"));
  symlinkSync("new", join(s.dirs.app, "current"));
  journal("switched", process.pid, "new");
  auth(process.pid, join(s.dirs.app, "new"));
  assert.equal((await s.call(["recover", "--boot"])).body.recovered, "in-progress");
  // Single-use: a second start without a fresh token is rejected.
  assert.equal((await s.call(["recover", "--boot"])).status, 6);
});

test("payload: a .tmp version suffix survives sweep as current and previous", { skip }, async (t) => {
  const s = setup(t);
  const first = await s.apply(s.payload("1.2.3+build.tmp"));
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.body.current.version, "1.2.3+build.tmp");
  assert.equal((await s.call(["recover"])).status, 0);
  assert.equal((await s.call(["status"])).body.current.version, "1.2.3+build.tmp");
  const second = await s.apply(s.payload("1.3.0"));
  assert.equal(second.status, 0, second.stderr);
  assert.equal((await s.call(["status"])).body.previous.version, "1.2.3+build.tmp");
});

test("payload: re-applying a version matching state.previous does not clobber the retained tree", { skip }, async (t) => {
  const s = setup(t);
  assert.equal((await s.apply(s.payload("1.1.0"))).status, 0);
  const prevA = s.current();
  assert.equal((await s.apply(s.payload("1.2.0"))).status, 0);
  // A failing candidate carrying version 1.1.0 must leave prevA intact and untouched.
  const failed = await s.apply(s.payload("1.1.0", { broken: true }));
  assert.equal(failed.status, 3, failed.stderr);
  const status = await s.call(["status"]);
  assert.equal(status.body.previous.path, join(s.dirs.app, prevA));
  assert.equal(existsSync(join(s.dirs.app, prevA)), true);
});

test("payload: state.backup stays pinned across failed updates", { skip }, async (t) => {
  const s = setup(t);
  const ab = await s.apply(s.payload("1.1.0"));
  assert.equal(ab.status, 0, ab.stderr);
  const stateBackup = ab.body.backup;
  assert.equal((await s.apply(s.payload("2.0.0", { broken: true }))).status, 3);
  assert.equal((await s.apply(s.payload("2.0.1", { broken: true }))).status, 3);
  assert.ok(s.backups().includes(stateBackup), "state.backup must remain pinned: " + s.backups().join(","));
  assert.equal(s.backups().length, 3);
});

test("payload: a killed online rollback before restart retains journal phase restored", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  const killed = await s.apply(s.payload("2.0.0", { broken: true }), { env: { FLOQ_PAYLOAD_DIE_AT: "undo-linked" } });
  assert.equal(killed.status, 137, killed.stderr);
  const pending = (await s.call(["status"])).body.pending;
  assert.equal(pending?.phase, "restored");
  const recovered = await s.call(["recover", "--health-timeout", "3"]);
  assert.deepEqual([recovered.status, recovered.body.recovered], [0, "rolled-back"]);
  assert.equal(s.snapshot(), before);
  assert.ok(s.running() && !s.journal());
});

test("payload: a no-op systemctl start and a mismatched health responder are rejected", { skip }, async (t) => {
  // 1. No-op start (unconsumed start-auth.json) is rejected and rolls back.
  {
    const s = setup(t);
    const before = s.snapshot();
    const noopStub = `#!/bin/sh
case $1 in
  is-active) echo active ;;
  show) printf 'ActiveState=active\\nMainPID=%s\\nControlGroup=\\n' "$$" ;;
  stop) exit 0 ;;
  start) exit 0 ;;
  *) : ;;
esac
`;
    writeFileSync(join(s.dirs.stub, "systemctl"), noopStub, { mode: 0o755 });
    const result = await s.apply(s.payload("2.0.0"));
    assert.notEqual(result.status, 0, "apply must fail when runtime did not stop/restart");
    assert.equal(s.current(), s.dirs.base);
    assert.equal(s.snapshot(), before);
  }
  // 2. Fresh unit starts (consuming start-auth), but a different standalone process answers 200 OK on the port.
  {
    const s = setup(t);
    const before = s.snapshot();
    const rogue = createServer((_req, res) => { res.statusCode = 200; res.end(); });
    await new Promise<void>((resolve) => rogue.listen(s.port, "127.0.0.1", resolve));
    t.after(() => rogue.close());
    const mismatchStub = `#!/bin/sh
case $1 in
  is-active) cat "$STUB/state" 2>/dev/null || echo inactive ;;
  show)
    state=$(cat "$STUB/state" 2>/dev/null || echo inactive)
    pid=$(cat "$STUB/pid" 2>/dev/null || echo 0)
    printf 'ActiveState=%s\\nMainPID=%s\\nControlGroup=\\n' "$state" "$pid" ;;
  stop)
    if [ -f "$STUB/pid" ]; then kill "$(cat "$STUB/pid")" 2>/dev/null || true; rm -f "$STUB/pid"; fi
    echo inactive >"$STUB/state" ;;
  start)
    node "$FLOQ_PAYLOAD_SCRIPT" recover --boot >/dev/null || exit 1
    target=$(readlink -f "$FLOQ_APP_ROOT/current") || exit 1
    (cd "$target" && exec sleep 300) </dev/null >/dev/null 2>&1 &
    echo $! >"$STUB/pid"
    echo active >"$STUB/state" ;;
  *) : ;;
esac
`;
    writeFileSync(join(s.dirs.stub, "systemctl"), mismatchStub, { mode: 0o755 });
    const result = await s.apply(s.payload("2.0.0"));
    assert.equal(result.status, 4, result.stderr);
    assert.equal(result.body.error.code, "rollback-incomplete");
    assert.match(result.body.error.message, /not served by the unit process/);
    assert.equal(s.current(), s.dirs.base);
    assert.equal(s.snapshot(), before);
    assert.ok(s.journal());
  }
});

test("payload: boot recovery keeps phase=restored until confirm verifies readiness, and online recovery checks stopped", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  assert.equal((await s.apply(s.payload("2.0.0", { broken: true }), { env: { FLOQ_PAYLOAD_DIE_AT: "undo-linked" } })).status, 137);
  const boot = await s.call(["recover", "--boot"]);
  assert.deepEqual([boot.status, boot.body.recovered], [0, "rolled-back"]);
  assert.equal((await s.call(["status"])).body.pending?.phase, "restored");
  // Confirm before unit is running fails and preserves the journal.
  assert.notEqual((await s.call(["recover", "--confirm", "--health-timeout", "1"])).status, 0);
  assert.equal((await s.call(["status"])).body.pending?.phase, "restored");
  // Start the unit: ExecStartPre allows the boot and ExecStartPost (--confirm) verifies health and clears the journal.
  writeFileSync(join(s.dirs.stub, "state"), "inactive\n");
  assert.equal(spawnSync(join(s.dirs.stub, "systemctl"), ["start", "floq-runtime.service"], { env: s.env }).status, 0);
  assert.equal(s.journal(), false);
  assert.equal(s.snapshot(), before);

  // Online recovery refuses destructive undo if stop leaves the runtime active.
  assert.equal((await s.apply(s.payload("2.0.1"), { env: { FLOQ_PAYLOAD_DIE_AT: "switched" } })).status, 137);
  writeFileSync(join(s.dirs.stub, "systemctl"), `#!/bin/sh
case $1 in
  is-active) echo active ;;
  show) printf 'ActiveState=active\\nMainPID=1\\nControlGroup=\\n' ;;
  stop) exit 0 ;;
  *) : ;;
esac
`, { mode: 0o755 });
  const refused = await s.call(["recover", "--health-timeout", "1"]);
  assert.notEqual(refused.status, 0);
  assert.ok(s.journal());
});

test("payload: takeBackup never overwrites an existing snapshot", { skip }, async (t) => {
  const s = setup(t);
  writeFileSync(join(s.dirs.stub, "state"), "inactive\n");
  const first = await s.call(["backup"], { env: { FLOQ_BACKUP_ID: "sameid" } });
  const second = await s.call(["backup"], { env: { FLOQ_BACKUP_ID: "sameid" } });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.notEqual(first.body.backup.name, second.body.backup.name);
  assert.equal(s.backups().length, 2);
});

/** The real tools, except that loading a copy into the database fails. */
function brokenRestore(root: string) {
  const bin = join(root, "pgbin");
  mkdirSync(bin);
  for (const tool of ["psql", "pg_dump"]) symlinkSync(join(pgBin!, tool), join(bin, tool));
  writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\ncase \"$*\" in *--exit-on-error*) echo boom >&2; exit 1 ;; esac\nexec " + join(pgBin!, "pg_restore") + " \"$@\"\n", { mode: 0o755 });
  return { FLOQ_PG_BIN: bin };
}

/** A copy of the database as it is now, then the runtime stopped and the database changed. */
async function copied(s: ReturnType<typeof setup>) {
  writeFileSync(join(s.dirs.stub, "state"), "inactive\n");
  const before = s.snapshot();
  const name: string = (await s.call(["backup"])).body.backup.name;
  s.psql(s.db, "DELETE FROM notes WHERE id > 1");
  return { before, name };
}

test("payload: a manual restore that is killed or fails blocks the runtime until it is finished", { skip }, async (t) => {
  for (const interruption of ["restore-marked", "restore-dropped", "restore-load", "pg_restore"]) {
    const s = setup(t);
    const { before, name } = await copied(s);
    const failing = interruption === "pg_restore" ? brokenRestore(s.root) : undefined;
    const result = await s.call(["restore", name], { env: failing ?? { FLOQ_PAYLOAD_DIE_AT: interruption } });
    assert.equal(result.status, failing ? 4 : 137, interruption + " " + result.stderr);
    assert.equal((await s.call(["status"])).body.restoring, name, interruption);
    assert.equal((await s.call(["backup"])).body.error.code, "pending", interruption);
    if (failing) {
      const boot = await s.call(["recover", "--boot"], { env: failing });
      assert.notEqual(boot.status, 0, "the runtime must not start: " + boot.stderr);
    }
    const recovered = await s.call(["recover", "--boot"]);
    assert.deepEqual([recovered.status, recovered.body.recovered], [0, "restored"], interruption + " " + recovered.stderr);
    assert.equal(s.snapshot(), before, interruption);
    assert.equal((await s.call(["status"])).body.restoring, null, interruption);
  }
});

test("payload: a rollback whose pg_restore fails is finished later", { skip }, async (t) => {
  const s = setup(t);
  const before = s.snapshot();
  const result = await s.apply(s.payload("2.0.0", { broken: true }), { env: brokenRestore(s.root) });
  assert.deepEqual([result.status, result.body.error.code], [4, "rollback-incomplete"], result.stderr);
  assert.ok((await s.call(["status"])).body.restoring && !s.running());
  assert.equal((await s.call(["recover", "--boot"])).status, 0);
  assert.equal(s.snapshot(), before);
  assert.equal(s.current(), s.dirs.base);
});

test("payload: a missing database stops the start, and a restore brings it back", { skip }, async (t) => {
  const s = setup(t);
  const { before, name } = await copied(s);
  s.psql("postgres", "DROP DATABASE " + s.db);
  const boot = await s.call(["recover", "--boot"]);
  assert.deepEqual([boot.status, boot.body.error.code], [4, "database-missing"], boot.stderr);
  assert.equal((await s.call(["restore", name])).status, 0);
  assert.equal(s.snapshot(), before);
  assert.equal((await s.call(["recover", "--boot"])).status, 0);
});

test("postgres setup: the database is created once and never replaced by an empty one", { skip }, (t) => {
  const s = setup(t);
  const data = join(s.root, "pgdata");
  mkdirSync(data);
  // The script names the database and role "floq"; the test server has neither yet.
  const setupRole = () => spawnSync("sh", [fileURLToPath(new URL("../wsl/floq-postgres-setup", import.meta.url)), "role"],
    { encoding: "utf8", env: { ...s.env, FLOQ_PG_DATA: data } });
  const exists = () => s.psql("postgres", "SELECT count(*) FROM pg_database WHERE datname = 'floq'");
  assert.equal(setupRole().status, 0);
  assert.equal(exists(), "1");
  s.psql("postgres", "DROP DATABASE floq");
  const again = setupRole();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stderr, /missing/);
  assert.equal(exists(), "0");
});

test("payload: usage errors", { skip }, async (t) => {
  const s = setup(t);
  for (const args of [[], ["apply"], ["apply", "--sha256", "abc"], ["recover", "--sha256", "0".repeat(64)], ["restore"], ["x"]]) {
    assert.equal((await s.call(args)).status, 2, args.join(" "));
  }
});
