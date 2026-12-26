import { botConversations } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { projectAgents, setChatAgent, setProjectView, type ProjectView } from "@/lib/project-chat";
import { useRightSidebar } from "@/lib/right-sidebar";
import { useRuntime } from "@/lib/runtime/store";

const LABEL: Record<ProjectView, string> = { chat: "Chat", canvas: "Canvas" };

/** Chat or canvas: the same project and the same agent, looked at in two ways. */
export function ViewSwitch() {
    const { view, sessions, projects, selectedId, activeProjectId, canvasProjectId, chatProjectId, botViewId, navigate, openCanvas, focusOnCanvas } = useRuntime();
    const { canvasSessionId } = useRightSidebar();
    const { bots, open } = useBots();
    const bot = view === "bot" ? bots.find((b) => b.id === botViewId) : undefined;
    const talk = bot && (open[bot.id] === null ? undefined : sessions.find((s) => s.id === open[bot.id]) ?? botConversations(bot.id, sessions)[0]);
    const inside = view === "canvas" || view === "chat" || view === "session" || view === "terminal" || !!bot;
    const projectId = bot ? talk?.projectId ?? bot.projectId : canvasProjectId ?? chatProjectId ?? activeProjectId;
    if (!inside || !projectId || !projects.some((p) => p.id === projectId)) return null;
    const current: ProjectView | null = view === "canvas" ? "canvas" : view === "chat" || bot ? "chat" : null;

    function show(next: ProjectView) {
        if (next === current || !projectId) return;
        setProjectView(next);
        const agents = projectAgents(projectId, sessions);
        if (next === "chat") {
            const agent = agents.find((s) => s.id === (view === "canvas" ? canvasSessionId : selectedId));
            if (agent) setChatAgent(projectId, agent.id);
            navigate("chat", projectId);
        } else if (talk?.projectId) focusOnCanvas(talk);
        else openCanvas(projectId);
    }

    return (
        <div role="group" aria-label="View of the project" className="view-switch">
            {(["chat", "canvas"] as const).map((value) => <button key={value} type="button" aria-pressed={current === value} onClick={() => show(value)}>{LABEL[value]}</button>)}
        </div>
    );
}
