import { IconHome, IconLock, IconSearch, IconSparkles, IconTerminal2 } from "@tabler/icons-react";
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
    SidebarSeparator,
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

const NAV: { view: View; label: string; icon: typeof IconHome }[] = [
    { view: "home", label: "Home", icon: IconHome },
    { view: "skills", label: "Skills & MCP", icon: IconSparkles },
    { view: "secrets", label: "Secrets", icon: IconLock },
    { view: "terminal", label: "Terminal", icon: IconTerminal2 },
];

export function AppSidebar() {
    const { view, navigate, setSearchOpen, pluginViewId } = useRuntime();
    // Core navigation order is fixed. Enabled plugin views follow below a separator, in plugin-name order.
    const pluginViews = usePlugins().views;
    const { setOpenMobile } = useSidebar();
    const inboxUnread = useInboxBadge();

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
                <SidebarContent>
                    <SidebarGroup>
                        <SidebarGroupContent>
                            <SidebarMenu className="sidebar-nav gap-0.5 group-data-[collapsible=icon]:gap-0">
                                {NAV.map((item) => (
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
                                        </SidebarMenuButton>
                                    </SidebarMenuItem>
                                ))}
                            </SidebarMenu>
                            {pluginViews.length > 0 && (
                                <>
                                    <SidebarSeparator className="mx-0 my-1.5" />
                                    <SidebarMenu aria-label="Plugins" className="sidebar-nav gap-0.5 group-data-[collapsible=icon]:gap-0">
                                        {pluginViews.map((item) => {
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
                                                        {item.label === "Inbox" && inboxUnread > 0 && <span className="ml-auto text-[11px] tabular-nums text-muted-foreground" aria-label={`${inboxUnread} unread`}>{inboxUnread > 99 ? "99+" : inboxUnread}</span>}
                                                    </SidebarMenuButton>
                                                </SidebarMenuItem>
                                            );
                                        })}
                                    </SidebarMenu>
                                </>
                            )}
                        </SidebarGroupContent>
                    </SidebarGroup>
                    <ProjectList />
                </SidebarContent>
                <SidebarFooter>
                    <UserCard />
                </SidebarFooter>
            </Sidebar>
            <CommandPalette />
        </>
    );
}
