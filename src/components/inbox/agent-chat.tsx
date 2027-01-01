import { ChatArtifactProject } from "@/components/inbox/chat-artifact-images";
import { ChatBrowser } from "@/components/inbox/chat-browser";
import { ChatMessageBody, SendingAttachments } from "@/components/inbox/chat-attachments";
import { AgentProgress } from "./claude-progress";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconCircle, IconCircleCheck, IconExternalLink, IconMessage, IconRobot } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { inboxMemory, selectInboxRow, sentMessage, type AgentChatMessage } from "@/lib/inbox-store";
import { agentName } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { ProviderId, SessionSummary } from "@/lib/runtime/types";
import { isGoneError } from "./agent-card-state";
import { normalizeAgentText, splitPlan, splitRelayedMessage, type PlanStep } from "./agent-text";
import { Composer, type ComposerProps } from "./composer";
import { clockTime, dayLabel, fullDate, useNow } from "./format";
import { agentRowId, compareTimeDesc, type InboxItem } from "./inbox-model";
import { LiveLine } from "./live-line";
import { FallbackNotice } from "./fallback-notice";
import { NextRequest } from "./next-request";
import { CARD, COLUMN, DaySeparator, MessageText, PaneTitle, Pill, Who } from "./parts";
import { RequestCard } from "./request-card";
import { ChangedFiles, Notice, PlanCard, ProposalCard, QuestionCard, Steps } from "./transcript";
import { timeline, unreadMessages } from "./transcript-model";
import { InboxProvider, useInbox } from "./use-inbox";
import { MAX_DEPTH, useTranscript } from "./use-transcript";

const POLL_MS = 5000;
/** While the agent works, so the chat keeps up with it. */
const WORKING_POLL_MS = 2000;
/** How long an agent that shows no sign of work yet is given before the chat points at its terminal. */
const QUIET_MS = 45_000;
const STATE: Record<string, string> = { running: "Running", starting: "Starting", sleeping: "Asleep", failed: "Failed" };
/** Tells whether a new answer differs from what is on screen. */
const signature = (list: readonly AgentChatMessage[]) => list.map((m) => `${m.id}|${m.status ?? ""}|${m.body.length}`).join("\n");

