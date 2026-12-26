import { useEffect, useId, useState, type FormEvent } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { IconBug, IconCompass, IconMessageCircle } from "@/components/icons";
import { BotFace } from "@/components/bots/avatar-chooser";
import { templateFace } from "@/components/bots/faces";
import { onRadioKeys } from "@/components/bots/radio-keys";
import { useBotTemplates } from "@/components/bots/use-bot-templates";
import { useUsableProviders } from "@/components/agents/use-usable-providers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BOT_LIMITS, templateText } from "@/lib/bots";
import { putBot, setFirstWords, showConversation } from "@/lib/bots-store";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import "@/components/bots/bots.css";

const FIRST = [
    { text: "Explain this project to me", icon: IconCompass },
    { text: "Find something small to fix", icon: IconBug },
    { text: "", label: "Nothing yet, just say hello", icon: IconMessageCircle },
];

/** Last step of the first start: one bot, ready to use. Its name and first task can be changed; everything else comes from the Assistant template. */
export function FirstBot({ onDone }: { onDone: () => void }) {
    const { client, navigate, projects, projectsLoading } = useRuntime();
    const { usable, loading } = useUsableProviders();
    const { templates, error: templatesError } = useBotTemplates();
    const [name, setName] = useState("Nova");
    const [task, setTask] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const id = useId();
    const seed = templateFace("assistant");
    const shownName = name.trim();
    const template = templates?.[0];
    // Both tasks need code to look at.
    const noProject = !projectsLoading && projects.length === 0;
    useEffect(() => { if (noProject) setTask(2); }, [noProject]);

    async function start(event: FormEvent) {
        event.preventDefault();
        if (!client || busy) return;
        if (!shownName) { setError("Give your bot a name."); return; }
        setBusy(true);
        setError(null);
        try {
            const text = template ? templateText(template, []) : { job: "", instructions: "" };
            const bot = await client.createBot({
                name: shownName, job: text.job, instructions: text.instructions, avatarSeed: seed, provider: usable[0] ?? "claude",
                model: null, effort: null, canRecruit: true, projectId: null,
            });
            putBot(bot);
            if (FIRST[task].text) setFirstWords(bot.id, FIRST[task].text);
            showConversation(bot.id, null);
            navigate("bot", bot.id);
            onDone();
        } catch (reason) {
            setError(errorMessage(reason));
            setBusy(false);
        }
    }

    return (
        <DialogPrimitive.Root open onOpenChange={(open) => { if (!open && !busy) onDone(); }}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Content className="first-bot" onInteractOutside={(e) => e.preventDefault()} data-testid="first-bot">
                    <div>
                        <div className="flex gap-1.5" role="img" aria-label="Last step">{[0, 1, 2].map((n) => <span key={n} className="first-bot-step" data-now={n === 2} />)}</div>
                        <BotFace seed={seed} className="size-32" />
                        <div className="text-center">
                            <DialogPrimitive.Title className="text-[32px] leading-[1.15] font-semibold tracking-[-0.025em]">Meet your first bot</DialogPrimitive.Title>
                            <DialogPrimitive.Description className="mt-2 text-[15px] text-muted-foreground">It helps with anything in your projects. You can add more later.</DialogPrimitive.Description>
                        </div>
                        <form noValidate onSubmit={(e) => void start(e)} className="flex w-full flex-col gap-6">
                            <div className="flex flex-col gap-1.5">
                                <Label htmlFor={`${id}-name`} className="text-[13px]">Name</Label>
                                <Input id={`${id}-name`} value={name} disabled={busy} autoFocus autoComplete="off" maxLength={BOT_LIMITS.name} aria-invalid={error && !shownName ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} className="h-10.5 rounded-[10px] px-3" onChange={(e) => { setName(e.target.value); setError(null); }} />
                            </div>
                            <div className="flex flex-col gap-2">
                                <span id={`${id}-task`} className="text-[13px] font-medium">What should it start with?</span>
                                <div role="radiogroup" aria-labelledby={`${id}-task`} className="flex flex-col gap-2" onKeyDown={onRadioKeys}>
                                    {FIRST.map(({ text, label, icon: Icon }, i) => (
                                        <button key={i} type="button" role="radio" aria-checked={task === i} tabIndex={task === i ? 0 : -1} disabled={busy || (noProject && !!text)} className="bot-choice first-bot-choice disabled:opacity-50" onClick={() => setTask(i)}><Icon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />{label ?? text}</button>
                                    ))}
                                </div>
                                {noProject && <p className="text-xs text-muted-foreground">The other two work once you have added a project.</p>}
                            </div>
                            {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
                            <div className="flex justify-between gap-2">
                                <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onDone}>Skip</Button>
                                <Button type="submit" size="lg" className="max-w-80 px-5" loading={busy} disabled={busy || loading || (!templates && !templatesError)}><span className="truncate">Start with {shownName || "your bot"}</span></Button>
                            </div>
                        </form>
                    </div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
}
