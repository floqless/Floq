import { useId } from "react";
import { cn } from "cn";
import { IconChevronRight, IconHome, IconLock, IconSearch, IconShieldLock, IconSparkles, IconTerminal2 } from "@tabler/icons-react";
import { Kbd } from "@/components/ui/kbd";
import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupContent,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    useSidebar,
} from "@/components/ui/sidebar";
import CommandPalette from "@/components/sidebar/command-palette";
import ProjectList from "@/components/sidebar/project-list";
import OrgSwitcher from "@/components/sidebar/org-switcher";
import UserCard from "@/components/sidebar/user-card";
import { useRuntime, type View } from "@/lib/runtime/store";
import { usePlugins } from "@/plugins/host";
import { resolvePluginIcon } from "@/plugins/icons";
import { useInboxBadge } from "@/lib/inbox-store";
import { useWaitingRequests } from "@/lib/use-waiting-requests";

type NavItem = { view: View; label: string; icon: typeof IconHome };
/** Opened daily, above the projects. Inbox (a plugin view) comes first when it is there. */
const MAIN: NavItem[] = [
    { view: "home", label: "Home", icon: IconHome },
    { view: "permissions", label: "Permissions", icon: IconShieldLock },
];
/** Opened on purpose, at the bottom. The other plugin views follow in plugin-name order. */
const TOOLS: NavItem[] = [
    { view: "skills", label: "Skills & MCP", icon: IconSparkles },
    { view: "secrets", label: "Secrets", icon: IconLock },
    { view: "terminal", label: "Terminal", icon: IconTerminal2 },
];

/** Number at the end of a row; `what` says it in words. */
function Count({ n, what }: { n: number; what: string }) {
    if (n <= 0) return null;
    return <><span aria-hidden="true" className="ml-auto text-[11px] tabular-nums text-muted-foreground">{n > 99 ? "99+" : n}</span><span className="sr-only">, {n} {what}</span></>;
}

export function AppSidebar() {
    const { view, navigate, setSearchOpen, pluginViewId, userPreferences, updateUserPreferences } = useRuntime();
    const toolsId = useId();
    const toolsOpen = userPreferences.toolsNavOpen;
    const pluginViews = usePlugins().views;
    const { setOpenMobile } = useSidebar();
    const inboxUnread = useInboxBadge();
    const waiting = useWaitingRequests().requests.length;
    const inboxView = pluginViews.find((item) => item.label === "Inbox");
    const otherPluginViews = pluginViews.filter((item) => item !== inboxView);
    const renderPluginItem = (item: (typeof pluginViews)[number]) => {
        const id = `${item.pluginId}/${item.viewId}`;
        const active = view === "plugin" && pluginViewId === id;
        const Icon = resolvePluginIcon(item.icon);
        return (
            <SidebarMenuItem key={id}>
                <SidebarMenuButton
                    tooltip={item.label}
                    isActive={active}
                    aria-current={active ? "page" : undefined}
                    data-plugin-nav={id}
                    className="h-8 text-[13px]"
                    onClick={() => { navigate("plugin", id); setOpenMobile(false); }}
                >
                    <Icon stroke={1.5} />
                    <span>{item.label}</span>
                    {item === inboxView && <Count n={inboxUnread} what="unread" />}
                </SidebarMenuButton>
            </SidebarMenuItem>
        );
    };
    const renderItem = (item: NavItem) => (
        <SidebarMenuItem key={item.view}>
            <SidebarMenuButton
                tooltip={item.label}
                isActive={view === item.view}
                aria-current={view === item.view ? "page" : undefined}
                className="h-8 text-[13px]"
                onClick={() => { navigate(item.view); setOpenMobile(false); }}
            >
                <item.icon stroke={1.5} />
                <span>{item.label}</span>
                {item.view === "permissions" && <Count n={waiting} what={waiting === 1 ? "request waiting" : "requests waiting"} />}
            </SidebarMenuButton>
        </SidebarMenuItem>
    );

    return (
        <>
            <Sidebar
                aria-label="Workspace navigation"
                collapsible="offcanvas"
                className="border-r-0"
            >
                <SidebarHeader>
                    <OrgSwitcher />
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <div className="floq-surface sidebar-search min-w-0 rounded-[8px]">
                                <SidebarMenuButton
                                    tooltip="Search"
                                    className="h-8 rounded-[inherit] border-0 bg-transparent text-[13px] text-muted-foreground shadow-none hover:bg-transparent"
                                    onClick={() => { setOpenMobile(false); setSearchOpen(true); }}
                                >
                                    <IconSearch stroke={1.5} />
                                    <span>Search</span>
                                    <Kbd className="ml-auto group-data-[collapsible=icon]:hidden">Ctrl K</Kbd>
                                </SidebarMenuButton>
                            </div>
                        </SidebarMenuItem>
                    </SidebarMenu>
                </SidebarHeader>
                <nav aria-label="Main" className="shrink-0 px-2 pt-0.5">
                    <SidebarGroup>
                        <SidebarGroupContent>
                            <SidebarMenu className="sidebar-nav gap-0.5">
                                {inboxView && renderPluginItem(inboxView)}
                                {MAIN.map(renderItem)}
                            </SidebarMenu>
                        </SidebarGroupContent>
                    </SidebarGroup>
                </nav>
                {/* Tools keep their place while projects scroll. The project list keeps at least 160 px: when Tools need more than the rest, this whole part scrolls, so every entry can be reached. In a low window both always scroll together. */}
                <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
                    <SidebarContent className="min-h-40 [@media(max-height:640px)]:flex-none [@media(max-height:640px)]:overflow-visible">
                        <ProjectList />
                    </SidebarContent>
                    <nav aria-label="Tools" className="shrink-0 border-t border-sidebar-border px-2 py-1.5">
                        <h2>
                            <button
                                type="button"
                                aria-expanded={toolsOpen}
                                aria-controls={toolsId}
                                onClick={() => updateUserPreferences({ toolsNavOpen: !toolsOpen })}
                                className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                            >
                                <span>Tools</span>
                                <IconChevronRight aria-hidden stroke={1.5} className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", toolsOpen && "rotate-90")} />
                            </button>
                        </h2>
                        <div id={toolsId} hidden={!toolsOpen}>
                            <SidebarMenu className="sidebar-nav gap-0.5 pt-1">
                                {TOOLS.map(renderItem)}
                                {otherPluginViews.map(renderPluginItem)}
                            </SidebarMenu>
                        </div>
                    </nav>
                </div>
                <SidebarFooter>
                    <UserCard />
                </SidebarFooter>
            </Sidebar>
            <CommandPalette />
        </>
    );
}
