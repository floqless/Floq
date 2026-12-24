/** Requests that wait for the user's answer, from the approval and port stores, in one list. Pure and React free: runs under plain node tests. */
import type { ApprovalItem } from "@/lib/approvals";
import type { PortRequestItem } from "@/lib/port-requests";

export interface WaitingRequest {
  kind: "approval" | "port";
  id: string;
  /** The agent (or plugin) that asks. */
  name: string;
  /** Session to draw the avatar of; null for a plugin. */
  sessionId: string | null;
  /** What it wants, as it was written. */
  action: string;
  /** Local time (epoch ms) at which the runtime drops the request. */
  deadline: number;
}

/** Several lists read as one: false when any could not be read, null while one is still missing. */
export const allKnown = (...parts: (boolean | null)[]): boolean | null => (parts.includes(false) ? false : parts.includes(null) ? null : true);

/** Answerable requests only, the one that expires first at the top. */
export function waitingRequests(approvals: readonly ApprovalItem[], ports: readonly PortRequestItem[]): WaitingRequest[] {
  return [
    ...approvals.filter((item) => item.state === "pending").map(({ approval, deadline }): WaitingRequest => ({
      kind: "approval", id: approval.id, name: approval.requester.name,
      sessionId: approval.requester.kind === "plugin" ? null : approval.requester.id, action: approval.action, deadline,
    })),
    ...ports.filter((item) => item.state === "pending").map(({ request, deadline }): WaitingRequest => ({
      kind: "port", id: request.id, name: request.agentName, sessionId: request.sessionId,
      action: `Open ${request.protocol.toUpperCase()} port ${request.port} on this computer${request.purpose ? `: ${request.purpose}` : ""}`, deadline,
    })),
  ].sort((a, b) => a.deadline - b.deadline);
}

/** "Expires in 40 s", "Expires in 3 min". Rounded up, so it never promises more than a minute too much and never shows 0 while pending. */
export function expiresIn(deadline: number, now: number): string {
  const seconds = Math.max(1, Math.ceil((deadline - now) / 1000));
  return seconds < 60 ? `Expires in ${seconds} s` : `Expires in ${Math.ceil(seconds / 60)} min`;
}
