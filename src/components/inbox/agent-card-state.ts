// Final state of a decision / approval card in an agent conversation. Pure, so the mapping is unit-tested (e2e/agent-card-state.unit.mts).
export type CardState = "pending" | "approved" | "denied" | "expired" | "answered" | "closed";

/** Maps every status word the runtime, the live stores and the stored timeline use onto one card state. null = not a final word (still pending or unknown). */
export function finalStateOf(status: string | null | undefined): CardState | null {
  switch ((status ?? "").toLowerCase()) {
    case "allowed": case "allow": case "granted": case "approved": case "consumed": return "approved";
    case "denied": case "deny": case "rejected": return "denied";
    case "expired": case "timeout": case "timed_out": return "expired";
    case "answered": case "resolved": case "delivered": return "answered";
    case "cancelled": case "canceled": case "closed": return "closed";
    default: return null;
  }
}

export interface ApprovalStateInput {
  /** The inbox row still says pending. */
  itemPending: boolean;
  /** The live approvals store state, when the approval is still tracked there. */
  live?: string | null;
  /** What this card did itself (the user clicked, or the runtime answered 404/409). */
  outcome?: string | null;
  /** The status stored on the conversation entry. */
  recorded?: string | null;
  /** Epoch ms the request expires, and the current epoch ms. */
  deadline?: number | null;
  now?: number;
}

/** Only "pending" may show Deny / Allow once: a finished, expired or consumed request shows its final state instead. */
export function approvalCardState(input: ApprovalStateInput): CardState {
  const final = finalStateOf(input.outcome) ?? finalStateOf(input.recorded) ?? finalStateOf(input.live);
  if (final) return final === "answered" ? "closed" : final;
  if (!input.itemPending) return "closed";
  if (input.deadline != null && input.now != null && Number.isFinite(input.deadline) && input.now >= input.deadline) return "expired";
  return "pending";
}

export interface DecisionStateInput { itemPending: boolean; status?: string | null; recorded?: string | null }

export function decisionCardState(input: DecisionStateInput): CardState {
  const final = finalStateOf(input.status) ?? finalStateOf(input.recorded);
  if (final) return final === "approved" ? "answered" : final;
  return input.itemPending ? "pending" : "answered";
}

export function cardStateLabel(state: CardState): string {
  switch (state) {
    case "pending": return "Needs you";
    case "approved": return "Approved";
    case "denied": return "Denied";
    case "expired": return "Expired";
    case "answered": return "Answered";
    default: return "Closed";
  }
}

/** How a request that is already gone ended, as the runtime says it ("closed" when it does not say). */
export function endedStatus(error: unknown): string {
  const status = (error as { details?: { status?: unknown } } | null)?.details?.status;
  return typeof status === "string" ? status : "closed";
}

/** The runtime answers 404 / 409 "no longer pending (it may have expired)" for a request that is already gone. */
export function isGoneError(message: string): boolean {
  return /no longer pending|may have expired|not[ _]pending|not found|\b(404|409)\b|already (expired|answered)/i.test(message);
}
