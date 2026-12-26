import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArchive,
  IconArchiveOff,
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconDots,
  IconHash,
  IconLayoutKanban,
  IconMessagePlus,
  IconMessages,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconStack2,
  IconUsers,
} from "@/components/icons";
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
import { Spinner } from "@/components/ui/spinner";
import {
  CHANNELS_UNAVAILABLE_MESSAGE,
  NEW_THREAD_EVENT,
  consumeNewThreadIntent,
  formatChannelActivity,
  isChannelsUnavailableError,
  isThreadClosed,
  newThreadTarget,
  sortChannels,
  threadMovePatches,
} from "@/lib/channels";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type {
  Channel,
  ChannelMessage,
  ChannelThreadInfo,
  CreateChannelInput,
  CreateThreadInput,
  SessionSummary,
  ThreadStatus,
} from "@/lib/runtime/types";
import ChannelComposer from "./channel-composer";
import { ChannelMembersDialog, NewChannelDialog } from "./channel-dialogs";
import ChannelThread from "./channel-thread";
import NewThreadDialog from "./new-thread-dialog";
import RoutinesTab from "./routines-tab";
import ThreadPanel from "./thread-panel";
import { Pick } from "./thread-ui";
import ThreadsView from "./threads-view";
import { useChannelMessages } from "./use-channel-messages";
import { useThreads } from "./use-threads";
import "./channels.css";
import "../tasks/tasks.css";

const BoardsView = lazy(() => import("../tasks/boards-view"));

const ALL_PROJECTS = "__all__";
const ALL_THREADS = "__all_threads__";
const BOARDS = "__boards__";
const TAB_KEY = "floq.channels.tab.v1";

type Tab = "chat" | "threads" | "routines";
const TABS: { id: Tab; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "threads", label: "Threads" },
  { id: "routines", label: "Routines" },
];
const readTab = (): Tab => {
  try {
    const v = localStorage.getItem(TAB_KEY);
    return v === "threads" || v === "routines" ? v : "chat";
  } catch { return "chat"; }
};

