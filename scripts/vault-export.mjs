#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { openSync, closeSync, readSync, writeSync, existsSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, scryptSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const FORMAT = "floq-vault-export";
const N = 131072, R = 8, P = 1, MAX_BYTES = 4 * 1024 * 1024, MAXMEM = 256 * 1024 * 1024;
const die = (message) => { process.stderr.write(`vault-export: ${message}\n`); process.exit(1); };
function requireTty() { if (!process.stdin.isTTY && !process.stderr.isTTY) die("an interactive terminal is required"); }
function askHidden(prompt) {
  requireTty(); const fd = openSync("/dev/tty", "r+");
  const mode = spawnSync("stty", ["-g"], { encoding: "utf8", stdio: [fd, "pipe", fd] });
  if (mode.status !== 0 || !mode.stdout?.trim()) { closeSync(fd); die("could not read terminal settings"); }
  const savedMode = mode.stdout.trim();
  if (spawnSync("stty", ["-echo", "-isig", "-icanon", "min", "1", "time", "0"], { stdio: [fd, fd, fd] }).status !== 0) {
    spawnSync("stty", [savedMode], { stdio: [fd, fd, fd] }); closeSync(fd); die("could not disable terminal echo");
  }
  const bytes = []; let cancelled = false;
  try { writeSync(fd, prompt);
    while (bytes.length <= 8192) {
      const b = Buffer.alloc(1); if (!readSync(fd, b, 0, 1, null)) continue;
      if (b[0] === 3) { cancelled = true; break; }
      if (b[0] === 10 || b[0] === 13) break;
      if (b[0] === 21) bytes.length = 0;
      else if (b[0] === 127 || b[0] === 8) {
        if (bytes.length) { const trailing = bytes.pop(); if (trailing >= 0x80 && trailing <= 0xbf) { while (bytes.length && bytes.at(-1) >= 0x80 && bytes.at(-1) <= 0xbf) bytes.pop(); if (bytes.length) bytes.pop(); } }
      } else bytes.push(b[0]);
    }
    if (bytes.length > 8192) throw new Error("passphrase is too long");
    writeSync(fd, "\n");
  } finally { spawnSync("stty", [savedMode], { stdio: [fd, fd, fd] }); try { closeSync(fd); } catch {} }
  if (cancelled) process.exit(130);
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
}
function askNewPassphrase() {
  const a = askHidden("Vault transfer passphrase (12–1024 characters): "); const b = askHidden("Confirm passphrase: ");
  if (a.length < 12 || a.length > 1024) die("passphrase must be 12 to 1024 characters"); if (a !== b) die("passphrases do not match"); return a;
}
function askPassphrase() { const p = askHidden("Vault transfer passphrase: "); if (p.length < 12 || p.length > 1024) die("passphrase must be 12 to 1024 characters"); return p; }
function b64(text, bytes) { if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) throw new Error(); const b = Buffer.from(text, "base64url"); if (b.toString("base64url") !== text || (bytes !== undefined && b.length !== bytes)) throw new Error(); return b; }
function aadExport(f) { return Buffer.from(JSON.stringify([f.format, f.version, f.createdAt, f.count, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher.name, f.cipher.iv]), "utf8"); }
function aadKey(f) { return Buffer.from(JSON.stringify([f.format, f.version, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher.name, f.cipher.iv, f.publicKey]), "utf8"); }
function aadSealed(f) { return Buffer.from(JSON.stringify([f.format, f.version, f.count, f.salt, f.ephemeralPublicKey, f.recipientPublicKey, f.cipher.name, f.cipher.iv]), "utf8"); }
function derive(pass, salt) { return scryptSync(pass.normalize("NFC"), salt, 32, { N, r: R, p: P, maxmem: MAXMEM }); }
function encrypt(data, key, iv, aad) { const c = createCipheriv("aes-256-gcm", key, iv); c.setAAD(aad); const ciphertext = Buffer.concat([c.update(data), c.final()]); return { data: ciphertext.toString("base64url"), tag: c.getAuthTag().toString("base64url") }; }
function decrypt(file, key, aad) { const d = createDecipheriv("aes-256-gcm", key, b64(file.cipher.iv, 12)); d.setAAD(aad); d.setAuthTag(b64(file.cipher.tag, 16)); return Buffer.concat([d.update(b64(file.data)), d.final()]); }
function writePrivate(file, path) { const data = Buffer.from(JSON.stringify(file), "utf8"); if (data.length > MAX_BYTES) die("file is too large"); writeFileSync(path, data, { flag: "wx", mode: 0o600 }); chmodSync(path, 0o600); }
function readJson(path, message) { const raw = readFileSync(path); if (raw.length > MAX_BYTES) die("file is too large"); try { return JSON.parse(raw.toString("utf8")); } catch { die(message); } }

