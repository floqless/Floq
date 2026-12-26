import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconChecks, IconGavel, IconInbox, IconMessage, IconSearch, IconShieldLock, IconX } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { levelMeta } from "@/components/notifications/level";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { agentName } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { setInboxFilter, useInboxStore } from "@/lib/inbox-store";
import { agentPreviewText } from "./agent-text";
import { rowTime, useNow } from "./format";
import { agentRowId, INBOX_FILTERS, inboxRows, searchAgents, type InboxFilter, type InboxRow } from "./inbox-model";
import { NoticeAvatar } from "./notice-thread";
import { useInbox } from "./use-inbox";

const EMPTY: Record<InboxFilter, { title: string; text: string }> = {
  all: { title: "Your inbox is empty", text: "Messages, questions and updates from your agents come here." },
  "needs-you": { title: "Nothing needs you", text: "Questions and requests from your agents show here." },
};

interface RowProps { rowId: string; avatar: ReactNode; title: string; preview: string; time?: string; at?: string; unread?: number; needsYou?: boolean; count?: number; selected: boolean; onSelect: (rowId: string) => void }

/** The orange dot: it waits for you. A quiet dot: something is unread. */
function Row({ rowId, avatar, title, preview, time, at, unread = 0, needsYou = false, count = 0, selected, onSelect }: RowProps) {
  return (
    <li>
      <button type="button" data-inbox-row={rowId} aria-current={selected ? "true" : undefined} onClick={() => onSelect(rowId)} className="inbox-row">
        {avatar}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate text-[13px] font-medium">{title}</span>{time && <time dateTime={at} className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{time}</time>}</span>
          <span className="block truncate text-xs text-muted-foreground">{preview}{count > 1 && <span className="tabular-nums"> · {count} times</span>}</span>
        </span>
        <span className="grid size-2 shrink-0 place-items-center">{(needsYou || unread > 0) && <span className={cn("size-2 rounded-full forced-colors:bg-[Highlight]", needsYou ? "bg-(--brand)" : "bg-foreground/35")}><span className="sr-only">{needsYou ? "Needs you" : `${unread} unread`}</span></span>}</span>
      </button>
    </li>
  );
}

