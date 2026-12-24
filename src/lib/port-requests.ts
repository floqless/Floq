import { useEffect, useSyncExternalStore } from "react";
import { createLatestPoll, unsupportedList } from "@/lib/latest-poll";
import type { RuntimeClient } from "@/lib/runtime/client";
import type { PortRequest, PortRequestFrame } from "@/lib/runtime/types";

/** A request plus the local deadline derived from the runtime's `remainingMs` (no wall-clock sync needed). The runtime stays authoritative. */
export interface PortRequestItem {
  request: PortRequest;
  deadline: number;
  /** "expired": ended without an answer; "answered": ended by something other than this window. Both stay visible so the user sees why Allow went away. */
  state: "pending" | "expired" | "answered";
  /** The user closed the dialog without answering; the request stays reachable from the footer. */
  dismissed: boolean;
}

interface State { items: PortRequestItem[]; /** Id of the request in the dialog; null when it is closed. Only the user moves on from it. */ shownId: string | null; /** Whether the last look at the runtime's list worked; null before the first one. */ known: boolean | null }
const EMPTY: State = { items: [], shownId: null, known: null };
let state: State = EMPTY;
/** Requests this window is answering: the runtime's own "resolved" frame can arrive before its reply, and is not news. */
const answering = new Set<string>();
/** What was heard about them meanwhile. It counts if the answer fails: the request is then over, not open again. */
const endedMeanwhile = new Map<string, "expired" | "answered">();
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const EXPIRED_VISIBLE_MS = 5000;

