import { useEffect, useState, type ReactNode } from "react";
import { IconAlertTriangle, IconCheck, IconCopy, IconDots, IconExternalLink, IconInfoCircle, IconMessageQuestion, IconShieldPlus, IconShieldQuestion, IconTerminal2, IconX } from "@/components/icons";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { actorLabel, RISK_LABEL, riskLevel } from "@/lib/approval-format";
import { agentName } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { copyText } from "@/lib/clipboard";
import { openNewStandingApproval, useStandingApprovalsState } from "@/lib/standing-approvals-store";
import { validAnswers } from "@/lib/island-contract";
import type { DecisionAnswer } from "@/lib/runtime/types";
import { approvalCardState, cardStateLabel, decisionCardState, endedStatus, isGoneError, type CardState } from "./agent-card-state";
import { looksLikeCommand } from "./chat-model";
import type { InboxItem } from "./inbox-model";
import { CARD } from "./parts";
import { useInbox } from "./use-inbox";

interface Props {
  item: InboxItem;
  /** The status stored on the conversation entry. */
  recorded?: string | null;
  focus?: boolean;
}

const failure = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Frame of a request: a heading, one line of detail, then its content. */
function Card({ state, label, icon: Icon, title, detail, children }: { state: CardState; label: string; icon: typeof IconShieldQuestion; title?: string; detail?: string; children: ReactNode }) {
  return (
    <section aria-label={label} data-state={state} className={cn(CARD, "space-y-3 p-4")}>
      {title && <div>
        <h3 className="flex items-start gap-2 text-sm font-semibold"><Icon className={cn("mt-0.5 size-4 shrink-0", state === "pending" ? "text-primary-text" : "text-muted-foreground")} aria-hidden="true" /><span className="min-w-0 wrap-anywhere">{title}</span></h3>
        {detail && <p className="mt-1.5 text-[13px] whitespace-pre-wrap text-muted-foreground wrap-anywhere">{detail}</p>}
      </div>}
      {children}
    </section>
  );
}

const Problem = ({ text }: { text: string }) => (text ? <p role="alert" className="text-xs text-destructive">{text}</p> : null);

function Outcome({ state, children }: { state: CardState; children?: ReactNode }) {
  const Icon = state === "approved" || state === "answered" ? IconCheck : state === "denied" ? IconX : IconInfoCircle;
  return <p role="status" className="flex items-start gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="mt-px size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 wrap-anywhere">{cardStateLabel(state)}{children}</span></p>;
}

/** An agent's question. Answered here, or in the agent's terminal when the question lives there. `focus`: it is the page, not a card in a conversation. */
export function DecisionCard({ item, recorded = null, focus = false }: Props) {
  const { getDecision, answerDecision, decisionToTerminal } = useInbox();
  const decision = getDecision(item.refId);
  const [answers, setAnswers] = useState<DecisionAnswer[]>([]);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState<"send" | "terminal" | null>(null);
  const [error, setError] = useState("");
  const decisionId = decision?.id;
  // A new question starts empty; the same one keeps what was filled in while its data is refreshed.
  useEffect(() => { setAnswers(decision ? decision.questions.map((q) => ({ questionId: q.id, optionIds: [], text: "" })) : []); setWriting(false); setError(""); }, [decisionId]);

  const state = decisionCardState({ itemPending: item.pending, status: decision?.status ?? null, recorded });
  const inTerminal = decision?.answerMode === "terminal";
  const canSend = !!decision && !inTerminal && validAnswers(decision.questions, answers);
  const change = (questionId: string, patch: Partial<DecisionAnswer>) => setAnswers((list) => list.map((a) => (a.questionId === questionId ? { ...a, ...patch } : a)));
  const run = async (kind: "send" | "terminal", action: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError("");
    try { await action(); } catch (e) { setError(failure(e, kind === "send" ? "Could not send your answer." : "Could not move this to the terminal.")); } finally { setBusy(null); }
  };

  const chosen = (decision?.response?.answers ?? []).flatMap((a) => {
    const question = decision?.questions.find((q) => q.id === a.questionId);
    return [...a.optionIds.map((id) => question?.options.find((o) => o.id === id)?.label ?? id), ...(a.text.trim() ? [a.text.trim()] : [])];
  });
  const label = `Question: ${item.title}`;
  if (state !== "pending" || !decision) {
    return <Card state={state} label={label} icon={IconMessageQuestion} title={item.title}>
      {state !== "pending" ? <Outcome state={state}>{chosen.length > 0 && `: ${chosen.join(", ")}`}</Outcome> : <p className="text-xs text-muted-foreground">Loading the options…</p>}
    </Card>;
  }

  const canWrite = !inTerminal && !writing && decision.questions.some((q) => q.allowText && q.options.length > 0);
  const form = (
    <form className={focus ? "space-y-6" : "space-y-4"} onSubmit={(e) => { e.preventDefault(); if (canSend) void run("send", () => answerDecision(decision.id, answers)); }}>
      {decision.questions.map((q) => {
        const value = answers.find((a) => a.questionId === q.id);
        return (
          <fieldset key={q.id} disabled={busy !== null} className="min-w-0 space-y-2">
            <legend className={focus ? "mb-4 text-xl leading-snug font-semibold tracking-tight wrap-anywhere" : "mb-3 text-sm font-semibold wrap-anywhere"}>{q.question}</legend>
            {inTerminal ? <p className="text-[13px] text-muted-foreground">Answer this in the agent&apos;s terminal.</p> : <>
              {q.options.map((option) => (
                <label key={option.id} className="request-option">
                  <input type={q.multiSelect ? "checkbox" : "radio"} name={`${decision.id}-${q.id}`} checked={!!value?.optionIds.includes(option.id)}
                    onChange={(e) => change(q.id, { optionIds: !q.multiSelect ? [option.id] : e.target.checked ? [...(value?.optionIds ?? []), option.id] : (value?.optionIds ?? []).filter((id) => id !== option.id) })} />
                  <span className="min-w-0 text-sm font-medium wrap-anywhere">{option.label}{option.description && <span className="mt-0.5 block text-[13px] font-normal text-muted-foreground">{option.description}</span>}</span>
                </label>
              ))}
              {q.allowText && (writing || !q.options.length) && <Textarea rows={2} autoFocus={writing} aria-label={`Your own words: ${q.question}`} placeholder="Your answer" value={value?.text ?? ""} onChange={(e) => change(q.id, { text: e.target.value })} />}
            </>}
          </fieldset>
        );
      })}
      <Problem text={error} />
      <div className="flex flex-wrap gap-2">
        {!inTerminal && <Button type="submit" disabled={!canSend || busy !== null} loading={busy === "send"}>Answer</Button>}
        {canWrite && <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => setWriting(true)}>Write something else</Button>}
        {decision.source === "native" && <Button type="button" variant="secondary" disabled={busy !== null} loading={busy === "terminal"} onClick={() => void run("terminal", () => decisionToTerminal(decision.id))}><IconTerminal2 aria-hidden="true" />Answer in terminal</Button>}
      </div>
    </form>
  );
  return focus ? <section aria-label={label}>{form}</section> : <Card state={state} label={label} icon={IconMessageQuestion}>{form}</Card>;
}

