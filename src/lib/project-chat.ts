import { useSyncExternalStore } from "react";
import { lastActivity } from "@/lib/bots";
import type { SessionSummary } from "@/lib/runtime/types";

/** The two ways to look at a project: its agents on a canvas, or the conversation with one of them. */
export type ProjectView = "canvas" | "chat";
const KEY = "floq.projectView";
const read = (): ProjectView => { try { return localStorage.getItem(KEY) === "chat" ? "chat" : "canvas"; } catch { return "canvas"; } };

/** `view`: what a project opens in, the one used last. `agents`: agent the chat of a project shows, by project. */
let state: { view: ProjectView; agents: Record<string, string> } = { view: read(), agents: {} };
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) => { state = { ...state, ...next }; for (const fn of [...listeners]) fn(); };
export const useProjectChat = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state, () => state);

export function setProjectView(view: ProjectView) {
  if (view === state.view) return;
  try { localStorage.setItem(KEY, view); } catch { /* storage unavailable: kept until the app closes */ }
  set({ view });
}
export const setChatAgent = (projectId: string, sessionId: string) => { if (state.agents[projectId] !== sessionId) set({ agents: { ...state.agents, [projectId]: sessionId } }); };

/** Agents of a project that can be talked to, the latest first. */
export const projectAgents = (projectId: string, sessions: readonly SessionSummary[]): SessionSummary[] =>
  sessions.filter((s) => s.projectId === projectId && s.provider !== "shell" && !s.archived).sort((a, b) => lastActivity(b) - lastActivity(a));
