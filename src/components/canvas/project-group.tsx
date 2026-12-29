import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowUp, IconPlayerStopFilled, IconUsersGroup } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ModelPicker } from "@/components/agents/model-picker";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import { SessionModelPicker } from "@/components/agents/session-model-picker";
import { useChannelMessages } from "@/components/channels/use-channel-messages";
import { dayLabel, useNow } from "@/components/inbox/format";
import { LiveLine } from "@/components/inbox/live-line";
import { ChangedFiles, Notice, PlanCard, Steps } from "@/components/inbox/transcript";
import { turnsOf, turnThatSaid, type TurnWork } from "@/components/inbox/transcript-model";
import { useTranscript } from "@/components/inbox/use-transcript";
import { COLUMN, DaySeparator, Who } from "@/components/inbox/parts";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { useAsks } from "@/components/bots/use-asks";
import { useBots } from "@/lib/bots-store";
import { inboxMemory, type AgentTranscript } from "@/lib/inbox-store";
import { groupBlocks, mentionedMembers, withSteered } from "@/lib/project-group";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgentProviderId, ChannelMessage, GroupMember, ProjectGroup } from "@/lib/runtime/types";
import { GroupContext, GroupText } from "./mention-chip";
import { MentionField, type MentionFieldHandle } from "./mention-field";

const REFRESH_MS = 10_000;
const WORKING_POLL_MS = 2_000;
const MAX_MESSAGE = 20_000;
const DOING: Record<string, string> = { running: "Ready", starting: "Starting", sleeping: "Asleep, wakes when named", failed: "Stopped" };

