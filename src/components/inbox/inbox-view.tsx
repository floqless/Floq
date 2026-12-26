import { useCallback, useEffect, useRef, useState } from "react";
import { IconGavel, IconInbox, IconMessage, IconShieldLock } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { PageTitle } from "@/components/window/page-title";
import { agentName } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { selectInboxRow, useInboxStore } from "@/lib/inbox-store";
import { AgentChat } from "./agent-chat";
import { rowTime, useNow } from "./format";
import { InboxList } from "./inbox-list";
import { agentOfRow, agentRowId, unreadIdsOf, waitingRequest, type InboxItem } from "./inbox-model";
import { isNoticeRowId } from "./notice-groups";
import { NextRequest } from "./next-request";
import { NoticeThread } from "./notice-thread";
import { COLUMN, MessageText, PaneTitle } from "./parts";
import { RequestCard } from "./request-card";
import { InboxProvider, useInbox } from "./use-inbox";

/** One request, or a message that belongs to no agent, on its own. */
function ItemDetail({ item, onBack, onChat }: { item: InboxItem; onBack: () => void; onChat?: () => void }) {
  const { getProjectName, getSession } = useInbox();
  const now = useNow();
  const session = getSession(item.sessionId);
  const { bots } = useBots();
  const who = (session && agentName(session, bots)) || item.sessionTitle || "An agent";
  const Icon = item.kind === "decision" ? IconGavel : item.kind === "approval" ? IconShieldLock : IconMessage;
  const title = item.kind === "decision" ? `${who} has a question` : item.kind === "approval" ? `${who} needs your OK` : item.title;
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={title}>
      <PaneTitle onBack={onBack} title={title} detail={[getProjectName(item.projectId), rowTime(item.createdAt, now)].filter(Boolean).join(" · ")}
        avatar={session ? <AgentAvatar session={session} size={18} badge={false} /> : <Icon className="size-5 text-muted-foreground" stroke={1.75} aria-hidden="true" />}>
        {onChat && <Button type="button" variant="secondary" size="sm" onClick={onChat}><IconMessage aria-hidden="true" />Open chat</Button>}
      </PaneTitle>
      <div className="min-h-0 flex-1 overflow-y-auto pt-9 pb-6">
        <div className={cn(COLUMN, "space-y-5")}>
          {item.kind === "agent-message" ? <MessageText text={item.body || item.title} /> : <RequestCard key={item.id} item={item} focus />}
          <NextRequest current={item.sessionId ? agentRowId(item.sessionId) : item.id} />
        </div>
      </div>
    </section>
  );
}

function Inbox() {
  const { items, markRead } = useInbox();
  const { selected } = useInboxStore();
  const root = useRef<HTMLDivElement>(null);
  const agent = agentOfRow(selected);
  const item = selected && !agent ? items.find((x) => x.id === selected) : undefined;
  // An agent that waits shows its request on its own first; the conversation is one click away.
  const [chat, setChat] = useState<string | null>(null);
  useEffect(() => setChat(null), [selected]);
  const request = agent && chat !== agent ? waitingRequest(items, agent) : null;
  const notice = !!selected && (isNoticeRowId(selected) || item?.kind === "notification");

  // What is open is read, also what arrives while it is open. A hidden window reads nothing.
  useEffect(() => {
    if (!selected) return;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      const ids = unreadIdsOf(items, selected);
      if (ids.length) markRead(ids);
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [selected, items, markRead]);

  const back = useCallback(() => {
    selectInboxRow(null);
    // On a narrow window the list comes back: return to the row that was open.
    requestAnimationFrame(() => [...(root.current?.querySelectorAll<HTMLButtonElement>("[data-inbox-row]") ?? [])].find((el) => el.dataset.inboxRow === selected)?.focus());
  }, [selected]);
  const open = agent || notice || item;

  return (
    <div ref={root} className="@container/inbox absolute inset-0 flex overflow-hidden" data-slot="inbox">
      <InboxList selected={selected} onSelect={selectInboxRow} className={cn("w-full @3xl/inbox:flex @3xl/inbox:w-[300px] @3xl/inbox:shrink-0", open ? "hidden" : "flex")} />
      <div className={cn("min-w-0 flex-1 @3xl/inbox:flex", open ? "flex" : "hidden")}>
        {agent && request ? <ItemDetail key={request.id} item={request} onBack={back} onChat={() => setChat(agent)} />
          : agent ? <AgentChat sessionId={agent} onBack={back} />
          : notice ? <NoticeThread key={selected} rowId={selected!} onBack={back} />
          : item ? <ItemDetail item={item} onBack={back} />
          : <><PageTitle icon={<IconInbox className="size-5" aria-hidden="true" />} title="Inbox" /><Empty><EmptyHeader><EmptyMedia variant="icon"><IconInbox /></EmptyMedia><EmptyTitle>Nothing open</EmptyTitle><EmptyDescription>Pick a conversation from the list to read it here.</EmptyDescription></EmptyHeader></Empty></>}
      </div>
    </div>
  );
}

/** The Inbox page: what agents said, what they ask, and what happened. */
export default function InboxView() {
  return <InboxProvider><Inbox /></InboxProvider>;
}
