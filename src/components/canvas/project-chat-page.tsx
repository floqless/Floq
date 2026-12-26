import { useEffect, useRef, useState } from "react";
import { IconBox, IconChevronDown, IconGitCompare, IconMessage, IconPlus, IconTerminal2, IconX } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ChangesPanel } from "@/components/agents/changes-panel";
import { AgentChat } from "@/components/inbox/agent-chat";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { PageTitle } from "@/components/window/page-title";
import { agentName } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { projectAgents, setChatAgent, useProjectChat } from "@/lib/project-chat";
import { useRuntime } from "@/lib/runtime/store";
import { useTitlebarEnd } from "@/lib/titlebar-end";
import "@/components/bots/bots.css";

const ROOMY = 900;

/** A project as a conversation: one of its agents at a time, chosen in the title bar. The switch beside it goes to the canvas. */
export default function ProjectChatPage() {
  const { chatProjectId, projects, sessions, loaded, activateSession, selectProject, setNewAgentOpen } = useRuntime();
  const { agents: chosen } = useProjectChat();
  const { bots } = useBots();
  const [changes, setChanges] = useState(false);
  const [roomy, setRoomy] = useState(true);
  const page = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const project = projects.find((p) => p.id === chatProjectId);
  const agents = projectAgents(chatProjectId ?? "", sessions);
  const current = agents.find((s) => s.id === chosen[chatProjectId ?? ""]) ?? agents.find((s) => !s.parentSessionId) ?? agents[0];
  const shown = changes && !!current;
  useTitlebarEnd(panel, shown);
  useEffect(() => {
    if (!page.current) return;
    const watch = new ResizeObserver(([entry]) => setRoomy(entry!.contentRect.width >= ROOMY));
    watch.observe(page.current);
    return () => watch.disconnect();
  }, []);
  // The agent on screen stays, also when another one becomes the latest.
  const currentId = current?.id;
  useEffect(() => { if (chatProjectId && currentId) setChatAgent(chatProjectId, currentId); }, [chatProjectId, currentId]);
  const newAgent = () => { if (project) { selectProject(project.id); setNewAgentOpen(true); } };
  const close = () => { setChanges(false); toggle.current?.focus(); };

  return (
    <div ref={page} className="bot-page">
      <PageTitle icon={<IconBox aria-hidden="true" />} title={project?.displayName?.trim() || project?.name || "Project"}
        detail={current && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="sm" className="max-w-64 gap-1.5 text-foreground" aria-label={`Agent: ${agentName(current, bots)}. Choose another`}><AgentAvatar session={current} size={20} badge={false} className="[&_svg]:block [&_svg]:size-full!" /><span className="truncate">{agentName(current, bots)}</span><IconChevronDown aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuRadioGroup value={current.id} onValueChange={(id) => setChatAgent(project!.id, id)}>
                {agents.map((s) => {
                  const name = agentName(s, bots);
                  return <DropdownMenuRadioItem key={s.id} value={s.id} className="gap-2"><AgentAvatar session={s} size={20} badge={false} /><span className="min-w-0 flex-1 truncate">{name}{name !== s.title && <span className="text-muted-foreground"> · {s.title}</span>}</span></DropdownMenuRadioItem>;
                })}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={newAgent}><IconPlus aria-hidden="true" />New agent</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}>
        {current && <Button type="button" variant="ghost" size="icon-sm" aria-label="Open terminal" title="Open terminal" onClick={() => activateSession(current)}><IconTerminal2 aria-hidden="true" /></Button>}
        {current && <Button ref={toggle} type="button" variant="ghost" size="icon-sm" aria-label="Changes" title={shown ? "Hide changes" : "Show changes"} aria-expanded={shown} onClick={() => setChanges(!shown)}><IconGitCompare aria-hidden="true" /></Button>}
      </PageTitle>
      <div className="bot-page-main">
        {current ? <AgentChat key={current.id} sessionId={current.id} hideHeader name={agentName(current, bots)} />
          : loaded && <Empty className="absolute inset-0"><EmptyHeader><EmptyMedia variant="icon"><IconMessage /></EmptyMedia><EmptyTitle>No agents here yet</EmptyTitle><EmptyDescription>Start one to talk about this project.</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" onClick={newAgent}><IconPlus aria-hidden="true" />New agent</Button></EmptyContent></Empty>}
      </div>
      {shown && (
        <aside ref={panel} aria-label="Changes" className="bot-panel" data-over={!roomy} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) close(); }}>
          <header className="flex shrink-0 items-center gap-2 py-3 pr-3 pl-4"><h2 className="flex-1 text-sm font-semibold">Changes</h2><Button type="button" variant="ghost" size="icon-sm" aria-label="Close the changes" onClick={close}><IconX aria-hidden="true" /></Button></header>
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden"><ChangesPanel key={current.id} sessionId={current.id} /></div>
        </aside>
      )}
    </div>
  );
}
