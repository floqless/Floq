import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { usePerformancePrefs } from "@/lib/prefs";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

interface DesktopPreferences { keepRunningInBackground: boolean; islandEnabled: boolean; launchAtLogin: boolean }

/** Rows of the Windows app only: the tray and the startup entry. */
function WindowsRows() {
    const [prefs, setPrefs] = useState<DesktopPreferences | null>(null);
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        void invoke<DesktopPreferences>("get_desktop_preferences").then(setPrefs).catch((e) => setError(String(e)));
    }, []);

    async function change(key: keyof DesktopPreferences, checked: boolean) {
        if (!prefs || busy) return;
        setBusy(true);
        setError(undefined);
        try {
            const next = await invoke<DesktopPreferences>("set_desktop_preference", { preference: key, enabled: checked });
            setPrefs(next);
            window.dispatchEvent(new CustomEvent("floq:desktop-preferences", { detail: next }));
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <SettingsGroup title="Windows app">
            {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
            {!prefs && !error && <div role="status" className="p-4"><span className="sr-only">Loading desktop preferences</span><Skeleton className="h-9 w-full" /></div>}
            {prefs && (
                <>
                    <SettingRow settingId="desktop-keep-running" label="Keep Floq running when closed" htmlFor="desktop-keepRunningInBackground">
                        <Switch id="desktop-keepRunningInBackground" checked={prefs.keepRunningInBackground} disabled={busy} onCheckedChange={(v) => void change("keepRunningInBackground", v)} />
                    </SettingRow>
                    <SettingRow settingId="desktop-launch-at-login" label="Start with Windows" htmlFor="desktop-launchAtLogin">
                        <Switch id="desktop-launchAtLogin" checked={prefs.launchAtLogin} disabled={busy} onCheckedChange={(v) => void change("launchAtLogin", v)} />
                    </SettingRow>
                </>
            )}
        </SettingsGroup>
    );
}

export default function DesktopSection() {
    const [prefs, setPrefs] = usePerformancePrefs();
    return (
        <SettingsPage title="Background" description="What Floq does when it is not in front. Stored on this device only.">
            <SettingsGroup>
                <SettingRow settingId="performance-reduce-refresh"
                    label="Reduce background refresh"
                    htmlFor="performance-background-refresh"
                    description="Checks session and project status every 30 seconds instead of 5 while the app is hidden."
                >
                    <Switch
                        id="performance-background-refresh"
                        checked={prefs.reduceBackgroundRefresh}
                        onCheckedChange={(reduceBackgroundRefresh) => setPrefs({ reduceBackgroundRefresh })}
                    />
                </SettingRow>
            </SettingsGroup>
            {isTauri() && /Windows/i.test(navigator.userAgent) && <WindowsRows />}
        </SettingsPage>
    );
}
