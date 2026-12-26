/** The agents of the sidebar: who waits for the user, then who is there. Pure and React free: runs under plain node tests. */
import { isErroredSession, isWorkingSession } from "./project-status.ts";
import type { SessionSummary } from "@/lib/runtime/types";

export type SidebarAgentState = "request" | "question" | "failed" | "working" | "idle" | "starting" | "sleeping";
export interface SidebarAgent { session: SessionSummary; state: SidebarAgentState }

const RANK: Record<SidebarAgentState, number> = { request: 0, question: 1, failed: 2, working: 3, starting: 3, idle: 4, sleeping: 5 };
const time = (s: SessionSummary) => Date.parse(s.startedAt ?? s.createdAt) || 0;

/** Shells, removed agents and agents that ended normally are not listed (Home and the canvas have them). Within one state the latest started comes first. */
export function sidebarAgents(sessions: readonly SessionSummary[], asks: { requests: ReadonlySet<string>; questions: ReadonlySet<string> }): { waiting: SidebarAgent[]; agents: SidebarAgent[] } {
  const rows: SidebarAgent[] = [];
  for (const session of sessions) {
    if (session.provider === "shell" || session.archived) continue;
    const state: SidebarAgentState | null = asks.requests.has(session.id) ? "request"
      : asks.questions.has(session.id) ? "question"
      : isErroredSession(session) ? "failed"
      : session.state === "running" ? (isWorkingSession(session) ? "working" : "idle")
      : session.state === "starting" || session.state === "sleeping" ? session.state
      : null;
    if (state) rows.push({ session, state });
  }
  rows.sort((a, b) => RANK[a.state] - RANK[b.state] || time(b.session) - time(a.session));
  const waits = (row: SidebarAgent) => row.state === "request" || row.state === "question";
  return { waiting: rows.filter(waits), agents: rows.filter((row) => !waits(row)) };
}
