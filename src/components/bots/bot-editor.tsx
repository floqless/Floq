import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { IconAdjustments, IconChevronDown, IconTrash, IconX } from "@/components/icons";
import { cn } from "cn";
import ModelSelect, { normalizeModels } from "@/components/agents/model-select";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import SetupAgentsDialog from "@/components/agents/setup-agents-dialog";
import { useAcpAgents } from "@/components/agents/use-acp-agents";
import { AGENT_PROVIDERS, providerIsAvailable, useUsableProviders, type AgentProviderId } from "@/components/agents/use-usable-providers";
import ProjectPicker from "@/components/projects/project-picker";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ErrorBanner } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { PageTitle } from "@/components/window/page-title";
import { acpAgentsToModelChoices } from "@/lib/acp-agents";
import { applyTemplate, BOT_LIMITS, botConversations, botProblems, templateText, type BotText } from "@/lib/bots";
import { dropBot, putBot, reloadBots, showConversation, useBots } from "@/lib/bots-store";
import { loadComposerPrefs } from "@/lib/prefs";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Bot, BotInput, BotTemplate, ReasoningEffort } from "@/lib/runtime/types";
import { AvatarChooser } from "./avatar-chooser";
import { BotAvatar } from "./bot-avatar";
import { templateFace } from "./faces";
import { onRadioKeys } from "./radio-keys";
import { useBotTemplates } from "./use-bot-templates";
import "./bots.css";

