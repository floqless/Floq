import { test } from "node:test";
import assert from "node:assert/strict";
import { formatModelDecision, modelDecisionVisible, shortModelDecision } from "../src/lib/model-decision.ts";

const d = { model: "opus", confidence: null, advisor: "jev-router", reason: "no-advice" } as any;

test("badge text is only the pick, the reason stays in the tooltip text", () => {
  assert.equal(shortModelDecision(d), "Auto → opus");
  assert.match(formatModelDecision(d), /role default; jev-router no-advice/);
  assert.equal(shortModelDecision({ ...d, model: null }), "Auto → CLI default");
});

test("hidden on the top-level orchestrator the user started, shown on recruits", () => {
  assert.equal(modelDecisionVisible({ modelDecision: d, role: "orchestrator", parentSessionId: null }), false);
  assert.equal(modelDecisionVisible({ modelDecision: d, role: "orchestrator", parentSessionId: "p" }), true);
  assert.equal(modelDecisionVisible({ modelDecision: d, role: "implementer", parentSessionId: null }), true);
  assert.equal(modelDecisionVisible({ modelDecision: null, role: "implementer", parentSessionId: "p" }), false);
});
