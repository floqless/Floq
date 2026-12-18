import { IconCallMissed, IconPhone, IconVideo } from "./icons-bubbles";
import { agentPreviewText } from "./agent-text";
import { ChatListSkeleton } from "./skeletons";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { IconBrandWhatsapp, IconGavel, IconInfoCircle, IconRobot, IconShieldLock } from "@tabler/icons-react";
import { AgentAvatar, Button, Input, Tooltip, TooltipContent, TooltipTrigger, cn, levelMeta, type SessionSummary } from "@/plugins/kit";
import { chatTitle, displayName, matchesQuery, previewText, relativeTime, type Chat, type MessageType } from "@whatsapp-shared/chat";
import { formatPhoneDisplay } from "@whatsapp-shared/phone";
import { Avatar } from "./avatar";
import { NoticeRow } from "./notice-ui";
import { ChatRowMenu, type RowMenuTarget } from "./chat-menu";
import { IconAlert, IconArchive, IconArrowLeft, IconBan, IconCheck, IconChecks, IconClock, IconFile, IconMuted, IconPinned, IconRefresh, IconSearch } from "./icons";
import { IconAudio, IconCamera, IconContact, IconImage, IconMic, IconPin, IconPoll } from "./icons-composer";
import { IconDots } from "./icons-people";
import { countRender } from "./render-probe";
import { INBOX_SOURCES, groupInboxSearchResults, mergeInboxRows, type AgentInboxChat, type InboxItem, type InboxSearchAgent, type InboxSourceFilter, type WhatsAppSubFilter } from "./inbox-model";
import type { PhoneContact } from "./contacts-view";

export interface RowMenuHandlers {
  onInfo?: (chat: Chat) => void;
  onGone?: (chat: Chat) => void;
}

interface Props {
  chats: Chat[] | null; error: string; selected: string; query: string; now: Date; refreshing: boolean; archivedCount: number; showArchived: boolean;
  onQuery: (q: string) => void; onSelect: (id: string) => void; onRefresh: () => void; onArchived: (show: boolean) => void;
  /** Unified Floq items (when supported by the runtime). */
  floqItems?: InboxItem[];
  floqSupported?: boolean;
  floqUnreadCount?: number;
  source?: InboxSourceFilter;
  onSource?: (source: InboxSourceFilter) => void;
  onMarkAllFloqRead?: () => void;
  getSession?: (sessionId: string | null) => SessionSummary | null;
  getProjectName?: (projectId: string | null) => string | null;
  /** Buttons for the header (new chat, status, channels, account menu) and extras for the filter row and each row (labels, row menu). */
  actions?: ReactNode; banner?: ReactNode; overlay?: ReactNode; filterExtra?: ReactNode; rowMenuActions?: RowMenuHandlers; rowExtra?: (chat: Chat) => ReactNode; passes?: (chat: Chat) => boolean; unseenStatusChats?: Set<string>;
  searchAgents?: InboxSearchAgent[]; searchContacts?: PhoneContact[]; onSelectContact?: (contact: PhoneContact) => void;
}

type Filter = WhatsAppSubFilter;
const FILTERS: Array<[Filter, string]> = [["all", "All"], ["unread", "Unread"], ["groups", "Groups"]];
const KIND_ICON: Partial<Record<MessageType, (p: { className?: string }) => ReactNode>> = {
  image: IconImage, video: IconCamera, audio: IconAudio, ptt: IconMic, document: IconFile, sticker: IconImage, location: IconPin, vcard: IconContact, poll: IconPoll, deleted: IconBan,
};

/** Delivery state of your last message, as on the phone: clock, one check, two checks, two blue checks. */
function PreviewTick({ ack }: { ack: number }) {
  if (ack < 0) return <IconAlert className="wa-ptick wa-tick-failed" aria-label="Not sent" />;
  if (ack === 0) return <IconClock className="wa-ptick" aria-label="Sending" />;
  if (ack === 1) return <IconCheck className="wa-ptick" aria-label="Sent" />;
  return <IconChecks className={cn("wa-ptick", ack >= 3 && "wa-tick-read")} aria-label={ack >= 3 ? "Read" : "Delivered"} />;
}

