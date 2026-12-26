import { useEffect, useRef, useState } from "react";
import { IconArrowUp } from "@/components/icons";
import CloneDialog from "@/components/home/clone-dialog";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import ProjectPicker from "@/components/projects/project-picker";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { starters } from "@/lib/bots";
import { showConversation, takeFirstWords } from "@/lib/bots-store";
import { inboxMemory } from "@/lib/inbox-store";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Bot } from "@/lib/runtime/types";
import { MessageText } from "@/components/inbox/parts";
import { BotFace } from "./avatar-chooser";
import { useStartConversation } from "./use-start-conversation";

/** The start of a chat: the bot says who it is, offers three things to do, and waits for the first message. */
export function NewConversation({ bot }: { bot: Bot }) {
    const { projects, projectsLoading, activeProjectId, createProject } = useRuntime();
    const key = `bot:${bot.id}`;
    const [text, setText] = useState(() => inboxMemory.drafts.get(key) ?? "");
    const [picked, setPicked] = useState<{ projectId: string; workspaceId?: string } | null>(null);
    const [sent, setSent] = useState("");
    const [problem, setProblem] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [making, setMaking] = useState(false);
    const field = useRef<HTMLTextAreaElement>(null);
    const change = (value: string) => {
        setText(value);
        if (value) inboxMemory.drafts.set(key, value); else inboxMemory.drafts.delete(key);
    };
    const { start, busy: starting, error, setup } = useStartConversation((session) => { inboxMemory.drafts.delete(key); showConversation(bot.id, session.id); });
    /** The message is on its way: it shows as sent at once, and comes back into the field when it could not be sent. */
    const busy = starting || making;

    const there = (id: string | null | undefined) => projects.find((p) => p.id === id)?.id;
    const projectId = there(picked?.projectId) ?? there(bot.projectId) ?? there(activeProjectId) ?? (projects.length === 1 ? projects[0].id : null);

    async function send(message = text) {
        if (!message.trim() || busy || projectsLoading) return;
        setProblem(null);
        setSent(message.trim());
        let target = projectId;
        if (!target) {
            if (projects.length) { setProblem("Choose the project to work in."); return; }
            // The very first chat: an empty project to work in, instead of a question about one.
            setMaking(true);
            try {
                target = (await createProject({ name: "My project" })).id;
                setPicked({ projectId: target });
            } catch (reason) {
                setProblem(errorMessage(reason));
                return;
            } finally {
                setMaking(false);
            }
        }
        start({ bot, projectId: target, workspaceId: picked?.workspaceId, message });
    }

    // Words chosen before this page opened (first start) are sent at once, or wait in the field until a project is chosen.
    const [first, setFirst] = useState(() => takeFirstWords(bot.id));
    useEffect(() => {
        if (!first || projectsLoading) return;
        setFirst("");
        change(first);
        void send(first);
    }, [first, projectsLoading]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) field.current?.focus({ preventScroll: true }); }, []);

    return (
        <section aria-label={`New chat with ${bot.name}`} className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {busy ? <div role="log" aria-label={`Messages with ${bot.name}`} className="mx-auto w-full max-w-[700px] px-6 py-6">
                    <div className="chat-bubble"><MessageText text={sent} /></div>
                    <p role="status" className="mt-5 flex items-center gap-2 text-[13px] text-muted-foreground"><Spinner role="presentation" aria-hidden="true" />{bot.name} is starting</p>
                </div> : <div className="bot-greeting m-auto flex w-full max-w-[700px] flex-col items-center px-6 py-8 text-center">
                    <BotFace seed={bot.avatarSeed} className="size-24" />
                    <h2 className="mt-5 max-w-full text-[22px] leading-tight font-semibold tracking-[-0.02em] wrap-anywhere">Hi, I am {bot.name}.</h2>
                    <p className="mt-1.5 max-w-md text-sm text-muted-foreground wrap-anywhere">{bot.job ? `${bot.job}. ` : ""}What should I start with?</p>
                    <div className="mt-6 flex flex-wrap justify-center gap-2">
                        {starters(bot).map((line) => <button key={line} type="button" className="bot-starter" disabled={busy} onClick={() => { change(line); field.current?.focus(); }}>{line}</button>)}
                    </div>
                </div>}
            </div>
            <form className="mx-auto w-full max-w-[700px] shrink-0 px-6 pt-2 pb-5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                {(problem || error) && <p role="alert" className={`pb-2 text-xs ${problem && projects.length && !projectId ? "text-muted-foreground" : "text-destructive"}`}>{problem ?? error}</p>}
                <div className="composer">
                    <div className="flex items-end gap-1.5 p-2">
                        <Textarea ref={field} rows={1} value={busy ? "" : text} readOnly={busy} maxLength={20000} aria-label={`Message ${bot.name}`} placeholder={`Message ${bot.name}`} className="max-h-48 min-h-8 flex-1 px-2 py-1.5 text-sm dark:bg-transparent"
                            onChange={(e) => { change(e.target.value); setProblem(null); }}
                            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
                        <Button type="submit" size="icon" aria-label={`Send to ${bot.name}`} disabled={busy || !text.trim()}><IconArrowUp aria-hidden="true" /></Button>
                    </div>
                    <div className="composer-info">
                        <ProjectPicker className="-ml-2 min-w-0 text-muted-foreground" projects={projects} selectedProjectId={projectId} selectedWorkspaceId={picked?.workspaceId} disabled={busy || projectsLoading}
                            onSelect={(p, workspaceId) => { setPicked({ projectId: p.id, workspaceId }); setProblem(null); }} onAddProject={() => setAdding(true)} />
                        <span className="ml-auto flex min-w-0 items-center gap-1.5"><ProviderIcon provider={bot.provider} /><span className="truncate">{PROVIDER_LABEL[bot.provider]}</span></span>
                    </div>
                </div>
            </form>
            {setup}
            <CloneDialog open={adding} onOpenChange={setAdding} onClone={async (repo) => {
                const project = await createProject({ gitUrl: repo.url, name: repo.label });
                setPicked({ projectId: project.id });
                setProblem(null);
            }} />
        </section>
    );
}
