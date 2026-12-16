import type { WorkspaceTarget } from "./changes-tab";
import type { RuntimeDataTarget } from "@/lib/runtime/client";

/** Prefer the established session endpoints; use project/workspace endpoints when no agent represents the folder. */
export function panelWorkspaceTarget(input: { id: string; label: string; branch: string | null; projectId: string; workspaceId?: string; sessionId?: string }): WorkspaceTarget {
  return input.sessionId
    ? { id: input.id, label: input.label, branch: input.branch, sessionId: input.sessionId }
    : { id: input.id, label: input.label, branch: input.branch, projectId: input.projectId, ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}) };
}

export function workspaceRequestTarget(target: WorkspaceTarget): RuntimeDataTarget {
  return target.sessionId ?? { projectId: target.projectId ?? target.id, workspaceId: target.workspaceId };
}
