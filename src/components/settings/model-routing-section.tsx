import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useModelRouting } from "@/lib/model-routing";
import { errorMessage } from "@/lib/runtime/store";
import type { ModelRoutingKey, ModelRoutingUpdate } from "@/lib/runtime/types";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

const PROVIDERS = [{ value: "auto", label: "The one with a key" }, { value: "typesafe", label: "TypeSafe" }, { value: "openrouter", label: "OpenRouter" }];
const MODELS = [{ value: "typesafe/jev-1.14", label: "Jev 1.14" }, { value: "~typesafe/jev-latest", label: "Latest Jev" }];
const FLOORS = [0.5, 0.6, 0.7, 0.8, 0.9];
const WAITS = [300, 600, 1000, 1500, 2000];

/** The offered values, with the stored one added when it is another. */
const withCurrent = (values: number[], current: number) => (values.includes(current) ? values : [...values, current].sort((a, b) => a - b));

function Choice({ id, value, options, disabled, onChange }: { id: string; value: string; options: { value: string; label: string }[]; disabled: boolean; onChange: (value: string) => void }) {
    return (
        <Select value={value} disabled={disabled} onValueChange={onChange}>
            <SelectTrigger id={id} className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
    );
}

/** One key. The runtime never sends it back, so the field only takes a new one, and it is emptied on every try. */
function KeyControl({ id, name, present, busy, onSave }: { id: string; name: string; present: boolean; busy: boolean; onSave: (value: string | null) => Promise<boolean> }) {
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState("");
    const close = () => { setEditing(false); setValue(""); };
    async function submit(event: FormEvent) {
        event.preventDefault();
        const key = value.trim();
        if (!key || busy) return;
        setValue("");
        if (await onSave(key)) close();
    }
    if (editing) return (
        <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
            <div className="w-56"><PasswordInput id={id} aria-label={`${name} API key`} autoFocus autoComplete="off" spellCheck={false} value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} /></div>
            <Button type="submit" size="sm" disabled={!value.trim() || busy} loading={busy}>Save key</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        </form>
    );
    return (
        <>
            <Badge variant={present ? "secondary" : "outline"}>{present ? "Set" : "Not set"}</Badge>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>{present ? "Replace" : "Add key"}<span className="sr-only"> for {name}</span></Button>
            {present && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onSave(null)}>Remove<span className="sr-only"> the key for {name}</span></Button>}
        </>
    );
}

