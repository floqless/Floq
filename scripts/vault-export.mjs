#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { openSync, closeSync, readSync, writeSync, existsSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { resolve } from "node:path";

const FORMAT = "floq-vault-export";
const N = 131072, R = 8, P = 1, MAX_BYTES = 4 * 1024 * 1024, MAXMEM = 256 * 1024 * 1024;
const die = (message) => { process.stderr.write(`vault-export: ${message}\n`); process.exit(1); };
function terminal() { if (!process.stdin.isTTY && !process.stderr.isTTY) die("an interactive terminal is required"); return openSync("/dev/tty", "r+"); }
function askHidden(prompt) {
  const fd = terminal();
  const off = spawnSync("stty", ["-echo"], { stdio: [fd, fd, fd] });
  if (off.status !== 0) { closeSync(fd); die("could not disable terminal echo"); }
  try {
    writeSync(fd, prompt);
    const bytes = [];
    while (bytes.length < 8192) { const b = Buffer.alloc(1); if (!readSync(fd, b, 0, 1, null)) break; if (b[0] === 10 || b[0] === 13) break; bytes.push(b[0]); }
    writeSync(fd, "\n");
    return Buffer.from(bytes).toString("utf8");
  } finally { spawnSync("stty", ["echo"], { stdio: [fd, fd, fd] }); closeSync(fd); }
}
function passphrase() { const a = askHidden("Vault export passphrase (12–1024 characters): "); const b = askHidden("Confirm passphrase: "); if (a.length < 12 || a.length > 1024) die("passphrase must be 12 to 1024 characters"); if (a !== b) die("passphrases do not match"); return a; }
function aad(f) { return Buffer.from(JSON.stringify([f.format, f.version, f.createdAt, f.count, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher.name, f.cipher.iv]), "utf8"); }
function seal(secrets, pass) {
  const salt = randomBytes(16).toString("base64url"), iv = randomBytes(12).toString("base64url");
  const f = { format: FORMAT, version: 1, createdAt: new Date().toISOString(), count: secrets.length, kdf: { name: "scrypt", N, r: R, p: P, salt }, cipher: { name: "aes-256-gcm", iv, tag: "" } };
  const key = scryptSync(pass.normalize("NFC"), Buffer.from(salt, "base64url"), 32, { N, r: R, p: P, maxmem: MAXMEM });
  try { const c = createCipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url")); c.setAAD(aad(f)); const data = Buffer.concat([c.update(JSON.stringify({ secrets }), "utf8"), c.final()]); f.cipher.tag = c.getAuthTag().toString("base64url"); return { ...f, data: data.toString("base64url") }; } finally { key.fill(0); }
}
function open(file, pass) {
  if (!file || file.format !== FORMAT || file.version !== 1 || file.kdf?.name !== "scrypt" || file.kdf.N !== N || file.kdf.r !== R || file.kdf.p !== P || file.cipher?.name !== "aes-256-gcm") die("unsupported or invalid export file");
  const key = scryptSync(pass.normalize("NFC"), Buffer.from(file.kdf.salt, "base64url"), 32, { N, r: R, p: P, maxmem: MAXMEM });
  try { const d = createDecipheriv("aes-256-gcm", key, Buffer.from(file.cipher.iv, "base64url")); d.setAAD(aad(file)); d.setAuthTag(Buffer.from(file.cipher.tag, "base64url")); const parsed = JSON.parse(Buffer.concat([d.update(Buffer.from(file.data, "base64url")), d.final()]).toString("utf8")); if (!Array.isArray(parsed.secrets) || parsed.secrets.length !== file.count) throw new Error(); return parsed.secrets; } catch { die("wrong passphrase or damaged export file"); } finally { key.fill(0); }
}
function parseList(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length === 2 && lines[0] === "No secrets registered." && lines[1] === "") return [];
  if (lines.at(-1) === "") lines.pop();
  const out = [];
  for (const line of lines) {
    const m = /^([A-Z][A-Z0-9_]{0,63})(?:  - (.*))?$/.exec(line);
    if (!m) die("could not parse a line from floq-vault list");
    if (out.some((s) => s.name === m[1])) die("duplicate secret name from floq-vault list");
    out.push({ name: m[1], description: m[2] ?? "" });
  }
  return out;
}

const args = process.argv.slice(2);
if (!process.stdin.isTTY && !process.stderr.isTTY) die("an interactive terminal is required");
if (args[0] === "--verify" && args.length === 2) {
  const filePath = resolve(args[1]); const raw = readFileSync(filePath);
  if (raw.length > MAX_BYTES) die("export file is too large");
  let file; try { file = JSON.parse(raw.toString("utf8")); } catch { die("wrong passphrase or damaged export file"); }
  const pass = askHidden("Vault export passphrase: "); if (pass.length < 12 || pass.length > 1024) die("passphrase must be 12 to 1024 characters");
  const secrets = open(file, pass); process.stdout.write(secrets.map((s) => s.name).join("\n") + (secrets.length ? "\n" : "")); process.exit(0);
}
if (args[0] === "--child" && args.length === 2) {
  const output = resolve(args[1]); if (existsSync(output)) die("refusing to overwrite the output file");
  const secrets = [];
  for (const name of process.env.FLOQ_EXPORT_NAMES.split(",")) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || typeof process.env[name] !== "string" || process.env[name].length === 0) die("a requested vault value is missing");
    secrets.push({ name, description: Buffer.from(process.env[`FLOQ_EXPORT_DESC_${name}`] ?? "", "base64url").toString("utf8"), expose: null, value: process.env[name] });
  }
  const pass = passphrase(); const file = seal(secrets, pass); open(file, pass);
  const data = Buffer.from(JSON.stringify(file), "utf8"); if (data.length > MAX_BYTES) die("export file is too large");
  writeFileSync(output, data, { flag: "wx", mode: 0o600 }); chmodSync(output, 0o600);
  process.stdout.write(`${secrets.length} ${output}\n`); process.exit(0);
}
if (args.length !== 1 || args[0].startsWith("--")) die("usage: node scripts/vault-export.mjs OUTPUT.floqvault | --verify FILE");
const output = resolve(args[0]); if (!output.endsWith(".floqvault")) die("output path must end in .floqvault"); if (existsSync(output)) die("refusing to overwrite the output file");
const listed = spawnSync("floq-vault", ["list"], { encoding: "utf8" }); if (listed.status !== 0) die("floq-vault list failed");
const entries = parseList(listed.stdout); if (entries.length > 100) die("vault contains more than 100 secrets");
if (entries.length === 0) {
  const pass = passphrase(); const file = seal([], pass); open(file, pass);
  const data = Buffer.from(JSON.stringify(file), "utf8"); if (data.length > MAX_BYTES) die("export file is too large");
  writeFileSync(output, data, { flag: "wx", mode: 0o600 }); chmodSync(output, 0o600);
  process.stdout.write(`0 ${output}\n`); process.exit(0);
}
// The wrapper child prompts itself so the passphrase remains attached to the terminal, never in this process environment or argv.
const env = { ...process.env, FLOQ_EXPORT_NAMES: entries.map((e) => e.name).join(",") };
for (const item of entries) env[`FLOQ_EXPORT_DESC_${item.name}`] = Buffer.from(item.description, "utf8").toString("base64url");
const child = spawnSync("floq-vault", ["run", "--stdio", "--only", entries.map((e) => e.name).join(","), "--", process.execPath, resolve(new URL(import.meta.url).pathname), "--child", output], { env, stdio: "inherit" });
if (child.status !== 0) die("export command failed");