interface RowProps {
  chat: Chat;
  selected: boolean;
  now: Date;
  onSelect: (id: string) => void;
  hasMenu: boolean;
  menuOpen: boolean;
  onMenuOpen: (chat: Chat, btn: HTMLButtonElement) => void;
  rowExtra?: (chat: Chat) => ReactNode;
  showSourceTag?: boolean;
  unseenStatusChats?: Set<string>;
  searchIndex?: number;
}

const Row = memo(function Row({ chat, selected, now, onSelect, hasMenu, menuOpen, onMenuOpen, rowExtra, showSourceTag, unseenStatusChats, searchIndex }: RowProps) {
  countRender("chatRow");
  const p = previewText(chat);
  const unread = chat.unread ?? 0;
  const KindIcon = p.kind === "call" ? (p.missed ? IconCallMissed : p.video ? IconVideo : IconPhone) : p.media || p.kind === "deleted" ? KIND_ICON[p.kind] ?? IconFile : null;
  const pointerOpened = useRef(false);
  const menuLabel = hasMenu ? `Menu of ${displayName(chat)}` : "";
  return (
    <li className="wa-rowwrap" data-chat-id={chat.chatId}>
      <button type="button" data-inbox-search-index={searchIndex} className={cn("wa-row", unread > 0 && "wa-unread")} aria-current={selected ? "true" : undefined} onClick={() => onSelect(chat.chatId)}>
        {showSourceTag ? (
          // Source badge on the photo, like the provider badge on agent avatars.
          <span className={cn("wa-av-src", unseenStatusChats?.has(chat.chatId) && "wa-status-unseen") }>
            <Avatar chat={chat} />
            <span className="wa-av-badge" role="img" aria-label="WhatsApp"><IconBrandWhatsapp /></span>
          </span>
        ) : <span className={cn("wa-status-avatar", unseenStatusChats?.has(chat.chatId) && "wa-status-unseen")}><Avatar chat={chat} /></span>}
        <span className="wa-body">
          <span className="wa-line"><span className="wa-name">{chatTitle(chat)}</span><span className="wa-time">{relativeTime(chat.lastAt, now)}</span></span>
          <span className="wa-line">
            <span className={cn("wa-preview", p.kind === "deleted" && "wa-preview-quiet", p.missed && "wa-preview-missed")}>
              {chat.lastFromMe && !chat.lastDeleted && <PreviewTick ack={chat.lastAck ?? 1} />}
              {!chat.lastFromMe && p.prefix && <span className="wa-prefix">{p.prefix}</span>}
              {KindIcon && <KindIcon />}<span>{p.text}</span>
            </span>
            {rowExtra?.(chat)}
            {chat.muted && <IconMuted className="wa-rowico" aria-label="Muted" />}
            {chat.pinned && <IconPinned className="wa-rowico" aria-label="Pinned" />}
            {unread > 0 && <span className={cn("wa-pill", chat.muted && "wa-pill-muted")} role="img" aria-label={chat.markedUnread && unread === 1 ? "Marked as unread" : `${unread} unread`}>{chat.markedUnread && unread === 1 ? "" : unread > 99 ? "99+" : unread}</span>}
          </span>
        </span>
      </button>
      {hasMenu && (
        <span className="wa-rowmenu">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="wa-iconbtn"
            aria-label={menuLabel}
            title="Menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            data-state={menuOpen ? "open" : "closed"}
            onPointerDown={(e) => {
              if (e.button === 0 && !e.ctrlKey) {
                e.preventDefault();
                e.stopPropagation();
                pointerOpened.current = true;
                requestAnimationFrame(() => { pointerOpened.current = false; });
                onMenuOpen(chat, e.currentTarget);
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (pointerOpened.current) { pointerOpened.current = false; return; }
              onMenuOpen(chat, e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
                e.preventDefault();
                e.stopPropagation();
                onMenuOpen(chat, e.currentTarget);
              }
            }}
          >
            <IconDots />
          </Button>
        </span>
      )}
    </li>
  );
});

const FloqRow = memo(function FloqRow({
  item,
  selected,
  now,
  onSelect,
  session,
  searchIndex,
}: {
  item: InboxItem;
  selected: boolean;
  now: Date;
  onSelect: (id: string) => void;
  session: SessionSummary | null;
  searchIndex?: number;
}) {
  const unread = !item.read;
  const level = item.level ?? "info";
  const meta = levelMeta[level];
  const LevelIcon = meta.Icon ?? IconInfoCircle;

  const title = item.kind === "agent-message" ? (session?.title || item.sessionTitle || item.title) : item.title;
  const preview =
    item.kind === "agent-message"
      ? [item.title, item.body ? agentPreviewText(item.body) : ""].filter(Boolean).join(" · ")
      : item.kind === "decision" || item.kind === "approval"
        ? (item.sessionTitle || session?.title || (item.kind === "decision" ? "Decision requested" : "Approval needed"))
        : (item.body?.replace(/\s+/g, " ").trim() || item.sessionTitle || item.category || "Notification");

  const avatar =
    item.kind === "agent-message" ? (
      <span className="wa-floq-av wa-floq-av-agent" aria-hidden="true">
        {session ? <AgentAvatar session={session} size={48} />
          : item.sessionId ? <AgentAvatar session={{ id: item.sessionId, provider: item.provider ?? "claude" }} size={48} badge={!!item.provider} />
          : <IconRobot size={22} />}
      </span>
    ) : item.kind === "decision" ? (
      <span className={cn("wa-floq-av", item.pending && "wa-floq-av-pending")} aria-hidden="true">
        <IconGavel size={22} />
      </span>
    ) : item.kind === "approval" ? (
      <span className={cn("wa-floq-av", item.pending && "wa-floq-av-pending")} aria-hidden="true">
        <IconShieldLock size={22} />
      </span>
    ) : (
      <span className="wa-floq-av" aria-hidden="true">
        <LevelIcon size={22} className={meta.tone} />
      </span>
    );


  return (
    <li className="wa-rowwrap" data-inbox-id={item.id} data-inbox-kind={item.kind}>
      <button
        type="button"
        data-inbox-search-index={searchIndex}
        className={cn("wa-row", unread && "wa-unread")}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(item.id)}
      >
        {avatar}
        <span className="wa-body">
          <span className="wa-line">
            <span className="wa-name">{title}</span>
            <span className="wa-time">{relativeTime(item.createdAt, now)}</span>
          </span>
          <span className="wa-line">
            <span className="wa-preview">
              <span>{preview}</span>
            </span>
            {(item.kind === "decision" || item.kind === "approval") ? (item.pending ? (
              <span className="wa-floq-needs-you">Needs you</span>
            ) : (
              <span className="wa-floq-state">{item.kind === "decision" ? "Done" : item.level === "warning" ? "Blocked" : "Done"}</span>
            )) : item.kind === "agent-message" && (item.level === "success" || item.level === "warning") ? (
              <span className="wa-floq-state">{item.level === "warning" ? "Blocked" : "Done"}</span>
            ) : null}
            {unread && <span className="wa-floq-dot" aria-label="Unread" />}
          </span>
        </span>
      </button>
    </li>
  );
});

