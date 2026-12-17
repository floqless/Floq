import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { normalizeAgentText, splitRelayedMessage } from "./agent-text";
import { Composer, type ComposerHandle } from "./composer";
import type { Chat } from "@whatsapp-shared/chat";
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
import { approvalCardState, cardStateLabel, decisionCardState, isGoneError, type CardState } from "./agent-card-state";
import type { ProviderId } from "@/lib/runtime/types";

interface Props {
  item: InboxItem;
  now: Date;
  onBack: () => void;
}

const clockTime = (value: string | number | Date) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };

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
}: {
  item: InboxItem;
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
  inline = false,
  first = true,
  recorded = null,
}: {
  item: InboxItem;
  inline?: boolean;
  first?: boolean;
  recorded?: string | null;
}) {
  const { getDecision, getSession, resolvedDecisionAnswers, answerDecision, openDecisionTerminal, getProjectName } = useInboxHost();
  const decision: DecisionView | null = getDecision(item.refId);
  const projectName = getProjectName(item.projectId);
  const sessionTitle = getSession(item.sessionId)?.title || item.sessionTitle || "Agent";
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

  const cardState = decisionCardState({ itemPending: item.pending, status: decision?.status ?? null, recorded });
  const canSubmit = Boolean(decision && cardState === "pending" && decision.status === "pending" && decision.answerMode !== "terminal" && validAnswers(decision.questions, answers));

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

  const savedAnswers = resolvedDecisionAnswers[item.refId] ?? decision?.response?.answers;

  if (inline) {
    const chosen = (savedAnswers ?? []).flatMap((a) => {
      const q = decision?.questions.find((x) => x.id === a.questionId);
      const labels = a.optionIds.map((id) => q?.options.find((o) => o.id === id)?.label ?? id);
      return [...labels, ...(a.text.trim() ? [`“${a.text.trim()}”`] : [])];
    });
    return (
      <div className="wa-agent-msg" data-direction="agent" data-first={first} data-kind="decision">
        <article className="wa-agent-bubble wa-agent-card" data-state={cardState} aria-label={`Decision: ${item.title}`}>
          <small className="wa-agent-from">Decision · {sessionTitle}</small>
          {cardState !== "pending" ? (
            <>
              <p className="wa-agent-card-title">{item.title}</p>
              <p className="wa-agent-final" data-state={cardState}>
                {cardState === "answered" ? <IconCheck size={14} aria-hidden="true" /> : <IconInfoCircle size={14} aria-hidden="true" />}
                <span>{cardStateLabel(cardState)}{chosen.length > 0 ? `: ${chosen.join(", ")}` : ""}</span>
              </p>
            </>
          ) : decision ? (
            <div className="wa-agent-questions">
              {decision.questions.map((q) => {
                const value = answers.find((a) => a.questionId === q.id) ?? { questionId: q.id, optionIds: [], text: "" };
                return (
                  <fieldset key={q.id} className="wa-agent-q">
                    <legend className="wa-agent-card-title">{q.question}</legend>
                    {decision.answerMode === "terminal" ? (
                      <p className="wa-agent-card-detail">Answer this prompt directly in the agent&apos;s terminal.</p>
                    ) : (
                      <>
                        {q.options.length > 0 && (
                          <div className="wa-agent-opts">
                            {q.options.map((opt) => {
                              const checked = value.optionIds.includes(opt.id);
                              return (
                                <label key={opt.id} className="wa-agent-opt" data-on={checked}>
                                  <input
                                    type={q.multiSelect ? "checkbox" : "radio"}
                                    name={`dec-${decision.id}-${q.id}`}
                                    disabled={busy}
                                    checked={checked}
                                    onChange={(e) => {
                                      const nextIds = q.multiSelect
                                        ? e.target.checked ? [...value.optionIds, opt.id] : value.optionIds.filter((x) => x !== opt.id)
                                        : [opt.id];
                                      setQuestionAnswer(q.id, nextIds, value.text);
                                    }}
                                  />
                                  <span className="wa-agent-opt-body">
                                    <strong>{opt.label}</strong>
                                    {opt.description && <small>{opt.description}</small>}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                        {q.allowText && (
                          <div className="wa-agent-dir">
                            <label htmlFor={`dec-dir-${decision.id}-${q.id}`}>Direction</label>
                            <textarea id={`dec-dir-${decision.id}-${q.id}`} rows={2} disabled={busy} placeholder="Add direction…" value={value.text}
                              onChange={(e) => setQuestionAnswer(q.id, value.optionIds, e.target.value)} />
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
              <p className="wa-agent-card-title">{item.title}</p>
              <p className="wa-agent-card-detail">Loading decision options…</p>
            </>
          )}
          {error && <p role="alert" className="wa-agent-error">{error}</p>}
          {cardState === "pending" && decision && (
            <div className="wa-agent-actions">
              {decision.answerMode !== "terminal" && <button type="button" className="wa-agent-btn" data-primary disabled={!canSubmit || busy} onClick={() => void submit()}>{busy ? "Sending…" : "Send answer"}</button>}
              {decision.source === "native" && <button type="button" className="wa-agent-btn" disabled={busy} onClick={() => void toTerminal()}><IconTerminal2 size={14} aria-hidden="true" />Open terminal</button>}
            </div>
          )}
          <time className="wa-agent-time" dateTime={item.createdAt}>{clockTime(item.createdAt)}</time>
        </article>
      </div>
    );
  }

  return (
    <div className={cn("wa-floq-scroll", inline && "wa-agent-inline-event")}>
      <div className="wa-floq-container">
        <article className="wa-floq-card" aria-label={item.title}>
          <header className="wa-floq-card-head">
            <div className="wa-floq-meta">
              {inline ? <span className="wa-agent-event-label">Decision · {sessionTitle} · {new Date(item.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span> : <span className="wa-floq-kind-badge"><IconGavel size={14} aria-hidden="true" />Decision</span>}
              {item.pending ? (
                <span className="wa-floq-needs-you">Needs you</span>
              ) : (
                <span className="wa-floq-state">Answered</span>
              )}
              {!inline && <AgentIdentity sessionId={item.sessionId} sessionTitle={item.sessionTitle} size={18} />}
              {!inline && projectName && <span className="wa-floq-proj">{projectName}</span>}
            </div>
            {!inline && <time className="wa-floq-time" dateTime={item.createdAt}>{fullDate(item.createdAt)}</time>}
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
                      {q.header && !inline && <span className="wa-dec-header">{q.header}</span>}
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
          </footer>
        </article>
      </div>
    </div>
  );
}

function ApprovalDetail({
  item,
  inline = false,
  first = true,
  recorded = null,
}: {
  item: InboxItem;
  inline?: boolean;
  first?: boolean;
  recorded?: string | null;
}) {
  const { getApproval, answerApproval, getProjectName } = useInboxHost();
  const approvalItem = getApproval(item.refId);
  const projectName = getProjectName(item.projectId);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [outcome, setOutcome] = useState<"allowed" | "denied" | "expired" | null>(null);
  const [outcomeAt, setOutcomeAt] = useState<number | null>(null);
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
  const deadline = approvalItem?.deadline ?? (approval ? Date.parse(approval.expiresAt) : null);
  const cardState: CardState = approvalCardState({ itemPending: item.pending, live: approvalItem?.state ?? null, outcome, recorded, deadline: Number.isFinite(deadline) ? deadline : null, now: Date.now() });
  const stillPending = cardState === "pending";
  const finalAt = outcomeAt ?? (cardState === "expired" && deadline && Number.isFinite(deadline) ? deadline : item.createdAt);

  async function decide(decision: "allow" | "deny") {
    if (!stillPending || busy) return;
    setBusy(decision);
    setError("");
    try {
      await answerApproval(item.refId, decision);
      setOutcome(decision === "allow" ? "allowed" : "denied");
      setOutcomeAt(Date.now());
      toast.success(decision === "allow" ? "Approved" : "Denied");
    } catch (e) {
      const text = e instanceof Error ? e.message : "";
      if (!text || isGoneError(text)) { setOutcome("expired"); setOutcomeAt(Date.now()); } // the runtime no longer has it pending: show the final state, not the buttons
      else setError(text);
    } finally {
      setBusy(null);
    }
  }

  if (inline) {
    return (
      <div className="wa-agent-msg" data-direction="agent" data-first={first} data-kind="approval">
        <article className="wa-agent-bubble wa-agent-card" data-state={cardState} data-risk={level} aria-label={`Approval request: ${action}`}>
          <small className="wa-agent-from">
            Approval request · {approval ? actorLabel(approval.requester) : item.sessionTitle || "Agent"}
            {approval && approval.requester.id !== approval.target.id ? ` → ${actorLabel(approval.target)}` : ""}
          </small>
          <p className="wa-agent-card-title">{action}</p>
          {detail && <p className="wa-agent-card-detail">{detail}</p>}
          {level !== "neutral" && stillPending && <p className="wa-agent-risk"><IconAlertTriangle size={13} aria-hidden="true" />{RISK_LABEL[level]}</p>}
          {error && <p role="alert" className="wa-agent-error">{error}</p>}
          {stillPending ? (
            <div className="wa-agent-actions">
              <button type="button" className="wa-agent-btn" disabled={busy !== null} onClick={() => void decide("deny")}><IconX size={14} aria-hidden="true" />{busy === "deny" ? "Denying…" : "Deny"}</button>
              <button type="button" className="wa-agent-btn" data-primary disabled={busy !== null} onClick={() => void decide("allow")}><IconCheck size={14} aria-hidden="true" />{busy === "allow" ? "Allowing…" : "Allow once"}</button>
            </div>
          ) : (
            <p className="wa-agent-final" data-state={cardState}>
              {cardState === "approved" ? <IconCheck size={14} aria-hidden="true" /> : cardState === "denied" ? <IconX size={14} aria-hidden="true" /> : <IconInfoCircle size={14} aria-hidden="true" />}
              <span>{cardStateLabel(cardState)} · {clockTime(finalAt)}</span>
            </p>
          )}
          <time className="wa-agent-time" dateTime={item.createdAt}>{clockTime(item.createdAt)}</time>
        </article>
      </div>
    );
  }

  return (
    <div className={cn("wa-floq-scroll", inline && "wa-agent-inline-event")}>
      <div className="wa-floq-container">
        <article className="wa-floq-card wa-floq-approval-card" data-risk={level} aria-label="Approval request">
          <header className="wa-floq-card-head">
            <div className="wa-floq-meta">
              {stillPending ? (
                <span className={inline ? "wa-floq-state" : "wa-floq-needs-you"}>Needs you</span>
              ) : (
                <span className="wa-floq-state">
                  {cardStateLabel(cardState)}
                </span>
              )}
              {!inline && level !== "neutral" && (
                <span className="wa-floq-risk">
                  <IconAlertTriangle size={13} aria-hidden="true" />
                  {RISK_LABEL[level]}
                </span>
              )}
            </div>
            <time className="wa-floq-time" dateTime={item.createdAt}>{inline ? new Date(item.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : fullDate(item.createdAt)}</time>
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

          <h3 className="wa-floq-card-title">{action}</h3>
          {detail && <p className="wa-floq-detail-text">{detail}</p>}
          {error && <p role="alert" className="wa-floq-error">{error}</p>}

          {stillPending || !inline ? <footer className="wa-floq-card-actions">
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
          </footer> : null}
        </article>
      </div>
    </div>
  );
}

function NotificationDetail({
  item,
}: {
  item: InboxItem;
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
          </footer>
        </article>
      </div>
    </div>
  );
}

type AgentTimelineMessage = {
  id: string;
  kind: string;
  eventKind: string | null;
  body: string;
  status: string | null;
  direction: "user" | "agent" | null;
  createdAt: string;
  data: Record<string, unknown> | null;
};

function dayKey(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(value: string, now: Date) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (dayKey(value) === dayKey(now.toISOString())) return "Today";
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(value) === dayKey(yesterday.toISOString())) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

function AgentMessageBubble({ message, first = true }: { message: AgentTimelineMessage; first?: boolean }) {
  const relayed = useMemo(() => splitRelayedMessage(normalizeAgentText(message.body || "")), [message.body]);
  const html = useMemo(() => markdownToHtml(relayed.text, { breaks: true }), [relayed.text]);
  const date = new Date(message.createdAt);
  const status = message.kind === "progress" && (message.status === "done" || message.status === "blocked") ? message.status.toUpperCase() : "";
  return (
    <div className="wa-agent-msg" data-direction={message.direction === "user" ? "user" : "agent"} data-first={first} data-kind={message.kind}>
      <article className="wa-agent-bubble">
        {relayed.from && <small className="wa-agent-from">From {relayed.from}</small>}
        {!relayed.from && message.eventKind === "notification" && <small className="wa-agent-from">Notification</small>}
        <div className="wa-md" dangerouslySetInnerHTML={{ __html: html }} />
        {status && <small className="wa-agent-status">{status}</small>}
        <time className="wa-agent-time" dateTime={message.createdAt}>{Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
      </article>
    </div>
  );
}

function AgentTimelineCard({ message, first = true }: { message: AgentTimelineMessage; first?: boolean }) {
  const { floqItems } = useInboxHost();
  const [kind, ...idParts] = message.id.split(":");
  const refId = idParts.join(":");
  if (kind !== "decision" && kind !== "approval") return null;
  const inboxKind = kind as "decision" | "approval";
  const item = floqItems.find((entry) => entry.kind === inboxKind && entry.refId === refId) ?? {
    id: `${inboxKind === "decision" ? "d" : "a"}:${refId}`,
    refId,
    kind: inboxKind,
    title: message.body,
    body: null,
    createdAt: message.createdAt,
    read: true,
    pending: message.status === "pending",
    sessionId: null,
    sessionTitle: null,
    projectId: null,
    level: null,
    category: null,
  } satisfies InboxItem;
  return inboxKind === "decision" ? <DecisionDetail item={item} inline first={first} recorded={message.status} /> : <ApprovalDetail item={item} inline first={first} recorded={message.status} />;
}

/** Agent conversation view rendered in the same two-pane WhatsApp shell. */
const noop = () => {};
const noUpload = () => Promise.reject(new Error("Attachments are not supported in agent chats."));
const NO_EXTRAS = { media: false, voice: false, poll: false, location: false, contact: false };
export function AgentChatDetail({ sessionId, now, onBack }: { sessionId: string; now: Date; onBack: () => void }) {
  const { getSession, getProjectName, focusAgent, floqItems, getAgentMessages, replyToAgent, refreshFloq } = useInboxHost();
  const session = getSession(sessionId);
  const agentItem = floqItems.find((item) => item.sessionId === sessionId);
  const pending = floqItems.some((item) => item.sessionId === sessionId && item.pending && (item.kind === "decision" || item.kind === "approval"));
  const [messages, setMessages] = useState<AgentTimelineMessage[]>([]);
  const [provider, setProvider] = useState<ProviderId | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const agentChat = useMemo(() => ({ chatId: sessionId }) as unknown as Chat, [sessionId]);
  const log = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const initialScroll = useRef(false);
  const projectName = getProjectName(session?.projectId ?? agentItem?.projectId ?? null);
  const liveState = pending ? "Waiting for you" : session?.state === "running" ? "Working" : session?.state === "sleeping" ? "Asleep" : "Idle";

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const result = await getAgentMessages(sessionId);
      setMessages(result.messages as AgentTimelineMessage[]);
      setProvider(result.provider as ProviderId | null);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this conversation.");
    } finally {
      if (initial) setLoading(false);
    }
  }, [getAgentMessages, sessionId]);

  useEffect(() => { void load(true); const timer = window.setInterval(() => void load(), 5000); return () => window.clearInterval(timer); }, [load]);
  useLayoutEffect(() => {
    const element = log.current;
    if (!element) return;
    if (!loading && !initialScroll.current) {
      window.requestAnimationFrame(() => {
        const current = log.current;
        if (!current) return;
        current.scrollTop = current.scrollHeight;
        initialScroll.current = true;
        nearBottom.current = true;
      });
    } else if (nearBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, loading]);

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || sending) return;
    setSending(true);
    setError("");
    try {
      const delivered = await replyToAgent(sessionId, text);
      if (!delivered) throw new Error("Message was not delivered.");
      await load();
      void refreshFloq();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your message.");
    } finally {
      setSending(false);
      composer.current?.focus();
    }
  };

  let prevDay = "";
  let prevSide = "";
  const sideOf = (message: AgentTimelineMessage) => (message.kind === "decision" || message.kind === "approval" ? "agent" : message.direction === "user" ? "user" : "agent");
  const title = session?.title || agentItem?.sessionTitle || "Agent";
  const projectId = session?.projectId ?? agentItem?.projectId ?? null;
  return (
    <section className="wa-pane wa-chat-pane wa-floq-pane" aria-label={`${title} conversation`}>
      <div className="wa-head wa-chat-head wa-agent-chat-head">
        <Button type="button" variant="ghost" size="icon" className="wa-iconbtn wa-back" aria-label="Back to inbox" onClick={onBack}><IconArrowLeft size={20} aria-hidden="true" /></Button>
        <span className="wa-floq-av wa-floq-av-agent" aria-hidden="true">
          {session ? <AgentAvatar session={session} size={34} /> : <AgentAvatar session={{ id: sessionId, provider: provider ?? "claude" }} size={34} badge={!!provider} />}
        </span>
        <div className="wa-who"><b>{title}</b><span>{liveState}{projectName ? ` · ${projectName}` : ""}</span></div>
        <div className="wa-head-actions">
          {(session || projectId) && <Button type="button" variant="outline" size="sm" onClick={() => focusAgent(sessionId, projectId)}><IconExternalLink size={14} aria-hidden="true" />Open agent</Button>}
        </div>
      </div>
      <div ref={log} className="wa-agent-log" role="log" aria-live="polite" aria-label={`${title} messages`} onScroll={(event) => {
        const element = event.currentTarget;
        nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120;
      }}>
        {loading ? <div className="wa-center">Loading conversation…</div> : messages.map((message) => {
          const day = dayKey(message.createdAt);
          const separator = day !== prevDay;
          const side = sideOf(message);
          const first = separator || side !== prevSide;
          prevDay = day;
          prevSide = side;
          return <div key={message.id}>{separator && <div className="wa-agent-day"><span>{dayLabel(message.createdAt, now)}</span></div>}{message.kind === "decision" || message.kind === "approval" ? <AgentTimelineCard message={message} first={first} /> : <AgentMessageBubble message={message} first={first} />}</div>;
        })}
        {!loading && messages.length === 0 && <div className="wa-center"><strong>No messages yet</strong><p>Send a message to start a conversation with this agent.</p></div>}
        {error && <p role="alert" className="wa-floq-error">{error}</p>}
      </div>
      <Composer ref={composer} chat={agentChat} placeholder="Message agent" focusToken={sessionId} disabled={!session} draft={draft} onChange={setDraft}
        onCancelReply={noop} sending={sending} onSend={({ text }) => void send(text)} onSendVoice={noop} onUpload={noUpload} onDiscardUpload={noop} features={NO_EXTRAS} />
    </section>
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
        <AgentMessageDetail item={item} />
      ) : item.kind === "decision" ? (
        <DecisionDetail item={item} />
      ) : item.kind === "approval" ? (
        <ApprovalDetail item={item} />
      ) : (
        <NotificationDetail item={item} />
      )}
    </section>
  );
}
