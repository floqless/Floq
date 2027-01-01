import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { defaultFilter } from "cmdk";
import {
    IconBrain,
    IconPackage,
    IconBrandGithub, IconBuilding, IconCreditCard, IconDeviceDesktop, IconFolder, IconHome, IconInbox,
    IconKey, IconLock, IconMicrophone, IconPalette, IconPlug, IconPlus, IconRefresh, IconRobot, IconArrowsMinimize, IconRoute, IconServer, IconSettings, IconShieldLock, IconShieldPlus, IconSparkles, IconTerminal2, IconUser, IconUsers,
    IconWorldWww, IconX,
} from "@/components/icons";
import { useIsAdmin } from "@/components/settings/use-admin";
import { searchSettings, type SettingsEntry } from "@/lib/settings-index";
import { Button } from "@/components/ui/button";
import {
    Command,
    CommandDialog,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandShortcut,
} from "@/components/ui/command";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { projectLabel } from "@/lib/runtime/projects";
import { isLocalMode } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { NEW_BOT } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { BotAvatar } from "@/components/bots/bot-avatar";
import { hasModelRouting } from "@/lib/model-routing";
import { useRuntime } from "@/lib/runtime/store";
import { openNewStandingApproval, useStandingApprovalsState } from "@/lib/standing-approvals-store";
import { usePlugins } from "@/plugins/host";
import { resolvePluginIcon } from "@/plugins/icons";

const SECTION_ICONS: Record<string, ComponentType<{ className?: string }>> = {
    account: IconUser, organization: IconBuilding, accounts: IconCreditCard, appearance: IconPalette, terminal: IconTerminal2, voice: IconMicrophone,
    "model-routing": IconRoute, compaction: IconArrowsMinimize, agui: IconKey, plugins: IconPlug, agents: IconRobot, permissions: IconShieldLock, browser: IconWorldWww, git: IconBrandGithub, desktop: IconDeviceDesktop, runtime: IconServer,
    about: IconRefresh, users: IconUsers,
};

// cmdk also scores letters scattered across a row's keywords ("avatar" in "approvals requests auto-approve"), and it does
// not move the Settings group, which mounts while typing, above "Go to": such a match would take the first row and Enter.
const matchScore: typeof defaultFilter = (value, search, keywords) => {
    const score = defaultFilter!(value, search, keywords);
    return score < 0.01 ? 0 : score;
};