/** Left pane: search, filters and the rows. Arrow keys move through the rows, also from the search field. */
export function InboxList({ selected, onSelect, className }: { selected: string | null; onSelect: (rowId: string) => void; className?: string }) {
  const { items, supported, loading, error, unread, sessions, refresh, markAllRead, getSession, getProjectName } = useInbox();
  const { filter } = useInboxStore();
  const [query, setQuery] = useState("");
  const now = useNow();
  const { bots } = useBots();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => inboxRows(items, filter, query), [items, filter, query]);
  const others = useMemo(() => (filter === "all" ? searchAgents(sessions.filter((s) => s.provider !== "shell"), rows, query) : []), [sessions, rows, query, filter]);
  const known = supported !== null;

  const move = (event: KeyboardEvent, from: number) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-inbox-row]") ?? [])];
    const to = event.key === "ArrowDown" ? Math.min(from + 1, buttons.length - 1) : event.key === "ArrowUp" ? from - 1 : from >= 0 && event.key === "Home" ? 0 : from >= 0 && event.key === "End" ? buttons.length - 1 : null;
    if (to === null || !buttons.length) return;
    event.preventDefault();
    if (to < 0) search.current?.focus(); else buttons[to]?.focus();
  };
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-inbox-row]")];
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (from >= 0) move(event, from);
  };

  const row = (entry: InboxRow) => {
    const shared = { rowId: entry.rowId, time: rowTime(entry.sortAt, now), at: entry.sortAt, unread: entry.unread, selected: selected === entry.rowId, onSelect };
    if (entry.type === "agent") {
      const { agent } = entry, session = getSession(agent.sessionId);
      return <Row key={entry.rowId} {...shared} title={(session && agentName(session, bots)) || agent.title} preview={agent.preview} needsYou={agent.needsYou} avatar={<AgentAvatar session={session ?? { id: agent.sessionId, provider: agent.provider ?? "claude" }} size={28} badge={false} />} />;
    }
    if (entry.type === "notice") {
      const { latest, level, count } = entry.thread;
      return <Row key={entry.rowId} {...shared} selected={selected === entry.rowId || entry.thread.items.some((x) => x.id === selected)} title={latest.title} preview={agentPreviewText(latest.body ?? "") || levelMeta[level].label} count={count} avatar={<NoticeAvatar item={latest} level={level} size={28} />} />;
    }
    const { item } = entry;
    const Icon = item.kind === "decision" ? IconGavel : item.kind === "approval" ? IconShieldLock : IconMessage;
    return <Row key={entry.rowId} {...shared} title={item.title} preview={agentPreviewText(item.body ?? "") || (item.kind === "decision" ? "Question" : item.kind === "approval" ? "Request" : "Message")} needsYou={item.pending}
      avatar={<span className="grid size-7 shrink-0 place-items-center rounded-full bg-foreground/7 text-muted-foreground" aria-hidden="true"><Icon className="size-4" stroke={1.75} /></span>} />;
  };

  return (
    <section className={cn("min-h-0 flex-col border-r border-border", className)} aria-label="Inbox list">
      <div className="shrink-0 space-y-2.5 px-2.5 pt-3 pb-2.5">
        <div className="flex h-8 items-center justify-between gap-2 px-1">
          <h2 className="px-1.5 text-sm font-semibold">Inbox</h2>
          {unread > 0 && <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Mark everything as read" onClick={markAllRead}><IconChecks aria-hidden="true" /></Button></TooltipTrigger><TooltipContent>Mark everything as read</TooltipContent></Tooltip>}
        </div>
        <div className="relative">
          <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input ref={search} type="text" role="searchbox" aria-label="Search the inbox" placeholder="Search" autoComplete="off" spellCheck={false} className="px-8" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); } else if (e.key === "ArrowDown") move(e, -1); else if (e.key === "Enter" && !e.nativeEvent.isComposing && query) list.current?.querySelector<HTMLButtonElement>("[data-inbox-row]")?.click(); }} />
          {query && <Button type="button" variant="ghost" size="icon-xs" className="absolute top-1/2 right-1.5 -translate-y-1/2" aria-label="Clear the search" onClick={() => { setQuery(""); search.current?.focus(); }}><IconX aria-hidden="true" /></Button>}
        </div>
        <Tabs value={filter} onValueChange={(value) => setInboxFilter(value as InboxFilter)}><TabsList className="w-full" aria-label="Show">{INBOX_FILTERS.map((f) => <TabsTrigger key={f.id} value={f.id} className="text-xs">{f.label}</TabsTrigger>)}</TabsList></Tabs>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4" onKeyDown={onListKey} aria-busy={loading}>
        {error && known && <p role="alert" className="mx-1 mb-2 flex flex-wrap items-center gap-2 text-xs text-destructive">Could not refresh the inbox.<Button type="button" variant="secondary" size="xs" onClick={() => void refresh()}>Retry</Button></p>}
        {!known ? (error ? (
          <Empty role="alert"><EmptyHeader><EmptyTitle>Could not load the inbox</EmptyTitle><EmptyDescription>{error}</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="secondary" size="sm" onClick={() => void refresh()}>Retry</Button></EmptyContent></Empty>
        ) : (
          <div role="status" aria-label="Loading the inbox" className="space-y-1">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="flex items-center gap-3.5 px-3.5 py-3"><Skeleton rows={2} className="size-9 rounded-full" /><div className="flex-1 space-y-2"><Skeleton rows={1} className="h-3.5 w-2/5" /><Skeleton rows={1} className="h-3 w-4/5" /></div></div>)}</div>
        )) : !supported ? (
          <Empty><EmptyHeader><EmptyMedia variant="icon"><IconInbox /></EmptyMedia><EmptyTitle>Update Floq Runtime</EmptyTitle><EmptyDescription>This runtime is too old for the inbox.</EmptyDescription></EmptyHeader></Empty>
        ) : rows.length + others.length === 0 ? (
          query ? <p role="status" className="px-3 py-8 text-center text-sm text-muted-foreground">Nothing matches “{query}”.</p>
            : <Empty><EmptyHeader><EmptyMedia variant="icon"><IconInbox /></EmptyMedia><EmptyTitle>{EMPTY[filter].title}</EmptyTitle><EmptyDescription>{EMPTY[filter].text}</EmptyDescription></EmptyHeader></Empty>
        ) : <>
          {rows.length > 0 && <ul className="space-y-0.5">{rows.map(row)}</ul>}
          {others.length > 0 && <>
            <h2 className="px-2.5 pt-4 pb-1 text-xs font-medium text-muted-foreground">Other agents</h2>
            <ul className="space-y-0.5">{others.map((s) => <Row key={s.id} rowId={agentRowId(s.id)} title={agentName(s, bots)} preview={getProjectName(s.projectId ?? null) ?? "Start a conversation"} selected={selected === agentRowId(s.id)} onSelect={onSelect} avatar={<AgentAvatar session={s} size={28} />} />)}</ul>
          </>}
        </>}
      </div>
    </section>
  );
}
