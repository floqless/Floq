import { useId, useMemo, useState } from "react";
import { IconPlus } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { BotAvatar } from "@/components/bots/bot-avatar";
import { useAsks } from "@/components/bots/use-asks";
import { SectionBody, SectionToggle } from "@/components/sidebar/sidebar-section";
import { Button } from "@/components/ui/button";
import { SidebarGroup, SidebarMenu, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { botRows, lastActivity, NEW_BOT, recruitedBy, statusLine, waitsForUser, type BotRow } from "@/lib/bots";
import { editBot, reloadBots, showConversation, useBots } from "@/lib/bots-store";
import { cameFromGroup } from "@/lib/project-chat";
import { useRuntime } from "@/lib/runtime/store";
import { sidebarAgents, type SidebarAgent, type SidebarAgentState } from "@/lib/sidebar-agents";
import "@/components/bots/bots.css";

const SHOWN = 5;
const STATE: Record<SidebarAgentState, string> = { request: "Waiting for your OK", question: "Asks a question", failed: "Stopped with an error", working: "Working", idle: "Ready", starting: "Starting", sleeping: "Asleep" };

const Waiting = () => <><span className="bot-dot" aria-hidden="true" /><span className="sr-only">, waiting for you</span></>;

function BotListRow({ row, current, recruited, onOpen }: { row: BotRow; current: boolean; /** Who brought it in. */ recruited?: string; onOpen: () => void }) {
  const line = recruited && (row.state === "ready" || row.state === "dismissed") ? recruited : statusLine(row);
  return (
    <SidebarMenuItem>
      <button type="button" className="bot-list-row" data-state={row.state} aria-current={current ? "page" : undefined} onClick={onOpen}>
        <BotAvatar bot={row.bot} size={30} badge={false} />
        <span className="min-w-0 flex-1"><span className="bot-list-name">{row.bot.name}</span><span className="bot-list-line" title={line}>{line}</span></span>
        {waitsForUser(row.state) && <Waiting />}
      </button>
    </SidebarMenuItem>
  );
}

function AgentRow({ row: { session, state }, project, onOpen }: { row: SidebarAgent; project: string | null; onOpen: () => void }) {
  return (
    <SidebarMenuItem>
      <button type="button" className="bot-list-row" data-state={state} onClick={onOpen} title={session.title}>
        <AgentAvatar session={session} size={30} />
        <span className="min-w-0 flex-1"><span className="bot-list-name">{session.title}</span><span className="bot-list-line">{state === "idle" && project ? project : STATE[state]}</span></span>
        {waitsForUser(state) && <Waiting />}
      </button>
    </SidebarMenuItem>
  );
}

/** Recruited agents whose task is over: out of the way, their chats one click further. The one on screen keeps the list open. */
function DismissedAgents({ rows, viewing, line, onOpen }: { rows: BotRow[]; viewing: string | null; line: (row: BotRow) => string | undefined; onOpen: (row: BotRow) => void }) {
  const id = useId();
  const [choice, setChoice] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const at = rows.findIndex((r) => r.bot.id === viewing);
  const open = choice ?? at >= 0;
  const shown = all ? rows : rows.slice(0, Math.max(SHOWN, at + 1));
  return (
    <SidebarGroup>
      <h2 className="flex h-7 min-w-0 items-center"><SectionToggle label="Dismissed" open={open} count={rows.length} aria-label={`Dismissed agents: ${rows.length}`} aria-controls={id} onClick={() => setChoice(!open)} /></h2>
      <SectionBody id={id} open={open}>
        <SidebarMenu className="gap-0.5 pt-0.5">{shown.map((row) => <BotListRow key={row.bot.id} row={row} recruited={line(row)} current={viewing === row.bot.id} onOpen={() => onOpen(row)} />)}</SidebarMenu>
        {(all || rows.length > shown.length) && <button type="button" className="sidebar-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${rows.length - shown.length} more`}</button>}
      </SectionBody>
    </SidebarGroup>
  );
}

/** The bots of the side panel with the button for a new one, then the agents that belong to no bot. Older runtimes have no bots: only agents then. */
export default function AgentList() {
  const { sessions, archivedSessions, projects, focusOnCanvas, setNewAgentOpen, userPreferences, updateUserPreferences, view, botViewId, navigate } = useRuntime();
  const { bots, supported, loaded, error } = useBots();
  const { requests, questions, waiting, review } = useAsks();
  const { setOpenMobile } = useSidebar();
  const [all, setAll] = useState(false);
  const id = useId();
  const open = userPreferences.agentsNavOpen;
  const rows = useMemo(() => botRows(bots, sessions, { requests, questions }, archivedSessions), [bots, sessions, archivedSessions, requests, questions]);
  const others = useMemo(() => {
    const known = new Set(bots.map((b) => b.id));
    const list = sidebarAgents(sessions.filter((s) => !s.botId || !known.has(s.botId)), { requests, questions });
    return [...list.waiting, ...list.agents];
  }, [bots, sessions, requests, questions]);
  const own = rows.filter((r) => !r.bot.recruitedBy);
  const recruits = rows.filter((r) => r.bot.recruitedBy && r.state !== "dismissed");
  const dismissed = rows.filter((r) => r.state === "dismissed").sort((a, b) => lastActivity(b.focus!) - lastActivity(a.focus!));
  const viewing = view === "bot" ? botViewId : null;
  const withBots = supported === true || bots.length > 0;

  function openBot(row: BotRow) {
    setOpenMobile(false);
    // A bot that waits opens where it waits. Otherwise its page keeps the chat it had.
    if (row.focus && waitsForUser(row.state)) showConversation(row.bot.id, row.focus.id);
    editBot(null);
    cameFromGroup(null);
    navigate("bot", row.bot.id);
    // A port request has no card in the chat: its own window answers it.
    const port = waiting.find((r) => r.kind === "port" && r.sessionId === row.focus?.id);
    if (port) review(port);
  }
  function openAgent({ session, state }: SidebarAgent) {
    setOpenMobile(false);
    const request = state === "request" ? waiting.find((r) => r.sessionId === session.id) : undefined;
    if (request) review(request);
    else focusOnCanvas(session, state === "question" ? { dialog: true } : undefined);
  }
  const shown = all ? others : others.slice(0, Math.max(SHOWN, others.filter((r) => waitsForUser(r.state)).length));

  return (
    <>
      <div className="px-2 pt-1 pb-1.5">
        <Button type="button" variant="secondary" className="w-full justify-start" onClick={() => { setOpenMobile(false); if (withBots) navigate("bot", NEW_BOT); else setNewAgentOpen(true); }}><IconPlus aria-hidden="true" />{withBots ? "New bot" : "New agent"}</Button>
      </div>
      {withBots && (
        <SidebarGroup>
          <h2 className="bot-list-label">Bots</h2>
          {own.length > 0 ? <SidebarMenu className="gap-0.5">{own.map((row) => <BotListRow key={row.bot.id} row={row} current={view === "bot" && botViewId === row.bot.id} onOpen={() => openBot(row)} />)}</SidebarMenu>
            : loaded ? <p className="px-2.5 py-1 text-xs leading-relaxed text-muted-foreground">No bots yet. A bot is a teammate with its own name, job and chats.</p>
            : error ? <p role="alert" className="flex flex-wrap items-center gap-2 px-2.5 py-1 text-xs text-muted-foreground">Could not load your bots.<Button type="button" variant="secondary" size="xs" onClick={reloadBots}>Try again</Button></p>
            : <div role="status" aria-label="Loading bots" className="space-y-2.5 px-2.5 py-1.5">{[0, 1, 2].map((n) => <Skeleton key={n} rows={1} className="h-8" />)}</div>}
        </SidebarGroup>
      )}
      {recruits.length > 0 && (
        <SidebarGroup>
          <h2 className="bot-list-label" title="Brought in by a bot for a task">Recruited agents</h2>
          <SidebarMenu className="gap-0.5">{recruits.map((row) => <BotListRow key={row.bot.id} row={row} recruited={recruitedBy(row.bot, bots)} current={view === "bot" && botViewId === row.bot.id} onOpen={() => openBot(row)} />)}</SidebarMenu>
        </SidebarGroup>
      )}
      {dismissed.length > 0 && <DismissedAgents rows={dismissed} viewing={viewing} line={(row) => recruitedBy(row.bot, bots)} onOpen={openBot} />}
      {others.length > 0 && (
        <SidebarGroup>
          <h2 className="flex h-7 min-w-0 items-center"><SectionToggle label={withBots ? "Other agents" : "Agents"} open={open} count={others.length} aria-controls={id} onClick={() => updateUserPreferences({ agentsNavOpen: !open })} /></h2>
          <SectionBody id={id} open={open}>
            <SidebarMenu className="gap-0.5 pt-0.5">{shown.map((row) => { const project = projects.find((p) => p.id === row.session.projectId); return <AgentRow key={row.session.id} row={row} project={project ? project.displayName?.trim() || project.name : null} onOpen={() => openAgent(row)} />; })}</SidebarMenu>
            {(all || others.length > shown.length) && <button type="button" className="sidebar-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${others.length - shown.length} more`}</button>}
          </SectionBody>
        </SidebarGroup>
      )}
    </>
  );
}
