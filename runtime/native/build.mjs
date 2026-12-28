#!/usr/bin/env node
// Builds the Native engine for Windows x64: everything Floq needs to run agents directly on Windows, in one folder.
//   node native/build.mjs <output folder>
// Run it in runtime/ after `npm ci` and `npm run build`, on Windows with Git and network access.
// Versions of the agent CLIs come from the Dockerfile, so every engine ships the same ones.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NODE_VERSION = "22.24.0";
const POSTGRES_URL = "https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.12.0-beta.19.tgz";
const POSTGRES_SHA512 = "0406d1d2746cc8966cff8c0eedbe5fc85dc7b2b8537af128ef8cd4af99e6152fb35f5b3b31bac83954a8b347c64282cd9a93f52e38fe262934077243cfac71f7";

const runtime = dirname(dirname(fileURLToPath(import.meta.url)));
const out = resolve(process.argv[2] ?? join(runtime, "native-dist"));
const work = out + ".work";
const dockerfile = readFileSync(join(runtime, "Dockerfile"), "utf8");
const pinned = (pattern, what) => {
  const found = pattern.exec(dockerfile)?.[1];
  if (!found) throw new Error(`The Dockerfile no longer says which ${what} to use`);
  return found;
};

const NPM = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const run = (file, args, options = {}) => execFileSync(file, args, { stdio: "inherit", ...options });
/** A second and third try: these are big downloads, and one broken connection must not fail a release. */
const npm = (args, cwd) => {
  for (let attempt = 1; ; attempt += 1) {
    try { return run(process.execPath, [NPM, ...args], { cwd, env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip" } }); }
    catch (error) { if (attempt === 3) throw error; console.log(`npm ${args[0]} failed, trying again`); }
  }
};
const must = (path) => {
  if (!existsSync(path)) throw new Error(`Missing in the bundle: ${path}`);
  return path;
};
const hash = (algorithm, data) => createHash(algorithm).update(data).digest("hex");

async function get(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 4) throw new Error(`${url}: ${error.message}`, { cause: error });
      console.log(`${url}: ${error.message}, trying again`);
      await new Promise((resolve) => setTimeout(resolve, 5_000 * attempt));
    }
  }
}

async function download(url, algorithm, expected) {
  const data = await get(url);
  const actual = hash(algorithm, data);
  if (actual !== expected) throw new Error(`${url}: ${algorithm} is ${actual}, expected ${expected}`);
  return data;
}

rmSync(out, { recursive: true, force: true });
rmSync(work, { recursive: true, force: true });
for (const dir of [out, work, join(out, "app"), join(out, "bin"), join(out, "cli")]) mkdirSync(dir, { recursive: true });

console.log(`== Node ${NODE_VERSION}`);
const nodeBase = `https://nodejs.org/dist/v${NODE_VERSION}`;
const sums = (await get(`${nodeBase}/SHASUMS256.txt`)).toString();
const nodeSum = /^([0-9a-f]{64})\s+win-x64\/node\.exe$/m.exec(sums)?.[1];
if (!nodeSum) throw new Error("nodejs.org lists no hash for win-x64/node.exe");
writeFileSync(join(out, "node.exe"), await download(`${nodeBase}/win-x64/node.exe`, "sha256", nodeSum));

console.log("== PostgreSQL");
writeFileSync(join(work, "postgres.tgz"), await download(POSTGRES_URL, "sha512", POSTGRES_SHA512));
run(join(process.env.SystemRoot, "System32/tar.exe"), ["-xzf", "postgres.tgz"], { cwd: work });
cpSync(must(join(work, "package/native")), join(out, "pgsql"), { recursive: true });
for (const name of ["initdb.exe", "pg_ctl.exe", "postgres.exe"]) must(join(out, "pgsql/bin", name));

