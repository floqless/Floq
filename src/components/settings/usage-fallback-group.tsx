import { useEffect, useState, type ReactNode } from "react";
import { IconArrowDown, IconArrowUp, IconInfoCircle, IconStack2, IconUsers } from "@/components/icons";
import { ProviderIcon } from "@/components/agents/provider";
import ModelSelect, { normalizeModels } from "@/components/agents/model-select";
import { keyedProviderReadiness, providerIsAvailable, type AgentProviderId } from "@/components/agents/use-usable-providers";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { Switch } from "@/components/ui/switch";
import { useClient, useRuntime } from "@/lib/runtime/store";
import type { CodexAccount, CodexStep, FallbackStep, SettingsPatch, UserSettings } from "@/lib/runtime/types";
import { SettingRow } from "./ui";
import { fallbackChains, fallbackPreview, fallbackValue, type FallbackChains } from "./usage-fallback-model";
import { useProviderStatus } from "./use-provider-status";

type Text = { label: string; description: string };

const CLAUDE_TEXT: Record<FallbackStep["kind"], Text> = {
    model: { label: "Smaller Claude model", description: "Helps only when one model's own limit is used up: Opus, then Sonnet, then Haiku" },
    account: { label: "Another Claude account", description: "The next connected account in the list above" },
    codex: { label: "Codex", description: "Continues the same task in Codex" },
    opencode: { label: "OpenCode", description: "Continues the same task in OpenCode" },
    antigravity: { label: "Antigravity", description: "Continues the same task in Antigravity" },
};

const CODEX_TEXT: Record<CodexStep["kind"], Text> = {
    account: { label: "Another Codex account", description: "The next connected account in the list above that has usage left" },
    model: { label: "Smaller Codex model", description: "The next model in this list, from the top" },
    claude: { label: "Claude", description: "Continues the same task in Claude" },
    opencode: { label: "OpenCode", description: "Continues the same task in OpenCode" },
    antigravity: { label: "Antigravity", description: "Continues the same task in Antigravity" },
};

const PROVIDER_NAME: Record<AgentProviderId, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity", acp: "ACP agents" };
const MAX_LADDER = 8;

function swapped<T>(list: T[], index: number, by: -1 | 1): T[] {
    const next = [...list];
    const target = index + by;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target]!, next[index]!];
    return next;
}

