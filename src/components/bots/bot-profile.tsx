import type { ReactNode } from "react";
import { IconMessageCircle, IconPencil, IconPlus, IconTerminal2 } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import { Button } from "@/components/ui/button";
import { rowTime, useNow } from "@/components/inbox/format";
import { agentName, conversationName, conversationState, lastActivity, partners, recruitedBy, waitsForUser, type Asks, type BotRow } from "@/lib/bots";
import { editBot, showConversation, useBots, useFinishedChats } from "@/lib/bots-store";
import { useRuntime } from "@/lib/runtime/store";
import type { SessionSummary } from "@/lib/runtime/types";
import { BotFace } from "./avatar-chooser";
import { faceColour } from "./faces";
import { StatePill } from "./state-pill";

const Heading = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="flex min-h-8 items-center justify-between gap-2"><h2 className="text-[15px] font-semibold">{children}</h2>{action}</div>;

/** Who the bot is: its face, state, what it runs on, its chats and the agents it works with. */
export function BotProfile({ row, asks, current }: { row: BotRow; asks: Asks; current: SessionSummary | null }) {
    const { info, projects, sessions, openSession, focusOnCanvas, navigate } = useRuntime();
    const { bots } = useBots();
    const now = useNow();
    const finished = useFinishedChats();
    const { bot, conversations } = row;
    const dismissed = row.state === "dismissed";
    const session = current ?? row.focus;
    const provider = session?.provider ?? bot.provider;
    const model = session?.model || (provider === bot.provider ? bot.model : null);
    const modelLabel = model ? info?.providers.find((p) => p.id === provider)?.models?.find((m) => m.id === model)?.label || model : "Default";
    const effort = session ? session.effort : bot.effort;
    const project = projects.find((p) => p.id === current?.projectId);
    const mates = partners(conversations, sessions);
    const own = new Set(conversations.map((s) => s.id));
    const recruits = mates.filter((s) => s.parentSessionId && own.has(s.parentSessionId));
    const origin = recruitedBy(bot, bots);

    return (
        <div className="flex flex-col gap-4 px-4 pb-6">
            <div>
                <div className="bot-cover" style={{ backgroundColor: faceColour(bot.avatarSeed) }} aria-hidden="true">
                    <svg viewBox="0 0 300 92" preserveAspectRatio="none">
                        <path d="M0 58c50-34 90 22 150-6s90-34 150-4v44H0Z" fill="#fff" opacity=".22" /><path d="M0 76c60-28 100 14 160-8s90-20 140-2v26H0Z" fill="#fff" opacity=".28" />
                    </svg>
                </div>
                <div className="bot-cover-face"><BotFace seed={bot.avatarSeed} className="size-full" /></div>
            </div>
            <div>
                <div className="flex flex-wrap items-center gap-2"><p className="min-w-0 truncate text-xl font-semibold tracking-[-0.02em]" title={bot.name}>{bot.name}</p><StatePill state={row.state} /></div>
                {origin && <p className="mt-1.5 flex items-center gap-2 text-[13px] text-muted-foreground"><span className="bot-pill">Agent</span>{origin}</p>}
                {bot.job && <p className="mt-1 text-[13px] text-muted-foreground wrap-anywhere">{bot.job}</p>}
            </div>
            <div className="flex gap-2">
                <Button type="button" variant="secondary" className="flex-1" onClick={() => editBot(bot.id)}><IconPencil aria-hidden="true" />Edit</Button>
                <Button type="button" variant="secondary" className="flex-1" title="Work in its terminal yourself" disabled={!current || dismissed} onClick={() => current && openSession(current)}><IconTerminal2 aria-hidden="true" />Take over</Button>
            </div>
            <dl className="flex gap-2">
                <div className="bot-fact"><dt className="text-xs text-muted-foreground">Model</dt><dd className="mt-0.5 text-[13px] font-medium wrap-anywhere" title={model || undefined}>{[PROVIDER_LABEL[provider], modelLabel, effort].filter(Boolean).join(", ")}</dd></div>
                <div className="bot-fact"><dt className="text-xs text-muted-foreground">Works in</dt><dd className="mt-0.5 text-[13px] font-medium wrap-anywhere">{project ? project.displayName?.trim() || project.name : "All projects"}</dd></div>
            </dl>

            <section aria-label="Chats" className="flex flex-col gap-2">
                <Heading action={!dismissed && <Button type="button" variant="secondary" aria-label={`New chat with ${bot.name}`} onClick={() => showConversation(bot.id, null)}><IconPlus aria-hidden="true" />New</Button>}>Chats</Heading>
                {conversations.length === 0 ? <p className="text-[13px] text-muted-foreground">No chats yet. Write a message to start one.</p> : (
                    <ul className="-mx-2.5 flex flex-col gap-0.5">
                        {conversations.map((s) => {
                            const state = conversationState(s, asks);
                            return (
                                <li key={s.id}>
                                    <button type="button" className="bot-line" aria-current={s.id === current?.id ? "true" : undefined} onClick={() => showConversation(bot.id, s.id)}>
                                        <IconMessageCircle aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 flex-1 truncate" title={s.title}>{conversationName(s, bot)}</span>
                                        {waitsForUser(state) ? <><span className="bot-dot" aria-hidden="true" /><span className="sr-only">, waiting for you</span></> : finished.has(s.id) ? <span className="bot-pill" data-tone="good">Finished</span> : <span className="shrink-0 text-xs text-muted-foreground">{state === "working" ? "Working" : rowTime(new Date(lastActivity(s)).toISOString(), now)}</span>}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            {([["Recruited agents", recruits], ["Works with", mates.filter((s) => !recruits.includes(s))]] as const).map(([label, list]) => list.length > 0 && (
                <section key={label} aria-label={label} className="flex flex-col gap-2">
                    <Heading>{label}</Heading>
                    <ul className="-mx-2.5 flex flex-col gap-0.5">
                        {list.map((s) => {
                            const name = agentName(s, bots);
                            const known = bots.some((b) => b.id === s.botId);
                            return (
                                <li key={s.id}>
                                    <button type="button" className="bot-line" onClick={() => { if (known && s.botId) { showConversation(s.botId, s.id); navigate("bot", s.botId); } else focusOnCanvas(s); }}>
                                        <AgentAvatar session={s} size={30} badge={!known} />
                                        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{name}</span>{name !== s.title && <span className="block truncate text-xs text-muted-foreground">{s.title}</span>}</span>
                                        {s.state === "exited" ? <span className="bot-pill" data-tone="good">Done</span> : <StatePill state={conversationState(s, asks)} />}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </div>
    );
}