/** Settings > Model routing: Jev picks the model of agents that start with "Auto". Off until the user turns it on. */
export default function ModelRoutingSection() {
    const { settings, error, retry, save } = useModelRouting();
    const [busy, setBusy] = useState(false);

    async function change(update: ModelRoutingUpdate): Promise<boolean> {
        setBusy(true);
        try { await save(update); return true; }
        catch (e) { toast.error("Could not save model routing", { description: errorMessage(e) }); return false; }
        finally { setBusy(false); }
    }
    const saveKey = (name: ModelRoutingKey) => (value: string | null) => change({ keys: { [name]: value } });

    if (!settings) {
        return (
            <SettingsPage title="Model routing" description="Let Jev pick the model for agents that start with Auto.">
                {error ? <div role="alert" className="space-y-2"><p className="text-sm text-destructive">Could not load model routing: {error}</p><Button type="button" size="sm" variant="secondary" onClick={retry}>Retry</Button></div>
                    : <div role="status" aria-label="Loading model routing"><Skeleton className="h-40 w-full rounded-xl" /></div>}
            </SettingsPage>
        );
    }

    const { keys, provider } = settings;
    const hasKey = provider === "typesafe" ? keys.JEV_API_KEY : provider === "openrouter" ? keys.OPENROUTER_API_KEY : keys.JEV_API_KEY || keys.OPENROUTER_API_KEY;
    return (
        <SettingsPage title="Model routing" description="Agents that start with Auto normally get the model of their role. Jev can read the task and pick a stronger or a cheaper one.">
            <SettingsGroup>
                <SettingRow settingId="model-routing-enabled" htmlFor="model-routing-enabled" label="Pick models with Jev"
                    description={<div className="space-y-1.5" id="model-routing-privacy">
                        <p><strong className="font-medium text-foreground">This sends text to another company.</strong> For each agent that starts with Auto, {settings.sendRole ? "its role and " : ""}up to 4 KB of its task leave your computer. They go to {provider === "typesafe" ? "TypeSafe" : provider === "openrouter" ? "OpenRouter" : "TypeSafe, or to OpenRouter when only that key is set"}. They may be handled outside the EU.</p>
                        <p>Floq first removes the secrets, tokens, email addresses and home folder names it recognizes. It cannot recognize everything.</p>
                        {!hasKey && <p className="text-foreground">Add {provider === "openrouter" ? "an OpenRouter" : provider === "typesafe" ? "a TypeSafe" : "an API"} key below to use it.</p>}
                    </div>}>
                    <Switch id="model-routing-enabled" aria-describedby="model-routing-privacy" checked={settings.enabled} disabled={busy || (!hasKey && !settings.enabled)} onCheckedChange={(enabled) => void change({ enabled })} />
                </SettingRow>
                <SettingRow settingId="model-routing-send-role" htmlFor="model-routing-send-role" label="Also send the role" description="For example “reviewer”. It helps Jev choose.">
                    <Switch id="model-routing-send-role" checked={settings.sendRole} disabled={busy} onCheckedChange={(sendRole) => void change({ sendRole })} />
                </SettingRow>
            </SettingsGroup>
            <SettingsGroup title="Access">
                <SettingRow settingId="model-routing-provider" htmlFor="model-routing-provider" label="Send to" description="The service Floq asks.">
                    <Choice id="model-routing-provider" value={provider ?? "auto"} options={PROVIDERS} disabled={busy} onChange={(v) => void change({ provider: v === "typesafe" || v === "openrouter" ? v : null })} />
                </SettingRow>
                <SettingRow settingId="model-routing-key-typesafe" label="TypeSafe API key" description="Stored encrypted on your runtime and never shown again.">
                    <KeyControl id="model-routing-key-typesafe" name="TypeSafe" present={keys.JEV_API_KEY} busy={busy} onSave={saveKey("JEV_API_KEY")} />
                </SettingRow>
                <SettingRow settingId="model-routing-key-openrouter" label="OpenRouter API key" description="Stored encrypted on your runtime and never shown again.">
                    <KeyControl id="model-routing-key-openrouter" name="OpenRouter" present={keys.OPENROUTER_API_KEY} busy={busy} onSave={saveKey("OPENROUTER_API_KEY")} />
                </SettingRow>
            </SettingsGroup>
            <SettingsGroup title="How it chooses">
                <SettingRow settingId="model-routing-model" htmlFor="model-routing-model" label="Jev version" description="The version that reads the task.">
                    <Choice id="model-routing-model" value={settings.model} options={MODELS.some((m) => m.value === settings.model) ? MODELS : [...MODELS, { value: settings.model, label: settings.model }]} disabled={busy} onChange={(model) => void change({ model })} />
                </SettingRow>
                <SettingRow settingId="model-routing-apply-effort" htmlFor="model-routing-apply-effort" label="Set the effort too" description="Jev also picks how long the model thinks.">
                    <Switch id="model-routing-apply-effort" checked={settings.applyEffort} disabled={busy} onCheckedChange={(applyEffort) => void change({ applyEffort })} />
                </SettingRow>
                <SettingRow settingId="model-routing-confidence" htmlFor="model-routing-confidence" label="How sure Jev must be" description="Below this, the agent gets the model of its role.">
                    <Choice id="model-routing-confidence" value={String(settings.confidenceFloor)} options={withCurrent(FLOORS, settings.confidenceFloor).map((n) => ({ value: String(n), label: `${Math.round(n * 100)}%` }))} disabled={busy} onChange={(v) => void change({ confidenceFloor: Number(v) })} />
                </SettingRow>
                <SettingRow settingId="model-routing-timeout" htmlFor="model-routing-timeout" label="Longest wait" description="After this, the agent starts with the model of its role.">
                    <Choice id="model-routing-timeout" value={String(settings.timeoutMs)} options={withCurrent(WAITS, settings.timeoutMs).map((n) => ({ value: String(n), label: `${n / 1000} s` }))} disabled={busy} onChange={(v) => void change({ timeoutMs: Number(v) })} />
                </SettingRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
