import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconArchive, IconArchiveOff, IconChevronDown, IconChevronRight, IconX } from "@tabler/icons-react";
import { toast } from "sonner";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { THREAD_PRIORITIES, THREAD_PRIORITY_LABEL, THREAD_STATUSES, THREAD_STATUS_LABEL, isThreadClosed } from "@/lib/channels";
import { formatWhen, fromLocalInput, toLocalInput } from "@/lib/project-tasks";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Channel, ChannelThreadInfo, SessionSummary, ThreadPriority, ThreadStatus, UpdateThreadInput } from "@/lib/runtime/types";
import ChannelComposer from "./channel-composer";
import ChannelThread from "./channel-thread";
import { Pick, ThreadStatusDot } from "./thread-ui";
import { useChannelMessages } from "./use-channel-messages";

const DETAILS_KEY = "floq.channels.threadDetails.v1";
const readDetails = (): boolean => { try { return localStorage.getItem(DETAILS_KEY) !== "closed"; } catch { return true; } };

interface Props {
  thread: ChannelThreadInfo;
  channel: Channel;
  channelPaused: boolean;
  sessionsById: ReadonlyMap<string, SessionSummary>;
  members: SessionSummary[];
  onClose: () => void;
  onChanged: (thread: ChannelThreadInfo) => void;
  onUnavailable: () => void;
  onOpenAgent: (session: SessionSummary) => void;
  onUnarchive: () => void;
  /** True when the panel fills the pane (narrow windows): the close button then reads "Back". */
  fullWidth: boolean;
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

/** Right-hand panel: one thread with its properties, messages and composer. */
export default function ThreadPanel({ thread, channel, channelPaused, sessionsById, members, onClose, onChanged, onUnavailable, onOpenAgent, onUnarchive, fullWidth }: Props) {
  const { client } = useRuntime();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(readDetails);
  const [title, setTitle] = useState(thread.title);
  const [assignee, setAssignee] = useState(thread.assigneeId ?? "");
  const [saving, setSaving] = useState(false);

  const { messages, workingIds, loading, error, sending, send, react, refetch } = useChannelMessages({
    client,
    channelId: channel.id,
    threadId: thread.id,
    onUnavailable,
  });

  // Move focus to the panel when it opens or switches thread.
  useEffect(() => { headingRef.current?.focus(); }, [thread.id]);
  useEffect(() => { setTitle(thread.title); }, [thread.id, thread.title]);
  useEffect(() => { setAssignee(thread.assigneeId ?? ""); }, [thread.id, thread.assigneeId]);

  const assigneeSession = thread.assigneeId ? sessionsById.get(thread.assigneeId) : undefined;
  const ownerSession = channel.ownerId ? sessionsById.get(channel.ownerId) : undefined;
  const closed = isThreadClosed(thread.status);
  const reassigning = (assignee || null) !== thread.assigneeId;

  async function patch(body: UpdateThreadInput, success?: string): Promise<boolean> {
    if (!client || saving) return false;
    setSaving(true);
    try {
      const saved = await client.updateThread(channel.id, thread.id, body);
      onChanged(saved);
      if (success) toast.success(success);
      return true;
    } catch (err) {
      toast.error("Could not update the thread", { description: errorMessage(err) });
      return false;
    } finally {
      setSaving(false);
    }
  }

  function toggleDetails() {
    setDetailsOpen((open) => {
      try { localStorage.setItem(DETAILS_KEY, open ? "closed" : "open"); } catch { /* optional */ }
      return !open;
    });
  }

  return (
    <section
      aria-label={`Thread: ${thread.title}`}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <header className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 ref={headingRef} tabIndex={-1} className="sr-only">{thread.title}</h2>
            <label htmlFor={`thread-title-${thread.id}`} className="sr-only">Thread title</label>
            <Input
              id={`thread-title-${thread.id}`}
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => {
                const next = title.replace(/\s+/g, " ").trim();
                if (!next) setTitle(thread.title);
                else if (next !== thread.title) void patch({ title: next });
              }}
              onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
              className="h-8 border-transparent bg-transparent px-1.5 text-base font-semibold shadow-none hover:bg-muted/50 focus-visible:bg-background"
            />
            <p className="mt-0.5 px-1.5 text-xs text-muted-foreground">
              #{channel.name} · started <time dateTime={thread.createdAt}>{formatWhen(thread.createdAt)}</time>
              {thread.routineId ? " by a routine" : thread.createdBy.startsWith("agent:") ? " by an agent" : ""}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title={closed ? "Reopen thread" : "Archive thread (marks it cancelled)"}
            aria-label={closed ? "Reopen thread" : "Archive thread"}
            disabled={saving}
            onClick={() => void patch({ status: closed ? "open" : "cancelled" }, closed ? "Thread reopened" : "Thread archived")}
          >
            {closed ? <IconArchiveOff size={16} /> : <IconArchive size={16} />}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={fullWidth ? "Back to the thread list" : "Close thread panel"} onClick={onClose}>
            <IconX size={16} />
          </Button>
        </div>

        <button
          type="button"
          onClick={toggleDetails}
          aria-expanded={detailsOpen}
          aria-controls={`thread-details-${thread.id}`}
          className="mt-2 flex items-center gap-1 rounded px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {detailsOpen ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
          Details
          {!detailsOpen && (
            <span className="ml-1.5 inline-flex items-center gap-1.5"><ThreadStatusDot status={thread.status} />{THREAD_STATUS_LABEL[thread.status]}</span>
          )}
        </button>

        {detailsOpen && (
          <div id={`thread-details-${thread.id}`} className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2.5">
            <Field label="Status" htmlFor={`thread-status-${thread.id}`}>
              <Pick
                id={`thread-status-${thread.id}`}
                size="sm"
                className="w-full"
                value={thread.status}
                disabled={saving}
                onChange={(value) => void patch({ status: value as ThreadStatus })}
                options={THREAD_STATUSES.map((s) => ({ value: s, label: <><ThreadStatusDot status={s} />{THREAD_STATUS_LABEL[s]}</> }))}
              />
            </Field>
            <Field label="Priority" htmlFor={`thread-priority-${thread.id}`}>
              <Pick
                id={`thread-priority-${thread.id}`}
                size="sm"
                className="w-full"
                value={thread.priority}
                disabled={saving}
                onChange={(value) => void patch({ priority: value as ThreadPriority })}
                options={THREAD_PRIORITIES.map((p) => ({ value: p, label: THREAD_PRIORITY_LABEL[p] }))}
              />
            </Field>
            <div className="col-span-2 flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field label="Assignee" htmlFor={`thread-assignee-${thread.id}`}>
                  <Pick
                    id={`thread-assignee-${thread.id}`}
                    size="sm"
                    className="w-full"
                    value={assignee}
                    disabled={saving}
                    onChange={setAssignee}
                    options={[
                      { value: "", label: ownerSession ? `Channel owner (${ownerSession.title})` : "Nobody" },
                      ...members.filter((m) => m.id !== channel.ownerId || assignee === m.id).map((m) => ({
                        value: m.id,
                        label: <><AgentAvatar session={m} size={16} /><span className="truncate">{m.title}</span></>,
                      })),
                      ...(assignee && !members.some((m) => m.id === assignee) ? [{ value: assignee, label: "Agent removed" }] : []),
                    ]}
                  />
                </Field>
              </div>
              {reassigning && (
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void patch({ assigneeId: assignee || null }, "Reassigned")}
                  title="Changes the assignee and sends this thread's last message to them"
                >
                  Reassign
                </Button>
              )}
            </div>
            <Field label="Due" htmlFor={`thread-due-${thread.id}`}>
              <Input
                id={`thread-due-${thread.id}`}
                type="date"
                className="h-8 text-xs"
                defaultValue={thread.dueAt ? thread.dueAt.slice(0, 10) : ""}
                key={`due-${thread.dueAt}`}
                onBlur={(event) => {
                  const next = event.currentTarget.value ? new Date(event.currentTarget.value + "T12:00:00").toISOString() : null;
                  if ((next ? next.slice(0, 10) : null) !== (thread.dueAt ? thread.dueAt.slice(0, 10) : null)) void patch({ dueAt: next });
                }}
              />
            </Field>
            <Field label="Starts at" htmlFor={`thread-runat-${thread.id}`}>
              <Input
                id={`thread-runat-${thread.id}`}
                type="datetime-local"
                className="h-8 text-xs"
                defaultValue={toLocalInput(thread.runAt)}
                key={`run-${thread.runAt}`}
                onBlur={(event) => {
                  const raw = event.currentTarget.value;
                  const next = raw ? fromLocalInput(raw) : null;
                  if (raw && !next) return;
                  if (next !== thread.runAt) void patch({ runAt: next });
                }}
              />
            </Field>
            {thread.runAt && Date.parse(thread.runAt) > Date.now() && thread.status === "open" && (
              <p className="col-span-2 text-xs text-muted-foreground">Waiting: the agent gets this thread at {formatWhen(thread.runAt)}.</p>
            )}
          </div>
        )}
      </header>

      <ChannelThread
        channel={channel}
        mode="thread"
        messages={messages}
        workingIds={workingIds}
        sessionsById={sessionsById}
        loading={loading}
        error={error}
        onRetry={() => void refetch()}
        onOpenAgent={onOpenAgent}
        onReact={(message, emoji) => void react(message, emoji)}
        emptyText="No messages in this thread yet."
      />

      {channelPaused && (
        <p role="status" className="shrink-0 border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          #{channel.name} is paused. Replies are saved and delivered when you resume it.
        </p>
      )}
      <ChannelComposer
        key={thread.id}
        channelId={channel.id}
        channelName={channel.name}
        draftScope={`thread:${thread.id}`}
        placeholder="Reply in thread…  @ to mention a member"
        label={`Reply to ${thread.title}`}
        owner={ownerSession}
        defaultTarget={assigneeSession}
        members={members}
        archived={channel.archived}
        sending={sending}
        onSend={send}
        onUnarchive={onUnarchive}
        noTargetHint="No assignee or owner: @mention an agent to deliver this"
      />
    </section>
  );
}
