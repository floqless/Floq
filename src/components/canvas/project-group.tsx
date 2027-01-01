import { ChatArtifactProject } from "@/components/inbox/chat-artifact-images";
import { BrowserButton, ChatBrowser } from "@/components/inbox/chat-browser";
import { PermissionPicker } from "@/components/agents/permission-picker";
import { ChatMessageBody } from "@/components/inbox/chat-attachments";
import { AgentProgress } from "@/components/inbox/claude-progress";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconArrowUp, IconChevronRight, IconPaperclip, IconPlayerStopFilled, IconUsersGroup } from "@/components/icons";
import { AttachmentChips, useAttachments, useTauriDrop } from "./canvas-attachments";
import { uploadAttachments, withPaths } from "./canvas-send";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ModelPicker } from "@/components/agents/model-picker";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import { SessionModelPicker } from "@/components/agents/session-model-picker";
import { useChannelMessages } from "@/components/channels/use-channel-messages";
import { dayLabel, useNow } from "@/components/inbox/format";
import { agentPreviewText } from "@/components/inbox/agent-text";
import { LiveLine } from "@/components/inbox/live-line";
import { InboxProvider, useInbox } from "@/components/inbox/use-inbox";
import { RequestCard } from "@/components/inbox/request-card";
import { ChangedFiles, Notice, PlanCard, Steps } from "@/components/inbox/transcript";
import { turnsOf, turnThatSaid, type TurnWork } from "@/components/inbox/transcript-model";
import { useTranscript } from "@/components/inbox/use-transcript";
import { COLUMN, DaySeparator, Who } from "@/components/inbox/parts";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { useAsks } from "@/components/bots/use-asks";
import { useBots } from "@/lib/bots-store";
import { inboxMemory, type AgentTranscript } from "@/lib/inbox-store";
import { foldHelpers, groupBlocks, mentionedMembers, withSteered } from "@/lib/project-group";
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
  if (session) return <><SessionModelPicker session={session} name={member.name} /><PermissionPicker session={session} name={member.name} /></>;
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
  const { client, sessions } = useRuntime();
  const files = useAttachments();
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drop, setDrop] = useState(false);
  const [uploading, setUploading] = useState(false);
  const busy = sending || uploading;
  const filled = !!text.trim() || files.items.length > 0;
  useTauriDrop(root, (items) => { if (!busy) files.add(items); }, setDrop);
  const change = (value: string) => {
    setText(value);
    if (value) inboxMemory.drafts.set(key, value); else inboxMemory.drafts.delete(key);
  };
  const tooLong = text.length > MAX_MESSAGE;
  const send = async () => {
    const message = text.trim();
    if (!filled || busy || tooLong) return;
    const draft = text;
    let body = message;
    setUploading(true);
    try {
      if (files.items.length) {
        // The upload endpoint needs a live session. Group members share the user's storage.
        const host = sessions.find((s) => s.state === "running" && group.members.some((m) => m.sessionId === s.id));
        if (!client || !host) {
          toast.error("Start a group member before sending attachments.");
          return;
        }
        files.resetProgress();
        body = withPaths(message, await uploadAttachments(client, host.id, files.items, files.setFraction));
        if (body.length > MAX_MESSAGE) {
          toast.error("Shorten your message to leave room for attachment paths.");
          return;
        }
      }
      if (await onSend(body)) {
        files.clear();
        if (inboxMemory.drafts.get(key) === draft) field.current?.set("");
      }
    } catch (error) {
      toast.error("Could not send message", { description: errorMessage(error) });
    } finally {
      setUploading(false);
      field.current?.focus();
    }
  };
  const named = group.members.length === 1 ? group.members : mentionedMembers(text, group.members);
  return (
    <form className={cn(COLUMN, "relative pb-5")} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div ref={root} className="composer" data-drop={drop || undefined}
        onPasteCapture={(e) => {
          if (!e.clipboardData.files.length) return;
          e.preventDefault();
          e.stopPropagation();
          if (!busy) files.addFiles(Array.from(e.clipboardData.files));
        }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrop(true); } }}
        onDragLeave={() => setDrop(false)}
        onDropCapture={(e) => {
          setDrop(false);
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          e.stopPropagation();
          if (!busy) files.addFiles(Array.from(e.dataTransfer.files));
        }}>
        {files.items.length > 0 && <div className="px-3 pt-3"><AttachmentChips items={files.items} progress={files.progress} uploading={busy} onRemove={files.remove} /></div>}
        <div className="flex items-end gap-1.5 p-2">
          <Button type="button" variant="ghost" size="icon" aria-label="Attach files" disabled={busy} onClick={() => picker.current?.click()}><IconPaperclip aria-hidden="true" /></Button>
          <BrowserButton />
          <input ref={picker} type="file" multiple hidden onChange={(e) => { files.addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          <MentionField ref={field} members={group.members} initial={text} label={`Message ${group.name}`} placeholder="Message the group, or @ someone" onChange={change} onSend={() => void send()} />
          {working && !filled
            ? <Button type="button" variant="secondary" size="icon" aria-label="Stop everyone" title="Stop everyone" onClick={onStop}><IconPlayerStopFilled aria-hidden="true" /></Button>
            : <Button type="submit" size="icon" aria-label="Send to the group" disabled={!filled || busy || tooLong}><IconArrowUp aria-hidden="true" /></Button>}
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

/** What helpers of a bot said or do, in one closed row: the bot sums it up. */
function Helpers({ who, state, preview, children }: { who: GroupMember[]; state: "reported" | "working"; preview?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const names = who.length > 3 ? `${who.slice(0, 2).map((m) => m.name).join(", ")} and ${who.length - 2} more` : who.map((m) => m.name).join(", ");
  return (
    <div className="mt-4">
      <button type="button" className="group-helpers" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <span className="group-faces shrink-0" aria-hidden="true">{who.slice(0, 3).map((m) => <MemberFace key={m.id} member={m} size={20} />)}</span>
        <span className="min-w-0 truncate font-medium text-foreground" title={names}>{names}</span>
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          {state === "working" && <Spinner role="presentation" aria-hidden="true" className="size-3.5 shrink-0" />}
          {state === "reported" ? "Reported" : "Working"}
        </span>
        {!open && preview && <span className="min-w-0 flex-1 truncate">{preview}</span>}
        <IconChevronRight aria-hidden="true" className="group-helpers-mark size-3.5 shrink-0" />
      </button>
      {open && <div id={id} className="ml-3.5 border-l border-border pb-1 pl-4">{children}</div>}
    </div>
  );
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
export function GroupChat(props: { group: ProjectGroup; onOpen: (sessionId: string) => void; onNewBot: () => void }) {
  return <InboxProvider><GroupConversation {...props} /></InboxProvider>;
}

function GroupConversation({ group, onOpen, onNewBot }: { group: ProjectGroup; onOpen: (sessionId: string) => void; onNewBot: () => void }) {
  const { client, sessions, archivedSessions } = useRuntime();
  const { bots } = useBots();
  const now = useNow();
  const waiting = useAsks();
  const { items } = useInbox();
  const [gone, setGone] = useState(false);
  const chat = useChannelMessages({ client, channelId: group.id, threadId: null, onUnavailable: () => setGone(true) });
  const log = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = log.current;
    const bar = dock.current;
    if (!el || !bar) return;
    const resize = () => {
      el.style.setProperty("--composer-height", bar.offsetHeight + "px");
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const [records, setRecords] = useState<ReadonlyMap<string, AgentTranscript>>(new Map());
  const turns = useMemo(() => new Map([...records].map(([id, r]) => [id, turnsOf(r.entries, r.status === "working" ? "working" : "over")])), [records]);
  // Helpers and whoever goes on after its answer work outside a message of the group, so the agents themselves are asked too.
  const seats = new Set(group.members.flatMap((m) => (m.sessionId && m.botId ? [m.sessionId] : [])));
  const busy = sessions.filter((s) => s.activity === "working" && !s.archived && (seats.has(s.id) || (s.parentSessionId && seats.has(s.parentSessionId)))).map((s) => s.id);
  const running = [...new Set([...chat.workingIds, ...busy])].sort().join();
  // A record read from the middle begins with a later turn, unless that is still the first task of the agent.
  const later = [...records].filter(([id, r]) => { const s = sessions.find((x) => x.id === id), first = r.entries[0]?.at; return r.cut && !!s && !!first && Date.parse(first) - Date.parse(s.createdAt) > 5 * 60_000; }).map(([id]) => id).sort().join();
  const { blocks, pieces } = useMemo(() => {
    // Which turn each answer closes, so that no work is shown twice.
    const closed = new Set(chat.messages.flatMap((m) => (m.authorKind === "agent" && turnThatSaid(turns.get(m.authorId ?? "") ?? [], m.body)) || []));
    const { messages, pieces } = withSteered(chat.pending ? [...chat.messages, chat.pending] : chat.messages, turns, group.members, (_id, turn) => closed.has(turn), new Set(running.split(",")), new Set(later.split(",")));
    return { blocks: groupBlocks(messages), pieces };
  }, [chat.messages, chat.pending, turns, group.members, running, later]);
  useLayoutEffect(() => { const el = log.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [blocks, chat.workingIds, records, items]);

  /** The speaker, also one whose chat here was replaced or removed since. */
  const speaker = (id: string | null, said?: ChannelMessage): GroupMember => {
    const known = group.members.find((m) => m.id === id || m.sessionId === id);
    if (known) return known;
    const session = sessions.find((s) => s.id === id) ?? archivedSessions?.find((s) => s.id === id);
    const bot = bots.find((b) => b.id === (session?.botId ?? said?.authorBotId ?? id));
    return { id: bot?.id ?? id ?? "gone", name: bot?.name ?? session?.title ?? said?.authorName ?? "Someone who left", botId: bot?.id ?? null, sessionId: session?.id ?? null, provider: bot?.provider ?? session?.provider ?? "claude" };
  };
  const working = [...new Map([...chat.workingIds, ...busy].map((id) => [speaker(id).id, speaker(id)])).values()];
  /** Recruited by someone here, also when dismissed since. */
  const helper = (id: string | null) => { const s = sessions.find((x) => x.id === id) ?? archivedSessions?.find((x) => x.id === id); return !!s?.parentSessionId && !s.botId; };
  // What the agents of the group, and their helpers, ask the user: answered right here. An answered question stays where it was asked.
  const requests = items.filter((x) => {
    if (!x.sessionId || (x.kind !== "decision" && x.kind !== "approval")) return false;
    const parent = sessions.find((s) => s.id === x.sessionId)?.parentSessionId;
    return seats.has(x.sessionId) || (!!parent && seats.has(parent));
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const open = requests.filter((x) => x.pending);
  const settled = requests.filter((x) => !x.pending && x.kind === "decision");
  const request = (x: (typeof requests)[number]) => {
    const who = speaker(x.sessionId);
    return (
      <article key={`request-${x.id}`} aria-label={`${who.name} asks`} className="mt-6">
        <Who at={x.createdAt} avatar={<MemberFace member={who} size={28} />} name={who.name} />
        <div className="chat-said"><RequestCard item={x} /></div>
      </article>
    );
  };
  const asks = group.members.filter((m) => m.sessionId && !open.some((x) => x.sessionId === m.sessionId) && (waiting.requests.has(m.sessionId) || waiting.questions.has(m.sessionId) || sessions.some((s) => s.id === m.sessionId && s.activity === "waiting-for-input")));
  const onRecord = useCallback((id: string, record: AgentTranscript) => setRecords((all) => (all.get(id) === record ? all : new Map(all).set(id, record))), []);
  // Everyone who spoke or speaks here, as long as the chat it spoke from is still there.
  const spoke = new Map<string, number>();
  for (const m of chat.messages) if (m.authorKind === "agent" && m.authorId && !m.threadId) spoke.set(m.authorId, (spoke.get(m.authorId) ?? 0) + 1);
  for (const id of [...seats, ...working.flatMap((m) => m.sessionId ?? [])]) if (!spoke.has(id)) spoke.set(id, 0);
  /** What a member does right now: the turn that went on after the last word from it, or about it, in the group. A helper it brought in ends nothing. */
  const current = (m: GroupMember) => {
    const all = turns.get(m.sessionId ?? "") ?? [];
    const last = all[all.length - 1];
    const before = [...chat.messages].reverse().find((x) => !x.threadId && ((x.authorKind === "system" && !/ brought in /.test(x.body)) || x.authorId === m.sessionId));
    const answered = !!last && chat.messages.some((x) => x.authorId === m.sessionId && !!turnThatSaid([last], x.body));
    return last && !answered && (!before || Date.parse(last.until) > Date.parse(before.createdAt)) ? last : undefined;
  };
  // Work that was on the screen stays there until its answer is in the group.
  const shown = useRef(new Set<string>());
  useEffect(() => { for (const m of working) { const turn = current(m); if (turn) shown.current.add(`${m.sessionId}:${turn.id}`); } });
  const ending = group.members.flatMap((m) => {
    const turn = working.some((w) => w.id === m.id) ? undefined : current(m);
    return turn?.blocks.length && shown.current.has(`${m.sessionId}:${turn.id}`) && ![...pieces.values()].includes(turn) ? [{ m, turn }] : [];
  });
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

  const rows = foldHelpers(blocks, helper);
  const helpersNow = working.filter((m) => helper(m.sessionId));
  const name = (m: GroupMember) => (m.sessionId ? <button type="button" className="group-name" title={`Open the chat with ${m.name}`} onClick={() => onOpen(m.sessionId!)}>{m.name}</button> : m.name);
  const said = (block: (typeof blocks)[number], m: GroupMember, first: boolean) => (
    <article key={block.key} aria-label={m.name} className={first ? "" : "mt-6"}>
      <Who at={block.at} avatar={<MemberFace member={m} size={28} />} name={name(m)} />
      <div className="chat-said space-y-3">{block.messages.map((x) => {
        const did = pieces.get(x.id) ?? turnThatSaid(turns.get(x.authorId ?? "") ?? [], x.body);
        return did ? <TurnBlocks key={x.id} blocks={did.blocks} onOpen={onOpen} /> : <GroupText key={x.id} text={x.body} onOpen={onOpen} />;
      })}</div>
    </article>
  );
  const ended = ({ m, turn }: { m: GroupMember; turn: TurnWork }) => (
    <article key={`end-${m.id}`} aria-label={m.name} className="mt-6">
      <Who avatar={<MemberFace member={m} size={28} />} name={m.name} />
      <div className="chat-said space-y-3"><TurnBlocks blocks={turn.blocks} onOpen={onOpen} /></div>
    </article>
  );
  const atWork = (m: GroupMember) => {
    const now = current(m);
    // Written to it since: that work stands above the message, and the message is next.
    const above = !!now && [...pieces.values()].includes(now);
    return (
      <div key={m.id} className="mt-6">
        <Who avatar={<MemberFace member={m} size={28} />} name={m.name} />
        <div className="chat-said space-y-3">
          {now && !above && <TurnBlocks blocks={now.blocks} onOpen={onOpen} />}
          {m.sessionId ? <AgentProgress session={sessions.find((s) => s.id === m.sessionId)} transcript={records.get(m.sessionId)}
            since={since(m, now?.at)} queued={above ? m.name + " reads your message after this step" : undefined}
            follow={() => { if (log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight; }} />
            : <LiveLine since={since(m, now?.at)}>Joining the group</LiveLine>}
        </div>
      </div>
    );
  };

  return (
    <GroupContext value={{ members: group.members, doing }}>
    {[...spoke].filter(([id]) => sessions.some((s) => s.id === id)).map(([id, answers]) => <SeatRecord key={id} sessionId={id} answers={answers} working={working.some((m) => m.sessionId === id)} onRecord={onRecord} />)}
    <ChatArtifactProject value={group.projectId}>
    <ChatBrowser projectId={group.projectId} agents={group.members} key={group.id} groupId={group.id} share={(url) => chat.send(url)}>
    <section className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={`Group chat of ${group.name}`}>
      <div ref={log} role="log" aria-label={`Messages in ${group.name}`} aria-busy={chat.loading} tabIndex={0} className="chat-log group-log min-h-0 flex-1 overflow-y-auto pt-6 outline-none"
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
          {rows.map((row, i) => {
            const block = row.blocks[0]!, end = row.blocks[row.blocks.length - 1]!.at;
            const before = i ? rows[i - 1]!.blocks[rows[i - 1]!.blocks.length - 1]!.at : null;
            const day = dayLabel(block.at, now);
            const newDay = !before || dayLabel(before, now) !== day;
            const who = block.kind === "agent" && !row.helpers ? speaker(block.authorId, block.messages[0]) : null;
            return (
              <div key={row.key}>
                {before && settled.filter((x) => x.createdAt > before && x.createdAt <= end).map(request)}
                {newDay && <div className={i ? "mt-7" : ""}><DaySeparator label={day} /></div>}
                {row.helpers ? (
                  <Helpers who={[...new Map(row.blocks.map((b) => speaker(b.authorId, b.messages[0])).map((m) => [m.id, m])).values()]} state="reported" preview={row.blocks.length === 1 ? agentPreviewText(block.messages[block.messages.length - 1]!.body) : undefined}>
                    {row.blocks.map((b, n) => said(b, speaker(b.authorId, b.messages[0]), n === 0))}
                  </Helpers>
                ) : who ? said(block, who, newDay)
                : block.kind === "user" ? (
                  <article className={cn("space-y-1.5", !newDay && "mt-6")}><p className="sr-only">You</p>{block.messages.map((m) => <div key={m.id} className="chat-bubble"><ChatMessageBody body={m.body}>{(text) => <GroupText text={text} onOpen={onOpen} />}</ChatMessageBody></div>)}</article>
                ) : <div className="mt-5 space-y-1 text-center text-xs text-muted-foreground wrap-anywhere">{block.messages.map((m) => <p key={m.id}>{m.body}</p>)}</div>}
              </div>
            );
          })}
          {ending.filter(({ m }) => !helper(m.sessionId)).map(ended)}
          {working.filter((m) => !helper(m.sessionId)).map(atWork)}
          {helpersNow.length > 0 && (
            <Helpers key="helpers-now" who={helpersNow} state="working">
              {ending.filter(({ m }) => helper(m.sessionId)).map(ended)}
              {helpersNow.map(atWork)}
            </Helpers>
          )}
          {blocks.length > 0 && settled.filter((x) => x.createdAt > blocks[blocks.length - 1]!.at).map(request)}
          {open.map(request)}
          {asks.map((m) => (
            <div key={`ask-${m.id}`} role="status" className="group-ask"><MemberFace member={m} size={24} /><span className="min-w-0 flex-1">{m.name} is waiting for your answer.</span><Button type="button" size="sm" onClick={() => onOpen(m.sessionId!)}>Answer</Button></div>
          ))}
        </div>
      </div>
      <div ref={dock} className="group-dock">
        <GroupComposer key={group.id} group={group} working={working.length > 0} sending={chat.sending} onStop={stop} onSend={(text) => { atEnd.current = true; return chat.send(text); }} />
      </div>
    </section>
    </ChatBrowser>
    </ChatArtifactProject>
    </GroupContext>
  );
}