function Plan({ steps }: { steps: PlanStep[] }) {
  return (
    <ul aria-label="Plan" className={cn(CARD, "mt-2.5 px-3.5 py-1")}>
      {steps.map((step, i) => {
        const Icon = step.done ? IconCircleCheck : IconCircle;
        return <li key={i} className="flex items-start gap-2.5 py-2 text-[13px]"><Icon className={cn("mt-px size-[17px] shrink-0", step.done ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")} aria-hidden="true" /><span className="min-w-0 wrap-anywhere">{step.text}<span className="sr-only">{step.done ? ", done" : ", to do"}</span></span></li>;
      })}
    </ul>
  );
}

function MessageBody({ message }: { message: AgentChatMessage }) {
  const { before, steps, after } = useMemo(() => splitPlan(splitRelayedMessage(normalizeAgentText(message.body || "")).text), [message.body]);
  const status = message.kind === "progress" ? message.status : null;
  return (
    <>
      {before && <MessageText text={before} />}
      {steps.length > 0 && <Plan steps={steps} />}
      {after && <MessageText text={after} className="mt-2.5" />}
      {(status === "done" || status === "blocked") && <p className="mt-2 flex"><Pill quiet={status === "done"}>{status === "done" ? "Done" : "Blocked"}</Pill></p>}
    </>
  );
}

/** What another agent wrote to this one. */
function Peer({ from, agent, onOpen, children }: { from: string; agent: SessionSummary | undefined; onOpen: (id: string) => void; children: ReactNode }) {
  return (
    <section aria-label={`Message from ${from}`} className={cn(CARD, "p-4")}>
      <div className="mb-2 flex items-center gap-2.5">
        {agent ? <AgentAvatar session={agent} size={20} badge={false} /> : <IconRobot className="size-5 text-muted-foreground" aria-hidden="true" />}
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{from}</h3>
        {agent && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => onOpen(agent.id)}>View chat<span className="sr-only"> of {from}</span></Button>}
      </div>
      {children}
    </section>
  );
}

/** A request inside the conversation: the live inbox item, or what the conversation recorded about it. */
function RequestMessage({ message, sessionId, sessionTitle }: { message: AgentChatMessage; sessionId: string; sessionTitle: string }) {
  const { items } = useInbox();
  const kind = message.kind as "decision" | "approval";
  const refId = message.id.startsWith(`${kind}:`) ? message.id.slice(kind.length + 1) : message.id;
  const item: InboxItem = items.find((x) => x.kind === kind && x.refId === refId) ?? {
    id: `${kind === "decision" ? "d" : "a"}:${refId}`, refId, kind, title: message.body, body: null, createdAt: message.createdAt, read: true,
    pending: message.status === "pending", sessionId, sessionTitle, projectId: null, level: null, category: null,
  };
  return <RequestCard item={item} recorded={message.status} />;
}

export interface AgentChatProps {
  sessionId: string;
  onBack?: () => void;
  /** The page around it shows the title itself. */
  hideHeader?: boolean;
  /** Shown as the author and in the field instead of the session title, for example the bot's name. */
  name?: string;
  /** Stands in place of the field: the conversation can only be read. */
  footer?: ReactNode;
}

/** True once the same message has waited for `QUIET_MS`. Counted here, so a runtime with another clock changes nothing. */
function useQuiet(id: string | null): boolean {
  const [quiet, setQuiet] = useState<string | null>(null);
  useEffect(() => {
    if (!id || id === "sending") return;
    const timer = window.setTimeout(() => setQuiet(id), QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  return id !== null && quiet === id;
}

function Conversation({ sessionId, onBack, hideHeader = false, name, footer }: AgentChatProps) {
  const { sessions, getSession, getProjectName, openAgent, items, getAgentMessages, replyToAgent, getApproval, answerApproval } = useInbox();
  const { view, navigate } = useRuntime();
  const { bots } = useBots();
  const now = useNow();
  const session = getSession(sessionId);
  const item = items.find((x) => x.sessionId === sessionId);
  const remembered = inboxMemory.chats.get(sessionId);
  const [messages, setMessages] = useState<AgentChatMessage[] | null>(remembered?.messages ?? null);
  const [provider, setProvider] = useState<ProviderId | null>(remembered?.provider ?? null);
  const [loadError, setLoadError] = useState("");
  const [sendError, setSendError] = useState("");
  /** On its way to the agent: in the chat at once, until the list has it. */
  const [sending, setSending] = useState<(AgentChatMessage & { caption: string; attachments: Parameters<ComposerProps["onSend"]>[1] }) | null>(null);
  /** The message had to start the agent first. */
  const [waking, setWaking] = useState(false);
  const { transcript, load: loadTranscript } = useTranscript(sessionId);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Distance to the end before older messages come in above, and how far back was read then. */
  const keep = useRef<{ depth: number; toEnd: number } | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const self = session ?? { id: sessionId, provider: provider ?? item?.provider ?? "claude" as const };
  const title = name || (session && agentName(session, bots)) || item?.sessionTitle || "Agent";
  const projectId = session?.projectId ?? item?.projectId ?? null;
  const waiting = items.some((x) => x.sessionId === sessionId && x.pending && (x.kind === "decision" || x.kind === "approval"));
  // The oldest request that can still be answered: writing in the field denies it.
  const denied = useMemo(() => items.filter((x) => x.sessionId === sessionId && x.kind === "approval" && x.pending && (getApproval(x.refId)?.state ?? "pending") === "pending").sort((a, b) => compareTimeDesc(b.createdAt, a.createdAt))[0] ?? null, [items, sessionId, getApproval]);
  const working = transcript.status === "working" && !waiting;
  const inTerminal = transcript.status === "waiting-for-input" && !waiting;
  const turn = working ? "working" : waiting || inTerminal ? "waiting" : "over";
  const state = waiting || inTerminal ? "Waiting for you" : working ? "Working" : session && !session.archived ? STATE[session.state] ?? "Ended" : "Ended";

  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const result = await getAgentMessages(sessionId);
      if (turn !== latest.current) return;
      const chat = { messages: result.messages, provider: result.provider as ProviderId | null };
      inboxMemory.chats.set(sessionId, chat);
      setMessages((shown) => (shown && signature(shown) === signature(chat.messages) ? shown : chat.messages));
      setProvider(chat.provider);
      setLoadError("");
    } catch (e) { if (turn === latest.current) setLoadError(errorMessage(e)); }
  }, [getAgentMessages, sessionId]);

  // A new item of this agent loads at once; the timer catches the rest. Nothing is asked while the window is hidden.
  const newest = item?.id;
  useEffect(() => { void load(); }, [load, newest]);
  useEffect(() => {
    const check = () => { if (document.visibilityState === "visible") { void load(); void loadTranscript(); } };
    const timer = window.setInterval(check, working ? WORKING_POLL_MS : POLL_MS);
    document.addEventListener("visibilitychange", check);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [load, loadTranscript, working]);
  useEffect(() => () => { latest.current++; }, [load]);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (keep.current && keep.current.depth !== transcript.depth) { el.scrollTop = el.scrollHeight - keep.current.toEnd; keep.current = null; }
    else if (atEnd.current) el.scrollTop = el.scrollHeight;
  }, [messages, transcript]);
  const showOlder = async () => {
    setLoadingOlder(true);
    if (log.current) keep.current = { depth: transcript.depth, toEnd: log.current.scrollHeight - log.current.scrollTop };
    atEnd.current = false;
    await loadTranscript(Math.min(MAX_DEPTH, transcript.depth * 2));
    setLoadingOlder(false);
  };

  const send: ComposerProps["onSend"] = async (text, attachments, onProgress) => {
    setSendError("");
    atEnd.current = true;
    // The legacy label is only a matching key for transcript deduplication.
    setSending({ caption: text, attachments, ...sentMessage([text, attachments.length ? `Attached: ${attachments.map((a) => a.name).join(", ")}` : ""].filter(Boolean).join("\n\n")) });
    try {
      if (denied) {
        // The answer first, so the agent stops waiting; then what to do instead. A request that ended meanwhile needs no answer.
        try { await answerApproval(denied.refId, "deny"); } catch (e) { if (!isGoneError(errorMessage(e))) throw e; }
      }
      if (!await replyToAgent(sessionId, text, attachments, onProgress, () => setWaking(true))) throw new Error("This agent is no longer there.");
    } catch (e) { setSending(null); setSendError(`Not sent, your message is still in the field. ${errorMessage(e)}`); return false; } finally { setWaking(false); }
    const refresh = load().finally(() => setSending(null));
    void loadTranscript();
    if (attachments.length) await refresh;
    return true;
  };
  const openChat = (id: string) => { selectInboxRow(agentRowId(id)); if (view !== "inbox") navigate("inbox"); };
  const blocks = useMemo(() => {
    const stored = messages ?? [];
    if (!sending) return timeline(stored, transcript.entries, turn);
    // Last, also when the clock of the runtime is ahead of this one.
    const newest = [sending.createdAt, stored[stored.length - 1]?.createdAt ?? "", transcript.entries[transcript.entries.length - 1]?.at ?? ""].reduce((a, b) => (b > a ? b : a));
    return timeline([...stored, { ...sending, createdAt: newest }], transcript.entries, turn);
  }, [messages, transcript.entries, turn, sending]);
  const unread = useMemo(() => unreadMessages(messages ?? [], transcript.entries, turn), [messages, transcript.entries, turn]);
  const openTerminal = () => openAgent(sessionId, projectId);
  const newestBlock = blocks[blocks.length - 1];
  // The user wrote last and the agent shows nothing yet: it starts, or it is stuck on a screen of its own CLI.
  const unanswered = turn === "over" && !!session && !session.archived && (session.state === "running" || session.state === "starting") && (newestBlock?.type === "mine" || newestBlock?.type === "user");
  const quiet = useQuiet(unanswered ? newestBlock!.id : null);
  const turnStart = [...blocks].reverse().find((b) => b.type === "mine" || b.type === "user")?.at ?? null;
  const newestSpeaks = !!newestBlock && newestBlock.type !== "mine" && newestBlock.type !== "user" && newestBlock.type !== "notice";
  const face = <AgentAvatar session={self} size={28} badge={false} />;
  const activity = waking ? { kind: "waking", text: `Waking ${title}` }
    : working ? { kind: "work", text: "Working" }
    : unanswered && !quiet ? { kind: "work", text: transcript.entries.length ? "Working" : `${title} is starting` } : null;

  return (
    <ChatArtifactProject value={projectId}>
    <ChatBrowser key={sessionId} agents={[{ sessionId, name: title }]}>
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={`Conversation with ${title}`}>
      {!hideHeader && <PaneTitle onBack={onBack} title={title} detail={[state, getProjectName(projectId)].filter(Boolean).join(" · ")}
        avatar={<AgentAvatar session={self} size={18} badge={false} />}>
        {(session || projectId) && <Button type="button" variant="secondary" size="sm" onClick={() => openAgent(sessionId, projectId)}><IconExternalLink aria-hidden="true" />Open agent</Button>}
      </PaneTitle>}
      <div ref={log} role="log" aria-label={`Messages with ${title}`} aria-busy={messages === null && !loadError} tabIndex={0} className="chat-log min-h-0 flex-1 overflow-y-auto py-6 outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
        <div className={COLUMN}>
          {transcript.cut && transcript.depth < MAX_DEPTH && <div className="mb-6 flex justify-center"><Button type="button" variant="ghost" size="sm" disabled={loadingOlder} onClick={() => void showOlder()}>{loadingOlder ? "Loading" : "Show earlier messages"}</Button></div>}
          {transcript.cut && transcript.depth >= MAX_DEPTH && <p className="mb-6 text-center text-xs text-muted-foreground">Earlier messages are in the agent's terminal.</p>}
          {blocks.map((block, i) => {
            const before = blocks[i - 1];
            const day = dayLabel(block.at, now);
            const newDay = !before || dayLabel(before.at, now) !== day;
            const author = block.type === "mine" || block.type === "user" ? "You" : block.type === "agent" || block.type === "text" ? title : null;
            // What the agent did belongs to what it said before it.
            const mine = block.type === "mine" || block.type === "user";
            const notice = block.type === "notice";
            // Its face and name, where it starts to speak.
            const speaks = !mine && !notice && (newDay || !before || before.type === "mine" || before.type === "user" || before.type === "notice");
            const near = block.type === "steps" || block.type === "changes" || before?.type === "steps";
            return (
              <Fragment key={block.id}>
                {newDay && <div className={before ? "mt-7" : ""}><DaySeparator label={day} /></div>}
                {speaks && <Who avatar={face} name={title} at={block.at} className={newDay ? "" : "mt-6"} />}
                <article className={cn(!mine && !notice && "chat-said", newDay || speaks ? "" : near ? "mt-3" : "mt-5")} title={block.type === "steps" || block.type === "changes" || block.type === "plan" ? undefined : fullDate(block.at)}>
                  {author && <p className="sr-only">{author}, {clockTime(block.at)}</p>}
                  {block.type === "steps" ? <Steps steps={block.steps} live={block.live} />
                    : block.type === "text" ? <MessageText text={block.text} />
                    : block.type === "user" ? <div className="chat-bubble"><ChatMessageBody body={block.text}>{(text) => <MessageText text={text} />}</ChatMessageBody>{block.images > 0 && <p className="text-xs text-muted-foreground">{block.images === 1 ? "1 image" : `${block.images} images`}</p>}</div>
                    : block.type === "peer" ? <Peer from={block.from} agent={sessions.find((s) => s.title === block.from)} onOpen={openChat}><MessageText text={block.text} /></Peer>
                    : block.type === "notice" ? <Notice level={block.level} text={block.text} detail={block.detail} />
                    : block.type === "changes" ? <ChangedFiles files={block.files} />
                    : block.type === "plan" ? <PlanCard plan={block.plan} />
                    : block.type === "question" ? <QuestionCard tool={block.tool} live={working || inTerminal} onOpen={openTerminal} />
                    : block.type === "proposal" ? <ProposalCard tool={block.tool} live={working || inTerminal} onOpen={openTerminal} />
                    : block.type === "request" ? <RequestMessage message={block.message} sessionId={sessionId} sessionTitle={title} />
                    : block.type === "mine" ? <><div className="chat-bubble">{sending && block.message.id === sending.id && sending.attachments.length > 0
                      ? <>{sending.caption && <MessageText text={sending.caption} />}<SendingAttachments items={sending.attachments} /></>
                      : <ChatMessageBody body={splitRelayedMessage(normalizeAgentText(block.message.body || "")).text}>{(text) => <MessageText text={text} />}</ChatMessageBody>}</div>{unread.has(block.message.id) && <p className="mt-1 text-right text-xs text-muted-foreground">Waiting. {title} reads it after this step.</p>}</>
                    : block.type === "relayed" ? <Peer from={block.from} agent={sessions.find((s) => (block.fromId ? s.id === block.fromId : s.title === block.from))} onOpen={openChat}><MessageBody message={block.message} /></Peer>
                    : <MessageBody message={block.message} />}
                </article>
              </Fragment>
            );
          })}
          {activity && !newestSpeaks && <Who avatar={face} name={title} className="mt-6" />}
          {activity && (working && !waking
            ? <AgentProgress session={session} transcript={transcript} since={turnStart} className={newestSpeaks ? "chat-said mt-3" : "chat-said"}
                follow={() => { if (log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight; }} />
            : <LiveLine key={activity.kind} since={activity.kind === "waking" ? null : turnStart} className={newestSpeaks ? "chat-said mt-3" : "chat-said"}>{activity.text}</LiveLine>)}
          {unanswered && quiet && transcript.entries.length === 0 && <div role="status" className={cn(CARD, "mt-5 flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]")}><span className="min-w-0 flex-1">{title} has not answered yet. Its terminal shows what it is waiting for.</span><Button type="button" size="sm" onClick={openTerminal}><IconExternalLink aria-hidden="true" />Open terminal</Button></div>}
          {inTerminal && !(newestBlock && (newestBlock.type === "question" || newestBlock.type === "proposal")) && <div role="status" className={cn(CARD, "mt-5 flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]")}><span className="min-w-0 flex-1">{title} is waiting for an answer in its terminal.</span><Button type="button" size="sm" onClick={openTerminal}><IconExternalLink aria-hidden="true" />Open terminal</Button></div>}
          {messages === null && blocks.length === 0 && !loadError && <div className="space-y-4" role="status" aria-label="Loading the conversation"><Skeleton rows={2} className="h-12 w-3/5" /><Skeleton rows={1} className="ml-auto h-8 w-2/5" /><Skeleton rows={3} className="h-16 w-3/4" /></div>}
          {messages !== null && blocks.length === 0 && <Empty><EmptyHeader><EmptyMedia variant="icon"><IconMessage /></EmptyMedia><EmptyTitle>No messages yet</EmptyTitle><EmptyDescription>{!footer ? `Write below to give ${name || "this agent"} something to do.` : transcript.status === "asleep" ? "Its chat shows here once the engine is awake." : "It was dismissed before it said anything, or its record is gone."}</EmptyDescription></EmptyHeader></Empty>}
          {loadError && <p role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-xs text-destructive">Could not load the conversation. {loadError}<Button type="button" variant="secondary" size="xs" onClick={() => void load()}>Retry</Button></p>}
        </div>
      </div>
      <div className="shrink-0 pt-1"><NextRequest current={agentRowId(sessionId)} /></div>
      {session?.fallback && <div className={COLUMN}><FallbackNotice sessionId={sessionId} fallback={session.fallback} /></div>}
      {sendError && <p role="alert" className={cn(COLUMN, "pt-1 text-xs text-destructive")}>{sendError}</p>}
      {footer || <Composer sessionId={sessionId} name={title} session={session} denies={!!denied} onSend={send} />}
    </section>
    </ChatBrowser>
    </ChatArtifactProject>
  );
}

/** The conversation with one agent: its messages, its requests and a field to write to it. Works on its own and inside the Inbox. */
export function AgentChat(props: AgentChatProps) {
  return <InboxProvider><Conversation key={props.sessionId} {...props} /></InboxProvider>;
}