function init(path) {
  requireTty(); if (existsSync(path)) die("refusing to overwrite the key file"); const pass = askNewPassphrase();
  const pair = generateKeyPairSync("x25519"); const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "der" }); const salt = randomBytes(16).toString("base64url"), iv = randomBytes(12).toString("base64url");
  const file = { format: "floq-vault-transfer-key", version: 1, kdf: { name: "scrypt", N, r: R, p: P, salt }, cipher: { name: "aes-256-gcm", iv, tag: "" }, publicKey, data: "" };
  const key = derive(pass, b64(salt, 16)); try { const sealed = encrypt(privateKey, key, b64(iv, 12), aadKey(file)); file.data = sealed.data; file.cipher.tag = sealed.tag; } finally { key.fill(0); privateKey.fill(0); }
  writePrivate(file, path); process.stdout.write(`Transfer key created: ${path}\n`);
}
function openKey(file, pass) {
  try {
    if (file.format !== "floq-vault-transfer-key" || file.version !== 1 || file.kdf?.name !== "scrypt" || file.kdf.N !== N || file.kdf.r !== R || file.kdf.p !== P || file.cipher?.name !== "aes-256-gcm") throw new Error();
    b64(file.publicKey); const key = derive(pass, b64(file.kdf.salt, 16)); try { const der = decrypt(file, key, aadKey(file)); return createPrivateKey({ key: der, format: "der", type: "pkcs8" }); } finally { key.fill(0); }
  } catch { die("wrong passphrase or damaged transfer key"); }
}
function sealFor(publicKeyB64, secrets) {
  const ephemeral = generateKeyPairSync("x25519"); const ephemeralPublicKey = ephemeral.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const recipientPublicKey = publicKeyB64; const salt = randomBytes(16).toString("base64url"), iv = randomBytes(12).toString("base64url");
  const file = { format: "floq-vault-sealed", version: 1, count: secrets.length, salt, ephemeralPublicKey, recipientPublicKey, cipher: { name: "aes-256-gcm", iv, tag: "" }, data: "" };
  const recipient = createPublicKey({ key: b64(recipientPublicKey), format: "der", type: "spki" }); const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient });
  const info = Buffer.from(JSON.stringify(["floq-vault-sealed-v1", ephemeralPublicKey, recipientPublicKey]), "utf8"); const key = Buffer.from(hkdfSync("sha256", shared, b64(salt, 16), info, 32));
  try { const out = encrypt(Buffer.from(JSON.stringify({ secrets }), "utf8"), key, b64(iv, 12), aadSealed(file)); file.data = out.data; file.cipher.tag = out.tag; } finally { shared.fill(0); key.fill(0); }
  return file;
}
function unseal(file, privateKey) {
  try {
    if (file.format !== "floq-vault-sealed" || file.version !== 1 || !Number.isInteger(file.count) || file.count < 0 || file.count > 100 || file.cipher?.name !== "aes-256-gcm") throw new Error();
    const recipientPublicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64url"); if (recipientPublicKey !== file.recipientPublicKey) throw new Error();
    const ephemeral = createPublicKey({ key: b64(file.ephemeralPublicKey), format: "der", type: "spki" }); const shared = diffieHellman({ privateKey, publicKey: ephemeral });
    const info = Buffer.from(JSON.stringify(["floq-vault-sealed-v1", file.ephemeralPublicKey, file.recipientPublicKey]), "utf8"); const key = Buffer.from(hkdfSync("sha256", shared, b64(file.salt, 16), info, 32));
    try { const parsed = JSON.parse(decrypt(file, key, aadSealed(file)).toString("utf8")); if (!Array.isArray(parsed.secrets) || parsed.secrets.length !== file.count) throw new Error(); return parsed.secrets; } finally { shared.fill(0); key.fill(0); }
  } catch { die("damaged sealed vault data"); }
}
function standardExport(secrets, pass) {
  const salt = randomBytes(16).toString("base64url"), iv = randomBytes(12).toString("base64url");
  const f = { format: FORMAT, version: 1, createdAt: new Date().toISOString(), count: secrets.length, kdf: { name: "scrypt", N, r: R, p: P, salt }, cipher: { name: "aes-256-gcm", iv, tag: "" }, data: "" };
  const key = derive(pass, b64(salt, 16)); try { const out = encrypt(Buffer.from(JSON.stringify({ secrets }), "utf8"), key, b64(iv, 12), aadExport(f)); f.data = out.data; f.cipher.tag = out.tag; } finally { key.fill(0); } return f;
}
function openExport(file, pass) {
  try {
    if (file.format !== FORMAT || file.version !== 1 || !Number.isInteger(file.count) || file.count < 0 || file.count > 100 || file.kdf?.name !== "scrypt" || file.kdf.N !== N || file.kdf.r !== R || file.kdf.p !== P || file.cipher?.name !== "aes-256-gcm") throw new Error();
    const key = derive(pass, b64(file.kdf.salt, 16)); try { const parsed = JSON.parse(decrypt(file, key, aadExport(file)).toString("utf8")); if (!Array.isArray(parsed.secrets) || parsed.secrets.length !== file.count) throw new Error(); return parsed.secrets; } finally { key.fill(0); }
  } catch { die("wrong passphrase or damaged export file"); }
}
function parseList(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n"); if (lines.length === 2 && lines[0] === "No secrets registered." && lines[1] === "") return [];
  if (lines.at(-1) === "") lines.pop(); const out = [];
  for (const line of lines) { const m = /^([A-Z][A-Z0-9_]{0,63})(?:  - (.*))?$/.exec(line); if (!m || out.some((s) => s.name === m[1])) die("could not parse floq-vault list output"); out.push({ name: m[1], description: m[2] ?? "" }); }
  return out;
}
function collect(keyPath, sealedPath) {
  if (existsSync(sealedPath)) die("refusing to overwrite the sealed file"); const keyFile = readJson(keyPath, "damaged transfer key");
  if (keyFile.format !== "floq-vault-transfer-key" || keyFile.version !== 1) die("unsupported transfer key");
  const listed = spawnSync("floq-vault", ["list"], { encoding: "utf8" }); if (listed.status !== 0) die("floq-vault list failed");
  const entries = parseList(listed.stdout); if (entries.length > 100) die("vault contains more than 100 secrets");
  if (!entries.length) { writePrivate(sealFor(keyFile.publicKey, []), sealedPath); process.stdout.write(`0 ${sealedPath}\n`); return; }
  const env = { ...process.env, FLOQ_EXPORT_NAMES: entries.map((e) => e.name).join(","), FLOQ_EXPORT_PUBLIC_KEY: keyFile.publicKey, FLOQ_EXPORT_SEALED_PATH: resolve(sealedPath) };
  for (const item of entries) env[`FLOQ_EXPORT_DESC_${item.name}`] = Buffer.from(item.description, "utf8").toString("base64url");
  const result = spawnSync("floq-vault", ["run", "--stdio", "--only", entries.map((e) => e.name).join(","), "--", process.execPath, fileURLToPath(import.meta.url), "--collect-child"], { env, stdio: "inherit" });
  if (result.status !== 0) die("collect command failed");
}
const args = process.argv.slice(2); const mode = args[0];
if (mode === "init" && args.length === 2) { requireTty(); const path = resolve(args[1]); init(path); }
else if (mode === "collect" && args.length === 3) collect(resolve(args[1]), resolve(args[2]));
else if (mode === "--collect-child" && args.length === 1) {
  const names = process.env.FLOQ_EXPORT_NAMES?.split(",") ?? []; const secrets = [];
  for (const name of names) { if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || typeof process.env[name] !== "string") die("a requested vault value is missing"); secrets.push({ name, description: Buffer.from(process.env[`FLOQ_EXPORT_DESC_${name}`] ?? "", "base64url").toString("utf8"), expose: null, value: process.env[name] }); }
  const file = sealFor(process.env.FLOQ_EXPORT_PUBLIC_KEY, secrets); writePrivate(file, process.env.FLOQ_EXPORT_SEALED_PATH); process.stdout.write(`${secrets.length} ${process.env.FLOQ_EXPORT_SEALED_PATH}\n`);
}
else if (mode === "finish" && args.length === 4) {
  requireTty(); const keyFile = readJson(resolve(args[1]), "damaged transfer key"); const sealed = readJson(resolve(args[2]), "damaged sealed data"); const output = resolve(args[3]);
  if (!output.endsWith(".floqvault")) die("output path must end in .floqvault"); if (existsSync(output)) die("refusing to overwrite the output file");
  const pass = askPassphrase(); const privateKey = openKey(keyFile, pass); const secrets = unseal(sealed, privateKey); const data = Buffer.from(JSON.stringify(standardExport(secrets, pass)), "utf8");
  if (data.length > MAX_BYTES) die("export file is too large"); writeFileSync(output, data, { flag: "wx", mode: 0o600 }); chmodSync(output, 0o600);
  const reopened = openExport(readJson(output, "damaged export file"), pass); process.stdout.write(`${reopened.length} ${output}\n${reopened.map((s) => s.name).join("\n")}${reopened.length ? "\n" : ""}`);
}
else if (mode === "--verify" && args.length === 2) {
  requireTty(); const file = readJson(resolve(args[1]), "wrong passphrase or damaged export file"); const pass = askPassphrase(); const secrets = openExport(file, pass);
  process.stdout.write(secrets.map((s) => s.name).join("\n") + (secrets.length ? "\n" : ""));
}
else die("usage: node scripts/vault-export.mjs init KEYFILE | collect KEYFILE SEALED | finish KEYFILE SEALED OUTPUT.floqvault | --verify FILE");
