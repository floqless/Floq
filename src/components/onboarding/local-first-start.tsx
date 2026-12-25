import { useEffect, useRef, useState } from "react";
import { IconArrowRight, IconDeviceLaptop, IconServer } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useProviderStatus } from "@/components/settings/use-provider-status";
import { CONNECT_TO_SERVER_NOTE, isLocalMode, LOCAL_FIRST_START_KEY, shouldShowLocalFirstStart } from "@/lib/local-mode";
import { useRuntime } from "@/lib/runtime/store";

export function markLocalFirstStartDone(): void {
    try { localStorage.setItem(LOCAL_FIRST_START_KEY, "1"); } catch { /* ignore */ }
}

export function isLocalFirstStartDone(): boolean {
    try { return localStorage.getItem(LOCAL_FIRST_START_KEY) === "1"; } catch { return false; }
}

export interface LocalFirstStartProps {
    onConnectProvider: () => void;
    onSkip: () => void;
    onConnectServer: () => void;
}

/**
 * Short one-time setup shown in local mode before any provider is configured.
 * Offers Providers, Skip for now, and Connect to a server.
 */
export function LocalFirstStart({ onConnectProvider, onSkip, onConnectServer }: LocalFirstStartProps) {
    return (
        <section
            aria-labelledby="local-first-start-title"
            data-testid="local-first-start"
            className="mx-auto flex w-full max-w-lg flex-col gap-6 rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8"
        >
            <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary" aria-hidden="true">
                    <IconDeviceLaptop className="size-5" />
                </div>
                <div className="min-w-0">
                    <h1 id="local-first-start-title" className="text-xl font-semibold tracking-tight">
                        Connect your first agent
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Floq is running on this computer with no account needed. Connect a provider so agents can start working.
                    </p>
                </div>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
                <Button type="button" onClick={onConnectProvider} className="sm:flex-1">
                    Connect a provider
                    <IconArrowRight className="size-4" aria-hidden="true" />
                </Button>
                <Button type="button" variant="outline" onClick={onSkip}>
                    Skip for now
                </Button>
            </div>

            <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">{CONNECT_TO_SERVER_NOTE}</p>
                <Button type="button" variant="ghost" size="sm" onClick={onConnectServer} className="shrink-0 self-start sm:self-auto">
                    <IconServer className="size-4" aria-hidden="true" />
                    Connect to a server
                </Button>
            </div>
        </section>
    );
}

/**
 * Root-level host for the one-time local-mode first-start dialog.
 * Runs before AutoApproveNotice; in server mode or after completion/provider connection it immediately reports settled.
 */
export function LocalFirstStartHost({ onSettled }: { onSettled: (settled: boolean) => void }) {
    const { info, online, connectionState, settingsOpen, openSettings, requestServerChange } = useRuntime();
    const localMode = isLocalMode(info?.server.capabilities);
    const { status, unsupported, failed } = useProviderStatus();
    const [dismissed, setDismissed] = useState(() => isLocalFirstStartDone());
    const [connectingProvider, setConnectingProvider] = useState(false);
    const sawSettingsOpen = useRef(false);

    const providerChecked = unsupported || failed || status !== null;
    const hasProvider = Boolean(status && Object.values(status).some((entry) => entry?.connected));
    const show = !connectingProvider && shouldShowLocalFirstStart({ localMode, hasProvider, dismissed }) && providerChecked;
    const infoResolved = Boolean(info) || connectionState === "failed" || !online;
    const settled = infoResolved && (!localMode || dismissed || (providerChecked && hasProvider));

    useEffect(() => {
        if (!connectingProvider) {
            sawSettingsOpen.current = false;
            return;
        }
        if (settingsOpen) {
            sawSettingsOpen.current = true;
        } else if (sawSettingsOpen.current) {
            sawSettingsOpen.current = false;
            if (!hasProvider) setConnectingProvider(false);
        }
    }, [connectingProvider, settingsOpen, hasProvider]);

    useEffect(() => {
        if (localMode && !dismissed && providerChecked && hasProvider) {
            markLocalFirstStartDone();
            setDismissed(true);
            setConnectingProvider(false);
        }
    }, [localMode, dismissed, providerChecked, hasProvider]);

    useEffect(() => {
        onSettled(settled);
    }, [onSettled, settled]);

    function finish(action?: () => void) {
        markLocalFirstStartDone();
        setDismissed(true);
        action?.();
    }

    if (!show) return null;

    return (
        <Dialog open onOpenChange={(open) => { if (!open) finish(); }}>
            <DialogContent showCloseButton={false} className="max-w-lg border-0 bg-transparent p-0 shadow-none">
                <DialogTitle className="sr-only">Connect your first agent</DialogTitle>
                <DialogDescription className="sr-only">
                    Floq is running on this computer with no account needed. Connect a provider so agents can start working, or skip for now.
                </DialogDescription>
                <LocalFirstStart
                    onConnectProvider={() => {
                        setConnectingProvider(true);
                        openSettings("accounts");
                    }}
                    onSkip={() => finish()}
                    onConnectServer={() => finish(() => void requestServerChange("remote"))}
                />
            </DialogContent>
        </Dialog>
    );
}
