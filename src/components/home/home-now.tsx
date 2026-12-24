import { useMemo, useState, type ReactNode } from "react";
import { IconMessageQuestion, IconPlus } from "@tabler/icons-react";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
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
import { usePlugins } from "@/plugins/host";
import CloneDialog from "./clone-dialog";
import { agentRows, failedAgents, limitRows, needsSummary, questionPlace } from "./home-now-model";

const AGENTS_SHOWN = 6;
const FAILED_SHOWN = 3;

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
            {session ? <AgentAvatar session={session} size={24} /> : <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><IconMessageQuestion size={14} aria-hidden="true" /></span>}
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
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>Retry</Button>
        </div>
    );
}

/** What needs the user, then the agents, then the limits. Lives on the stores the app already keeps: it asks the runtime for no statistics. */
export default function HomeNow() {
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
        <div className="flex flex-col gap-9">
            <p role="status" className="sr-only">{summary && `Needs you: ${summary}`}</p>
            <PermissionsGroup id="home-needs-you" title="Needs you" description={summary || undefined}>
                {summary && (
                    <ul className="divide-y divide-border">
                        <RequestRows requests={requests} review={review} />
                        {questions.map((decision) => <QuestionRow key={decision.id} decision={decision} />)}
                        <FailedRows failed={failed} />
                    </ul>
                )}
                {known === false ? <QuietRow>Could not check everything that may need you. Floq keeps trying.</QuietRow>
                    : !summary && <QuietRow>{known ? "Nothing is waiting for you." : "Checking what needs you…"}</QuietRow>}
            </PermissionsGroup>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-9 @[860px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                <Agents waiting={waiting} known={agentsKnown} />
                <Limits />
            </div>
        </div>
    );
}

function QuestionRow({ decision }: { decision: DecisionView }) {
    const { sessions, focusOnCanvas, navigate } = useRuntime();
    const projectName = useProjectName();
    const inbox = usePlugins().views.find((item) => item.label === "Inbox");
    const session = sessions.find((s) => s.id === decision.sessionId);
    const place = questionPlace(decision.source, { inbox: !!inbox, session: !!session });
    const more = decision.questions.length - 1;
    return (
        <AgentLine session={session} name={decision.sessionName} project={projectName(decision.projectId)} detail={<>{decision.questions[0]?.question ?? "Asks you to decide"}{more > 0 && ` (and ${more} more)`}</>}>
            <span className="text-xs text-muted-foreground">Question</span>
            {place ? (
                <Button type="button" size="sm" variant="outline" onClick={() => { if (place === "inbox" && inbox) navigate("plugin", `${inbox.pluginId}/${inbox.viewId}`); else if (session) focusOnCanvas(session, { dialog: true }); }}>
                    {place === "inbox" ? "Open Inbox" : "Open agent"}<span className="sr-only"> to answer {decision.sessionName}</span>
                </Button>
            ) : <span className="text-xs text-muted-foreground">From another organization</span>}
        </AgentLine>
    );
}

function FailedRows({ failed }: { failed: SessionSummary[] }) {
    const { focusOnCanvas } = useRuntime();
    const projectName = useProjectName();
    const [all, setAll] = useState(false);
    return (
        <>
            {(all ? failed : failed.slice(0, FAILED_SHOWN)).map((session) => (
                <AgentLine key={session.id} session={session} name={session.title} project={projectName(session.projectId)} detail={session.endedAt ? `Stopped with an error ${formatDistanceToNowStrict(new Date(session.endedAt), { addSuffix: true })}.` : "Stopped with an error."}>
                    <span className="text-xs font-medium text-destructive">Failed</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => focusOnCanvas(session)}>Open<span className="sr-only"> {session.title}</span></Button>
                </AgentLine>
            ))}
            {failed.length > FAILED_SHOWN && <li><More hidden={failed.length - FAILED_SHOWN} open={all} onToggle={() => setAll(!all)} what="failed" /></li>}
        </>
    );
}

function Agents({ waiting, known }: { waiting: ReadonlySet<string>; known: boolean | null }) {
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
                    <ul className="divide-y divide-border">
                        {(all ? rows : rows.slice(0, AGENTS_SHOWN)).map(({ session, state }) => (
                            <AgentLine key={session.id} session={session} name={session.title} project={projectName(session.projectId)}>
                                <span className="text-xs text-muted-foreground">{state}</span>
                                <Button type="button" size="sm" variant="ghost" onClick={() => focusOnCanvas(session)}>Open<span className="sr-only"> {session.title}</span></Button>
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
                        <Button type="button" size="sm" variant="outline" onClick={() => (noProject ? setAdding(true) : setNewAgentOpen(true))}><IconPlus aria-hidden="true" />{noProject ? "Add project" : "Start your first agent"}</Button>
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
                <ul className="divide-y divide-border">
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
