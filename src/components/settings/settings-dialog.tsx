import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
    IconBrandGithub,
    IconBuilding,
    IconWorldWww,
    IconDeviceDesktop,
    IconRefresh,
    IconTerminal2,
    IconKey,
    IconPlug,
    IconArrowsMinimize,
    IconRoute,
    IconCreditCard,
    IconPalette,
    IconRobot,
    IconServer,
    IconShieldLock,
    IconUser,
    IconUsers,
    IconMicrophone,
    IconSettings,
    IconX,
    type Icon,
} from "@/components/icons";
import { toast } from "sonner";
import { Dialog } from "radix-ui";
import { PageTitle } from "@/components/window/page-title";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { UserSettings } from "@/lib/runtime/types";
import AccountsSection from "./accounts-section";
import AboutSection from "./about-section";
import AccountSection from "./account-section";
import AgentsSection from "./agents-section";
import PermissionsSection from "./permissions-section";
import BrowserSection from "./browser-section";
import AppearanceSection from "./appearance-section";
import TerminalSection from "./terminal-section";
import OrganizationSection from "./organization-section";
import GitSection from "./git-section";
import RuntimeSection from "./runtime-section";
import UsersSection from "./users-section";
import PluginsSection from "./plugins-section";
import CompactionSection from "./compaction-section";
import ModelRoutingSection from "./model-routing-section";
import AgUiSection from "./ag-ui-section";
import DesktopSection from "./desktop-section";
import VoiceSection from "./voice-section";
import { isTauri } from "@tauri-apps/api/core";
import { useIsAdmin } from "./use-admin";
import { useSettingFocus } from "./use-setting-focus";
import { searchSettings, type SettingsEntry } from "@/lib/settings-index";
import { isLocalMode, LOCAL_MODE_HIDDEN_SECTIONS } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { hasModelRouting } from "@/lib/model-routing";
import { missingSectionNote, PERMISSIONS_SUMMARY } from "@/lib/settings-routes";
import { useSettingsChange } from "./use-settings-patch";
import "./settings.css";

type Item = { id: string; label: string; icon: Icon };

const USERS: Item = { id: "users", label: "Users", icon: IconUsers };

const GROUPS: { title: string; items: Item[] }[] = [
    {
        title: "You",
        items: [
            { id: "account", label: "Account", icon: IconUser },
            { id: "organization", label: "Organization", icon: IconBuilding },
        ],
    },
    {
        title: "Agents",
        items: [
            { id: "agents", label: "Agents", icon: IconRobot },
            { id: PERMISSIONS_SUMMARY, label: "Permissions", icon: IconShieldLock },
            { id: "accounts", label: "Providers", icon: IconCreditCard },
            { id: "model-routing", label: "Model routing", icon: IconRoute },
            { id: "compaction", label: "Compaction", icon: IconArrowsMinimize },
            { id: "browser", label: "Browser", icon: IconWorldWww },
            { id: "git", label: "Git & GitHub", icon: IconBrandGithub },
        ],
    },
    {
        title: "Connections",
        items: [
            { id: "plugins", label: "Plugins", icon: IconPlug },
            { id: "agui", label: "External access", icon: IconKey },
        ],
    },
    {
        title: "App",
        items: [
            { id: "appearance", label: "Appearance", icon: IconPalette },
            { id: "terminal", label: "Terminal", icon: IconTerminal2 },
            { id: "voice", label: "Voice", icon: IconMicrophone },
            { id: "desktop", label: "Background", icon: IconDeviceDesktop },
        ],
    },
    {
        title: "Server",
        items: [
            { id: "runtime", label: "Runtime", icon: IconServer },
            { id: "about", label: "Updates and about", icon: IconRefresh },
        ],
    },
];

/** Section list for this person: Users is for administrators only. */
const groupsFor = (isAdmin: boolean, localMode: boolean, modelRouting: boolean, compaction: boolean) => {
    const all = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => (modelRouting || i.id !== "model-routing") && (compaction || i.id !== "compaction")) }));
    const base = isAdmin ? all.map((g) => (g.title === "You" ? { ...g, items: [...g.items, USERS] } : g)) : all;
    if (!localMode) return base;
    return base
        .map((g) => ({ ...g, items: g.items.filter((i) => !LOCAL_MODE_HIDDEN_SECTIONS.has(i.id)) }))
        .filter((g) => g.items.length > 0);
};

