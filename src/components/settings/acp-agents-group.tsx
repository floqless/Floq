import { useMemo, useState, type FormEvent } from "react";
import { IconPencil, IconTrash } from "@tabler/icons-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { notifyAcpAgentsChanged, useAcpAgents } from "@/components/agents/use-acp-agents";
import {
    BUILTIN_ACP_AGENT_IDS,
    MAX_ACP_AGENTS,
    formatAcpArgs,
    formatAcpCommandLine,
    removeAcpAgent,
    upsertAcpAgent,
    validateAcpAgentDraft,
    type AcpAgentDraft,
    type AcpFieldErrors,
} from "@/lib/acp-agents";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { AcpAgentConfig, UserSettings } from "@/lib/runtime/types";
import { SettingRow, SettingsGroup } from "./ui";

const EMPTY_DRAFT: AcpAgentDraft = { id: "", label: "", command: "", argsText: "" };

type EditState = { mode: "add" } | { mode: "edit"; originalId: string } | null;

export function AcpAgentsGroup({ settings, onChange, settingId }: { settings: UserSettings; onChange: (settings: UserSettings) => void; settingId?: string }) {
    const client = useClient();
    const { refresh } = useRuntime();
    const { agents: runtimeAgents } = useAcpAgents(true);

    const customAgents = settings.acpAgents ?? [];
    const builtinIds = useMemo(() => {
        const set = new Set(BUILTIN_ACP_AGENT_IDS);
        for (const agent of runtimeAgents) {
            if (agent.builtin) set.add(agent.id.toLowerCase());
        }
        return set;
    }, [runtimeAgents]);

    const [editing, setEditing] = useState<EditState>(null);
    const [draft, setDraft] = useState<AcpAgentDraft>(EMPTY_DRAFT);
    const [fieldErrors, setFieldErrors] = useState<AcpFieldErrors>({});
    const [saving, setSaving] = useState(false);
    const [removing, setRemoving] = useState<AcpAgentConfig | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    function startAdd() {
        setEditing({ mode: "add" });
        setDraft(EMPTY_DRAFT);
        setFieldErrors({});
    }

    function startEdit(agent: AcpAgentConfig) {
        setEditing({ mode: "edit", originalId: agent.id });
        setDraft({
            id: agent.id,
            label: agent.label,
            command: agent.command,
            argsText: formatAcpArgs(agent.args),
        });
        setFieldErrors({});
    }

    function cancelEdit() {
        setEditing(null);
        setDraft(EMPTY_DRAFT);
        setFieldErrors({});
    }

    async function saveAgents(nextAgents: AcpAgentConfig[]) {
        const updated = await client.updateSettings({ acpAgents: nextAgents });
        onChange(updated);
        notifyAcpAgentsChanged();
        void refresh();
    }

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (!editing || saving) return;
        const editingId = editing.mode === "edit" ? editing.originalId : undefined;
        const result = validateAcpAgentDraft(draft, customAgents, { editingId, builtinIds });
        if (!result.agent) {
            setFieldErrors(result.fieldErrors);
            return;
        }
        setFieldErrors({});
        setSaving(true);
        try {
            const next = upsertAcpAgent(customAgents, result.agent, editingId);
            await saveAgents(next);
            cancelEdit();
        } catch (error) {
            toast.error("Could not save custom ACP agent", { description: errorMessage(error) });
        } finally {
            setSaving(false);
        }
    }

    async function confirmRemove() {
        const target = removing;
        setRemoving(null);
        if (!target) return;
        setBusyId(target.id);
        try {
            const next = removeAcpAgent(customAgents, target.id);
            await saveAgents(next);
            if (editing?.mode === "edit" && editing.originalId === target.id) {
                cancelEdit();
            }
        } catch (error) {
            toast.error("Could not remove custom ACP agent", { description: errorMessage(error) });
        } finally {
            setBusyId(null);
        }
    }

    return (
        <SettingsGroup title="ACP agents">
            {customAgents.length > 0 && (
                <div className="flex flex-col divide-y divide-border" role="list" aria-label="Custom ACP agents">
                    {customAgents.map((agent) => (
                        <div key={agent.id} role="listitem" className="flex items-center gap-3 p-4">
                            <div className="min-w-0 flex-1">
                                <div className="flex items-baseline gap-2">
                                    <span className="truncate text-sm font-medium">{agent.label}</span>
                                    <code className="shrink-0 text-xs text-muted-foreground">{agent.id}</code>
                                </div>
                                <code className="block truncate text-xs text-muted-foreground">
                                    {formatAcpCommandLine(agent.command, agent.args)}
                                </code>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`Edit ${agent.label}`}
                                    title="Edit"
                                    disabled={saving || busyId !== null}
                                    onClick={() => startEdit(agent)}
                                >
                                    <IconPencil aria-hidden="true" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`Remove ${agent.label}`}
                                    title="Remove"
                                    className="text-muted-foreground hover:text-destructive"
                                    disabled={saving || busyId !== null}
                                    onClick={() => setRemoving(agent)}
                                >
                                    {busyId === agent.id ? <Spinner /> : <IconTrash aria-hidden="true" />}
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {editing && (
                <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-3 p-4">
                    <div className="text-sm font-medium">
                        {editing.mode === "add" ? "Add custom ACP agent" : "Edit custom ACP agent"}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor="acp-agent-id">ID</Label>
                            <Input
                                id="acp-agent-id"
                                placeholder="my-agent"
                                value={draft.id}
                                disabled={saving}
                                aria-invalid={Boolean(fieldErrors.id)}
                                aria-describedby={fieldErrors.id ? "acp-agent-id-error" : undefined}
                                onChange={(e) => {
                                    setDraft((prev) => ({ ...prev, id: e.target.value }));
                                    if (fieldErrors.id) setFieldErrors((prev) => ({ ...prev, id: undefined }));
                                }}
                            />
                            {fieldErrors.id && <p id="acp-agent-id-error" role="alert" className="text-xs text-destructive">{fieldErrors.id}</p>}
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor="acp-agent-label">Label</Label>
                            <Input
                                id="acp-agent-label"
                                placeholder="My Agent"
                                value={draft.label}
                                disabled={saving}
                                aria-invalid={Boolean(fieldErrors.label)}
                                aria-describedby={fieldErrors.label ? "acp-agent-label-error" : undefined}
                                onChange={(e) => {
                                    setDraft((prev) => ({ ...prev, label: e.target.value }));
                                    if (fieldErrors.label) setFieldErrors((prev) => ({ ...prev, label: undefined }));
                                }}
                            />
                            {fieldErrors.label && <p id="acp-agent-label-error" role="alert" className="text-xs text-destructive">{fieldErrors.label}</p>}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="acp-agent-command">Command</Label>
                        <Input
                            id="acp-agent-command"
                            placeholder="my-agent"
                            value={draft.command}
                            disabled={saving}
                            aria-invalid={Boolean(fieldErrors.command)}
                            aria-describedby={fieldErrors.command ? "acp-agent-command-error" : undefined}
                            onChange={(e) => {
                                setDraft((prev) => ({ ...prev, command: e.target.value }));
                                if (fieldErrors.command) setFieldErrors((prev) => ({ ...prev, command: undefined }));
                            }}
                        />
                        {fieldErrors.command && <p id="acp-agent-command-error" role="alert" className="text-xs text-destructive">{fieldErrors.command}</p>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="acp-agent-args">Arguments (optional)</Label>
                        <Input
                            id="acp-agent-args"
                            placeholder="--acp --stdio"
                            value={draft.argsText}
                            disabled={saving}
                            aria-invalid={Boolean(fieldErrors.args)}
                            aria-describedby={fieldErrors.args ? "acp-agent-args-error" : "acp-agent-args-hint"}
                            onChange={(e) => {
                                setDraft((prev) => ({ ...prev, argsText: e.target.value }));
                                if (fieldErrors.args) setFieldErrors((prev) => ({ ...prev, args: undefined }));
                            }}
                        />
                        {fieldErrors.args ? (
                            <p id="acp-agent-args-error" role="alert" className="text-xs text-destructive">{fieldErrors.args}</p>
                        ) : (
                            <p id="acp-agent-args-hint" className="text-xs text-muted-foreground">Space-separated arguments; wrap values containing spaces in quotes.</p>
                        )}
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={cancelEdit}>
                            Cancel
                        </Button>
                        <Button type="submit" size="sm" disabled={saving}>
                            {saving && <Spinner />}
                            {editing.mode === "add" ? "Add agent" : "Save changes"}
                        </Button>
                    </div>
                </form>
            )}

            <SettingRow
                settingId={settingId ?? "agents-acp-agents"}
                label="Custom ACP agents"
                description={`Add custom ACP-compatible agent commands (${customAgents.length}/${MAX_ACP_AGENTS}). Built-in ACP agents are detected automatically.`}
            >
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={customAgents.length >= MAX_ACP_AGENTS || editing !== null || saving}
                    onClick={startAdd}
                >
                    Add agent
                </Button>
            </SettingRow>

            <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Remove {removing?.label}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Removes the custom ACP agent <code>{removing?.id}</code> from your profile. Running sessions are not stopped.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={() => void confirmRemove()}>Remove</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsGroup>
    );
}
