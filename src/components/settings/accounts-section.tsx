import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "cn";
import { normalizeModels } from "@/components/agents/model-select";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { useAcpAgents } from "@/components/agents/use-acp-agents";
import { keyedProviderReadiness, providerIsAvailable } from "@/components/agents/use-usable-providers";
import {
    PROVIDER_TABS,
    mergeProviderAccounts,
    providerTabForSettingId,
    type MergedProviderAccount,
    type ProviderTabId,
} from "@/lib/provider-usage";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import { useCachedResource, usageCacheFor } from "@/lib/usage-cache";
import type { AntigravityAccount, ClaudeAccount, CodexAccount, LoginProviderId, UserSettings } from "@/lib/runtime/types";
import { SETTING_FOCUS_EVENT, peekSettingFocus } from "@/lib/settings-index";
import { AcpAgentsGroup } from "./acp-agents-group";
import ConnectProviderDialog from "./connect-provider-dialog";
import { ProviderAccountsList } from "./provider-accounts-list";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import { InlineUsageFallbackRows } from "./usage-fallback-group";
import { fallbackChains, fallbackValue } from "./usage-fallback-model";
import { confirmProviderStatus, useProviderStatus } from "./use-provider-status";
import { useSettingsPatch, type SettingsChange } from "./use-settings-patch";

const TAB_LABEL: Record<ProviderTabId, string> = {
    claude: "Claude",
    codex: "Codex",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    acp: "ACP agents",
};

const PROVIDER_SUBTITLES: Record<ProviderTabId, string> = {
    claude: "Claude Pro / Max subscription",
    codex: "ChatGPT subscription",
    opencode: "Model providers and API keys configured in OpenCode or supplied through your vault.",
    antigravity: "Google account (Gemini subscription)",
    acp: "Built-in and custom ACP-compatible agent commands.",
};

function isLoginProvider(id: ProviderTabId): id is LoginProviderId {
    return id === "claude" || id === "codex" || id === "antigravity";
}

function DestinationFallbackGroup({
    provider,
    settings,
    onOpenTab,
}: {
    provider: "opencode" | "antigravity";
    settings: UserSettings;
    onOpenTab: (tab: ProviderTabId) => void;
}) {
    const chains = fallbackChains(settings.usageFallback);
    const name = TAB_LABEL[provider];
    const fromClaude = chains.value.enabled && chains.claude.some((s) => s.kind === provider && s.enabled);
    const fromCodex = chains.value.enabled && !chains.legacy && chains.codex.some((s) => s.kind === provider && s.enabled);

    return (
        <SettingsGroup title="Usage-limit fallback">
            <div className="flex flex-col gap-3 p-4">
                <p className="text-xs leading-relaxed text-muted-foreground">
                    {!chains.value.enabled
                        ? `Usage-limit fallback is currently off. Enable it under Claude or Codex to let agents fall back to ${name}.`
                        : fromClaude || fromCodex
                            ? `Agents can fall back to ${name} when ${[fromClaude && "Claude", fromCodex && "Codex"].filter(Boolean).join(" or ")} hits a usage limit.`
                            : `${name} is not enabled as a fallback target yet. Turn it on under Claude or Codex fallback chains if you want agents to continue here when a limit is hit.`}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="secondary" size="xs" onClick={() => onOpenTab("claude")}>
                        Claude fallback
                    </Button>
                    <Button type="button" variant="secondary" size="xs" onClick={() => onOpenTab("codex")}>
                        Codex fallback
                    </Button>
                </div>
            </div>
        </SettingsGroup>
    );
}