/** Ctrl/Cmd+K palette to jump to views, sessions and settings. */
export default function CommandPalette() {
    const { client, activeOrganizationId, info, user, sessions, projects, searchOpen, setSearchOpen, navigate, openCanvas, openSession, openSettings, setNewAgentOpen } =
        useRuntime();
    const localMode = isLocalMode(info?.server.capabilities);
    const localOwner = isLocalOwner(user);
    const modelRouting = hasModelRouting(info?.server.capabilities);
    const [query, setQuery] = useState("");
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => { if (!searchOpen) setQuery(""); }, [searchOpen]);

    const [secretNames, setSecretNames] = useState<string[]>([]);
    const searching = searchOpen && !!query.trim();
    useEffect(() => {
        setSecretNames([]);
        if (!searching || !client?.secrets) return;
        let cancelled = false;
        void client.secrets().then(entries => {
            if (!cancelled) setSecretNames(entries.map(entry => entry.name));
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [client, activeOrganizationId, searching]);

    const isAdmin = useIsAdmin();
    const settingsHits = useMemo(
        // Permissions is a page: "Go to" has it, and its rows are found here.
        () => searchSettings(query, { admin: isAdmin, desktopWindows: isTauri() && /Windows/i.test(navigator.userAgent), localMode, localOwner, modelRouting, compaction: !!info?.server.capabilities?.includes("compaction") }).filter((entry) => entry.id || entry.section !== "permissions"),
        [query, isAdmin, localMode, localOwner, modelRouting, info],
    );
    const openSetting = (entry: SettingsEntry) => run(() => openSettings(entry.id ?? entry.section));

    const pluginViews = usePlugins().views;
    const { supported: standingSupported } = useStandingApprovalsState();
    const pluginItem = (item: (typeof pluginViews)[number]) => {
        const id = `${item.pluginId}/${item.viewId}`, Icon = resolvePluginIcon(item.icon);
        return <CommandItem key={id} value={`${item.label} ${id}`} data-plugin-result={id} onSelect={run(() => navigate("plugin", id))}><Icon />{item.label}</CommandItem>;
    };

    const { bots, supported: botsSupported } = useBots();
    const agents = sessions.filter((s) => s.provider !== "shell");
    const botOf = (id?: string | null) => bots.find((b) => b.id === id)?.name;

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.isComposing) return;
            // Terminals keep Ctrl+K (kill-line in shells and TUIs).
            if (event.target instanceof Element && event.target.closest(".xterm")) return;
            if (event.key === "," && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                openSettings();
                return;
            }
            if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                setSearchOpen(!searchOpen);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [searchOpen, setSearchOpen, openSettings]);

    const run = (action: () => void) => () => {
        setSearchOpen(false);
        action();
    };

    return (
        <CommandDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            title="Search"
            description="Jump to anything"
            className="top-[10vh] max-h-[calc(90dvh-1rem)] w-[calc(100vw-2rem)] max-w-[640px] translate-y-0 sm:max-w-[640px]"
        >
            <Command filter={matchScore}>
                <div className="relative">
                    <CommandInput ref={inputRef} value={query} onValueChange={setQuery} aria-label="Search workspace" placeholder="Search sessions, projects and settings…" className="pr-9" />
                    {query && <Button type="button" variant="ghost" size="icon-xs" aria-label="Clear workspace search" className="absolute top-1.5 right-2" onClick={() => { setQuery(""); inputRef.current?.focus(); }}><IconX /></Button>}
                </div>
                <CommandList className="max-h-[min(60dvh,480px)]">
                    <CommandEmpty>No results found.</CommandEmpty>
                    <CommandGroup heading="Go to">
                        <CommandItem onSelect={run(() => setNewAgentOpen(true))}><IconPlus />New agent</CommandItem>
                        {botsSupported && <CommandItem onSelect={run(() => navigate("bot", NEW_BOT))}><IconPlus />New bot</CommandItem>}
                        <CommandItem keywords={["messages", "questions", "updates"]} onSelect={run(() => navigate("inbox"))}><IconInbox />Inbox</CommandItem>
                        <CommandItem onSelect={run(() => navigate("home"))}><IconHome />Home</CommandItem>
                        <CommandItem keywords={["approvals", "requests", "auto-approve"]} onSelect={run(() => navigate("permissions"))}><IconShieldLock />Permissions</CommandItem>
                        <CommandItem keywords={["artifacts", "files", "downloads", "deliverables"]} onSelect={run(() => navigate("artifacts"))}><IconPackage />Artifacts</CommandItem>
                        <CommandItem keywords={["memory", "graph", "knowledge", "remember"]} onSelect={run(() => navigate("memories"))}><IconBrain />Memories</CommandItem>
                        <CommandItem onSelect={run(() => navigate("skills"))}><IconSparkles />Skills &amp; MCP</CommandItem>
                        <CommandItem keywords={["vault"]} onSelect={run(() => navigate("secrets"))}><IconLock />Secrets</CommandItem>
                        <CommandItem onSelect={run(() => navigate("terminal"))}><IconTerminal2 />Terminal</CommandItem>
                        {pluginViews.map(pluginItem)}
                        {standingSupported !== false && <CommandItem onSelect={run(() => openNewStandingApproval())}><IconShieldPlus />New standing approval</CommandItem>}
                        <CommandItem onSelect={run(() => openSettings())}><IconSettings />Settings</CommandItem>
                    </CommandGroup>
                    {searching && secretNames.length > 0 && <CommandGroup heading="Secrets">
                        {secretNames.map(name => <CommandItem key={name} value={name} onSelect={run(() => navigate("secrets", name))}>
                            <IconLock /><span className="min-w-0 truncate font-mono">{name}</span><CommandShortcut>Secret</CommandShortcut>
                        </CommandItem>)}
                    </CommandGroup>}
                    {bots.length > 0 && <CommandGroup heading="Bots">
                        {bots.map((bot) => <CommandItem key={bot.id} value={`bot ${bot.name} ${bot.job} ${bot.id}`} onSelect={run(() => navigate("bot", bot.id))}>
                            <BotAvatar bot={bot} size={20} badge={false} /><span className="min-w-0 flex-1 truncate">{bot.name}</span><CommandShortcut className="max-w-[50%] truncate">{bot.job}</CommandShortcut>
                        </CommandItem>)}
                    </CommandGroup>}
                    {settingsHits.length > 0 && <CommandGroup heading="Settings">
                        {settingsHits.map((entry) => {
                            const Icon = SECTION_ICONS[entry.section] ?? IconSettings;
                            return <CommandItem key={entry.id ?? entry.section} data-setting-result={entry.id ?? entry.section} value={`${query} ${entry.id ?? entry.section} settings ${entry.sectionLabel} ${entry.label} ${entry.keywords ?? ""} ${entry.description ?? ""}`} onSelect={openSetting(entry)}>
                                <Icon /><span className="min-w-0 flex-1 truncate">{entry.id ? <><span className="text-muted-foreground">{entry.sectionLabel} › </span>{entry.label}</> : entry.label}</span>
                                {!entry.id && <CommandShortcut>Settings</CommandShortcut>}
                            </CommandItem>;
                        })}
                    </CommandGroup>}
                    {projects.length > 0 && <CommandGroup heading="Projects">
                        {projects.map((project) => <CommandItem key={project.id} value={`project ${project.displayName || project.name} ${project.id}`} onSelect={run(() => openCanvas(project.id))}>
                            <IconFolder /><span className="min-w-0 flex-1 truncate">{project.displayName || project.name}</span><CommandShortcut>Canvas</CommandShortcut>
                        </CommandItem>)}
                    </CommandGroup>}
                    {agents.length > 0 && (
                        <CommandGroup heading="Sessions">
                            {agents.map((session) => (
                                <CommandItem
                                    key={session.id}
                                    value={`${session.title} ${botOf(session.botId) ?? ""} ${projectLabel(session.cwd)} ${session.id}`}
                                    onSelect={run(() => openSession(session))}
                                    className="min-w-0"
                                >
                                    <AgentAvatar session={session} size={20} />
                                    <span className="min-w-0 flex-1 truncate" title={session.title}>{botOf(session.botId) && botOf(session.botId) !== session.title && <span className="text-muted-foreground">{botOf(session.botId)}: </span>}{session.title}</span>
                                    <CommandShortcut className="max-w-[40%] truncate" title={projectLabel(session.cwd)}>{projectLabel(session.cwd)}</CommandShortcut>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    )}
                </CommandList>
            </Command>
        </CommandDialog>
    );
}
