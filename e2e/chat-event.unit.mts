import test from "node:test";
import assert from "node:assert/strict";
import { chatEvent } from "../src/components/inbox/chat-event.ts";
import { formatApprovalLine, formatRequesterNotice, neutralizeApprovalMarker } from "../runtime/src/approvalText.ts";

const id = "A".repeat(26);
const session = "00000000-0000-4000-8000-000000000001";
const input = { id, action: 'Check "staging" logs', validUntil: Date.UTC(2027,0,1,5,18), forTarget: { name: "Reviewer" } };
test("direct, forwarded, redacted and automatic approval history", () => {
  for (const decision of ["granted", "denied"] as const) {
    for (const format of [formatApprovalLine, formatRequesterNotice]) {
      const raw = format({ ...input, decision });
      for (const text of [raw, neutralizeApprovalMarker(raw)]) {
        const event = chatEvent(text);
        assert.equal(event?.body, input.action);
        assert.equal(event?.label, decision === "granted" ? "Approved" : "Denied");
        assert.equal(event?.agent, format === formatRequesterNotice ? "Reviewer" : undefined);
      }
    }
  }
  const automatic = formatApprovalLine({ ...input, decision: "granted", automatic: true });
  assert.equal(chatEvent(automatic)?.label, "Auto-approved");
  assert.equal(chatEvent("Example: " + automatic), null);
  assert.equal(chatEvent(automatic.slice(0,-1) + "B"), null);
});
test("subagent reports preserve status, agent, percentage and message", () => {
  for (const status of ["WORKING 45%", "DONE", "BLOCKED", "QUESTION"]) {
    const tail = status === "QUESTION" ? 'answer with: floq ask ' + session + ' "..." --no-wait' : 'details: floq watch ' + session;
    const event = chatEvent('[Floq ' + status + ' from subagent QA (' + session + ')] Check -- tests -- ' + tail);
    assert.equal(event?.label.toUpperCase(), status);
    assert.equal(event?.agent, "QA");
    assert.equal(event?.body, "Check -- tests");
  }
});
test("decision and system notices", () => {
  for (const status of ["ANSWERED", "CANCELLED", "EXPIRED"]) {
    const tail = status === "ANSWERED" ? "Yes (full text: floq decision status " + session + ")" : "no answer. Check with: floq decision status " + session;
    assert.equal(chatEvent("[FLOQ DECISION " + session + " " + status + "] Ready? -> " + tail)?.label, "Decision " + status.toLowerCase());
  }
  assert.equal(chatEvent("[Floq] Runtime restarted")?.body, "Runtime restarted");
  assert.equal(chatEvent("[Floq DONE] incomplete"), null);
});