/** The group of a project; undefined while it loads. It is read again when a bot or an agent comes or goes. */
export function useProjectGroup(projectId: string | null): { group: ProjectGroup | undefined; error: string | null; reload: () => void } {
  const { client, sessions } = useRuntime();
  const { bots } = useBots();
  const [state, setState] = useState<{ projectId: string; group?: ProjectGroup; error: string | null } | null>(null);
  const load = useCallback(async () => {
    if (!client || !projectId) return;
    try {
      const group = await client.projectGroup(projectId);
      setState({ projectId, group, error: null });
    } catch (e) { setState((s) => (s?.projectId === projectId && s.group ? s : { projectId, error: errorMessage(e) })); }
  }, [client, projectId]);
  const who = `${bots.map((b) => `${b.id}${b.name}`).join()}|${sessions.filter((s) => s.projectId === projectId && !s.archived).map((s) => s.id + s.title).join()}`;
  useEffect(() => { void load(); }, [load, who]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  const now = state?.projectId === projectId ? state : null;
  return { group: now?.group, error: now?.error ?? null, reload: () => void load() };
}

export function MemberFace({ member, size, badge = false, className }: { member: Pick<GroupMember, "id" | "botId" | "provider">; size: number; badge?: boolean; className?: string }) {
  return <AgentAvatar session={member} size={size} badge={badge} className={className} />;
}

/** What a named member runs on, to change it before it answers. A bot that has no chat here yet starts with what is picked. */
function MemberModel({ member }: { member: GroupMember }) {
  const { client, sessions } = useRuntime();
  const { bots } = useBots();
  const [busy, setBusy] = useState(false);
  const session = sessions.find((s) => s.id === member.sessionId);
  const bot = bots.find((b) => b.id === member.botId);
  if (session) return <SessionModelPicker session={session} name={member.name} />;
  if (!client || !bot) return null;
  const pick = async (provider: AgentProviderId, model: string | null, label: string) => {
    setBusy(true);
    try { await client.updateBot(bot.id, { provider, model }); toast.success(`${bot.name} now uses ${PROVIDER_LABEL[provider]}${model ? `, ${label}` : ""}`); }
    catch (e) { toast.error(`Could not change what ${bot.name} runs on`, { description: errorMessage(e) }); }
    finally { setBusy(false); }
  };
  return <ModelPicker provider={bot.provider} model={bot.model} busy={busy} onPick={(p, m, label) => void pick(p, m, label)} />;
}

function GroupComposer({ group, working, sending, onSend, onStop }: { group: ProjectGroup; working: boolean; sending: boolean; onSend: (text: string) => Promise<boolean>; onStop: () => void }) {
  const key = `group:${group.id}`;
  const [text, setText] = useState(() => inboxMemory.drafts.get(key) ?? "");
  const field = useRef<MentionFieldHandle>(null);
  const change = (value: string) => {
    setText(value);
    if (value) inboxMemory.drafts.set(key, value); else inboxMemory.drafts.delete(key);
  };
  const tooLong = text.length > MAX_MESSAGE;
  const send = async () => {
    const message = text.trim();
    if (!message || sending || tooLong) return;
    field.current?.set("");
    if (!await onSend(message)) field.current?.set(message);
    field.current?.focus();
  };
  const named = group.members.length === 1 ? group.members : mentionedMembers(text, group.members);
  return (
    <form className={cn(COLUMN, "relative shrink-0 pt-2 pb-5")} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="composer">
        <div className="flex items-end gap-1.5 p-2">
          <MentionField ref={field} members={group.members} initial={text} label={`Message ${group.name}`} placeholder="Message the group, or @ someone" onChange={change} onSend={() => void send()} />
          {working && !text.trim()
            ? <Button type="button" variant="secondary" size="icon" aria-label="Stop everyone" title="Stop everyone" onClick={onStop}><IconPlayerStopFilled aria-hidden="true" /></Button>
            : <Button type="submit" size="icon" aria-label="Send to the group" disabled={!text.trim() || sending || tooLong}><IconArrowUp aria-hidden="true" /></Button>}
        </div>
        {named.length > 0 && (
          <ul aria-label="What they run on" className="group-models">
            {named.map((m) => <li key={m.id}><MemberFace member={m} size={16} /><span className="sr-only">{m.name}</span><MemberModel member={m} /></li>)}
          </ul>
        )}
      </div>
      {tooLong && <p role="alert" className="mt-1.5 text-xs text-destructive">Too long by {(text.length - MAX_MESSAGE).toLocaleString()} characters.</p>}
    </form>
  );
}

/** What a member said and did for one message, in the order it happened. Its questions are answered in its own chat. */
function TurnBlocks({ blocks, onOpen }: { blocks: TurnWork["blocks"]; onOpen: (sessionId: string) => void }) {
  return <>{blocks.map((b) => (
    b.type === "steps" ? <Steps key={b.id} steps={b.steps} live={b.live} />
      : b.type === "text" ? <GroupText key={b.id} text={b.text} onOpen={onOpen} />
      : b.type === "plan" ? <PlanCard key={b.id} plan={b.plan} />
      : b.type === "changes" ? <ChangedFiles key={b.id} files={b.files} />
      : b.type === "notice" ? <Notice key={b.id} level={b.level} text={b.text} detail={b.detail} /> : null
  ))}</>;
}

/** Reads what a member's own CLI recorded, for the steps behind its answers. Shows nothing itself. */
function SeatRecord({ sessionId, working, answers, onRecord }: { sessionId: string; working: boolean; answers: number; onRecord: (sessionId: string, record: AgentTranscript) => void }) {
  const { transcript, load } = useTranscript(sessionId);
  useEffect(() => { onRecord(sessionId, transcript); }, [sessionId, transcript, onRecord]);
  useEffect(() => { void load(); }, [load, answers, working]);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, WORKING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [load, working]);
  return null;
}

