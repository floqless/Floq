import { useSyncExternalStore } from "react";
import { lastActivity } from "@/lib/bots";
import type { SessionSummary } from "@/lib/runtime/types";

/** The two ways to look at a project: its agents on a canvas, or the group chat with all of them. */
export type ProjectView = "canvas" | "chat";
const KEY = "floq.projectView.v2";
const read = (): ProjectView => { try { return localStorage.getItem(KEY) === "canvas" ? "canvas" : "chat"; } catch { return "chat"; } };

/** `view`: what a project opens in, the one used last. `agents`: whose own chat a project shows instead of the group, by project. `from`: the group a bot's page was opened from. */
let state: { view: ProjectView; agents: Record<string, string | null>; from: { botId: string; projectId: string } | null } = { view: read(), agents: {}, from: null };
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) => { state = { ...state, ...next }; for (const fn of [...listeners]) fn(); };
export const useProjectChat = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state, () => state);

export function setProjectView(view: ProjectView) {
  if (view === state.view) return;
  try { localStorage.setItem(KEY, view); } catch { /* storage unavailable: kept until the app closes */ }
  set({ view });
}
/** Null goes back to the group. */
export const setChatAgent = (projectId: string, sessionId: string | null) => { if ((state.agents[projectId] ?? null) !== sessionId) set({ agents: { ...state.agents, [projectId]: sessionId } }); };

/** The page of a bot leads back to the group it was opened from; null when it was opened on its own. */
export const cameFromGroup = (from: { botId: string; projectId: string } | null) => { if (from || state.from) set({ from }); };

/** Agents of a project that can be talked to, the latest first. */
export const projectAgents = (projectId: string, sessions: readonly SessionSummary[]): SessionSummary[] =>
  sessions.filter((s) => s.projectId === projectId && s.provider !== "shell" && !s.archived).sort((a, b) => lastActivity(b) - lastActivity(a));
