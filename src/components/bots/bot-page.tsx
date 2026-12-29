import { useTitlebarEnd } from "@/lib/titlebar-end";
import { useEffect, useRef, useState } from "react";
import { IconArrowLeft, IconLayoutSidebarRight, IconPlus, IconRestore, IconRobot, IconX } from "@/components/icons";
import ArtifactsTab from "@/components/agents/right-sidebar/artifacts-tab";
import { ChangesPanel } from "@/components/agents/changes-panel";
import { AgentChat } from "@/components/inbox/agent-chat";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";
import { PageTitle } from "@/components/window/page-title";
import { botRow, NEW_BOT } from "@/lib/bots";
import { editBot, reloadBots, showConversation, useBots } from "@/lib/bots-store";
import { setChatAgent, useProjectChat } from "@/lib/project-chat";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Bot } from "@/lib/runtime/types";
import { BotAvatar } from "./bot-avatar";
import { BotEditor } from "./bot-editor";
import { BotProfile } from "./bot-profile";
import { NewConversation } from "./new-conversation";
import { useAsks } from "./use-asks";
import "./bots.css";

/** Below this width the side panel lies over the chat and starts closed. */
const ROOMY = 900;
/** The side the user looked at last, kept while the app is open. */
let lastSide = "profile";

function Notice({ title, children, action }: { title: string; children: string; action: { label: string; run: () => void } }) {
    return (
        <Empty className="absolute inset-0"><EmptyHeader><EmptyMedia variant="icon"><IconRobot /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{children}</EmptyDescription></EmptyHeader>
            <EmptyContent><Button type="button" variant="secondary" onClick={action.run}>{action.label}</Button></EmptyContent></Empty>
    );
}

/** Stands where the field is: a dismissed agent can be read, and called back. */
function Dismissed({ bot, sessionId }: { bot: Bot; sessionId: string }) {
    const { restoreConversation } = useRuntime();
    const [busy, setBusy] = useState(false);
    async function bringBack() {
        setBusy(true);
        try { await restoreConversation(sessionId); showConversation(bot.id, sessionId); }
        catch (e) { toast.error(`Could not bring ${bot.name} back`, { description: errorMessage(e) }); setBusy(false); }
    }
    return (
        <div className="mx-auto w-full max-w-[700px] px-6 pb-5">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card py-2.5 pr-2.5 pl-4">
                <p className="min-w-0 flex-1 text-[13px] text-muted-foreground"><span className="font-medium text-foreground">{bot.name} was dismissed.</span> Its chat is kept to read.</p>
                <Button type="button" variant="secondary" size="sm" loading={busy} disabled={busy} title="It starts again and remembers this chat" onClick={() => void bringBack()}><IconRestore aria-hidden="true" />Bring back</Button>
            </div>
        </div>
    );
}

