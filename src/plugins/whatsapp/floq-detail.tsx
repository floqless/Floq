import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowUp,
  IconCheck,
  IconCornerDownLeft,
  IconExternalLink,
  IconGavel,
  IconInfoCircle,
  IconShieldLock,
  IconTerminal2,
  IconRobot,
  IconX,
} from "@tabler/icons-react";
import {
  AgentAvatar,
  Button,
  RISK_LABEL,
  actorLabel,
  cn,
  levelMeta,
  markdownToHtml,
  riskLevel,
  toast,
  useInboxHost,
  validAnswers,
  type AppNotification,
  type DecisionAnswer,
  type DecisionView,
} from "@/plugins/kit";
import { fullDate, relativeTime } from "@whatsapp-shared/chat";
import type { InboxItem } from "./inbox-model";

interface Props {
  item: InboxItem;
  now: Date;
  onBack: () => void;
}

function AgentIdentity({
  sessionId,
  sessionTitle,
  size = 24,
}: {
  sessionId: string | null;
  sessionTitle: string | null;
  size?: number;
}) {
  const { getSession } = useInboxHost();
  const session = getSession(sessionId);
  if (session) {
    return (
      <span className="wa-floq-agent">
        <AgentAvatar session={session} size={size} />
        <span className="wa-floq-agent-name">{session.title || sessionTitle || "Agent"}</span>
      </span>
    );
  }
  if (sessionTitle) {
    return (
      <span className="wa-floq-agent">
        {sessionId ? <AgentAvatar session={{ id: sessionId, provider: "claude" }} size={size} badge={false} /> : <IconRobot size={size} aria-hidden="true" />}
        <span className="wa-floq-agent-name">{sessionTitle}</span>
      </span>
    );
  }
  return null;
}

