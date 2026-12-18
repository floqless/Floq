import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ProviderIcon } from "@/components/agents/provider";
import { sendToTargets } from "@/components/canvas/canvas-send";
import { levelMeta } from "@/components/notifications/level";
import { useOptionalNotifications } from "@/components/notifications/notifications-provider";
import { useNotificationAction } from "@/components/notifications/use-notification-action";
import { actorLabel, RISK_LABEL, riskLevel } from "@/lib/approval-format";
import { markApprovalOutcome, useApprovalState, type ApprovalItem } from "@/lib/approvals";
import { applyDecisionFrame, useAttentionState } from "@/lib/attention";
import {
  markAllInboxItemsRead,
  markInboxItemsRead,
  patchInboxItemState,
  removeInboxItems,
  refreshFloqInbox,
  reportWhatsAppUnreadState,
  useInboxStore,
  type WaAccountUnread,
} from "@/lib/inbox-store";
import { validAnswers } from "@/lib/island-contract";
import { markdownToHtml } from "@/lib/markdown-lite";
import type { AppNotification } from "@/lib/notifications";
import { errorMessage, RuntimeContext } from "@/lib/runtime/store";
import type { DecisionAnswer, DecisionView, SessionSummary } from "@/lib/runtime/types";

export {
  AgentAvatar,
  ProviderIcon,
  actorLabel,
  levelMeta,
  markdownToHtml,
  RISK_LABEL,
  riskLevel,
  validAnswers,
};
export type { AppNotification, ApprovalItem, DecisionAnswer, DecisionView, SessionSummary };