function MoveButtons({ label, index, count, onMove }: { label: string; index: number; count: number; onMove: (by: -1 | 1) => void }) {
    return (
        <div className="flex">
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(-1)}><IconArrowUp aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${label} down`} disabled={index >= count - 1} onClick={() => onMove(1)}><IconArrowDown aria-hidden="true" /></Button>
        </div>
    );
}

/**
 * An ordered pick from a list: the chosen items come first, in order, and can be moved; the rest can be added.
 * At least one stays chosen (turning the step off is how to use none).
 */
function OrderedPick({ name, items, chosen, max = Infinity, onChange }: {
    name: string;
    items: Array<{ id: string; label: string; detail?: string }>;
    chosen: string[];
    max?: number;
    onChange: (chosen: string[]) => void;
}) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const rows = [...chosen, ...items.map((item) => item.id).filter((id) => !chosen.includes(id))];
    return (
        <ul className="mt-2 flex flex-col gap-1" aria-label={name}>
            {rows.map((id, index) => {
                const item = byId.get(id) ?? { id, label: id, detail: undefined };
                const on = index < chosen.length;
                return (
                    <li key={id} className="flex items-center gap-2 rounded-lg border border-border px-2 py-1">
                        <input type="checkbox" className="size-3.5 accent-primary" aria-label={`Use ${item.label}`} checked={on}
                            disabled={on ? chosen.length === 1 : chosen.length >= max}
                            onChange={() => onChange(on ? chosen.filter((c) => c !== id) : [...chosen, id])} />
                        <span className={on ? "min-w-0 flex-1 truncate text-xs" : "min-w-0 flex-1 truncate text-xs text-muted-foreground"}>
                            {item.label}{item.detail && <span className="text-muted-foreground"> · {item.detail}</span>}
                        </span>
                        {on && <MoveButtons label={item.label} index={index} count={chosen.length} onMove={(by) => onChange(swapped(chosen, index, by))} />}
                    </li>
                );
            })}
        </ul>
    );
}

type Readiness = { ready: boolean; reason: string | null; settingsSection: "accounts" | "vault"; settingId: string };

/** Whether a provider can take over an agent. Unknown (still loading, older runtime) counts as ready. */
function useProviderReadiness() {
    const { info } = useRuntime();
    const { status } = useProviderStatus();
    return (id: AgentProviderId): Readiness => {
        const at = {
            settingsSection: id === "opencode" ? "vault" as const : "accounts" as const,
            settingId: id === "antigravity" ? "accounts-antigravity-google" : `accounts-${id}`,
        };
        const name = PROVIDER_NAME[id];
        let reason: string | null = null;
        if (info && !providerIsAvailable(info, id)) reason = `${name} is unavailable on this runtime`;
        else if (id === "claude" || id === "codex") {
            if (status?.[id]?.connected === false) reason = `${name} not connected`;
        } else if (info && (id === "opencode" || id === "antigravity")) {
            const keyed = keyedProviderReadiness(info, id, status?.antigravity?.connected);
            if (!keyed.usable) reason = `${name} not set up`;
        }
        return { ready: reason === null, reason, ...at };
    };
}

function StepRow({ id, kind, index, count, text, enabled, note, switchDisabled, onMove, onToggle, children }: {
    id: string;
    kind: FallbackStep["kind"] | "claude";
    index: number;
    count: number;
    text: Text;
    enabled: boolean;
    note?: ReactNode;
    switchDisabled?: boolean;
    onMove: (by: -1 | 1) => void;
    onToggle: (enabled: boolean) => void;
    children?: ReactNode;
}) {
    return (
        <div role="listitem" data-step={id} className="flex items-start gap-3 px-4 py-3">
            <span aria-hidden="true" className={cn("grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", !enabled && "opacity-50")}>
                {kind === "model" ? <IconStack2 className="size-4" /> : kind === "account" ? <IconUsers className="size-4" /> : <ProviderIcon provider={kind} className="size-4" />}
            </span>
            <div className="min-w-0 flex-1">
                <label htmlFor={id} className={cn("text-sm font-medium", !enabled && "text-muted-foreground")}>{text.label}</label>
                <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{text.description}</p>
                {note}
                {children}
            </div>
            <MoveButtons label={text.label} index={index} count={count} onMove={onMove} />
            <Switch id={id} className="mt-1.5" checked={enabled} disabled={switchDisabled} onCheckedChange={onToggle} />
        </div>
    );
}

function Skipped({ id, children }: { id: string; children: ReactNode }) {
    return <p role="note" data-testid={`${id}-unavailable`} className="mt-1 max-w-prose text-xs leading-relaxed text-amber-600 dark:text-amber-400">{children}</p>;
}

export interface UsageFallbackProps {
    settings: UserSettings;
    patch: (update: SettingsPatch & Partial<UserSettings>) => Promise<void>;
    /** Linked Codex logins; null or absent while unknown. */
    codexAccounts?: CodexAccount[] | null;
    /** Connected Claude account count when already loaded by the parent. */
    claudeAccountCount?: number | null;
    /** Whose steps are shown below the shared switches; both when absent. */
    provider?: "claude" | "codex";
    /** Optional handler to switch tabs to a provider's screen when "Set up under Providers" is clicked. */
    onJumpToProvider?: (provider: AgentProviderId) => void;
}

function useUsageFallbackState({
    settings,
    patch,
    codexAccounts,
    claudeAccountCount,
    onJumpToProvider,
}: UsageFallbackProps) {
    const client = useClient();
    const { info, openSettings } = useRuntime();
    const chains = fallbackChains(settings.usageFallback);
    const { value, claude, codex, legacy } = chains;
    const readiness = useProviderReadiness();
    // What the account step could actually use right now (best effort: an older runtime just shows no hint).
    const [fetchedAccountCount, setFetchedAccountCount] = useState<number | null>(null);
    useEffect(() => {
        if (claudeAccountCount !== undefined && claudeAccountCount !== null) return;
        if (typeof client.claudeAccounts !== "function") return;
        let cancelled = false;
        void (async () => {
            try { const accounts = await client.claudeAccounts(); if (!cancelled) setFetchedAccountCount(accounts.length); } catch { /* older runtime */ }
        })();
        return () => { cancelled = true; };
    }, [client, claudeAccountCount]);
    const accountCount = claudeAccountCount ?? fetchedAccountCount;

    const save = (next: Partial<FallbackChains>) => void patch({ usageFallback: fallbackValue({ ...chains, ...next }) });
    const editClaude = (step: FallbackStep) => save({ claude: claude.map((s) => (s.kind === step.kind ? step : s)) });
    const editCodex = (step: CodexStep) => save({ codex: codex.map((s) => (s.kind === step.kind ? step : s)) });

    const models = (p: AgentProviderId) => normalizeModels(info?.providers.find((entry) => entry.id === p)?.models).filter((m) => m.value !== "");

    /** Readiness line and model picker of a step that hands the agent to another provider. */
    function destination(id: string, targetProvider: AgentProviderId, step: { enabled: boolean; model: string }, onModel: (model: string) => void) {
        const state = readiness(targetProvider);
        const options = [{ value: "auto", label: "Auto", description: "Floq picks the model" }, ...models(targetProvider)];
        if (!options.some((o) => o.value === step.model)) options.push({ value: step.model, label: step.model, description: "Not in the current model list" });
        function setUp() {
            if (state.settingsSection === "vault") openSettings("vault");
            else if (onJumpToProvider) onJumpToProvider(targetProvider);
            else document.querySelector(`[data-setting-id="${state.settingId}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
        }
        return {
            switchDisabled: !state.ready && !step.enabled,
            note: state.ready ? <p data-testid={`${id}-ready`} className="mt-1 text-xs text-muted-foreground">Connected</p> : (
                <Skipped id={id}>
                    {state.reason}, skipped.{" "}
                    <button
                        type="button"
                        className="rounded underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                        onClick={setUp}
                    >
                        {state.settingsSection === "vault" ? "Set up in Vault" : "Set up under Providers"}
                    </button>
                </Skipped>
            ),
            picker: step.enabled && (
                <div className="mt-2 max-w-xs">
                    <ModelSelect provider={targetProvider} options={options} value={step.model} onChange={onModel} label={`${PROVIDER_NAME[targetProvider]} model`} />
                </div>
            ),
        };
    }

    return {
        value,
        claude,
        codex,
        legacy,
        accountCount,
        /** Whether a step that is on could take over right now. */
        usable: (origin: "claude" | "codex") => (kind: FallbackStep["kind"] | "claude") => kind === "model" ? true : kind === "account" ? ((origin === "claude" ? accountCount : codexAccounts?.filter((a) => a.state === "connected").length) ?? 2) > 1 : readiness(kind).ready,
        codexCatalog: models("codex"),
        connectedCodex: codexAccounts?.filter((a) => a.state === "connected").length,
        save,
        editClaude,
        editCodex,
        destination,
    };
}

