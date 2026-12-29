import { useEffect, useMemo, useRef, useState } from "react";
import { IconArrowLeft, IconBox, IconLayoutSidebarRight, IconMessage, IconPlus, IconTerminal2, IconUsersGroup, IconX } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import ArtifactsTab from "@/components/agents/right-sidebar/artifacts-tab";
import { ChangesPanel } from "@/components/agents/changes-panel";
import { AgentChat } from "@/components/inbox/agent-chat";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageTitle } from "@/components/window/page-title";
import { agentName, NEW_BOT, recruitedBy } from "@/lib/bots";
import { editBot, showConversation, useBots } from "@/lib/bots-store";
import { cameFromGroup, projectAgents, setChatAgent, useProjectChat } from "@/lib/project-chat";
import { useRuntime } from "@/lib/runtime/store";
import type { GroupMember } from "@/lib/runtime/types";
import { useTitlebarEnd } from "@/lib/titlebar-end";
import { GroupChat, MemberFace, useProjectGroup } from "./project-group";
import "@/components/bots/bots.css";
import "./project-group.css";

const ROOMY = 900;
type Side = "people" | "work";
/** The section of the work panel the user looked at last, kept while the app is open. */
let lastSection = "changes";
const STATE: Record<string, string> = { running: "Ready", starting: "Starting", sleeping: "Asleep, wakes when named", failed: "Stopped" };

