import { isTauri } from "@tauri-apps/api/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { CONNECT_TO_SERVER_NOTE, describeLocalRuntimeState, isLocalMode } from "@/lib/local-mode";
import { LOCAL_RUNTIME_URL, isLocalRuntimeUrl, opensLocalRuntime } from "@/lib/local-runtime";
import { useRuntime } from "@/lib/runtime/store";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import LocalRuntimeGroup from "./local-runtime-group";

export default function RuntimeSection() {
    const { baseUrl, info, online, requestServerChange } = useRuntime();
    const tauri = isTauri();
    const localMode = isLocalMode(info?.server.capabilities);
    const onLocalRuntime = localMode || Boolean(baseUrl && isLocalRuntimeUrl(baseUrl, LOCAL_RUNTIME_URL));

    return (
        <SettingsPage title="Runtime" description="The Floq Runtime server this app is connected to.">
            {(tauri || localMode) && (
                <SettingsGroup title="Mode">
                    <SettingRow
                        settingId="runtime-mode-local"
                        label="Run Floq on this computer"
                        description={localMode ? describeLocalRuntimeState("running").description : "With WSL, Docker or directly on Windows, with no account."}
                    >
                        {onLocalRuntime ? (
                            <span className="text-xs font-medium text-foreground">{localMode ? "In use" : "Active"}</span>
                        ) : (
                            <Button variant="secondary" size="sm" onClick={() => void requestServerChange("local")}>
                                Use this computer
                            </Button>
                        )}
                    </SettingRow>
                    <SettingRow
                        settingId="runtime-mode-remote"
                        label="Connect to a server"
                        description={localMode ? CONNECT_TO_SERVER_NOTE : "Connect to a self-hosted Floq Runtime server by URL."}
                    >
                        {!onLocalRuntime ? (
                            <>
                                <span className="text-xs font-medium text-foreground">Active</span>
                                <Button variant="secondary" size="sm" onClick={() => void requestServerChange("remote")}>
                                    Change server
                                </Button>
                            </>
                        ) : (
                            <Button variant="secondary" size="sm" onClick={() => void requestServerChange("remote")}>
                                Connect to a server
                            </Button>
                        )}
                    </SettingRow>
                </SettingsGroup>
            )}

            <SettingsGroup title="Connection">
                <SettingRow label="Server" description={<span className="font-mono break-all">{baseUrl}</span>}>
                    <Button variant="secondary" size="sm" onClick={() => void requestServerChange("remote")}>
                        Change server
                    </Button>
                </SettingRow>
                <SettingRow label="Status" description={online ? "Reachable" : opensLocalRuntime() ? "Not running yet. Floq starts it for you." : "Can't reach the runtime. Retrying..."}>
                    <span
                        aria-label={online ? "Online" : "Offline"}
                        className={cn("size-2.5 rounded-full", online ? "bg-emerald-500" : "bg-destructive")}
                    />
                </SettingRow>
            </SettingsGroup>

            {tauri && <LocalRuntimeGroup />}

            {info && (
                <>
                    <SettingsGroup title="Server">
                        <SettingRow label="Version">
                            <span className="text-sm text-muted-foreground">{info.server.version}</span>
                        </SettingRow>
                        <SettingRow label="Started">
                            <span className="text-sm text-muted-foreground">{new Date(info.server.startedAt).toLocaleString()}</span>
                        </SettingRow>
                        {info.server.timeZone && (
                            <SettingRow settingId="runtime-time-zone" label="Time zone" description={`Server time zone: ${info.server.timeZone.zone} (${info.server.timeZone.source === "system" ? "from the server's clock" : "from " + info.server.timeZone.source})`}>
                                <span className="text-sm text-muted-foreground">{info.server.timeZone.zone}</span>
                            </SettingRow>
                        )}
                        <SettingRow label="Active sessions" description="Running terminals out of the server's limit.">
                            <span className="text-sm tabular-nums text-muted-foreground">
                                {info.server.activeSessions} / {info.server.maxSessions}
                            </span>
                        </SettingRow>
                    </SettingsGroup>

                    <SettingsGroup title="Providers">
                        {info.providers.map((provider) => (
                            <SettingRow
                                key={provider.id}
                                label={provider.label}
                                description={<span className="font-mono">{provider.command}</span>}
                            >
                                {provider.version && <span className="text-xs text-muted-foreground">{provider.version}</span>}
                                <Badge variant={provider.available ? "default" : "secondary"}>
                                    {provider.available ? "available" : "not found"}
                                </Badge>
                            </SettingRow>
                        ))}
                    </SettingsGroup>
                </>
            )}
        </SettingsPage>
    );
}
