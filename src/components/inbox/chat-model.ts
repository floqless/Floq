// Pure rules of an agent conversation. Dependency-free so Node unit tests can import it (e2e/agent-chat-text.unit.mts).
import { normalizeAgentText, splitRelayedMessage } from "./agent-text.ts";

export interface ChatMessage {
  id: string; kind: string; eventKind: string | null; body: string; status: string | null;
  direction: "user" | "agent" | null; createdAt: string; data: Record<string, unknown> | null;
}

export type ChatBlock<T extends ChatMessage> =
  | { type: "request" | "mine" | "agent"; id: string; at: string; message: T }
  | { type: "relayed"; id: string; at: string; message: T; from: string; fromId: string | null }
  /** Reports of work in progress, one after the other: one line that opens. */
  | { type: "work"; id: string; at: string; messages: T[] };

/** What each message is shown as. Reports with the status "working" that follow each other are folded together. */
export function chatBlocks<T extends ChatMessage>(messages: readonly T[]): ChatBlock<T>[] {
  const blocks: ChatBlock<T>[] = [];
  for (const message of messages) {
    const base = { id: message.id, at: message.createdAt, message };
    if (message.kind === "decision" || message.kind === "approval") { blocks.push({ type: "request", ...base }); continue; }
    if (message.direction === "user") { blocks.push({ type: "mine", ...base }); continue; }
    if (message.kind === "progress" && message.status === "working" && message.eventKind !== "question") {
      const last = blocks[blocks.length - 1];
      if (last?.type === "work") last.messages.push(message);
      else blocks.push({ type: "work", id: message.id, at: message.createdAt, messages: [message] });
      continue;
    }
    const from = (typeof message.data?.fromTitle === "string" && message.data.fromTitle) || splitRelayedMessage(normalizeAgentText(message.body || "")).from;
    if (from) blocks.push({ type: "relayed", ...base, from, fromId: typeof message.data?.fromId === "string" ? message.data.fromId : null });
    else blocks.push({ type: "agent", ...base });
  }
  return blocks;
}

/** "git push origin main" is a command; "Restart the shop server" is a sentence. A command starts with a lower-case program name or a path. */
export const looksLikeCommand = (action: string): boolean => /^(?:\$\s*)?(?:\.{0,2}\/)?[a-z][\w.-]*(?:\s+\S|$)/.test(action.trim()) && !/[.!?]$/.test(action.trim());

/** The next row that waits, after the open one, starting over at the end. Null when nothing else waits. */
export function nextWaiting<T extends { rowId: string }>(rows: readonly T[], current: string | null): T | null {
  const at = rows.findIndex((row) => row.rowId === current);
  const next = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0))].find((row) => row.rowId !== current);
  return next ?? null;
}