const isWindowsApp = () => isTauri() && /Windows/i.test(navigator.userAgent);

/** Filters the section list. Choosing a result opens its section at the row. */
function SettingsSearch({ query, onQuery, hits, onOpen }: { query: string; onQuery: (q: string) => void; hits: SettingsEntry[]; onOpen: (entry: SettingsEntry) => void }) {
    return (
        <>
            <Input
                type="search"
                data-settings-search
                aria-label="Search settings"
                placeholder="Search settings"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); onOpen(hits[0]); } }}
            />
            {query.trim() && (
                <div className="flex flex-col gap-0.5">
                    <p role="status" className="px-2 pb-1 text-xs font-medium text-muted-foreground">{hits.length === 0 ? "No settings found" : hits.length === 1 ? "1 result" : `${hits.length} results`}</p>
                    {hits.map((entry) => (
                        <button
                            key={entry.id ?? entry.section}
                            type="button"
                            onClick={() => onOpen(entry)}
                            className="flex flex-col rounded-xl px-2.5 py-1.5 text-left text-sm text-foreground transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            {entry.label}
                            {entry.id && <span className="text-xs text-muted-foreground">{entry.sectionLabel}</span>}
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}

export default function SettingsDialog() {
    const { client, info, user, settingsOpen, setSettingsOpen, settingsSection, openSettings } = useRuntime();
    const [settings, setSettings] = useState<UserSettings | null>(null);
    const changeSettings = useSettingsChange(setSettings);
    const [loadError, setLoadError] = useState<string | null>(null);
    const isAdmin = useIsAdmin();
    const localMode = isLocalMode(info?.server.capabilities);
    const localOwner = isLocalOwner(user);
    const modelRouting = hasModelRouting(info?.server.capabilities);
    const compaction = !!info?.server.capabilities?.includes("compaction");
    const groups = groupsFor(isAdmin, localMode, modelRouting, compaction);
    const [query, setQuery] = useState("");
    const [panel, setPanel] = useState<HTMLDivElement | null>(null);
    // The page underneath keeps its state (a terminal, a draft) but cannot be reached.
    useLayoutEffect(() => {
        const covered = [...(panel?.parentElement?.matches("main") ? panel.parentElement.children : [])].filter((el) => el !== panel && !el.hasAttribute("inert"));
        for (const el of covered) el.setAttribute("inert", "");
        return () => { for (const el of covered) el.removeAttribute("inert"); };
    }, [panel]);
    const hits = useMemo(() => searchSettings(query, { admin: isAdmin, desktopWindows: isWindowsApp(), localMode, localOwner, modelRouting, compaction }, 20), [query, isAdmin, localMode, localOwner, modelRouting, compaction]);
    const openEntry = (entry: SettingsEntry) => openSettings(entry.id ?? entry.section);
    const ALL = groups.flatMap((g) => g.items);
    const missing = missingSectionNote(settingsSection, ALL.map((i) => i.id), { localMode });
    const section = missing ? ALL[0]!.id : settingsSection;

    const reload = useCallback(async () => {
        if (!client) return;
        setLoadError(null);
        try {
            setSettings(await client.settings());
        } catch (e) {
            setLoadError(errorMessage(e));
            toast.error("Could not load settings", { description: errorMessage(e) });
        }
    }, [client]);

    useEffect(() => {
        if (settingsOpen) void reload();
        else setQuery("");
    }, [settingsOpen, reload]);

    const needsSettings = ["agents", PERMISSIONS_SUMMARY, "browser", "accounts", "git"].includes(section);
    // Settings search and links: once the target section has rendered, scroll to its row and flash it.
    useSettingFocus(".settings-dialog", settingsOpen && !(needsSettings && !settings), section);

    let content;
    if (needsSettings && !settings) {
        content = (
            <div role="status" aria-busy={!loadError} className="space-y-6">
                {loadError ? <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
                    <h2 className="text-sm font-medium">Could not load settings</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
                    <Button variant="secondary" size="sm" className="mt-3" onClick={() => void reload()}>Retry</Button>
                </div> : <><span className="sr-only">Loading settings</span><Skeleton className="h-6 w-40" /><Skeleton className="h-4 w-64 max-w-full" />{[0, 1, 2].map((row) => <Skeleton key={row} className="h-24 w-full rounded-xl" />)}</>}
            </div>
        );
    } else if (section === "account") content = <AccountSection />;
    else if (section === "appearance") content = <AppearanceSection />;
    else if (section === "terminal") content = <TerminalSection />;
    else if (section === "agents" && settings) content = <AgentsSection settings={settings} onChange={changeSettings} />;
    else if (section === PERMISSIONS_SUMMARY && settings) content = <PermissionsSection settings={settings} />;
    else if (section === "organization") content = <OrganizationSection />;
    else if (section === "browser" && settings) content = <BrowserSection settings={settings} />;
    else if (section === "accounts" && settings) content = <AccountsSection settings={settings} onChange={changeSettings} />;
    else if (section === "git" && settings) content = <GitSection settings={settings} onChange={changeSettings} reload={reload} />;
    else if (section === "desktop") content = <DesktopSection />;
    else if (section === "voice") content = <VoiceSection />;
    else if (section === "runtime") content = <RuntimeSection />;
    else if (section === "users") content = <UsersSection />;
    else if (section === "plugins") content = <PluginsSection />;
    else if (section === "compaction") content = <CompactionSection />;
    else if (section === "model-routing") content = <ModelRoutingSection />;
    else if (section === "agui") content = <AgUiSection />;
    else content = <AboutSection />;

    return (
        <Dialog.Root open={settingsOpen} onOpenChange={setSettingsOpen} modal={false}>
        <Dialog.Portal container={document.querySelector<HTMLElement>("main[data-workspace-view]")}>
        <Dialog.Content ref={setPanel} className="settings-dialog settings-view"
            // Part of the window, not a layer above it: the title bar, the sidebar and toasts stay usable.
            onInteractOutside={(e) => e.preventDefault()}
            // Escape in the search field clears it first; the next one closes the settings.
            onEscapeKeyDown={(e) => { if (query && (e.target as HTMLElement | null)?.closest?.("[data-settings-search]")) { e.preventDefault(); setQuery(""); } }}
        >
        <Dialog.Title className="sr-only">Settings</Dialog.Title>
        <Dialog.Description className="sr-only">Configure Floq</Dialog.Description>
        <PageTitle className="settings-title" icon={<IconSettings className="size-5" aria-hidden="true" />} title="Settings">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Close settings" onClick={() => setSettingsOpen(false)}><IconX aria-hidden="true" /></Button>
        </PageTitle>
        <div className="flex h-full min-h-0 flex-col md:flex-row">
            {/* Narrow widths: the nav collapses into a select. */}
            <div className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border p-3 md:hidden">
                <SettingsSearch query={query} onQuery={setQuery} hits={hits} onOpen={openEntry} />
                {!query.trim() && <Select value={section} onValueChange={(v) => openSettings(v)}>
                    <SelectTrigger className="w-full" aria-label="Settings section">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {ALL.map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                                {item.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>}
            </div>

            <nav aria-label="Settings" className="settings-nav hidden w-[232px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-border px-2.5 py-3 md:flex">
                <SettingsSearch query={query} onQuery={setQuery} hits={hits} onOpen={openEntry} />
                {!query.trim() && groups.map((group) => (
                    <div key={group.title} className="flex flex-col gap-0.5">
                        <span className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.title}</span>
                        {group.items.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                aria-current={section === item.id ? "page" : undefined}
                                onClick={() => openSettings(item.id)}
                                className={cn(
                                    "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    section === item.id
                                        ? "bg-foreground/7 font-medium"
                                        : "hover:bg-foreground/4",
                                )}
                            >
                                <item.icon className="size-4.5 text-muted-foreground" stroke={1.6} aria-hidden="true" />
                                {item.label}
                            </button>
                        ))}
                    </div>
                ))}
            </nav>

            <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-[752px] px-5 pt-11 pb-12 sm:px-10">
                    {missing && <p role="status" className="mb-6 rounded-xl bg-panel px-4 py-3 text-sm">{missing}</p>}
                    {content}
                </div>
            </div>
        </div>
        </Dialog.Content>
        </Dialog.Portal>
        </Dialog.Root>
    );
}