function BotView({ bot }: { bot: Bot }) {
    const { client, sessions, archivedSessions, projects, navigate } = useRuntime();
    const { from } = useProjectChat();
    const { open } = useBots();
    const asks = useAsks();
    const row = botRow(bot, sessions, asks, archivedSessions);
    const dismissed = row.state === "dismissed";
    const page = useRef<HTMLDivElement>(null);
    const toggle = useRef<HTMLButtonElement>(null);
    const about = useRef<HTMLElement>(null);
    const [roomy, setRoomy] = useState(true);
    const [choice, setChoice] = useState<boolean | null>(null);
    const [side, setSide] = useState(lastSide);
    const shown = choice ?? roomy;
    useTitlebarEnd(about, shown);

    useEffect(() => {
        const el = page.current;
        if (!el) return;
        const watch = new ResizeObserver(([entry]) => setRoomy(entry.contentRect.width >= ROOMY));
        watch.observe(el);
        return () => watch.disconnect();
    }, []);
    // What the user chose for a wide window does not hold for a narrow one.
    useEffect(() => setChoice(null), [roomy]);

    const wanted = open[bot.id];
    const current = wanted === null && !dismissed ? null : row.conversations.find((s) => s.id === wanted) ?? row.focus;
    const project = projects.find((p) => p.id === current?.projectId);
    const place = project && (project.displayName?.trim() || project.name);
    const group = from?.botId === bot.id ? projects.find((p) => p.id === from.projectId) : undefined;
    const close = () => { setChoice(false); toggle.current?.focus(); };

    return (
        <div ref={page} className="bot-page">
            <PageTitle icon={<BotAvatar bot={bot} size={24} badge={false} className="block" />} title={bot.name} detail={(roomy || !current) && [bot.job, place && `${bot.job ? "in" : "In"} ${place}`].filter(Boolean).join(", ") || undefined}>
                {group && <Button type="button" variant="ghost" size="sm" title={`Back to the group of ${group.displayName?.trim() || group.name}`} onClick={() => { setChatAgent(group.id, null); navigate("chat", group.id); }}><IconArrowLeft aria-hidden="true" />Group</Button>}
                <Button ref={toggle} type="button" variant="ghost" size="icon-sm" aria-label="Profile, changes and artifacts" title={shown ? "Hide profile, changes and artifacts" : "Show profile, changes and artifacts"} aria-expanded={shown} onClick={() => setChoice(!shown)}><IconLayoutSidebarRight aria-hidden="true" /></Button>
                {current && !dismissed && <Button type="button" size="sm" onClick={() => showConversation(bot.id, null)}><IconPlus aria-hidden="true" />New chat</Button>}
            </PageTitle>
            <div className="bot-page-main">
                {current ? <AgentChat key={current.id} sessionId={current.id} hideHeader name={bot.name} footer={dismissed && <Dismissed key={current.id} bot={bot} sessionId={current.id} />} /> : <NewConversation key={bot.id} bot={bot} />}
            </div>
            {shown && (
                <aside ref={about} aria-label={`About ${bot.name}`} className="bot-panel" data-over={!roomy} onKeyDown={(e) => { if (e.key === "Escape" && !roomy && !e.defaultPrevented) close(); }}>
                    <Tabs value={side} onValueChange={(value) => { lastSide = value; setSide(value); }} className="min-h-0 flex-1 gap-0">
                        <div className="flex shrink-0 items-center gap-2 p-4">
                            <TabsList className="h-9! w-full flex-1"><TabsTrigger value="profile" className="text-xs">Profile</TabsTrigger><TabsTrigger value="changes" className="text-xs">Changes</TabsTrigger><TabsTrigger value="artifacts" className="text-xs">Artifacts</TabsTrigger></TabsList>
                            {!roomy && <Button type="button" variant="ghost" size="icon" aria-label="Close the panel" onClick={close}><IconX aria-hidden="true" /></Button>}
                        </div>
                        <TabsContent value="profile" className="min-h-0 overflow-y-auto"><BotProfile row={row} asks={asks} current={current} /></TabsContent>
                        <TabsContent value="artifacts" className="min-h-0 overflow-hidden">
                            {current && client ? <ArtifactsTab client={client} target={current.id} active={side === "artifacts"} /> : <p className="px-4 text-[13px] text-muted-foreground">Files {bot.name} makes for you show here once a chat has started.</p>}
                        </TabsContent>
                        <TabsContent value="changes" className="relative flex min-h-0 flex-col overflow-hidden">
                            {current ? <ChangesPanel key={current.id} sessionId={current.id} /> : <p className="px-4 text-[13px] text-muted-foreground">Changed files show here once a chat has started.</p>}
                        </TabsContent>
                    </Tabs>
                </aside>
            )}
        </div>
    );
}

/** A bot with its chats, the form to edit it, or the form for a new one. */
export default function BotPage() {
    const { botViewId, navigate } = useRuntime();
    const { bots, supported, loaded, error, editing } = useBots();
    // Leaving the page leaves the form.
    useEffect(() => () => editBot(null), [botViewId]);
    const bot = bots.find((b) => b.id === botViewId);
    const home = { label: "Go to Home", run: () => navigate("home") };

    if (supported === false) return <><PageTitle title="Bots" /><Notice title="Update Floq to use bots" action={home}>The runtime you are connected to does not know bots yet. Your agents work as before.</Notice></>;
    if (botViewId === NEW_BOT) return <BotEditor key="new" bot={null} onClose={() => navigate("home")} />;
    if (bot) return editing === bot.id ? <BotEditor key={bot.id} bot={bot} onClose={() => editBot(null)} /> : <BotView key={bot.id} bot={bot} />;
    if (loaded) return <><PageTitle title="Bots" /><Notice title="This bot is gone" action={home}>It was deleted. Its chats stay as plain agents.</Notice></>;
    if (error) return <><PageTitle title="Bots" /><Notice title="Could not load your bots" action={{ label: "Try again", run: reloadBots }}>{error}</Notice></>;
    return <div role="status" aria-label="Loading the bot" className="mx-auto w-full max-w-[700px] space-y-6 px-6 py-8">{[0, 1, 2].map((n) => <div key={n} className="flex gap-3"><Skeleton rows={1} className="size-8 rounded-full" /><Skeleton rows={2} className="h-12 flex-1" /></div>)}</div>;
}