console.log("== Runtime");
for (const name of ["package.json", "package-lock.json", "prisma.config.ts", "prisma"]) cpSync(join(runtime, name), join(out, "app", name), { recursive: true });
cpSync(must(join(runtime, "dist")), join(out, "app/dist"), { recursive: true });
// No embeddings: agent memory here is searched by words only.
npm(["ci", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"], join(out, "app"));
const prebuilds = join(out, "app/node_modules/node-pty/prebuilds");
for (const name of readdirSync(prebuilds)) if (name !== "win32-x64") rmSync(join(prebuilds, name), { recursive: true });
must(join(prebuilds, "win32-x64"));

console.log("== Agent CLIs");
const claude = pinned(/@anthropic-ai\/claude-code@([\d.]+)/, "Claude Code");
const codex = pinned(/@openai\/codex@([\d.]+)/, "Codex");
const opencode = pinned(/opencode-ai@([\d.]+)/, "OpenCode");
writeFileSync(join(work, "package.json"), "{}");
// The platform packages only: their launchers start the same program through one more process.
npm(["install", "--no-audit", "--no-fund", "--no-save", "--ignore-scripts", `@anthropic-ai/claude-code-win32-x64@${claude}`, `codex-win@npm:@openai/codex@${codex}-win32-x64`, `opencode-windows-x64-baseline@${opencode}`], work);
const modules = join(work, "node_modules");
cpSync(must(join(modules, "@anthropic-ai/claude-code-win32-x64/claude.exe")), join(out, "cli/claude.exe"));
cpSync(must(join(modules, "opencode-windows-x64-baseline/bin/opencode.exe")), join(out, "cli/opencode.exe"));
cpSync(must(join(modules, "codex-win/vendor/x86_64-pc-windows-msvc")), join(out, "cli/codex"), { recursive: true });
must(join(out, "cli/codex/bin/codex.exe"));
must(join(out, "cli/codex/codex-path/rg.exe"));
const agyUrl = pinned(/ARG AGY_URL_AMD64=(\S+)/, "Antigravity CLI").replace("linux-x64/cli_linux_x64.tar.gz", "windows-x64/cli_windows_x64.exe");
writeFileSync(join(out, "cli/agy.exe"), await download(agyUrl, "sha512", pinned(/ARG AGY_SHA512_WINDOWS=(\S+)/, "Antigravity CLI for Windows")));

console.log("== Floq commands and skills");
for (const name of readdirSync(join(runtime, "dist/image"))) cpSync(join(runtime, "dist/image", name), join(out, "bin", name));
// `floq` for Git Bash and for cmd and PowerShell.
for (const name of ["floq", "floq-vault"]) {
  writeFileSync(join(out, "bin", name), `#!/bin/sh\nexec "$(dirname "$0")/../node.exe" "$(dirname "$0")/${name}.mjs" "$@"\n`);
  writeFileSync(join(out, "bin", `${name}.cmd`), `@"%~dp0..\\node.exe" "%~dp0${name}.mjs" %*\r\n`);
}
cpSync(join(runtime, "image/git-hooks"), join(out, "git-hooks"), { recursive: true });
cpSync(join(runtime, "native/engine.mjs"), join(out, "engine.mjs"));
const slash = (path) => path.replaceAll("\\", "/");
run(process.env.FLOQ_BASH ?? "bash", [slash(join(runtime, "image/build-skel.sh"))], {
  env: {
    ...process.env,
    FLOQ_SKEL_OUT: slash(join(out, "skel")),
    FLOQ_SKILLS_FROM: slash(join(runtime, "image/skills")),
    FLOQ_SKEL_NSS: "0",
    SUPERPOWERS_REF: pinned(/ARG SUPERPOWERS_REF=(\S+)/, "superpowers"),
    HUMANIZER_REF: pinned(/ARG HUMANIZER_REF=(\S+)/, "humanizer"),
  },
});

rmSync(work, { recursive: true, force: true });
const size = (path) => (statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : statSync(path).size);
for (const name of readdirSync(out)) console.log(`${(size(join(out, name)) / 1e6).toFixed(0).padStart(6)} MB  ${name}`);
