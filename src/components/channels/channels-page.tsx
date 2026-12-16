import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArchive,
  IconArchiveOff,
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconHash,
  IconMessages,
  IconPlayerStop,
  IconPlus,
  IconStack2,
  IconUsers,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ProjectMark } from "@/components/projects/project-identity";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  CHANNEL_POLL_INTERVAL_MS,
  CHANNELS_UNAVAILABLE_MESSAGE,
  formatChannelActivity,
  isChannelsUnavailableError,
  lastChannelSeq,
  mergeChannelMessages,
  sortChannels,
} from "@/lib/channels";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { Channel, ChannelMessage, CreateChannelInput, SessionSummary } from "@/lib/runtime/types";
import ChannelComposer from "./channel-composer";
import { ChannelMembersDialog, NewChannelDialog } from "./channel-dialogs";
import ChannelThread from "./channel-thread";
import "./channels.css";

const ALL_PROJECTS = "__all__";

export default function ChannelsPage() {
  const { client, projects, sessions, activeProjectId, openSession } = useRuntime();

  const [projectFilter, setProjectFilter] = useState<string>(() => activeProjectId ?? ALL_PROJECTS);
  useEffect(() => {
    if (activeProjectId) setProjectFilter(activeProjectId);
  }, [activeProjectId]);

  const effectiveProjectId =
    projectFilter !== ALL_PROJECTS && projects.some((p) => p.id === projectFilter)
      ? projectFilter
      : null;

  const projectLabel = useCallback(
    (id: string) => {
      const p = projects.find((item) => item.id === id);
      return p?.displayName?.trim() || p?.name || "Project";
    },
    [projects],
  );
  const selectedProject = effectiveProjectId ? projects.find((p) => p.id === effectiveProjectId) : undefined;

  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [mobileShowThread, setMobileShowThread] = useState(false);

  const [messages, setMessages] = useState<ChannelMessage[]>([]);
  const [workingIds, setWorkingIds] = useState<string[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);

  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [updatingChannel, setUpdatingChannel] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [membersDialogChannel, setMembersDialogChannel] = useState<Channel | null>(null);

  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);

  const loadChannels = useCallback(
    async (silent = false) => {
      if (!client) return;
      if (!silent) {
        setChannelsError(null);
      }
      try {
        const list = await client.channels(effectiveProjectId);
        setUnavailable(false);
        setChannels(list);
        setChannelsLoaded(true);
      } catch (err) {
        if (isChannelsUnavailableError(err)) {
          setUnavailable(true);
          setChannels([]);
          setChannelsLoaded(true);
        } else if (!silent) {
          setChannelsError(errorMessage(err));
          setChannelsLoaded(true);
        }
      }
    },
    [client, effectiveProjectId],
  );

  useEffect(() => {
    setChannelsLoaded(false);
    setSelectedChannelId(null);
    setMessages([]);
    setWorkingIds([]);
    void loadChannels(false);
  }, [loadChannels]);

  const sortedChannels = useMemo(() => sortChannels(channels), [channels]);
  const archivedCount = useMemo(() => sortedChannels.filter((c) => c.archived).length, [sortedChannels]);
  const visibleChannels = useMemo(
    () => (showArchived ? sortedChannels : sortedChannels.filter((c) => !c.archived)),
    [sortedChannels, showArchived],
  );

  useEffect(() => {
    if (selectedChannelId && sortedChannels.some((c) => c.id === selectedChannelId)) return;
    const first = visibleChannels[0] ?? sortedChannels[0] ?? null;
    setSelectedChannelId(first?.id ?? null);
  }, [selectedChannelId, visibleChannels, sortedChannels]);

  const selectedChannel = useMemo(
    () => sortedChannels.find((c) => c.id === selectedChannelId) ?? null,
    [sortedChannels, selectedChannelId],
  );

  const channelMembers = useMemo(
    () =>
      selectedChannel
        ? selectedChannel.memberIds
            .map((id) => sessionsById.get(id))
            .filter((s): s is SessionSummary => !!s)
        : [],
    [selectedChannel, sessionsById],
  );
  const ownerSession = selectedChannel ? sessionsById.get(selectedChannel.ownerId) : undefined;

  // Message loading + 1.5s polling refs to avoid stale closures and cross-channel races.
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = selectedChannel?.id ?? null;
  const lastSeqRef = useRef<number>(0);
  lastSeqRef.current = lastChannelSeq(messages);
  const pollBusyRef = useRef(false);

  const fetchMessages = useCallback(
    async (channelId: string, incremental: boolean) => {
      if (!client || unavailable) return;
      if (incremental && pollBusyRef.current) return;
      if (incremental) pollBusyRef.current = true;
      try {
        const after = incremental ? lastSeqRef.current : 0;
        const result = await client.channelMessages(channelId, {
          ...(after > 0 ? { after } : {}),
          limit: 100,
        });
        if (activeIdRef.current !== channelId) return;
        setMessages((prev) => (incremental ? mergeChannelMessages(prev, result.messages) : mergeChannelMessages([], result.messages)));
        setWorkingIds(result.working ?? []);
        setMessagesError(null);
      } catch (err) {
        if (activeIdRef.current !== channelId) return;
        if (isChannelsUnavailableError(err)) {
          setUnavailable(true);
        } else if (!incremental) {
          setMessagesError(errorMessage(err));
        }
      } finally {
        if (incremental) pollBusyRef.current = false;
        if (!incremental && activeIdRef.current === channelId) setMessagesLoading(false);
      }
    },
    [client, unavailable],
  );

  useEffect(() => {
    const channelId = selectedChannel?.id;
    if (!channelId || !client || unavailable) {
      setMessages([]);
      setWorkingIds([]);
      setMessagesLoading(false);
      setMessagesError(null);
      return;
    }

    setMessages([]);
    setWorkingIds([]);
    setMessagesError(null);
    setMessagesLoading(true);
    void fetchMessages(channelId, false);

    let tick = 0;
    const timer = window.setInterval(() => {
      tick++;
      void fetchMessages(channelId, true);
      if (tick % 4 === 0) void loadChannels(true);
    }, CHANNEL_POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [selectedChannel?.id, client, unavailable, fetchMessages, loadChannels]);

  async function handleCreateChannel(input: CreateChannelInput) {
    if (!client) return;
    const created = await client.createChannel(input);
    setChannels((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
    setSelectedChannelId(created.id);
    setMobileShowThread(true);
    toast.success(`Created #${created.name}`);
  }

  async function handleOwnerChange(nextOwnerId: string) {
    if (!client || !selectedChannel || nextOwnerId === selectedChannel.ownerId) return;
    setUpdatingChannel(true);
    try {
      const updated = await client.updateChannel(selectedChannel.id, { ownerId: nextOwnerId });
      setChannels((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      const nextOwner = sessionsById.get(nextOwnerId);
      toast.success(nextOwner ? `Owner set to ${nextOwner.title}` : "Channel owner updated");
    } catch (err) {
      toast.error("Could not change owner", { description: errorMessage(err) });
    } finally {
      setUpdatingChannel(false);
    }
  }

  async function handleSaveMembers(channelId: string, memberIds: string[]) {
    if (!client) return;
    const updated = await client.updateChannel(channelId, { memberIds });
    setChannels((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    toast.success("Channel members updated");
  }

  async function handleToggleArchive(channel: Channel) {
    if (!client) return;
    setUpdatingChannel(true);
    try {
      const nextArchived = !channel.archived;
      const updated = await client.updateChannel(channel.id, { archived: nextArchived });
      setChannels((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      if (nextArchived && !showArchived && selectedChannelId === channel.id) {
        setSelectedChannelId(null);
        setMobileShowThread(false);
      }
      toast.success(nextArchived ? `Archived #${channel.name}` : `Unarchived #${channel.name}`);
    } catch (err) {
      toast.error("Could not update channel", { description: errorMessage(err) });
    } finally {
      setUpdatingChannel(false);
    }
  }

  async function handleStop() {
    if (!client || !selectedChannel || stopping) return;
    setStopping(true);
    try {
      await client.stopChannel(selectedChannel.id);
      await fetchMessages(selectedChannel.id, true);
    } catch (err) {
      toast.error("Could not stop channel", { description: errorMessage(err) });
    } finally {
      setStopping(false);
    }
  }

  async function handleSend(body: string): Promise<boolean> {
    if (!client || !selectedChannel || sending) return false;
    setSending(true);
    try {
      const msg = await client.sendChannelMessage(selectedChannel.id, body);
      setMessages((prev) => mergeChannelMessages(prev, [msg]));
      setChannels((prev) =>
        prev.map((c) => (c.id === selectedChannel.id ? { ...c, lastMessageAt: msg.createdAt } : c)),
      );
      void fetchMessages(selectedChannel.id, true);
      return true;
    } catch (err) {
      toast.error("Could not send message", { description: errorMessage(err) });
      return false;
    } finally {
      setSending(false);
    }
  }

  const handleOpenAgent = useCallback(
    (session: SessionSummary) => {
      openSession(session, "agent");
    },
    [openSession],
  );

  if (unavailable) {
    return (
      <section className="flex h-full min-h-0 flex-col items-center justify-center p-6 text-center">
        <div className="max-w-md space-y-2 rounded-2xl border border-border bg-card p-6">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <IconMessages size={20} />
          </div>
          <h1 className="text-base font-semibold tracking-tight">Channels unavailable</h1>
          <p className="text-sm text-muted-foreground">{CHANNELS_UNAVAILABLE_MESSAGE}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="flex h-full min-h-0 min-w-0 bg-background/40 text-foreground">
      {/* Left rail: project picker + channel list */}
      <aside
        aria-label="Channels"
        className={cn(
          "flex h-full w-full shrink-0 flex-col border-r border-border bg-card/40 md:w-68 lg:w-76",
          mobileShowThread && selectedChannel ? "hidden md:flex" : "flex",
        )}
      >
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-border px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-base font-semibold tracking-tight">Channels</h1>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setNewOpen(true)}
            >
              <IconPlus size={14} />
              New channel
            </Button>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start px-2 text-muted-foreground hover:text-foreground"
                aria-label={`Project: ${selectedProject ? projectLabel(selectedProject.id) : "All projects"}`}
              >
                {selectedProject ? <ProjectMark project={selectedProject} /> : <IconStack2 className="size-4 shrink-0" />}
                <span className="min-w-0 flex-1 truncate text-left">
                  {selectedProject ? projectLabel(selectedProject.id) : "All projects"}
                </span>
                <IconChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Show channels for</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setProjectFilter(ALL_PROJECTS)}>
                <IconStack2 />
                All projects
                {!effectiveProjectId && <IconCheck className="ml-auto" />}
              </DropdownMenuItem>
              {projects.length > 0 && <DropdownMenuSeparator />}
              {projects.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => setProjectFilter(p.id)}>
                  <ProjectMark project={p} />
                  <span className="truncate">{projectLabel(p.id)}</span>
                  {p.id === effectiveProjectId && <IconCheck className="ml-auto" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {!channelsLoaded ? (
            <div role="status" aria-label="Loading channels" className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : channelsError ? (
            <div role="alert" className="space-y-2 rounded-xl border border-border bg-card p-3 text-xs">
              <p className="text-destructive">{channelsError}</p>
              <Button type="button" variant="outline" size="xs" onClick={() => void loadChannels(false)}>
                Retry
              </Button>
            </div>
          ) : visibleChannels.length === 0 ? (
            <div className="px-2 py-8 text-center text-xs text-muted-foreground">
              No active channels{selectedProject ? ` in ${projectLabel(selectedProject.id)}` : ""}.
            </div>
          ) : (
            <div role="listbox" aria-label="Channel list" className="flex flex-col gap-0.5">
              {visibleChannels.map((channel) => {
                const active = channel.id === selectedChannel?.id;
                const owner = sessionsById.get(channel.ownerId);
                const activity = formatChannelActivity(channel.lastMessageAt);
                return (
                  <button
                    key={channel.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      setSelectedChannelId(channel.id);
                      setMobileShowThread(true);
                    }}
                    className={cn(
                      "flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-muted/60",
                      channel.archived && "opacity-65",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <IconHash size={14} className="shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{channel.name}</span>
                      {channel.archived && <span className="text-[11px] text-muted-foreground">Archived</span>}
                    </div>
                    <div className="flex items-center justify-between gap-2 pl-5 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">Owner: {owner?.title ?? "Unknown"}</span>
                      {activity && <span className="shrink-0 tabular-nums">{activity}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {archivedCount > 0 && (
          <div className="shrink-0 border-t border-border px-3 py-2">
            <button
              type="button"
              onClick={() => setShowArchived((prev) => !prev)}
              className="text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
            </button>
          </div>
        )}
      </aside>

      {/* Main thread pane */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          !mobileShowThread && selectedChannel ? "hidden md:flex" : "flex",
        )}
      >
        {selectedChannel ? (
          <>
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card/50 px-4 py-2.5 sm:px-6">
              <div className="flex min-w-0 items-center gap-2.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="md:hidden"
                  aria-label="Back to channels"
                  onClick={() => setMobileShowThread(false)}
                >
                  <IconArrowLeft size={16} />
                </Button>
                <div className="flex min-w-0 items-center gap-1.5">
                  <IconHash size={16} className="shrink-0 text-muted-foreground" />
                  <h2 className="truncate text-sm font-semibold">{selectedChannel.name}</h2>
                </div>
                {channelMembers.length > 0 && (
                  <div className="hidden items-center -space-x-1 sm:flex" aria-label="Channel members">
                    {channelMembers.slice(0, 5).map((member) => (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => handleOpenAgent(member)}
                        title={`${member.title} — open terminal`}
                        aria-label={`Open ${member.title} terminal`}
                        className="rounded-full ring-2 ring-background transition-transform hover:z-10 hover:scale-105 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <AgentAvatar session={member} size={20} />
                      </button>
                    ))}
                    {channelMembers.length > 5 && (
                      <span className="pl-2 text-xs text-muted-foreground">+{channelMembers.length - 5}</span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Owner</span>
                  <Select
                    value={selectedChannel.ownerId}
                    onValueChange={(value) => void handleOwnerChange(value)}
                    disabled={updatingChannel || channelMembers.length === 0}
                  >
                    <SelectTrigger size="sm" aria-label="Channel owner" className="max-w-44">
                      <SelectValue placeholder="Owner" />
                    </SelectTrigger>
                    <SelectContent>
                      {channelMembers.map((member) => (
                        <SelectItem key={member.id} value={member.id}>
                          <AgentAvatar session={member} size={16} />
                          <span className="truncate">{member.title}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setMembersDialogChannel(selectedChannel)}
                >
                  <IconUsers size={14} />
                  <span>Members</span>
                </Button>

                <Button
                  type="button"
                  variant={workingIds.length > 0 ? "destructive" : "outline"}
                  size="sm"
                  disabled={stopping || selectedChannel.archived}
                  onClick={() => void handleStop()}
                  title={workingIds.length > 0 ? "Interrupt working agents" : "Stop active turn"}
                >
                  {stopping ? <Spinner /> : <IconPlayerStop size={14} />}
                  <span>Stop</span>
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={updatingChannel}
                  onClick={() => void handleToggleArchive(selectedChannel)}
                >
                  {selectedChannel.archived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
                  <span>{selectedChannel.archived ? "Unarchive" : "Archive"}</span>
                </Button>
              </div>
            </header>

            <ChannelThread
              channel={selectedChannel}
              messages={messages}
              workingIds={workingIds}
              sessionsById={sessionsById}
              loading={messagesLoading}
              error={messagesError}
              onRetry={() => void fetchMessages(selectedChannel.id, false)}
              onOpenAgent={handleOpenAgent}
            />

            <ChannelComposer
              key={selectedChannel.id}
              channelId={selectedChannel.id}
              channelName={selectedChannel.name}
              owner={ownerSession}
              members={channelMembers}
              archived={selectedChannel.archived}
              sending={sending}
              onSend={handleSend}
              onUnarchive={() => void handleToggleArchive(selectedChannel)}
            />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty className="max-w-md border-none bg-transparent">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconMessages />
                </EmptyMedia>
                <EmptyTitle>Team chat with your agents</EmptyTitle>
                <EmptyDescription>
                  Create a channel with an owner and member agents. Messages route to the owner by default, or to anyone you @mention.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
                  <IconPlus size={14} />
                  New channel
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        )}
      </div>

      <NewChannelDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        projectId={effectiveProjectId}
        projectLabel={selectedProject ? projectLabel(selectedProject.id) : null}
        sessions={sessions}
        onCreate={handleCreateChannel}
      />

      <ChannelMembersDialog
        channel={membersDialogChannel}
        onOpenChange={(open) => { if (!open) setMembersDialogChannel(null); }}
        sessions={sessions}
        onSave={handleSaveMembers}
      />
    </section>
  );
}
