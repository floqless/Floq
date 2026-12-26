import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { IconActivity, IconBolt, IconHandStop, IconMessageQuestion, IconPlus } from "@/components/icons";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { agentName } from "@/lib/bots";
import { useAvatarSeed, useBots } from "@/lib/bots-store";
import { avatarSpec } from "@/lib/robot-avatar";
import { ProviderIcon } from "@/components/agents/provider";
import { PermissionsGroup, QuietRow } from "@/components/permissions/permissions-group";
import { RequestRows } from "@/components/permissions/waiting-requests";
import { Button } from "@/components/ui/button";
import { useProvidersUsage } from "@/hooks/use-providers-usage";
import { useAttentionState } from "@/lib/attention";
import { codexAccountInUse, codexUsageForAccount, usageTone } from "@/lib/provider-usage";
import { useRuntime } from "@/lib/runtime/store";
import type { DecisionView, SessionSummary } from "@/lib/runtime/types";
import { useCachedResource, usageCacheFor } from "@/lib/usage-cache";
import { useWaitingRequests } from "@/lib/use-waiting-requests";
import { allKnown } from "@/lib/waiting-requests";
import { agentRowId } from "@/components/inbox/inbox-model";
import { selectInboxRow } from "@/lib/inbox-store";
import CloneDialog from "./clone-dialog";
import { deltaPercent, formatCompact } from "./ops-model";
import { useOpsStats, type OpsStatsState } from "./use-ops-stats";
import { agentRows, failedAgents, limitRows, needsSummary, questionPlace } from "./home-now-model";

/** The week's numbers move slowly and cost the runtime a scan: every five minutes is enough here. */
const WEEK_EVERY_MS = 5 * 60_000;
const AGENTS_SHOWN = 6;
const FAILED_SHOWN = 3;

/** The bot's name for its conversations, the title for any other agent. */
function useAgentName() {
    const { bots } = useBots();
    return (session: SessionSummary) => agentName(session, bots);
}

function useProjectName() {
    const { projects } = useRuntime();
    return (id: string | null | undefined) => {
        const project = projects.find((p) => p.id === id);
        return project ? project.displayName || project.name : null;
    };
}

