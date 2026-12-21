import test from "node:test";
import assert from "node:assert/strict";
import { artifactsFolderFor, freeFileName, safeDownloadName } from "../dist/image/floq-browserd-core.mjs";

test("downloads go to the owning project's Artifacts folder, or the default one", () => {
  assert.equal(artifactsFolderFor("5f0c3d9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f"), "Artifacts/5f0c3d9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f");
  assert.equal(artifactsFolderFor("none"), "Artifacts/default");
  assert.equal(artifactsFolderFor(undefined), "Artifacts/default");
  assert.equal(artifactsFolderFor("../../etc"), "Artifacts/default");
});

test("a page cannot pick a path or a hidden name for the saved file", () => {
  assert.equal(safeDownloadName("../../etc/passwd"), "passwd");
  assert.equal(safeDownloadName("C:\\temp\\fatura.pdf"), "fatura.pdf");
  assert.equal(safeDownloadName("..bashrc"), "bashrc");
  assert.equal(safeDownloadName("a\u0000b\nc.txt"), "abc.txt");
  assert.equal(safeDownloadName(""), "download");
  assert.equal(safeDownloadName("x".repeat(500)).length, 200);
});

test("a name that is taken gets a numbered sibling", () => {
  const taken = new Set(["report.pdf", "report (1).pdf", "notes"]);
  assert.equal(freeFileName("fresh.pdf", (n) => taken.has(n)), "fresh.pdf");
  assert.equal(freeFileName("report.pdf", (n) => taken.has(n)), "report (2).pdf");
  assert.equal(freeFileName("notes", (n) => taken.has(n)), "notes (1)");
});
