import type { ModelDecision, SessionSummary } from "./runtime/types";

/** Badge text: only the pick ("Auto → opus"); the reason goes in the tooltip via formatModelDecision. */
export function shortModelDecision(decision: ModelDecision): string {
  return "Auto → " + (decision.model ?? "CLI default");
}

/** The routing badge is hidden on a top-level orchestrator the user started: its model was the user's own choice of role default. */
export function modelDecisionVisible(session: Pick<SessionSummary, "modelDecision" | "role" | "parentSessionId">): boolean {
  if (!session.modelDecision) return false;
  return !(session.role === "orchestrator" && !session.parentSessionId);
}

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
