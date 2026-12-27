import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { claudeProjectTrust } from "../src/claudeSettings.ts";
import { connectionEnv, nativeEnv, parseSystemProxy } from "../src/nativeEnv.ts";
import { PortRequests } from "../src/portRequests.ts";
import { runtimeCapabilities } from "../src/capabilities.ts";
import { patiently } from "../src/projectDelete.ts";
import { parseNetstat } from "../src/windowsProcesses.ts";

test("an agent's home is Floq's, and the engine's own settings stay out of its environment", () => {
  const home = mkdtempSync(join(tmpdir(), "floq-native-"));
  try {
    const env = nativeEnv(home, { PATH: "a", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "x", GIT_CONFIG_VALUE_0: "y" }, {
      SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\someone", FLOQ_ENCRYPTION_KEY: "secret", DATABASE_URL: "secret",
      FLOQ_GIT_HOOKS_DIR: "C:\\floq\\git-hooks", FLOQ_GIT_BASH: "C:\\Git\\bin\\bash.exe",
    });
    assert.equal(env.HOME, home);
    assert.equal(env.USERPROFILE, home);
    assert.ok(env.APPDATA!.startsWith(home) && env.LOCALAPPDATA!.startsWith(home) && env.TEMP!.startsWith(home));
    assert.equal(env.SystemRoot, "C:\\Windows");
    assert.equal(env.PATH!.split(delimiter)[0], "a");
    assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\Git\\bin\\bash.exe");
    // The commit hook is added after what the session already sets.
    assert.deepEqual([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_VALUE_1], ["2", "x", "core.hooksPath", "C:/floq/git-hooks"]);
    assert.ok(!Object.values(env).includes("secret"));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("listening ports are read from netstat in any language", () => {
  const output = [
    "  Proto  Endereço local         Endereço externo       Estado           PID",
    "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1200",
    "  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         44",
    "  TCP    127.0.0.1:5173         127.0.0.1:60123        ESTABLISHED     44",
    "  TCP    [::1]:3000             [::]:0                 LISTENING       45",
    "  TCP    [fe80::1%12]:3001      [::]:0                 LISTENING       46",
  ].join("\r\n");
  assert.deepEqual(parseNetstat(output), [
    { address: "0.0.0.0", port: 135, pid: 1200 },
    { address: "127.0.0.1", port: 5173, pid: 44 },
    { address: "::1", port: 3000, pid: 45 },
    { address: "fe80::1", port: 3001, pid: 46 },
  ]);
});

test("Claude's trusted folders use the spelling it looks up", () => {
  const { projects } = claudeProjectTrust({}, ["C:\\Users\\a\\p", "/home/agent/p"]) as { projects: Record<string, unknown> };
  assert.deepEqual(Object.keys(projects), ["C:/Users/a/p", "/home/agent/p"]);
});

test("a folder that is still held is tried again, other errors are not", async () => {
  let calls = 0;
  const fail = (code: string, times: number) => () => { if (++calls <= times) throw Object.assign(new Error(code), { code }); return calls; };
  assert.equal(await patiently(fail("EBUSY", 2), 5), 3);
  calls = 0;
  await assert.rejects(patiently(fail("ENOENT", 2), 5));
  assert.equal(calls, 1);
});

test("Floq's own scripts: /usr/local/bin in the image, FLOQ_BIN_DIR in the Native engine", () => {
  const script = 'const m = await import("./src/imagePaths.ts"); console.log(JSON.stringify([m.imageBin("floq-x.mjs"), m.nodeCommand(m.imageBin("floq-x.mjs")), m.NATIVE_ENGINE]));';
  const run = (dir?: string) => {
    const env = { ...process.env };
    delete env.FLOQ_BIN_DIR;
    if (dir) env.FLOQ_BIN_DIR = dir;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: join(import.meta.dirname, ".."), env, encoding: "utf8" });
    return JSON.parse(result.stdout.trim()) as [string, string, boolean];
  };
  assert.deepEqual(run(), ["/usr/local/bin/floq-x.mjs", "node /usr/local/bin/floq-x.mjs", false]);
  const [path, command, native] = run("C:\\Program Files\\Floq\\bin\\");
  assert.equal(path, "C:/Program Files/Floq/bin/floq-x.mjs");
  assert.match(command, /^"[^"]+" "C:\/Program Files\/Floq\/bin\/floq-x\.mjs"$/);
  assert.equal(native, true);
});

test("agents use the connection of this computer, with the proxy set in Windows", () => {
  const reg = (enable: string, server: string) => `HKEY_CURRENT_USER\\Software\r\n    ProxyEnable    REG_DWORD    ${enable}\r\n    ProxyServer    REG_SZ    ${server}\r\n`;
  assert.equal(parseSystemProxy(reg("0x0", "10.0.0.1:8080")), null);
  assert.equal(parseSystemProxy(reg("0x1", "10.0.0.1:8080")), "http://10.0.0.1:8080");
  assert.equal(parseSystemProxy(reg("0x1", "http=a:1;https=b:2")), "http://b:2");
  assert.equal(parseSystemProxy(reg("0x1", "socks=a:1")), null);
  assert.deepEqual(connectionEnv({}, () => null), {});
  // Floq's own address is never asked through a proxy.
  assert.deepEqual(connectionEnv({ NO_PROXY: "corp.example" }, () => "http://p:1"), { HTTP_PROXY: "http://p:1", HTTPS_PROXY: "http://p:1", NO_PROXY: "corp.example,localhost,127.0.0.1,::1" });
  assert.equal(connectionEnv({ HTTPS_PROXY: "http://own:2" }, () => "http://p:1").HTTPS_PROXY, "http://own:2");
});

test("a port asked for in the Native engine is open already: nobody is asked", async () => {
  const requests = new PortRequests({ hostPorts: true, isDenied: (port) => port === 8787 });
  const outcome = await requests.request("u", { sessionId: "s", agentName: "A", port: 5173 }).promise;
  assert.deepEqual([outcome.status, outcome.localUrl, requests.list("u").length], ["accepted", "http://localhost:5173", 0]);
  assert.throws(() => requests.request("u", { sessionId: "s", agentName: "A", port: 8787 }), /belongs to Floq/);
  assert.ok(runtimeCapabilities("missing", true).includes("host-ports"));
  assert.ok(!runtimeCapabilities("missing").includes("host-ports"));
});
