import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertPulled, releaseImage } from "../dist/selfUpdate.js";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("a release maps to the image its workflow publishes", () => {
  assert.equal(releaseImage("floqless/Floq", "v1.0.99"), "ghcr.io/floqless/floq-runtime:1.0.99");
  assert.throws(() => releaseImage("floqless/Floq", "latest"));
  assert.throws(() => releaseImage("floqless/Floq/../x", "v1.0.0"));
  assert.match(read("../../.github/workflows/release-runtime.yml"), /ghcr\.io\/floqless\/floq-runtime:\$\{\{ steps\.version\.outputs\.version \}\}/);
});

test("a pull error inside Docker's 200 progress stream is an error", () => {
  assert.doesNotThrow(() => assertPulled('{"status":"Pulling"}\nnot json\n'));
  assert.throws(() => assertPulled('{"status":"Pulling"}\n{"error":"manifest unknown"}\n'), /manifest unknown/);
});

test("docker-compose.yml runs the published image and never builds", () => {
  const compose = read("../docker-compose.yml");
  assert.match(compose, /image: ghcr\.io\/floqless\/floq-runtime:\$\{FLOQ_VERSION:-latest\}\n\s+pull_policy: always/);
  assert.doesNotMatch(compose, /^\s+build:/m);
});