function AgentMessageDetail({
  item,
  onOpenAgent,
}: {
  item: InboxItem;
  onOpenAgent: () => void;
}) {
  const { getSession, getProjectName, replyToAgent } = useInboxHost();
  const session = getSession(item.sessionId);
  const projectName = getProjectName(item.projectId);
  const [replyOpen, setReplyOpen] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sentFlash, setSentFlash] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setText("");
    setSending(false);
    setSentFlash(false);
    setReplyOpen(true);
  }, [item.id]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [text]);

  const html = useMemo(() => (item.body ? markdownToHtml(item.body) : ""), [item.body]);
  const agentName = session?.title || item.sessionTitle || "Agent";
  const statusTag =
    item.level === "warning" ? "Blocked" : item.level === "success" ? "Done" : "Question";
  const statusTone =
    item.level === "warning" ? "warn" : item.level === "success" ? "ok" : "neutral";

  async function sendReply() {
    const msg = text.trim();
    if (!msg || !item.sessionId || sending) return;
    setSending(true);
    try {
      const ok = await replyToAgent(item.sessionId, msg);
      if (ok) {
        setText("");
        setSentFlash(true);
        toast.success(`Sent to ${agentName}`);
        setTimeout(() => setSentFlash(false), 1600);
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="wa-floq-scroll">
        <div className="wa-floq-container">
          <article className="wa-floq-card" aria-label={item.title}>
            <header className="wa-floq-card-head">
              <div className="wa-floq-meta">
                <AgentIdentity sessionId={item.sessionId} sessionTitle={item.sessionTitle} size={22} />
                {projectName && <span className="wa-floq-sep" aria-hidden="true">·</span>}
                {projectName && <span className="wa-floq-proj">{projectName}</span>}
                <span className="wa-floq-state" data-tone={statusTone}>{statusTag}</span>
              </div>
              <time className="wa-floq-time" dateTime={item.createdAt}>{fullDate(item.createdAt)}</time>
            </header>
            <h3 className="wa-floq-card-title">{item.title}</h3>
            {html ? (
              <div className="wa-md" dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <p className="wa-floq-empty-body">No additional details.</p>
            )}
            <footer className="wa-floq-card-actions">
              {(session || item.projectId) && (
                <Button type="button" variant="outline" size="sm" onClick={onOpenAgent}>
                  <IconExternalLink size={15} aria-hidden="true" />
                  Open agent
                </Button>
              )}
              {session && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setReplyOpen(true);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                >
                  <IconCornerDownLeft size={15} aria-hidden="true" />
                  Reply
                </Button>
              )}
            </footer>
          </article>
        </div>
      </div>
      {replyOpen && (
        <div className="wa-floq-reply-wrap">
          <div className="wa-floq-reply floq-surface">
            <label htmlFor={`inbox-reply-${item.id}`} className="wa-sr-only">
              Reply to {agentName}
            </label>
            {session ? (
              <div className="wa-floq-reply-row">
                <textarea
                  ref={inputRef}
                  id={`inbox-reply-${item.id}`}
                  rows={1}
                  value={text}
                  disabled={sending}
                  placeholder={`Reply to ${agentName}…`}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void sendReply();
                    }
                  }}
                />
                <Button
                  type="button"
                  size="icon"
                  className="wa-floq-send"
                  aria-label={`Send reply to ${agentName}`}
                  disabled={sending || !text.trim()}
                  onClick={() => void sendReply()}
                >
                  {sentFlash ? <IconCheck size={16} aria-hidden="true" /> : <IconArrowUp size={16} aria-hidden="true" />}
                </Button>
              </div>
            ) : (
              <p className="wa-floq-reply-offline">
                This agent session is no longer active. Open the project canvas to inspect history.
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function DecisionDetail({
  item,
  onOpenAgent,
}: {
  item: InboxItem;
  onOpenAgent: () => void;
}) {
  const { getDecision, resolvedDecisionAnswers, answerDecision, openDecisionTerminal, getProjectName } = useInboxHost();
  const decision: DecisionView | null = getDecision(item.refId);
  const projectName = getProjectName(item.projectId);
  const [answers, setAnswers] = useState<DecisionAnswer[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    setBusy(false);
    if (decision) {
      setAnswers(decision.questions.map((q) => ({ questionId: q.id, optionIds: [], text: "" })));
    } else {
      setAnswers([]);
    }
  }, [item.id, decision?.id]);

  const setQuestionAnswer = (questionId: string, optionIds: string[], text: string) => {
    setAnswers((prev) => {
      const has = prev.some((a) => a.questionId === questionId);
      const next = { questionId, optionIds, text };
      return has ? prev.map((a) => (a.questionId === questionId ? next : a)) : [...prev, next];
    });
  };

  const canSubmit = Boolean(decision && item.pending && decision.status === "pending" && decision.answerMode !== "terminal" && validAnswers(decision.questions, answers));

  async function submit() {
    if (!decision || !canSubmit || busy) return;
    setBusy(true);
    setError("");
    try {
      await answerDecision(decision.id, answers);
      toast.success("Decision sent");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your answer.");
    } finally {
      setBusy(false);
    }
  }

  async function toTerminal() {
    if (!decision || busy) return;
    setBusy(true);
    setError("");
    try {
      await openDecisionTerminal(decision.id);
      toast.info("Moved to terminal");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not switch to terminal.");
    } finally {
      setBusy(false);
    }
  }

  const savedAnswers = resolvedDecisionAnswers[item.refId];

  return (
    <div className="wa-floq-scroll">
      <div className="wa-floq-container">
        <article className="wa-floq-card" aria-label={item.title}>
          <header className="wa-floq-card-head">
            <div className="wa-floq-meta">
              <span className="wa-floq-kind-badge">
                <IconGavel size={14} aria-hidden="true" />
                Decision
              </span>
              {item.pending ? (
                <span className="wa-floq-needs-you">Needs you</span>
              ) : (
                <span className="wa-floq-state">Answered</span>
              )}
              <AgentIdentity sessionId={item.sessionId} sessionTitle={item.sessionTitle} size={18} />
              {projectName && <span className="wa-floq-proj">{projectName}</span>}
            </div>
            <time className="wa-floq-time" dateTime={item.createdAt}>{fullDate(item.createdAt)}</time>
          </header>

          {!item.pending ? (
            <>
              <h3 className="wa-floq-card-title">{item.title}</h3>
              <p className="wa-floq-resolved-note">
                <IconCheck size={15} aria-hidden="true" />
                This decision has already been answered.
              </p>
              {savedAnswers && savedAnswers.length > 0 && (
                <div className="wa-floq-saved-answers">
                  {savedAnswers.map((a) => (
                    <div key={a.questionId} className="wa-floq-saved-row">
                      {a.optionIds.length > 0 && <span>Selected: {a.optionIds.join(", ")}</span>}
                      {a.text.trim() && <span>Note: {a.text}</span>}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : decision ? (
            <div className="wa-dec-questions">
              {decision.questions.map((q) => {
                const value = answers.find((a) => a.questionId === q.id) ?? { questionId: q.id, optionIds: [], text: "" };
                return (
                  <fieldset key={q.id} className="wa-dec-q">
                    <legend className="wa-dec-legend">
                      {q.header && <span className="wa-dec-header">{q.header}</span>}
                      <span className="wa-floq-card-title">{q.question}</span>
                    </legend>
                    {decision.answerMode === "terminal" ? (
                      <p className="wa-floq-empty-body">Answer this prompt directly in the agent&apos;s terminal.</p>
                    ) : (
                      <>
                        {q.options.length > 0 && (
                          <div className="wa-dec-opts">
                            {q.options.map((opt) => {
                              const checked = value.optionIds.includes(opt.id);
                              return (
                                <label key={opt.id} className={cn("wa-dec-opt", checked && "wa-dec-opt-on")}>
                                  <input
                                    type={q.multiSelect ? "checkbox" : "radio"}
                                    name={`dec-${decision.id}-${q.id}`}
                                    disabled={busy}
                                    checked={checked}
                                    onChange={(e) => {
                                      const nextIds = q.multiSelect
                                        ? e.target.checked
                                          ? [...value.optionIds, opt.id]
                                          : value.optionIds.filter((x) => x !== opt.id)
                                        : [opt.id];
                                      setQuestionAnswer(q.id, nextIds, value.text);
                                    }}
                                  />
                                  <span className="wa-dec-opt-body">
                                    <strong>{opt.label}</strong>
                                    {opt.description && <small>{opt.description}</small>}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                        {q.allowText && (
                          <div className="wa-dec-text">
                            <label htmlFor={`dec-dir-${decision.id}-${q.id}`}>Direction</label>
                            <textarea
                              id={`dec-dir-${decision.id}-${q.id}`}
                              rows={2}
                              disabled={busy}
                              placeholder="Add direction…"
                              value={value.text}
                              onChange={(e) => setQuestionAnswer(q.id, value.optionIds, e.target.value)}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </fieldset>
                );
              })}
            </div>
          ) : (
            <>
              <h3 className="wa-floq-card-title">{item.title}</h3>
              <p className="wa-floq-empty-body">Loading decision options…</p>
            </>
          )}

          {error && <p role="alert" className="wa-floq-error">{error}</p>}

          <footer className="wa-floq-card-actions">
            {item.pending && decision && decision.answerMode !== "terminal" && (
              <Button type="button" size="sm" disabled={!canSubmit || busy} onClick={() => void submit()}>
                {busy ? "Sending…" : "Send answer"}
              </Button>
            )}
            {item.pending && decision?.source === "native" && (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void toTerminal()}>
                <IconTerminal2 size={15} aria-hidden="true" />
                Open terminal
              </Button>
            )}
            {(item.sessionId || item.projectId) && (
              <Button type="button" variant="outline" size="sm" onClick={onOpenAgent}>
                <IconExternalLink size={15} aria-hidden="true" />
                Open agent
              </Button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}

function ApprovalDetail({
  item,
  onOpenAgent,
}: {
  item: InboxItem;
  onOpenAgent: () => void;
}) {
  const { getApproval, answerApproval, getProjectName } = useInboxHost();
  const approvalItem = getApproval(item.refId);
  const projectName = getProjectName(item.projectId);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [outcome, setOutcome] = useState<"allowed" | "denied" | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setBusy(null);
    setOutcome(null);
    setError("");
  }, [item.id]);

  const approval = approvalItem?.approval ?? null;
  const action = approval?.action ?? item.title;
  const detail = approval?.detail ?? item.body ?? "";
  const level = riskLevel(action, detail, approval?.irreversible ?? false);
  const stillPending = item.pending && (!approvalItem || approvalItem.state === "pending") && !outcome;

  async function decide(decision: "allow" | "deny") {
    if (!stillPending || busy) return;
    setBusy(decision);
    setError("");
    try {
      await answerApproval(item.refId, decision);
      setOutcome(decision === "allow" ? "allowed" : "denied");
      toast.success(decision === "allow" ? "Approved" : "Denied");
    } catch (e) {
      setError(e instanceof Error ? e.message : "This request already expired or was answered.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="wa-floq-scroll">
      <div className="wa-floq-container">
        <article className="wa-floq-card" data-risk={level} aria-label="Approval request">
          <header className="wa-floq-card-head">
            <div className="wa-floq-meta">
              <span className="wa-floq-kind-badge">
                <IconShieldLock size={14} aria-hidden="true" />
                Approval
              </span>
              {stillPending ? (
                <span className="wa-floq-needs-you">Needs you</span>
              ) : (
                <span className="wa-floq-state">
                  {outcome === "allowed" ? "Approved" : outcome === "denied" ? "Denied" : "Closed"}
                </span>
              )}
              {level !== "neutral" && (
                <span className="wa-floq-risk">
                  <IconAlertTriangle size={13} aria-hidden="true" />
                  {RISK_LABEL[level]}
                </span>
              )}
            </div>
            <time className="wa-floq-time" dateTime={item.createdAt}>{fullDate(item.createdAt)}</time>
          </header>

          <div className="wa-floq-agents-line">
            {approval ? (
              <>
                <span className="wa-floq-agent-chip">
                  <AgentAvatar session={approval.requester} size={18} />
                  <span>{actorLabel(approval.requester)}</span>
                </span>
                {approval.requester.id !== approval.target.id && (
                  <>
                    <span className="wa-floq-sep" aria-hidden="true">→</span>
                    <span className="wa-floq-agent-chip">
                      <AgentAvatar session={approval.target} size={18} />
                      <span>{actorLabel(approval.target)}</span>
                    </span>
                  </>
                )}
              </>
            ) : (
              <AgentIdentity sessionId={item.sessionId} sessionTitle={item.sessionTitle} size={20} />
            )}
            {projectName && <span className="wa-floq-proj">{projectName}</span>}
          </div>

          <pre className={cn("wa-floq-code", level !== "neutral" && "wa-floq-code-risk")}>{action}</pre>
          {detail && <p className="wa-floq-detail-text">{detail}</p>}
          {error && <p role="alert" className="wa-floq-error">{error}</p>}

          <footer className="wa-floq-card-actions">
            {stillPending ? (
              <>
                <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void decide("deny")}>
                  <IconX size={15} aria-hidden="true" />
                  {busy === "deny" ? "Denying…" : "Deny"}
                </Button>
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => void decide("allow")}>
                  <IconCheck size={15} aria-hidden="true" />
                  {busy === "allow" ? "Allowing…" : "Allow once"}
                </Button>
              </>
            ) : (
              <span className="wa-floq-resolved-note">
                <IconCheck size={15} aria-hidden="true" />
                {outcome === "allowed" ? "Approved · agent notified" : outcome === "denied" ? "Denied · agent notified" : "This approval request is closed."}
              </span>
            )}
            {(item.sessionId || item.projectId) && (
              <Button type="button" variant="ghost" size="sm" onClick={onOpenAgent}>
                <IconExternalLink size={15} aria-hidden="true" />
                Open agent
              </Button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}

function NotificationDetail({
  item,
  onOpenAgent,
}: {
  item: InboxItem;
  onOpenAgent: () => void;
}) {
  const { getNotification, runNotificationAction, runPluginNotificationAction, getProjectName } = useInboxHost();
  const notification: AppNotification | null = getNotification(item.refId);
  const projectName = getProjectName(item.projectId);
  const level = item.level ?? "info";
  const meta = levelMeta[level];
  const LevelIcon = meta.Icon ?? IconInfoCircle;
  const html = useMemo(() => (item.body ? markdownToHtml(item.body) : ""), [item.body]);
  const [busyAction, setBusyAction] = useState("");

  const openLabel = notification?.action?.label ?? (notification?.plugin?.target ? "Open" : null);

  async function runPluginAction(actionId: string) {
    if (!notification || busyAction) return;
    setBusyAction(actionId);
    try {
      await runPluginNotificationAction(notification.id, actionId);
      toast.success("Done");
    } catch (e) {
      toast.error("Action failed", { description: e instanceof Error ? e.message : "Something went wrong." });
    } finally {
      setBusyAction("");
    }
  }

  return (
    <div className="wa-floq-scroll">
      <div className="wa-floq-container">
        <article className="wa-floq-card" aria-label={item.title}>
          <header className="wa-floq-card-head">
            <div className="wa-floq-meta">
              <span className="wa-floq-kind-badge" data-level={level}>
                <LevelIcon size={14} className={meta.tone} aria-hidden="true" />
                {meta.label}
              </span>
              {item.category && <span className="wa-floq-tag">{item.category}</span>}
              <AgentIdentity sessionId={item.sessionId} sessionTitle={item.sessionTitle} size={18} />
              {projectName && <span className="wa-floq-proj">{projectName}</span>}
            </div>
            <time className="wa-floq-time" dateTime={item.createdAt}>{fullDate(item.createdAt)}</time>
          </header>

          <h3 className="wa-floq-card-title">{item.title}</h3>
          {html ? (
            <div className="wa-md" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="wa-floq-empty-body">No additional details.</p>
          )}

          <footer className="wa-floq-card-actions">
            {notification && openLabel && (
              <Button type="button" size="sm" onClick={() => runNotificationAction(notification)}>
                <IconExternalLink size={15} aria-hidden="true" />
                {openLabel}
              </Button>
            )}
            {notification?.plugin?.actions.map((act) => (
              <Button
                key={act.id}
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction !== ""}
                onClick={() => void runPluginAction(act.id)}
              >
                {busyAction === act.id ? "Working…" : act.label}
              </Button>
            ))}
            {(item.sessionId || item.projectId) && notification?.action?.kind !== "agent" && (
              <Button type="button" variant="outline" size="sm" onClick={onOpenAgent}>
                <IconExternalLink size={15} aria-hidden="true" />
                Open agent
              </Button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}

/** Right pane for any Floq Inbox item (agent-message, decision, approval, notification). */
export function FloqItemDetail({ item, now, onBack }: Props) {
  const { focusAgent, getSession, getProjectName, markFloqRead } = useInboxHost();
  const session = getSession(item.sessionId);
  const projectName = getProjectName(item.projectId);
  const kindLabel =
    item.kind === "agent-message"
      ? "Agent message"
      : item.kind === "decision"
        ? "Decision"
        : item.kind === "approval"
          ? "Approval"
          : "Notification";

  const headSubtitle = [
    item.sessionTitle || session?.title || kindLabel,
    projectName,
    relativeTime(item.createdAt, now),
  ]
    .filter(Boolean)
    .join(" · ");

  const LevelIcon = item.level ? levelMeta[item.level].Icon : IconInfoCircle;
  const levelTone = item.level ? levelMeta[item.level].tone : "";

  const openAgent = () => focusAgent(item.sessionId, item.projectId);

  return (
    <section className="wa-pane wa-chat-pane wa-floq-pane" aria-label={kindLabel}>
      <div className="wa-head wa-chat-head floq-sticky-head">
        <Button type="button" variant="ghost" size="icon" className="wa-iconbtn wa-back" aria-label="Back to inbox" onClick={onBack}>
          <IconArrowLeft size={20} aria-hidden="true" />
        </Button>
        <span className="wa-floq-head-ico" data-kind={item.kind} data-pending={item.pending ? "true" : undefined} style={{ "--wa-h": "24" } as CSSProperties}>
          {item.kind === "agent-message" ? (
            session ? <AgentAvatar session={session} size={32} /> : item.sessionId ? <AgentAvatar session={{ id: item.sessionId, provider: item.provider ?? "claude" }} size={32} badge={!!item.provider} /> : <IconRobot size={18} aria-hidden="true" />
          ) : item.kind === "decision" ? (
            <IconGavel size={18} aria-hidden="true" />
          ) : item.kind === "approval" ? (
            <IconShieldLock size={18} aria-hidden="true" />
          ) : (
            <LevelIcon size={18} className={levelTone} aria-hidden="true" />
          )}
        </span>
        <div className="wa-who" title={item.title}>
          <b>{item.kind === "agent-message" ? (session?.title || item.sessionTitle || item.title) : item.title}</b>
          <span>{headSubtitle}</span>
        </div>
        <div className="wa-head-actions">
          {!item.read && (
            <Button type="button" variant="ghost" size="sm" onClick={() => markFloqRead([item.id])}>
              Mark read
            </Button>
          )}
          {(session || item.projectId) && (
            <Button type="button" variant="outline" size="sm" onClick={openAgent}>
              <IconExternalLink size={14} aria-hidden="true" />
              Open agent
            </Button>
          )}
        </div>
      </div>

      {item.kind === "agent-message" ? (
        <AgentMessageDetail item={item} onOpenAgent={openAgent} />
      ) : item.kind === "decision" ? (
        <DecisionDetail item={item} onOpenAgent={openAgent} />
      ) : item.kind === "approval" ? (
        <ApprovalDetail item={item} onOpenAgent={openAgent} />
      ) : (
        <NotificationDetail item={item} onOpenAgent={openAgent} />
      )}
    </section>
  );
}
