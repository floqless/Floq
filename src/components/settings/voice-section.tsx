import { useEffect, useState } from "react";
import { IconMicrophone, IconPlayerPlay, IconTrash, IconDownload, IconX, IconAlertTriangle, IconCheck } from "@/components/icons";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useVoice } from "@/lib/voice/use-voice";
import { wakePhrases, type SttModelId, type TtsEngineId, type VoiceLang, type VoiceModelStatus, type VoiceSettings } from "@/lib/voice/contract";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ModelPicker } from "@/components/agents/model-picker";
import { useUsableProviders } from "@/components/agents/use-usable-providers";
import { useBots } from "@/lib/bots-store";
import type { AgentProviderId } from "@/lib/runtime/types";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

/** Words so common that a wake phrase made of them alone fires on ordinary speech. */
const COMMON_WORDS = new Set(["the", "and", "you", "yes", "not", "hey", "ok", "okay", "oi", "olá", "ola", "sim", "não", "nao", "que", "uma", "com", "para", "computer", "computador", "assistant", "assistente"]);
const STT_MODELS: { id: SttModelId; label: string }[] = [
    { id: "whisper-base", label: "Whisper base (~150 MB, faster)" },
    { id: "whisper-small", label: "Whisper small (~480 MB, more accurate)" },
];
/** Radix Select items cannot have an empty value: this stands for "no voice chosen" (ttsVoice null). */
const AUTO_VOICE = "__auto__";
const SUPERTONIC_VOICES = [
    ...["F1", "F2", "F3", "F4", "F5"].map((id, i) => ({ id, label: `Female ${i + 1}` })),
    ...["M1", "M2", "M3", "M4", "M5"].map((id, i) => ({ id, label: `Male ${i + 1}` })),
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
            <Button
                type="button"
                variant="secondary"
                id="voice-ptt"
                aria-label="Push-to-talk shortcut"
                className="min-w-44 justify-start"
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
                {recording ? <span className="text-muted-foreground">Press a shortcut…</span> : value ? <KbdGroup>{value.replace("CommandOrControl", "Ctrl").split("+").map((k) => <Kbd key={k}>{k}</Kbd>)}</KbdGroup> : <span className="text-muted-foreground">None</span>}
            </Button>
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
                    <Badge key={prefix || "(none)"} variant="secondary" className="h-7 gap-1 pr-0.5 pl-2.5 text-sm">
                        {prefix || <span className="text-muted-foreground italic">(none: name alone)</span>}
                        <Button type="button" variant="ghost" size="icon-xs" className="rounded-full" aria-label={`Remove prefix ${prefix || "(none)"}`} onClick={() => onChange(prefixes.filter((p) => p !== prefix))}><IconX /></Button>
                    </Badge>
                ))}
                {prefixes.length === 0 && <span className="text-xs text-muted-foreground">No prefixes: only the name wakes it.</span>}
            </div>
            <div className="flex items-center gap-2">
                <Input value={draft} placeholder="Add a prefix, e.g. olá" aria-label="New prefix" className="max-w-52" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
                <Button type="button" variant="secondary" size="sm" disabled={!draft.trim()} onClick={add}>Add</Button>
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
                <span role="status" className="shrink-0">
                    {model.state === "ready" && <Badge variant="secondary"><IconCheck data-icon="inline-start" aria-hidden="true" />Ready</Badge>}
                    {model.state === "missing" && <Badge variant="outline">Not downloaded</Badge>}
                    {model.state === "downloading" && <Badge variant="outline" className="tabular-nums">{Math.round((model.progress ?? 0) * 100)}%</Badge>}
                    {model.state === "error" && <Badge variant="destructive">Failed</Badge>}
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
    const { bots } = useBots();
    const { usable } = useUsableProviders();
    const own = bots.filter((b) => !b.recruitedBy);
    const assistant = name || "Floq";
    const runsOn: AgentProviderId = settings.assistant?.provider ?? usable[0] ?? "claude";
    // A bot that was deleted since cannot get a request: the choice then shows empty instead of someone else.
    const target = settings.target.kind === "bot" ? `bot:${settings.target.id}` : settings.target.kind;
    const chosenBot = settings.target.kind === "bot" ? own.find((b) => target === `bot:${b.id}`) : undefined;
    const chooseTarget = (value: string) => patch({ target: value.startsWith("bot:") ? { kind: "bot", id: value.slice(4) } : { kind: value === "last" ? "last" : "general" } });
    return (
        <SettingsPage title="Voice" description="Talk to your agents.">
            <SettingsGroup>
                <SettingRow settingId="voice-enabled" label="Voice control" htmlFor="voice-enabled" description="Talk to your agents through the island. Speech is recognised on this computer: the audio never leaves it. Models download once, on demand, and are not part of the installer.">
                    <Switch id="voice-enabled" checked={settings.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
                </SettingRow>
            </SettingsGroup>
            {voice.warnings.length > 0 && (
                <div className="flex flex-col gap-2">
                    {voice.warnings.map((w) => <Alert key={w}><IconAlertTriangle aria-hidden="true" className="text-amber-500" /><AlertDescription>{w}</AlertDescription></Alert>)}
                </div>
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
                                <SettingRow stack settingId="voice-prefixes" label="Prefixes" description="Said before the name. Allow the name alone to wake without a prefix.">
                                    <PrefixChips prefixes={settings.prefixes} onChange={(prefixes) => patch({ prefixes })} />
                                </SettingRow>
                                <SettingRow stack settingId="voice-phrases" label="You can say" description={phrases.length ? undefined : "Enter a name to get a wake phrase."}>
                                    {phrases.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Wake phrases">{phrases.map((p) => <Badge key={p} variant="outline" className="h-7 px-2.5 text-sm">“{p}”</Badge>)}</div>}
                                </SettingRow>
                            </>
                        )}
                    </SettingsGroup>
                    <SettingsGroup title="Recognition">
                        <SettingRow settingId="voice-language" label="Language" htmlFor="voice-lang">
                            <Select value={settings.lang} onValueChange={(lang) => patch({ lang: lang as VoiceLang })}>
                                <SelectTrigger id="voice-lang" className="w-44"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="pt">Português</SelectItem>
                                    <SelectItem value="en">English</SelectItem>
                                </SelectContent>
                            </Select>
                        </SettingRow>
                        <SettingRow settingId="voice-speech-model" label="Speech model" htmlFor="voice-stt" description="Whisper turns your request into text. The larger model is slower on computers without a GPU.">
                            <Select value={settings.sttModel} onValueChange={(sttModel) => patch({ sttModel: sttModel as SttModelId })}>
                                <SelectTrigger id="voice-stt" className="w-72"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {STT_MODELS.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </SettingRow>
                        <div role="group" aria-label="Voice models" className="divide-y divide-border">
                            {voice.models.length === 0 && <p className="px-4 py-3 text-xs text-muted-foreground">Models are not downloaded yet.</p>}
                            {voice.models.map((m) => <ModelRow key={m.id} model={m} />)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 p-4">
                            <Button type="button" size="sm" disabled={downloading || allReady} onClick={() => void voice.downloadModels().catch(() => undefined)}><IconDownload data-icon="inline-start" />{downloading ? "Downloading…" : allReady ? "All downloaded" : anyReady ? "Download missing" : "Download"}</Button>
                            <Button type="button" variant="secondary" size="sm" disabled={downloading || !anyReady} onClick={() => void voice.deleteModels()}><IconTrash data-icon="inline-start" />Delete</Button>
                        </div>
                    </SettingsGroup>
                    <SettingsGroup title="Replies">
                        <SettingRow settingId="voice-speak-replies" label="Speak replies" htmlFor="voice-speak" description="Reads a short summary of the agent’s answer aloud.">
                            <Switch id="voice-speak" checked={settings.speakReplies} onCheckedChange={(speakReplies) => patch({ speakReplies })} />
                        </SettingRow>
                        {settings.speakReplies && (
                            <SettingRow settingId="voice-engine" label="Voice engine" htmlFor="voice-tts-engine" description={settings.ttsEngine === "supertonic" ? "Supertonic: a natural on-device voice (about 400 MB, downloaded once). Replies use the Windows voice until the download finishes." : "The voices installed in Windows."}>
                                <Select value={settings.ttsEngine} onValueChange={(ttsEngine) => patch({ ttsEngine: ttsEngine as TtsEngineId })}>
                                    <SelectTrigger id="voice-tts-engine" className="w-60"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="supertonic">Supertonic (natural, on-device)</SelectItem>
                                        <SelectItem value="system">Windows voices</SelectItem>
                                    </SelectContent>
                                </Select>
                            </SettingRow>
                        )}
                        {settings.speakReplies && settings.ttsEngine === "supertonic" && (
                            <SettingRow label="Voice" htmlFor="voice-tts-style">
                                <Select value={settings.ttsStyle} onValueChange={(ttsStyle) => patch({ ttsStyle })}>
                                    <SelectTrigger id="voice-tts-style" className="w-60"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        {SUPERTONIC_VOICES.map((v) => <SelectItem key={v.id} value={v.id}>{v.label}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                                <Button type="button" variant="secondary" size="sm" disabled={testing} onClick={() => { setTesting(true); voice.testVoice(); }}><IconPlayerPlay data-icon="inline-start" />Test</Button>
                            </SettingRow>
                        )}
                        {settings.speakReplies && settings.ttsEngine === "system" && (
                            <SettingRow label="Voice" htmlFor="voice-tts">
                                <Select value={settings.ttsVoice ?? AUTO_VOICE} onValueChange={(uri) => patch({ ttsVoice: uri === AUTO_VOICE ? null : uri })}>
                                    <SelectTrigger id="voice-tts" className="w-60"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value={AUTO_VOICE}>Automatic</SelectItem>
                                        {voice.voices.map((v) => <SelectItem key={v.uri} value={v.uri}>{v.name}{v.local ? "" : " (online)"}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                                <Button type="button" variant="secondary" size="sm" disabled={testing} onClick={() => { setTesting(true); voice.testVoice(); }}><IconPlayerPlay data-icon="inline-start" />Test</Button>
                            </SettingRow>
                        )}
                    </SettingsGroup>
                    <SettingsGroup title="Behavior">
                        <SettingRow settingId="voice-push-to-talk" label="Push-to-talk shortcut" htmlFor="voice-ptt" description="Works anywhere, even when Floq is in the background. Needs at least one modifier key.">
                            <ShortcutRecorder value={settings.pushToTalk} onChange={(pushToTalk) => patch({ pushToTalk })} />
                        </SettingRow>
                        <SettingRow settingId="voice-target" label="Send requests to" htmlFor="voice-target" description={target === "general" ? `${assistant} is there for voice only and stays out of your bots. It knows every project and hands work to the right agent.` : target === "last" ? "The agent whose chat you opened last." : chosenBot ? `Goes on in the latest chat with ${chosenBot.name}.` : "This bot was deleted. Choose who gets your requests."}>
                            <Select value={target.startsWith("bot:") && !chosenBot ? "" : target} onValueChange={chooseTarget}>
                                <SelectTrigger id="voice-target" className="w-60"><SelectValue placeholder="Choose a bot" /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="general">{assistant}, voice assistant</SelectItem>
                                    {own.map((b) => <SelectItem key={b.id} value={`bot:${b.id}`}><span className="flex items-center gap-2"><AgentAvatar session={{ id: b.id, botId: b.id, provider: b.provider }} size={18} badge={false} />{b.name}</span></SelectItem>)}
                                    <SelectItem value="last">Last opened agent</SelectItem>
                                </SelectContent>
                            </Select>
                        </SettingRow>
                        {target === "general" && (
                            <SettingRow settingId="voice-assistant-model" label={`${assistant} runs on`} description="A small, fast model answers sooner.">
                                <ModelPicker provider={runsOn} model={settings.assistant?.model ?? null} onPick={(provider, model) => patch({ assistant: { provider, model } })} />
                            </SettingRow>
                        )}
                        <SettingRow settingId="voice-confirm-delay" label="Confirm delay" htmlFor="voice-confirm" description="Seconds the text waits on the island, editable, before it is sent. 0 sends at once.">
                            <Input id="voice-confirm" type="number" min={0} max={10} step={1} value={settings.confirmSeconds} className="w-20" onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) patch({ confirmSeconds: Math.min(10, Math.max(0, Math.round(n))) }); }} />
                            <span className="text-xs text-muted-foreground">s</span>
                        </SettingRow>
                        <SettingRow settingId="voice-try" label="Try it" description={settings.wakeEnabled && phrases[0] ? `Or say “${phrases[0]}”.` : undefined}>
                            <Button type="button" variant="secondary" size="sm" onClick={() => voice.startManual()}><IconMicrophone data-icon="inline-start" />Start listening</Button>
                        </SettingRow>
                    </SettingsGroup>
                </>
            )}
        </SettingsPage>
    );
}
