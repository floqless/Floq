import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decryptVaultExport } from "../dist/vaultTransfer.js";

const scriptPath = fileURLToPath(new URL("../../scripts/vault-export.mjs", import.meta.url));
const passphrase = "test-only transfer passphrase";
const names = Array.from({ length: 87 }, (_, i) => `SECRET_${String(i + 1).padStart(2, "0")}`);

function terminal(args: string[], input: string, cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const command = [process.execPath, scriptPath, ...args].map((v) => `'${v.replaceAll("'", "'\\''")}'`).join(" ");
  return new Promise((resolve) => {
    const child = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", sent = 0; const lines = input.split("\n").filter((line) => line !== "");
    const pump = () => { const prompts = (stdout.match(/Vault transfer passphrase(?::| \()/g) ?? []).length + (stdout.match(/Confirm passphrase:/g) ?? []).length; while (sent < lines.length && prompts > sent) child.stdin.write(lines[sent++] + "\n"); };
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; pump(); }); child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}
async function interruptPrompt(keyPath: string, cwd: string): Promise<number | null> {
  const pty = await import("node-pty");
  const child = pty.spawn(process.execPath, [scriptPath, "init", keyPath], { name: "xterm", cols: 80, rows: 24, cwd, env: { ...process.env, TERM: "xterm" } });
  return await new Promise((resolve) => {
    let sent = false; const timer = setTimeout(() => child.kill(), 10_000);
    child.onData((chunk) => { if (!sent && chunk.includes("Vault transfer passphrase")) { sent = true; child.write("\u0003"); } });
    child.onExit(({ exitCode }) => { clearTimeout(timer); resolve(exitCode); });
  });
}

test("vault-export init/collect/finish/verify uses only a fake lead floq-vault", async () => {
  const dir = mkdtempSync(join(tmpdir(), "floq-vault-export-test-"));
  const bin = join(dir, "bin"); const key = join(dir, "transfer.key"); const sealed = join(dir, "transfer.sealed"); const output = join(dir, "backup.floqvault");
  const bigValue = `multiline café 雪 🔑\n${"x".repeat(60_000)}\nend`;
  const fake = join(bin, "floq-vault");
  const list = names.map((name, i) => `${name}  - description ${i} 雪`).join("\n");
  const source = `#!/bin/sh
if [ "$FLOQ_AGENT_LEAD" != 1 ]; then echo 'lead session required' >&2; exit 3; fi
if [ "$1" = list ]; then printf '%s\\n' '${list.replaceAll("'", "'\\''")}'; exit 0; fi
if [ "$1" = run ]; then shift; while [ "$1" != -- ]; do if [ "$1" = --only ]; then shift; only="$1"; fi; shift; done; shift
 for name in $(printf '%s' "$only" | tr ',' ' '); do if [ "$name" = SECRET_01 ]; then value="$FAKE_LARGE_VALUE"; else value="fake-$name"; fi; export "$name=$value"; done
 exec "$@"; fi
exit 4
`;
  mkdirSync(bin); writeFileSync(fake, source, { mode: 0o700 }); chmodSync(fake, 0o700);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FLOQ_AGENT_LEAD: "1", FAKE_LARGE_VALUE: bigValue };
  const initialized = await terminal(["init", key], `${passphrase}\n${passphrase}\n`, dir);
  assert.equal(initialized.status, 0, initialized.stdout + initialized.stderr); assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal(initialized.stdout.includes(passphrase), false); assert.equal(initialized.stderr.includes(passphrase), false);
  const collected = spawnSync(process.execPath, [scriptPath, "collect", key, sealed], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
  assert.equal(collected.status, 0, collected.stderr); assert.match(collected.stdout, /^87 /); assert.equal(statSync(sealed).mode & 0o777, 0o600);
  assert.equal(collected.stdout.includes(bigValue), false); assert.equal(collected.stderr.includes(bigValue), false);
  const finished = await terminal(["finish", key, sealed, output], `${passphrase}\n`, dir);
  assert.equal(finished.status, 0, finished.stderr); assert.equal(statSync(output).mode & 0o777, 0o600);
  assert.match(finished.stdout, /(?:^|\r?\n)87 /); assert.ok(names.every((name) => finished.stdout.includes(name)));
  assert.equal(finished.stdout.includes(bigValue), false); assert.equal(finished.stdout.includes(passphrase), false); assert.equal(finished.stderr.includes(passphrase), false);
  const verified = await terminal(["--verify", output], `${passphrase}\n`, dir);
  assert.equal(verified.status, 0, verified.stderr); assert.ok(names.every((name) => verified.stdout.includes(name)));
  assert.equal(verified.stdout.includes(bigValue), false); assert.equal(verified.stdout.includes(passphrase), false);
  const scriptFile = JSON.parse(readFileSync(output, "utf8")); assert.equal(scriptFile.format, "floq-vault-export");
  const runtimeRead = await decryptVaultExport(scriptFile, passphrase);
  assert.equal(runtimeRead.length, 87); assert.equal(runtimeRead[0].value, bigValue); assert.equal(runtimeRead[0].expose, null);
  assert.equal(readFileSync(output, "utf8").includes(bigValue), false);
  const wrong = await terminal(["finish", key, sealed, join(dir, "wrong.floqvault")], "wrong test passphrase\n", dir);
  assert.notEqual(wrong.status, 0); assert.match(wrong.stdout + wrong.stderr, /wrong passphrase or damaged transfer key/);
  const noLead = spawnSync(process.execPath, [scriptPath, "collect", key, join(dir, "no-lead.sealed")], { cwd: dir, env: { ...env, FLOQ_AGENT_LEAD: "0" }, encoding: "utf8" });
  assert.notEqual(noLead.status, 0); assert.match(noLead.stderr, /floq-vault list failed/);
  const correctedKey = join(dir, "corrected.key"), correctedSealed = join(dir, "corrected.sealed"), correctedOutput = join(dir, "corrected.floqvault");
  const correctedInit = await terminal(["init", correctedKey], `discard this\u0015ç\u007f${passphrase}\n${passphrase}\n`, dir);
  assert.equal(correctedInit.status, 0, correctedInit.stdout + correctedInit.stderr);
  const correctedCollect = spawnSync(process.execPath, [scriptPath, "collect", correctedKey, correctedSealed], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
  assert.equal(correctedCollect.status, 0, correctedCollect.stderr);
  const correctedFinish = await terminal(["finish", correctedKey, correctedSealed, correctedOutput], `${passphrase}\n`, dir);
  assert.equal(correctedFinish.status, 0, correctedFinish.stdout + correctedFinish.stderr);
  const overwrite = await terminal(["finish", key, sealed, output], `${passphrase}\n`, dir);
  assert.notEqual(overwrite.status, 0); assert.match(overwrite.stdout + overwrite.stderr, /refusing to overwrite/);

  for (const [sourceFile, targetFile, mutate] of [
    [key, join(dir, "damaged.key"), (f: any) => ({ ...f, publicKey: f.publicKey.slice(1) + "A" })],
    [sealed, join(dir, "damaged.sealed"), (f: any) => ({ ...f, data: f.data.slice(1) + "A" })],
    [output, join(dir, "damaged.floqvault"), (f: any) => ({ ...f, data: f.data.slice(1) + "A" })],
  ] as const) {
    writeFileSync(targetFile, JSON.stringify(mutate(JSON.parse(readFileSync(sourceFile, "utf8")))));
  }
  assert.notEqual((await terminal(["finish", join(dir, "damaged.key"), sealed, join(dir, "bad-key.floqvault")], `${passphrase}\n`, dir)).status, 0);
  assert.notEqual((await terminal(["finish", key, join(dir, "damaged.sealed"), join(dir, "bad-sealed.floqvault")], `${passphrase}\n`, dir)).status, 0);
  assert.notEqual((await terminal(["--verify", join(dir, "damaged.floqvault")], `${passphrase}\n`, dir)).status, 0);
  assert.equal(await interruptPrompt(join(dir, "interrupt.key"), dir), 130);
});