/**
 * Inline fallback controls rendered inside the unified Accounts & usage-limit fallback section for a provider.
 * Uses the ordered accounts list above as the account fallback chain instead of repeating accounts.
 */
export function InlineUsageFallbackRows(props: UsageFallbackProps) {
    const { provider } = props;
    const {
        value,
        claude,
        codex,
        legacy,
        accountCount,
        codexCatalog,
        connectedCodex,
        usable,
        save,
        editClaude,
        editCodex,
        destination,
    } = useUsageFallbackState(props);

    const claudeRows = (
        <>
            <div className="px-4 pt-4 pb-2">
                <h4 className="text-sm font-medium">When a Claude agent hits its limit</h4>
                <p data-testid="claude-fallback-preview" className="mt-1 flex max-w-prose items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"><IconInfoCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{fallbackPreview("claude", claude, usable("claude"))}</p>
            </div>
            <div className="flex flex-col divide-y divide-border" role="list" aria-label="Claude fallback order">
                {claude.map((step, index) => {
                    const id = `usage-fallback-${step.kind}`;
                    const to = step.kind === "codex" || step.kind === "opencode" || step.kind === "antigravity"
                        ? destination(id, step.kind, step, (model) => editClaude({ ...step, model })) : null;
                    return (
                        <StepRow
                            key={step.kind}
                            kind={step.kind}
                            id={id}
                            index={index}
                            count={claude.length}
                            text={CLAUDE_TEXT[step.kind]}
                            enabled={step.enabled}
                            switchDisabled={to?.switchDisabled}
                            note={to ? to.note : step.kind === "account" && accountCount !== null && accountCount < 2 && (
                                <Skipped id={id}>No second account connected, skipped</Skipped>
                            )}
                            onMove={(by) => save({ claude: swapped(claude, index, by) })}
                            onToggle={(enabled) => editClaude({ ...step, enabled })}
                        >
                            {to?.picker}
                        </StepRow>
                    );
                })}
            </div>
            <p className="p-4 text-xs leading-relaxed text-muted-foreground">
                Switching to another provider can change what you are billed.
            </p>
        </>
    );

    const codexRows = (
        <>
            <div className="px-4 pt-4 pb-2">
                <h4 className="text-sm font-medium">When a Codex agent hits its limit</h4>
                <p data-testid="codex-fallback-preview" className="mt-1 flex max-w-prose items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"><IconInfoCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{fallbackPreview("codex", codex, usable("codex"))}</p>
            </div>
            <div className="flex flex-col divide-y divide-border" role="list" aria-label="Codex fallback order">
                {codex.map((step, index) => {
                    const id = `codex-fallback-${step.kind}`;
                    const to = step.kind === "claude" || step.kind === "opencode" || step.kind === "antigravity"
                        ? destination(id, step.kind, step, (model) => editCodex({ ...step, model })) : null;
                    return (
                        <StepRow
                            key={step.kind}
                            kind={step.kind}
                            id={id}
                            index={index}
                            count={codex.length}
                            text={CODEX_TEXT[step.kind]}
                            enabled={step.enabled}
                            switchDisabled={to?.switchDisabled}
                            note={to ? to.note : step.kind === "account" && connectedCodex !== undefined && connectedCodex < 2 && (
                                <Skipped id={id}>No second Codex account connected, skipped</Skipped>
                            )}
                            onMove={(by) => save({ codex: swapped(codex, index, by) })}
                            onToggle={(enabled) => editCodex({ ...step, enabled })}
                        >
                            {to?.picker}
                            {step.kind === "model" && step.enabled && (
                                <OrderedPick
                                    name="Codex model ladder"
                                    max={MAX_LADDER}
                                    items={codexCatalog.map((m) => ({ id: m.value, label: m.label }))}
                                    chosen={step.ladder}
                                    onChange={(ladder) => editCodex({ ...step, ladder })}
                                />
                            )}
                        </StepRow>
                    );
                })}
            </div>
            {!legacy && (
                <p className="p-4 text-xs leading-relaxed text-muted-foreground">
                    Switching to another provider can change what you are billed.
                </p>
            )}
        </>
    );

    return (
        <>
            <SettingRow
                settingId="accounts-fallback"
                label="Keep agents working"
                htmlFor="usage-fallback-enabled"
                description={value.enabled
                    ? "At a usage limit, Floq tries the steps below from the top."
                    : "At a usage limit, agents wait until it resets."}
            >
                <Switch
                    id="usage-fallback-enabled"
                    checked={value.enabled}
                    onCheckedChange={(v) => save({ value: { ...value, enabled: v } })}
                />
            </SettingRow>
            {value.enabled && (
                <>
                    <SettingRow
                        settingId="accounts-swapback"
                        label="Switch back after the reset"
                        htmlFor="usage-fallback-swapback"
                        description="Applies to both Claude and Codex agents, once the agent is idle."
                    >
                        <Switch
                            id="usage-fallback-swapback"
                            checked={value.swapBack}
                            onCheckedChange={(v) => save({ value: { ...value, swapBack: v } })}
                        />
                    </SettingRow>
                    {provider !== "codex" && claudeRows}
                    {provider !== "claude" && codexRows}
                </>
            )}
        </>
    );
}
