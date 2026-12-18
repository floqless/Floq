import { useEffect, useSyncExternalStore } from "react";
import { subscribeConnect, subscribeFrames } from "@/lib/runtime/event-frames";
import type { RuntimeClient } from "@/lib/runtime/client";
import type { InboxItem } from "@/lib/runtime/types";
import { subscribePluginEvent } from "@/plugins/events";
import { countFloqUnread, markItemsRead, upsertInboxItem } from "@/plugins/whatsapp/inbox-model";

export interface WaAccountUnread {
  session: string;
  unread: number;
}

export interface InboxStoreState {
  floqItems: InboxItem[];
  /** null before first check, false when GET /v1/inbox returns 404 or client lacks it, true when supported. */
  floqSupported: boolean | null;
  floqLoading: boolean;
  floqError: string;
  waActiveSession: string | null;
  waActiveUnread: number | null;
  waAccounts: WaAccountUnread[];
}

export type InboxFrame =
  | { type: "inbox"; item: InboxItem }
  | { type: "inbox-snapshot"; items: InboxItem[]; supported?: boolean }
  | { type: "inbox-read"; ids: string[] | "all" };

const INITIAL: InboxStoreState = {
  floqItems: [],
  floqSupported: null,
  floqLoading: false,
  floqError: "",
  waActiveSession: null,
  waActiveUnread: null,
  waAccounts: [],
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

export function computeWhatsAppUnread(s: Pick<InboxStoreState, "waAccounts" | "waActiveSession" | "waActiveUnread">): number {
  if (s.waAccounts.length === 0) return Math.max(0, s.waActiveUnread ?? 0);
  let total = 0;
  let sawActive = false;
  for (const a of s.waAccounts) {
    if (s.waActiveSession !== null && a.session === s.waActiveSession && s.waActiveUnread !== null) {
      total += Math.max(0, s.waActiveUnread);
      sawActive = true;
    } else {
      total += Math.max(0, a.unread || 0);
    }
  }
  if (!sawActive && s.waActiveUnread !== null) total += Math.max(0, s.waActiveUnread);
  return total;
}

export function useInboxStore(): InboxStoreState & { waUnread: number; floqUnread: number; totalUnread: number } {
  const s = useSyncExternalStore(subscribe, () => state, () => INITIAL);
  const waUnread = computeWhatsAppUnread(s);
  const floqUnread = s.floqSupported ? countFloqUnread(s.floqItems) : 0;
  return { ...s, waUnread, floqUnread, totalUnread: waUnread + floqUnread };
}

/** Combined WhatsApp + Floq unread count for the Inbox sidebar badge. */
export function useInboxBadge(): number {
  return useInboxStore().totalUnread;
}

export function applyInboxFrame(frame: unknown): void {
  if (!frame || typeof frame !== "object") return;
  const f = frame as Record<string, unknown>;
  if (f.type === "inbox" && f.item && typeof f.item === "object") {
    set({ floqSupported: true, floqError: "", floqItems: upsertInboxItem(state.floqItems, f.item as InboxItem) });
    return;
  }
  if (f.type === "inbox-snapshot" && Array.isArray(f.items)) {
    set({
      floqSupported: f.supported !== false,
      floqLoading: false,
      floqError: "",
      floqItems: [...(f.items as InboxItem[])],
    });
    return;
  }
  if (f.type === "inbox-read" && (f.ids === "all" || Array.isArray(f.ids))) {
    set({ floqItems: markItemsRead(state.floqItems, f.ids as string[] | "all") });
    return;
  }
  if (f.type === "decision-resolved" && typeof f.id === "string") {
    const targetId = `d:${f.id}`;
    if (state.floqItems.some((x) => x.id === targetId && x.pending)) {
      set({ floqItems: state.floqItems.map((x) => (x.id === targetId ? { ...x, pending: false } : x)) });
    }
    return;
  }
  if (f.type === "approval-resolved" && typeof f.id === "string") {
    const targetId = `a:${f.id}`;
    if (state.floqItems.some((x) => x.id === targetId && x.pending)) {
      set({ floqItems: state.floqItems.map((x) => (x.id === targetId ? { ...x, pending: false } : x)) });
    }
    return;
  }
  if (f.type === "notification-read" && (f.ids === "all" || Array.isArray(f.ids))) {
    const ids = f.ids === "all" ? state.floqItems.filter((x) => x.kind === "notification").map((x) => x.id) : (f.ids as string[]).map((id) => `n:${id}`);
    if (ids.length) set({ floqItems: markItemsRead(state.floqItems, ids) });
  }
}

const injectedListeners = new Set<(frame: InboxFrame) => void>();
export function onInjectedInboxFrame(fn: (frame: InboxFrame) => void): () => void {
  injectedListeners.add(fn);
  return () => { injectedListeners.delete(fn); };
}
export function injectInboxFrame(frame: InboxFrame): void {
  applyInboxFrame(frame);
  for (const fn of [...injectedListeners]) fn(frame);
}

/** Drops items the user dismissed (notices cleared from the thread). */
export function removeInboxItems(ids: string[]): void {
  const gone = new Set(ids);
  if (state.floqItems.some((x) => gone.has(x.id))) set({ floqItems: state.floqItems.filter((x) => !gone.has(x.id)) });
}

export function patchInboxItemState(id: string, patch: Partial<InboxItem>): void {
  if (!state.floqItems.some((x) => x.id === id)) return;
  set({ floqItems: state.floqItems.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
}

export function reportWhatsAppUnreadState(activeSession: string | null, activeUnread: number | null, accounts?: WaAccountUnread[]): void {
  const next: Partial<InboxStoreState> = {};
  if (activeSession !== undefined) next.waActiveSession = activeSession;
  if (activeUnread !== undefined) next.waActiveUnread = activeUnread;
  if (accounts) next.waAccounts = accounts;
  set(next);
}

export function clearInboxStore(): void {
  state = INITIAL;
  for (const fn of [...listeners]) fn();
}

const isNotFound = (err: unknown): boolean => {
  const e = err as { status?: unknown; code?: unknown } | null;
  return e?.status === 404 || e?.code === "http_404" || e?.code === "not_found";
};

export async function refreshFloqInbox(client: Pick<RuntimeClient, "inbox"> | null | undefined): Promise<void> {
  if (!client || typeof client.inbox !== "function") {
    set({ floqSupported: false, floqLoading: false, floqError: "", floqItems: [] });
    return;
  }
  set({ floqLoading: true });
  try {
    const items = await client.inbox({ limit: 100 });
    set({ floqSupported: true, floqLoading: false, floqError: "", floqItems: items });
  } catch (err) {
    if (isNotFound(err)) {
      set({ floqSupported: false, floqLoading: false, floqError: "", floqItems: [] });
    } else {
      set({ floqLoading: false, floqError: err instanceof Error ? err.message : "Could not load Floq inbox." });
    }
  }
}

export async function markInboxItemsRead(client: Pick<RuntimeClient, "inboxRead"> | null | undefined, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const unreadIds = ids.filter((id) => state.floqItems.some((x) => x.id === id && !x.read));
  if (unreadIds.length === 0) return;
  set({ floqItems: markItemsRead(state.floqItems, unreadIds) });
  if (client && typeof client.inboxRead === "function") {
    try { await client.inboxRead(unreadIds); } catch { /* optimistic; sync reconciles */ }
  }
}

export async function markAllInboxItemsRead(client: Pick<RuntimeClient, "inboxReadAll"> | null | undefined): Promise<void> {
  if (!state.floqItems.some((x) => !x.read)) return;
  set({ floqItems: markItemsRead(state.floqItems, "all") });
  if (client && typeof client.inboxReadAll === "function") {
    try { await client.inboxReadAll(); } catch { /* optimistic; sync reconciles */ }
  }
}

/** Keeps the unified Inbox store synced with GET /v1/inbox, live WS `inbox` frames, and WAHA unread counts. */
export function useInboxSync(client: RuntimeClient | null, whatsappActive: boolean): void {
  useEffect(() => {
    if (!client) {
      clearInboxStore();
      return;
    }
    let stopped = false;
    const syncFloq = () => {
      if (!stopped) void refreshFloqInbox(client);
    };
    syncFloq();
    const offFrames = subscribeFrames((frame) => {
      if (!stopped) applyInboxFrame(frame);
    });
    const offConnect = subscribeConnect(syncFloq);
    return () => {
      stopped = true;
      offFrames();
      offConnect();
    };
  }, [client]);

  useEffect(() => {
    if (!client || !whatsappActive || typeof client.pluginFetch !== "function") {
      if (!whatsappActive) set({ waAccounts: [], waActiveSession: null, waActiveUnread: null });
      return;
    }
    let stopped = false;
    const syncWa = () => {
      if (stopped) return;
      void client.pluginFetch<{ accounts?: WaAccountUnread[]; primary?: string | null }>("waha", "/accounts")
        .then((res) => {
          if (stopped) return;
          const accounts = (res.accounts ?? []).map((a) => ({ session: a.session, unread: Number(a.unread) || 0 }));
          set({ waAccounts: accounts });
        })
        .catch(() => { /* unconfigured / forbidden / transient: leave existing or 0 */ });
    };
    syncWa();
    const offMsg = subscribePluginEvent("waha", "message", syncWa);
    const offChats = subscribePluginEvent("waha", "chats", syncWa);
    const offAccts = subscribePluginEvent("waha", "accounts", syncWa);
    return () => {
      stopped = true;
      offMsg();
      offChats();
      offAccts();
    };
  }, [client, whatsappActive]);
}
