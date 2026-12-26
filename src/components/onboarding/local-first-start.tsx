import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { IconCheck, IconRobot } from "@/components/icons";
import { AppDialog, StatusPill } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import IconBrandGemini from "@/components/ui/brand/IconBrandGemini";
import IconBrandOpencode from "@/components/ui/brand/IconBrandOpencode";
import ConnectProviderDialog from "@/components/settings/connect-provider-dialog";
import { useBots } from "@/lib/bots-store";
import { FirstBot } from "./first-bot";
import { useProviderStatus } from "@/components/settings/use-provider-status";
import { isLocalMode, LOCAL_FIRST_START_KEY, OPENCODE_KEYS, shouldShowLocalFirstStart } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { LoginProviderId } from "@/lib/runtime/types";

export function markLocalFirstStartDone(): void {
    try { localStorage.setItem(LOCAL_FIRST_START_KEY, "1"); } catch { /* ignore */ }
}

export function isLocalFirstStartDone(): boolean {
    try { return localStorage.getItem(LOCAL_FIRST_START_KEY) === "1"; } catch { return false; }
}

const LOGINS: { id: LoginProviderId; label: string; description: string; icon: ReactNode }[] = [
    { id: "claude", label: "Claude", description: "Claude Pro or Max subscription", icon: <IconBrandClaude className="size-5" /> },
    { id: "codex", label: "Codex", description: "ChatGPT subscription", icon: <IconBrandCodex className="size-5" /> },
    // Gemini runs through Google's Antigravity CLI, the name the rest of the app uses.
    { id: "antigravity", label: "Gemini", description: "Google account, through Antigravity", icon: <IconBrandGemini className="size-5" /> },
];

function ProviderRow({ icon, label, description, connected, action, children }: {
    icon: ReactNode;
    label: string;
    description: string;
    connected: boolean;
    action: ReactNode;
    children?: ReactNode;
}) {
    return (
        <li className="flex flex-col gap-3 rounded-xl bg-panel p-3.5">
            <div className="flex items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center" aria-hidden="true">{icon}</span>
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">{description}</p>
                </div>
                {connected ? (
                    <span className="flex shrink-0 items-center gap-1.5">
                        <StatusPill ok>Connected</StatusPill>
                        <IconCheck className="size-4 text-emerald-500" aria-hidden="true" />
                    </span>
                ) : action}
            </div>
            {children}
        </li>
    );
}

