import { useEffect, useId, useState } from "react";
import { IconChevronDown } from "@/components/icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProviderIcon, PROVIDER_LABEL } from "@/components/agents/provider";
import { loadComposerPrefs, saveComposerPrefs, useAutoResumeOnClick } from "@/lib/prefs";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import { ACP_RELEASED, type ProviderId, type SettingsPatch, type SubagentPolicy, type UserSettings } from "@/lib/runtime/types";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import { useSettingsPatch, type SettingsChange } from "./use-settings-patch";

interface Props {
    settings: UserSettings;
    onChange: SettingsChange;
}

/** Read-only view of the fixed instruction every agent carries; loaded when first opened. */
function FixedInstructionPreview() {
    const client = useClient();
    const regionId = useId();
    const [open, setOpen] = useState(false);
    const [policy, setPolicy] = useState<SubagentPolicy | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function toggle() {
        const next = !open;
        setOpen(next);
        if (next && !policy) {
            try {
                setPolicy(await client.subagentPolicy());
                setError(null);
            } catch (e) {
                setError(errorMessage(e));
            }
        }
    }

    return (
        <div className="flex flex-col gap-3 p-4">
            <div>
                <Button type="button" variant="secondary" size="sm" aria-expanded={open} aria-controls={regionId} onClick={() => void toggle()}>
                    <IconChevronDown aria-hidden="true" className={open ? "" : "-rotate-90"} />
                    {open ? "Hide fixed instruction" : "Show fixed instruction"}
                </Button>
            </div>
            <div id={regionId} hidden={!open}>
                {error ? (
                    <p role="alert" className="text-xs text-destructive">Could not load the instruction: {error}</p>
                ) : !policy ? (
                    <p role="status" className="text-xs text-muted-foreground">Loading the instruction…</p>
                ) : (
                    <div className="flex flex-col gap-2">
                        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
                            Read-only. Floq adds this to every agent at start and resume, after any role prompt, so roles and notes cannot remove it.
                            Limits: depth {policy.limits.maxDepth}, {policy.limits.maxChildren} subagents per agent, {policy.limits.maxTotal} in total.
                        </p>
                        <textarea
                            readOnly
                            aria-label="Fixed Floq subagent instruction (read-only)"
                            value={policy.instruction}
                            rows={12}
                            className="w-full resize-y rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                        />
                    </div>
                )}
            </div>
        </div>
    );
}

const DEFAULT_CHILDREN = 6;
const DEFAULT_TOTAL = 24;
const CHILDREN_MAX = 32;
const TOTAL_MAX = 200;

/** Whole-number input that saves on blur/Enter; empty or invalid shows an inline error and keeps the saved value. */
function LimitInput({ id, value, max, defaultValue, otherError, onSave }: {
    id: string;
    value: number;
    max: number;
    defaultValue: number;
    otherError?: string | null;
    onSave: (next: number | null) => void;
}) {
    const [text, setText] = useState(String(value));
    const [error, setError] = useState<string | null>(null);
    useEffect(() => { setText(String(value)); setError(null); }, [value]);

    function commit() {
        const n = Number(text);
        if (text.trim() === "" || !Number.isInteger(n) || n < 1 || n > max) {
            setError(`Enter a whole number from 1 to ${max}.`);
            return;
        }
        setError(null);
        if (n !== value) onSave(n === defaultValue ? null : n);
    }

    return (
        <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-2">
                <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={max}
                    step={1}
                    value={text}
                    aria-invalid={Boolean(error || otherError)}
                    aria-describedby={error || otherError ? `${id}-error` : undefined}
                    className="w-24"
                    onChange={(e) => setText(e.target.value)}
                    onBlur={commit}
                    onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
                />
                <Button type="button" variant="secondary" size="sm" disabled={value === defaultValue && text === String(defaultValue)} onClick={() => { setText(String(defaultValue)); setError(null); if (value !== defaultValue) onSave(null); }}>
                    Reset to {defaultValue}
                </Button>
            </div>
            {(error || otherError) && <p id={`${id}-error`} role="alert" className="text-xs text-destructive">{error ?? otherError}</p>}
        </div>
    );
}

