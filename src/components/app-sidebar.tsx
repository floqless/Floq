import { Sidebar, SidebarContent, SidebarHeader } from "@/components/ui/sidebar";
import CommandPalette from "@/components/sidebar/command-palette";
import AgentList from "@/components/sidebar/agent-list";
import AppRail from "@/components/sidebar/app-rail";
import ProjectList from "@/components/sidebar/project-list";
import OrgSwitcher from "@/components/sidebar/org-switcher";

/** Left side of the window: the rail with the pages, then the panel with who works here and on what. */
export function AppSidebar() {
    return (
        <>
            <AppRail />
            <Sidebar aria-label="Workspace navigation" collapsible="offcanvas" className="border-r-0">
                <SidebarHeader><OrgSwitcher /></SidebarHeader>
                <SidebarContent className="sidebar-scroll">
                    <AgentList />
                    <ProjectList />
                </SidebarContent>
            </Sidebar>
            <CommandPalette />
        </>
    );
}
