/** What Home's Now tab shows, worked out from the live stores. Pure and React free: runs under plain node tests. */
import { isErroredSession } from "../../lib/project-status.ts";
import type { DecisionView, ProvidersUsage, SessionSummary, UsageProviderId } from "@/lib/runtime/types";

/** Agents only: shells and removed agents are not on Home. */
const isAgent = (s: SessionSummary) => s.provider !== "shell" && !s.archived;
const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** Failed agents, the latest first. */
export function failedAgents(sessions: readonly SessionSummary[]): SessionSummary[] {
  return sessions.filter((s) => isAgent(s) && isErroredSession(s)).sort((a, b) => time(b.endedAt) - time(a.endedAt));
}

export interface AgentRow { session: SessionSummary; state: string }

function stateText(s: SessionSummary, waiting: boolean): string {
  if (isErroredSession(s)) return "Failed";
  if (waiting) return "Waiting for you";
  if (s.state === "running") return s.activity === "waiting-for-input" ? "Waiting for input" : s.activity === "working" ? "Working" : "Running";
  return s.state === "starting" ? "Starting" : s.state === "sleeping" ? "Sleeping" : "Exited";
}

/** Running agents first, then sleeping, then ended; the latest started first in each. `waiting`: ids of agents with an open request or question. */
export function agentRows(sessions: readonly SessionSummary[], waiting: ReadonlySet<string>): AgentRow[] {
  const rank = (s: SessionSummary) => (s.state === "running" || s.state === "starting" ? 0 : s.state === "sleeping" ? 1 : 2);
  return sessions.filter(isAgent)
    .sort((a, b) => rank(a) - rank(b) || time(b.startedAt ?? b.createdAt) - time(a.startedAt ?? a.createdAt))
    .map((session) => ({ session, state: stateText(session, waiting.has(session.id)) }));
}

const plural = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : "");

/** "2 requests · 1 question". Requests are named on their own: that number is the one in the sidebar, the footer and Permissions. */
export function needsSummary(n: { requests: number; questions: number; failed: number }): string {
  return [plural(n.requests, "request", "requests"), plural(n.questions, "question", "questions"), plural(n.failed, "failed agent", "failed agents")].filter(Boolean).join(" · ");
}

/** Where a question can be answered. One asked in the agent's own terminal: there. Others: the Inbox, or the agent when the Inbox is off. */
export function questionPlace(source: DecisionView["source"], has: { inbox: boolean; session: boolean }): "agent" | "inbox" | null {
  if (source === "native" && has.session) return "agent";
  return has.inbox ? "inbox" : has.session ? "agent" : null;
}

export interface LimitRow { provider: UsageProviderId; label: string; /** Percent used; null when the provider did not say. Never 0 for unknown. */ used: number | null }

const NAME: Record<UsageProviderId, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** One row for each limit of each connected provider. A connected provider without a reading still gets a row, so it does not look unlimited. */
export function limitRows(usage: ProvidersUsage | null): LimitRow[] {
  return (["claude", "codex", "antigravity"] as const).flatMap((provider): LimitRow[] => {
    const item = usage?.[provider];
    if (!item?.connected) return [];
    if (!item.windows.length) return [{ provider, label: NAME[provider], used: null }];
    return item.windows.map((w) => ({ provider, label: `${NAME[provider]}, ${w.label}`, used: Number.isFinite(w.usedPercent) ? Math.max(0, Math.min(100, Math.round(w.usedPercent))) : null }));
  });
}