/** An agent asks to do something. Only a request that can still be answered shows Deny and Allow. */
export function ApprovalCard({ item, recorded = item.status ?? null }: Props) {
  const { getApproval, answerApproval, getSession, openAgent } = useInbox();
  const { bots } = useBots();
  const { supported: standing } = useStandingApprovalsState();
  const live = getApproval(item.refId);
  const approval = live?.approval ?? null;
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState("");
  const action = approval?.action ?? item.title;
  const detail = approval?.detail || item.body || "";
  const risk = riskLevel(action, detail, approval?.irreversible ?? false, approval?.admin);
  const end = live?.deadline ?? (approval ? Date.parse(approval.expiresAt) : null);
  const deadline = end !== null && Number.isFinite(end) ? end : null;
  // Take the buttons away at the deadline, not at the next refresh.
  const [, tick] = useState(0);
  useEffect(() => {
    if (deadline === null || deadline <= Date.now()) return;
    const timer = window.setTimeout(() => tick((n) => n + 1), Math.min(deadline - Date.now() + 50, 2_147_000_000));
    return () => window.clearTimeout(timer);
  }, [deadline]);
  const state = approvalCardState({ itemPending: item.pending, live: live?.state ?? null, outcome, recorded, deadline, now: Date.now() });

  async function decide(decision: "allow" | "deny") {
    if (busy) return;
    setBusy(decision);
    setError("");
    try {
      await answerApproval(item.refId, decision);
      setOutcome(decision === "allow" ? "allowed" : "denied");
    } catch (e) {
      const text = failure(e, "");
      if (isGoneError(text)) setOutcome(endedStatus(e)); // the runtime no longer waits for it
      else setError(text || "Could not send your answer.");
    } finally { setBusy(null); }
  }

  const target = approval && approval.requester.id !== approval.target.id ? `For ${actorLabel(approval.target)}` : "";
  const session = getSession(item.sessionId);
  const who = (session && agentName(session, bots)) || (approval ? actorLabel(approval.requester) : item.sessionTitle) || "An agent";
  const command = approval?.admin || looksLikeCommand(action);
  const agent = session?.id ?? null;
  return (
    <Card state={state} label={`Request: ${action}`} icon={IconShieldQuestion} title={approval?.admin ? `${who} wants to run this as administrator` : command ? `${who} wants to run this command` : `${who} needs your OK`} detail={[detail, target].filter(Boolean).join("\n")}>
      <div className="chat-command" data-prompt={command || undefined}>{action.replace(/^\$\s*/, "")}</div>
      {state === "pending" ? <>
        {risk !== "neutral" && <p className="flex items-center gap-1.5 text-xs font-medium"><IconAlertTriangle className="size-3.5" aria-hidden="true" />{RISK_LABEL[risk]}</p>}
        <Problem text={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy !== null} loading={busy === "deny"} onClick={() => void decide("deny")}>Deny</Button>
          <Button type="button" disabled={busy !== null} loading={busy === "allow"} onClick={() => void decide("allow")}>Allow</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="secondary" size="icon" aria-label="More"><IconDots aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {agent && standing !== false && !approval?.admin && <DropdownMenuItem onSelect={() => openNewStandingApproval(agent)}><IconShieldPlus aria-hidden="true" />Allow for a while…</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => { copyText(action).then(() => toast.success("Copied"), () => toast.error("Could not copy")); }}><IconCopy aria-hidden="true" />Copy</DropdownMenuItem>
              {agent && <DropdownMenuItem onSelect={() => openAgent(agent, item.projectId)}><IconExternalLink aria-hidden="true" />Open agent</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </> : <Outcome state={state} />}
    </Card>
  );
}

export const RequestCard = (props: Props) => (props.item.kind === "decision" ? <DecisionCard {...props} /> : <ApprovalCard {...props} />);
