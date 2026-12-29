import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/sonner";
import { sendToTargets, type Attachment } from "@/components/canvas/canvas-send";
import { useOptionalNotifications } from "@/components/notifications/notifications-provider";
import { useNotificationAction } from "@/components/notifications/use-notification-action";
import { markApprovalOutcome, removeApproval, useApprovalState, type ApprovalItem } from "@/lib/approvals";
import { applyDecisionFrame, useAttentionState } from "@/lib/attention";
import { markAllInboxItemsRead, markInboxItemsRead, patchInboxItemState, refreshInbox, removeInboxItems, useInboxStore } from "@/lib/inbox-store";
import type { AppNotification } from "@/lib/notifications";
import { errorMessage, RuntimeContext } from "@/lib/runtime/store";
import type { DecisionAnswer, DecisionView, SessionSummary } from "@/lib/runtime/types";
import { endedStatus, isGoneError } from "./agent-card-state";

/** What the Inbox reads and does: items, agents, and the answers to requests. */
function useInboxValue() {
  const runtime = useContext(RuntimeContext);
  const client = runtime?.client ?? null;
  const live = runtime?.sessions;
  const archived = runtime?.archivedSessions;
  const sessions = useMemo(() => [...(live ?? []), ...(archived ?? [])], [live, archived]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const projects = runtime?.projects;

  const store = useInboxStore();
  const { decisions } = useAttentionState();
  const { items: approvals } = useApprovalState();
  const notifications = useOptionalNotifications();
  const runAction = useNotificationAction();

  // The app keeps the store in sync (useInboxSync). A screen without the app around it reads the list once.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || store.supported !== null) return;
    asked.current = true;
    void refreshInbox(client);
  }, [client, store.supported]);

  // Decisions with their options and, for answered ones, the chosen answer.
  const [stored, setStored] = useState<DecisionView[]>([]);
  const loadDecisions = useCallback(async () => {
    if (!client || typeof client.decisions !== "function") return;
    try { setStored(await client.decisions()); } catch { /* the live list still has the pending ones */ }
  }, [client]);
  const hasDecisions = store.items.some((x) => x.kind === "decision");
  useEffect(() => { if (hasDecisions) void loadDecisions(); }, [hasDecisions, loadDecisions]);

  const refresh = useCallback(async () => { await Promise.all([refreshInbox(client), loadDecisions()]); }, [client, loadDecisions]);
  const markRead = useCallback((ids: string[]) => { void markInboxItemsRead(client, ids); }, [client]);
  const markAllRead = useCallback(() => { void markAllInboxItemsRead(client); }, [client]);

  const getSession = useCallback((id: string | null): SessionSummary | null => (id ? sessions.find((s) => s.id === id) ?? null : null), [sessions]);
  const getProjectName = useCallback((id: string | null): string | null => {
    const project = id ? projects?.find((x) => x.id === id) : undefined;
    return project ? project.displayName || project.name : null;
  }, [projects]);

  const openAgent = useCallback((sessionId: string | null, projectId: string | null) => {
    const session = getSession(sessionId);
    if (session) runtime?.focusOnCanvas?.(session);
    else if (projectId) runtime?.openCanvas?.(projectId);
  }, [runtime, getSession]);

  const wake = useCallback(async (session: SessionSummary): Promise<void> => {
    if (!client || typeof client.resumeSession !== "function") return;
    const woken = await client.resumeSession(session.id);
    runtime?.upsertSession?.(woken);
  }, [client, runtime]);

  /** Types the text into the agent (waking or restoring it first) and records it in the conversation. */
  const replyToAgent = useCallback(async (sessionId: string, text: string, attachments: Attachment[] = [], onProgress?: (id: string, fraction: number) => void, onWake?: () => void): Promise<boolean> => {
    let target = sessionsRef.current.find((s) => s.id === sessionId);
    if (!client || (!text.trim() && !attachments.length) || !target) return false;
    if (target.archived && runtime?.restoreConversation) target = await runtime.restoreConversation(sessionId);
    const sent = await sendToTargets({ client, targets: [target], text: text.trim(), attachments, onProgress, wake, onWake, quiet: true, getSession: (id) => sessionsRef.current.find((s) => s.id === id) });
    if (!sent.delivered.length) throw new Error(sent.failed[0]?.error ?? "The message was not delivered.");
    if (typeof client.recordAgentInboxMessage === "function") {
      const files = attachments.length ? `Attached: ${attachments.map((a) => a.name).join(", ")}` : "";
      try { await client.recordAgentInboxMessage(sessionId, [text.trim(), files].filter(Boolean).join("\n\n")); }
      catch (error) { toast.error("Message sent, but not saved to this conversation", { description: errorMessage(error) }); }
    }
    return true;
  }, [client, wake, runtime]);

  const getAgentMessages = useCallback(async (sessionId: string) => {
    if (!client || typeof client.agentInboxMessages !== "function") return { provider: null, messages: [] };
    return client.agentInboxMessages(sessionId, { limit: 100 });
  }, [client]);

  const getDecision = useCallback((id: string): DecisionView | null => decisions.find((d) => d.id === id) ?? stored.find((d) => d.id === id) ?? null, [decisions, stored]);
  const closeRequest = useCallback((itemId: string, status?: string) => {
    patchInboxItemState(itemId, { pending: false, ...(status ? { status } : {}) });
    void markInboxItemsRead(client, [itemId]);
  }, [client]);

  const answerDecision = useCallback(async (id: string, given: DecisionAnswer[]) => {
    if (!client) throw new Error("Not signed in");
    const decision = getDecision(id);
    await client.resolveDecision(id, given);
    if (decision) setStored((prev) => [...prev.filter((d) => d.id !== id), { ...decision, status: "answered", response: { answers: given } }]);
    applyDecisionFrame({ type: "decision-resolved", id, sessionId: decision?.sessionId ?? "", status: "answered", response: { answers: given } });
    closeRequest(`d:${id}`);
  }, [client, getDecision, closeRequest]);

  const decisionToTerminal = useCallback(async (id: string) => {
    if (!client) throw new Error("Not signed in");
    const sessionId = getDecision(id)?.sessionId ?? "";
    await client.decisionTerminal(id);
    setStored((prev) => prev.filter((d) => d.id !== id));
    applyDecisionFrame({ type: "decision-resolved", id, sessionId, status: "cancelled" });
    closeRequest(`d:${id}`);
  }, [client, getDecision, closeRequest]);

  const getApproval = useCallback((id: string): ApprovalItem | null => approvals.find((a) => a.approval.id === id) ?? null, [approvals]);
  const answerApproval = useCallback(async (id: string, decision: "allow" | "deny") => {
    if (!client) throw new Error("Not signed in");
    try { await client.resolveApproval(id, decision); } catch (e) {
      // Answered elsewhere, or over: it leaves every list, with how it really ended.
      if (isGoneError(errorMessage(e))) { removeApproval(id); closeRequest(`a:${id}`, endedStatus(e)); }
      throw e;
    }
    markApprovalOutcome(id, decision === "allow" ? "allowed" : "denied");
    closeRequest(`a:${id}`, decision === "allow" ? "granted" : "denied");
  }, [client, closeRequest]);

  const getNotification = useCallback((id: string): AppNotification | null => notifications?.items.find((n) => n.id === id) ?? null, [notifications?.items]);
  const runNotification = useCallback((n: AppNotification) => {
    runAction(n);
    notifications?.markRead([n.id]);
    void markInboxItemsRead(client, [`n:${n.id}`]);
  }, [runAction, notifications, client]);
  const runPluginAction = useCallback(async (notificationId: string, actionId: string) => {
    if (!client) throw new Error("Not signed in");
    await client.notificationAction(notificationId, actionId);
    notifications?.markRead([notificationId]);
    void markInboxItemsRead(client, [`n:${notificationId}`]);
  }, [client, notifications]);
  /** Removes notices (inbox ids n:...) here and on the runtime. */
  const dismissNotices = useCallback((itemIds: string[]) => {
    notifications?.clear(itemIds.map((id) => id.replace(/^n:/, "")));
    removeInboxItems(itemIds);
  }, [notifications]);

  return {
    items: store.items, supported: store.supported, loading: store.loading, error: store.error, unread: store.unread,
    sessions, refresh, markRead, markAllRead, getSession, getProjectName, openAgent, replyToAgent, getAgentMessages,
    getDecision, answerDecision, decisionToTerminal, getApproval, answerApproval,
    getNotification, runNotification, runPluginAction, dismissNotices,
  };
}

const InboxContext = createContext<ReturnType<typeof useInboxValue> | null>(null);

function OwnProvider({ children }: { children: ReactNode }) {
  return <InboxContext.Provider value={useInboxValue()}>{children}</InboxContext.Provider>;
}
/** Shares one inbox between the list, the detail and its cards. Inside another provider it adds nothing. */
export function InboxProvider({ children }: { children: ReactNode }) {
  return useContext(InboxContext) ? <>{children}</> : <OwnProvider>{children}</OwnProvider>;
}
export function useInbox() {
  const value = useContext(InboxContext);
  if (!value) throw new Error("useInbox needs an InboxProvider");
  return value;
}
