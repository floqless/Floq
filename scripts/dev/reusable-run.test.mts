import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENGINES, JOBS, candidates, reusableApp } from "../updater/reusable-run.mjs";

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