export default function AgentsSection({ settings, onChange }: Props) {
    const [defaults, setDefaults] = useState(loadComposerPrefs);
    const [autoResume, setAutoResume] = useAutoResumeOnClick();
    const { navigate, setSettingsOpen } = useRuntime();

    function setDefaultProvider(provider: ProviderId) {
        const next = { ...defaults, provider };
        setDefaults(next);
        saveComposerPrefs(next);
    }
    const patch = useSettingsPatch(settings, onChange);

    // The server clamps to operator ceilings; show the effective maximum, never a number it would reject.
    const childrenMax = Math.min(CHILDREN_MAX, settings.subagentCeilings?.maxChildren ?? CHILDREN_MAX);
    const totalMax = Math.min(TOTAL_MAX, settings.subagentCeilings?.maxTotal ?? TOTAL_MAX);
    const childrenDefault = Math.min(DEFAULT_CHILDREN, childrenMax);
    const totalDefault = Math.min(DEFAULT_TOTAL, totalMax);
    const children = Math.min(settings.subagentMaxChildren ?? childrenDefault, childrenMax);
    const total = Math.min(settings.subagentMaxTotal ?? totalDefault, totalMax);
    /** Server validates children <= total; surface its message as a toast and revert. */
    const patchLimits = (update: Pick<SettingsPatch, "subagentMaxChildren" | "subagentMaxTotal">) => patch(update);

    return (
        <SettingsPage title="Agents" description="How agents start, and how many can run.">
            <SettingsGroup title="Starting">
                <SettingRow settingId="agents-default" label="Default agent" htmlFor="default-agent-provider" description="Preselected when you create an agent. Stored on this device only.">
                    <Select value={defaults.provider} onValueChange={(v) => setDefaultProvider(v as ProviderId)}>
                        <SelectTrigger id="default-agent-provider" className="w-40">
                            <SelectValue><ProviderIcon provider={defaults.provider} />{PROVIDER_LABEL[defaults.provider]}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="claude"><ProviderIcon provider="claude" />{PROVIDER_LABEL.claude}</SelectItem>
                            <SelectItem value="codex"><ProviderIcon provider="codex" />{PROVIDER_LABEL.codex}</SelectItem>
                            <SelectItem value="opencode"><ProviderIcon provider="opencode" />{PROVIDER_LABEL.opencode}</SelectItem>
                            <SelectItem value="antigravity"><ProviderIcon provider="antigravity" />{PROVIDER_LABEL.antigravity}</SelectItem>
                            {(ACP_RELEASED || defaults.provider === "acp") && <SelectItem value="acp"><ProviderIcon provider="acp" />{PROVIDER_LABEL.acp}</SelectItem>}
                        </SelectContent>
                    </Select>
                </SettingRow>
                <SettingRow settingId="advanced-auto-resume"
                    label="Resume sleeping agents when opened"
                    htmlFor="auto-resume-on-click"
                    description="Clicking a sleeping agent in the sidebar or a tab resumes it right away. Stored on this device only."
                >
                    <Switch id="auto-resume-on-click" checked={autoResume} onCheckedChange={setAutoResume} />
                </SettingRow>
            </SettingsGroup>

            <SettingsGroup title="Subagents">
                <SettingRow settingId="agents-always-recruit"
                    label="Always recruit subagents"
                    htmlFor="always-recruit"
                    description="Every agent is told, in a fixed instruction, to split independent work across Floq subagents that appear wired to it on the canvas, instead of working alone or using provider-native subagents. Each subagent is a full session and uses your quota. Off: agents only recruit when you ask. Applies to new and resumed sessions."
                >
                    <Switch
                        id="always-recruit"
                        checked={settings.alwaysRecruitSubagents !== false}
                        onCheckedChange={(v) => void patch({ alwaysRecruitSubagents: v })}
                    />
                </SettingRow>
                <SettingRow settingId="agents-active"
                    label="Active agents at once"
                    htmlFor="subagent-max-children"
                    description={`How many direct subagents one agent may have at the same time (1-${childrenMax}, default ${childrenDefault}${childrenMax < CHILDREN_MAX ? "; maximum set by the server" : ""}). Only awake (running) subagents count; sleeping ones do not. Applies to new and resumed sessions.`}
                >
                    <LimitInput
                        id="subagent-max-children"
                        value={children}
                        max={childrenMax}
                        defaultValue={childrenDefault}
                        otherError={children > total ? "Cannot exceed total agents." : null}
                        onSave={(v) => void patchLimits({ subagentMaxChildren: v })}
                    />
                </SettingRow>
                <SettingRow settingId="agents-total"
                    label="Total agents"
                    htmlFor="subagent-max-total"
                    description={`Most subagents you can have across all your agents, awake or sleeping (1-${totalMax}, default ${totalDefault}${totalMax < TOTAL_MAX ? "; maximum set by the server" : ""}). Must be at least the number above. Applies to new and resumed sessions.`}
                >
                    <LimitInput
                        id="subagent-max-total"
                        value={total}
                        max={totalMax}
                        defaultValue={totalDefault}
                        onSave={(v) => void patchLimits({ subagentMaxTotal: v })}
                    />
                </SettingRow>
                <FixedInstructionPreview />
            </SettingsGroup>

            <SettingsGroup title="Permissions">
                <SettingRow label="What agents may do" description="Approvals, running without asking, other projects, the browser and connectors.">
                    <Button type="button" variant="secondary" size="sm" onClick={() => { setSettingsOpen(false); navigate("permissions"); }}>Open Permissions</Button>
                </SettingRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