function set(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

const usePortState = () => useSyncExternalStore((callback) => { listeners.add(callback); return () => listeners.delete(callback); }, () => state, () => state);
export function usePortRequests(): PortRequestItem[] { return usePortState().items; }
export function usePortRequestsKnown(): boolean | null { return usePortState().known; }
/** The request in the dialog, if any. */
export function useShownPortRequest(): PortRequestItem | undefined {
  const { items, shownId } = usePortState();
  return items.find((item) => item.request.id === shownId);
}

function clearTimer(id: string) {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

/** The oldest request that can still be answered and was not put off. */
const nextId = (items: PortRequestItem[]) => items.find((item) => item.state === "pending" && !item.dismissed)?.request.id ?? null;
/** Keeps the request in the dialog; when it is gone or was put off, the next one takes its place. */
const settle = (items: PortRequestItem[]): State => ({ ...state, items, shownId: items.some((item) => item.request.id === state.shownId && !item.dismissed) ? state.shownId : nextId(items) });

/** Something was heard or done about a request: a list asked for before it is out of date. Set while the store is in sync. */
let outdateList: (id?: string) => void = () => undefined;

export function removePortRequest(id: string) { outdateList(id); drop(id); }
function drop(id: string) {
  clearTimer(id);
  if (state.items.some((item) => item.request.id === id)) set(settle(state.items.filter((item) => item.request.id !== id)));
}

/** The request ended, and not by an answer from this window. In the dialog it stays, without Allow, until the user moves on; otherwise it leaves. */
export function endPortRequest(id: string, how: "expired" | "answered") {
  if (!state.items.some((item) => item.request.id === id && item.state === "pending")) return;
  if (answering.has(id)) { endedMeanwhile.set(id, how); return; }
  clearTimer(id);
  const onScreen = state.shownId === id;
  if (how === "answered" && !onScreen) { drop(id); return; }
  set({ ...state, items: state.items.map((item) => (item.request.id === id ? { ...item, state: how } : item)) });
  // The user may have opened it by then: what is on screen leaves only when they move on.
  if (!onScreen) timers.set(id, setTimeout(() => { if (state.shownId !== id) drop(id); }, EXPIRED_VISIBLE_MS));
}

/** Before an answer is sent from this window. Always followed by settlePortAnswer. */
export function beginPortAnswer(id: string) { answering.add(id); }
/** The answer is through, and the request removed, or it failed: then what was heard meanwhile applies. */
export function settlePortAnswer(id: string) {
  outdateList(id);
  const ended = endedMeanwhile.get(id);
  answering.delete(id); endedMeanwhile.delete(id);
  if (ended) endPortRequest(id, ended);
}

/** Add (or refresh) a request. The local timer is a UI convenience; the runtime's timeout is what ends the request. */
export function upsertPortRequest(request: PortRequest) {
  const existing = state.items.find((item) => item.request.id === request.id);
  if (existing && existing.state !== "pending") return;
  const deadline = Date.now() + request.remainingMs;
  clearTimer(request.id);
  timers.set(request.id, setTimeout(() => { outdateList(request.id); endPortRequest(request.id, "expired"); }, Math.max(0, request.remainingMs)));
  const item: PortRequestItem = { request, deadline, state: "pending", dismissed: existing?.dismissed ?? false };
  set(settle(existing ? state.items.map((i) => (i.request.id === request.id ? item : i)) : [...state.items, item]));
}

export function dismissPortRequest(id: string) {
  if (state.items.some((item) => item.request.id === id && item.state !== "pending")) { removePortRequest(id); return; }
  set(settle(state.items.map((item) => (item.request.id === id ? { ...item, dismissed: true } : item))));
}

/** The user picked this request: show exactly it, whatever else is waiting. False when it is gone. */
export function reopenPortRequest(id: string): boolean {
  if (!state.items.some((item) => item.request.id === id)) return false;
  set({ ...state, items: state.items.map((item) => (item.request.id === id ? { ...item, dismissed: false } : item)), shownId: id });
  return true;
}

function applyFrame(frame: PortRequestFrame) {
  outdateList(frame.type === "port-request" ? frame.request.id : frame.id);
  if (frame.type === "port-request") upsertPortRequest(frame.request);
  else if (frame.type === "port-request-resolved") {
    endPortRequest(frame.id, frame.status === "timeout" || frame.status === "cancelled" ? "expired" : "answered");
  }
}

/** Reconcile with the runtime's list: add what is new and drop what is gone (e.g. resolved while disconnected). */
function reconcile(requests: PortRequest[], changed: ReadonlySet<string>) {
  if (!state.known) set({ ...state, known: true });
  const live = new Set(requests.map((request) => request.id));
  for (const item of state.items) if (item.state === "pending" && !live.has(item.request.id) && !changed.has(item.request.id)) endPortRequest(item.request.id, "answered");
  for (const request of requests) if (!changed.has(request.id)) upsertPortRequest(request);
}

/** Keeps the store in sync: pushed frames on the events socket, a re-fetch on every (re)connect, and a slow poll as a fallback. */
export function usePortRequestSync(client: RuntimeClient | null) {
  useEffect(() => {
    if (!client) return;
    let stopped = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    // One read at a time, and none that was asked for before a pushed frame: it would drop what the frame brought.
    const list = createLatestPoll(() => client.portRequests(), reconcile, (error) => {
      const known = unsupportedList(error);
      if (state.known !== known) set({ ...state, known });
    });
    const connect = () => {
      if (stopped) return;
      try { ws = new WebSocket(client.eventsUrl()); } catch { return; }
      ws.onopen = () => { attempt = 0; list.refresh(); };
      ws.onmessage = (message) => {
        try {
          const frame = JSON.parse(String(message.data)) as PortRequestFrame;
          if (frame && (frame.type === "port-request" || frame.type === "port-request-resolved")) applyFrame(frame);
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        ws = null;
        if (!stopped) timer = setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt++));
      };
    };
    outdateList = list.outdate;
    list.poll();
    connect();
    const poll = setInterval(() => { if (document.visibilityState !== "hidden") list.poll(); }, 10_000);
    return () => {
      stopped = true;
      list.stop();
      clearTimeout(timer);
      clearInterval(poll);
      ws?.close();
      for (const id of [...timers.keys()]) clearTimer(id);
      answering.clear(); endedMeanwhile.clear();
      set(EMPTY);
    };
  }, [client]);
}
