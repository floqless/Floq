import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "cn";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { AGENT_PROVIDERS, keyedProviderReadiness, providerIsAvailable } from "@/components/agents/use-usable-providers";
import type { CodexAccount, LoginProviderId, UserSettings } from "@/lib/runtime/types";
import ConnectProviderDialog from "./connect-provider-dialog";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import { ClaudeAccountsGroup } from "./claude-accounts-group";
import { DEFAULT_USAGE_FALLBACK, UsageFallbackGroup } from "./usage-fallback-group";
import { useSettingsPatch } from "./use-settings-patch";
import { confirmProviderStatus, useProviderStatus } from "./use-provider-status";

const PROVIDER_SUBTITLES = {
    claude: "Claude Pro / Max subscription",
    codex: "ChatGPT subscription",
    opencode: "Model providers and API keys configured in OpenCode or supplied through your vault.",
    antigravity: "Google account (Gemini subscription)",
};

export default function AccountsSection({ settings, onChange }: { settings: UserSettings; onChange: (settings: UserSettings) => void }) {
    const client = useClient();
    const { info, openSettings } = useRuntime();
    const patch = useSettingsPatch(settings, onChange);
    const { status, unsupported, failed, reload } = useProviderStatus();
    const [connecting, setConnecting] = useState<{ id: LoginProviderId; addAccount?: boolean } | null>(null);
    const [busy, setBusy] = useState<LoginProviderId | null>(null);
    const [codexAccounts, setCodexAccounts] = useState<CodexAccount[] | null>(null);
    const [accountsRevision, setAccountsRevision] = useState(0);
    const [confirmCodexLogout, setConfirmCodexLogout] = useState(false);
    const codexConnected = status?.codex?.connected;
    const fallback = settings.usageFallback ?? DEFAULT_USAGE_FALLBACK;
    const codexFallback = fallback.codexAccounts ?? { enabled: true, slots: [] };

    useEffect(() => {
        let current = true;
        void (async () => {
            try {
                const list = await client.codexAccounts();
                if (current) setCodexAccounts(list);
            } catch {
                if (current) setCodexAccounts(null);
            }
        })();
        return () => { current = false; };
    }, [client, accountsRevision, codexConnected]);

    async function disconnect(id: LoginProviderId) {
        setBusy(id);
        try {
            await client.providerLogout(id);
            confirmProviderStatus(client, id, { connected: false });
            if (id === "codex") {
                if (codexAccounts !== null) setCodexAccounts([]);
                setAccountsRevision((value) => value + 1);
            }
            window.dispatchEvent(new Event("floq:vault-changed"));
            toast.success("Disconnected");
        } catch (e) {
            toast.error("Could not disconnect", { description: errorMessage(e) });
        } finally {
            setBusy(null);
        }
    }

    const multipleCodexAccounts = (codexAccounts?.length ?? 0) > 1;

    return (
        <SettingsPage title="LLM Providers" description="Connect subscription accounts and configure the model credentials your agents use.">
            {unsupported && <p className="text-sm text-muted-foreground">Subscription status is unavailable on this runtime.</p>}
            {failed && (
                <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                    Could not refresh subscription status.
                    <Button variant="outline" size="sm" onClick={() => void reload()}>Retry</Button>
                </div>
            )}
            <SettingsGroup title="Providers">
                {AGENT_PROVIDERS.map((id) => {
                    const installed = info ? providerIsAvailable(info, id) : id === "claude" || id === "codex";
                    const keyed = id === "opencode" || id === "antigravity" ? keyedProviderReadiness(info, id, status?.antigravity?.connected) : null;
                    const login = id === "opencode" ? undefined : status?.[id];
                    const connected = login?.connected ?? (id === "antigravity" && info?.providers.some((entry) => entry.id === id && entry.oauthConnected));
                    const ready = keyed?.usable ?? (installed && connected === true);
                    const label = keyed?.label ?? (!installed ? "Unavailable on this runtime" : login?.connected
                        ? "Connected" + (login.plan ? " · " + login.plan : "")
                        : login ? "Not connected" : failed || unsupported ? "Status unavailable" : "Checking…");
                    const subtitle = PROVIDER_SUBTITLES[id];
                    const canDisconnect = connected || (id === "codex" && Boolean(codexAccounts?.length));

                    return (
                        <SettingRow
                            key={id}
                            settingId={{
                                claude: "accounts-claude",
                                codex: "accounts-codex",
                                opencode: "accounts-opencode",
                                antigravity: "accounts-antigravity-google",
                            }[id]}
                            label={<span className="flex items-center gap-2"><ProviderIcon provider={id} className="size-[18px]" />{PROVIDER_LABEL[id]}</span>}
                            description={
                                <span className="flex flex-col gap-1">
                                    <span>{id === "antigravity" ? <><span>{subtitle}</span> or <code>GEMINI_API_KEY</code> from your vault.</> : subtitle}</span>
                                    <span className="flex items-center gap-1.5">
                                        <span className={cn("size-2 rounded-full", ready ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                                        {label}
                                    </span>
                                </span>
                            }
                        >
                            {keyed && installed && (
                                <Button variant="outline" size="sm" onClick={() => openSettings("vault")}>Open vault</Button>
                            )}
                            {id !== "opencode" && installed && (
                                <>
                                    {!connected && (
                                        <Button size="sm" disabled={!status || unsupported || busy !== null} onClick={() => setConnecting({ id })}>
                                            {id === "antigravity" ? "Sign in with Google" : "Connect"}
                                        </Button>
                                    )}
                                    {canDisconnect && (
                                        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => {
                                            if (id === "codex" && multipleCodexAccounts) setConfirmCodexLogout(true);
                                            else void disconnect(id);
                                        }}>
                                            {busy === id && <Spinner />}
                                            {id === "codex" && multipleCodexAccounts ? "Disconnect all" : "Disconnect"}
                                        </Button>
                                    )}
                                </>
                            )}
                        </SettingRow>
                    );
                })}
            </SettingsGroup>
            {status?.claude?.connected && !unsupported && <ClaudeAccountsGroup onChanged={() => void reload()} />}
            {codexAccounts !== null && (codexAccounts.length > 0 || codexConnected) && (
                <SettingsGroup title="Codex accounts">
                    <div role="list" aria-label="Linked Codex accounts" className="divide-y divide-border">
                        {codexAccounts.map((account) => (
                            <div key={account.id} role="listitem" className="flex items-center justify-between gap-3 px-4 py-3">
                                <div className="min-w-0">
                                    <div className="truncate text-sm font-medium">{account.label}</div>
                                    <div className="text-xs text-muted-foreground">{account.id === "primary" ? "Default for new agents" : "Linked account"}{account.plan && " · " + account.plan}</div>
                                </div>
                                <span className={cn("shrink-0 text-xs", account.state === "connected" ? "text-muted-foreground" : "text-destructive")}>
                                    {account.state === "connected" ? "Connected" : "Sign in again"}
                                </span>
                            </div>
                        ))}
                    </div>
                    <SettingRow settingId="accounts-add-codex" label="Link another ChatGPT login" description="Sign in to add an account or renew a linked account.">
                        <Button size="sm" onClick={() => setConnecting({ id: "codex", addAccount: true })}>Add Codex account</Button>
                    </SettingRow>
                    <SettingRow settingId="accounts-codex-fallback" htmlFor="codex-account-fallback" label="Switch Codex accounts when limits are reached"
                        description={fallback.enabled ? "Codex agents can continue on another connected account with available usage. By default, linked accounts are tried in the order shown." : "Enable Keep agents working under Usage limits to use Codex account fallback."}>
                        <Switch id="codex-account-fallback" checked={codexFallback.enabled} disabled={!fallback.enabled} onCheckedChange={(enabled) => void patch({ usageFallback: { ...fallback, codexAccounts: { ...codexFallback, enabled } } })} />
                    </SettingRow>
                </SettingsGroup>
            )}
            <UsageFallbackGroup settings={settings} patch={patch} />
            {connecting && (
                <ConnectProviderDialog
                    provider={connecting.id}
                    addAccount={connecting.addAccount}
                    open
                    onOpenChange={(open) => !open && setConnecting(null)}
                    onConnected={() => {
                        if (connecting.id === "codex") setAccountsRevision((value) => value + 1);
                    }}
                />
            )}
            <AlertDialog open={confirmCodexLogout} onOpenChange={setConfirmCodexLogout}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Disconnect all Codex accounts?</AlertDialogTitle>
                        <AlertDialogDescription>This removes every linked Codex login from this runtime. Agents will need a connected account to start or resume.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={() => void disconnect("codex")}>Disconnect all</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsPage>
    );
}
