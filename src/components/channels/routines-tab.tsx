import { useCallback, useEffect, useState } from "react";
import { IconAlertTriangle, IconClockPlay, IconDots, IconPencil, IconPlayerPlay, IconPlus, IconTrash } from "@tabler/icons-react";
import { toast } from "sonner";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ErrorBanner } from "@/components/ui/app-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { LoadingState } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { isChannelsUnavailableError, routineLastStatusLabel, routineSummary } from "@/lib/channels";
import { formatWhen, relativeWhen } from "@/lib/project-tasks";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Channel, ChannelRoutine, SessionSummary } from "@/lib/runtime/types";
import RoutineEditor from "./routine-editor";
import { typingTarget } from "./thread-ui";

interface Props {
  channel: Channel;
  members: SessionSummary[];
  sessionsById: ReadonlyMap<string, SessionSummary>;
  onUnavailable: () => void;
  /** Called after "Run now" so the thread list refreshes. */
  onRan: () => void;
}

export default function RoutinesTab({ channel, members, sessionsById, onUnavailable, onRan }: Props) {
  const { client } = useRuntime();
  const [routines, setRoutines] = useState<ChannelRoutine[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChannelRoutine | "new" | null>(null);
  const [deleting, setDeleting] = useState<ChannelRoutine | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      setRoutines(await client.channelRoutines(channel.id));
      setError(null);
    } catch (err) {
      if (isChannelsUnavailableError(err)) onUnavailable();
      else setError(errorMessage(err));
    } finally {
      setLoaded(true);
    }
  }, [client, channel.id, onUnavailable]);

  useEffect(() => {
    setRoutines([]);
    setLoaded(false);
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  // N: new routine.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "n" || e.key === "N") && !e.shiftKey && !channel.archived && !typingTarget(e)) { e.preventDefault(); setEditing("new"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [channel.archived]);

  const act = async (id: string, success: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try { await fn(); await load(); if (success) toast.success(success); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(null); }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <p className="max-w-prose text-sm text-muted-foreground">Each run starts a thread in #{channel.name}. Schedule it once, or every few days, weeks, months or years.</p>
        <Button size="sm" onClick={() => setEditing("new")} disabled={channel.archived}><IconPlus size={14} />New routine</Button>
      </div>
      {error && <div className="px-4 pb-3 sm:px-6"><ErrorBanner>{error}<Button className="ml-3 h-7" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></ErrorBanner></div>}
      {!loaded ? (
        <LoadingState label="Loading routines…" className="min-h-48 px-6" />
      ) : routines.length === 0 && !error ? (
        <Empty className="mx-auto mt-[6vh] mb-auto max-w-md border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon"><IconClockPlay /></EmptyMedia>
            <EmptyTitle>No routines yet</EmptyTitle>
            <EmptyDescription>Put recurring work on a schedule, like “every month on day 19 at 09:00, prepare the billing report”. Each run opens a thread for the agent.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><Button size="sm" onClick={() => setEditing("new")} disabled={channel.archived}><IconPlus />Create a routine</Button></EmptyContent>
        </Empty>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-6">
          <ul aria-label="Routines" className="max-w-4xl divide-y divide-border rounded-lg border border-border">
            {routines.map((r) => {
              const failed = !!r.lastStatus?.startsWith("error");
              const next = r.enabled && r.nextRunAt;
              const target = r.targetId ? sessionsById.get(r.targetId) : undefined;
              return (
                <li key={r.id} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:flex-nowrap", !r.enabled && "text-muted-foreground")}>
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="flex min-w-0 items-center gap-2">
                      <button type="button" onClick={() => setEditing(r)} className="min-w-0 truncate rounded-sm text-left text-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{r.title}</button>
                      {!r.enabled && <Badge variant="secondary">Paused</Badge>}
                      {target && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><AgentAvatar session={target} size={14} /><span className="max-w-28 truncate">{target.title}</span></span>}
                    </div>
                    <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{routineSummary(r)}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {next
                        ? <span className="font-medium text-foreground">Next run {relativeWhen(r.nextRunAt!)} <time dateTime={r.nextRunAt!} className="font-normal text-muted-foreground">({formatWhen(r.nextRunAt!)})</time></span>
                        : <span>{r.enabled ? "Finished: no more runs" : "Paused: no runs scheduled"}</span>}
                      <span className={cn("inline-flex items-center gap-1", failed && "text-destructive")}>
                        {failed && <IconAlertTriangle aria-hidden className="size-3.5" />}
                        {routineLastStatusLabel(r.lastStatus)}{r.lastRunAt && <> <time dateTime={r.lastRunAt}>{relativeWhen(r.lastRunAt)}</time></>}
                      </span>
                      {r.runCount > 0 && <span>{r.runCount} {r.runCount === 1 ? "run" : "runs"} so far</span>}
                    </p>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    <Switch checked={r.enabled} disabled={busy === r.id} aria-label={`${r.enabled ? "Pause" : "Enable"} ${r.title}`} onCheckedChange={(v) => void act(r.id, "", () => client!.updateRoutine(channel.id, r.id, { enabled: v }))} />
                    <Button variant="outline" size="sm" disabled={busy === r.id || channel.archived} onClick={() => void act(r.id, "Thread started", async () => { await client!.runRoutine(channel.id, r.id); onRan(); })}><IconPlayerPlay />Run now</Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More actions for ${r.title}`}><IconDots /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-36">
                        <DropdownMenuItem onSelect={() => setEditing(r)}><IconPencil />Edit</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(r)}><IconTrash />Delete</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <RoutineEditor open={editing !== null} onClose={() => setEditing(null)} routine={editing === "new" ? null : editing} channel={channel} members={members} onSaved={() => void load()} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>It stops running. Threads it already started stay.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const r = deleting!; setDeleting(null); void act(r.id, "Routine deleted", () => client!.deleteRoutine(channel.id, r.id)); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
