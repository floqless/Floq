import type { SessionSummary } from "./runtime/types";

export const TRANSFER_TEXT_LIMIT = 20_000;

export function limitTransferDraft(text: string): string {
  return text.slice(0, TRANSFER_TEXT_LIMIT);
}

export function filterTransferTargets<T extends Pick<SessionSummary, "id" | "title" | "projectId">>(
  sessions: readonly T[],
  projectId: string | null,
  sourceSessionId: string,
  query: string,
): T[] {
  if (!projectId) return [];
  const needle = query.trim().toLocaleLowerCase();
  return sessions.filter((session) =>
    session.id !== sourceSessionId && session.projectId === projectId &&
    (!needle || session.title.toLocaleLowerCase().includes(needle)),
  );
}
