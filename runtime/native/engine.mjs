// Runs the Native engine: a private PostgreSQL and the runtime, directly on Windows.
//   node.exe engine.mjs <data folder>      started by the desktop app (src-tauri/src/local_runtime/native.rs)
// Standard input: one JSON object {"port", "authSecret", "encryptionKey", "localSecret", "gitBash", "redisUrl", "app"}. Secrets never go in arguments or files,
// except the app's own secret, which the runtime reads from a file at start and which is deleted right after.
// It stops when <data folder>/stop appears, and when the process "app" is gone: the user quit Floq, or it was ended. Progress and errors go to <data folder>/logs/engine.log.
import { execFile, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const engine = dirname(fileURLToPath(import.meta.url));
const data = process.argv[2];
if (!data) throw new Error("Usage: node engine.mjs <data folder>");

const LOG_BYTES = 5_000_000;
const paths = {
  database: join(data, "pg"),
  shards: join(data, "agents"),
  logs: join(data, "logs"),
  log: join(data, "logs/engine.log"),
  databaseLog: join(data, "logs/postgres.log"),
  secret: join(data, "local-secret"),
  stop: join(data, "stop"),
  pid: join(data, "engine.pid"),
};
for (const dir of [data, paths.shards, paths.logs]) mkdirSync(dir, { recursive: true });
for (const file of [paths.log, paths.databaseLog]) if (existsSync(file) && statSync(file).size > LOG_BYTES) renameSync(file, file + ".old");
const log = (text) => appendFileSync(paths.log, `${new Date().toISOString()} ${text}\n`);
let failed = false;
/** Nothing may stay behind: not the runtime, not PostgreSQL, not the secret. */
async function fail(error) {
  log(`engine failed: ${error?.stack ?? error}`);
  if (failed) return;
  failed = true;
  try {
    runtime?.kill();
    if (existsSync(join(paths.database, "postmaster.pid"))) await pgCtl("stop", "-m", "fast", "-w");
  } catch { /* it failed before there was anything to stop */ }
  for (const file of [paths.secret, paths.pid]) rmSync(file, { force: true });
  process.exit(1);
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

let input = "";
for await (const chunk of process.stdin) input += chunk;
const config = JSON.parse(input);
input = "";

rmSync(paths.stop, { force: true });
writeFileSync(paths.pid, String(process.pid));

const exec = promisify(execFile);
const tool = (name) => join(engine, "pgsql/bin", `${name}.exe`);
const pgCtl = (...args) => exec(tool("pg_ctl"), ["-D", paths.database, ...args], { windowsHide: true, timeout: 120_000 });
const password = createHmac("sha256", config.authSecret).update("floq-native-postgres").digest("hex");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startDatabase() {
  if (!existsSync(join(paths.database, "PG_VERSION"))) {
    log("creating the database");
    // Made beside its final place: a setup that was cut short never looks like a finished one.
    const fresh = paths.database + ".new";
    const passwordFile = join(data, "pg-password");
    rmSync(fresh, { recursive: true, force: true });
    writeFileSync(passwordFile, password);
    try {
      await exec(tool("initdb"), ["-D", fresh, "-U", "floq", "-A", "scram-sha-256", `--pwfile=${passwordFile}`, "-E", "UTF8", "--locale=C"], { windowsHide: true, timeout: 300_000 });
    } finally {
      rmSync(passwordFile, { force: true });
    }
    renameSync(fresh, paths.database);
  }
  // Left running by an engine that was killed.
  if (existsSync(join(paths.database, "postmaster.pid"))) await pgCtl("stop", "-m", "fast", "-w").catch(() => undefined);
  const port = await freePort();
  // pg_ctl gives up administrator rights, which PostgreSQL refuses to run with. Its output must not be a pipe: the
  // server inherits it and the call would never end.
  const code = await new Promise((resolve, reject) => {
    spawn(tool("pg_ctl"), ["-D", paths.database, "-l", paths.databaseLog, "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c shared_buffers=64MB -c max_connections=60`, "-w", "-t", "90", "start"], { windowsHide: true, stdio: "ignore" })
      .once("error", reject).once("exit", resolve);
  });
  if (code !== 0) throw new Error(`PostgreSQL did not start (see ${paths.databaseLog})`);
  return port;
}

async function openDatabase(port) {
  const { Client } = createRequire(join(engine, "app/package.json"))("pg");
  const client = new Client({ host: "127.0.0.1", port, user: "floq", password, database: "postgres" });
  await client.connect();
  try {
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname = 'floq'");
    if (!found.rowCount) await client.query("CREATE DATABASE floq");
  } finally {
    await client.end();
  }
  return `postgresql://floq:${password}@127.0.0.1:${port}/floq`;
}

function runtimeEnv(databaseUrl) {
  const cli = join(engine, "cli");
  const env = {
    ...process.env,
    NODE_ENV: "production",
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: config.authSecret,
    BETTER_AUTH_URL: `http://127.0.0.1:${config.port}`,
    FLOQ_ENCRYPTION_KEY: config.encryptionKey,
    FLOQ_LOCAL_MODE: "1",
    FLOQ_LOCAL_ALLOW_UNSANDBOXED: "1",
    FLOQ_LOCAL_SECRET_FILE: paths.secret,
    FLOQ_HOST: "127.0.0.1",
    FLOQ_PORT: String(config.port),
    FLOQ_SHARD_DRIVER: "local",
    FLOQ_SHARD_ROOT: paths.shards,
    FLOQ_WORKSPACE_ROOT: paths.shards,
    FLOQ_BIN_DIR: join(engine, "bin"),
    FLOQ_SKEL_DIR: join(engine, "skel"),
    FLOQ_GIT_HOOKS_DIR: join(engine, "git-hooks"),
    FLOQ_AGENT_BROWSER: "off",
    FLOQ_SESSION_IDLE_TIMEOUT_MS: "300000",
    FLOQ_CLAUDE_BIN: join(cli, "claude.exe"),
    FLOQ_CODEX_BIN: join(cli, "codex/bin/codex.exe"),
    FLOQ_OPENCODE_BIN: join(cli, "opencode.exe"),
    FLOQ_ANTIGRAVITY_BIN: join(cli, "agy.exe"),
    FLOQ_GIT_BASH: config.gitBash,
    FLOQ_SHELL_BIN: config.gitBash,
    NODE_COMPILE_CACHE: join(data, "cache/node"),
  };
  // Windows spells it "Path"; one name only, or the wrong one may win. The engine's Node comes last: the user's own is preferred.
  const path = Object.entries(process.env).find(([name]) => name.toLowerCase() === "path")?.[1] ?? "";
  for (const name of Object.keys(env)) if (name.toLowerCase() === "path") delete env[name];
  env.PATH = [join(engine, "bin"), cli, join(cli, "codex/codex-path"), path, engine].join(delimiter);
  // Settings of the user's own programs must not reach the engine.
  for (const name of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|NODE_OPTIONS|FLOQ_PUBLIC_URL|FLOQ_REDIS_URL)/.test(name)) delete env[name];
  // The user's own Redis or Dragonfly, chosen at setup. This engine ships no embedding model: memories are found by their words.
  if (config.redisUrl) Object.assign(env, { FLOQ_REDIS_URL: config.redisUrl, FLOQ_EMBEDDINGS: "off" });
  return env;
}

let runtime = null;
let stopping = false;
let starting = null;
const app = join(engine, "app");

function startRuntime(env) {
  writeFileSync(paths.secret, config.localSecret, { mode: 0o600 });
  const output = createWriteStream(paths.log, { flags: "a" });
  runtime = spawn(process.execPath, ["dist/index.js"], { cwd: app, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  runtime.stdout.pipe(output, { end: false });
  runtime.stderr.pipe(output, { end: false });
  void forgetSecret(runtime);
  return new Promise((resolve) => runtime.once("exit", (code) => { output.end(); resolve(code); }));
}

/** The runtime reads the file once at start: agents never find it. */
async function forgetSecret(child) {
  while (child.exitCode === null) {
    const up = await fetch(`http://127.0.0.1:${config.port}/healthz`).then((r) => r.ok, () => false);
    if (up) break;
    await sleep(200);
  }
  rmSync(paths.secret, { force: true });
}

async function stop() {
  if (stopping) return;
  stopping = true;
  log("stopping");
  // PostgreSQL on its way up cannot be stopped yet.
  await starting?.catch(() => undefined);
  const child = runtime;
  if (child && child.exitCode === null) {
    child.send("stop", () => undefined);
    const ended = await Promise.race([new Promise((resolve) => child.once("exit", () => resolve(true))), sleep(25_000, false)]);
    if (!ended) child.kill();
  }
  await pgCtl("stop", "-m", "fast", "-w").catch((error) => log(`PostgreSQL did not stop: ${error.message}`));
  for (const file of [paths.secret, paths.pid, paths.stop]) rmSync(file, { force: true });
  log("stopped");
  process.exit(0);
}
function appIsGone() {
  if (!config.app) return false;
  try { process.kill(config.app, 0); return false; } catch (error) { return error.code === "ESRCH"; }
}
setInterval(() => { if (existsSync(paths.stop) || appIsGone()) void stop(); }, 300);

log("starting");
starting = startDatabase();
const databasePort = await starting;
const env = runtimeEnv(await openDatabase(databasePort));
const migrated = await exec(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { cwd: app, env, windowsHide: true, timeout: 300_000 }).catch((error) => error);
if (migrated instanceof Error) {
  log(`migrations failed: ${migrated.stdout ?? ""} ${migrated.stderr ?? migrated.message}`);
  await stop();
}

let failures = 0;
while (!stopping) {
  const began = Date.now();
  const code = await startRuntime(env);
  if (stopping) break;
  failures = Date.now() - began > 60_000 ? 1 : failures + 1;
  log(`the runtime ended with ${code}`);
  if (failures >= 5) { log("giving up after five failed starts"); await stop(); }
  await sleep(1_000 * failures);
}