/** A project as a group chat with everyone who works on it. A member's own chat leads back to the group. */
export default function ProjectChatPage() {
  const { client, chatProjectId, projects, sessions, loaded, info, activateSession, selectProject, setNewAgentOpen, navigate } = useRuntime();
  const { agents: chosen } = useProjectChat();
  const { bots } = useBots();
  const [side, setSide] = useState<Side | null>(null);
  const [section, setSection] = useState(lastSection);
  const [roomy, setRoomy] = useState(true);
  const page = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const toggles = { people: useRef<HTMLButtonElement>(null), work: useRef<HTMLButtonElement>(null) };
  const grouped = !!info?.server.capabilities?.includes("project-group");
  const { group, error, reload } = useProjectGroup(grouped ? chatProjectId : null);
  const project = projects.find((p) => p.id === chatProjectId);
  const title = project?.displayName?.trim() || project?.name || "Project";
  const agents = projectAgents(chatProjectId ?? "", sessions);
  const main = agents.find((s) => !s.parentSessionId) ?? agents[0];
  // A runtime without groups shows one agent at a time, as before.
  const own = agents.find((s) => s.id === chosen[chatProjectId ?? ""]) ?? (grouped || !info ? undefined : main);
  const changesOf = own ?? main;
  const artifactsOf = useMemo(() => (chatProjectId ? { projectId: chatProjectId } : null), [chatProjectId]);
  const shown = side === "work" ? !!artifactsOf : side === "people";
  useTitlebarEnd(panel, shown);
  useEffect(() => {
    if (!page.current) return;
    const watch = new ResizeObserver(([entry]) => setRoomy(entry!.contentRect.width >= ROOMY));
    watch.observe(page.current);
    return () => watch.disconnect();
  }, []);
  const visit = (botId: string, sessionId?: string) => {
    if (sessionId) showConversation(botId, sessionId);
    editBot(null);
    if (chatProjectId) cameFromGroup({ botId, projectId: chatProjectId });
    navigate("bot", botId);
  };
  /** A bot has its own page and place in the sidebar. An agent without one is shown here, over the group. */
  const open = (sessionId: string | null) => {
    const botId = sessions.find((s) => s.id === sessionId)?.botId ?? group?.members.find((m) => m.sessionId === sessionId)?.botId;
    if (sessionId && botId && bots.some((b) => b.id === botId)) visit(botId, sessionId);
    else if (chatProjectId) setChatAgent(chatProjectId, sessionId);
  };
  const newAgent = () => { if (project) { selectProject(project.id); setNewAgentOpen(true); } };
  const close = () => { if (side) toggles[side].current?.focus(); setSide(null); };
  const toggle = (next: Side) => setSide(side === next ? null : next);
  const people: GroupMember[] = group?.members ?? agents.map((s) => ({ id: s.id, name: agentName(s, bots), botId: s.botId ?? null, sessionId: s.id, provider: s.provider }));
  const doing = (m: GroupMember) => {
    const s = sessions.find((x) => x.id === m.sessionId);
    return !s ? "Joins when named" : s.activity === "waiting-for-input" ? "Waiting for you" : s.activity === "working" ? "Working" : STATE[s.state] ?? "Stopped";
  };

  return (
    <div ref={page} className="bot-page">
      <PageTitle icon={own ? <AgentAvatar session={own} size={24} badge={false} className="block" /> : <IconBox aria-hidden="true" />} title={own ? agentName(own, bots) : title} detail={own ? `In ${title}` : undefined}>
        {own && grouped && <Button type="button" variant="ghost" size="sm" onClick={() => open(null)}><IconArrowLeft aria-hidden="true" />Group</Button>}
        {own && <Button type="button" variant="ghost" size="icon-sm" aria-label="Open terminal" title="Open terminal" onClick={() => activateSession(own)}><IconTerminal2 aria-hidden="true" /></Button>}
        {people.length > 0 && (
          <Button ref={toggles.people} type="button" variant="ghost" size="sm" className="gap-2" aria-label={`People: ${people.length}`} title={side === "people" ? "Hide people" : "Show people"} aria-expanded={side === "people"} onClick={() => toggle("people")}>
            <span className="group-faces" aria-hidden="true">{people.slice(0, 3).map((m) => <MemberFace key={m.id} member={m} size={20} />)}</span>{people.length}
          </Button>
        )}
        {artifactsOf && <Button ref={toggles.work} type="button" variant="ghost" size="icon-sm" aria-label="Changes and artifacts" title={side === "work" ? "Hide changes and artifacts" : "Show changes and artifacts"} aria-expanded={side === "work"} onClick={() => toggle("work")}><IconLayoutSidebarRight aria-hidden="true" /></Button>}
      </PageTitle>
      <div className="bot-page-main">
        {own ? <AgentChat key={own.id} sessionId={own.id} hideHeader name={agentName(own, bots)} />
          : group ? <GroupChat key={group.id} group={group} onOpen={open} onNewBot={() => navigate("bot", NEW_BOT)} />
          : error ? <Empty className="absolute inset-0"><EmptyHeader><EmptyMedia variant="icon"><IconUsersGroup /></EmptyMedia><EmptyTitle>Could not open the group</EmptyTitle><EmptyDescription>{error}</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="secondary" onClick={reload}>Try again</Button></EmptyContent></Empty>
          : info && !grouped && loaded ? <Empty className="absolute inset-0"><EmptyHeader><EmptyMedia variant="icon"><IconMessage /></EmptyMedia><EmptyTitle>No agents here yet</EmptyTitle><EmptyDescription>Start one to talk about this project.</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" onClick={newAgent}><IconPlus aria-hidden="true" />New agent</Button></EmptyContent></Empty>
          : <div role="status" aria-label="Loading the group" className="mx-auto w-full max-w-[700px] space-y-6 px-6 py-8"><Skeleton rows={2} className="h-12 w-3/5" /><Skeleton rows={1} className="ml-auto h-8 w-2/5" /></div>}
      </div>
      {shown && (
        <aside ref={panel} aria-label={side === "work" ? "Changes and artifacts" : "People"} className="bot-panel" data-over={!roomy} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) close(); }}>
          {side === "work" ? (
            <Tabs value={section} onValueChange={(value) => { lastSection = value; setSection(value); }} className="min-h-0 flex-1 gap-0">
              <div className="flex shrink-0 items-center gap-2 p-4">
                <TabsList className="h-9! w-full flex-1"><TabsTrigger value="changes" className="text-xs">Changes</TabsTrigger><TabsTrigger value="artifacts" className="text-xs">Artifacts</TabsTrigger></TabsList>
                {!roomy && <Button type="button" variant="ghost" size="icon" aria-label="Close the panel" onClick={close}><IconX aria-hidden="true" /></Button>}
              </div>
              <TabsContent value="changes" className="relative flex min-h-0 flex-col overflow-hidden">
                {changesOf ? <ChangesPanel key={changesOf.id} sessionId={changesOf.id} /> : <p className="px-4 text-[13px] text-muted-foreground">Changed files show here once someone starts working.</p>}
              </TabsContent>
              <TabsContent value="artifacts" className="min-h-0 overflow-hidden">
                {client && artifactsOf && <ArtifactsTab client={client} target={artifactsOf} active={section === "artifacts"} />}
              </TabsContent>
            </Tabs>
          ) : (<>
            <header className="flex shrink-0 items-center gap-2 py-3 pr-3 pl-4"><h2 className="flex-1 text-sm font-semibold">People</h2><Button type="button" variant="ghost" size="icon-sm" aria-label="Close the list" onClick={close}><IconX aria-hidden="true" /></Button></header>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              <ul>
                {people.map((m) => (
                  <li key={m.id}>
                    <button type="button" className="group-person" aria-current={own && own.id === m.sessionId ? "true" : undefined} title={m.sessionId ? `Open the chat with ${m.name}` : `Open ${m.name}`} onClick={() => (m.sessionId ? open(m.sessionId) : m.botId && visit(m.botId))}>
                      <MemberFace member={m} size={34} badge /><span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">{m.name}</span><span className="block truncate text-xs text-muted-foreground">{[doing(m), recruitedBy(bots.find((b) => b.id === m.botId), bots)].filter(Boolean).join(" · ")}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex gap-2 px-2"><Button type="button" variant="secondary" className="flex-1" onClick={() => navigate("bot", NEW_BOT)}><IconPlus aria-hidden="true" />New bot</Button><Button type="button" variant="secondary" className="flex-1" onClick={newAgent}><IconPlus aria-hidden="true" />New agent</Button></div>
            </div>
          </>)}
        </aside>
      )}
    </div>
  );
}
