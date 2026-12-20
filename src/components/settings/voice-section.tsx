import { useEffect, useState } from "react";
import { IconMicrophone, IconPlayerPlay, IconTrash, IconDownload, IconX, IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useVoice } from "@/lib/voice/use-voice";
import { wakePhrases, type SttModelId, type VoiceLang, type VoiceModelStatus, type VoiceSettings } from "@/lib/voice/contract";
import { SettingRow, SettingsGroup } from "./ui";

/** Words so common that a wake phrase made of them alone fires on ordinary speech. */
const COMMON_WORDS = new Set(["the", "and", "you", "yes", "not", "hey", "ok", "okay", "oi", "olá", "ola", "sim", "não", "nao", "que", "uma", "com", "para", "computer", "computador", "assistant", "assistente"]);
const STT_MODELS: { id: SttModelId; label: string }[] = [
    { id: "whisper-base", label: "Whisper base (~150 MB, faster)" },
    { id: "whisper-small", label: "Whisper small (~480 MB, more accurate)" },
];
const formatBytes = (bytes: number | null) => (bytes === null ? "" : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/** Tauri accelerator string from a key event ("CommandOrControl+Shift+Space"); null while only modifiers are down. */
function acceleratorFromEvent(e: React.KeyboardEvent): string | null {
    const key = e.key;
    if (["Control", "Shift", "Alt", "Meta", "AltGraph"].includes(key)) return null;
    const mods = [(e.ctrlKey || e.metaKey) && "CommandOrControl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean) as string[];
    const named: Record<string, string> = { " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Escape: "Escape", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete" };
    const main = named[key] ?? (/^F\d{1,2}$/.test(key) ? key : key.length === 1 ? key.toUpperCase() : null);
    if (!main || mods.length === 0) return null; // a global shortcut needs at least one modifier
    return [...mods, main].join("+");
}

function ShortcutRecorder({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
    const [recording, setRecording] = useState(false);
    return (
        <div className="flex items-center gap-2">
            <button
                type="button"
                id="voice-ptt"
                aria-label="Push-to-talk shortcut"
                className="h-8 min-w-44 rounded-lg border border-input bg-background/45 px-2.5 text-left text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/70"
                onClick={() => setRecording(true)}
                onBlur={() => setRecording(false)}
                onKeyDown={(e) => {
                    if (!recording) return;
                    e.preventDefault();
                    if (e.key === "Escape") { setRecording(false); return; }
                    const accelerator = acceleratorFromEvent(e);
                    if (accelerator) { onChange(accelerator); setRecording(false); }
                }}
            >
                {recording ? <span className="text-muted-foreground">Press a shortcut…</span> : value ? <span className="font-mono text-xs">{value.replace("CommandOrControl", "Ctrl")}</span> : <span className="text-muted-foreground">None</span>}
            </button>
            {value && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear shortcut" onClick={() => onChange(null)}><IconX /></Button>}
        </div>
    );
}

function PrefixChips({ prefixes, onChange }: { prefixes: string[]; onChange: (next: string[]) => void }) {
    const [draft, setDraft] = useState("");
    const add = () => {
        const value = draft.trim().toLowerCase();
        if (value && !prefixes.includes(value)) onChange([...prefixes, value]);
        setDraft("");
    };
    return (
        <div className="flex w-full flex-col gap-2">
            <div className="flex flex-wrap gap-1.5">
                {prefixes.map((prefix) => (
                    <span key={prefix || "(none)"} className="inline-flex h-7 items-center gap-1 rounded-full bg-muted pl-2.5 pr-1 text-sm">
                        {prefix || <em className="text-muted-foreground">(none: name alone)</em>}
                        <button type="button" className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground" aria-label={`Remove prefix ${prefix || "(none)"}`} onClick={() => onChange(prefixes.filter((p) => p !== prefix))}><IconX className="size-3" /></button>
                    </span>
                ))}
                {prefixes.length === 0 && <span className="text-xs text-muted-foreground">No prefixes: only the name wakes it.</span>}
            </div>
            <div className="flex items-center gap-2">
                <Input value={draft} placeholder="Add a prefix, e.g. olá" aria-label="New prefix" className="max-w-52" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
                <Button type="button" variant="outline" size="sm" disabled={!draft.trim()} onClick={add}>Add</Button>
                <Button type="button" variant="ghost" size="sm" disabled={prefixes.includes("")} onClick={() => onChange([...prefixes, ""])}>Allow name alone</Button>
            </div>
        </div>
    );
}

function ModelRow({ model }: { model: VoiceModelStatus }) {
    return (
        <div className="flex flex-col gap-1.5 px-4 py-3">
            <div className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{model.label}{model.bytes !== null && <span className="ml-2 text-xs text-muted-foreground">{formatBytes(model.bytes)}</span>}</span>
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" role="status">
                    {model.state === "ready" && <><IconCheck className="size-3.5 text-primary-text" aria-hidden="true" />Ready</>}
                    {model.state === "missing" && "Not downloaded"}
                    {model.state === "downloading" && `${Math.round((model.progress ?? 0) * 100)}%`}
                    {model.state === "error" && <span className="text-destructive">Failed</span>}
                </span>
            </div>
            {model.state === "downloading" && <Progress value={Math.round((model.progress ?? 0) * 100)} aria-label={`Downloading ${model.label}`} />}
            {model.state === "error" && model.error && <p role="alert" className="text-xs text-destructive">{model.error}</p>}
        </div>
    );
}

export default function VoiceSection() {
    const voice = useVoice();
    const { settings, update } = voice;
    const patch = (p: Partial<VoiceSettings>) => update(p);
    const name = settings.name.trim();
    const nameWarning = name.length > 0 && name.replace(/\s/g, "").length < 3 ? "A name shorter than 3 letters wakes by accident." : COMMON_WORDS.has(name.toLowerCase()) && settings.prefixes.every((p) => !p.trim() || COMMON_WORDS.has(p.trim().toLowerCase())) ? "This is a very common word and will wake the assistant by accident. Use a more distinctive name." : null;
    const phrases = wakePhrases(settings);
    const downloading = voice.models.some((m) => m.state === "downloading");
    const anyReady = voice.models.some((m) => m.state === "ready");
    const allReady = voice.models.length > 0 && voice.models.every((m) => m.state === "ready");
    const [testing, setTesting] = useState(false);
    useEffect(() => { if (!testing) return; const t = setTimeout(() => setTesting(false), 2500); return () => clearTimeout(t); }, [testing]);
    const target = settings.target.kind;
    return (
        <section className="space-y-5">
            <h2 className="text-lg font-semibold">Voice</h2>
            <SettingsGroup>
                <SettingRow settingId="voice-enabled" label="Voice control" htmlFor="voice-enabled" description="Talk to your agents through the island. Speech is recognised on this computer: the audio never leaves it. Models download once, on demand, and are not part of the installer.">
                    <Switch id="voice-enabled" checked={settings.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
                </SettingRow>
            </SettingsGroup>
            {voice.warnings.length > 0 && (
                <ul className="flex flex-col gap-1.5 rounded-2xl border border-border bg-muted/40 p-3 text-sm" role="alert">
                    {voice.warnings.map((w) => <li key={w} className="flex items-start gap-2"><IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />{w}</li>)}
                </ul>
            )}
            {settings.enabled && (
                <>
                    <SettingsGroup title="Wake phrase">
                        <SettingRow settingId="voice-wake" label="Wake phrase" htmlFor="voice-wake" description="Always listening for your phrase. Off: use only the push-to-talk shortcut or the Try it button.">
                            <Switch id="voice-wake" checked={settings.wakeEnabled} onCheckedChange={(wakeEnabled) => patch({ wakeEnabled })} />
                        </SettingRow>
                        {settings.wakeEnabled && (
                            <>
                                <SettingRow label="Name" htmlFor="voice-name" description={nameWarning ? <span className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400"><IconAlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />{nameWarning}</span> : "What you call the assistant."}>
                                    <Input id="voice-name" value={settings.name} maxLength={24} className="w-44" onChange={(e) => patch({ name: e.target.value })} />
                                </SettingRow>
                                <SettingRow stack label="Prefixes" description="Said before the name. Allow the name alone to wake without a prefix.">
                                    <PrefixChips prefixes={settings.prefixes} onChange={(prefixes) => patch({ prefixes })} />
                                </SettingRow>
                                <SettingRow stack label="You can say" description={phrases.length ? undefined : "Enter a name to get a wake phrase."}>
                                    {phrases.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Wake phrases">{phrases.map((p) => <span key={p} className="inline-flex h-7 items-center rounded-full border border-border px-2.5 text-sm">“{p}”</span>)}</div>}
                                </SettingRow>
                            </>
                        )}
                    </SettingsGroup>
                    <SettingsGroup title="Recognition">
                        <SettingRow label="Language" htmlFor="voice-lang">
                            <NativeSelect id="voice-lang" value={settings.lang} onChange={(e) => patch({ lang: e.target.value as VoiceLang })}>
                                <NativeSelectOption value="pt">Português</NativeSelectOption>
                                <NativeSelectOption value="en">English</NativeSelectOption>
                            </NativeSelect>
                        </SettingRow>
                        <SettingRow label="Speech model" htmlFor="voice-stt" description="Whisper turns your request into text. The larger model is slower on computers without a GPU.">
                            <NativeSelect id="voice-stt" value={settings.sttModel} onChange={(e) => patch({ sttModel: e.target.value as SttModelId })}>
                                {STT_MODELS.map((m) => <NativeSelectOption key={m.id} value={m.id}>{m.label}</NativeSelectOption>)}
                            </NativeSelect>
                        </SettingRow>
                        <div role="group" aria-label="Voice models" className="divide-y divide-border">
                            {voice.models.length === 0 && <p className="px-4 py-3 text-xs text-muted-foreground">Models are not downloaded yet.</p>}
                            {voice.models.map((m) => <ModelRow key={m.id} model={m} />)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 p-4">
                            <Button type="button" size="sm" disabled={downloading || allReady} onClick={() => void voice.downloadModels().catch(() => undefined)}><IconDownload data-icon="inline-start" />{downloading ? "Downloading…" : allReady ? "All downloaded" : anyReady ? "Download missing" : "Download"}</Button>
                            <Button type="button" variant="outline" size="sm" disabled={downloading || !anyReady} onClick={() => void voice.deleteModels()}><IconTrash data-icon="inline-start" />Delete</Button>
                        </div>
                    </SettingsGroup>
                    <SettingsGroup title="Replies">
                        <SettingRow label="Speak replies" htmlFor="voice-speak" description="Reads a short summary of the agent’s answer aloud.">
                            <Switch id="voice-speak" checked={settings.speakReplies} onCheckedChange={(speakReplies) => patch({ speakReplies })} />
                        </SettingRow>
                        {settings.speakReplies && (
                            <SettingRow label="Voice" htmlFor="voice-tts">
                                <NativeSelect id="voice-tts" value={settings.ttsVoice ?? ""} onChange={(e) => patch({ ttsVoice: e.target.value || null })}>
                                    <NativeSelectOption value="">Automatic</NativeSelectOption>
                                    {voice.voices.map((v) => <NativeSelectOption key={v.uri} value={v.uri}>{v.name}{v.local ? "" : " (online)"}</NativeSelectOption>)}
                                </NativeSelect>
                                <Button type="button" variant="outline" size="sm" disabled={testing} onClick={() => { setTesting(true); voice.testVoice(); }}><IconPlayerPlay data-icon="inline-start" />Test</Button>
                            </SettingRow>
                        )}
                    </SettingsGroup>
                    <SettingsGroup title="Behavior">
                        <SettingRow label="Push-to-talk shortcut" htmlFor="voice-ptt" description="Works anywhere, even when Floq is in the background. Needs at least one modifier key.">
                            <ShortcutRecorder value={settings.pushToTalk} onChange={(pushToTalk) => patch({ pushToTalk })} />
                        </SettingRow>
                        <SettingRow label="Send requests to" htmlFor="voice-target" description={target === "general" ? `Your General agent "${settings.name.trim() || "Floq"}" knows every project and hands work to the right one. It starts the first time you call it.` : undefined}>
                            <NativeSelect id="voice-target" value={target === "session" ? "orchestrator" : target} onChange={(e) => patch({ target: { kind: e.target.value as "general" | "orchestrator" | "last" } })}>
                                <NativeSelectOption value="general">General agent (all projects)</NativeSelectOption>
                                <NativeSelectOption value="orchestrator">Orchestrator of the project</NativeSelectOption>
                                <NativeSelectOption value="last">Last used agent</NativeSelectOption>
                            </NativeSelect>
                        </SettingRow>
                        <SettingRow label="Confirm delay" htmlFor="voice-confirm" description="Seconds the text waits on the island, editable, before it is sent. 0 sends at once.">
                            <Input id="voice-confirm" type="number" min={0} max={10} step={1} value={settings.confirmSeconds} className="w-20" onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) patch({ confirmSeconds: Math.min(10, Math.max(0, Math.round(n))) }); }} />
                            <span className="text-xs text-muted-foreground">s</span>
                        </SettingRow>
                        <SettingRow label="Try it" description={settings.wakeEnabled && phrases[0] ? `Or say “${phrases[0]}”.` : undefined}>
                            <Button type="button" variant="outline" size="sm" onClick={() => voice.startManual()}><IconMicrophone data-icon="inline-start" />Start listening</Button>
                        </SettingRow>
                    </SettingsGroup>
                </>
            )}
        </section>
    );
}
