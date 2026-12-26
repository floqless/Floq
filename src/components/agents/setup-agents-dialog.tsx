import { useState } from "react";
import { IconCheck, IconRobot } from "@/components/icons";
import { AppDialog, StatusPill } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { useRuntime } from "@/lib/runtime/store";
import ConnectProviderDialog from "@/components/settings/connect-provider-dialog";
import type { LoginProviderId } from "@/lib/runtime/types";
import { cn } from "cn";
import { PROVIDER_LABEL, ProviderIcon } from "./provider";
import { AGENT_PROVIDERS, keyedProviderReadiness, providerIsAvailable, useUsableProviders, type AgentProviderId } from "./use-usable-providers";

interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    preferred: AgentProviderId | "shell";
    onContinue: () => void;
}

export default function SetupAgentsDialog({ open, onOpenChange, preferred, onContinue }: Props) {
    const { info, openSettings } = useRuntime();
    const { status, unsupported, failed, usable, reload } = useUsableProviders();
    const [connecting, setConnecting] = useState<LoginProviderId | null>(null);
    const ready = preferred !== "shell" && usable.includes(preferred);

    function manageProviders() {
        onOpenChange(false);
        openSettings("accounts");
    }

    function configureAcp() {
        onOpenChange(false);
        openSettings("accounts-acp-custom");
    }

    return (
        <>
            <AppDialog
                open={open}
                onOpenChange={onOpenChange}
                icon={<IconRobot />}
                title="Set up your agents"
                description="Choose a provider to connect or configure."
                footerStart={<Button variant="link" className="px-0" onClick={manageProviders}>Manage providers</Button>}
                footer={
                    <>
                        <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
                        <Button disabled={!ready} onClick={() => {
                            onOpenChange(false);
                            onContinue();
                        }}>Continue</Button>
                    </>
                }
            >
                {unsupported && <p className="text-sm text-muted-foreground">Subscription status is unavailable on this runtime.</p>}
                {failed && (
                    <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                        Could not refresh subscription status.
                        <Button variant="secondary" size="sm" onClick={() => void reload()}>Retry</Button>
                    </div>
                )}
                <div className="flex flex-col gap-3">
                    {AGENT_PROVIDERS.map((id) => {
                        const available = usable.includes(id);
                        if (id === "acp") {
                            const acpSupported = Boolean(info?.server.providers.includes("acp"));
                            const label = available
                                ? "Ready on this runtime"
                                : acpSupported
                                    ? "No ACP agents installed"
                                    : "Unavailable on this runtime";
                            return (
                                <div key={id} className={cn("flex items-center gap-3 rounded-xl border border-border p-4", id === preferred && "bg-muted/60")}>
                                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                                        <ProviderIcon provider={id} className="size-[22px]" />
                                    </div>
                                    <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                                        <span className="text-sm font-medium">{PROVIDER_LABEL[id]}</span>
                                        <StatusPill ok={available}>{label}</StatusPill>
                                    </div>
                                    {available ? <IconCheck className="size-4 shrink-0 text-emerald-500" /> : acpSupported && (
                                        <Button size="sm" variant="secondary" onClick={configureAcp}>Configure</Button>
                                    )}
                                </div>
                            );
                        }
                        const installed = info ? providerIsAvailable(info, id) : id === "claude" || id === "codex";
                        const keyed = id === "opencode" || id === "antigravity" ? keyedProviderReadiness(info, id, status?.antigravity?.connected) : null;
                        const login = id === "opencode" ? undefined : status?.[id];
                        const label = keyed?.label ?? (!installed ? "Unavailable on this runtime" : login?.connected
                            ? "Connected" + (login.plan ? " · " + login.plan : "")
                            : login ? "Not connected" : failed || unsupported ? "Status unavailable" : "Checking…");
                        return (
                            <div key={id} className={cn("flex items-center gap-3 rounded-xl border border-border p-4", id === preferred && "bg-muted/60")}>
                                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                                    <ProviderIcon provider={id} className="size-[22px]" />
                                </div>
                                <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                                    <span className="text-sm font-medium">{PROVIDER_LABEL[id]}</span>
                                    <StatusPill ok={available}>{label}</StatusPill>
                                </div>
                                {available ? <IconCheck className="size-4 shrink-0 text-emerald-500" /> : installed && (
                                    id === "opencode" ? <Button size="sm" variant="secondary" onClick={manageProviders}>Configure</Button> :
                                        <Button size="sm" disabled={!status || unsupported} onClick={() => setConnecting(id)}>
                                            {id === "antigravity" ? "Sign in with Google" : "Connect"}
                                        </Button>
                                )}
                            </div>
                        );
                    })}
                </div>
            </AppDialog>
            {connecting && (
                <ConnectProviderDialog provider={connecting} open onOpenChange={(next) => !next && setConnecting(null)} />
            )}
        </>
    );
}