export function useInboxHost() {
  const runtime = useContext(RuntimeContext);
  const client = runtime?.client ?? null;
  const sessions = runtime?.sessions ?? [];
  const allSessions = [...sessions, ...(runtime?.archivedSessions ?? [])];
  const searchSessions = allSessions.filter((session) => session.provider !== "shell");
  const allSessionsRef = useRef(allSessions);
  allSessionsRef.current = allSessions;
  const projects = runtime?.projects ?? [];
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const store = useInboxStore();
  const { decisions } = useAttentionState();
  const { items: approvalItems } = useApprovalState();
  const notifications = useOptionalNotifications();
  const runNotifyAction = useNotificationAction();

  // Fallback local caches when standalone harness renders without ApprovalHost / useApprovalSync.
  const [extraDecisions, setExtraDecisions] = useState<DecisionView[]>([]);
  const [resolvedDecisions, setResolvedDecisions] = useState<Record<string, DecisionAnswer[]>>({});
  const fetchedDecisionsOnce = useRef(false);

  // If PluginsProvider is not mounted (standalone harness), fetch GET /v1/inbox once on mount.
  const initStarted = useRef(false);
  useEffect(() => {
    if (initStarted.current || store.floqSupported !== null) return;
    initStarted.current = true;
    void refreshFloqInbox(client);
  }, [client, store.floqSupported]);

  useEffect(() => {
    if (fetchedDecisionsOnce.current || !client || typeof client.decisions !== "function") return;
    // Any decision row (answered ones show the chosen option), not only pending ones.
    if (!store.floqItems.some((x) => x.kind === "decision")) return;
    fetchedDecisionsOnce.current = true;
    void client.decisions().then((list) => setExtraDecisions(list)).catch(() => undefined);
  }, [client, decisions.length, store.floqItems]);

  const refreshFloq = useCallback(async () => {
    await refreshFloqInbox(client);
    if (client && typeof client.decisions === "function") {
      try { setExtraDecisions(await client.decisions()); } catch { /* ignore */ }
    }
  }, [client]);

  const markFloqRead = useCallback((ids: string[]) => {
    void markInboxItemsRead(client, ids);
  }, [client]);

  const markAllFloqRead = useCallback(() => {
    void markAllInboxItemsRead(client);
  }, [client]);

  const reportWhatsAppUnread = useCallback((session: string | null, activeUnread: number | null, accounts?: WaAccountUnread[]) => {
    reportWhatsAppUnreadState(session, activeUnread, accounts);
  }, []);

  const getSession = useCallback((sessionId: string | null): SessionSummary | null => {
    if (!sessionId) return null;
    return allSessions.find((s) => s.id === sessionId) ?? null;
  }, [allSessions]);

  const getProjectName = useCallback((projectId: string | null): string | null => {
    if (!projectId) return null;
    const p = projects.find((x) => x.id === projectId);
    return p ? (p.displayName || p.name) : null;
  }, [projects]);

  const focusAgent = useCallback((sessionId: string | null, projectId: string | null) => {
    if (!runtime) return;
    const session = sessionId ? allSessions.find((s) => s.id === sessionId) : undefined;
    if (session) {
      runtime.focusOnCanvas?.(session);
      return;
    }
    if (projectId) runtime.openCanvas?.(projectId);
  }, [runtime]);

  const wakeSession = useCallback(async (session: SessionSummary): Promise<void> => {
    if (!client || typeof client.resumeSession !== "function") return;
    try {
      const resumed = await client.resumeSession(session.id);
      runtime?.upsertSession?.(resumed);
    } catch (error) {
      toast.error(`Could not wake ${session.title}`, { description: errorMessage(error) });
      throw error;
    }
  }, [client, runtime]);

  const replyToAgent = useCallback(async (sessionId: string, text: string): Promise<boolean> => {
    const trimmed = text.trim();
    if (!client || !trimmed) return false;
    let target = allSessionsRef.current.find((s) => s.id === sessionId);
    if (!target) {
      toast.error("Agent is no longer active");
      return false;
    }
    if (target.archived && runtime?.restoreConversation) {
      target = await runtime.restoreConversation(sessionId);
    }
    const res = await sendToTargets({
      client,
      targets: [target],
      text: trimmed,
      attachments: [],
      wake: wakeSession,
      getSession: (id) => allSessionsRef.current.find((s) => s.id === id),
    });
    const delivered = res.delivered.length > 0;
    if (delivered && typeof client.recordAgentInboxMessage === "function") {
      try { await client.recordAgentInboxMessage(sessionId, trimmed); }
      catch (error) { toast.error("Message sent, but not saved to this conversation", { description: errorMessage(error) }); }
    }
    return delivered;
  }, [client, wakeSession, runtime]);

  const getAgentMessages = useCallback(async (sessionId: string, before?: string) => {
    if (!client || typeof client.agentInboxMessages !== "function") return { provider: null, messages: [] };
    return client.agentInboxMessages(sessionId, { limit: 100, before });
  }, [client]);

  const getDecision = useCallback((refId: string): DecisionView | null => {
    return decisions.find((d) => d.id === refId) ?? extraDecisions.find((d) => d.id === refId) ?? null;
  }, [decisions, extraDecisions]);

  const answerDecision = useCallback(async (id: string, answers: DecisionAnswer[]) => {
    if (!client) throw new Error("Not signed in");
    await client.resolveDecision(id, answers);
    setResolvedDecisions((prev) => ({ ...prev, [id]: answers }));
    setExtraDecisions((prev) => prev.filter((d) => d.id !== id));
    const sessionId = getDecision(id)?.sessionId ?? "";
    applyDecisionFrame({ type: "decision-resolved", id, sessionId, status: "answered", response: { answers } });
    patchInboxItemState(`d:${id}`, { pending: false, read: true });
    void markInboxItemsRead(client, [`d:${id}`]);
  }, [client, getDecision]);

  const openDecisionTerminal = useCallback(async (id: string) => {
    if (!client) throw new Error("Not signed in");
    await client.decisionTerminal(id);
    const sessionId = getDecision(id)?.sessionId ?? "";
    setExtraDecisions((prev) => prev.filter((d) => d.id !== id));
    applyDecisionFrame({ type: "decision-resolved", id, sessionId, status: "cancelled" });
    patchInboxItemState(`d:${id}`, { pending: false, read: true });
    void markInboxItemsRead(client, [`d:${id}`]);
  }, [client, getDecision]);

  const getApproval = useCallback((refId: string): ApprovalItem | null => {
    return approvalItems.find((a) => a.approval.id === refId) ?? null;
  }, [approvalItems]);

  const answerApproval = useCallback(async (id: string, decision: "allow" | "deny") => {
    if (!client) throw new Error("Not signed in");
    await client.resolveApproval(id, decision);
    markApprovalOutcome(id, decision === "allow" ? "allowed" : "denied");
    patchInboxItemState(`a:${id}`, { pending: false, read: true });
    void markInboxItemsRead(client, [`a:${id}`]);
  }, [client]);

  const getNotification = useCallback((refId: string): AppNotification | null => {
    return notifications?.items.find((n) => n.id === refId) ?? null;
  }, [notifications?.items]);

  const runNotificationAction = useCallback((n: AppNotification) => {
    runNotifyAction(n);
    notifications?.markRead([n.id]);
    void markInboxItemsRead(client, [`n:${n.id}`]);
  }, [runNotifyAction, notifications, client]);

  /** Dismisses notices (inbox ids n:...): removed from the inbox and cleared on the runtime. */
  const dismissNotices = useCallback((itemIds: string[]) => {
    notifications?.clear(itemIds.map((id) => id.replace(/^n:/, "")));
    removeInboxItems(itemIds);
  }, [notifications]);

  const runPluginNotificationAction = useCallback(async (notificationId: string, actionId: string, input?: string) => {
    if (!client) throw new Error("Not signed in");
    await client.notificationAction(notificationId, actionId, input);
    notifications?.markRead([notificationId]);
    void markInboxItemsRead(client, [`n:${notificationId}`]);
  }, [client, notifications]);

  return {
    floqItems: store.floqItems,
    floqSupported: store.floqSupported === true,
    floqKnown: store.floqSupported !== null,
    floqLoading: store.floqLoading,
    floqError: store.floqError,
    floqUnread: store.floqUnread,
    refreshFloq,
    markFloqRead,
    markAllFloqRead,
    reportWhatsAppUnread,
    getSession,
    searchSessions,
    getProjectName,
    focusAgent,
    replyToAgent,
    getAgentMessages,
    getDecision,
    resolvedDecisionAnswers: resolvedDecisions,
    answerDecision,
    openDecisionTerminal,
    getApproval,
    answerApproval,
    getNotification,
    runNotificationAction,
    dismissNotices,
    runPluginNotificationAction,
  };
}
