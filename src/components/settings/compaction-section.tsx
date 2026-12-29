import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ProviderIcon } from "@/components/agents/provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgentProviderId, CompactionSettings, CompactionUpdate } from "@/lib/runtime/types";
import { Choice, KeyControl, withCurrent } from "./setting-controls";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

const percent = (n: number) => `${Math.round(n * 100)}%`;
/** What happens in the others when a chat gets too long. None of them lets a plugin replace the conversation. */
const OTHERS: { id: AgentProviderId; name: string }[] = [{ id: "codex", name: "Codex" }, { id: "opencode", name: "OpenCode" }, { id: "antigravity", name: "Antigravity" }];

/** Settings > Compaction: Claude keeps the conversation and drops only what Jev says is not needed any more. */
export default function CompactionSection() {
    const { client } = useRuntime();
    const [settings, setSettings] = useState<CompactionSettings | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<"switch" | "other" | null>(null);

    const load = useCallback(async () => {
        if (!client) return;
        setError("");
        try { setSettings(await client.compaction()); } catch (e) { setError(errorMessage(e)); }
    }, [client]);
    useEffect(() => { void load(); }, [load]);

    async function change(update: CompactionUpdate): Promise<boolean> {
        if (!client) return false;
        setBusy(update.enabled === undefined ? "other" : "switch");
        try {
            setSettings(await client.setCompaction(update));
            if (update.enabled !== undefined) toast.success(update.enabled ? "Jev compaction is on" : "Claude writes a summary again", { description: "Claude agents use it from their next start." });
            return true;
        } catch (e) { toast.error("Could not save compaction", { description: errorMessage(e) }); return false; }
        finally { setBusy(null); }
    }

    const description = "What an agent does when a chat gets too long for its memory.";
    if (!settings) {
        return (
            <SettingsPage title="Compaction" description={description}>
                {error ? <div role="alert" className="space-y-2"><p className="text-sm text-destructive">Could not load compaction: {error}</p><Button type="button" size="sm" variant="secondary" onClick={() => void load()}>Retry</Button></div>
                    : <div role="status" aria-label="Loading compaction"><Skeleton className="h-40 w-full rounded-xl" /></div>}
            </SettingsPage>
        );
    }

    const { enabled, hasKey, installed } = settings;
    const numbers = (id: string, value: number, offered: number[], label: (n: number) => string, save: (n: number) => CompactionUpdate) => (
        <Choice id={id} value={String(value)} options={withCurrent(offered, value).map((n) => ({ value: String(n), label: label(n) }))} disabled={busy !== null} onChange={(v) => void change(save(Number(v)))} />
    );
    return (
        <SettingsPage title="Compaction" description={description}>
            <SettingsGroup title="Claude">
                <SettingRow settingId="compaction-enabled" htmlFor="compaction-enabled" label="Compact with Jev"
                    description={<div className="space-y-1.5" id="compaction-privacy">
                        <p>Claude normally writes a summary and forgets the rest. With this on, every message stays as it was, and only old tool calls and results that Jev finds no longer needed are dropped.</p>
                        <p><strong className="font-medium text-foreground">This sends the conversation to another company.</strong> At each compaction, the messages and the commands of the chat go to TypeSafe. What the tools returned stays here.</p>
                        {!hasKey && <p className="text-foreground">Add a TypeSafe key below. Without it Claude writes its summary.</p>}
                    </div>}>
                    {busy === "switch" && <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner role="presentation" aria-hidden="true" />{installed ? "Saving" : "Installing"}</span>}
                    <Switch id="compaction-enabled" aria-describedby="compaction-privacy" checked={enabled} disabled={busy !== null || (!hasKey && !enabled)} onCheckedChange={(on) => void change({ enabled: on })} />
                </SettingRow>
                <SettingRow settingId="compaction-key" label="TypeSafe API key" description="The same key as in Model routing. Stored encrypted; Claude agents get it when they start.">
                    <KeyControl id="compaction-key" name="TypeSafe" present={hasKey} busy={busy !== null} onSave={(key) => change({ key })} />
                </SettingRow>
            </SettingsGroup>
            {enabled && (
                <SettingsGroup title="How it compacts">
                    <SettingRow settingId="compaction-at" htmlFor="compaction-at" label="Compact at" description="How full the memory of the chat is when it starts by itself. /compact starts it at any time.">
                        {numbers("compaction-at", settings.compactAtPercent, [40, 50, 60, 70, 80, 90], (n) => `${n}% full`, (compactAtPercent) => ({ compactAtPercent }))}
                    </SettingRow>
                    <SettingRow settingId="compaction-keep" htmlFor="compaction-keep" label="Keep when Jev is" description="A lower number keeps more.">
                        {numbers("compaction-keep", settings.keepThreshold, [0.3, 0.4, 0.5, 0.6, 0.7], (n) => `At least ${percent(n)} sure`, (keepThreshold) => ({ keepThreshold }))}
                    </SettingRow>
                    <SettingRow settingId="compaction-recent" htmlFor="compaction-recent" label="Never touch" description="The newest messages stay whole.">
                        {numbers("compaction-recent", settings.preserveRecentMessages, [4, 6, 10, 20, 30], (n) => `Last ${n} messages`, (preserveRecentMessages) => ({ preserveRecentMessages }))}
                    </SettingRow>
                    <SettingRow settingId="compaction-minimum" htmlFor="compaction-minimum" label="Write a summary instead" description="When Jev would free less than this, Claude writes its summary.">
                        {numbers("compaction-minimum", settings.minReductionRatio, [0.1, 0.25, 0.4, 0.5], (n) => `Below ${percent(n)}`, (minReductionRatio) => ({ minReductionRatio }))}
                    </SettingRow>
                </SettingsGroup>
            )}
            <SettingsGroup title="Other agents">
                {OTHERS.map((p) => (
                    <SettingRow key={p.id} label={<span className="flex items-center gap-2"><ProviderIcon provider={p.id} className="size-4" />{p.name}</span>} description="Writes a summary by itself. It has no way for a plugin to keep the conversation instead.">
                        <Badge variant="outline">Own summary</Badge>
                    </SettingRow>
                ))}
            </SettingsGroup>
        </SettingsPage>
    );
}
