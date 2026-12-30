import { copyCode } from "@/components/inbox/copy-code";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconArrowDown, IconMessageCircle, IconRobot } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ProviderIcon } from "@/components/agents/provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { DEFAULT_REACTIONS, THREAD_STATUS_LABEL, buildTimeline, formatChannelActivity, formatMessageTime, groupChannelMessages, reactionChips, type TimelineItem } from "@/lib/channels";
import { markdownToHtml } from "@/lib/markdown-lite";
import type { Channel, ChannelMessage, ChannelThreadInfo, SessionSummary } from "@/lib/runtime/types";
import { ThreadStatusDot } from "./thread-ui";

interface ChannelThreadProps {
  channel: Channel;
  /** "main" shows the channel timeline with thread previews; "thread" shows every message it is given. */
  mode?: "main" | "thread";
  threads?: readonly ChannelThreadInfo[];
  onOpenThread?: (thread: ChannelThreadInfo, trigger: HTMLElement) => void;
  onReact?: (message: ChannelMessage, emoji: string) => void;
  emptyText?: string;
  /** Label for the scroll region, for screen readers. */
  label?: string;
  messages: ChannelMessage[];
  workingIds: string[];
  sessionsById: ReadonlyMap<string, SessionSummary>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenAgent: (session: SessionSummary) => void;
}

/** Splits a user message into plain text + subtly emphasized `@Name` tokens matching channel members. */
function renderUserBody(body: string, members: readonly SessionSummary[]): ReactNode {
  if (!body || members.length === 0) return body;
  const tokens = members
    .flatMap((m) => [m.title.trim(), m.id])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return body;

  const lower = body.toLowerCase();
  const lowerTokens = tokens.map((t) => t.toLowerCase());
  const parts: ReactNode[] = [];
  let cursor = 0;
  let i = 0;

  while (i < body.length) {
    if (body[i] !== "@" || (i > 0 && /[a-z0-9_.+-]/i.test(body[i - 1]))) {
      i++;
      continue;
    }
    let matchedLen = 0;
    for (const tok of lowerTokens) {
      const end = i + 1 + tok.length;
      if (end > body.length) continue;
      if (lower.slice(i + 1, end) !== tok) continue;
      if (end < body.length && /[a-z0-9_-]/i.test(body[end])) continue;
      matchedLen = tok.length;
      break;
    }
    if (matchedLen > 0) {
      if (i > cursor) parts.push(body.slice(cursor, i));
      const mentionText = body.slice(i, i + 1 + matchedLen);
      parts.push(
        <span key={i} className="font-medium underline decoration-border underline-offset-2">
          {mentionText}
        </span>,
      );
      i += 1 + matchedLen;
      cursor = i;
    } else {
      i++;
    }
  }
  if (cursor === 0) return body;
  if (cursor < body.length) parts.push(body.slice(cursor));
  return parts;
}

function AgentMarkdown({ body }: { body: string }) {
  const html = useMemo(() => markdownToHtml(body, { copyCode: true }), [body]);
  return <div onClick={copyCode} className="channels-prose min-w-0 break-words" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Hover and focus action bar with the quick reactions. */
function ReactionBar({ message, onReact }: { message: ChannelMessage; onReact: (message: ChannelMessage, emoji: string) => void }) {
  const mine = new Set(reactionChips(message.reactions).filter((c) => c.mine).map((c) => c.emoji));
  return (
    <div
      role="group"
      aria-label="Add a reaction"
      className="absolute -top-3.5 right-1 z-10 flex items-center rounded-md border border-border bg-popover p-0.5 opacity-0 shadow-sm transition-opacity group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100"
    >
      {DEFAULT_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          aria-pressed={mine.has(emoji)}
          aria-label={`React with ${emoji}`}
          onClick={() => onReact(message, emoji)}
          className={cn(
            "flex size-6 items-center justify-center rounded text-sm leading-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            mine.has(emoji) && "bg-accent",
          )}
        >
          <span aria-hidden>{emoji}</span>
        </button>
      ))}
    </div>
  );
}

