import { useEffect, useSyncExternalStore } from "react";
import { subscribeConnect, subscribeFrames } from "@/lib/runtime/event-frames";
import type { RuntimeClient } from "@/lib/runtime/client";
import type { InboxItem, ProviderId } from "@/lib/runtime/types";
import type { AgentActivity, TranscriptEntry } from "@/components/inbox/transcript-model";
import { countUnread, keepEnded, markItemsRead, upsertInboxItem, type InboxFilter } from "@/components/inbox/inbox-model";

export interface InboxStoreState {
  items: InboxItem[];
  /** null before first check, false when GET /v1/inbox returns 404 or client lacks it, true when supported. */
  supported: boolean | null;
  loading: boolean;
  error: string;
  /** Row open in the Inbox view; kept here so the view can be unmounted, and so links can open a row. */
  selected: string | null;
  filter: InboxFilter;
}

const INITIAL: InboxStoreState = {
  items: [],
  supported: null,
  loading: false,
  error: "",
  selected: null,
  filter: "all",
};

let state: InboxStoreState = INITIAL;
const listeners = new Set<() => void>();

function set(next: Partial<InboxStoreState>) {
  state = { ...state, ...next };
  for (const fn of [...listeners]) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useInboxStore(): InboxStoreState & { unread: number } {
  const s = useSyncExternalStore(subscribe, () => state, () => INITIAL);
  return { ...s, unread: s.supported ? countUnread(s.items) : 0 };
}

/** Unread count for the Inbox row of the sidebar. */
export function useInboxBadge(): number {
  return useInboxStore().unread;
}

/** Opens a row of the Inbox (see inbox-model `agentRowId`). The caller navigates to the "inbox" view. */
export function selectInboxRow(rowId: string | null): void {
  set({ selected: rowId });
}
export function setInboxFilter(filter: InboxFilter): void {
  set({ filter });
}

export interface AgentChatMessage {
  id: string;
  kind: string;
  eventKind: string | null;
  body: string;
  status: string | null;
  direction: "user" | "agent" | null;
  createdAt: string;
  data: Record<string, unknown> | null;
}
/** A message of the user as the runtime stores it, shown before the runtime sends the list. */
export const sentMessage = (body: string, saved?: { id: string; createdAt: string } | null): AgentChatMessage => ({
  id: saved?.id ?? "sending", kind: "message", eventKind: null, body, status: null, direction: "user", createdAt: saved?.createdAt ?? new Date().toISOString(), data: null,
});
/** The conversation an agent's own CLI recorded. `status` is null until the runtime answered; `cut`: older entries were left out. */
export interface AgentTranscript { entries: TranscriptEntry[]; status: AgentActivity | null; stamp: string | null; cut: boolean; depth: number }
/** What the Inbox shows at once when it opens again: drafts and the last messages per agent. Memory only, dropped with the account or organization. */
export const inboxMemory = {
  drafts: new Map<string, string>(),
  chats: new Map<string, { messages: AgentChatMessage[]; provider: ProviderId | null }>(),
  transcripts: new Map<string, AgentTranscript>(),
};

export function applyInboxFrame(frame: unknown): void {
  if (!frame || typeof frame !== "object") return;
  const f = frame as Record<string, unknown>;
  if (f.type === "inbox" && f.item && typeof f.item === "object") {
    set({ supported: true, error: "", items: upsertInboxItem(state.items, f.item as InboxItem) });
    return;
  }
  if (f.type === "inbox-snapshot" && Array.isArray(f.items)) {
    set({
      supported: f.supported !== false,
      loading: false,
      error: "",
      items: [...(f.items as InboxItem[])],
    });
    return;
  }
  if (f.type === "inbox-read" && (f.ids === "all" || Array.isArray(f.ids))) {
    set({ items: markItemsRead(state.items, f.ids as string[] | "all") });
    return;
  }
  if (f.type === "decision-resolved" && typeof f.id === "string") {
    const targetId = `d:${f.id}`;
    if (state.items.some((x) => x.id === targetId && x.pending)) {
      set({ items: state.items.map((x) => (x.id === targetId ? { ...x, pending: false, ...(typeof f.status === "string" ? { status: f.status } : {}) } : x)) });
    }
    return;
  }
  if (f.type === "approval-resolved" && typeof f.id === "string") {
    const targetId = `a:${f.id}`;
    if (state.items.some((x) => x.id === targetId && x.pending)) {
      set({ items: state.items.map((x) => (x.id === targetId ? { ...x, pending: false, ...(typeof f.status === "string" ? { status: f.status } : {}) } : x)) });
    }
    return;
  }
  if (f.type === "notification-read" && (f.ids === "all" || Array.isArray(f.ids))) {
    const ids = f.ids === "all" ? state.items.filter((x) => x.kind === "notification").map((x) => x.id) : (f.ids as string[]).map((id) => `n:${id}`);
    if (ids.length) set({ items: markItemsRead(state.items, ids) });
  }
}

/** Drops items the user dismissed (notices cleared from the thread). */
export function removeInboxItems(ids: string[]): void {
  const gone = new Set(ids);
  if (state.items.some((x) => gone.has(x.id))) set({ items: state.items.filter((x) => !gone.has(x.id)) });
}

export function patchInboxItemState(id: string, patch: Partial<InboxItem>): void {
  if (!state.items.some((x) => x.id === id)) return;
  set({ items: state.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
}

export function clearInboxStore(): void {
  state = INITIAL;
  inboxMemory.drafts.clear();
  inboxMemory.chats.clear();
  inboxMemory.transcripts.clear();
  for (const fn of [...listeners]) fn();
}

const isNotFound = (err: unknown): boolean => {
  const e = err as { status?: unknown; code?: unknown } | null;
  return e?.status === 404 || e?.code === "http_404" || e?.code === "not_found";
};

export async function refreshInbox(client: Pick<RuntimeClient, "inbox"> | null | undefined): Promise<void> {
  if (!client || typeof client.inbox !== "function") {
    set({ supported: false, loading: false, error: "", items: [] });
    return;
  }
  set({ loading: true });
  try {
    const items = await client.inbox({ limit: 100 });
    set({ supported: true, loading: false, error: "", items: items.map((x) => keepEnded(state.items, x)) });
  } catch (err) {
    if (isNotFound(err)) {
      set({ supported: false, loading: false, error: "", items: [] });
    } else {
      set({ loading: false, error: err instanceof Error ? err.message : "Could not load the inbox." });
    }
  }
}

export async function markInboxItemsRead(client: Pick<RuntimeClient, "inboxRead"> | null | undefined, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const unreadIds = ids.filter((id) => state.items.some((x) => x.id === id && !x.read));
  if (unreadIds.length === 0) return;
  set({ items: markItemsRead(state.items, unreadIds) });
  if (client && typeof client.inboxRead === "function") {
    try { await client.inboxRead(unreadIds); } catch { /* optimistic; sync reconciles */ }
  }
}

export async function markAllInboxItemsRead(client: Pick<RuntimeClient, "inboxReadAll"> | null | undefined): Promise<void> {
  if (!state.items.some((x) => !x.read)) return;
  set({ items: markItemsRead(state.items, "all") });
  if (client && typeof client.inboxReadAll === "function") {
    try { await client.inboxReadAll(); } catch { /* optimistic; sync reconciles */ }
  }
}

/** Keeps the Inbox in sync with GET /v1/inbox and the live frames of the events socket. Mounted once, in App. */
export function useInboxSync(client: RuntimeClient | null): void {
  useEffect(() => {
    if (!client) return;
    const sync = () => void refreshInbox(client);
    sync();
    const offFrames = subscribeFrames(applyInboxFrame);
    const offConnect = subscribeConnect(sync);
    // Another account, runtime or organization starts empty.
    return () => { offFrames(); offConnect(); clearInboxStore(); };
  }, [client]);
}
