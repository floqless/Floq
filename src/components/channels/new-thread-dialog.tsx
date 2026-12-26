import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { IconMessagePlus } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { AppDialog, ErrorBanner } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { THREAD_PRIORITIES, THREAD_PRIORITY_LABEL } from "@/lib/channels";
import { fromLocalInput } from "@/lib/project-tasks";
import { errorMessage } from "@/lib/runtime/store";
import type { Channel, ChannelThreadInfo, CreateThreadInput, SessionSummary, ThreadPriority } from "@/lib/runtime/types";
import { Pick } from "./thread-ui";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Channels that can take a thread (not archived). */
  channels: Channel[];
  initialChannelId: string | null;
  sessionsById: ReadonlyMap<string, SessionSummary>;
  onCreate: (channelId: string, input: CreateThreadInput) => Promise<ChannelThreadInfo>;
}

export default function NewThreadDialog({ open, onOpenChange, channels, initialChannelId, sessionsById, onCreate }: Props) {
  const ids = { title: useId(), body: useId(), channel: useId(), assignee: useId(), priority: useId(), due: useId(), run: useId() };
  const [channelId, setChannelId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [assignee, setAssignee] = useState("");
  const [priority, setPriority] = useState<ThreadPriority>("normal");
  const [due, setDue] = useState("");
  const [runAt, setRunAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChannelId(channels.some((c) => c.id === initialChannelId) ? initialChannelId! : channels[0]?.id ?? "");
    setTitle(""); setBody(""); setAssignee(""); setPriority("normal"); setDue(""); setRunAt(""); setError(null);
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const channel = channels.find((c) => c.id === channelId);
  const members = useMemo(
    () => (channel ? channel.memberIds.map((id) => sessionsById.get(id)).filter((s): s is SessionSummary => !!s) : []),
    [channel, sessionsById],
  );
  const owner = channel?.ownerId ? sessionsById.get(channel.ownerId) : undefined;
  useEffect(() => { setAssignee(""); }, [channelId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !channel) return;
    const cleanTitle = title.replace(/\s+/g, " ").trim();
    if (!cleanTitle) return setError("Give the thread a title.");
    if (cleanTitle.length > 200) return setError("Use 200 characters or fewer for the title.");
    const runIso = runAt ? fromLocalInput(runAt) : null;
    if (runAt && !runIso) return setError("Pick a valid start time.");
    setSaving(true);
    setError(null);
    try {
      await onCreate(channel.id, {
        title: cleanTitle,
        ...(body.trim() ? { body: body.trim() } : {}),
        priority,
        ...(assignee ? { assigneeId: assignee } : {}),
        ...(due ? { dueAt: new Date(due + "T12:00:00").toISOString() } : {}),
        ...(runIso ? { runAt: runIso } : {}),
      });
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => { if (!saving) onOpenChange(next); }}
      closable={!saving}
      icon={<IconMessagePlus />}
      title="New thread"
      description={channel ? `Starts a conversation in #${channel.name}. The agent gets the title and details.` : "Create a channel first, then start a thread in it."}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" form="new-thread-form" loading={saving} disabled={!channel}>Start thread</Button>
        </>
      }
    >
      <form id="new-thread-form" noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        {channels.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.channel}>Channel</Label>
            <Pick id={ids.channel} className="w-full" value={channelId} onChange={setChannelId} options={channels.map((c) => ({ value: c.id, label: `#${c.name}${c.isDefault ? " (default)" : ""}` }))} />
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.title}>Title</Label>
          <Input id={ids.title} autoFocus maxLength={220} value={title} disabled={saving} placeholder="What needs doing?" onChange={(e) => { setTitle(e.target.value); setError(null); }} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.body}>Details <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id={ids.body} rows={5} value={body} disabled={saving} onChange={(e) => setBody(e.target.value)} placeholder="Context, how you will know it is done. Markdown works. @mention an agent to send it to them." className="min-h-28" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.assignee}>Assignee</Label>
            <Pick id={ids.assignee} className="w-full" value={assignee} onChange={setAssignee} options={[
              { value: "", label: owner ? `Channel owner (${owner.title})` : "Nobody yet" },
              ...members.filter((m) => m.id !== channel?.ownerId).map((m) => ({ value: m.id, label: <><AgentAvatar session={m} size={16} /><span className="truncate">{m.title}</span></> })),
            ]} />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.priority}>Priority</Label>
            <Pick id={ids.priority} className="w-full" value={priority} onChange={(v) => setPriority(v as ThreadPriority)} options={THREAD_PRIORITIES.map((p) => ({ value: p, label: THREAD_PRIORITY_LABEL[p] }))} />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.due}>Due</Label>
            <Input id={ids.due} type="date" value={due} disabled={saving} onChange={(e) => setDue(e.target.value)} />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.run}>Start at</Label>
            <Input id={ids.run} type="datetime-local" value={runAt} disabled={saving} onChange={(e) => setRunAt(e.target.value)} aria-describedby={`${ids.run}-hint`} />
          </div>
          <p id={`${ids.run}-hint`} className="col-span-2 -mt-1.5 text-xs text-muted-foreground">Leave “Start at” empty to send it now. Otherwise the agent gets it at that time.</p>
        </div>
        {channel?.paused && <p role="status" className="text-xs text-muted-foreground">#{channel.name} is paused. The thread is saved and delivered when you resume it.</p>}
        {error && <ErrorBanner>{error}</ErrorBanner>}
      </form>
    </AppDialog>
  );
}