function ReactionChips({ message, onReact, align = "start" }: { message: ChannelMessage; onReact?: (message: ChannelMessage, emoji: string) => void; align?: "start" | "end" }) {
  const chips = reactionChips(message.reactions);
  if (chips.length === 0) return null;
  return (
    <div className={cn("mt-1 flex flex-wrap gap-1", align === "end" && "justify-end")}>
      {chips.map((chip) => (
        <button
          key={chip.emoji}
          type="button"
          disabled={!onReact}
          aria-pressed={chip.mine}
          aria-label={`${chip.emoji} ${chip.count} ${chip.count === 1 ? "reaction" : "reactions"}${chip.mine ? ", including yours. Remove it" : ". Add yours"}`}
          onClick={() => onReact?.(message, chip.emoji)}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            chip.mine ? "border-ring/60 bg-accent text-accent-foreground" : "border-border bg-card text-muted-foreground hover:bg-muted",
          )}
        >
          <span aria-hidden>{chip.emoji}</span>
          {chip.count}
        </button>
      ))}
    </div>
  );
}

function ThreadPreview({ thread, onOpen }: { thread: ChannelThreadInfo; onOpen?: (thread: ChannelThreadInfo, trigger: HTMLElement) => void }) {
  const replies = Math.max(0, thread.messageCount - 1);
  const activity = formatChannelActivity(thread.lastMessageAt ?? thread.updatedAt);
  return (
    <button
      type="button"
      onClick={(event) => onOpen?.(thread, event.currentTarget)}
      className="group/preview flex w-full max-w-[72ch] items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <IconMessageCircle aria-hidden size={16} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{thread.title}</span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><ThreadStatusDot status={thread.status} />{THREAD_STATUS_LABEL[thread.status]}</span>
          <span>{replies === 0 ? "No replies yet" : replies === 1 ? "1 reply" : `${replies} replies`}</span>
          {activity && <span className="tabular-nums">{activity}</span>}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground group-hover/preview:text-foreground">Open thread</span>
    </button>
  );
}