const AgentChatRow = memo(function AgentChatRow({ agent, selected, now, session, projectName, onSelect, searchIndex }: {
  agent: AgentInboxChat; selected: boolean; now: Date; session: SessionSummary | null; projectName: string | null; onSelect: (id: string) => void; searchIndex?: number;
}) {
  const secondary = projectName || session?.role || "";
  return (
    <li className="wa-rowwrap" data-inbox-id={agent.rowId} data-inbox-kind="agent-chat">
      <button type="button" data-inbox-search-index={searchIndex} className={cn("wa-row", agent.unread > 0 && "wa-unread")} aria-current={selected ? "true" : undefined} onClick={() => onSelect(agent.rowId)}>
        <span className="wa-floq-av wa-floq-av-agent" aria-hidden="true">
          {session ? <AgentAvatar session={session} size={48} /> : <AgentAvatar session={{ id: agent.sessionId, provider: agent.provider ?? "claude" }} size={48} badge={!!agent.provider} />}
        </span>
        <span className="wa-body">
          <span className="wa-line"><span className="wa-name">{agent.title}<small className="wa-agent-secondary">{secondary}</small></span><span className="wa-time">{relativeTime(agent.lastAt, now)}</span></span>
          <span className="wa-line"><span className="wa-preview">{agent.preview}</span>
            {agent.needsYou && <span className="wa-floq-needs-you">Needs you</span>}
            {agent.unread > 0 && <span className="wa-pill" role="img" aria-label={`${agent.unread} unread`}>{agent.unread > 99 ? "99+" : agent.unread}</span>}
          </span>
        </span>
      </button>
    </li>
  );
});

