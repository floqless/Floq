import { useMemo, useState, type DragEvent } from "react";
import { IconArrowsMove, IconClockPlay, IconDots, IconLayoutKanban, IconList, IconPlus, IconRobot } from "@tabler/icons-react";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ErrorBanner } from "@/components/ui/app-dialog";
import { LoadingState } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { THREAD_BOARD_STATUSES, THREAD_STATUS_LABEL, formatChannelActivity, groupThreadsByStatus, type ThreadBoardStatus } from "@/lib/channels";
import type { ChannelThreadInfo, SessionSummary, ThreadStatus } from "@/lib/runtime/types";
import { ThreadDates, ThreadPriorityMark, ThreadStatusDot } from "./thread-ui";

const VIEW_KEY = "floq.channels.threadsLayout.v1";
const readLayout = (): "board" | "list" => { try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board"; } catch { return "board"; } };

interface Props {
  threads: ChannelThreadInfo[];
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
  sessionsById: ReadonlyMap<string, SessionSummary>;
  /** Shown on cards when threads of several channels are mixed. */
  channelName?: (channelId: string) => string;
  openId: string | null;
  onOpen: (thread: ChannelThreadInfo, trigger: HTMLElement) => void;
  onMove: (thread: ChannelThreadInfo, status: ThreadStatus, index?: number) => void;
  onNew: () => void;
  canCreate: boolean;
  heading: string;
}

/** Threads of a channel (or of the whole project) as a board by status, or as a list. Cards move by drag or by menu. */
export default function ThreadsView({ threads, loaded, error, onRetry, sessionsById, channelName, openId, onOpen, onMove, onNew, canCreate, heading }: Props) {
  const [layout, setLayout] = useState(readLayout);
  const [showCancelled, setShowCancelled] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ status: ThreadBoardStatus; index: number } | null>(null);

  const groups = useMemo(() => groupThreadsByStatus(threads), [threads]);
  const cancelled = useMemo(() => threads.filter((t) => t.status === "cancelled"), [threads]);
  const visibleCount = threads.length - cancelled.length;

  const changeLayout = (value: string) => {
    if (value !== "board" && value !== "list") return;
    setLayout(value);
    try { localStorage.setItem(VIEW_KEY, value); } catch { /* optional */ }
  };

  const indexAt = (event: DragEvent, status: ThreadBoardStatus) => {
    const cards = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-thread-id]")).filter((el) => el.dataset.threadId !== dragId);
    const i = cards.findIndex((el) => { const r = el.getBoundingClientRect(); return event.clientY < r.top + r.height / 2; });
    return i === -1 ? groups[status].filter((t) => t.id !== dragId).length : i;
  };
  const onDragOver = (event: DragEvent, status: ThreadBoardStatus) => {
    if (!dragId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const index = indexAt(event, status);
    setDrop((d) => (d?.status === status && d.index === index ? d : { status, index }));
  };
  const onDrop = (event: DragEvent, status: ThreadBoardStatus) => {
    event.preventDefault();
    const thread = threads.find((t) => t.id === dragId);
    const index = indexAt(event, status);
    setDragId(null);
    setDrop(null);
    if (thread) onMove(thread, status, index);
  };
  const endDrag = () => { setDragId(null); setDrop(null); };

  const moveMenu = (thread: ChannelThreadInfo, className?: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" className={cn("relative z-10 shrink-0 text-muted-foreground", className)} aria-label={`Move “${thread.title}”`}>
          <IconDots />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground"><IconArrowsMove className="size-3.5" />Move to</DropdownMenuLabel>
        {(thread.status === "cancelled" ? ["open"] as const : THREAD_BOARD_STATUSES.filter((s) => s !== thread.status)).map((s) => (
          <DropdownMenuItem key={s} onSelect={() => onMove(thread, s)}><ThreadStatusDot status={s} />{THREAD_STATUS_LABEL[s]}</DropdownMenuItem>
        ))}
        {thread.status !== "cancelled" && <DropdownMenuItem onSelect={() => onMove(thread, "cancelled")}><ThreadStatusDot status="cancelled" />Archive (cancelled)</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const assigneeMark = (thread: ChannelThreadInfo) => {
    if (!thread.assigneeId) return null;
    const agent = sessionsById.get(thread.assigneeId);
    return agent
      ? <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={`Assigned to ${agent.title}`}><AgentAvatar session={agent} size={16} /><span className="max-w-28 truncate">{agent.title}</span></span>
      : <span className="text-xs text-muted-foreground">Agent removed</span>;
  };

  const originMark = (thread: ChannelThreadInfo) => {
    if (thread.routineId) return <IconClockPlay aria-label="Started by a routine" className="size-3.5 text-muted-foreground" />;
    if (thread.createdBy.startsWith("agent:")) return <IconRobot aria-label="Started by an agent" className="size-3.5 text-muted-foreground" />;
    return null;
  };

  const card = (thread: ChannelThreadInfo) => {
    const done = thread.status === "done";
    const replies = Math.max(0, thread.messageCount - 1);
    return (
      <div
        key={thread.id}
        role="listitem"
        data-thread-id={thread.id}
        data-dragging={dragId === thread.id || undefined}
        data-open={openId === thread.id || undefined}
        draggable
        onDragStart={(e) => { setDragId(thread.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", thread.id); }}
        onDragEnd={endDrag}
        className="thread-card group relative flex flex-col gap-1.5 rounded-lg p-2.5"
      >
        <div className="flex items-start gap-1.5">
          <button
            type="button"
            onClick={(e) => onOpen(thread, e.currentTarget)}
            aria-description="Opens the thread. Drag the card, or use the menu, to move it."
            className={cn("thread-card-open min-w-0 flex-1 text-left text-sm leading-snug font-medium outline-none after:absolute after:inset-0 after:rounded-lg after:content-['']", done && "text-muted-foreground line-through decoration-muted-foreground/50")}
          >
            <span className="line-clamp-3">{thread.title}</span>
          </button>
          {moveMenu(thread, "-mt-0.5 -mr-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100")}
        </div>
        <ThreadDates thread={thread} className="pointer-events-none" />
        <div className="pointer-events-none flex min-h-5 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
          <ThreadPriorityMark priority={thread.priority} />
          {channelName && <span className="max-w-28 truncate">#{channelName(thread.channelId)}</span>}
          {replies > 0 && <span>{replies} {replies === 1 ? "reply" : "replies"}</span>}
          <span className="ml-auto flex min-w-0 items-center gap-2">{originMark(thread)}{assigneeMark(thread)}</span>
        </div>
      </div>
    );
  };

  const row = (thread: ChannelThreadInfo) => (
    <div key={thread.id} role="listitem" data-open={openId === thread.id || undefined} className="thread-row group relative flex min-h-11 items-center gap-3 px-3 py-2">
      <ThreadStatusDot status={thread.status} />
      <button
        type="button"
        onClick={(e) => onOpen(thread, e.currentTarget)}
        className={cn("thread-card-open min-w-0 flex-1 truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:content-['']", (thread.status === "done" || thread.status === "cancelled") && "text-muted-foreground line-through decoration-muted-foreground/50")}
      >
        {thread.title}
      </button>
      <span className="pointer-events-none hidden items-center gap-3 md:flex">
        {channelName && <span className="max-w-32 truncate text-xs text-muted-foreground">#{channelName(thread.channelId)}</span>}
        <ThreadDates thread={thread} />
        {originMark(thread)}
      </span>
      <ThreadPriorityMark priority={thread.priority} className="pointer-events-none" />
      <span className="pointer-events-none hidden sm:inline-flex">{assigneeMark(thread)}</span>
      <span className="pointer-events-none hidden w-9 shrink-0 text-right text-xs text-muted-foreground tabular-nums lg:inline">{formatChannelActivity(thread.lastMessageAt ?? thread.updatedAt)}</span>
      {moveMenu(thread)}
    </div>
  );

  const emptyColumn = (status: ThreadBoardStatus) =>
    status === "open" ? "Nothing waiting." : status === "done" ? "Finished threads land here." : "Drag a thread here.";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
        <h2 className="text-sm font-medium">{heading}<span className="ml-2 font-normal text-muted-foreground tabular-nums">{visibleCount}</span></h2>
        <div className="flex items-center gap-2">
          <ToggleGroup type="single" value={layout} onValueChange={changeLayout} variant="outline" size="sm" spacing={0} aria-label="Thread layout">
            <ToggleGroupItem value="board" aria-label="Board"><IconLayoutKanban /><span className="hidden lg:inline">Board</span></ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="List"><IconList /><span className="hidden lg:inline">List</span></ToggleGroupItem>
          </ToggleGroup>
          <Button type="button" size="sm" onClick={onNew} disabled={!canCreate}><IconPlus size={14} />New thread</Button>
        </div>
      </div>

      {error && (
        <div className="px-4 pb-3 sm:px-6">
          <ErrorBanner>{error}<Button className="ml-3 h-7" size="sm" variant="outline" onClick={onRetry}>Retry</Button></ErrorBanner>
        </div>
      )}

      {!loaded ? (
        <LoadingState label="Loading threads…" className="min-h-0 flex-1 px-6" />
      ) : visibleCount === 0 && cancelled.length === 0 && !error ? (
        <Empty className="mx-auto mt-[6vh] mb-auto max-w-md border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon"><IconRobot /></EmptyMedia>
            <EmptyTitle>No threads yet</EmptyTitle>
            <EmptyDescription>A thread is one piece of work with its own conversation. Agents pick it up, report back in it and set its status.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><Button size="sm" onClick={onNew} disabled={!canCreate}><IconPlus />Start a thread</Button></EmptyContent>
        </Empty>
      ) : layout === "board" ? (
        <div className="flex min-h-0 flex-1 items-start gap-3 overflow-x-auto px-4 pb-4 sm:px-6" role="group" aria-label="Thread board">
          {THREAD_BOARD_STATUSES.map((status) => {
            const column = groups[status];
            const others = column.filter((t) => t.id !== dragId);
            const target = drop?.status === status ? drop.index : -1;
            return (
              <section
                key={status}
                aria-labelledby={`threads-col-${status}`}
                data-drop={drop?.status === status || undefined}
                onDragOver={(e) => onDragOver(e, status)}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop((d) => (d?.status === status ? null : d)); }}
                onDrop={(e) => onDrop(e, status)}
                className="threads-column flex max-h-full w-[min(18rem,84vw)] shrink-0 flex-col rounded-lg"
              >
                <header className="flex h-9 shrink-0 items-center gap-2 px-3">
                  <ThreadStatusDot status={status} />
                  <h3 id={`threads-col-${status}`} className="text-sm font-medium">{THREAD_STATUS_LABEL[status]}</h3>
                  <span className="text-xs text-muted-foreground tabular-nums" aria-label={`${column.length} threads`}>{column.length}</span>
                </header>
                <div role="list" aria-labelledby={`threads-col-${status}`} className="flex min-h-16 flex-col gap-1.5 overflow-y-auto p-1.5">
                  {(() => {
                    let n = 0;
                    return column.map((t) => {
                      if (t.id === dragId) return card(t);
                      const line = n++ === target ? <div key={`drop-${t.id}`} aria-hidden className="thread-drop-line" /> : null;
                      return [line, card(t)];
                    });
                  })()}
                  {target === others.length && <div aria-hidden className="thread-drop-line" />}
                  {column.length === 0 && !drop && <p className="px-2 py-4 text-center text-xs text-muted-foreground">{emptyColumn(status)}</p>}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">
          <div className="flex max-w-4xl flex-col gap-5">
            {THREAD_BOARD_STATUSES.map((status) => groups[status].length > 0 && (
              <section key={status} aria-labelledby={`threads-list-${status}`} className="flex flex-col gap-1">
                <h3 id={`threads-list-${status}`} className="flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                  <ThreadStatusDot status={status} />{THREAD_STATUS_LABEL[status]}<span className="font-normal tabular-nums">{groups[status].length}</span>
                </h3>
                <div role="list" className="divide-y divide-border rounded-lg border border-border">{groups[status].map(row)}</div>
              </section>
            ))}
          </div>
        </div>
      )}

      {cancelled.length > 0 && (
        <div className="shrink-0 border-t border-border px-4 py-2 sm:px-6">
          <button
            type="button"
            aria-expanded={showCancelled}
            onClick={() => setShowCancelled((v) => !v)}
            className="rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {showCancelled ? "Hide" : "Show"} archived ({cancelled.length})
          </button>
          {showCancelled && <div role="list" aria-label="Archived threads" className="mt-2 max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border">{cancelled.map(row)}</div>}
        </div>
      )}
    </div>
  );
}
