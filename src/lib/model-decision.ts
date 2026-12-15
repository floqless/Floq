import type { ModelDecision } from "./runtime/types";

/** Mirrors `formatDecision` in `runtime/src/plugins/modelAdvisor.ts`. */
export function formatModelDecision(decision: ModelDecision): string {
  return describePick(decision) + (decision.adaptive ? "; from your outcomes: " + decision.adaptive : "");
}

function describePick(decision: ModelDecision): string {
  const model = decision.model ?? "CLI default";
  if (decision.confidence === null) {
    const why = decision.advisor ? "; " + decision.advisor + " " + decision.reason : "";
    return "Auto → " + model + " (role default" + why + ")";
  }
  const parts = [
    model,
    decision.finalTier,
    decision.effort ? "effort " + decision.effort + (decision.effortApplied === false ? " (not applied)" : "") : null,
  ].filter(Boolean);
  return (
    "Auto → " +
    parts.join(" · ") +
    " (" +
    decision.advisor +
    " " +
    decision.confidence.toFixed(2) +
    (decision.reason === "advice" ? "" : ", " + decision.reason) +
    ")"
  );
}