/** OpenCode has no login of its own: it uses a model provider's API key, kept in the vault. */
function OpencodeKeyForm({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
    const client = useClient();
    const [name, setName] = useState<string>(OPENCODE_KEYS[0].name);
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save(event: FormEvent) {
        event.preventDefault();
        const key = value.trim();
        if (!key || busy) return;
        setBusy(true);
        setError(null);
        try {
            await client.putSecret(name, { value: key, description: "Model access for OpenCode", expose: "env" });
            setValue("");
            window.dispatchEvent(new Event("floq:vault-changed"));
            onSaved();
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <form onSubmit={(event) => void save(event)} noValidate className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
                <Label htmlFor="opencode-key-provider">Service</Label>
                <Select value={name} onValueChange={setName}>
                    <SelectTrigger id="opencode-key-provider" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        {OPENCODE_KEYS.map((key) => <SelectItem key={key.name} value={key.name}>{key.label}</SelectItem>)}
                    </SelectContent>
                </Select>
            </div>
            <div className="flex flex-col gap-1.5">
                <Label htmlFor="opencode-key">API key</Label>
                <PasswordInput
                    id="opencode-key"
                    autoComplete="off"
                    autoFocus
                    value={value}
                    aria-invalid={error !== null}
                    aria-describedby={error ? "opencode-key-error" : "opencode-key-note"}
                    onChange={(e) => { setValue(e.target.value); setError(null); }}
                />
                {error
                    ? <p id="opencode-key-error" role="alert" className="text-sm text-destructive">{error}</p>
                    : <p id="opencode-key-note" className="text-xs text-muted-foreground">Saved in your vault and available in every terminal.</p>}
            </div>
            <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
                <Button type="submit" size="sm" disabled={busy || !value.trim()}>
                    {busy && <Spinner />}
                    Save key
                </Button>
            </div>
        </form>
    );
}

/** One-time step after Floq is set up on this computer: connect as many providers as wanted, or none. */
export function LocalFirstStart({ onDone }: { onDone: (connected: boolean) => void }) {
    const { client } = useRuntime();
    const { status, unsupported, failed, reload } = useProviderStatus();
    const [connecting, setConnecting] = useState<LoginProviderId | null>(null);
    const [addingKey, setAddingKey] = useState(false);
    const [opencodeReady, setOpencodeReady] = useState(false);

    useEffect(() => {
        if (!client) return;
        let active = true;
        void client.secrets()
            .then((secrets) => {
                if (active) setOpencodeReady(secrets.some((s) => s.expose === "env" && OPENCODE_KEYS.some((key) => key.name === s.name)));
            })
            .catch(() => { /* the row then offers to add a key, which reports its own error */ });
        return () => { active = false; };
    }, [client]);

    const anyConnected = opencodeReady || LOGINS.some(({ id }) => status?.[id]?.connected);

    return (
        <>
            <AppDialog
                open
                onOpenChange={(open) => { if (!open) onDone(anyConnected); }}
                icon={<IconRobot />}
                title="Connect your agents"
                description="Connect the ones you use. You can add more later in Settings."
                footer={<Button variant={anyConnected ? undefined : "secondary"} onClick={() => onDone(anyConnected)}>{anyConnected ? "Continue" : "Skip for now"}</Button>}
            >
                <div data-testid="local-first-start" className="flex flex-col gap-3">
                    {(failed || unsupported) && (
                        <div role="alert" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                            Could not check what is connected.
                            <Button variant="secondary" size="sm" onClick={() => void reload()}>Retry</Button>
                        </div>
                    )}
                    <ul className="flex flex-col gap-2">
                        {LOGINS.map(({ id, label, description, icon }) => (
                            <ProviderRow
                                key={id}
                                icon={icon}
                                label={label}
                                description={description}
                                connected={status?.[id]?.connected === true}
                                action={
                                    <Button size="sm" variant="secondary" aria-label={`Connect ${label}`} onClick={() => setConnecting(id)}>
                                        Connect
                                    </Button>
                                }
                            />
                        ))}
                        <ProviderRow
                            icon={<IconBrandOpencode className="size-5" />}
                            label="OpenCode"
                            description="An API key from OpenRouter or OpenCode Zen"
                            connected={opencodeReady}
                            action={!addingKey && (
                                <Button size="sm" variant="secondary" aria-label="Add an API key for OpenCode" onClick={() => setAddingKey(true)}>
                                    Add key
                                </Button>
                            )}
                        >
                            {addingKey && !opencodeReady && (
                                <OpencodeKeyForm
                                    onCancel={() => setAddingKey(false)}
                                    onSaved={() => { setAddingKey(false); setOpencodeReady(true); }}
                                />
                            )}
                        </ProviderRow>
                    </ul>
                </div>
            </AppDialog>
            {connecting && <ConnectProviderDialog provider={connecting} open onOpenChange={(open) => { if (!open) setConnecting(null); }} />}
        </>
    );
}

/**
 * Root-level host of the first-start step. Runs before AutoApproveNotice; on a server, after it was answered, or when a
 * provider was already connected it reports settled at once.
 */
export function LocalFirstStartHost({ onSettled }: { onSettled: (settled: boolean) => void }) {
    const { user, info, infoState } = useRuntime();
    const onThisComputer = isLocalOwner(user) || isLocalMode(info?.server.capabilities);
    const { status, unsupported, failed } = useProviderStatus();
    const [dismissed, setDismissed] = useState(() => isLocalFirstStartDone());
    // Decided once: connecting the first provider must not close the step before the others.
    const shown = useRef(false);

    const providerChecked = unsupported || failed || status !== null;
    const hasProvider = Boolean(status && Object.values(status).some((entry) => entry?.connected));
    const infoResolved = infoState !== "loading";
    if (infoResolved && providerChecked && shouldShowLocalFirstStart({ onThisComputer, hasProvider, dismissed })) shown.current = true;
    const show = shown.current && !dismissed;
    // Then the first bot: only with something to run it on, on a runtime that knows bots, and when there is none yet.
    const { supported, loaded, bots } = useBots();
    const [meet, setMeet] = useState(false);
    const [waited, setWaited] = useState(false);
    useEffect(() => {
        if (!meet) return;
        const timer = window.setTimeout(() => setWaited(true), 4000);
        return () => window.clearTimeout(timer);
    }, [meet]);
    const undecided = meet && supported !== false && !loaded && !waited;
    const showBot = meet && supported === true && loaded && bots.length === 0;
    const settled = !undecided && !showBot && infoResolved && (!onThisComputer || dismissed || (providerChecked && hasProvider && !show));

    useEffect(() => {
        onSettled(settled);
    }, [onSettled, settled]);

    if (showBot) return <FirstBot onDone={() => setMeet(false)} />;
    if (!show) return null;
    return (
        <LocalFirstStart
            onDone={(connected) => {
                setMeet(connected);
                markLocalFirstStartDone();
                setDismissed(true);
            }}
        />
    );
}