/** True while the viewport is at least `px` wide. */
function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return matches;
}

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

  /** A channel id, or one of the two project-wide views. */
  const [selection, setSelection] = useState<string | null>(null);
  const [mobileShowMain, setMobileShowMain] = useState(false);
  const [tab, setTab] = useState<Tab>(readTab);

  const [stopping, setStopping] = useState(false);
  const [updatingChannel, setUpdatingChannel] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [newThreadSource, setNewThreadSource] = useState<"palette" | "view" | null>(null);
  const [membersDialogChannel, setMembersDialogChannel] = useState<Channel | null>(null);

  const [openThread, setOpenThread] = useState<ChannelThreadInfo | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wide = useMinWidth(1280);

  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const markUnavailable = useCallback(() => setUnavailable(true), []);

  const loadChannels = useCallback(
    async (silent = false) => {
      if (!client) return;
      if (!silent) setChannelsError(null);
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
    setSelection((current) => (current === ALL_THREADS || current === BOARDS ? current : null));
    setOpenThread(null);
    void loadChannels(false);
  }, [loadChannels]);

  useEffect(() => {
    if (!client || unavailable) return;
    const timer = window.setInterval(() => void loadChannels(true), 6000);
    return () => window.clearInterval(timer);
  }, [client, unavailable, loadChannels]);

  const sortedChannels = useMemo(() => sortChannels(channels), [channels]);
  const archivedCount = useMemo(() => sortedChannels.filter((c) => c.archived).length, [sortedChannels]);
  const visibleChannels = useMemo(
    () => (showArchived ? sortedChannels : sortedChannels.filter((c) => !c.archived)),
    [sortedChannels, showArchived],
  );
  const liveChannels = useMemo(() => sortedChannels.filter((c) => !c.archived), [sortedChannels]);

  useEffect(() => {
    if (selection === ALL_THREADS || selection === BOARDS) return;
    if (selection && sortedChannels.some((c) => c.id === selection)) return;
    const first = visibleChannels[0] ?? sortedChannels[0] ?? null;
    const next = first?.id ?? null;
    if (next === selection) return;
    setSelection(next);
    setOpenThread(null);
  }, [selection, visibleChannels, sortedChannels]);

  const section: "channel" | "all" | "boards" = selection === ALL_THREADS ? "all" : selection === BOARDS ? "boards" : "channel";
  const selectedChannel = useMemo(
    () => (section === "channel" ? sortedChannels.find((c) => c.id === selection) ?? null : null),
    [section, sortedChannels, selection],
  );

  const channelMembers = useMemo(
    () =>
      selectedChannel
        ? selectedChannel.memberIds.map((id) => sessionsById.get(id)).filter((s): s is SessionSummary => !!s)
        : [],
    [selectedChannel, sessionsById],
  );
  const ownerSession = selectedChannel?.ownerId ? sessionsById.get(selectedChannel.ownerId) : undefined;

  const handleSent = useCallback((msg: ChannelMessage) => {
    setChannels((prev) => prev.map((c) => (c.id === selectedChannel?.id ? { ...c, lastMessageAt: msg.createdAt } : c)));
  }, [selectedChannel?.id]);

  const chat = useChannelMessages({
    client,
    channelId: selectedChannel?.id ?? null,
    threadId: null,
    onUnavailable: markUnavailable,
    onSent: handleSent,
  });

  const channelThreads = useThreads(client, selectedChannel ? { kind: "channel", channelId: selectedChannel.id } : null, markUnavailable);
  const allThreads = useThreads(client, section === "all" ? { kind: "project", projectId: effectiveProjectId } : null, markUnavailable);

  const changeTab = (next: Tab) => {
    setTab(next);
    try { localStorage.setItem(TAB_KEY, next); } catch { /* optional */ }
  };

  /** The open thread, kept fresh from whichever list is being polled. */
  const liveThread = useMemo(() => {
    if (!openThread) return null;
    return [...channelThreads.threads, ...allThreads.threads].find((t) => t.id === openThread.id) ?? openThread;
  }, [openThread, channelThreads.threads, allThreads.threads]);
  const panelChannel = liveThread ? channels.find((c) => c.id === liveThread.channelId) ?? null : null;
  const panelOpen = !!liveThread && !!panelChannel;
  const panelMembers = useMemo(
    () => (panelChannel ? panelChannel.memberIds.map((id) => sessionsById.get(id)).filter((s): s is SessionSummary => !!s) : []),
    [panelChannel, sessionsById],
  );

  const handleOpenThread = useCallback((thread: ChannelThreadInfo, trigger?: HTMLElement) => {
    openerRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setOpenThread(thread);
  }, []);
  const closePanel = useCallback(() => {
    setOpenThread(null);
    const opener = openerRef.current;
    requestAnimationFrame(() => { if (opener?.isConnected) opener.focus(); });
  }, []);

  const applyThread = useCallback((saved: ChannelThreadInfo) => {
    const swap = (list: ChannelThreadInfo[]) => list.map((t) => (t.id === saved.id ? saved : t));
    channelThreads.setThreads(swap);
    allThreads.setThreads(swap);
    setOpenThread((current) => (current?.id === saved.id ? saved : current));
  }, [channelThreads.setThreads, allThreads.setThreads]);

  async function handleMoveThread(thread: ChannelThreadInfo, status: ThreadStatus, index?: number) {
    if (!client) return;
    const source = section === "all" ? allThreads : channelThreads;
    const patches = threadMovePatches(source.threads, thread, status, index);
    const updated: ChannelThreadInfo[] = patches.flatMap((patch) => {
      const current = source.threads.find((item) => item.id === patch.threadId);
      return current ? [{ ...current, status: patch.status, position: patch.position }] : [];
    });
    updated.forEach(applyThread);
    try {
      for (const patch of patches) {
        const saved = await client.updateThread(patch.channelId, patch.threadId, { status: patch.status, position: patch.position });
        applyThread(saved);
      }
    } catch (err) {
      toast.error("Could not move the thread", { description: errorMessage(err) });
      void source.reload();
    }
  }

  async function handleCreateThread(channelId: string, input: CreateThreadInput): Promise<ChannelThreadInfo> {
    if (!client) throw new Error("Not connected to a runtime.");
    const created = await client.createThread(channelId, input);
    channelThreads.setThreads((prev) => (channelId === selectedChannel?.id ? [...prev.filter((t) => t.id !== created.id), created] : prev));
    allThreads.setThreads((prev) => (section === "all" ? [...prev.filter((t) => t.id !== created.id), created] : prev));
    if (section === "channel" && channelId !== selectedChannel?.id) {
      setSelection(channelId);
      setMobileShowMain(true);
    }
    toast.success("Thread started");
    handleOpenThread(created);
    void channelThreads.refresh();
    void allThreads.refresh();
    return created;
  }

  // "New thread" from the command palette, whether Channels was already open or not.
  useEffect(() => {
    const onIntent = () => { if (consumeNewThreadIntent()) setNewThreadSource("palette"); };
    onIntent();
    window.addEventListener(NEW_THREAD_EVENT, onIntent);
    return () => window.removeEventListener(NEW_THREAD_EVENT, onIntent);
  }, []);

  const newThreadChannelId = newThreadTarget(liveChannels, effectiveProjectId, selectedChannel, newThreadSource ?? "view");
  const openNewThread = () => setNewThreadSource("view");

  async function handleCreateChannel(input: CreateChannelInput) {
    if (!client) return;
    const created = await client.createChannel(input);
    setChannels((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
    setSelection(created.id);
    setOpenThread(null);
    setMobileShowMain(true);
    toast.success(`Created #${created.name}`);
  }

  async function patchChannel(channel: Channel, patch: Parameters<NonNullable<typeof client>["updateChannel"]>[1], success: string, failure: string) {
    if (!client) return;
    setUpdatingChannel(true);
    try {
      const updated = await client.updateChannel(channel.id, patch);
      setChannels((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      toast.success(success);
      if (patch.isDefault) void loadChannels(true);
    } catch (err) {
      toast.error(failure, { description: errorMessage(err) });
    } finally {
      setUpdatingChannel(false);
    }
  }

  function handleOwnerChange(nextOwnerId: string) {
    if (!selectedChannel || (nextOwnerId || null) === selectedChannel.ownerId) return;
    const nextOwner = sessionsById.get(nextOwnerId);
    void patchChannel(
      selectedChannel,
      { ownerId: nextOwnerId || null },
      nextOwner ? `Owner set to ${nextOwner.title}` : "Channel has no owner now",
      "Could not change owner",
    );
  }

  async function handleSaveMembers(channelId: string, memberIds: string[]) {
    if (!client) return;
    const updated = await client.updateChannel(channelId, { memberIds });
    setChannels((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    toast.success("Channel members updated");
  }

  function handleToggleArchive(channel: Channel) {
    const next = !channel.archived;
    void patchChannel(channel, { archived: next }, next ? `Archived #${channel.name}` : `Restored #${channel.name}`, "Could not update channel");
    if (next && !showArchived && selection === channel.id) {
      setSelection(null);
      setOpenThread(null);
      setMobileShowMain(false);
    }
  }

  function handleTogglePause(channel: Channel) {
    const next = !channel.paused;
    void patchChannel(
      channel,
      { paused: next },
      next ? `Paused #${channel.name}. Messages are saved, nothing is delivered.` : `Resumed #${channel.name}. Waiting messages are delivered in order.`,
      next ? "Could not pause channel" : "Could not resume channel",
    );
  }

  async function handleStop() {
    if (!client || !selectedChannel || stopping) return;
    setStopping(true);
    try {
      await client.stopChannel(selectedChannel.id);
      await chat.poll();
    } catch (err) {
      toast.error("Could not stop channel", { description: errorMessage(err) });
    } finally {
      setStopping(false);
    }
  }

  const handleOpenAgent = useCallback(
    (session: SessionSummary) => {
      openSession(session, "agent");
    },
    [openSession],
  );

  const channelNameOf = useCallback((id: string) => channels.find((c) => c.id === id)?.name ?? "channel", [channels]);
  const selectRail = (id: string) => {
    if (id !== selection) setOpenThread(null);
    setSelection(id);
    setMobileShowMain(true);
  };

  if (unavailable) {
    return (
      <section className="flex h-full min-h-0 flex-col items-center justify-center p-6 text-center">
        <div className="max-w-md space-y-2 rounded-lg border border-border bg-card p-6">
          <div className="mx-auto flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <IconMessages size={20} />
          </div>
          <h1 className="text-base font-semibold tracking-tight">Channels unavailable</h1>
          <p className="text-sm text-muted-foreground">{CHANNELS_UNAVAILABLE_MESSAGE}</p>
        </div>
      </section>
    );
  }

  const mainHiddenOnSmall = !mobileShowMain && (selection !== null);
  const railItem = (id: string, icon: React.ReactNode, label: string) => (
    <button
      type="button"
      aria-current={selection === id ? "page" : undefined}
      onClick={() => selectRail(id)}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        selection === id ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-muted/60",
      )}
    >
      <span className="shrink-0 text-muted-foreground" aria-hidden>{icon}</span>
      {label}
    </button>
  );

  return (
    <section className="flex h-full min-h-0 min-w-0 bg-background/40 text-foreground">
      {/* Left rail: project picker, project-wide views and the channel list */}
      <aside
        aria-label="Channels"
        className={cn(
          "flex h-full w-full shrink-0 flex-col border-r border-border bg-card/40 md:w-68 lg:w-76",
          !mainHiddenOnSmall && selection !== null ? "hidden md:flex" : "flex",
        )}
      >
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-border px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-base font-semibold tracking-tight">Channels</h1>
            <Button type="button" size="sm" variant="secondary" onClick={() => setNewOpen(true)}>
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

        <nav aria-label="Views" className="shrink-0 border-b border-border p-2">
          {railItem(ALL_THREADS, <IconLayoutKanban size={16} />, "All threads")}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {!channelsLoaded ? (
            <div role="status" aria-label="Loading channels" className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : channelsError ? (
            <div role="alert" className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
              <p className="text-destructive">{channelsError}</p>
              <Button type="button" variant="secondary" size="xs" onClick={() => void loadChannels(false)}>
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
                const owner = channel.ownerId ? sessionsById.get(channel.ownerId) : undefined;
                const activity = formatChannelActivity(channel.lastMessageAt);
                return (
                  <button
                    key={channel.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => selectRail(channel.id)}
                    className={cn(
                      "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-muted/60",
                      channel.archived && "opacity-65",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <IconHash size={14} className="shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{channel.name}</span>
                      {channel.isDefault && <span className="text-[11px] text-muted-foreground">Default</span>}
                      {channel.paused && <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground"><IconPlayerPause size={11} aria-hidden />Paused</span>}
                      {channel.archived && <span className="text-[11px] text-muted-foreground">Archived</span>}
                    </div>
                    <div className="flex items-center justify-between gap-2 pl-5 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">{channel.ownerId ? `Owner: ${owner?.title ?? "Unknown"}` : "No owner"}</span>
                      {activity && <span className="shrink-0 tabular-nums">{activity}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-1 border-t border-border p-2">
          {archivedCount > 0 && (
            <button
              type="button"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((prev) => !prev)}
              className="rounded px-2.5 py-1 text-left text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {showArchived ? "Hide archived channels" : `Show archived channels (${archivedCount})`}
            </button>
          )}
          {railItem(BOARDS, <IconStack2 size={16} />, "Shared boards")}
        </div>
      </aside>

      {/* Main pane */}
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col",
          selection !== null && !mobileShowMain ? "hidden md:flex" : "flex",
          panelOpen && !wide && "md:hidden",
        )}
      >
        {section === "boards" ? (
          <div className="tasks-root relative flex min-h-0 flex-1 flex-col">
            <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-card/50 px-4 py-2.5 sm:px-6">
              <Button type="button" variant="ghost" size="icon-sm" className="md:hidden" aria-label="Back to channels" onClick={() => setMobileShowMain(false)}>
                <IconArrowLeft size={16} />
              </Button>
              <h2 className="text-sm font-semibold">Shared boards</h2>
            </header>
            <div className="flex min-h-0 flex-1 flex-col">
              <Suspense fallback={<div role="status" aria-label="Loading boards" className="flex justify-center py-12"><Spinner /></div>}>
                <BoardsView />
              </Suspense>
            </div>
          </div>
        ) : section === "all" ? (
          <>
            <header className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-border bg-card/50 px-4 py-2.5 sm:px-6">
              <Button type="button" variant="ghost" size="icon-sm" className="md:hidden" aria-label="Back to channels" onClick={() => setMobileShowMain(false)}>
                <IconArrowLeft size={16} />
              </Button>
              <IconLayoutKanban size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <h2 className="text-sm font-semibold">All threads</h2>
              <span className="text-xs text-muted-foreground">{selectedProject ? projectLabel(selectedProject.id) : "All projects"}</span>
            </header>
            <ThreadsView
              heading="Threads across channels"
              threads={allThreads.threads}
              loaded={allThreads.loaded}
              error={allThreads.error}
              onRetry={() => void allThreads.reload()}
              sessionsById={sessionsById}
              channelName={channelNameOf}
              openId={liveThread?.id ?? null}
              onOpen={(thread, trigger) => handleOpenThread(thread, trigger)}
              onMove={(thread, status, index) => void handleMoveThread(thread, status, index)}
              onNew={openNewThread}
              canCreate={liveChannels.length > 0}
            />
          </>
        ) : selectedChannel ? (
          <>
            <header className="shrink-0 border-b border-border bg-card/50 px-4 pt-2.5 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pb-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Button type="button" variant="ghost" size="icon-sm" className="md:hidden" aria-label="Back to channels" onClick={() => setMobileShowMain(false)}>
                    <IconArrowLeft size={16} />
                  </Button>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <IconHash size={16} className="shrink-0 text-muted-foreground" />
                    <h2 className="truncate text-sm font-semibold">{selectedChannel.name}</h2>
                    {selectedChannel.isDefault && <span className="shrink-0 text-xs text-muted-foreground">Default</span>}
                    {selectedChannel.paused && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><IconPlayerPause size={12} aria-hidden />Paused</span>}
                  </div>
                  {channelMembers.length > 0 && (
                    <div className="hidden items-center -space-x-1 sm:flex" role="group" aria-label="Channel members">
                      {channelMembers.slice(0, 5).map((member) => (
                        <button
                          key={member.id}
                          type="button"
                          onClick={() => handleOpenAgent(member)}
                          title={`${member.title}: open terminal`}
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
                    <span className="text-xs text-muted-foreground" id="channel-owner-label">Owner</span>
                    <Pick
                      size="sm"
                      label="Channel owner"
                      className="max-w-44"
                      value={selectedChannel.ownerId ?? ""}
                      disabled={updatingChannel || channelMembers.length === 0}
                      onChange={handleOwnerChange}
                      options={[
                        { value: "", label: "No owner" },
                        ...channelMembers.map((member) => ({
                          value: member.id,
                          label: <><AgentAvatar session={member} size={16} /><span className="truncate">{member.title}</span></>,
                        })),
                      ]}
                    />
                  </div>

                  <Button type="button" size="sm" disabled={selectedChannel.archived} onClick={openNewThread}>
                    <IconMessagePlus size={14} />
                    New thread
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={updatingChannel || selectedChannel.archived}
                    aria-pressed={!!selectedChannel.paused}
                    onClick={() => handleTogglePause(selectedChannel)}
                    title={selectedChannel.paused ? "Deliver waiting messages in order" : "Keep messages but deliver nothing"}
                  >
                    {selectedChannel.paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
                    <span>{selectedChannel.paused ? "Resume" : "Pause"}</span>
                  </Button>

                  <Button type="button" variant="secondary" size="sm" onClick={() => setMembersDialogChannel(selectedChannel)}>
                    <IconUsers size={14} />
                    <span>Members</span>
                  </Button>

                  <Button
                    type="button"
                    variant={chat.workingIds.length > 0 ? "destructive" : "secondary"}
                    size="sm"
                    disabled={stopping || selectedChannel.archived}
                    onClick={() => void handleStop()}
                    title={chat.workingIds.length > 0 ? "Interrupt working agents" : "Stop active turn"}
                  >
                    {stopping ? <Spinner /> : <IconPlayerStop size={14} />}
                    <span>Stop</span>
                  </Button>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for #${selectedChannel.name}`}>
                        <IconDots size={16} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-52">
                      {selectedChannel.projectId && !selectedChannel.isDefault && !selectedChannel.archived && (
                        <DropdownMenuItem onSelect={() => void patchChannel(selectedChannel, { isDefault: true }, `#${selectedChannel.name} is the default channel`, "Could not set the default channel")}>
                          <IconCheck />
                          Make default channel
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => handleToggleArchive(selectedChannel)}>
                        {selectedChannel.archived ? <IconArchiveOff /> : <IconArchive />}
                        {selectedChannel.archived ? "Restore channel" : "Archive channel"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              <ChannelTabs
                tab={tab}
                onChange={changeTab}
                threadCount={channelThreads.threads.filter((t) => !isThreadClosed(t.status)).length}
              />
            </header>

            <div
              role="tabpanel"
              id={`channel-panel-${tab}`}
              aria-labelledby={`channel-tab-${tab}`}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              {tab === "chat" && (
                <>
                  <ChannelThread
                    channel={selectedChannel}
                    threads={channelThreads.threads}
                    messages={chat.messages}
                    workingIds={chat.workingIds}
                    sessionsById={sessionsById}
                    loading={chat.loading}
                    error={chat.error}
                    onRetry={() => void chat.refetch()}
                    onOpenAgent={handleOpenAgent}
                    onOpenThread={(thread, trigger) => handleOpenThread(thread, trigger)}
                    onReact={(message, emoji) => void chat.react(message, emoji)}
                  />
                  {selectedChannel.paused && !selectedChannel.archived && (
                    <p role="status" className="shrink-0 border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground sm:px-6">
                      Paused: messages are saved and delivered in order when you resume.
                    </p>
                  )}
                  <ChannelComposer
                    key={selectedChannel.id}
                    channelId={selectedChannel.id}
                    channelName={selectedChannel.name}
                    owner={ownerSession}
                    members={channelMembers}
                    archived={selectedChannel.archived}
                    sending={chat.sending}
                    onSend={chat.send}
                    onUnarchive={() => handleToggleArchive(selectedChannel)}
                  />
                </>
              )}
              {tab === "threads" && (
                <ThreadsView
                  heading={`Threads in #${selectedChannel.name}`}
                  threads={channelThreads.threads}
                  loaded={channelThreads.loaded}
                  error={channelThreads.error}
                  onRetry={() => void channelThreads.reload()}
                  sessionsById={sessionsById}
                  openId={liveThread?.id ?? null}
                  onOpen={(thread, trigger) => handleOpenThread(thread, trigger)}
                  onMove={(thread, status, index) => void handleMoveThread(thread, status, index)}
                  onNew={openNewThread}
                  canCreate={!selectedChannel.archived}
                />
              )}
              {tab === "routines" && (
                <RoutinesTab
                  channel={selectedChannel}
                  members={channelMembers}
                  sessionsById={sessionsById}
                  onUnavailable={markUnavailable}
                  onRan={() => void channelThreads.refresh()}
                />
              )}
            </div>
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
                  Create a channel with member agents. Messages go to an agent you @mention, otherwise to the owner. Start a thread for each piece of work and put recurring work on a routine.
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

      {panelOpen && liveThread && panelChannel && (
        <div className={cn("flex min-h-0 min-w-0 flex-1 border-l border-border xl:w-[27rem] xl:flex-none 2xl:w-[30rem]")}>
          <ThreadPanel
            thread={liveThread}
            channel={panelChannel}
            channelPaused={!!panelChannel.paused}
            sessionsById={sessionsById}
            members={panelMembers}
            onClose={closePanel}
            onChanged={applyThread}
            onUnavailable={markUnavailable}
            onOpenAgent={handleOpenAgent}
            onUnarchive={() => handleToggleArchive(panelChannel)}
            fullWidth={!wide}
          />
        </div>
      )}

      <NewChannelDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        projectId={effectiveProjectId}
        projectLabel={selectedProject ? projectLabel(selectedProject.id) : null}
        sessions={sessions}
        onCreate={handleCreateChannel}
      />

      <NewThreadDialog
        open={newThreadSource !== null && channelsLoaded}
        onOpenChange={(open) => { if (!open) setNewThreadSource(null); }}
        channels={liveChannels}
        initialChannelId={newThreadChannelId}
        sessionsById={sessionsById}
        onCreate={handleCreateThread}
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

/** Chat | Threads | Routines as a roving-focus tablist (arrow keys move and select). */
function ChannelTabs({ tab, onChange, threadCount }: { tab: Tab; onChange: (tab: Tab) => void; threadCount: number }) {
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = TABS.findIndex((t) => t.id === tab);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    onChange(TABS[next].id);
    requestAnimationFrame(() => document.getElementById(`channel-tab-${TABS[next].id}`)?.focus());
  };
  return (
    <div role="tablist" aria-label="Channel sections" onKeyDown={onKeyDown} className="-mb-px flex gap-1">
      {TABS.map((t) => {
        const active = t.id === tab;
        return (
          <button
            key={t.id}
            id={`channel-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`channel-panel-${t.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-t-md border-b-2 px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {t.id === "threads" && threadCount > 0 && <span className="text-xs font-normal text-muted-foreground tabular-nums">{threadCount}</span>}
          </button>
        );
      })}
    </div>
  );
}
