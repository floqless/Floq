import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENGINES, JOBS, KINDS, candidates, hashOf, newestFirst, parseTag, releaseWith, reusableApp } from "../updater/plan.mjs";

const sha = "4a82807aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const run = { id: 1, head_sha: sha, event: "push", head_branch: "main", conclusion: "success" };
const jobs = JOBS.map((name) => ({ name, conclusion: "success" }));
const artifacts = [...ENGINES, "floq-windows-1.0.123-4a82807"].map((name) => ({ name, expired: false }));

test("only a finished push of this commit to main can be released", () => {
  assert.deepEqual(candidates([run], sha), [run]);
  for (const other of [{ head_sha: "b".repeat(40) }, { event: "pull_request" }, { event: "workflow_dispatch" }, { head_branch: "v1.0.123" }, { conclusion: "failure" }, { conclusion: null }])
    assert.deepEqual(candidates([{ ...run, ...other }], sha), []);
});

test("a run is reused only with every job done and every file kept", () => {
  assert.equal(reusableApp(jobs, artifacts, sha), "floq-windows-1.0.123-4a82807");
  for (const name of JOBS) assert.equal(reusableApp(jobs.map((job) => (job.name === name ? { ...job, conclusion: "skipped" } : job)), artifacts, sha), null, name);
  for (const { name } of artifacts) assert.equal(reusableApp(jobs, artifacts.map((a) => (a.name === name ? { ...a, expired: true } : a)), sha), null, name);
  assert.equal(reusableApp(jobs, [...artifacts.slice(0, 2), { name: "floq-windows-1.0.123-0000000", expired: false }], sha), null);
});

test("the names are those of the workflow", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/build-windows.yml", import.meta.url), "utf8");
  for (const name of [...JOBS, ...ENGINES]) assert.ok(workflow.includes(`name: ${name}`), name);
});

test("the tag says which engines are built", () => {
  assert.deepEqual(parseTag("v1.0.123"), { version: "1.0.123", builds: KINDS });
  assert.deepEqual(parseTag("v1.0.123-native").builds, ["native"]);
  assert.deepEqual(parseTag("v1.0.123-wsl-native").builds, ["native", "wsl"]);
  assert.deepEqual(parseTag("v1.0.123-docker").builds, ["docker"]);
  for (const bad of ["v1.0.123-dcoker", "v1.0", "1.0.123", "v1.0.123-", "v1.0.123-native\nrun=1"]) assert.throws(() => parseTag(bad), /Not a release tag/);
});

test("an engine that is not built comes from the newest release that has it", () => {
  const release = (tag_name: string, ...names: string[]) => ({ tag_name, draft: false, assets: names.map((name) => ({ name })) });
  const releases = newestFirst([release("updater"), release("v1.0.9-native", "native"), release("v1.0.10-wsl", "wsl"), release("v1.0.11", "native", "wsl"), { ...release("v1.0.12", "native"), draft: true }], "v1.0.11");
  assert.deepEqual(releases.map((r) => r.tag_name), ["v1.0.10-wsl", "v1.0.9-native"]);
  assert.equal(releaseWith(releases, ["native"]), "v1.0.9-native");
  assert.equal(releaseWith(releases, ["docker"]), null);
  const hash = "ab".repeat(32);
  assert.equal(hashOf(`${hash}  floq-base.tar.gz\n`, "floq-base.tar.gz"), hash);
  assert.throws(() => hashOf(`\\${hash.slice(1)}  floq-base.tar.gz\n`, "floq-base.tar.gz"));
});

test("a tag takes main's engines, and main's app only when it was built for that tag", async () => {
  const { takeFromMain, engineOutputs } = await import("../updater/plan.mjs");
  const none = { run: "", app: "" };
  assert.deepEqual(takeFromMain("v1.2.3-native-wsl", 7, "app", true), { "native-run": 7, "wsl-run": 7, run: 7, app: "app", "hashes-from": "" });
  assert.deepEqual(takeFromMain("v1.2.3-native-wsl", 7, "app", false), { ...none, "native-run": 7, "wsl-run": 7, "hashes-from": "app" });
  assert.deepEqual(takeFromMain("v1.2.3-native", 7, "app", true), { ...none, "native-run": 7, "wsl-run": "", "hashes-from": "app" });
  assert.deepEqual(takeFromMain("v1.2.3", 7, "app", true), { ...none, "native-run": 7, "wsl-run": 7, "hashes-from": "app" });
  assert.deepEqual(takeFromMain("v1.2.3-docker", 7, "app", true), { ...none, "native-run": "", "wsl-run": "", "hashes-from": "" });
  const sums = `${"a".repeat(64)}  floq-native-windows.tar.gz\n${"b".repeat(64)}  floq-base.tar.gz\n${"c".repeat(64)}  floq-data.tar.gz\n`;
  assert.deepEqual(engineOutputs(sums, { tag: "v1.2.3-native", native: "7", wsl: "" }), { "native-release": "v1.2.3-native", "native-sha256": "a".repeat(64) });
  assert.equal(engineOutputs(sums, { tag: "v1.2.3-wsl", native: "", wsl: "7" })["wsl-base-id"], "b".repeat(12));
  assert.throws(() => engineOutputs("", { tag: "v1.2.3-native", native: "7", wsl: "" }));
});
