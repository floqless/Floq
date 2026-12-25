import { IconDeviceLaptop, IconMailOpened, IconPlus, IconRefresh, IconSelector, IconServer, IconSettings } from "@tabler/icons-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { OrganizationAvatar } from "@/components/organization/organization-avatar";
import { CONNECT_TO_SERVER_NOTE, isLocalMode } from "@/lib/local-mode";
import { organizationLabel, organizationUi, sortOrganizations, ROLE_LABEL, useOrganizationUi } from "@/lib/organizations";
import { useRuntime } from "@/lib/runtime/store";

/** Top-of-sidebar organization block (avatar, name, role line, chevron) that opens the organization list. It owns the pixel-dot ornament. */
export default function OrgSwitcher() {
    const { user, info, organizations, organizationsLoading, organizationsError, refreshOrganizations, activeOrganizationId, selectOrganization, openSettings, requestServerChange } = useRuntime();
    const { incoming } = useOrganizationUi();
    if (!user) return null;
    if (isLocalMode(info?.server.capabilities)) {
        return (
            <SidebarMenu>
                <SidebarMenuItem>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <SidebarMenuButton
                                size="lg"
                                tooltip="This computer"
                                data-testid="local-mode-switcher"
                                className="h-11 rounded-[8px] group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:px-0"
                            >
                                <div className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-primary/10 text-primary" aria-hidden="true">
                                    <IconDeviceLaptop className="size-4" />
                                </div>
                                <div className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                                    <span className="truncate text-[13px] font-semibold">This computer</span>
                                    <span className="truncate text-[11px] text-muted-foreground">Local runtime</span>
                                </div>
                                <IconSelector stroke={1.5} className="ml-auto size-4 text-muted-foreground group-data-[collapsible=icon]:hidden" />
                            </SidebarMenuButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="bottom" align="start" className="w-64">
                            <DropdownMenuLabel>This computer</DropdownMenuLabel>
                            <DropdownMenuItem onSelect={() => void requestServerChange("remote")}>
                                <IconServer />
                                Connect to a server
                            </DropdownMenuItem>
                            <p className="px-2 py-1 text-xs text-muted-foreground">{CONNECT_TO_SERVER_NOTE}</p>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => openSettings("runtime")}>
                                <IconSettings />
                                Runtime settings
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarMenuItem>
            </SidebarMenu>
        );
    }
    const pendingInvites = incoming.length;
    const active = organizations.find((organization) => organization.id === activeOrganizationId);
    const name = (active ? organizationLabel(active) : null) ?? (organizationsLoading ? "Loading…" : organizationsError ? "Organizations unavailable" : "No organization");
    const subline = active ? ROLE_LABEL[active.role] : "Choose an organization";

    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton
                            size="lg"
                            tooltip={`${name} · ${subline}`}
                            data-testid="org-switcher"
                            className="h-11 rounded-[8px] group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:px-0"
                        >
                            <OrganizationAvatar name={active ? organizationLabel(active) : "?"} seed={active?.id} imageUrl={active?.imageUrl} className="size-8 rounded-[8px]" />
                            <div className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                                <span className="truncate text-[13px] font-semibold">{name}</span>
                                <span className="truncate text-[11px] text-muted-foreground">{subline}</span>
                            </div>
                            <IconSelector stroke={1.5} className="ml-auto size-4 text-muted-foreground group-data-[collapsible=icon]:hidden" />
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="bottom" align="start" className="w-60">
                        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
                        {organizationsLoading && <DropdownMenuItem disabled>Loading organizations…</DropdownMenuItem>}
                        {!organizationsLoading && organizationsError && <DropdownMenuItem onSelect={() => void refreshOrganizations()}><IconRefresh />Retry loading organizations</DropdownMenuItem>}
                        {!organizationsLoading && !organizationsError && organizations.length > 0 && <DropdownMenuRadioGroup value={activeOrganizationId ?? ""} onValueChange={selectOrganization}>
                            {sortOrganizations(organizations).map((organization) => <DropdownMenuRadioItem key={organization.id} value={organization.id} textValue={organizationLabel(organization)} className="min-w-0"><OrganizationAvatar name={organizationLabel(organization)} seed={organization.id} compact imageUrl={organization.imageUrl} className="size-5 rounded-md" /><span className="truncate">{organizationLabel(organization)}</span></DropdownMenuRadioItem>)}
                        </DropdownMenuRadioGroup>}
                        {!organizationsLoading && !organizationsError && organizations.length === 0 && <DropdownMenuItem disabled>No organizations yet</DropdownMenuItem>}
                        <DropdownMenuSeparator />
                        {pendingInvites > 0 && <DropdownMenuItem onSelect={organizationUi.openInbox}><IconMailOpened />Pending invitations<Badge className="ml-auto">{pendingInvites}</Badge></DropdownMenuItem>}
                        <DropdownMenuItem onSelect={organizationUi.openCreate}><IconPlus />Create organization</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openSettings("organization")}><IconSettings />Organization settings</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
