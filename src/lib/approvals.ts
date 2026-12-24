import { useEffect, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import type { RuntimeClient } from "@/lib/runtime/client";
import { applyDecisionFrame, clearAttention as clearDecisionAttention, replaceDecisions, setAttentionConnected } from "@/lib/attention";
import type { DecisionFrame } from "@/lib/runtime/types";
import type { ApprovalFrame, ApprovalRequest } from "@/lib/runtime/types";
import { newestFirst } from "@/lib/approval-format";
import { dispatchPluginFrame } from "@/plugins/events";
import { publishConnect, publishFrame } from "@/lib/runtime/event-frames";

/**
 * Pending approvals the user has to answer. The runtime is authoritative (it enforces the expiry and the single
 * decision); this store only mirrors it, counts down locally, and remembers whether the user deferred the prompt.
 * Nothing here can allow anything by itself: the only path to "allow" is the user's click, which calls the runtime.
 */
export interface ApprovalItem {
  approval: ApprovalRequest;
  deadline: number;
  /** pending: answerable; expired: ended without an answer; answered: ended by something other than this window; allowed/denied: our own answer, shown ~1.2s. */
  state: "pending" | "expired" | "answered" | "allowed" | "denied";
}

interface State { items: ApprovalItem[]; /** The user pressed Esc: the dialog stays closed (pill + footer chip remain) until a new request arrives. */ deferred: boolean; /** Id of the request in front. Never a position: a new, removed or reordered request must not change what the user is reading. */ shownId: string | null; /** The user clicked the footer chip or pill: show the dialog even while the island is handling approvals. */ manual: boolean }
const EMPTY: State = { items: [], deferred: false, shownId: null, manual: false };
let state: State = EMPTY;
/** The dialog is on screen (told by ApprovalHost). While it is, only the user moves on from the request it shows. */
let promptOpen = false;
/** Requests this window is answering: the runtime's own "resolved" frame can arrive before its reply, and is not news. */
const answering = new Set<string>();
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const EXPIRED_VISIBLE_MS = 5000;
export const OUTCOME_VISIBLE_MS = 1200;

function set(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (callback: () => void) => { listeners.add(callback); return () => { listeners.delete(callback); }; };
export function useApprovalState(): State {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
/** Items newest first. */
export function sortedItems(items: ApprovalItem[]): ApprovalItem[] {
  const order = newestFirst(items.map((i) => ({ createdAt: i.approval.createdAt, i })));
  return order.map((o) => o.i);
}
export const pendingCount = (items: ApprovalItem[]) => items.filter((i) => i.state === "pending").length;
/** For the title bar / document title. */
export function usePendingApprovals(): number {
  return pendingCount(useApprovalState().items);
}

function clearTimer(id: string) {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

/** The newest request that can still be answered. */
const nextId = (items: ApprovalItem[]) => sortedItems(items).find((item) => item.state === "pending")?.approval.id ?? null;

export function removeApproval(id: string) {
  clearTimer(id);
  if (!state.items.some((item) => item.approval.id === id)) return;
  const items = state.items.filter((item) => item.approval.id !== id);
  set({ ...state, items, shownId: state.shownId === id ? nextId(items) : state.shownId });
}

/** The request ended, and not by an answer from this window. On screen it stays, without Allow, until the user moves on; otherwise it leaves. */
export function endApproval(id: string, how: "expired" | "answered") {
  if (answering.has(id) || !state.items.some((item) => item.approval.id === id && item.state === "pending")) return;
  clearTimer(id);
  const onScreen = promptOpen && state.shownId === id;
  if (how === "answered" && !onScreen) { removeApproval(id); return; }
  set({ ...state, items: state.items.map((item) => (item.approval.id === id ? { ...item, state: how } : item)) });
  if (!onScreen) timers.set(id, setTimeout(() => removeApproval(id), EXPIRED_VISIBLE_MS));
}

/** Around an answer sent from the dialog. */
export function setAnswering(id: string, on: boolean) { if (on) answering.add(id); else answering.delete(id); }

/** ApprovalHost reports whether the dialog is on screen. An ended request has been seen once it closes. */
export function setPromptOpen(open: boolean) {
  promptOpen = open;
  const shown = state.items.find((item) => item.approval.id === state.shownId);
  if (!open && (shown?.state === "expired" || shown?.state === "answered")) removeApproval(shown.approval.id);
}

/** The user answered: show the outcome briefly, then drop it. */
export function markApprovalOutcome(id: string, outcome: "allowed" | "denied") {
  clearTimer(id);
  set({ ...state, items: state.items.map((item) => (item.approval.id === id ? { ...item, state: outcome } : item)) });
  timers.set(id, setTimeout(() => removeApproval(id), OUTCOME_VISIBLE_MS));
}

export function upsertApproval(approval: ApprovalRequest) {
  const existing = state.items.find((item) => item.approval.id === approval.id);
  if (existing && existing.state !== "pending") return;
  clearTimer(approval.id);
  timers.set(approval.id, setTimeout(() => endApproval(approval.id, "expired"), Math.max(0, approval.remainingMs)));
  const item: ApprovalItem = { approval, deadline: Date.now() + approval.remainingMs, state: "pending" };
  if (existing) { set({ ...state, items: state.items.map((i) => (i.approval.id === approval.id ? item : i)) }); return; }
  const items = [...state.items, item];
  // A new request always shows itself, even when an earlier one was deferred, but never in place of one that is on screen.
  if (promptOpen && state.shownId) set({ ...state, items });
  else set({ items, deferred: false, shownId: nextId(items), manual: false });
  attention();
}

export function deferApprovals() { set({ ...state, deferred: true, manual: false }); }
export function reopenApprovals() {
  const shown = state.items.find((item) => item.approval.id === state.shownId);
  set({ ...state, deferred: false, manual: true, shownId: shown?.state === "pending" ? state.shownId : nextId(state.items) });
}
/** The user picked this request. */
export function selectApproval(id: string) {
  if (state.items.some((item) => item.approval.id === id)) set({ ...state, shownId: id });
}

// ---- attention: taskbar flash while the window is in the background ----

let flashing = false;
function attention() {
  if (typeof document !== "undefined" && document.hasFocus()) return;
  if (!isTauri()) return;
  flashing = true;
  void getCurrentWindow().requestUserAttention(UserAttentionType.Informational).catch(() => undefined);
}
function clearAttention() {
  if (!flashing || !isTauri()) return;
  flashing = false;
  void getCurrentWindow().requestUserAttention(null).catch(() => undefined);
}

function applyFrame(frame: ApprovalFrame) {
  if (frame.type === "approval-request") upsertApproval(frame.approval);
  else if (frame.type === "approval-resolved") {
    const item = state.items.find((i) => i.approval.id === frame.id);
    if (item) endApproval(frame.id, frame.status === "expired" || frame.status === "cancelled" ? "expired" : "answered");
  }
}

/** Reconcile with the runtime's list: add what is new and drop what is gone (e.g. answered while disconnected). */
async function refetch(client: RuntimeClient, active: () => boolean) {
  const approvals = await client.approvals();
  if (!active()) return;
  const live = new Set(approvals.map((a) => a.id));
  for (const item of state.items) if (item.state === "pending" && !live.has(item.approval.id)) endApproval(item.approval.id, "answered");
  for (const approval of approvals) upsertApproval(approval);
}

/** Pushed frames on the events socket, a re-fetch on every (re)connect, and a slow poll as a fallback. */
export function useApprovalSync(client: RuntimeClient | null) {
  useEffect(() => {
    if (!client) return;
    let stopped = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const sync = () => { void refetch(client, () => !stopped).catch(() => undefined); void client.decisions().then(items => { if (!stopped) replaceDecisions(items); }).catch(() => undefined); };
    const connect = () => {
      if (stopped) return;
      try { ws = new WebSocket(client.eventsUrl()); } catch { return; }
      ws.onopen = () => { attempt = 0; setAttentionConnected(true); sync(); publishConnect(); };
      ws.onmessage = (message) => {
        try {
          const frame = JSON.parse(String(message.data)) as ApprovalFrame;
          publishFrame(frame);
          if (frame && (frame.type === "approval-request" || frame.type === "approval-resolved")) applyFrame(frame);
          else if (frame && (frame as { type?: string }).type === "plugin") dispatchPluginFrame(frame);
          else if (frame && ["decision-request", "decision-updated", "decision-resolved"].includes((frame as {type:string}).type)) applyDecisionFrame(frame as unknown as DecisionFrame);
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        ws = null;
        setAttentionConnected(false);
        if (!stopped) timer = setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt++));
      };
    };
    sync();
    connect();
    const poll = setInterval(() => { sync(); }, 10_000);
    const onFocus = () => clearAttention();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearDecisionAttention();
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      ws?.close();
      for (const id of [...timers.keys()]) clearTimer(id);
      answering.clear();
      set(EMPTY);
    };
  }, [client]);
}