const NO_TEXT: BotText = { name: "", job: "", instructions: "" };
const EFFORTS: { value: ReasoningEffort | "default"; label: string }[] = [
    { value: "default", label: "Model default" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" },
];
const INVALID = 'input[aria-invalid="true"], textarea[aria-invalid="true"]';

/** Makes a bot, or changes one. The bot itself comes first (face, name, job, how it works); what it runs on is one line. */
export function BotEditor({ bot, onClose }: { bot: Bot | null; onClose: () => void }) {
    const { client, info, projects, sessions, navigate, refresh } = useRuntime();
    const { bots } = useBots();
    const { templates, error: templatesError, retry } = useBotTemplates(bot === null);
    const { usable, loading: checking } = useUsableProviders();
    const id = useId();
    const form = useRef<HTMLFormElement>(null);

    const [text, setText] = useState<BotText>(bot ? { name: bot.name, job: bot.job, instructions: bot.instructions } : NO_TEXT);
    const [template, setTemplate] = useState<BotTemplate | null>(null);
    const [kept, setKept] = useState(false);
    const [seed, setSeed] = useState(() => bot?.avatarSeed ?? templateFace("assistant"));
    /** The user chose this face: a template no longer changes it. */
    const [ownFace, setOwnFace] = useState(bot !== null);
    const [empty, setEmpty] = useState(false);
    const [engine, setEngine] = useState(false);
    const [chosen, setChosen] = useState<AgentProviderId | null>(bot?.provider ?? null);
    const [model, setModel] = useState(bot?.model ?? "");
    const [effort, setEffort] = useState<ReasoningEffort | "default">(bot?.effort ?? "default");
    const [projectId, setProjectId] = useState<string | null>(bot?.projectId ?? null);
    const [canRecruit, setCanRecruit] = useState(bot?.canRecruit ?? true);
    const [more, setMore] = useState(false);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [setup, setSetup] = useState(false);
    const [removing, setRemoving] = useState(false);

    // The provider used last, if it still works, or else the first one that does.
    const last = loadComposerPrefs().provider;
    const provider: AgentProviderId = chosen ?? usable.find((p) => p === last) ?? usable[0] ?? "claude";
    const offered = AGENT_PROVIDERS.filter((p) => p === provider || usable.includes(p) || (info && providerIsAvailable(info, p)));
    const { agents: acpAgents } = useAcpAgents(provider === "acp");
    const models = provider === "acp" ? acpAgentsToModelChoices(acpAgents) : normalizeModels(info?.providers.find((p) => p.id === provider)?.models);
    // A saved model the runtime does not list (any more) stays what it is until the user picks another one.
    if (model && !models.some((m) => m.value === model)) models.push({ value: model, label: model });
    const connected = checking || usable.includes(provider);

    const problems = botProblems(text);
    const problem = (field: keyof BotText) => (tried || field !== "name" ? problems[field] : undefined);

    function pick(next: BotTemplate, replace = false) {
        const wanted = templateText(next, bots);
        const result = applyTemplate(text, template && templateText(template, bots), wanted);
        setText(replace ? wanted : result.text);
        setKept(!replace && result.kept.length > 0);
        setTemplate(next);
        setEmpty(false);
        if (!ownFace) setSeed(templateFace(next.id));
    }
    function pickEmpty() {
        // Only what a template wrote goes away.
        const last = template && templateText(template, bots);
        if (last) setText((t) => ({ name: t.name === last.name ? "" : t.name, job: t.job === last.job ? "" : t.job, instructions: t.instructions === last.instructions ? "" : t.instructions }));
        setTemplate(null);
        setKept(false);
        setEmpty(true);
    }
    // The first template is the general one: it fills the form as soon as it is there, around anything already typed.
    const first = templates?.[0];
    useEffect(() => { if (!bot && first && !template && !empty) pick(first); }, [first]); // eslint-disable-line react-hooks/exhaustive-deps

    async function save(event: FormEvent) {
        event.preventDefault();
        if (!client || busy) return;
        setTried(true);
        if (Object.keys(problems).length) { requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(INVALID)?.focus()); return; }
        const input: BotInput = {
            name: text.name.trim(), job: text.job.trim(), instructions: text.instructions.trim(), avatarSeed: seed,
            provider, model: model || null, effort: effort === "default" ? null : effort, canRecruit, projectId,
        };
        setBusy(true);
        setError(null);
        try {
            const saved = bot ? await client.updateBot(bot.id, input) : await client.createBot(input);
            putBot(saved);
            if (!bot) { showConversation(saved.id, null); navigate("bot", saved.id); return; }
            onClose();
        } catch (reason) {
            setError(errorMessage(reason));
            setBusy(false);
        }
    }

    async function remove() {
        if (!client || !bot) return;
        setBusy(true);
        setError(null);
        try {
            await client.deleteBot(bot.id);
            dropBot(bot.id);
            onClose();
            navigate("home");
            void refresh();
        } catch (reason) {
            setRemoving(false);
            setBusy(false);
            setError(errorMessage(reason));
            reloadBots();
        }
    }

    const field = (name: keyof BotText) => ({
        id: `${id}-${name}`, value: text[name], disabled: busy, "aria-invalid": problem(name) ? true : undefined,
        "aria-describedby": problem(name) ? `${id}-${name}-problem` : undefined,
        onChange: (e: { target: { value: string } }) => { const value = e.target.value; setText((t) => ({ ...t, [name]: value })); },
    });
    const problemLine = (name: keyof BotText) => problem(name) && <p id={`${id}-${name}-problem`} role="alert" className="text-xs text-destructive">{problem(name)}</p>;
    const conversations = bot ? botConversations(bot.id, sessions).length : 0;

    const face = (t: BotTemplate) => <BotAvatar bot={{ id: t.id, provider, avatarSeed: templateFace(t.id) }} size={20} badge={false} />;
    const modelLabel = (model && models.find((m) => m.value === model)?.label) || "default model";
    const shownName = text.name.trim();

    return (
        <div className="bot-editor absolute inset-0 overflow-y-auto" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && !busy && !(e.target instanceof Element && e.target.closest("input, textarea"))) onClose(); }}>
            <PageTitle title={bot ? `Edit ${bot.name}` : "New bot"} detail={bot ? "Open chats follow after their next restart" : "You can change all of this later"}>
                <Button type="button" variant="ghost" size="icon" aria-label="Close" disabled={busy} onClick={onClose}><IconX aria-hidden="true" /></Button>
            </PageTitle>
            <form ref={form} noValidate aria-label={bot ? `Edit ${bot.name}` : "New bot"} onSubmit={(e) => void save(e)} className="bot-editor-grid">
                <div className="bot-editor-face">
                    <AvatarChooser seed={seed} disabled={busy} onChange={(next) => { setSeed(next); setOwnFace(true); }} />
                    <div aria-hidden="true" className="mt-4 w-full text-center">
                        <p className={cn("truncate text-[22px] leading-tight font-semibold tracking-[-0.02em]", !shownName && "text-muted-foreground")}>{shownName || "No name yet"}</p>
                        <p className="mt-1.5 min-h-5 text-sm text-muted-foreground wrap-anywhere">{text.job.trim()}</p>
                    </div>
                </div>
                <div className="flex min-w-0 flex-col gap-5">
                    {error && <ErrorBanner>{error}</ErrorBanner>}
                    {!bot && (
                        <div className="flex flex-col gap-2">
                            <span id={`${id}-start`} className="text-[13px] font-medium">Start from</span>
                            {templates ? (
                                <div role="radiogroup" aria-labelledby={`${id}-start`} className="flex flex-wrap gap-2" onKeyDown={onRadioKeys}>
                                    {templates.map((t) => (
                                        <button key={t.id} type="button" role="radio" aria-checked={template?.id === t.id} tabIndex={template?.id === t.id ? 0 : -1} disabled={busy} onClick={() => pick(t)} className="bot-choice bot-chip">{face(t)}{t.name}</button>
                                    ))}
                                    <button type="button" role="radio" aria-checked={empty} tabIndex={empty ? 0 : -1} disabled={busy} onClick={pickEmpty} className="bot-choice bot-chip">Empty</button>
                                </div>
                            ) : templatesError ? (
                                <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Could not load the templates. You can write your own text.<Button type="button" size="xs" variant="secondary" onClick={retry}>Retry</Button></p>
                            ) : <div role="status" aria-label="Loading templates" className="flex gap-2">{[0, 1, 2, 3].map((n) => <Skeleton key={n} rows={1} className="h-8.5 w-28 rounded-full" />)}</div>}
                            {kept && template && <p aria-live="polite" className="text-xs text-muted-foreground">Your own text was kept. <Button type="button" variant="link" size="xs" className="h-auto px-0 align-baseline" onClick={() => pick(template, true)}>Use the {template.name} text</Button></p>}
                        </div>
                    )}
                    <div className="grid gap-x-3 gap-y-5 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`${id}-name`} className="text-[13px]">Name</Label>
                            <Input {...field("name")} autoFocus autoComplete="off" maxLength={BOT_LIMITS.name} className="h-10 rounded-[10px] px-3" />
                            {problemLine("name")}
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`${id}-job`} className="text-[13px]">What it does</Label>
                            <Input {...field("job")} autoComplete="off" maxLength={BOT_LIMITS.job} placeholder="Keeps the tests green" className="h-10 rounded-[10px] px-3" />
                            {problemLine("job")}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${id}-instructions`} className="text-[13px]">How it should work</Label>
                        <Textarea {...field("instructions")} className="max-h-72 min-h-32 rounded-[10px] px-3 py-2.5 leading-relaxed" placeholder="What it should pay attention to, how it should answer, what it must never do." />
                        {problemLine("instructions")}
                    </div>

                    <div className="bot-rows">
                        <div className="flex items-center gap-3 px-3.5 py-3">
                            <ProviderIcon provider={provider} className="size-4.5 shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">{PROVIDER_LABEL[provider]}, {modelLabel}</p>
                                <p className="text-xs text-muted-foreground">{connected ? `Uses your ${PROVIDER_LABEL[provider]} account` : "Not connected yet"}</p>
                            </div>
                            {!connected && <Button type="button" variant="secondary" disabled={busy} onClick={() => setSetup(true)}>Connect</Button>}
                            <Button type="button" variant="secondary" aria-label="Change provider and model" aria-expanded={engine} aria-controls={`${id}-engine`} disabled={busy} onClick={() => setEngine(!engine)}>{engine ? "Close" : "Change"}</Button>
                        </div>
                        <div id={`${id}-engine`} className="bot-more" data-open={engine} inert={!engine}>
                            <div>
                                <div className="grid gap-2 px-3.5 pt-1 pb-3.5 sm:grid-cols-2">
                                    <Select value={provider} disabled={busy} onValueChange={(value) => { setChosen(value as AgentProviderId); setModel(""); }}>
                                        <SelectTrigger className="w-full" aria-label="Provider"><SelectValue>{PROVIDER_LABEL[provider]}</SelectValue></SelectTrigger>
                                        <SelectContent>
                                            {offered.map((p) => (
                                                <SelectItem key={p} value={p} textValue={PROVIDER_LABEL[p]}>
                                                    <span className="flex items-center gap-2"><ProviderIcon provider={p} />{PROVIDER_LABEL[p]}{!checking && !usable.includes(p) && <span className="text-xs text-muted-foreground">Not connected</span>}</span>
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <ModelSelect provider={provider} label={provider === "acp" ? "ACP agent" : "Model"} options={models} value={model} disabled={busy} onChange={setModel} />
                                </div>
                            </div>
                        </div>
                        <button type="button" className="bot-row-toggle" aria-expanded={more} aria-controls={`${id}-more`} onClick={() => setMore(!more)}>
                            <IconAdjustments aria-hidden="true" className="size-4.5 text-muted-foreground" /><span className="flex-1">More: project, effort, helpers</span>
                            <IconChevronDown aria-hidden="true" className={cn("size-4.5 text-muted-foreground transition-[rotate] duration-200 motion-reduce:transition-none", more && "rotate-180")} />
                        </button>
                        <div id={`${id}-more`} className="bot-more" data-open={more} inert={!more}>
                            <div>
                                <div className="flex flex-col gap-4 px-3.5 pt-1 pb-3.5">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="min-w-0"><span className="text-sm font-medium">Project</span><p className="mt-0.5 text-xs text-muted-foreground">Where new chats start.</p></div>
                                        {/* Without workspaces the picker offers projects only: a bot belongs to a project, not to a branch. */}
                                        <ProjectPicker projects={projects.map((p) => ({ ...p, workspaces: undefined }))} selectedProjectId={projectId} allLabel="Ask each time" onSelectAll={() => setProjectId(null)} onSelect={(p) => setProjectId(p.id)} onAddProject={() => undefined} hideAdd disabled={busy} />
                                    </div>
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="min-w-0"><Label htmlFor={`${id}-effort`}>Thinking effort</Label><p className="mt-0.5 text-xs text-muted-foreground">Higher is slower and more thorough.</p></div>
                                        <Select value={effort} disabled={busy} onValueChange={(value) => setEffort(value as ReasoningEffort | "default")}>
                                            <SelectTrigger id={`${id}-effort`} className="w-36"><SelectValue /></SelectTrigger>
                                            <SelectContent>{EFFORTS.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}</SelectContent>
                                        </Select>
                                    </div>
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="min-w-0"><Label htmlFor={`${id}-recruit`}>Can recruit helpers</Label><p id={`${id}-recruit-help`} className="mt-0.5 text-xs text-muted-foreground">It may start other agents for parts of a bigger job.</p></div>
                                        <Switch id={`${id}-recruit`} aria-describedby={`${id}-recruit-help`} checked={canRecruit} disabled={busy} onCheckedChange={setCanRecruit} />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {bot && <Button type="button" variant="ghost" className="mr-auto -ml-3 text-destructive hover:text-destructive" disabled={busy} onClick={() => setRemoving(true)}><IconTrash aria-hidden="true" />Delete bot</Button>}
                        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
                        <Button type="submit" className="max-w-72" loading={busy && !removing} disabled={busy || (!bot && checking)}><span className="truncate">{bot ? "Save" : shownName ? `Create ${shownName}` : "Create bot"}</span></Button>
                    </div>
                </div>
            </form>
            <SetupAgentsDialog open={setup} onOpenChange={setSetup} preferred={provider} onContinue={() => undefined} />
            {bot && (
                <AlertDialog open={removing} onOpenChange={(open) => { if (!busy) setRemoving(open); }}>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>Delete {bot.name}?</AlertDialogTitle>
                            <AlertDialogDescription>
                                Its name, job and instructions are removed. {conversations === 0 ? "It has no chats." : conversations === 1 ? "Its chat stays as a plain agent." : `Its ${conversations} chats stay as plain agents.`}
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <Button type="button" variant="ghost" disabled={busy} onClick={() => setRemoving(false)}>Cancel</Button>
                            <Button type="button" variant="destructive" loading={busy} disabled={busy} onClick={() => void remove()}>Delete bot</Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            )}
        </div>
    );
}
