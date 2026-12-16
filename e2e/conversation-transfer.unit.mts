import test from "node:test";
import assert from "node:assert/strict";
import { filterTransferTargets, limitTransferDraft, TRANSFER_TEXT_LIMIT } from "../src/lib/conversation-transfer.ts";

test("transfer drafts are limited to the runtime's 20,000 character cap", () => {
  assert.equal(limitTransferDraft("x".repeat(TRANSFER_TEXT_LIMIT + 4)).length, TRANSFER_TEXT_LIMIT);
  assert.equal(limitTransferDraft(" reviewed "), " reviewed ");
});

test("transfer target search only returns other agents in the same project", () => {
  const sessions = [
    { id: "source", title: "Current", projectId: "p1", state: "running" },
    { id: "target", title: "Target Agent", projectId: "p1", state: "sleeping" },
    { id: "other-project", title: "Target Agent", projectId: "p2", state: "running" },
  ];
  assert.deepEqual(filterTransferTargets(sessions, "p1", "source", "target"), [sessions[1]]);
});
