import { useEffect, useRef, useSyncExternalStore } from "react";
import type { RuntimeClient } from "@/lib/runtime/client";
import { subscribeConnect, subscribeFrames } from "@/lib/runtime/event-frames";
import type { StandingApprovalFrame, StandingApprovalView } from "@/lib/runtime/types";
import { expireStandingApprovals, isStandingApprovalsUnavailableError, nextStandingExpiry, sortStandingApprovals } from "@/lib/standing-approvals";

export type StandingApprovalUsedEvent = Extract<StandingApprovalFrame, { type: "standing-approval-used" }>;

export interface StandingApprovalsState {
  items: StandingApprovalView[];
  loaded: boolean;
  loading: boolean;
  /** null before first load; false when runtime returns 404/501; true when supported. */
  supported: boolean | null;
  error: string | null;
  /** Incremented per standing approval id whenever it changes or is used so expanded audit panels refetch. */
  useVersions: Record<string, number>;
  /** Shared New Standing Approval dialog state (reachable from Settings and canvas agent menus). */
  dialogOpen: boolean;
  dialogPrefillSessionId: string | null;
}

const INITIAL: StandingApprovalsState = {
  items: [],
  loaded: false,
  loading: false,
  supported: null,
  error: null,
  useVersions: {},
  dialogOpen: false,
  dialogPrefillSessionId: null,
};

let state: StandingApprovalsState = INITIAL;
const listeners = new Set<() => void>();

let expiry: ReturnType<typeof setTimeout> | undefined;
/** The longest delay a timer takes; a rule lasts at most a day, but the clock may be wrong. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/** Every reader (list, badge, counts) gets the same items, so a rule stops being active everywhere at the moment its time runs out. */
function set(patch: Partial<StandingApprovalsState>) {
  state = { ...state, ...patch };
  if (patch.items) {
    state.items = sortStandingApprovals(expireStandingApprovals(patch.items, Date.now()));
    clearTimeout(expiry);
    const next = nextStandingExpiry(state.items);
    if (next !== null) expiry = setTimeout(() => set({ items: state.items }), Math.min(MAX_DELAY_MS, Math.max(0, next - Date.now())));
  }
  for (const fn of [...listeners]) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useStandingApprovalsState(): StandingApprovalsState {
  return useSyncExternalStore(subscribe, () => state, () => INITIAL);
}

export function openNewStandingApproval(sessionId?: string | null): void {
  set({ dialogOpen: true, dialogPrefillSessionId: sessionId ?? null });
}

export function closeNewStandingApproval(): void {
  set({ dialogOpen: false, dialogPrefillSessionId: null });
}

export function upsertStandingApproval(approval: StandingApprovalView): void {
  const rest = state.items.filter((item) => item.id !== approval.id);
  const nextVersion = (state.useVersions[approval.id] ?? 0) + 1;
  set({
    items: sortStandingApprovals([approval, ...rest]),
    supported: true,
    loaded: true,
    error: null,
    useVersions: { ...state.useVersions, [approval.id]: nextVersion },
  });
}

export function clearStandingApprovals(): void {
  clearTimeout(expiry);
  state = INITIAL;
  for (const fn of [...listeners]) fn();
}

let inFlight: Promise<void> | null = null;

export async function refreshStandingApprovals(client: RuntimeClient | null): Promise<void> {
  if (!client) {
    clearStandingApprovals();
    return;
  }
  if (inFlight) return inFlight;
  set({ loading: true, error: null });
  const run: Promise<void> = (async () => {
    try {
      const list = await client.standingApprovals();
      set({
        items: sortStandingApprovals(list),
        loaded: true,
        loading: false,
        supported: true,
        error: null,
      });
    } catch (error) {
      if (isStandingApprovalsUnavailableError(error)) {
        set({ items: [], loaded: true, loading: false, supported: false, error: null });
      } else {
        set({
          loading: false,
          error: error instanceof Error ? error.message : "Could not load standing approvals.",
        });
      }
    }
  })().finally(() => {
    if (inFlight === run) inFlight = null;
  });
  inFlight = run;
  return run;
}

function isStandingApprovalFrame(frame: unknown): frame is StandingApprovalFrame {
  if (!frame || typeof frame !== "object") return false;
  const type = (frame as { type?: unknown }).type;
  return type === "standing-approval-changed" || type === "standing-approval-used";
}

export function applyStandingApprovalFrame(
  frame: unknown,
  options: {
    onUsed?: (event: StandingApprovalUsedEvent) => void;
    refetch?: () => void;
  } = {},
): void {
  if (!isStandingApprovalFrame(frame)) return;
  if (frame.type === "standing-approval-changed" && frame.standingApproval) {
    upsertStandingApproval(frame.standingApproval);
    return;
  }
  if (frame.type === "standing-approval-used") {
    const nowIso = new Date().toISOString();
    const nextVersion = (state.useVersions[frame.standingId] ?? 0) + 1;
    const nextItems = state.items.map((item) => {
      if (item.id !== frame.standingId) return item;
      const uses = item.uses + 1;
      const usedUp = item.maxUses !== null && uses >= item.maxUses;
      return {
        ...item,
        uses,
        lastUsedAt: nowIso,
        status: item.status === "active" && usedUp ? ("used_up" as const) : item.status,
      };
    });
    set({
      items: sortStandingApprovals(nextItems),
      useVersions: { ...state.useVersions, [frame.standingId]: nextVersion },
    });
    options.onUsed?.(frame);
    if (state.loaded) options.refetch?.();
  }
}

/**
 * Keeps the standing approvals store synced with live WS frames on the shared /v1/events socket.
 * Mounted once at the app root via StandingApprovalHost.
 */
export function useStandingApprovalsSync(
  client: RuntimeClient | null,
  onUsed?: (event: StandingApprovalUsedEvent) => void,
): void {
  const onUsedRef = useRef(onUsed);
  onUsedRef.current = onUsed;

  useEffect(() => {
    if (!client) {
      clearStandingApprovals();
      return;
    }
    let stopped = false;
    const seenApprovalIds = new Set<string>();
    const refetch = () => {
      if (!stopped) void refreshStandingApprovals(client);
    };
    const offFrames = subscribeFrames((frame) => {
      if (stopped) return;
      applyStandingApprovalFrame(frame, {
        onUsed: (event) => {
          if (seenApprovalIds.has(event.approvalId)) return;
          seenApprovalIds.add(event.approvalId);
          if (seenApprovalIds.size > 500) {
            const first = seenApprovalIds.values().next().value;
            if (first !== undefined) seenApprovalIds.delete(first);
          }
          onUsedRef.current?.(event);
        },
        refetch,
      });
    });
    const offConnect = subscribeConnect(() => {
      if (!stopped && state.loaded) refetch();
    });
    // Timers stand still while the computer sleeps, and another device may have changed a rule.
    const onFocus = () => { if (!stopped && state.loaded) { set({ items: state.items }); refetch(); } };
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      window.removeEventListener("focus", onFocus);
      offFrames();
      offConnect();
    };
  }, [client]);
}
