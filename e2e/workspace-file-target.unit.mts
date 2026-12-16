// Run: node --experimental-strip-types --test e2e/workspace-file-target.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { workspaceFileCreateParent, workspaceFileCreateTarget } from "../src/lib/workspace-file-target.ts";

test("new-item target resolves folders to themselves and files to their parent", () => {
  assert.equal(workspaceFileCreateParent({ path: "project\nsrc/components", type: "dir" }, "project\n"), "project\nsrc/components");
  assert.equal(workspaceFileCreateParent({ path: "project\nsrc/index.ts", type: "file" }, "project\n"), "project\nsrc");
  assert.equal(workspaceFileCreateParent({ path: "project\nREADME.md", type: "file" }, "project\n"), "project\n");
  assert.equal(workspaceFileCreateParent(null, "project\n"), "project\n");
});

test("toolbar target prefers cursor then selection and falls back to root", () => {
  const folder = { path: "project\nsrc", type: "dir" as const };
  const file = { path: "project\nREADME.md", type: "file" as const };
  const entries = [folder, file];
  assert.equal(workspaceFileCreateTarget(null, folder.path, file.path, entries), folder);
  assert.equal(workspaceFileCreateTarget(null, null, file.path, entries), file);
  assert.equal(workspaceFileCreateTarget(null, null, null, entries), null);
  assert.equal(workspaceFileCreateTarget(folder, null, file.path, entries), folder);
});
