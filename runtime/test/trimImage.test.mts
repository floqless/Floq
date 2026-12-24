import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/trim-image.sh", import.meta.url));
const skip = process.platform === "win32" ? "POSIX shell script" : false;

function tree(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "floq-trim-"));
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "x");
  }
  return root;
}

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("sh", [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

const modules = [
  "node-pty/prebuilds/darwin-x64/pty.node",
  "node-pty/prebuilds/win32-x64/pty.node",
  "node-pty/build/Release/pty.node",
  "onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib",
  "onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll",
  "onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1",
  "onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node",
];

test("node_modules: removes foreign binaries and keeps the Linux ones", { skip }, (t) => {
  const root = tree(modules);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(["node-modules", root, "0"]);
  assert.equal(result.status, 0, result.stderr);
  for (const file of modules) assert.equal(existsSync(join(root, file)), /linux|\/build\//.test(file), file);
});

test("node_modules: fails when a trimmed path moved or a GPU provider was downloaded", { skip }, (t) => {
  const moved = tree(modules.filter((f) => !f.includes("/win32/")));
  const cuda = tree([...modules, "onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_cuda.so"]);
  t.after(() => [moved, cuda].forEach((root) => rmSync(root, { recursive: true, force: true })));
  assert.match(run(["node-modules", moved, "0"]).stderr, /nothing matches/);
  assert.match(run(["node-modules", cuda, "0"]).stderr, /GPU provider/);
});

test("node_modules: works without the local embedding stack", { skip }, (t) => {
  const root = tree(modules.filter((f) => f.startsWith("node-pty/")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(["node-modules", root, "1"]);
  assert.equal(result.status, 0, result.stderr);
});

test("opencode: drops only the unused baseline build", { skip }, (t) => {
  const used = "opencode-ai/node_modules/opencode-linux-x64/bin/opencode";
  const baseline = "opencode-ai/node_modules/opencode-linux-x64-baseline/bin/opencode";
  const root = tree([used, baseline]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "opencode-ai/bin"), { recursive: true });
  linkSync(join(root, used), join(root, "opencode-ai/bin/opencode.exe"));
  const result = run(["opencode", root], { TRIM_ARCH: "amd64" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(root, used)));
  assert.equal(existsSync(join(root, baseline)), false);
  assert.match(run(["opencode", root], { TRIM_ARCH: "amd64" }).stderr, /nothing matches/);
});
