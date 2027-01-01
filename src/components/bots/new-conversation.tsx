import { useEffect, useRef, useState } from "react";
import { AttachmentChips, useAttachments } from "@/components/canvas/canvas-attachments";
import { IconArrowUp, IconPlus } from "@/components/icons";
import { ModelPicker } from "@/components/agents/model-picker";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { starters } from "@/lib/bots";
import { showConversation, takeFirstWords } from "@/lib/bots-store";
import { inboxMemory } from "@/lib/inbox-store";
import type { AgentProviderId, Bot } from "@/lib/runtime/types";
import { SendingAttachments } from "@/components/inbox/chat-attachments";
import { LiveLine } from "@/components/inbox/live-line";
import { MessageText, Who } from "@/components/inbox/parts";
import { BotAvatar } from "./bot-avatar";
import { BotFace } from "./avatar-chooser";
import { useStartConversation } from "./use-start-conversation";

/** The start of a chat: the bot says who it is, offers three things to do, and waits for the first message. */
export function NewConversation({ bot }: { bot: Bot }) {
    const key = `bot:${bot.id}`;
    const [text, setText] = useState(() => inboxMemory.drafts.get(key) ?? "");
    /** Chosen for this chat only; the bot keeps what it runs on. */
    const [engine, setEngine] = useState<{ provider: AgentProviderId; model: string | null } | null>(null);
    const [sent, setSent] = useState("");
    const files = useAttachments();
    const picker = useRef<HTMLInputElement>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const change = (value: string) => {
        setText(value);
        if (value) inboxMemory.drafts.set(key, value); else inboxMemory.drafts.delete(key);
    };
    const { start, busy, error, setup } = useStartConversation((session) => { inboxMemory.drafts.delete(key); showConversation(bot.id, session.id); });
    // While busy the message shows as sent; it comes back into the field when it could not be sent.

    function send(message = text) {
        if ((!message.trim() && !files.items.length) || busy) return;
        files.resetProgress();
        setSent(message.trim());
        start({ bot, ...(engine && { provider: engine.provider, model: engine.model }), message, attachments: files.items, onProgress: files.setFraction });
    }

    // Words chosen before this page opened (first start) are sent at once, and wait in the field when that fails.
    const [first, setFirst] = useState(() => takeFirstWords(bot.id));
    useEffect(() => {
        if (!first) return;
        setFirst("");
        change(first);
        send(first);
    }, [first]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) field.current?.focus({ preventScroll: true }); }, []);

    return (
        <section aria-label={`New chat with ${bot.name}`} className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {busy ? <div role="log" aria-label={`Messages with ${bot.name}`} className="mx-auto w-full max-w-[700px] px-6 py-6">
                    <div className="chat-bubble">{sent && <MessageText text={sent} />}{!!files.items.length && <SendingAttachments items={files.items} />}</div>
                    <Who avatar={<BotAvatar bot={bot} size={28} badge={false} />} name={bot.name} className="mt-5" />
                    <LiveLine>{bot.name} is starting</LiveLine>
                </div> : <div className="bot-greeting m-auto flex w-full max-w-[700px] flex-col items-center px-6 py-8 text-center">
                    <BotFace seed={bot.avatarSeed} className="size-24" />
                    <h2 className="mt-5 max-w-full text-[22px] leading-tight font-semibold tracking-[-0.02em] wrap-anywhere">Hi, I am {bot.name}.</h2>
                    <p className="mt-1.5 max-w-md text-sm text-muted-foreground wrap-anywhere">{bot.job ? `${bot.job}. ` : ""}What should I start with?</p>
                    <div className="mt-6 flex flex-wrap justify-center gap-2">
                        {starters(bot).map((line) => <button key={line} type="button" className="bot-starter" disabled={busy} onClick={() => { change(line); field.current?.focus(); }}>{line}</button>)}
                    </div>
                </div>}
            </div>
            <form className="mx-auto w-full max-w-[700px] shrink-0 px-6 pt-2 pb-5" onSubmit={(e) => { e.preventDefault(); send(); }}>
                {error && <p role="alert" className="pb-2 text-xs text-destructive">{error}</p>}
                <div className="composer">
                    {!!files.items.length && <div className="px-3 pt-3"><AttachmentChips items={files.items} progress={files.progress} uploading={busy} onRemove={files.remove} /></div>}
                    <div className="flex items-end gap-1.5 p-2">
                        <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label="Attach files" disabled={busy} onClick={() => picker.current?.click()}><IconPlus aria-hidden="true" /></Button>
                        <input ref={picker} type="file" multiple hidden onChange={e => { files.addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; field.current?.focus(); }} />
                        <Textarea ref={field} rows={1} value={busy ? "" : text} readOnly={busy} maxLength={20000} aria-label={`Message ${bot.name}`} placeholder={`Message ${bot.name}`} className="max-h-48 min-h-8 flex-1 px-2 py-1.5 text-sm dark:bg-transparent"
                            onChange={(e) => { change(e.target.value); }}
                            onPaste={e => {
                                const pasted = Array.from(e.clipboardData.files);
                                if (!pasted.length) return;
                                e.preventDefault();
                                if (!busy) files.addFiles(pasted);
                            }}
                            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
                        <Button type="submit" size="icon" aria-label={`Send to ${bot.name}`} disabled={busy || (!text.trim() && !files.items.length)}><IconArrowUp aria-hidden="true" /></Button>
                    </div>
                    <div className="composer-info">
                        <ModelPicker provider={engine?.provider ?? (bot.provider as AgentProviderId)} model={engine ? engine.model : bot.model} disabled={busy} onPick={(provider, model) => setEngine({ provider, model })} />
                    </div>
                </div>
            </form>
            {setup}
        </section>
    );
}