function SearchAgentRow({ agent, session, projectName, selected, onSelect, searchIndex }: { agent: InboxSearchAgent; session: SessionSummary | null; projectName: string | null; selected: boolean; onSelect: (id: string) => void; searchIndex: number }) {
  const state = agent.state === "running" ? "Running" : agent.state === "sleeping" ? "Sleeping" : agent.state === "starting" ? "Starting" : agent.state === "failed" ? "Failed" : "Closed";
  return <li className="wa-rowwrap" data-inbox-kind="agent-search"><button type="button" data-inbox-search-index={searchIndex} className="wa-row" aria-current={selected ? "true" : undefined} onClick={() => onSelect(`agent:${agent.id}`)}>
    <span className="wa-floq-av wa-floq-av-agent" aria-hidden="true"><AgentAvatar session={session ?? { id: agent.id, provider: agent.provider }} size={48} badge={!!agent.provider} /></span>
    <span className="wa-body"><span className="wa-line"><span className="wa-name">{agent.title}</span><span className="wa-agent-search-state">{state}</span></span>
      <span className="wa-line"><span className="wa-preview">{projectName || "Agent"}</span></span></span>
  </button></li>;
}

function SearchContactRow({ contact, selected, onSelect, searchIndex }: { contact: PhoneContact; selected: boolean; onSelect: (contact: PhoneContact) => void; searchIndex: number }) {
  const chat = { chatId: contact.chatId, kind: "user" as const, name: contact.name || contact.pushName || contact.businessName, phone: contact.phone, avatar: contact.avatar };
  return <li className="wa-rowwrap" data-inbox-kind="contact-search"><button type="button" data-inbox-search-index={searchIndex} className="wa-row" aria-current={selected ? "true" : undefined} onClick={() => onSelect(contact)}>
    <Avatar chat={chat} /><span className="wa-body"><span className="wa-line"><span className="wa-name">{chatTitle(chat)}</span></span>
      <span className="wa-line"><span className="wa-preview">{contact.phone && /^\d{6,15}$/.test(contact.phone) ? formatPhoneDisplay(contact.phone) : contact.phone || "WhatsApp contact"}</span><span className="wa-contact-channel"><IconBrandWhatsapp aria-hidden="true" /></span></span></span>
  </button></li>;
}

/** The refresh button. Its icon turns at a constant speed while a refresh is pending and stops at the end of a turn, never mid-way:
 *  the class is not tied to `pending` (a refresh often takes a few milliseconds, which would start and cut the animation over and over). */
function RefreshButton({ pending, onRefresh }: { pending: boolean; onRefresh: () => void }) {
  const [spin, setSpin] = useState(false);
  const live = useRef(pending);
  live.current = pending;
  useEffect(() => {
    if (!pending) return;
    // background refreshes that end at once do not start a turn
    const t = setTimeout(() => setSpin(true), 150);
    return () => clearTimeout(t);
  }, [pending]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="wa-iconbtn wa-refresh" aria-label="Refresh inbox" aria-busy={pending || undefined} data-spin={spin ? "" : undefined}
          onClick={() => { setSpin(true); onRefresh(); }} onAnimationIteration={(e) => {
            if (e.animationName !== "wa-rot" || live.current) return;
            // Taken off the node right here, before this frame is painted: waiting for React's render would show the first degrees of one more turn, then snap back.
            e.currentTarget.removeAttribute("data-spin");
            setSpin(false);
          }}><IconRefresh /></Button>
      </TooltipTrigger>
      <TooltipContent>Refresh</TooltipContent>
    </Tooltip>
  );
}

