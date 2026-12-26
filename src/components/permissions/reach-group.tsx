import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BrowserEgressSettings } from "@/components/settings/browser-egress-settings";
import ClaudeConnectorsRows from "@/components/settings/claude-connectors-group";
import { SettingRow } from "@/components/settings/ui";
import { Button } from "@/components/ui/button";
import { currentStopGen, EGRESS_SETTINGS_EVENT, markStopUnconfirmed, showSavedRoute } from "@/lib/browser-egress";
import { isLocalMode } from "@/lib/local-mode";
import { useClient, useRuntime } from "@/lib/runtime/store";
import type { PatchSettings } from "@/components/settings/use-settings-patch";
import type { UserSettings } from "@/lib/runtime/types";
import { usePlugins } from "@/plugins/host";
import { StateSwitch } from "./permissions-group";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The switches of "What agents can reach", ordered from the agents' own workspace outward. */
export function ReachSwitches({ settings, save, patch }: { settings: UserSettings; /** Rejects when the save failed. */ save: PatchSettings; patch: PatchSettings }) {
    const client = useClient();
    const { info } = useRuntime();
    return (
        <>
            <SettingRow settingId="agents-cross-project" label="Your other projects" htmlFor="allow-cross-project"
                description="All your agents. They can find and message your agents in other projects, and you get a notice when a message arrives. A message is only text: it never changes permissions, and it never reaches other people's agents.">
                <StateSwitch id="allow-cross-project" checked={settings.allowCrossProjectAgents !== false} on="Allowed" off="Not allowed" onChange={(v) => void patch({ allowCrossProjectAgents: v })} />
            </SettingRow>
            <SettingRow settingId="browser-agent" label="Agent browser" htmlFor="agent-browser"
                description="All your agents. One shared browser that you can watch on the canvas. Agents can use sites you sign in to there. Switching it off also stops the browser if it is running.">
                <StateSwitch id="agent-browser" checked={settings.agentBrowser !== false} on="On" off="Off" onChange={(v) => void patch({ agentBrowser: v })} />
            </SettingRow>
            {!isLocalMode(info?.server.capabilities) && <BrowserEgressSettings
                mode={settings.agentBrowserEgress ?? "server"}
                onMode={async (mode) => {
                    const myStop = currentStopGen();
                    try { await save({ agentBrowserEgress: mode }); }
                    catch (error) {
                        if (mode === "server") {
                            const gen = markStopUnconfirmed(myStop);
                            if (gen !== undefined) showSavedRoute(client, gen);
                        } else {
                            showSavedRoute(client, myStop);
                        }
                        throw error;
                    }
                    window.dispatchEvent(new CustomEvent(EGRESS_SETTINGS_EVENT, { detail: mode }));
                }}
            />}
            <ClaudeConnectorsRows enabled={settings.claudeAiConnectors !== false} onToggle={(v) => void patch({ claudeAiConnectors: v })} />
        </>
    );
}

/** A permission that is edited where its object lives: its state in words, loaded on its own, and a link. */
export function LinkRow({ label, description, load, version, open, children }: { label: string; description: ReactNode; load?: () => Promise<string>; version: number; open: () => void; children?: ReactNode }) {
    const [state, setState] = useState<{ text: string } | "loading" | "failed">("loading");
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!load) return;
        let live = true;
        load().then((text) => { if (live) setState({ text }); }, () => { if (live) setState("failed"); });
        return () => { live = false; };
    }, [load, version, attempt]);
    return (
        <SettingRow label={label} description={description}>
            {children}
            {load && <span role="status" className="text-xs text-muted-foreground">{state === "loading" ? "Loading…" : state === "failed" ? "Could not load" : state.text}</span>}
            {load && state === "failed" && <Button type="button" size="sm" variant="ghost" onClick={() => { setState("loading"); setAttempt((n) => n + 1); }}>Retry<span className="sr-only"> loading {label}</span></Button>}
            <Button type="button" size="sm" variant="secondary" onClick={open}>Manage<span className="sr-only"> {label}</span></Button>
        </SettingRow>
    );
}

/** `version` changes when the Settings dialog closes, so states edited there are read again. */
export function ReachLinks({ settings, version }: { settings: UserSettings | null; version: number }) {
    const client = useClient();
    const { navigate, openSettings } = useRuntime();
    const { all, plugins } = usePlugins();
    // The runtime can only list cookies while the browser runs; otherwise it answers with an empty list, which is not "no sites".
    const sites = useCallback(async () => {
        const { state } = await client.browserStatus();
        if (state === "disabled") return "Browser is off";
        if (state === "unavailable") return "No browser on this server";
        return state === "running" ? plural((await client.browserData()).domains.length, "site") : "Shown while the browser runs";
    }, [client]);
    const secrets = useCallback(async () => {
        const list = await client.secrets();
        const env = list.filter((s) => s.expose === "env").length;
        return env ? `${plural(list.length, "secret")}, ${env} in every terminal` : plural(list.length, "secret");
    }, [client]);
    const skills = useCallback(async () => {
        const [own, mcp] = await Promise.all([client.skills(), client.mcpServers("global")]);
        return `${plural(new Set(own.skills.map((s) => s.name)).size, "skill")}, ${plural(new Set(mcp.servers.map((s) => s.name)).size, "MCP server")}`;
    }, [client]);
    return (
        <>
            <LinkRow label="Signed-in sites" description="All your agents. Cookies kept in the agent browser." load={sites} version={version} open={() => openSettings("browser")} />
            <LinkRow label="Secrets" description="All your agents. Used only when an agent asks for it, or always available in every terminal." load={secrets} version={version} open={() => navigate("secrets")} />
            <LinkRow label="GitHub access" description="All your agents. They can clone your private repositories and push." version={version} open={() => openSettings("git")}>
                {settings && <span className="text-xs text-muted-foreground">{settings.github ? `Connected as ${settings.github.login}` : "Not connected"}</span>}
            </LinkRow>
            <LinkRow label="Skills and MCP servers" description="Instructions and tools. The count is for all your projects; a project can add its own." load={skills} version={version} open={() => navigate("skills")} />
            <LinkRow label="Plugins" description="Screens, task sources and services added to Floq, for the whole runtime or only for you." version={version} open={() => openSettings("plugins")}>
                {/* An empty list also means it could not be read: say nothing instead of "0 on". */}
                {all.length > 0 && <span className="text-xs text-muted-foreground">{plugins.map((p) => p.name).join(", ") || "None on"}</span>}
            </LinkRow>
            <LinkRow label="Subagents" description="Whether agents recruit others, and how many can run." version={version} open={() => openSettings("agents")} />
        </>
    );
}
