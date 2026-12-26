// Sandbox hardening parity of the desktop root filesystem. The booted check is runtime/wsl/test/hardening.sh.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\r/g, "");
const dockerfile = read("Dockerfile");
const runtimeUnit = read("wsl/units/floq-runtime.service");
const linux = process.platform === "linux";

test("the runtime unit has the compose capability set and starts under the server's seccomp profile", () => {
  const compose = read("docker-compose.yml");
  const caps = [...compose.slice(compose.indexOf("    cap_add:"), compose.indexOf("    security_opt:", compose.indexOf("    cap_add:"))).matchAll(/^ {6}- ([A-Z_]+)$/gm)].map((m) => "CAP_" + m[1]);
  assert.equal(caps.length, 9);
  const unit = /^CapabilityBoundingSet=(.+)$/m.exec(runtimeUnit)?.[1].split(" ");
  assert.deepEqual([...(unit ?? [])].sort(), [...caps].sort());
  assert.match(runtimeUnit, /^ExecStart=\/usr\/local\/bin\/floq-seccomp \/etc\/floq\/seccomp\.json -- /m);
  assert.match(dockerfile, /^COPY seccomp-floq\.json \/etc\/floq\/seccomp\.json$/m);
  assert.match(runtimeUnit, /^RestrictAddressFamilies=~AF_VSOCK AF_ALG$/m);
});

const loader = fileURLToPath(new URL("../wsl/floq-seccomp", import.meta.url));
const profilePath = fileURLToPath(new URL("../seccomp-floq.json", import.meta.url));
const probe = `
import os, socket
for name, family, kind in (("unix", socket.AF_UNIX, socket.SOCK_STREAM), ("alg", 38, socket.SOCK_SEQPACKET), ("vsock", 40, socket.SOCK_STREAM)):
    try:
        socket.socket(family, kind).close(); print(name, 0)
    except OSError as error:
        print(name, error.errno)
try:
    os.getcwd(); print("getcwd", 0)
except OSError as error:
    print("getcwd", error.errno)
`;
const hasSeccomp = linux && spawnSync("python3", ["-c", "import ctypes; ctypes.CDLL('libseccomp.so.2')"]).status === 0;
const filtered = (profile: string) => spawnSync("python3", [loader, profile, "--", "python3", "-I", "-c", probe], { encoding: "utf8" });

test("seccomp loader: the profile loads and blocks AF_ALG and AF_VSOCK", { skip: !hasSeccomp }, () => {
  const result = filtered(profilePath);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "unix 0\nalg 1\nvsock 1\ngetcwd 0\n");
});

test("seccomp loader: it is this filter that decides, and it fails closed", { skip: !hasSeccomp }, (t) => {
  // Drop getcwd and the AF_UNIX range from the allow list: the outer environment allows both, so only our filter can deny them.
  const dir = mkdtempSync(join(tmpdir(), "floq-seccomp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = JSON.parse(read("seccomp-floq.json"));
  for (const rule of profile.syscalls) rule.names = rule.names.filter((name: string) => name !== "getcwd" && !(name === "socket" && rule.args?.[0]?.value === 38));
  writeFileSync(join(dir, "narrow.json"), JSON.stringify(profile));
  assert.match(filtered(join(dir, "narrow.json")).stdout, /unix 1\n[^]*getcwd 1\n/);
  writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...profile, syscalls: [{ names: ["no_such_syscall"], action: "SCMP_ACT_ALLOW" }] }));
  const bad = filtered(join(dir, "bad.json"));
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /unknown syscall/);
});

test("seccomp loader: every syscall of the profile has a number, including the rules the runtime's capabilities select", { skip: !hasSeccomp }, () => {
  // With all capabilities every rule is added and merged; without privilege only the final load can then fail.
  const script = `
import sys, types
from importlib.machinery import SourceFileLoader
sys.dont_write_bytecode = True
loader = types.ModuleType("floq_seccomp")
SourceFileLoader("floq_seccomp", sys.argv[1]).exec_module(loader)
loader.effective_caps = lambda: set(loader.CAP_NAMES)
loader.load(sys.argv[2])
print("loaded")
`;
  const result = spawnSync("python3", ["-I", "-c", script, loader, profilePath], { encoding: "utf8" });
  if (result.stdout === "loaded\n") return; // only a privileged runner can load it
  assert.match(result.stderr, /seccomp_load failed/);
});

test("an agent that runs out of memory does not take the engine or the database with it", () => {
  assert.match(runtimeUnit, /^OOMPolicy=continue$/m);
  assert.match(read("wsl/units/floq-postgres.service"), /^OOMPolicy=continue$/m);
  assert.match(read("wsl/units/floq-postgres.service"), /^OOMScoreAdjust=-\d+$/m);
});
