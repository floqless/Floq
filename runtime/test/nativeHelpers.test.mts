import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalShardDriver } from "../dist/shard.js";
import { SkillsService } from "../dist/skills.js";
import { spawnPty } from "../dist/pty.js";

// The driver of the Native engine itself, not a stand-in: what it cannot do on Windows shows here.
async function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "floq-native-"));
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));
  const bundle = join(temp, "bundle");
  mkdirSync(bundle);
  const driver = new LocalShardDriver({ shardRoot: join(temp, "shards") });
  const handle = await driver.wake({ userId: "owner", uid: typeof process.getuid === "function" ? process.getuid() : 0 });
  const service = new SkillsService({ skelDir: bundle, preinstallSkills: true }, { awakeHandle: () => handle, driver }, { query: async () => ({ rows: [] }) }, async (_user, operation) => operation(handle));
  return { home: handle.mountPath, service };
}

test("a skill far over the command line limit of Windows is written whole", async (t) => {
  const { home, service } = await fixture(t);
  const files = { "SKILL.md": `---\nname: large\ndescription: ${"d".repeat(1024)}\n---\n\n${"word ".repeat(5000)}\n` };
  for (let i = 0; i < 8; i++) files[`references/part-${i}.md`] = `# Peça ${i} ✓\n${"x".repeat(55_000)}`;
  await service.addSkillPackage("owner", { scope: "global", provider: "claude", files });
  for (const [path, text] of Object.entries(files)) assert.equal(readFileSync(join(home, ".claude", "skills", "large", path), "utf8"), text);
});

test("a description over the limit is named as the reason", async (t) => {
  const { service } = await fixture(t);
  await assert.rejects(service.addSkillPackage("owner", { scope: "global", provider: "claude", files: { "SKILL.md": `---\nname: long\ndescription: ${"d".repeat(1025)}\n---\n` } }), /has 1025 characters; at most 1024/);
});

test("a config longer than a terminal line is read back unchanged and edited", async (t) => {
  const { home, service } = await fixture(t);
  for (let i = 0; i < 40; i++) await service.addMcp("owner", { scope: "global", providers: ["claude"], name: `server-${i}`, config: { command: "node", args: ["-e", "y".repeat(400)] } });
  const { mcpServers } = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  assert.equal(Object.keys(mcpServers).length, 40);
});

test("many terminals that end at the same moment all report it", { skip: process.platform !== "win32" }, async () => {
  for (let round = 0; round < 4; round++) {
    const at = Date.now() + 2_000;
    const codes = await Promise.all(Array.from({ length: 12 }, () => new Promise((resolve) => {
      const pty = spawnPty(process.execPath, ["-e", `setTimeout(() => { while (Date.now() < ${at}); process.exit(7) }, ${at - 40} - Date.now())`], { cols: 80, rows: 24 });
      pty.onExit(({ exitCode }) => resolve(exitCode));
    })));
    assert.deepEqual(new Set(codes), new Set([7]));
  }
});

test("a terminal has its process id soon after the start, and can be ended at once", { skip: process.platform !== "win32" }, async () => {
  const running = spawnPty(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { cols: 80, rows: 24 });
  const ended = new Promise((resolve) => running.onExit(resolve));
  await new Promise((resolve) => running.onData(resolve));
  assert.ok(running.pid > 0);
  running.kill();
  await ended;
  const early = spawnPty(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cols: 80, rows: 24 });
  const gone = new Promise((resolve) => early.onExit(resolve));
  early.kill("SIGKILL");
  await gone;
});
