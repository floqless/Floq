import { IconArrowRight, IconDeviceLaptop, IconServer } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { CONNECT_TO_SERVER_NOTE, LOCAL_FIRST_START_KEY } from "@/lib/local-mode";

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
