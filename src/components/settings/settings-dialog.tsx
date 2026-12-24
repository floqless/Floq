import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import {
    IconBrandGithub,
    IconBuilding,
    IconWorldWww,
    IconDeviceDesktop,
    IconRefresh,
    IconTerminal2,
    IconKey,
    IconPlug,
    IconPlugConnected,
    IconCreditCard,
    IconPalette,
    IconRobot,
    IconServer,
    IconUser,
    IconUsers,
    IconMicrophone,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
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
import BrowserSection from "./browser-section";
import AppearanceSection from "./appearance-section";
import TerminalSection from "./terminal-section";
import OrganizationSection from "./organization-section";
import GitSection from "./git-section";
import RuntimeSection from "./runtime-section";
import UsersSection from "./users-section";
import PluginsSection from "./plugins-section";
import IntegrationsSection from "./integrations-section";
import AgUiSection from "./ag-ui-section";
import DesktopSection from "./desktop-section";
import VoiceSection from "./voice-section";
import { isTauri } from "@tauri-apps/api/core";
import { useIsAdmin } from "./use-admin";
import { SETTING_FOCUS_EVENT, peekSettingFocus, searchSettings, takeSettingFocus, type SettingsEntry } from "@/lib/settings-index";
import { missingSectionNote } from "@/lib/settings-routes";

type Item = { id: string; label: string; icon: ComponentType<{ className?: string }> };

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
            { id: "accounts", label: "Providers", icon: IconCreditCard },
            { id: "browser", label: "Browser", icon: IconWorldWww },
            { id: "git", label: "Git & GitHub", icon: IconBrandGithub },
        ],
    },
    {
        title: "Connections",
        items: [
            { id: "integrations", label: "Integrations", icon: IconPlugConnected },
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
const groupsFor = (isAdmin: boolean) => isAdmin ? GROUPS.map((g) => (g.title === "You" ? { ...g, items: [...g.items, USERS] } : g)) : GROUPS;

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
    const { client, settingsOpen, setSettingsOpen, settingsSection, openSettings } = useRuntime();
    const [settings, setSettings] = useState<UserSettings | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const isAdmin = useIsAdmin();
    const groups = groupsFor(isAdmin);
    const [query, setQuery] = useState("");
    const hits = useMemo(() => searchSettings(query, { admin: isAdmin, desktopWindows: isWindowsApp() }, 20), [query, isAdmin]);
    const openEntry = (entry: SettingsEntry) => openSettings(entry.id ?? entry.section);
    const ALL = groups.flatMap((g) => g.items);
    const missing = missingSectionNote(settingsSection, ALL.map((i) => i.id));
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

    // Ctrl+K settings search: once the target section has rendered, scroll to its row and flash it.
    const [focusTick, setFocusTick] = useState(0);
    useEffect(() => {
        const bump = () => setFocusTick((n) => n + 1);
        window.addEventListener(SETTING_FOCUS_EVENT, bump);
        return () => window.removeEventListener(SETTING_FOCUS_EVENT, bump);
    }, []);
    const contentReady = !(["agents", "browser", "accounts", "git"].includes(section) && !settings);
    useEffect(() => {
        if (!settingsOpen || !contentReady || !peekSettingFocus()) return;
        let frame = 0;
        let el: Element | null = null;
        const started = performance.now();
        const find = () => {
            const id = peekSettingFocus();
            if (!id) return;
            el = document.querySelector(`.settings-dialog [data-setting-id="${id}"]`);
            if (!el) {
                if (performance.now() - started < 2500) frame = requestAnimationFrame(find);
                else takeSettingFocus();
                return;
            }
            takeSettingFocus();
            const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("floq-reduced-motion");
            el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
            el.classList.remove("setting-flash");
            void (el as HTMLElement).offsetWidth;
            el.classList.add("setting-flash");
            const target = el;
            setTimeout(() => target.classList.remove("setting-flash"), 2200);
        };
        frame = requestAnimationFrame(find);
        return () => { cancelAnimationFrame(frame); };
    }, [settingsOpen, contentReady, section, focusTick]);

    const needsSettings = ["agents", "browser", "accounts", "git"].includes(section);

    let content;
    if (needsSettings && !settings) {
        content = (
            <div role="status" aria-busy={!loadError} className="space-y-6">
                {loadError ? <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
                    <h2 className="text-sm font-medium">Could not load settings</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => void reload()}>Retry</Button>
                </div> : <><span className="sr-only">Loading settings</span><Skeleton className="h-6 w-40" /><Skeleton className="h-4 w-64 max-w-full" />{[0, 1, 2].map((row) => <Skeleton key={row} className="h-24 w-full rounded-xl" />)}</>}
            </div>
        );
    } else if (section === "account") content = <AccountSection />;
    else if (section === "appearance") content = <AppearanceSection />;
    else if (section === "terminal") content = <TerminalSection />;
    else if (section === "agents" && settings) content = <AgentsSection settings={settings} onChange={setSettings} />;
    else if (section === "organization") content = <OrganizationSection />;
    else if (section === "browser" && settings) content = <BrowserSection settings={settings} onChange={setSettings} />;
    else if (section === "accounts" && settings) content = <AccountsSection settings={settings} onChange={setSettings} />;
    else if (section === "git" && settings) content = <GitSection settings={settings} onChange={setSettings} reload={reload} />;
    else if (section === "desktop") content = <DesktopSection />;
    else if (section === "voice") content = <VoiceSection />;
    else if (section === "runtime") content = <RuntimeSection />;
    else if (section === "users") content = <UsersSection />;
    else if (section === "plugins") content = <PluginsSection />;
    else if (section === "integrations") content = <IntegrationsSection />;
    else if (section === "agui") content = <AgUiSection />;
    else content = <AboutSection />;

    return (
        <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="settings-dialog flex h-[min(820px,calc(100dvh-2rem))] max-h-[calc(100dvh-2rem)] w-[1120px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1120px]"
            // Escape in the search field clears it first; the next one closes the dialog.
            onEscapeKeyDown={(e) => { if (query && (e.target as HTMLElement | null)?.closest?.("[data-settings-search]")) { e.preventDefault(); setQuery(""); } }}
        >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <DialogDescription className="sr-only">Configure Floq</DialogDescription>
        <div className="flex h-full min-h-0 flex-col md:flex-row">
            {/* Narrow widths: the nav collapses into a select. */}
            <div className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border p-3 pr-12 md:hidden">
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

            <nav aria-label="Settings" className="settings-nav hidden w-[220px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-border bg-muted/30 p-4 md:flex">
                <div className="px-2 pb-1 pt-2 text-lg font-semibold tracking-tight">Settings</div>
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
                                    "flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    section === item.id
                                        ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                                )}
                            >
                                <item.icon className="size-4" />
                                {item.label}
                            </button>
                        ))}
                    </div>
                ))}
            </nav>

            <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1">
                <div className="mx-auto w-full max-w-[760px] px-5 pt-10 pb-8 sm:px-9">
                    {missing && <p role="status" className="mb-6 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm">{missing}</p>}
                    {content}
                </div>
            </div>
        </div>
        </DialogContent>
        </Dialog>
    );
}