/** Avatar, name with its project, one line of detail, and what to do about it. */
function AgentLine({ session, name, project, detail, children }: { session?: SessionSummary; name: string; project: string | null; detail?: ReactNode; children?: ReactNode }) {
    return (
        <li className="flex flex-wrap items-center gap-3 px-[18px] py-3">
            {session ? <AgentAvatar session={session} size={32} /> : <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground"><IconMessageQuestion size={20} aria-hidden="true" /></span>}
            <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium" title={name}>{name}{detail && project && <span className="text-xs font-normal text-muted-foreground"> in {project}</span>}</p>
                <p className="line-clamp-2 text-xs break-words text-muted-foreground">{detail ?? project ?? "No project"}</p>
            </div>
            {children}
        </li>
    );
}

function More({ hidden, open, onToggle, what }: { hidden: number; open: boolean; onToggle: () => void; what: string }) {
    if (hidden <= 0) return null;
    return <div className="px-2.5 py-1.5"><Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={onToggle}>{open ? "Show fewer" : `Show ${hidden} more ${what}`}</Button></div>;
}

function Problem({ children, onRetry }: { children: string; onRetry: () => void }) {
    return (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 px-[18px] py-3">
            <p className="text-sm text-muted-foreground">{children}</p>
            <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
        </div>
    );
}

/** The week at a glance and the agents on the left, what needs the user on the right (first on narrow windows). One request for the week's numbers; the rest comes from the stores the app keeps. */
export default function HomeNow() {
    const { client } = useRuntime();
    const week = useOpsStats(client, "7d", null, WEEK_EVERY_MS);
    return <Week.Provider value={week}><Now /></Week.Provider>;
}

const Week = createContext<OpsStatsState>({ data: null, loading: false, error: null, outdated: false, retry: () => {} });
const useWeek = () => useContext(Week);

function Now() {
    const { requests, known: requestsKnown, review } = useWaitingRequests();
    const { decisions, known: questionsKnown } = useAttentionState();
    const { sessions, loaded, connectionState } = useRuntime();
    const failed = useMemo(() => failedAgents(sessions), [sessions]);
    const waiting = useMemo(() => new Set([...requests.map((r) => r.sessionId), ...decisions.map((d) => d.sessionId)].filter((id): id is string => id !== null)), [requests, decisions]);
    const agentsKnown = loaded ? true : connectionState === "failed" ? false : null;
    const summary = needsSummary({ requests: requests.length, questions: decisions.length, failed: failed.length });
    const known = allKnown(requestsKnown, questionsKnown, agentsKnown);
    const questions = useMemo(() => [...decisions].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [decisions]);

    return (
        <div className="home-now">
            <p role="status" className="sr-only">{summary && `Needs you: ${summary}`}</p>
            <div className="home-main">
                <Stats waiting={requests.length + decisions.length} failed={failed.length} known={known} />
                <div className="home-pair">
                    <Limits />
                    <WorkByAgent />
                </div>
                <Agents waiting={waiting} known={agentsKnown} />
            </div>
            <div className="home-side">
                <PermissionsGroup id="home-needs-you" title="Needs you" description={summary || undefined} tone={summary ? "attention" : undefined}>
                    {summary && (
                        <ul className="divide-y divide-(--panel-line)">
                            <RequestRows requests={requests} review={review} />
                            {questions.map((decision) => <QuestionRow key={decision.id} decision={decision} />)}
                            <FailedRows failed={failed} />
                        </ul>
                    )}
                    {known === false ? <QuietRow>Could not check everything that may need you. Floq keeps trying.</QuietRow>
                        : !summary && <QuietRow>{known ? "Nothing is waiting for you." : "Checking what needs you…"}</QuietRow>}
                </PermissionsGroup>
            </div>
        </div>
    );
}

/** One number with what it means. An unknown number is a dash, never a zero. */
function Stat({ label, value, detail, tone, icon }: { label: string; value: string; detail: string; tone?: "attention"; icon: ReactNode }) {
    return (
        <li className="home-stat" data-tone={tone}>
            <p className="home-stat-label">{label}{icon}</p>
            <p className="home-stat-value">{value}</p>
            <p className="home-stat-detail">{detail}</p>
        </li>
    );
}

function Stats({ waiting, failed, known }: { waiting: number; failed: number; known: boolean | null }) {
    const { sessions, loaded } = useRuntime();
    const { data } = useWeek();
    const live = sessions.filter((s) => s.provider !== "shell");
    const working = live.filter((s) => s.state === "running" || s.state === "starting").length;
    const sleeping = live.filter((s) => s.state === "sleeping").length;
    const delta = data ? deltaPercent(data.totals.totalTokens, data.previous.totalTokens) : null;
    return (
        <ul className="home-stats" aria-label="At a glance">
            <Stat label="Waiting for you" value={known === null && !waiting ? "–" : String(waiting)} tone={waiting ? "attention" : undefined} icon={<IconHandStop aria-hidden="true" />}
                detail={failed ? `${failed} stopped with an error` : waiting ? "Approvals and questions" : known ? "Nothing right now" : "Checking"} />
            <Stat label="Awake agents" value={loaded ? String(working) : "–"} icon={<IconActivity aria-hidden="true" />} detail={sleeping ? `${sleeping} sleeping` : "None sleeping"} />
            <Stat label="Tokens, last 7 days" value={data ? formatCompact(data.totals.totalTokens) : "–"} icon={<IconBolt aria-hidden="true" />}
                detail={!data ? "Not known yet" : delta === null ? "No earlier week to compare" : delta === 0 ? "Same as the week before" : `${Math.abs(delta)}% ${delta > 0 ? "more" : "less"} than the week before`} />
        </ul>
    );
}

/** One column, in the colour of the agent's face. */
function Bar({ session, share }: { session: SessionSummary; share: number }) {
    const { color } = avatarSpec(useAvatarSeed(session));
    return <span style={{ height: `${Math.max(8, share * 100)}%`, background: color }} />;
}

/** Who used most tokens in the last 7 days, as columns. The number is in the column and in the text for screen readers. */
function WorkByAgent() {
    const nameOf = useAgentName();
    const { sessions, focusOnCanvas } = useRuntime();
    const { data, loading, outdated } = useWeek();
    const rows = (data?.topSessions ?? []).flatMap((item) => {
        const session = sessions.find((s) => s.id === item.sessionId);
        return session && item.totalTokens > 0 ? [{ session, tokens: item.totalTokens }] : [];
    }).slice(0, 5);
    const max = Math.max(1, ...rows.map((r) => r.tokens));
    return (
        <PermissionsGroup id="home-work" title="Work by agent">
            {rows.length === 0 ? <QuietRow>{outdated ? "This runtime does not report work by agent." : loading && !data ? "Loading…" : data ? "No work in the last 7 days." : "Could not load work by agent."}</QuietRow> : (
                <ul className="home-bars" aria-label="Tokens by agent, last 7 days">
                    {rows.map(({ session, tokens }) => (
                        <li key={session.id}>
                            <button type="button" onClick={() => focusOnCanvas(session)} title={nameOf(session)} aria-label={`${nameOf(session)}: ${formatCompact(tokens)} tokens. Open`}>
                                <span className="home-bar-track" aria-hidden="true"><Bar session={session} share={tokens / max} /></span>
                                <span className="home-bar-value" aria-hidden="true">{formatCompact(tokens)}</span>
                                <AgentAvatar session={session} size={22} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </PermissionsGroup>
    );
}

function QuestionRow({ decision }: { decision: DecisionView }) {
    const nameOf = useAgentName();
    const { sessions, focusOnCanvas, navigate } = useRuntime();
    const projectName = useProjectName();
    const session = sessions.find((s) => s.id === decision.sessionId);
    const place = questionPlace(decision.source, !!session);
    const more = decision.questions.length - 1;
    return (
        <AgentLine session={session} name={session ? nameOf(session) : decision.sessionName} project={projectName(decision.projectId)} detail={<>{decision.questions[0]?.question ?? "Asks you to decide"}{more > 0 && ` (and ${more} more)`}</>}>
            <span className="text-xs text-muted-foreground">Question</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => { if (place === "inbox") { selectInboxRow(agentRowId(decision.sessionId)); navigate("inbox"); } else if (session) focusOnCanvas(session, { dialog: true }); }}>
                {place === "inbox" ? "Open Inbox" : "Open agent"}<span className="sr-only"> to answer {session ? nameOf(session) : decision.sessionName}</span>
            </Button>
        </AgentLine>
    );
}

function FailedRows({ failed }: { failed: SessionSummary[] }) {
    const nameOf = useAgentName();
    const { focusOnCanvas } = useRuntime();
    const projectName = useProjectName();
    const [all, setAll] = useState(false);
    return (
        <>
            {(all ? failed : failed.slice(0, FAILED_SHOWN)).map((session) => (
                <AgentLine key={session.id} session={session} name={nameOf(session)} project={projectName(session.projectId)} detail={session.endedAt ? `Stopped with an error ${formatDistanceToNowStrict(new Date(session.endedAt), { addSuffix: true })}.` : "Stopped with an error."}>
                    <span className="text-xs font-medium text-destructive">Failed</span>
                    <Button type="button" size="sm" variant="secondary" onClick={() => focusOnCanvas(session)}>Open<span className="sr-only"> {nameOf(session)}</span></Button>
                </AgentLine>
            ))}
            {failed.length > FAILED_SHOWN && <li><More hidden={failed.length - FAILED_SHOWN} open={all} onToggle={() => setAll(!all)} what="failed" /></li>}
        </>
    );
}

function Agents({ waiting, known }: { waiting: ReadonlySet<string>; known: boolean | null }) {
    const nameOf = useAgentName();
    const { sessions, projects, projectsLoading, projectsError, retryProjects, retryConnection, focusOnCanvas, setNewAgentOpen, createProject, selectProject } = useRuntime();
    const projectName = useProjectName();
    const [all, setAll] = useState(false);
    const [adding, setAdding] = useState(false);
    const rows = useMemo(() => agentRows(sessions, waiting), [sessions, waiting]);
    const noProject = projects.length === 0;
    return (
        // `action` of this group is the place for the room for more agents (slice 7). Nothing is shown while the number is unknown.
        <PermissionsGroup id="home-agents" title="Agents">
            {rows.length > 0 ? (
                <>
                    <ul className="divide-y divide-(--panel-line)">
                        {(all ? rows : rows.slice(0, AGENTS_SHOWN)).map(({ session, state }) => (
                            <AgentLine key={session.id} session={session} name={nameOf(session)} project={projectName(session.projectId)}>
                                <span className="text-xs text-muted-foreground">{state}</span>
                                <Button type="button" size="sm" variant="ghost" onClick={() => focusOnCanvas(session)}>Open<span className="sr-only"> {nameOf(session)}</span></Button>
                            </AgentLine>
                        ))}
                    </ul>
                    <More hidden={rows.length - AGENTS_SHOWN} open={all} onToggle={() => setAll(!all)} what="agents" />
                </>
            ) : known === false ? <Problem onRetry={() => void retryConnection()}>Could not load your agents.</Problem>
                : noProject && projectsError ? <Problem onRetry={() => void retryProjects()}>Could not load your projects.</Problem>
                : known === null || (noProject && projectsLoading) ? <QuietRow>Loading agents…</QuietRow>
                : (
                    <div className="flex flex-wrap items-center justify-between gap-3 px-[18px] py-3.5">
                        <p className="text-sm text-muted-foreground">{noProject ? "Add a project, then start an agent in it." : "No agents yet."}</p>
                        <Button type="button" size="sm" variant="secondary" onClick={() => (noProject ? setAdding(true) : setNewAgentOpen(true))}><IconPlus aria-hidden="true" />{noProject ? "Add project" : "Start your first agent"}</Button>
                    </div>
                )}
            <CloneDialog open={adding} onOpenChange={setAdding} onClone={async (repo) => {
                const project = await createProject({ gitUrl: repo.url, name: repo.label });
                selectProject(project.id, project.workspaces[0]?.id);
            }} />
        </PermissionsGroup>
    );
}

function Limits() {
    const { client, sessions, activeProjectId, openSettings } = useRuntime();
    const { usage, error, unsupported, refresh } = useProvidersUsage();
    // The Codex login the agents run on, as in the footer. The footer keeps this list fresh; Home only reads it.
    const accounts = useCachedResource(client ? usageCacheFor(client).accounts : null).data?.accounts;
    const rows = useMemo(() => limitRows(usage && { ...usage, codex: codexUsageForAccount(usage, accounts, codexAccountInUse(sessions, null, activeProjectId)) }), [usage, accounts, sessions, activeProjectId]);
    return (
        <PermissionsGroup id="home-limits" title="Usage limits" action={<Button type="button" size="sm" variant="ghost" onClick={() => openSettings("accounts")}>Providers</Button>}>
            {error != null && !unsupported && <Problem onRetry={() => void refresh()}>{usage ? "Could not refresh. This is the last reading." : "Could not load usage limits."}</Problem>}
            {rows.length > 0 ? (
                <ul className="divide-y divide-(--panel-line)">
                    {rows.map((row, i) => (
                        <li key={i} className="flex flex-col gap-1.5 px-[18px] py-3">
                            <p className="flex items-center justify-between gap-3 text-sm">
                                <span className="flex min-w-0 items-center gap-2"><ProviderIcon provider={row.provider} className="size-3.5 shrink-0" /><span className="truncate">{row.label}</span></span>
                                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{row.used === null ? "Unknown" : `${row.used}% used`}</span>
                            </p>
                            {row.used !== null && <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-foreground/10"><span className={cn("block h-full rounded-full", { normal: "bg-foreground/50", warning: "bg-amber-500", critical: "bg-red-500" }[usageTone(row.used)])} style={{ width: `${row.used}%` }} /></span>}
                        </li>
                    ))}
                </ul>
            ) : unsupported ? <QuietRow>This runtime does not report usage limits.</QuietRow>
                : usage ? <QuietRow>No connected provider reports a limit.</QuietRow>
                : error == null && <QuietRow>Loading usage limits…</QuietRow>}
        </PermissionsGroup>
    );
}
