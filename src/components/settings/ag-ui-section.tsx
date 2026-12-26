import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { IconCheck, IconCopy, IconDownload, IconKey } from "@/components/icons";
import { toast } from "sonner";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL } from "@/components/agents/provider";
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
import { AppDialog, ErrorBanner } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import {
    MAX_AG_UI_TOKEN_NAME_LEN,
    agUiAgentEndpointUrl,
    buildAgUiTokenPayload,
    formatTokenScope,
    formatTokenTimestamp,
    isAgUiUnavailableError,
    openBotAcpCommand,
    AG_UI_BOTS_CAPABILITY,
    agUiTargets,
    type AgUiTarget,
} from "@/lib/ag-ui";
import { BotFace } from "@/components/bots/avatar-chooser";
import { useBots } from "@/lib/bots-store";
import { copyText } from "@/lib/clipboard";
import { saveFile } from "@/lib/file-download";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgUiToken, CreateAgUiTokenResult } from "@/lib/runtime/types";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

const TargetFace = ({ target }: { target: AgUiTarget }) =>
    target.avatarSeed ? <BotFace seed={target.avatarSeed} className="size-[18px] shrink-0" /> : <AgentAvatar session={target.session!} size={18} />;

export default function AgUiSection() {
    const { client, baseUrl, sessions, projects, info } = useRuntime();
    const { bots } = useBots();
    const [tokens, setTokens] = useState<AgUiToken[] | null>(null);
    const [unavailable, setUnavailable] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [dialogOpen, setDialogOpen] = useState(false);
    const [name, setName] = useState("");
    const [scope, setScope] = useState<"all" | "selected">("all");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [formError, setFormError] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [created, setCreated] = useState<CreateAgUiTokenResult | null>(null);
    const [copied, setCopied] = useState(false);
    const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const [revoking, setRevoking] = useState<AgUiToken | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [downloadingAcp, setDownloadingAcp] = useState(false);
    const [copiedAgentId, setCopiedAgentId] = useState<string | null>(null);
    const agentCopyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const nameId = useId();
    const scopeAllId = useId();
    const scopeSelectedId = useId();

    useEffect(() => () => {
        clearTimeout(copyTimer.current);
        clearTimeout(agentCopyTimer.current);
    }, []);

    const load = useCallback(async () => {
        if (!client) return;
        setLoadError(null);
        setUnavailable(false);
        try {
            const list = await client.agUiTokens();
            setTokens(list);
        } catch (error) {
            if (isAgUiUnavailableError(error)) {
                setUnavailable(true);
                setTokens(null);
            } else {
                setLoadError(errorMessage(error));
            }
        }
    }, [client]);

    useEffect(() => {
        void load();
    }, [load]);

    const botAddresses = Boolean(info?.server.capabilities?.includes(AG_UI_BOTS_CAPABILITY));
    const agents = useMemo(() => agUiTargets(bots, sessions, botAddresses), [bots, sessions, botAddresses]);
    const detail = (agent: AgUiTarget) => [PROVIDER_LABEL[agent.provider], agent.projectId && projectNames.get(agent.projectId), !agent.session && "No chat yet. Start one first."].filter(Boolean).join(" · ");
    const projectNames = useMemo(
        () => new Map(projects.map((p) => [p.id, p.displayName?.trim() || p.name])),
        [projects],
    );

    const runtimeRoot = client?.baseUrl ?? baseUrl ?? "";
    const endpointExample = useMemo(() => {
        return runtimeRoot ? agUiAgentEndpointUrl(runtimeRoot, "<agent-uuid>").replace("%3Cagent-uuid%3E", "<agent-uuid>") : "<runtime-url>/v1/ag-ui/agents/<agent-uuid>";
    }, [runtimeRoot]);
    const openBotExample = useMemo(
        () => openBotAcpCommand(runtimeRoot, "<uuid>"),
        [runtimeRoot],
    );

    function openNewDialog() {
        setName("");
        setScope("all");
        setSelectedIds([]);
        setFormError(null);
        setCreated(null);
        setCopied(false);
        setDialogOpen(true);
    }

    function closeNewDialog() {
        if (creating) return;
        setDialogOpen(false);
        setCreated(null);
        setCopied(false);
        setFormError(null);
    }

    function toggleAgent(id: string, checked: boolean) {
        setFormError(null);
        setSelectedIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id)));
    }

    async function handleCreate(event: FormEvent) {
        event.preventDefault();
        if (!client || creating) return;
        const parsed = buildAgUiTokenPayload(name, scope, selectedIds);
        if (!parsed.input) {
            setFormError(parsed.error ?? "Invalid token settings.");
            return;
        }
        setCreating(true);
        setFormError(null);
        try {
            const result = await client.createAgUiToken(parsed.input);
            setCreated(result);
            setTokens((prev) => (prev ? [result.token, ...prev] : [result.token]));
        } catch (error) {
            setFormError(errorMessage(error));
        } finally {
            setCreating(false);
        }
    }

    async function copySecret(secret: string) {
        try {
            await copyText(secret);
            setCopied(true);
            clearTimeout(copyTimer.current);
            copyTimer.current = setTimeout(() => setCopied(false), 1800);
        } catch (error) {
            toast.error("Could not copy the token", { description: errorMessage(error) });
        }
    }

    async function downloadAcpScript() {
        if (!client || downloadingAcp) return;
        setDownloadingAcp(true);
        try {
            const blob = await client.agUiAcpScript();
            await saveFile(blob, "floq-acp.mjs");
        } catch (error) {
            const message = isAgUiUnavailableError(error)
                ? "floq-acp.mjs is not available on this runtime yet."
                : errorMessage(error);
            toast.error("Could not download floq-acp.mjs", { description: message });
        } finally {
            setDownloadingAcp(false);
        }
    }

    async function copyOpenBotCommand(agentId: string) {
        try {
            await copyText(openBotAcpCommand(runtimeRoot, agentId));
            setCopiedAgentId(agentId);
            clearTimeout(agentCopyTimer.current);
            agentCopyTimer.current = setTimeout(() => setCopiedAgentId(null), 1800);
        } catch (error) {
            toast.error("Could not copy the OpenBot command", { description: errorMessage(error) });
        }
    }

    async function confirmRevoke() {
        const target = revoking;
        setRevoking(null);
        if (!client || !target) return;
        setBusyId(target.id);
        try {
            await client.revokeAgUiToken(target.id);
            setTokens((prev) => prev?.filter((item) => item.id !== target.id) ?? prev);
            toast.success(`Revoked "${target.name}"`);
        } catch (error) {
            toast.error("Could not revoke the token", { description: errorMessage(error) });
        } finally {
            setBusyId(null);
        }
    }

    return (
        <SettingsPage
            title="External access"
            description="Let outside apps talk to your agents over AG-UI, for example CopilotKit OpenBot."
        >
            {unavailable ? (
                <SettingsGroup>
                    <div className="p-4 text-sm text-muted-foreground" data-slot="agui-unavailable">
                        External access is not available on this runtime yet. Update the runtime to use it.
                    </div>
                </SettingsGroup>
            ) : loadError ? (
                <SettingsGroup>
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <p className="text-sm text-destructive">{loadError}</p>
                        <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
                            Retry
                        </Button>
                    </div>
                </SettingsGroup>
            ) : tokens === null ? (
                <SettingsGroup>
                    <div role="status" aria-label="Loading AG-UI tokens" className="flex justify-center p-6">
                        <Spinner />
                    </div>
                </SettingsGroup>
            ) : (
                <>
                    <SettingsGroup title="Access tokens">
                        <SettingRow
                            settingId="agui-tokens"
                            label="Access tokens"
                            description="Bearer tokens for external AG-UI clients such as CopilotKit OpenBot."
                        >
                            <Button type="button" size="sm" variant="secondary" onClick={openNewDialog}>
                                New token
                            </Button>
                        </SettingRow>

                        {tokens.length === 0 ? (
                            <div className="px-4 py-3 text-sm text-muted-foreground" data-slot="agui-empty">
                                No access tokens yet. Create one to connect an AG-UI client.
                            </div>
                        ) : (
                            <div role="list" aria-label="AG-UI access tokens" className="divide-y divide-border">
                                {tokens.map((token) => (
                                    <div
                                        key={token.id}
                                        role="listitem"
                                        className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                                    >
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                            <div className="flex flex-wrap items-baseline gap-2">
                                                <span className="truncate text-sm font-medium">{token.name}</span>
                                                <span className="text-xs text-muted-foreground">{formatTokenScope(token.agentIds)}</span>
                                            </div>
                                            <p className="text-xs text-muted-foreground">
                                                Created {formatTokenTimestamp(token.createdAt, "Unknown")} · Last used{" "}
                                                {formatTokenTimestamp(token.lastUsedAt, "Never")}
                                            </p>
                                        </div>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="shrink-0 self-start text-muted-foreground hover:text-destructive sm:self-center"
                                            aria-label={`Revoke ${token.name}`}
                                            disabled={busyId !== null}
                                            onClick={() => setRevoking(token)}
                                        >
                                            {busyId === token.id && <Spinner />}
                                            Revoke
                                        </Button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </SettingsGroup>

                    <SettingsGroup title="OpenBot">
                        <SettingRow
                            settingId="agui-openbot"
                            label="OpenBot"
                            description="In OpenBot, add a custom ACP agent using floq-acp.mjs and an AG-UI token."
                            stack
                        >
                            <div className="flex w-full flex-col gap-3">
                                <ol className="max-w-prose list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-muted-foreground">
                                    <li>Download <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">floq-acp.mjs</code> and place it on your machine.</li>
                                    <li>
                                        In OpenBot, add a custom ACP agent with command{" "}
                                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
                                            {openBotExample}
                                        </code>
                                        .
                                    </li>
                                    <li>
                                        Set the environment variable{" "}
                                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
                                            FLOQ_AGUI_TOKEN=&lt;token&gt;
                                        </code>{" "}
                                        to an access token created above.
                                    </li>
                                </ol>
                                <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={downloadingAcp}
                                        onClick={() => void downloadAcpScript()}
                                    >
                                        {downloadingAcp ? <Spinner /> : <IconDownload aria-hidden="true" />}
                                        Download floq-acp.mjs
                                    </Button>
                                </div>
                                {agents.length > 0 && (
                                    <div role="list" aria-label="OpenBot ACP commands" className="divide-y divide-(--panel-line) rounded-xl border border-border">
                                        {agents.map((agent) => {
                                            const isCopied = copiedAgentId === agent.id;
                                            return (
                                                <div
                                                    key={agent.id}
                                                    role="listitem"
                                                    className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                                                >
                                                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                                        <TargetFace target={agent} />
                                                        <div className="min-w-0 flex-1">
                                                            <p className="truncate text-sm font-medium">{agent.name}</p>
                                                            <p className="truncate text-xs text-muted-foreground">
                                                                {detail(agent)}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="secondary"
                                                        className="shrink-0 self-start sm:self-center"
                                                        onClick={() => void copyOpenBotCommand(agent.id)}
                                                    >
                                                        {isCopied ? <IconCheck aria-hidden="true" /> : <IconCopy aria-hidden="true" />}
                                                        {isCopied ? "Copied" : "Copy OpenBot command"}
                                                    </Button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </SettingRow>
                    </SettingsGroup>

                    <SettingsGroup title="Setup">
                        <SettingRow
                            settingId="agui-setup"
                            label="OpenBot setup"
                            description="Connect any Floq agent to CopilotKit OpenBot using its AG-UI endpoint."
                            stack
                        >
                            <div className="flex w-full flex-col gap-3">
                                <ol className="max-w-prose list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-muted-foreground">
                                    <li>
                                        Copy an agent&apos;s endpoint URL from its canvas right-click menu (<span className="text-foreground">Copy AG-UI endpoint</span>).
                                    </li>
                                    <li>
                                        In OpenBot, create a <span className="text-foreground">Bot</span> and paste the endpoint URL.
                                    </li>
                                    <li>
                                        Set the header <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">Authorization: Bearer &lt;token&gt;</code> using a token created above.
                                    </li>
                                </ol>
                                <div className="space-y-1.5 rounded-xl bg-panel p-3 font-mono text-xs">
                                    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                                        <span className="shrink-0 text-muted-foreground">Endpoint:</span>
                                        <span className="min-w-0 break-all text-foreground">{endpointExample}</span>
                                    </div>
                                    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                                        <span className="shrink-0 text-muted-foreground">Header:</span>
                                        <span className="min-w-0 break-all text-foreground">Authorization: Bearer &lt;token&gt;</span>
                                    </div>
                                </div>
                            </div>
                        </SettingRow>
                    </SettingsGroup>
                </>
            )}

            <AppDialog
                open={dialogOpen}
                onOpenChange={(open) => {
                    if (!open) closeNewDialog();
                }}
                closable={!creating}
                icon={<IconKey />}
                title={created ? "Token created" : "New token"}
                description={
                    created
                        ? `${created.token.name} · ${formatTokenScope(created.token.agentIds)}`
                        : "Create a scoped bearer token for AG-UI clients."
                }
                footer={
                    created ? (
                        <Button type="button" onClick={closeNewDialog}>
                            Done
                        </Button>
                    ) : (
                        <>
                            <Button type="button" variant="secondary" disabled={creating} onClick={closeNewDialog}>
                                Cancel
                            </Button>
                            <Button type="submit" form="agui-new-token-form" loading={creating}>
                                Create token
                            </Button>
                        </>
                    )
                }
            >
                {created ? (
                    <div className="flex flex-col gap-3" data-slot="agui-created-secret">
                        <p className="text-sm leading-relaxed text-foreground">
                            Copy this token now — it won&apos;t be shown again.
                        </p>
                        <div className="flex items-center gap-2">
                            <Input
                                readOnly
                                aria-label="AG-UI token secret"
                                value={created.secret}
                                className="font-mono text-xs"
                                onFocus={(event) => event.currentTarget.select()}
                            />
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => void copySecret(created.secret)}
                            >
                                {copied ? <IconCheck aria-hidden="true" /> : <IconCopy aria-hidden="true" />}
                                {copied ? "Copied" : "Copy"}
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Pass it in the <code className="font-mono text-foreground">Authorization: Bearer &lt;token&gt;</code> header.
                        </p>
                    </div>
                ) : (
                    <form id="agui-new-token-form" noValidate onSubmit={(event) => void handleCreate(event)} className="flex flex-col gap-4">
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor={nameId}>Name</Label>
                            <Input
                                id={nameId}
                                autoFocus
                                maxLength={MAX_AG_UI_TOKEN_NAME_LEN}
                                placeholder="CopilotKit OpenBot"
                                value={name}
                                disabled={creating}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    if (formError) setFormError(null);
                                }}
                            />
                        </div>

                        <div className="flex flex-col gap-2">
                            <Label>Agent scope</Label>
                            <RadioGroup
                                value={scope}
                                onValueChange={(next) => {
                                    setScope(next as "all" | "selected");
                                    if (formError) setFormError(null);
                                }}
                                className="gap-2"
                            >
                                <label
                                    htmlFor={scopeAllId}
                                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-sm hover:bg-muted/30"
                                >
                                    <RadioGroupItem id={scopeAllId} value="all" className="mt-0.5" disabled={creating} />
                                    <span className="flex flex-col gap-0.5">
                                        <span className="font-medium">All agents</span>
                                        <span className="text-xs text-muted-foreground">
                                            Access all of your current and future agents.
                                        </span>
                                    </span>
                                </label>
                                <label
                                    htmlFor={scopeSelectedId}
                                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-sm hover:bg-muted/30"
                                >
                                    <RadioGroupItem id={scopeSelectedId} value="selected" className="mt-0.5" disabled={creating} />
                                    <span className="flex flex-col gap-0.5">
                                        <span className="font-medium">Selected agents</span>
                                        <span className="text-xs text-muted-foreground">
                                            Only the bots and agents you choose.
                                        </span>
                                    </span>
                                </label>
                            </RadioGroup>
                        </div>

                        {scope === "selected" && (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-muted-foreground">
                                    Agents ({selectedIds.length} selected)
                                </span>
                                {agents.length === 0 ? (
                                    <p className="rounded-xl bg-panel p-3 text-xs text-muted-foreground">
                                        No agents available yet. Choose &ldquo;All agents&rdquo; or create an agent first.
                                    </p>
                                ) : (
                                    <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-xl border border-border">
                                        {agents.map((agent) => {
                                            const checked = selectedIds.includes(agent.id);
                                            return (
                                                <label
                                                    key={agent.id}
                                                    className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/30"
                                                >
                                                    <Checkbox
                                                        checked={checked}
                                                        disabled={creating}
                                                        onCheckedChange={(value) => toggleAgent(agent.id, value === true)}
                                                    />
                                                    <TargetFace target={agent} />
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-sm font-medium">{agent.name}</span>
                                                        <span className="block truncate text-xs text-muted-foreground">
                                                            {detail(agent)}
                                                        </span>
                                                    </span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {formError && <ErrorBanner>{formError}</ErrorBanner>}
                    </form>
                )}
            </AppDialog>

            <AlertDialog open={revoking !== null} onOpenChange={(open) => { if (!open) setRevoking(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Revoke &ldquo;{revoking?.name}&rdquo;?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Clients using this token will immediately lose access. This cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => void confirmRevoke()}>
                            Revoke
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsPage>
    );
}
