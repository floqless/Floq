import { useEffect, useRef, useState } from "react";
import { IconArrowsExchange } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/app-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import { acpAgentsToModelChoices } from "@/lib/acp-agents";
import { ACP_RELEASED, type AgentProviderId, type ClaudeAccount, type CodexAccount, type SessionSummary } from "@/lib/runtime/types";
import { cn } from "cn";
import ModelSelect, { normalizeModels } from "./model-select";
import { PROVIDER_LABEL, ProviderIcon } from "./provider";
import { useAcpAgents } from "./use-acp-agents";
import { useUsableProviders } from "./use-usable-providers";

const PROVIDERS: AgentProviderId[] = ["claude", "codex", "opencode", "antigravity", ...(ACP_RELEASED ? ["acp" as const] : [])];
const PRIMARY_CODEX_ACCOUNT = "primary";

export default function SessionProviderSwitch({ session, compact = false }: { session: SessionSummary; compact?: boolean }) {
    const { info } = useRuntime();
    const [open, setOpen] = useState(false);
    const [switching, setSwitching] = useState(false);

    if (session.provider === "shell" || session.archived || !info?.server.capabilities?.includes("session-provider-switch")) return null;

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!switching) setOpen(next); }}>
            <DialogTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size={compact ? "icon-xs" : "xs"}
                    className="nodrag nopan shrink-0"
                    aria-label={`Switch provider for ${session.title}`}
                    title={`Switch provider · ${PROVIDER_LABEL[session.provider]}`}
                >
                    <ProviderIcon provider={session.provider} className="size-3.5" />
                    {!compact && <span>{PROVIDER_LABEL[session.provider]}</span>}
                </Button>
            </DialogTrigger>
            <DialogContent
                className="sm:max-w-md"
                showCloseButton={!switching}
                onEscapeKeyDown={(event) => { if (switching) event.preventDefault(); }}
                onInteractOutside={(event) => { if (switching) event.preventDefault(); }}
            >
                {open && (
                    <ProviderSwitchForm
                        key={session.id}
                        session={session}
                        currentProvider={session.provider}
                        switching={switching}
                        setSwitching={setSwitching}
                        close={() => setOpen(false)}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

function ProviderSwitchForm({ session, currentProvider, switching, setSwitching, close }: {
    session: SessionSummary;
    currentProvider: AgentProviderId;
    switching: boolean;
    setSwitching: (switching: boolean) => void;
    close: () => void;
}) {
    const { client, info, upsertSession, refresh } = useRuntime();
    const { loading, usable, status, unsupported, failed, reload } = useUsableProviders();
    const [provider, setProvider] = useState(currentProvider);
    const { agents: acpAgents, loading: acpLoading } = useAcpAgents(
        provider === "acp" || currentProvider === "acp" || Boolean(info?.server.providers.includes("acp")),
    );
    const [model, setModel] = useState("");
    const [codexAccountId, setCodexAccountId] = useState("");
    const [claudeAccount, setClaudeAccount] = useState<ClaudeAccount>();
    const [codexAccounts, setCodexAccounts] = useState<CodexAccount[]>();
    const [codexAccountsError, setCodexAccountsError] = useState(false);
    const [accountFetchAttempt, setAccountFetchAttempt] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [busyOnServer, setBusyOnServer] = useState(false);
    const submitting = useRef(false);
    const currentCodexAccountId = session.codexAccountId ?? PRIMARY_CODEX_ACCOUNT;

    useEffect(() => {
        if (!client) return;
        let active = true;
        void client.claudeAccounts().then((accounts) => {
            if (active) setClaudeAccount(accounts.find((account) => account.active && account.status === "connected"));
        }).catch(() => undefined);
        return () => { active = false; };
    }, [client]);

    useEffect(() => {
        if (!client) return;
        let active = true;
        void client.codexAccounts().then((accounts) => {
            if (active) setCodexAccounts(accounts);
        }).catch(() => {
            if (active) setCodexAccountsError(true);
        });
        return () => { active = false; };
    }, [client, accountFetchAttempt]);

    const connectedCodexAccounts = codexAccounts?.filter((account) => account.state === "connected") ?? [];
    const selectedCodexAccount = connectedCodexAccounts.find((account) => account.id ===
        (codexAccountId || (currentProvider === "codex" ? currentCodexAccountId : "")));
    const currentCodexAccount = codexAccounts?.find((account) => account.id === currentCodexAccountId);
    const accountChange = provider === "codex" && currentProvider === "codex" &&
        selectedCodexAccount && selectedCodexAccount.id !== currentCodexAccountId;
    const providerChange = provider !== currentProvider;
    const pendingAction = session.activity === "waiting-for-input";
    // The runtime reads the turn live, so it can know the agent is working before this list does.
    const sessionBusy = session.state === "starting" || session.activity === "working" || busyOnServer;
    const canForce = Boolean(info?.server.capabilities?.includes("session-provider-switch-force"));
    const force = sessionBusy && canForce;
    const holdMessage = sessionBusy
        ? canForce
            ? "This agent is still working. Forcing the switch interrupts its current turn; send it a message afterwards to continue."
            : "This agent is still working on its current turn. Update the runtime to be able to force the switch."
        : "This agent is waiting at a permission or choice prompt. Switching will dismiss it.";
    const models = provider === "acp"
        ? acpAgentsToModelChoices(acpAgents)
        : normalizeModels(info?.providers.find((entry) => entry.id === provider)?.models);

    function readiness(id: AgentProviderId): { ready: boolean; detail: string; checking?: boolean } {
        const entry = info?.providers.find((entry) => entry.id === id);
        if (id === "acp") {
            if (!info?.server.providers.includes(id)) {
                return { ready: false, detail: "Unavailable on this runtime" };
            }
            if (!entry?.available) {
                return { ready: false, detail: "No ACP agents installed" };
            }
            if (acpLoading) return { ready: false, detail: "Checking ACP agents…", checking: true };
            const installedCount = acpAgents.filter((agent) => agent.installed).length;
            return {
                ready: true,
                detail: installedCount > 0 ? `${installedCount} ${installedCount === 1 ? "agent" : "agents"} installed` : "Ready",
            };
        }
        if (!entry?.available || !info?.server.providers.includes(id)) {
            return { ready: false, detail: "CLI unavailable on this runtime" };
        }
        if (id === "codex") {
            if (codexAccountsError) return { ready: false, detail: "Couldn't load accounts" };
            if (!codexAccounts) return { ready: false, detail: "Checking accounts…", checking: true };
            return connectedCodexAccounts.length
                ? { ready: true, detail: currentProvider === "codex" && currentCodexAccount
                    ? `${currentCodexAccount.label}${currentCodexAccount.state === "disconnected" ? " · disconnected" : ""}`
                    : `${connectedCodexAccounts.length} connected ${connectedCodexAccounts.length === 1 ? "account" : "accounts"}` }
                : { ready: false, detail: "Connect a Codex account in Settings" };
        }
        if (id === "opencode") {
            return entry.apiKeyConfigured === false
                ? { ready: false, detail: "Configure provider credentials" }
                : { ready: true, detail: "Uses configured model credentials" };
        }
        const googleConnected = status?.antigravity?.connected ?? entry.oauthConnected;
        if (id === "antigravity" && (entry.apiKeyConfigured || googleConnected)) {
            const detail = googleConnected
                ? entry.apiKeyConfigured ? "Google sign-in and Gemini API key configured" : "Google account connected"
                : "Gemini API key configured";
            return { ready: true, detail };
        }
        if (failed && !usable.includes(id)) return { ready: false, detail: "Couldn't check sign-in status" };
        if (loading) return { ready: false, detail: "Checking readiness…", checking: true };
        if (!usable.includes(id)) {
            if (id === "antigravity") return { ready: false, detail: "Connect Google or configure a Gemini API key" };
            return { ready: false, detail: "Connect a Claude account in Settings" };
        }
        const plan = claudeAccount?.plan ?? status?.claude?.plan;
        const label = claudeAccount?.label ?? (unsupported ? "Configured credentials" : "Connected Claude account");
        return { ready: true, detail: plan ? `${label} · ${plan}` : label };
    }

    const canSwitch = Boolean(client && readiness(provider).ready && (!sessionBusy || canForce) && !switching &&
        (providerChange || accountChange) && (provider !== "codex" || selectedCodexAccount));

    function chooseProvider(next: AgentProviderId) {
        if (next === provider) return;
        setProvider(next);
        setModel("");
        setError(null);
    }

    async function submit() {
        if (!canSwitch || !client || submitting.current) return;
        submitting.current = true;
        setSwitching(true);
        setError(null);
        try {
            const switched = await client.switchAgentProvider(session.id, {
                provider,
                ...(providerChange ? { model: models.some((entry) => entry.value === model) ? model || null : null } : {}),
                ...(provider === "codex" && selectedCodexAccount ? { codexAccountId: selectedCodexAccount.id } : {}),
                ...(force ? { force: true } : {}),
            });
            upsertSession(switched);
            void refresh(); // reconcile with the server: other views read the same list
            close();
        } catch (failure) {
            setError(errorMessage(failure));
            if (failure instanceof RuntimeError && failure.code === "session_busy") setBusyOnServer(true);
            void refresh();
            void reload();
            if (provider === "codex") setAccountFetchAttempt((attempt) => attempt + 1);
        } finally {
            submitting.current = false;
            setSwitching(false);
        }
    }

    function retryAccounts() {
        setCodexAccountsError(false);
        setAccountFetchAttempt((attempt) => attempt + 1);
    }

    return (
        <>
            <DialogHeader className="pr-8">
                <DialogTitle>Switch provider</DialogTitle>
                <DialogDescription>Choose a provider or Codex account for {session.title}.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
                <div className="grid gap-2" role="group" aria-label="Agent providers">
                    {PROVIDERS.map((id) => {
                        const { ready, detail, checking } = readiness(id);
                        return (
                            <button
                                key={id}
                                type="button"
                                aria-pressed={provider === id}
                                disabled={switching || (!ready && id !== currentProvider)}
                                onClick={() => chooseProvider(id)}
                                className={cn(
                                    "flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
                                    provider === id ? "border-primary bg-primary/5" : "border-border enabled:hover:bg-muted/60",
                                )}
                            >
                                <span aria-hidden="true"><ProviderIcon provider={id} /></span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium">{PROVIDER_LABEL[id]}</span>
                                    <span className="block text-xs text-muted-foreground">{detail}</span>
                                </span>
                                {(id === currentProvider || !checking) && <Badge variant={ready || id === currentProvider ? "secondary" : "outline"}>
                                    {id === currentProvider ? "Current" : ready ? "Ready" : "Unavailable"}
                                </Badge>}
                            </button>
                        );
                    })}
                </div>
                {(codexAccountsError || failed) && <div className="flex flex-wrap gap-2">
                    {codexAccountsError && <Button type="button" size="sm" variant="secondary" onClick={retryAccounts} disabled={switching}>Retry loading Codex accounts</Button>}
                    {failed && <Button type="button" size="sm" variant="secondary" onClick={() => void reload()} disabled={switching}>Retry checking sign-in</Button>}
                </div>}
                {provider === "codex" && connectedCodexAccounts.length > 0 && (
                    <div className="grid gap-2">
                        <Label htmlFor="switch-codex-account">Codex account</Label>
                        <Select value={selectedCodexAccount?.id ?? ""} onValueChange={(id) => { setCodexAccountId(id); setError(null); }} disabled={switching}>
                            <SelectTrigger id="switch-codex-account" className="w-full">
                                <SelectValue placeholder="Select an account" />
                            </SelectTrigger>
                            <SelectContent>
                                {connectedCodexAccounts.map((account) => (
                                    <SelectItem key={account.id} value={account.id}>
                                        {account.label}{account.plan ? ` · ${account.plan}` : ""}
                                        {currentProvider === "codex" && currentCodexAccountId === account.id ? " (current)" : ""}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}
                {providerChange && (models.length > 0 || provider === "acp") && (
                    <div className="grid gap-2">
                        <span className="text-sm font-medium">{provider === "acp" ? "ACP agent" : "Model"}</span>
                        <ModelSelect
                            options={models}
                            provider={provider}
                            value={model}
                            onChange={setModel}
                            disabled={switching}
                            label={provider === "acp" ? "ACP agent" : "Model"}
                        />
                    </div>
                )}
                <p className="text-sm text-muted-foreground">
                    {providerChange
                        ? "This restarts the agent in the same workspace and starts a new conversation. Floq keeps the previous conversation’s record and includes a summary in the handoff when available."
                        : provider === "codex"
                            ? "Changing accounts restarts this agent and resumes its Codex conversation when available."
                            : "Choose a different provider to restart this agent in the same workspace."}
                </p>
                {(sessionBusy || pendingAction) && <p className="text-sm text-muted-foreground" role="status">{holdMessage}</p>}
                {error && <ErrorBanner>{error}</ErrorBanner>}
            </div>
            <DialogFooter>
                <Button type="button" variant="secondary" onClick={close} disabled={switching}>Cancel</Button>
                <Button type="button" variant={force ? "destructive" : "primary"} onClick={() => void submit()} disabled={!canSwitch}>
                    {switching ? <Spinner /> : <IconArrowsExchange />}
                    {switching ? "Switching…" : force ? "Force switch" : pendingAction ? "Switch anyway" : "Switch and restart"}
                </Button>
            </DialogFooter>
        </>
    );
}