export default function AccountsSection({ settings, onChange }: { settings: UserSettings; onChange: SettingsChange }) {
    const client = useClient();
    const { info, openSettings } = useRuntime();
    const patch = useSettingsPatch(settings, onChange);
    const { status, unsupported: statusUnsupported, failed: statusFailed, reload: reloadStatus } = useProviderStatus();
    const { agents: acpAgents, loading: acpLoading } = useAcpAgents(true);

    const [tab, setTab] = useState<ProviderTabId>(() => providerTabForSettingId(peekSettingFocus()) ?? "claude");
    const [connecting, setConnecting] = useState<{ id: LoginProviderId; addAccount?: boolean; relogin?: string } | null>(null);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [claudeAccounts, setClaudeAccounts] = useState<ClaudeAccount[] | null>(null);
    const [codexAccounts, setCodexAccounts] = useState<CodexAccount[] | null>(null);
    /** Null while loading, and on a runtime that knows one Google account only. */
    const [agyAccounts, setAgyAccounts] = useState<AntigravityAccount[] | null>(null);
    const [revision, setRevision] = useState(0);
    const [confirmDisconnect, setConfirmDisconnect] = useState<LoginProviderId | null>(null);
    const [confirmRemoveAccount, setConfirmRemoveAccount] = useState<MergedProviderAccount | null>(null);

    const claudeConnected = status?.claude?.connected;
    const codexConnected = status?.codex?.connected;

    // Follow Ctrl+K settings search focus events onto the right provider tab.
    useEffect(() => {
        const syncFocus = () => {
            const target = providerTabForSettingId(peekSettingFocus());
            if (target) setTab(target);
        };
        syncFocus();
        window.addEventListener(SETTING_FOCUS_EVENT, syncFocus);
        return () => window.removeEventListener(SETTING_FOCUS_EVENT, syncFocus);
    }, []);

    // Load Claude accounts when connected or after mutations.
    useEffect(() => {
        if (typeof client.claudeAccounts !== "function") {
            setClaudeAccounts([]);
            return;
        }
        let active = true;
        void (async () => {
            try {
                const list = await client.claudeAccounts();
                if (active) setClaudeAccounts(list);
            } catch {
                if (active) setClaudeAccounts(null);
            }
        })();
        return () => { active = false; };
    }, [client, revision, claudeConnected]);

    // Load Codex accounts when connected or after mutations.
    useEffect(() => {
        if (typeof client.codexAccounts !== "function") {
            setCodexAccounts([]);
            return;
        }
        let active = true;
        void (async () => {
            try {
                const list = await client.codexAccounts();
                if (active) setCodexAccounts(list);
            } catch {
                if (active) setCodexAccounts(null);
            }
        })();
        return () => { active = false; };
    }, [client, revision, codexConnected]);

    const agyConnected = status?.antigravity?.connected;
    useEffect(() => {
        if (typeof client.antigravityAccounts !== "function") return;
        let active = true;
        client.antigravityAccounts().then((list) => { if (active) setAgyAccounts(list); }, () => { if (active) setAgyAccounts(null); });
        return () => { active = false; };
    }, [client, revision, agyConnected]);

    async function changeAgyAccount(id: string, change: () => Promise<AntigravityAccount[]>, failure: string, done?: { title: string; description?: string }) {
        setBusyKey(`antigravity:${id}`);
        try {
            setAgyAccounts(await change());
            setRevision((v) => v + 1);
            void reloadStatus();
            if (done) toast.success(done.title, { description: done.description });
        } catch (e) {
            toast.error(failure, { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    // Usage comes from the app-wide cache shared with the footer: opening this screen shows the last reading at once
    // and only refetches when it is older than a minute, on Refresh, or after an account change (revision).
    const usageResource = typeof client.providersUsageAccounts === "function" ? usageCacheFor(client).accounts : null;
    const usageState = useCachedResource(usageResource);
    const usageAccounts = usageResource ? usageState.data?.accounts ?? null : [];
    const usageLoading = usageState.loading;
    const usageUnsupported = !usageResource || (usageState.error instanceof RuntimeError && (usageState.error.status === 404 || usageState.error.status === 405));
    const usageFailed = !usageUnsupported && usageState.error != null && usageState.data === null;
    const loadUsageAccounts = useCallback(async (force = false) => {
        await usageResource?.load(force).catch(() => {});
    }, [usageResource]);

    useEffect(() => {
        void loadUsageAccounts(revision > 0);
        const onFocus = () => void loadUsageAccounts();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [loadUsageAccounts, revision]);

    async function disconnectProvider(id: LoginProviderId) {
        setBusyKey(`disconnect:${id}`);
        try {
            await client.providerLogout(id);
            confirmProviderStatus(client, id, { connected: false });
            if (id === "claude") setClaudeAccounts([]);
            if (id === "codex") setCodexAccounts([]);
            if (id === "antigravity") setAgyAccounts([]);
            setRevision((v) => v + 1);
            window.dispatchEvent(new Event("floq:vault-changed"));
            toast.success("Disconnected");
        } catch (e) {
            toast.error("Could not disconnect", { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    async function reorderClaudeAccounts(orderedSlots: string[], successToast?: string) {
        const prev = claudeAccounts;
        if (prev) {
            const bySlot = new Map(prev.map((a) => [a.slot, a]));
            const nextOptimistic = orderedSlots
                .map((slot) => bySlot.get(slot))
                .filter((a): a is ClaudeAccount => Boolean(a));
            if (nextOptimistic.length === prev.length) {
                const top = nextOptimistic[0];
                const topConnected = top?.status === "connected";
                setClaudeAccounts(
                    nextOptimistic.map((acc, index) => ({
                        ...acc,
                        active: topConnected ? index === 0 : acc.active,
                    })),
                );
            }
        }
        setBusyKey("claude:order");
        try {
            const next = await client.reorderClaudeAccounts(orderedSlots);
            setClaudeAccounts(next);
            const chains = fallbackChains(settings.usageFallback);
            const accountStep = chains.claude.find((s) => s.kind === "account");
            if (accountStep && accountStep.kind === "account" && accountStep.slots.length > 0) {
                await patch({
                    usageFallback: fallbackValue({
                        ...chains,
                        claude: chains.claude.map((s) => (s.kind === "account" ? { ...s, slots: [] } : s)),
                    }),
                });
            }
            setRevision((v) => v + 1);
            void reloadStatus();
            if (successToast) toast.success(successToast);
        } catch (e) {
            setClaudeAccounts(prev);
            toast.error("Could not update account order", { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    async function activateClaudeAccount(slot: string) {
        if (typeof client.reorderClaudeAccounts === "function" && claudeAccounts && claudeAccounts.length > 1) {
            const ordered = [slot, ...claudeAccounts.filter((a) => a.slot !== slot).map((a) => a.slot)];
            await reorderClaudeAccounts(ordered, "Active account updated");
            return;
        }
        setBusyKey(`claude:${slot}`);
        try {
            const next = await client.activateClaudeAccount(slot);
            setClaudeAccounts(next);
            setRevision((v) => v + 1);
            void reloadStatus();
            toast.success("Active account updated");
        } catch (e) {
            toast.error("Could not switch active account", { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    async function renameClaudeAccount(slot: string, label: string) {
        setBusyKey(`claude:${slot}`);
        try {
            const next = await client.renameClaudeAccount(slot, label);
            setClaudeAccounts(next);
            setRevision((v) => v + 1);
        } catch (e) {
            toast.error("Could not rename account", { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    function reorderCodexAccounts(orderedIds: string[]) {
        const chains = fallbackChains(settings.usageFallback);
        const nextCodex = chains.codex.map((step) =>
            step.kind === "account"
                ? { ...step, slots: orderedIds, ...(chains.legacy ? {} : { excluded: undefined }) }
                : step,
        );
        void patch({
            usageFallback: fallbackValue({
                ...chains,
                codex: nextCodex,
            }),
        });
    }

    async function removeAccount(account: MergedProviderAccount) {
        if (account.provider === "antigravity" && agyAccounts?.some((a) => a.id === account.id)) {
            await changeAgyAccount(account.id, () => client.removeAntigravityAccount(account.id), "Could not remove account", { title: "Account removed" });
            return;
        }
        setBusyKey(`${account.provider}:${account.id}`);
        try {
            if (account.provider === "claude") {
                const next = await client.removeClaudeAccount(account.id);
                setClaudeAccounts(next);
                if (next.length === 0) confirmProviderStatus(client, "claude", { connected: false });
                void reloadStatus();
                toast.success("Account removed");
            } else {
                await client.providerLogout(account.provider);
                confirmProviderStatus(client, account.provider, { connected: false });
                if (account.provider === "codex") setCodexAccounts([]);
                window.dispatchEvent(new Event("floq:vault-changed"));
                toast.success("Disconnected");
            }
            setRevision((v) => v + 1);
        } catch (e) {
            toast.error("Could not remove account", { description: errorMessage(e) });
        } finally {
            setBusyKey(null);
        }
    }

    const providerInstalled = (id: ProviderTabId): boolean => {
        if (!info) return id === "claude" || id === "codex" || id === "antigravity";
        return providerIsAvailable(info, id);
    };

    const providerReady = (id: ProviderTabId): boolean => {
        const installed = providerInstalled(id);
        if (!installed) return false;
        if (id === "opencode" || id === "antigravity") {
            return keyedProviderReadiness(info, id, status?.antigravity?.connected).usable;
        }
        if (id === "acp") {
            return acpAgents.some((a) => a.installed);
        }
        if (id === "codex") {
            return Boolean(status?.codex?.connected || codexAccounts?.some((a) => a.state === "connected"));
        }
        return status?.claude?.connected === true;
    };

    const connectionLabel = (id: ProviderTabId): string => {
        const installed = providerInstalled(id);
        if (id === "opencode" || id === "antigravity") {
            return keyedProviderReadiness(info, id, status?.antigravity?.connected).label;
        }
        if (id === "acp") {
            if (!installed) return "Unavailable on this runtime";
            if (acpLoading && acpAgents.length === 0) return "Checking installed agents…";
            const installedCount = acpAgents.filter((a) => a.installed).length;
            const customCount = settings.acpAgents?.length ?? 0;
            return `${installedCount} installed${customCount > 0 ? ` · ${customCount} custom` : ""}`;
        }
        if (!installed) return "Unavailable on this runtime";
        const login = status?.[id];
        if (login?.connected) return "Connected" + (login.plan ? " · " + login.plan : "");
        if (id === "codex" && codexAccounts?.some((a) => a.state === "connected")) return "Connected";
        if (login) return "Not connected";
        return statusFailed || statusUnsupported ? "Status unavailable" : "Checking…";
    };

    const chains = fallbackChains(settings.usageFallback);
    const codexAccountStep = chains.codex.find((step) => step.kind === "account");

    const rowsFor = (provider: "claude" | "codex" | "antigravity") =>
        mergeProviderAccounts({
            provider,
            usageRows: usageAccounts ?? [],
            claudeAccounts,
            codexAccounts,
            codexFallbackStep: codexAccountStep?.kind === "account" ? codexAccountStep : null,
            antigravityAccounts: agyAccounts,
            antigravityStatus: status?.antigravity ?? null,
            antigravityOauthConnected: Boolean(info?.providers.some((entry) => entry.id === "antigravity" && entry.oauthConnected)),
            usageLoadFailed: usageFailed,
            usageUnsupported,
        });

    const claudeRows = rowsFor("claude");
    const codexRows = rowsFor("codex");
    const antigravityRows = rowsFor("antigravity");

    const opencodeModels = normalizeModels(info?.providers.find((p) => p.id === "opencode")?.models).filter((m) => m.value !== "");
    const builtinAcpAgents = acpAgents.filter((a) => a.builtin);

    const jumpToTab = (target: string) => {
        if (target === "claude" || target === "codex" || target === "opencode" || target === "antigravity" || target === "acp") {
            setTab(target);
        }
    };

    const renderConnectionCard = (id: ProviderTabId) => {
        const installed = providerInstalled(id);
        const ready = providerReady(id);
        const keyed = id === "opencode" || id === "antigravity";
        const login = isLoginProvider(id) ? status?.[id] : undefined;
        const oauthConnected = login?.connected ?? (id === "antigravity" && Boolean(info?.providers.some((entry) => entry.id === "antigravity" && entry.oauthConnected)));
        const canDisconnect = isLoginProvider(id) && (oauthConnected || (id === "codex" && Boolean(codexAccounts?.length)) || (id === "claude" && Boolean(claudeAccounts?.length)));
        const multipleAccounts = (id === "codex" && (codexAccounts?.length ?? 0) > 1) || (id === "claude" && (claudeAccounts?.length ?? 0) > 1) || (id === "antigravity" && (agyAccounts?.length ?? 0) > 1);
        const disconnectingThis = busyKey === `disconnect:${id}`;

        return (
            <SettingsGroup title="Connection">
                <SettingRow
                    settingId={{
                        claude: "accounts-claude",
                        codex: "accounts-codex",
                        opencode: "accounts-opencode",
                        antigravity: "accounts-antigravity-google",
                        acp: "accounts-acp",
                    }[id]}
                    label={
                        <span className="flex items-center gap-2">
                            <ProviderIcon provider={id} className="size-4" />
                            <span>{PROVIDER_LABEL[id]}</span>
                        </span>
                    }
                    description={
                        <span className="flex flex-col gap-1">
                            <span>
                                {id === "antigravity" ? (
                                    <>{PROVIDER_SUBTITLES[id]} or <code>GEMINI_API_KEY</code> from your vault.</>
                                ) : (
                                    PROVIDER_SUBTITLES[id]
                                )}
                            </span>
                            <span className="flex items-center gap-1.5">
                                <span
                                    aria-hidden="true"
                                    className={cn("size-2 rounded-full", ready ? "bg-emerald-500" : "bg-muted-foreground/40")}
                                />
                                <span>{connectionLabel(id)}</span>
                            </span>
                        </span>
                    }
                >
                    {keyed && installed && (
                        <Button type="button" variant="secondary" size="sm" onClick={() => openSettings("vault")}>
                            Open vault
                        </Button>
                    )}
                    {isLoginProvider(id) && installed && (
                        <>
                            {!oauthConnected && (
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={!status || statusUnsupported || busyKey !== null}
                                    onClick={() => setConnecting({ id })}
                                >
                                    {id === "antigravity" ? "Sign in with Google" : "Connect"}
                                </Button>
                            )}
                            {canDisconnect && (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    disabled={busyKey !== null}
                                    onClick={() => setConfirmDisconnect(id)}
                                >
                                    {disconnectingThis && <Spinner />}
                                    {multipleAccounts ? "Disconnect all" : "Disconnect"}
                                </Button>
                            )}
                        </>
                    )}
                </SettingRow>
            </SettingsGroup>
        );
    };

    return (
        <SettingsPage
            title="Providers"
            description="Connect subscription accounts, configure credentials, and manage usage-limit fallbacks."
        >
            {statusUnsupported && (
                <p className="text-sm text-muted-foreground">Subscription status is unavailable on this runtime.</p>
            )}
            {statusFailed && (
                <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                    <span>Could not refresh subscription status.</span>
                    <Button type="button" variant="secondary" size="sm" onClick={() => void reloadStatus()}>
                        Retry
                    </Button>
                </div>
            )}

            <Tabs value={tab} onValueChange={(next) => setTab(next as ProviderTabId)} className="gap-5">
                <TabsList aria-label="Providers" className="h-auto w-full flex-wrap justify-start gap-1 rounded-xl bg-muted/60 p-1">
                    {PROVIDER_TABS.map((id) => {
                        const ready = providerReady(id);
                        return (
                            <TabsTrigger
                                key={id}
                                value={id}
                                className="flex-none gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm"
                            >
                                <ProviderIcon provider={id} className="size-3.5" />
                                <span>{TAB_LABEL[id]}</span>
                                <span
                                    aria-hidden="true"
                                    className={cn("size-1.5 rounded-full", ready ? "bg-emerald-500" : "bg-muted-foreground/35")}
                                />
                            </TabsTrigger>
                        );
                    })}
                </TabsList>

                <TabsContent value="claude" className="flex flex-col gap-6">
                    {renderConnectionCard("claude")}
                    <ProviderAccountsList
                        provider="claude"
                        providerLabel="Claude"
                        accounts={claudeRows}
                        usageLoading={usageLoading}
                        usageUnsupported={usageUnsupported}
                        installed={providerInstalled("claude")}
                        statusReady={Boolean(status) && !statusUnsupported}
                        busyKey={busyKey}
                        onRefreshUsage={() => void loadUsageAccounts(true)}
                        onSetActive={(slot) => void activateClaudeAccount(slot)}
                        onRename={(slot, label) => void renameClaudeAccount(slot, label)}
                        onReorder={(slots) => void reorderClaudeAccounts(slots)}
                        onRelogin={(account) => setConnecting({ id: "claude", addAccount: claudeRows.length > 0, relogin: account.label })}
                        onRequestRemove={(account) => setConfirmRemoveAccount(account)}
                        onAddAccount={() => setConnecting({ id: "claude", addAccount: claudeRows.length > 0 || claudeConnected === true })}
                    >
                        <InlineUsageFallbackRows
                            settings={settings}
                            patch={patch}
                            codexAccounts={codexAccounts}
                            claudeAccountCount={claudeRows.length}
                            provider="claude"
                            onJumpToProvider={jumpToTab}
                        />
                    </ProviderAccountsList>
                </TabsContent>

                <TabsContent value="codex" className="flex flex-col gap-6">
                    {renderConnectionCard("codex")}
                    <ProviderAccountsList
                        provider="codex"
                        providerLabel="Codex"
                        accounts={codexRows}
                        usageLoading={usageLoading}
                        usageUnsupported={usageUnsupported}
                        installed={providerInstalled("codex")}
                        statusReady={Boolean(status) && !statusUnsupported}
                        busyKey={busyKey}
                        onRefreshUsage={() => void loadUsageAccounts(true)}
                        onReorder={reorderCodexAccounts}
                        onRelogin={(account) => setConnecting({ id: "codex", addAccount: account.id !== "primary", relogin: account.label })}
                        onRequestRemove={(account) => setConfirmRemoveAccount(account)}
                        onAddAccount={() => setConnecting({ id: "codex", addAccount: codexRows.length > 0 || codexConnected === true })}
                    >
                        <InlineUsageFallbackRows
                            settings={settings}
                            patch={patch}
                            codexAccounts={codexAccounts}
                            claudeAccountCount={claudeRows.length}
                            provider="codex"
                            onJumpToProvider={jumpToTab}
                        />
                    </ProviderAccountsList>
                </TabsContent>

                <TabsContent value="opencode" className="flex flex-col gap-6">
                    {renderConnectionCard("opencode")}
                    {opencodeModels.length > 0 && (
                        <SettingsGroup title="Available models">
                            <div className="divide-y divide-border" role="list" aria-label="OpenCode models">
                                {opencodeModels.slice(0, 12).map((model) => (
                                    <div key={model.value} role="listitem" className="flex items-center justify-between gap-3 px-4 py-2.5">
                                        <span className="min-w-0 truncate text-sm">{model.label}</span>
                                        <code className="shrink-0 truncate text-xs text-muted-foreground">{model.value}</code>
                                    </div>
                                ))}
                            </div>
                        </SettingsGroup>
                    )}
                    <DestinationFallbackGroup provider="opencode" settings={settings} onOpenTab={setTab} />
                </TabsContent>

                <TabsContent value="antigravity" className="flex flex-col gap-6">
                    {renderConnectionCard("antigravity")}
                    <ProviderAccountsList
                        provider="antigravity"
                        providerLabel="Antigravity"
                        accounts={antigravityRows}
                        usageLoading={usageLoading}
                        usageUnsupported={usageUnsupported}
                        installed={providerInstalled("antigravity")}
                        statusReady={Boolean(status) && !statusUnsupported}
                        busyKey={busyKey}
                        onRefreshUsage={() => void loadUsageAccounts(true)}
                        onSetActive={(id) => void changeAgyAccount(id, () => client.activateAntigravityAccount(id), "Could not switch active account", { title: "Active account updated", description: "Agents that run now use it after a restart." })}
                        onRename={(id, label) => void changeAgyAccount(id, () => client.renameAntigravityAccount(id, label), "Could not rename account")}
                        onRelogin={(account) => setConnecting({ id: "antigravity", addAccount: !account.active, relogin: account.label })}
                        onRequestRemove={(account) => setConfirmRemoveAccount(account)}
                        onAddAccount={() => setConnecting({ id: "antigravity", addAccount: Boolean(agyAccounts?.length) })}
                    />
                    <DestinationFallbackGroup provider="antigravity" settings={settings} onOpenTab={setTab} />
                </TabsContent>

                <TabsContent value="acp" className="flex flex-col gap-6">
                    {renderConnectionCard("acp")}
                    <SettingsGroup title="Built-in ACP agents">
                        {acpLoading && builtinAcpAgents.length === 0 ? (
                            <p role="status" className="p-4 text-xs text-muted-foreground">Checking built-in ACP agents…</p>
                        ) : builtinAcpAgents.length === 0 ? (
                            <p className="p-4 text-xs text-muted-foreground">No built-in ACP agents reported by this runtime.</p>
                        ) : (
                            <div className="divide-y divide-border" role="list" aria-label="Built-in ACP agents">
                                {builtinAcpAgents.map((agent) => (
                                    <div key={agent.id} role="listitem" className="flex items-center justify-between gap-3 px-4 py-2.5">
                                        <div className="min-w-0">
                                            <div className="truncate text-sm font-medium">{agent.label}</div>
                                            <code className="block truncate text-xs text-muted-foreground">{agent.command}</code>
                                        </div>
                                        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                                            <span
                                                aria-hidden="true"
                                                className={cn("size-1.5 rounded-full", agent.installed ? "bg-emerald-500" : "bg-muted-foreground/40")}
                                            />
                                            {agent.installed ? "Installed" : "Not installed"}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </SettingsGroup>
                    <AcpAgentsGroup settings={settings} onChange={onChange} />
                </TabsContent>
            </Tabs>

            {connecting && (
                <ConnectProviderDialog
                    provider={connecting.id}
                    addAccount={connecting.addAccount}
                    relogin={connecting.relogin}
                    open
                    onOpenChange={(open) => !open && setConnecting(null)}
                    onConnected={() => {
                        setRevision((v) => v + 1);
                        void reloadStatus();
                    }}
                />
            )}

            <AlertDialog open={confirmDisconnect !== null} onOpenChange={(open) => { if (!open) setConfirmDisconnect(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {confirmDisconnect === "codex" && (codexAccounts?.length ?? 0) > 1
                                ? "Disconnect all Codex accounts?"
                                : confirmDisconnect === "claude" && (claudeAccounts?.length ?? 0) > 1
                                    ? "Disconnect all Claude accounts?"
                                    : confirmDisconnect === "antigravity" && (agyAccounts?.length ?? 0) > 1
                                    ? "Disconnect all Google accounts?"
                                    : `Disconnect ${confirmDisconnect ? TAB_LABEL[confirmDisconnect] : "provider"}?`}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirmDisconnect === "codex"
                                ? "This removes every linked Codex login from this runtime. Agents will need a connected account to start or resume."
                                : confirmDisconnect === "claude"
                                    ? "This signs out every linked Claude login from this runtime. Agents will need a connected account to start or resume."
                                    : (agyAccounts?.length ?? 0) > 1 ? "This removes every Google sign-in from Antigravity. You can sign in again or use GEMINI_API_KEY from your vault." : "This removes your Google sign-in from Antigravity. You can sign in again or use GEMINI_API_KEY from your vault."}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                const target = confirmDisconnect;
                                setConfirmDisconnect(null);
                                if (target) void disconnectProvider(target);
                            }}
                        >
                            Disconnect
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <AlertDialog open={confirmRemoveAccount !== null} onOpenChange={(open) => { if (!open) setConfirmRemoveAccount(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Remove {confirmRemoveAccount?.label}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirmRemoveAccount?.provider === "claude"
                                ? claudeRows.length <= 1
                                    ? "This is your only Claude account, so Claude will be signed out."
                                    : confirmRemoveAccount.active
                                        ? "Agents move to the next connected account. You can sign in to this account again later."
                                        : "You can sign in to this account again later."
                                : confirmRemoveAccount?.provider === "antigravity" && (agyAccounts?.length ?? 0) > 1
                                ? "You can sign in to this account again later. If it is the active one, agents use another account."
                                : `This signs ${confirmRemoveAccount ? TAB_LABEL[confirmRemoveAccount.provider] : "this account"} out of this runtime. You can sign in again later.`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                const target = confirmRemoveAccount;
                                setConfirmRemoveAccount(null);
                                if (target) void removeAccount(target);
                            }}
                        >
                            Remove
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsPage>
    );
}
