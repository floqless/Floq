import { Button } from "@/components/ui/button";
import { useActiveGrants } from "@/components/permissions/use-active-grants";
import { useRuntime } from "@/lib/runtime/store";
import type { UserSettings } from "@/lib/runtime/types";
import { useWaitingRequests } from "@/lib/use-waiting-requests";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

/** The kinds of agent that run without a prompt, by name. A field an older runtime omits counts as its default. */
export function runsWithoutAsking(s: UserSettings): string[] {
    return [
        s.claudeAutoApprove && "Claude", s.codexAutoApprove && "Codex", (s.opencodeAutoApprove ?? true) && "OpenCode",
        (s.antigravityAutoApprove ?? true) && "Antigravity", (s.acpAutoApprove ?? false) && "ACP agents",
    ].filter((name): name is string => !!name);
}

/** For people who look in Settings first: the state in words and the way to the page. Holds no switch. */
export default function PermissionsSection({ settings }: { settings: UserSettings }) {
    const { navigate, setSettingsOpen } = useRuntime();
    const waiting = useWaitingRequests().requests.length;
    const active = useActiveGrants(settings.agentBrowserEgress ?? "server").count;
    const auto = runsWithoutAsking(settings);
    const value = (text: string) => <span className="text-xs text-muted-foreground tabular-nums">{text}</span>;
    return (
        <SettingsPage title="Permissions" description="A summary. Everything is changed on the Permissions page.">
            <SettingsGroup title="Right now">
                <SettingRow label="Waiting for you" description="Requests from agents.">{value(waiting ? String(waiting) : "None")}</SettingRow>
                <SettingRow label="Active now" description="Standing approvals, open ports and browser traffic through this computer.">{value(active ? String(active) : "None")}</SettingRow>
                <SettingRow label="Without asking" description="Kinds of agent that run without a prompt.">{value(auto.join(", ") || "None")}</SettingRow>
            </SettingsGroup>
            <SettingsGroup>
                <SettingRow label="Change permissions" description="Closes Settings and opens the page.">
                    <Button type="button" size="sm" variant="secondary" onClick={() => { setSettingsOpen(false); navigate("permissions"); }}>Open Permissions</Button>
                </SettingRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