/** Everyone of a project in one conversation. Who is named answers; without a name, whoever spoke last does. */
export function GroupChat({ group, onOpen, onNewBot }: { group: ProjectGroup; onOpen: (sessionId: string) => void; onNewBot: () => void }) {
  const { client, sessions } = useRuntime();
  const { bots } = useBots();
  const now = useNow();
  const waiting = useAsks();
  const [gone, setGone] = useState(false);
  const chat = useChannelMessages({ client, channelId: group.id, threadId: null, onUnavailable: () => setGone(true) });
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [records, setRecords] = useState<ReadonlyMap<string, AgentTranscript>>(new Map());
  const turns = useMemo(() => new Map([...records].map(([id, r]) => [id, turnsOf(r.entries, r.status === "working" ? "working" : "over")])), [records]);
  // Helpers and whoever goes on after its answer work outside a message of the group, so the agents themselves are asked too.
  const seats = new Set(group.members.flatMap((m) => (m.sessionId && m.botId ? [m.sessionId] : [])));
  const busy = sessions.filter((s) => s.activity === "working" && !s.archived && (seats.has(s.id) || (s.parentSessionId && seats.has(s.parentSessionId)))).map((s) => s.id);
  const running = [...new Set([...chat.workingIds, ...busy])].sort().join();
  const { blocks, pieces } = useMemo(() => {
    // Which turn each answer closes, so that no work is shown twice.
    const closed = new Set(chat.messages.flatMap((m) => (m.authorKind === "agent" && turnThatSaid(turns.get(m.authorId ?? "") ?? [], m.body)) || []));
    const { messages, pieces } = withSteered(chat.pending ? [...chat.messages, chat.pending] : chat.messages, turns, group.members, (_id, turn) => closed.has(turn), new Set(running.split(",")));
    return { blocks: groupBlocks(messages), pieces };
  }, [chat.messages, chat.pending, turns, group.members, running]);
  useLayoutEffect(() => { const el = log.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [blocks, chat.workingIds, records]);

  /** The speaker, also one whose chat here was replaced or removed since. */
  const speaker = (id: string | null, said?: ChannelMessage): GroupMember => {
    const known = group.members.find((m) => m.id === id || m.sessionId === id);
    if (known) return known;
    const session = sessions.find((s) => s.id === id);
    const bot = bots.find((b) => b.id === (session?.botId ?? said?.authorBotId ?? id));
    return { id: bot?.id ?? id ?? "gone", name: bot?.name ?? session?.title ?? said?.authorName ?? "Someone who left", botId: bot?.id ?? null, sessionId: session?.id ?? null, provider: bot?.provider ?? session?.provider ?? "claude" };
  };
  const working = [...new Map([...chat.workingIds, ...busy].map((id) => [speaker(id).id, speaker(id)])).values()];
  const asks = group.members.filter((m) => m.sessionId && (waiting.requests.has(m.sessionId) || waiting.questions.has(m.sessionId) || sessions.some((s) => s.id === m.sessionId && s.activity === "waiting-for-input")));
  const onRecord = useCallback((id: string, record: AgentTranscript) => setRecords((all) => (all.get(id) === record ? all : new Map(all).set(id, record))), []);
  // Everyone who spoke or speaks here, as long as the chat it spoke from is still there.
  const spoke = new Map<string, number>();
  for (const m of chat.messages) if (m.authorKind === "agent" && m.authorId && !m.threadId) spoke.set(m.authorId, (spoke.get(m.authorId) ?? 0) + 1);
  for (const id of [...seats, ...working.flatMap((m) => m.sessionId ?? [])]) if (!spoke.has(id)) spoke.set(id, 0);
  /** What a member does right now: the turn after the last word from it, or about it, in the group. */
  const current = (m: GroupMember) => {
    const all = turns.get(m.sessionId ?? "") ?? [];
    const last = all[all.length - 1];
    const before = [...chat.messages].reverse().find((x) => !x.threadId && (x.authorKind === "system" || x.authorId === m.sessionId));
    return last && (!before || Date.parse(last.at) > Date.parse(before.createdAt)) ? last : undefined;
  };
  /** Since when a member works on what it was last told: a message during its work starts the count again. */
  const since = (m: GroupMember, began?: string) => {
    let told: string | undefined;
    for (const x of [...chat.messages].reverse()) {
      if (x.threadId || x.authorKind === "system") continue;
      if (x.authorId && (x.authorId === m.sessionId || (!!m.botId && x.authorBotId === m.botId))) break; // answered since
      const to = mentionedMembers(x.body, group.members);
      if (to.some((t) => t.id === m.id) || (!to.length && x.authorKind === "user")) { told = x.createdAt; break; }
    }
    return told && (!began || Date.parse(told) > Date.parse(began)) ? told : began;
  };
  const doing = (m: GroupMember) => {
    const s = sessions.find((x) => x.id === m.sessionId);
    return !s ? "Joins when named" : s.activity === "waiting-for-input" ? "Waiting for you" : s.activity === "working" ? "Working" : DOING[s.state] ?? "Stopped";
  };
  const stop = () => { if (client) void client.stopChannel(group.id).then(chat.poll, () => undefined); };

  return (
    <GroupContext value={{ members: group.members, doing }}>
    {[...spoke].filter(([id]) => sessions.some((s) => s.id === id)).map(([id, answers]) => <SeatRecord key={id} sessionId={id} answers={answers} working={working.some((m) => m.sessionId === id)} onRecord={onRecord} />)}
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={`Group chat of ${group.name}`}>
      <div ref={log} role="log" aria-label={`Messages in ${group.name}`} aria-busy={chat.loading} tabIndex={0} className="chat-log min-h-0 flex-1 overflow-y-auto py-6 outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
        <div className={COLUMN}>
          {chat.loading && blocks.length === 0 && <div className="space-y-4" role="status" aria-label="Loading the conversation"><Skeleton rows={2} className="h-12 w-3/5" /><Skeleton rows={1} className="ml-auto h-8 w-2/5" /></div>}
          {(chat.error || gone) && <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">Could not load the conversation. {chat.error}<Button type="button" variant="secondary" size="xs" onClick={() => { setGone(false); void chat.refetch(); }}>Retry</Button></p>}
          {!chat.loading && !chat.error && !gone && blocks.length === 0 && (group.members.length ? (
            <div className="flex flex-col items-center pt-[12vh] text-center">
              <div className="group-faces" aria-hidden="true">{group.members.slice(0, 5).map((m) => <MemberFace key={m.id} member={m} size={56} />)}</div>
              <h2 className="mt-5 text-[22px] leading-tight font-semibold tracking-[-0.02em] wrap-anywhere">{group.name}</h2>
              <p className="mt-1.5 max-w-md text-sm text-muted-foreground">{group.members.length === 1 ? `You and ${group.members[0]!.name} are here.` : "Everyone here reads along. Name someone with @ to give them the work; they hand it to each other the same way."}</p>
            </div>
          ) : (
            <Empty><EmptyHeader><EmptyMedia variant="icon"><IconUsersGroup /></EmptyMedia><EmptyTitle>Nobody is here yet</EmptyTitle><EmptyDescription>Every bot you create joins the group of each project.</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" onClick={onNewBot}>New bot</Button></EmptyContent></Empty>
          ))}
          {blocks.map((block, i) => {
            const day = dayLabel(block.at, now);
            const newDay = i === 0 || dayLabel(blocks[i - 1]!.at, now) !== day;
            const who = block.kind === "agent" ? speaker(block.authorId, block.messages[0]) : null;
            return (
              <div key={block.key}>
                {newDay && <div className={i ? "mt-7" : ""}><DaySeparator label={day} /></div>}
                {who ? (
                  <article aria-label={`${who.name}`} className={newDay ? "" : "mt-6"}>
                    <Who at={block.at} avatar={<MemberFace member={who} size={28} />}
                      name={who.sessionId ? <button type="button" className="group-name" title={`Open the chat with ${who.name}`} onClick={() => onOpen(who.sessionId!)}>{who.name}</button> : who.name} />
                    <div className="chat-said space-y-3">{block.messages.map((m) => {
                      const piece = pieces.get(m.id);
                      if (piece) return <TurnBlocks key={m.id} blocks={piece.blocks} onOpen={onOpen} />;
                      const did = turnThatSaid(turns.get(m.authorId ?? "") ?? [], m.body);
                      return did ? <TurnBlocks key={m.id} blocks={did.blocks} onOpen={onOpen} /> : <GroupText key={m.id} text={m.body} onOpen={onOpen} />;
                    })}</div>
                  </article>
                ) : block.kind === "user" ? (
                  <article className={cn("space-y-1.5", !newDay && "mt-6")}><p className="sr-only">You</p>{block.messages.map((m) => <div key={m.id} className="chat-bubble"><GroupText text={m.body} onOpen={onOpen} /></div>)}</article>
                ) : <div className="mt-5 space-y-1 text-center text-xs text-muted-foreground wrap-anywhere">{block.messages.map((m) => <p key={m.id}>{m.body}</p>)}</div>}
              </div>
            );
          })}
          {working.map((m) => {
            const now = current(m);
            // Written to it since: that work stands above the message, and the message is next.
            const above = !!now && [...pieces.values()].includes(now);
            return (
              <div key={m.id} className="mt-6">
                <Who avatar={<MemberFace member={m} size={28} />} name={m.name} />
                <div className="chat-said space-y-3">
                  {now && !above && <TurnBlocks blocks={now.blocks} onOpen={onOpen} />}
                  <LiveLine since={since(m, now?.at)}>{above ? `Working. ${m.name} reads your message after this step` : m.sessionId ? "Working" : "Joining the group"}</LiveLine>
                </div>
              </div>
            );
          })}
          {asks.map((m) => (
            <div key={`ask-${m.id}`} role="status" className="group-ask"><MemberFace member={m} size={24} /><span className="min-w-0 flex-1">{m.name} is waiting for your answer.</span><Button type="button" size="sm" onClick={() => onOpen(m.sessionId!)}>Answer</Button></div>
          ))}
        </div>
      </div>
      <GroupComposer key={group.id} group={group} working={working.length > 0} sending={chat.sending} onStop={stop} onSend={(text) => { atEnd.current = true; return chat.send(text); }} />
    </section>
    </GroupContext>
  );
}
