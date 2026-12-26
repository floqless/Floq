import { useCallback, useEffect, useRef, useState } from "react";
import { useIsAdmin } from "@/components/settings/use-admin";
import { prefersReducedMotion, useSettingFocus } from "@/components/settings/use-setting-focus";
import { useSettingsChange, useSettingsPatch, useSettingsSave, type SettingsChange } from "@/components/settings/use-settings-patch";
import { IconShieldLock } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { PageTitle } from "@/components/window/page-title";
import { EGRESS_SETTINGS_EVENT } from "@/lib/browser-egress";
import type { BrowserEgressMode } from "@/lib/runtime/browser-types";
import { isLocalMode } from "@/lib/local-mode";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { UserSettings } from "@/lib/runtime/types";
import { peekSettingFocus } from "@/lib/settings-index";
import { WAITING_REQUESTS } from "@/lib/settings-routes";
import { useWaitingRequests } from "@/lib/use-waiting-requests";
import ActiveGrants from "./active-grants";
import AutoApproveRows, { ToldToAskRow } from "./auto-approve-group";
import OutsideApps from "./outside-apps-group";
import { PermissionsGroup, QuietRow } from "./permissions-group";
import { ReachLinks, ReachSwitches } from "./reach-group";
import { useActiveGrants } from "./use-active-grants";
import WaitingRequests from "./waiting-requests";

/** What agents may do, what they ask for, and how to stop it. Owns every permission switch: other screens show the state and link here. */
export default function PermissionsPage() {
    const client = useClient();
    const { info, settingsOpen, openSettings } = useRuntime();
    const isAdmin = useIsAdmin();
    const [settings, setSettings] = useState<UserSettings | null>(null);
    const changeSettings = useSettingsChange(setSettings);
    const [loadError, setLoadError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            setSettings(await client.settings());
            setLoadError(null);
        } catch (error) { setLoadError(errorMessage(error)); }
    }, [client]);

    // The Settings dialog opens on top of this page and edits what the links here describe: read again when it closes.
    const [version, setVersion] = useState(0);
    const wasOpen = useRef(settingsOpen);
    useEffect(() => {
        if (wasOpen.current && !settingsOpen) setVersion((n) => n + 1);
        wasOpen.current = settingsOpen;
    }, [settingsOpen]);
    useEffect(() => { void load(); }, [load, version]);
    // The footer, a toast or the tray can stop the browser from using this connection while the page is open.
    useEffect(() => {
        const onMode = (event: Event) => {
            const mode = (event as CustomEvent<BrowserEgressMode>).detail;
            if (mode) setSettings((s) => (s ? { ...s, agentBrowserEgress: mode } : s));
        };
        window.addEventListener(EGRESS_SETTINGS_EVENT, onMode);
        return () => window.removeEventListener(EGRESS_SETTINGS_EVENT, onMode);
    }, []);
    // Open requests do not depend on the settings: go there at once.
    useSettingFocus(".permissions-page", settings !== null || loadError !== null || peekSettingFocus() === WAITING_REQUESTS);

    const waiting = useWaitingRequests().requests.length;
    const grants = useActiveGrants(settings?.agentBrowserEgress ?? (settings ? "server" : undefined));
    const active = grants.count;
    const index = [
        { id: WAITING_REQUESTS, label: "Waiting for you", count: waiting },
        { id: "permissions-active", label: "Active now", count: active },
        { id: "permissions-auto", label: "Without asking", count: 0 },
        { id: "permissions-reach", label: "What agents can reach", count: 0 },
        { id: "permissions-outside", label: "Outside apps", count: 0 },
    ];
    function jump(id: string) {
        const heading = document.getElementById(id);
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }

    const pending = loadError
        ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-destructive">Could not load these permissions: {loadError}</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>
        </div>
        : <QuietRow>Loading permissions…</QuietRow>;

    return (
        <div className="permissions-page @container mx-auto flex min-h-full w-full max-w-5xl flex-col gap-6 p-6 md:p-8">
            <CountNews waiting={waiting} active={active} />
            <PageTitle icon={<IconShieldLock className="size-5" aria-hidden="true" />} title="Permissions" />
            <p className="text-sm text-muted-foreground">What your agents may do, what they are asking for, and how to stop it.</p>
            <div className="grid gap-8 @3xl:grid-cols-[176px_minmax(0,1fr)]">
                <nav aria-label="On this page" className="hidden @3xl:block">
                    <ul className="sticky top-6 flex flex-col gap-0.5">
                        {index.map((item) => (
                            <li key={item.id}>
                                <button type="button" onClick={() => jump(item.id)} className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                                    {item.label}
                                    {item.count > 0 && <span className="text-xs tabular-nums">{item.count}</span>}
                                </button>
                            </li>
                        ))}
                    </ul>
                </nav>
                <div className="flex min-w-0 flex-col gap-9">
                    <WaitingRequests headingId={WAITING_REQUESTS} />
                    <ActiveGrants headingId="permissions-active" grants={grants} />
                    <PermissionsGroup id="permissions-auto" title="Without asking" description="When on, these agents run commands and edit files without a prompt. Applies to all your agents of that kind, in new and resumed sessions.">
                        {settings ? <Switches settings={settings} onChange={changeSettings} part="auto" /> : pending}
                        <ToldToAskRow />
                    </PermissionsGroup>
                    <PermissionsGroup id="permissions-reach" title="What agents can reach">
                        {settings ? <Switches settings={settings} onChange={changeSettings} part="reach" /> : pending}
                        <ReachLinks settings={settings} version={version} />
                    </PermissionsGroup>
                    <OutsideApps headingId="permissions-outside" version={version} />
                    {!isLocalMode(info?.server.capabilities) && <p className="px-1 text-sm text-muted-foreground">
                        Looking for people? Go to <TextLink onClick={() => openSettings("organization")}>Organization</TextLink>{isAdmin && <> or <TextLink onClick={() => openSettings("users")}>Users</TextLink></>}.
                    </p>}
                </div>
            </div>
        </div>
    );
}

/** Says it when a count changes while the page is open. The time left on each request is not read out. */
function CountNews({ waiting, active }: { waiting: number; active: number }) {
    const [news, setNews] = useState("");
    const last = useRef({ waiting, active });
    useEffect(() => {
        const before = last.current;
        last.current = { waiting, active };
        const parts = [
            before.waiting !== waiting && (waiting ? `${waiting} ${waiting === 1 ? "request is" : "requests are"} waiting for you.` : "No request is waiting."),
            before.active !== active && (active ? `${active} active now.` : "Nothing is active now."),
        ].filter(Boolean);
        if (parts.length) setNews(parts.join(" "));
    }, [waiting, active]);
    return <p role="status" className="sr-only">{news}</p>;
}

function TextLink({ onClick, children }: { onClick: () => void; children: string }) {
    return <button type="button" onClick={onClick} className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">{children}</button>;
}

function Switches({ settings, onChange, part }: { settings: UserSettings; onChange: SettingsChange; part: "auto" | "reach" }) {
    const patch = useSettingsPatch(settings, onChange);
    const save = useSettingsSave(settings, onChange);
    return part === "auto" ? <AutoApproveRows settings={settings} patch={patch} /> : <ReachSwitches settings={settings} save={save} patch={patch} />;
}