export default function ChannelThread({
  channel,
  mode = "main",
  threads,
  onOpenThread,
  onReact,
  emptyText,
  label,
  messages,
  workingIds,
  sessionsById,
  loading,
  error,
  onRetry,
  onOpenAgent,
}: ChannelThreadProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const prevChannelIdRef = useRef<string>(channel.id);
  const prevCountRef = useRef<number>(0);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const members = useMemo(
    () =>
      channel.memberIds
        .map((id) => sessionsById.get(id))
        .filter((s): s is SessionSummary => !!s),
    [channel.memberIds, sessionsById],
  );

  const items = useMemo<TimelineItem[]>(
    () =>
      mode === "thread"
        ? groupChannelMessages(messages).map((group) => ({ kind: "group" as const, group }))
        : buildTimeline(messages, threads ?? []),
    [mode, messages, threads],
  );

  const workingAgents = useMemo(
    () =>
      workingIds.map((id) => ({
        id,
        session: sessionsById.get(id),
      })),
    [workingIds, sessionsById],
  );

  function scrollToBottom(behavior: ScrollBehavior = "auto") {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }

  useEffect(() => {
    const switched = prevChannelIdRef.current !== channel.id;
    const grew = items.length > prevCountRef.current;
    prevChannelIdRef.current = channel.id;
    prevCountRef.current = items.length;

    if (switched) {
      stickToBottomRef.current = true;
      requestAnimationFrame(() => scrollToBottom("auto"));
      return;
    }
    if ((grew || workingIds.length > 0) && stickToBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom("auto"));
    }
  }, [channel.id, messages.length, items.length, workingIds.length]);

  function handleScroll() {
    const el = viewportRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 72;
    stickToBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom && el.scrollHeight > el.clientHeight + 100);
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={viewportRef}
        onScroll={handleScroll}
        role="log"
        aria-label={label ?? (mode === "thread" ? "Thread messages" : `Messages in #${channel.name}`)}
        tabIndex={0}
        className={cn("min-h-0 flex-1 overflow-y-auto focus-visible:outline-none", mode === "thread" ? "px-4 py-4" : "px-4 py-5 sm:px-6")}
      >
        <div className={cn("mx-auto flex flex-col gap-5", mode === "main" && "max-w-4xl")}>
          {loading && messages.length === 0 ? (
            <div role="status" aria-label="Loading channel messages" className="flex items-center justify-center py-12">
              <Spinner />
            </div>
          ) : error && messages.length === 0 ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 text-sm">
              <span className="text-destructive">{error}</span>
              <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
                Retry
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              {emptyText ?? (channel.ownerId ? `No messages in #${channel.name} yet. Send one below to start with the channel owner.` : `No messages in #${channel.name} yet. @mention an agent to start.`)}
            </div>
          ) : (
            items.map((item) => {
              if (item.kind === "thread") return <ThreadPreview key={`thread-${item.thread.id}`} thread={item.thread} onOpen={onOpenThread} />;
              const group = item.group;
              if (group.authorKind === "system") {
                return (
                  <div key={group.key} className="flex flex-col gap-1 py-1">
                    {group.messages.map((msg) => (
                      <div key={msg.id} className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                        <span className="h-px w-8 bg-border" aria-hidden="true" />
                        <span>{msg.body}</span>
                        <span className="text-[11px] opacity-75">{formatMessageTime(msg.createdAt)}</span>
                        <span className="h-px w-8 bg-border" aria-hidden="true" />
                      </div>
                    ))}
                  </div>
                );
              }

              if (group.authorKind === "user") {
                return (
                  <div key={group.key} className="flex flex-col items-end gap-1.5">
                    <div className="flex items-baseline gap-2 px-1 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">You</span>
                      <span className="text-[11px]">{formatMessageTime(group.createdAt)}</span>
                    </div>
                    {group.messages.map((msg) => (
                      <div key={msg.id} className="group/msg relative flex max-w-[80%] flex-col items-end">
                        {onReact && <ReactionBar message={msg} onReact={onReact} />}
                        <div className="rounded-xl border border-border bg-secondary px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words text-secondary-foreground">
                          {renderUserBody(msg.body, members)}
                        </div>
                        <ReactionChips message={msg} onReact={onReact} align="end" />
                      </div>
                    ))}
                  </div>
                );
              }

              const agent = group.authorId ? sessionsById.get(group.authorId) : undefined;
              const fallbackName = group.authorId ? `Agent ${group.authorId.slice(0, 8)}` : "Agent";

              return (
                <div key={group.key} className="flex items-start gap-3">
                  <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center">
                    {agent ? (
                      <button
                        type="button"
                        onClick={() => onOpenAgent(agent)}
                        title={`Open ${agent.title} terminal`}
                        aria-label={`Open ${agent.title} terminal`}
                        className="rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <AgentAvatar session={agent} size={24} />
                      </button>
                    ) : (
                      <span className="flex size-6 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <IconRobot size={14} aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {agent ? (
                        <button
                          type="button"
                          onClick={() => onOpenAgent(agent)}
                          title={`Open ${agent.title} terminal`}
                          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <ProviderIcon provider={agent.provider} className="size-3.5" />
                          <span>{agent.title}</span>
                        </button>
                      ) : (
                        <span className="font-medium text-muted-foreground">{fallbackName}</span>
                      )}
                      <span className="text-[11px] text-muted-foreground">{formatMessageTime(group.createdAt)}</span>
                    </div>
                    <div className="flex max-w-[72ch] flex-col gap-2">
                      {group.messages.map((msg) => (
                        <div key={msg.id} className="group/msg relative min-w-0 rounded-md">
                          {onReact && <ReactionBar message={msg} onReact={onReact} />}
                          <AgentMarkdown body={msg.body} />
                          <ReactionChips message={msg} onReact={onReact} />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {workingAgents.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-t border-border/60 bg-card/40 px-4 py-1.5 sm:px-6"
        >
          <div className={cn("mx-auto flex items-center gap-2 text-xs text-muted-foreground", mode === "main" && "max-w-4xl")}>
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              {[0, 1, 2].map((idx) => (
                <span
                  key={idx}
                  className="size-1 rounded-full bg-muted-foreground animate-pulse motion-reduce:animate-none"
                  style={{ animationDelay: `${idx * 180}ms` }}
                />
              ))}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              {workingAgents.map(({ id, session }, idx) => (
                <span key={id} className="inline-flex items-center gap-1">
                  {idx > 0 && <span>,</span>}
                  {session ? (
                    <button
                      type="button"
                      onClick={() => onOpenAgent(session)}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                    >
                      <ProviderIcon provider={session.provider} className="size-3" />
                      <span>{session.title}</span>
                    </button>
                  ) : (
                    <span>Agent {id.slice(0, 8)}</span>
                  )}
                </span>
              ))}
              <span>{workingAgents.length === 1 ? "is working…" : "are working…"}</span>
            </span>
          </div>
        </div>
      )}

      {showScrollBottom && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="absolute right-6 bottom-12 z-10 border border-border shadow-md"
          onClick={() => scrollToBottom("smooth")}
        >
          <IconArrowDown size={14} />
          Latest
        </Button>
      )}
    </div>
  );
}
