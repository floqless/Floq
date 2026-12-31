import { type ComponentType } from "react";
import { IconBox, IconBrain, IconPackage, IconDots, IconHome, IconInbox, IconLock, IconSettings, IconShieldLock, IconSparkles, IconTerminal2 } from "@/components/icons";
import IconBrandFloq from "@/components/ui/brand/IconBrandFloq";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NotificationBell } from "@/components/notifications/notification-center";
import UserCard from "@/components/sidebar/user-card";
import { useInboxBadge } from "@/lib/inbox-store";
import { useRuntime, type View } from "@/lib/runtime/store";
import { useWaitingRequests } from "@/lib/use-waiting-requests";
import { setChatAgent, useProjectChat } from "@/lib/project-chat";
import { usePlugins } from "@/plugins/host";
import { resolvePluginIcon } from "@/plugins/icons";

type RailIcon = ComponentType<{ className?: string; stroke?: number }>;
type NavItem = { view: View; label: string; icon: RailIcon };
/** Opened daily. Projects sits between Home and the rest because it needs a project to open. */
const MAIN: NavItem[] = [
    { view: "home", label: "Home", icon: IconHome },
    { view: "inbox", label: "Inbox", icon: IconInbox },
    { view: "permissions", label: "Permissions", icon: IconShieldLock },
];
const TOOLS: NavItem[] = [
    { view: "artifacts", label: "Artifacts", icon: IconPackage },
    { view: "memories", label: "Memories", icon: IconBrain },
    { view: "skills", label: "Skills & MCP", icon: IconSparkles },
    { view: "secrets", label: "Secrets", icon: IconLock },
    { view: "terminal", label: "Terminal", icon: IconTerminal2 },
];
/** The rail never grows: plugin pages past this many go in the More menu. */
const MAX_PLUGINS = 2;

function RailButton({ label, icon: Icon, active, count = 0, what, pluginId, onClick }: { label: string; icon: RailIcon; active?: boolean; count?: number; what?: string; pluginId?: string; onClick: () => void }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button type="button" className="app-rail-item" aria-current={active ? "page" : undefined} data-plugin-nav={pluginId} onClick={onClick}>
                    <Icon stroke={1.6} />
                    {count > 0 && <span aria-hidden="true" className="app-rail-mark" />}
                    <span className="sr-only">{label}{count > 0 && `, ${count} ${what}`}</span>
                </button>
            </TooltipTrigger>
            <TooltipContent side="right">{label}{count > 0 && `, ${count} ${what}`}</TooltipContent>
        </Tooltip>
    );
}

/** Pages of the app as icons on the left edge. It stays when the side panel is hidden, so every page is always one click away. */
export default function AppRail() {
    const { view: page, settingsOpen, navigate, pluginViewId, projects, activeProjectId, canvasProjectId, chatProjectId, selectProject, openCanvas, openSettings, user } = useRuntime();
    const pluginViews = usePlugins().views.map((item) => ({ ...item, id: `${item.pluginId}/${item.viewId}`, icon: resolvePluginIcon(item.icon) as RailIcon }));
    // Settings covers the page, so while it is open it is the current one.
    const view = settingsOpen ? null : page;
    const { view: projectView } = useProjectChat();
    const unread = useInboxBadge();
    const waiting = useWaitingRequests().requests.length;
    const project = projects.find((p) => p.id === (canvasProjectId ?? chatProjectId ?? activeProjectId)) ?? projects[0];
    const shown = pluginViews.length <= MAX_PLUGINS ? pluginViews : pluginViews.slice(0, MAX_PLUGINS - 1);
    const rest = pluginViews.slice(shown.length);
    const isOpen = (id: string) => view === "plugin" && pluginViewId === id;
    const item = ({ view: target, label, icon }: NavItem) => (
        <RailButton key={target} label={label} icon={icon} active={view === target || (target === "terminal" && view === "session")} onClick={() => navigate(target)}
            count={target === "inbox" ? unread : target === "permissions" ? waiting : 0} what={target === "inbox" ? "unread" : waiting === 1 ? "request waiting" : "requests waiting"} />
    );
    if (!user) return null;
    return (
        <nav aria-label="Pages" className="app-rail">
            <span className="app-rail-logo" data-tauri-drag-region><IconBrandFloq size={20} /></span>
            <div className="app-rail-group">
                {MAIN.map(item)}
                {project && <RailButton label="Projects" icon={IconBox} active={view === "canvas" || view === "chat"} onClick={() => { if (projectView === "chat") { selectProject(project.id); setChatAgent(project.id, null); navigate("chat", project.id); } else openCanvas(project.id); }} />}
                {TOOLS.map(item)}
                {shown.map((p) => <RailButton key={p.id} label={p.label} icon={p.icon} pluginId={p.id} active={isOpen(p.id)} onClick={() => navigate("plugin", p.id)} />)}
                {rest.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button type="button" className="app-rail-item" aria-label="More pages" title="More pages" data-current={rest.some((p) => isOpen(p.id)) ? "" : undefined}><IconDots stroke={1.6} /></button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="end" className="min-w-48">
                            {rest.map((p) => <DropdownMenuItem key={p.id} data-plugin-nav={p.id} aria-current={isOpen(p.id) ? "page" : undefined} onSelect={() => navigate("plugin", p.id)}><p.icon stroke={1.6} />{p.label}</DropdownMenuItem>)}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
            <div className="app-rail-group mt-auto">
                <NotificationBell side="right" className="app-rail-item" />
                <RailButton label="Settings" icon={IconSettings} active={settingsOpen} onClick={() => openSettings()} />
                <UserCard compact />
            </div>
        </nav>
    );
}
