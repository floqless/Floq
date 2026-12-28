import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowUp, IconPlayerStopFilled, IconUsersGroup } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { useChannelMessages } from "@/components/channels/use-channel-messages";
import { dayLabel, useNow } from "@/components/inbox/format";
import { LiveLine } from "@/components/inbox/live-line";
import { COLUMN, DaySeparator, MessageText, Who } from "@/components/inbox/parts";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAsks } from "@/components/bots/use-asks";
import { useBots } from "@/lib/bots-store";
import { inboxMemory } from "@/lib/inbox-store";
import { EVERYONE, groupBlocks, markMentions, mentionAt, mentionChoices } from "@/lib/project-group";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { ChannelMessage, GroupMember, ProjectGroup } from "@/lib/runtime/types";

const REFRESH_MS = 10_000;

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

function GroupComposer({ group, working, sending, onSend, onStop }: { group: ProjectGroup; working: boolean; sending: boolean; onSend: (text: string) => Promise<boolean>; onStop: () => void }) {
  const key = `group:${group.id}`;
  const [text, setText] = useState(() => inboxMemory.drafts.get(key) ?? "");
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useId();
  const mention = closed ? null : mentionAt(text, caret);
  const names = mention ? mentionChoices(group.members, mention.query) : [];
  const at = Math.min(picked, names.length - 1);
  const change = (value: string) => {
    setText(value);
    if (value) inboxMemory.drafts.set(key, value); else inboxMemory.drafts.delete(key);
  };
  useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) field.current?.focus({ preventScroll: true }); }, []);
  const insert = (name: string) => {
    if (!mention) return;
    const next = `${text.slice(0, mention.from)}@${name} `;
    change(next + text.slice(caret).replace(/^\s/, ""));
    setClosed(true);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(next.length, next.length); setCaret(next.length); });
  };
  const send = async () => {
    const message = text.trim();
    if (!message || sending) return;
    change("");
    if (!await onSend(message)) change(message);
    field.current?.focus();
  };
  return (
    <form className={cn(COLUMN, "relative shrink-0 pt-2 pb-5")} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {names.length > 0 && (
        <ul id={list} role="listbox" aria-label="People in this group" className="group-names">
          {names.map((name, i) => {
            const member = group.members.find((m) => m.name === name);
            return (
              <li key={name} id={`${list}-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setPicked(i)} onMouseDown={(e) => { e.preventDefault(); insert(name); }}>
                {member ? <MemberFace member={member} size={24} /> : <IconUsersGroup className="size-6 p-0.5 text-muted-foreground" aria-hidden="true" />}
                <span className="truncate">{name === EVERYONE && !member ? "everyone" : name}</span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="composer">
        <div className="flex items-end gap-1.5 p-2">
          <Textarea ref={field} rows={1} value={text} maxLength={20000} aria-label={`Message ${group.name}`} aria-autocomplete="list" aria-controls={names.length ? list : undefined} aria-activedescendant={names.length ? `${list}-${at}` : undefined}
            placeholder="Message the group, or @ someone" className="max-h-48 min-h-8 flex-1 px-2 py-1.5 text-sm dark:bg-transparent"
            onChange={(e) => { change(e.target.value); setCaret(e.target.selectionStart); setClosed(false); setPicked(0); }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (names.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPicked((at + (e.key === "ArrowDown" ? 1 : names.length - 1)) % names.length); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insert(names[at]!); return; }
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setClosed(true); return; }
              }
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
            }} />
          {working && !text.trim()
            ? <Button type="button" variant="secondary" size="icon" aria-label="Stop everyone" title="Stop everyone" onClick={onStop}><IconPlayerStopFilled aria-hidden="true" /></Button>
            : <Button type="submit" size="icon" aria-label="Send to the group" disabled={!text.trim() || sending}><IconArrowUp aria-hidden="true" /></Button>}
        </div>
      </div>
    </form>
  );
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
  const blocks = useMemo(() => groupBlocks(chat.messages), [chat.messages]);
  useLayoutEffect(() => { const el = log.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [blocks, chat.workingIds]);

  /** The speaker, also one whose chat here was replaced or removed since. */
  const speaker = (id: string | null, said?: ChannelMessage): GroupMember => {
    const known = group.members.find((m) => m.id === id || m.sessionId === id);
    if (known) return known;
    const session = sessions.find((s) => s.id === id);
    const bot = bots.find((b) => b.id === (session?.botId ?? said?.authorBotId ?? id));
    return { id: bot?.id ?? id ?? "gone", name: bot?.name ?? session?.title ?? said?.authorName ?? "Someone who left", botId: bot?.id ?? null, sessionId: session?.id ?? null, provider: bot?.provider ?? session?.provider ?? "claude" };
  };
  // Helpers and whoever goes on after its answer work outside a message of the group, so the agents themselves are asked too.
  const seats = new Set(group.members.flatMap((m) => (m.sessionId && m.botId ? [m.sessionId] : [])));
  const busy = sessions.filter((s) => s.activity === "working" && !s.archived && (seats.has(s.id) || (s.parentSessionId && seats.has(s.parentSessionId)))).map((s) => s.id);
  const working = [...new Map([...chat.workingIds, ...busy].map((id) => [speaker(id).id, speaker(id)])).values()];
  const asks = group.members.filter((m) => m.sessionId && (waiting.requests.has(m.sessionId) || waiting.questions.has(m.sessionId) || sessions.some((s) => s.id === m.sessionId && s.activity === "waiting-for-input")));
  const stop = () => { if (client) void client.stopChannel(group.id).then(chat.poll, () => undefined); };

  return (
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
                    <div className="chat-said space-y-3">{block.messages.map((m) => <MessageText key={m.id} text={markMentions(m.body, group.members)} />)}</div>
                  </article>
                ) : block.kind === "user" ? (
                  <article className={cn("space-y-1.5", !newDay && "mt-6")}><p className="sr-only">You</p>{block.messages.map((m) => <div key={m.id} className="chat-bubble"><MessageText text={markMentions(m.body, group.members)} /></div>)}</article>
                ) : <div className="mt-5 space-y-1 text-center text-xs text-muted-foreground wrap-anywhere">{block.messages.map((m) => <p key={m.id}>{m.body}</p>)}</div>}
              </div>
            );
          })}
          {working.map((m) => (
            <div key={m.id} className="mt-6"><Who avatar={<MemberFace member={m} size={28} />} name={m.name} /><LiveLine className="chat-said">{m.sessionId ? "Working" : "Joining the group"}</LiveLine></div>
          ))}
          {asks.map((m) => (
            <div key={`ask-${m.id}`} role="status" className="group-ask"><MemberFace member={m} size={24} /><span className="min-w-0 flex-1">{m.name} is waiting for your answer.</span><Button type="button" size="sm" onClick={() => onOpen(m.sessionId!)}>Answer</Button></div>
          ))}
        </div>
      </div>
      <GroupComposer key={group.id} group={group} working={working.length > 0} sending={chat.sending} onStop={stop} onSend={(text) => { atEnd.current = true; return chat.send(text); }} />
    </section>
  );
}
