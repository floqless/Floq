import test from "node:test";
import assert from "node:assert/strict";
import { approvalCardState, cardStateLabel, decisionCardState, finalStateOf, isGoneError } from "../src/components/inbox/agent-card-state.ts";

test("status words map to final states", () => {
  assert.equal(finalStateOf("granted"), "approved");
  assert.equal(finalStateOf("consumed"), "approved");
  assert.equal(finalStateOf("denied"), "denied");
  assert.equal(finalStateOf("expired"), "expired");
  assert.equal(finalStateOf("cancelled"), "closed");
  assert.equal(finalStateOf("pending"), null);
  assert.equal(finalStateOf(null), null);
});

test("a pending approval keeps its buttons only while it can still be answered", () => {
  assert.equal(approvalCardState({ itemPending: true, live: "pending", now: 1, deadline: 10 }), "pending");
  assert.equal(approvalCardState({ itemPending: true, now: 10, deadline: 10 }), "expired");
  assert.equal(approvalCardState({ itemPending: true, live: "expired" }), "expired");
  assert.equal(approvalCardState({ itemPending: true, recorded: "expired" }), "expired");
});

test("the card's own outcome and stored status win over a stale pending row", () => {
  assert.equal(approvalCardState({ itemPending: true, outcome: "allowed" }), "approved");
  assert.equal(approvalCardState({ itemPending: true, outcome: "expired", live: "pending" }), "expired");
  assert.equal(approvalCardState({ itemPending: true, recorded: "denied" }), "denied");
  assert.equal(approvalCardState({ itemPending: false }), "closed");
});

test("decisions end as answered, or closed when cancelled", () => {
  assert.equal(decisionCardState({ itemPending: true }), "pending");
  assert.equal(decisionCardState({ itemPending: false }), "answered");
  assert.equal(decisionCardState({ itemPending: true, status: "answered" }), "answered");
  assert.equal(decisionCardState({ itemPending: true, recorded: "cancelled" }), "closed");
  assert.equal(decisionCardState({ itemPending: true, status: "expired" }), "expired");
});

test("labels and the gone-request error", () => {
  assert.equal(cardStateLabel("approved"), "Approved");
  assert.equal(cardStateLabel("expired"), "Expired");
  assert.equal(isGoneError("That approval request is no longer pending (it may have expired)"), true);
  assert.equal(isGoneError("Network down"), false);
});