/** Left pane: header with actions, search pill, source segmented control + filters, archived entry and unified rows. */
export function ChatList({
  chats, error, selected, query, now, refreshing, archivedCount, showArchived,
  onQuery, onSelect, onRefresh, onArchived,
  floqItems, floqSupported = false, floqUnreadCount = 0, source: controlledSource, onSource, onMarkAllFloqRead, getSession, getProjectName,
  actions, banner, overlay, filterExtra, rowMenuActions, rowExtra, passes: extraPass, unseenStatusChats, searchAgents = [], searchContacts = [], onSelectContact,
}: Props) {
  countRender("chatList");
  const [filter, setFilter] = useState<Filter>("all");
  const [localSource, setLocalSource] = useState<InboxSourceFilter>("all");
  const source = floqSupported ? (controlledSource ?? localSource) : "whatsapp";
  const setSource = onSource ?? setLocalSource;

  const [menuTarget, setMenuTarget] = useState<RowMenuTarget | null>(null);
  const menuSeq = useRef(0);
  const touchTimer = useRef(0);
  const touchFrom = useRef({ x: 0, y: 0 });
  const segRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasMenu = Boolean(rowMenuActions);

  useEffect(() => () => window.clearTimeout(touchTimer.current), []);

  const rows = useMemo(
    () =>
      mergeInboxRows(chats ?? [], floqSupported && !showArchived ? (floqItems ?? []) : [], {
        source: floqSupported ? source : "whatsapp",
        waFilter: filter,
        query,
        showArchived,
        matchesChat: matchesQuery,
        extraChatPass: extraPass,
      }),
    [chats, floqItems, floqSupported, source, filter, query, showArchived, extraPass],
  );

  const searchRows = useMemo(() => rows.map((row) => ({
    source: row.source,
    rowId: row.rowId,
    chat: row.source === "whatsapp" ? { chatId: row.chat.chatId } : undefined,
    row,
  })), [rows]);
  const searchGroups = useMemo(() => groupInboxSearchResults(searchRows, searchAgents, searchContacts, query, source), [searchRows, searchAgents, searchContacts, query, source]);
  const searchResultCount = searchGroups.chats.length + searchGroups.agents.length + searchGroups.contacts.length;
  const searchResultsRef = useRef<HTMLUListElement>(null);
  const focusSearchResult = (index: number) => searchResultsRef.current?.querySelector<HTMLButtonElement>(`[data-inbox-search-index="${index}"]`)?.focus();
  const onSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!query.trim() || !searchResultCount) return;
    if (e.key === "ArrowDown") { e.preventDefault(); focusSearchResult(0); }
    else if (e.key === "ArrowUp") { e.preventDefault(); focusSearchResult(searchResultCount - 1); }
    else if (e.key === "Enter") { e.preventDefault(); searchResultsRef.current?.querySelector<HTMLButtonElement>("[data-inbox-search-index='0']")?.click(); }
  };
  const onSearchResultKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-inbox-search-index]");
    if (!target) return;
    const index = Number(target.dataset.inboxSearchIndex);
    const next = e.key === "ArrowDown" ? (index + 1) % searchResultCount : (index + searchResultCount - 1) % searchResultCount;
    e.preventDefault(); focusSearchResult(next);
  };

  const shownChatsById = useMemo(
    () => new Map(rows.filter((r) => r.source === "whatsapp").map((r) => [r.rowId, r.chat])),
    [rows],
  );

  const openRowMenu = useCallback((chat: Chat, btn: HTMLButtonElement) => {
    const r = btn.getBoundingClientRect();
    menuSeq.current += 1;
    setMenuTarget({ chat, rect: { left: r.left, top: r.top, width: r.width, height: r.height }, trigger: btn });
  }, []);

  const openAtPointer = useCallback((chat: Chat, x: number, y: number) => {
    menuSeq.current += 1;
    setMenuTarget({ chat, rect: { left: x, top: y, width: 0, height: 0 }, atPointer: true });
  }, []);

  const closeMenu = useCallback(() => setMenuTarget(null), []);

  const rowChatFromEvent = (target: EventTarget | null) => {
    const id = (target as Element | null)?.closest<HTMLElement>("li[data-chat-id]")?.dataset.chatId;
    return id ? shownChatsById.get(id) : undefined;
  };

  const onListContextMenu = (e: MouseEvent<HTMLUListElement>) => {
    if (!hasMenu) return;
    const chat = rowChatFromEvent(e.target);
    if (!chat) return;
    e.preventDefault();
    openAtPointer(chat, e.clientX, e.clientY);
  };

  const cancelTouch = () => window.clearTimeout(touchTimer.current);
  const onListPointerDown = (e: PointerEvent<HTMLUListElement>) => {
    if (!hasMenu || e.pointerType !== "touch") return;
    const chat = rowChatFromEvent(e.target);
    if (!chat) return;
    const x = e.clientX, y = e.clientY;
    touchFrom.current = { x, y };
    cancelTouch();
    touchTimer.current = window.setTimeout(() => openAtPointer(chat, x, y), 500);
  };
  const onListPointerMove = (e: PointerEvent<HTMLUListElement>) => {
    if (e.pointerType === "touch" && Math.hypot(e.clientX - touchFrom.current.x, e.clientY - touchFrom.current.y) > 8) cancelTouch();
  };

  const activeTarget = useMemo(
    () => (menuTarget ? { ...menuTarget, chat: shownChatsById.get(menuTarget.chat.chatId) ?? menuTarget.chat } : null),
    [menuTarget, shownChatsById],
  );
  const openMenuChatId = menuTarget?.chat.chatId ?? "";

  const onSegmentKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const len = INBOX_SOURCES.length;
    const nextIdx =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? len - 1
          : (index + (e.key === "ArrowRight" ? 1 : len - 1)) % len;
    setSource(INBOX_SOURCES[nextIdx].id);
    segRefs.current[nextIdx]?.focus();
  };

  const waiting = chats === null && (!floqSupported || source === "whatsapp");
  const hasAnyBase = (chats?.length ?? 0) > 0 || (floqSupported && !showArchived && (floqItems?.length ?? 0) > 0);
  const showWhatsAppSubfilters = !floqSupported || source === "whatsapp";

  const emptyFilteredMessage = (() => {
    if (query.trim()) return "No chats, agents or contacts match";
    if (floqSupported && source === "agents") return "No agent messages.";
    if (floqSupported && source === "decisions") return "No decisions or approvals.";
    if (floqSupported && source === "notifications") return "No notifications.";
    if (filter === "unread") return "No unread chats.";
    if (filter === "groups") return "No group chats.";
    return floqSupported ? "Nothing here yet." : "No chats here.";
  })();

  const renderInboxRow = (r: (typeof rows)[number], searchIndex?: number) =>
    r.source === "whatsapp" ? (
      <Row key={r.rowId} chat={r.chat} selected={selected === r.rowId} now={now} onSelect={onSelect} hasMenu={hasMenu} menuOpen={openMenuChatId === r.rowId} onMenuOpen={openRowMenu} rowExtra={rowExtra} showSourceTag={floqSupported && source === "all"} unseenStatusChats={unseenStatusChats} searchIndex={searchIndex} />
    ) : r.source === "agent" ? (
      <AgentChatRow key={r.rowId} agent={r.agent} selected={selected === r.rowId} now={now} session={getSession?.(r.agent.sessionId) ?? null} projectName={getProjectName?.(r.agent.projectId) ?? null} onSelect={onSelect} searchIndex={searchIndex} />
    ) : r.source === "notice" ? (
      <NoticeRow key={r.rowId} thread={r.thread} selected={selected === r.rowId} now={now} onSelect={onSelect} session={getSession?.(r.thread.latest.sessionId) ?? null} searchIndex={searchIndex} />
    ) : (
      <FloqRow key={r.rowId} item={r.item} selected={selected === r.rowId} now={now} onSelect={onSelect} session={getSession?.(r.item.sessionId) ?? null} searchIndex={searchIndex} />
    );

  const renderSearchResults = () => {
    let index = 0;
    const parts: ReactNode[] = [];
    if (searchGroups.chats.length) parts.push(<li key="heading-chats" className="wa-search-heading">Chats</li>, ...searchGroups.chats.map(({ row }) => renderInboxRow(row, index++)));
    if (searchGroups.agents.length) parts.push(<li key="heading-agents" className="wa-search-heading">Agents</li>, ...searchGroups.agents.map((agent) => {
      const session = getSession?.(agent.id) ?? null;
      return <SearchAgentRow key={agent.id} agent={agent} session={session} projectName={getProjectName?.(agent.projectId) ?? null} selected={selected === `agent:${agent.id}`} onSelect={onSelect} searchIndex={index++} />;
    }));
    if (searchGroups.contacts.length) parts.push(<li key="heading-contacts" className="wa-search-heading">Contacts</li>, ...searchGroups.contacts.map((contact) => {
      const full = searchContacts.find((entry) => entry.chatId === contact.chatId)!;
      return <SearchContactRow key={contact.chatId} contact={full} selected={selected === contact.chatId} onSelect={(c) => onSelectContact ? onSelectContact(c) : onSelect(c.chatId)} searchIndex={index++} />;
    }));
    if (!searchResultCount) return <p className="wa-quiet">No chats, agents or contacts match</p>;
    return <div className="wa-scroll"><ul ref={searchResultsRef} className="wa-list wa-search-list" role="list" onKeyDown={onSearchResultKeyDown}>{parts}</ul></div>;
  };

  return (
    <section className="wa-pane wa-list-pane" aria-label={showArchived ? "Archived chats" : "Inbox"}>
      <div className="wa-head">
        {showArchived && <Button type="button" variant="ghost" size="icon" className="wa-iconbtn" aria-label="Back to inbox" onClick={() => onArchived(false)}><IconArrowLeft /></Button>}
        <h2 className="wa-title">{showArchived ? "Archived" : "Inbox"}</h2>
        {!showArchived && actions}
        <RefreshButton pending={refreshing} onRefresh={onRefresh} />
      </div>
      {banner}
      <div className="wa-search">
        <IconSearch />
        <Input type="text" role="searchbox" value={query} placeholder="Search" aria-label="Search inbox" autoComplete="off" spellCheck={false}
          onChange={(e) => onQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); onQuery(""); } else onSearchKeyDown(e); }} />
      </div>

      {floqSupported && !showArchived && (
        <div className="wa-seg-wrap">
          <div className="wa-seg" role="tablist" aria-label="Inbox source">
            {INBOX_SOURCES.map((s, idx) => {
              const active = source === s.id;
              return (
                <button
                  key={s.id}
                  ref={(el) => { segRefs.current[idx] = el; }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className="wa-seg-btn"
                  onClick={() => setSource(s.id)}
                  onKeyDown={(e) => onSegmentKeyDown(e, idx)}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showWhatsAppSubfilters ? (
        <div className="wa-chips" role="group" aria-label="Filter chats">
          {FILTERS.map(([id, label]) => <button key={id} type="button" className="wa-chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
          {filterExtra}
        </div>
      ) : floqUnreadCount > 0 && onMarkAllFloqRead ? (
        <div className="wa-floq-bar">
          <span className="wa-floq-bar-count">{floqUnreadCount} unread</span>
          <button type="button" className="wa-markall-btn" onClick={onMarkAllFloqRead}>
            <IconChecks width={14} height={14} />
            Mark all read
          </button>
        </div>
      ) : null}

      {!showArchived && archivedCount > 0 && !query.trim() && (source === "whatsapp" || source === "all") && filter === "all" && (
        <button type="button" className="wa-archived" onClick={() => onArchived(true)}><IconArchive /><span>Archived</span><b>{archivedCount}</b></button>
      )}
      {error && chats === null && (!floqSupported || source === "whatsapp") ? (
        <div className="wa-center"><IconAlert width={28} height={28} /><strong>Could not load chats</strong><p>{error}</p><Button type="button" variant="outline" size="sm" className="wa-btn" onClick={onRefresh}>Try again</Button></div>
      ) : waiting ? (
        <ChatListSkeleton />
      ) : query.trim() ? (
        renderSearchResults()
      ) : !hasAnyBase ? (
        <div className="wa-center"><strong>{showArchived ? "No archived chats" : "No messages yet"}</strong><p>{showArchived ? "Chats you archive are kept here." : floqSupported ? "WhatsApp conversations and Floq updates show up here as they arrive." : "New WhatsApp messages show up here as they arrive."}</p></div>
      ) : rows.length === 0 ? (
        <p className="wa-quiet">{emptyFilteredMessage}</p>
      ) : (
        <div className="wa-scroll">
          <ul
            className="wa-list"
            role="list"
            onContextMenu={hasMenu ? onListContextMenu : undefined}
            onPointerDown={hasMenu ? onListPointerDown : undefined}
            onPointerMove={hasMenu ? onListPointerMove : undefined}
            onPointerUp={hasMenu ? cancelTouch : undefined}
            onPointerCancel={hasMenu ? cancelTouch : undefined}
          >
            {rows.map((r) => renderInboxRow(r))}
          </ul>
        </div>
      )}
      {hasMenu && <ChatRowMenu target={activeTarget} menuSeq={menuSeq.current} onClose={closeMenu} onInfo={rowMenuActions?.onInfo} onGone={rowMenuActions?.onGone} />}
      {overlay && <div className="wa-overlay">{overlay}</div>}
    </section>
  );
}
