import { Toaster } from "@/components/ui/sonner";
import { ConnectionToast } from "@/components/connection-toast";
import {
  TooltipProvider,
} from "@/components/ui/tooltip";
import { AppSidebar } from "./components/app-sidebar";
import LoginScreen from "./components/auth/login-screen";
import NewAgentDialog from "./components/agents/new-agent-dialog";
import TerminalPanel from "./components/agents/terminal-panel";
import ChangesDialogHost from "./components/agents/changes-dialog";
import RightSidebar from "./components/agents/right-sidebar/right-sidebar";
import { ActivePortWatcher } from "./components/window/port-watcher";
import { PortRequestHost } from "./components/window/port-requests";
import { ApprovalHost } from "./components/window/approval-requests";
import { StandingApprovalHost } from "./components/window/standing-approvals";
import { usePendingApprovals } from "./lib/approvals";
import { useAttentionState } from "./lib/attention";
import { titleWithPending } from "./lib/approval-format";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SubagentToaster } from "./components/canvas/subagent-toaster";
import { NotificationToaster } from "./components/notifications/notification-toaster";
import { EngineUpdateHost } from "./components/notifications/engine-update-host";
import { UpdateHost } from "./components/notifications/update-host";
import { FallbackToaster } from "./components/canvas/fallback-toaster";
import { BrowserEgressRelay } from "./components/canvas/browser-egress-relay";
import { AskDialogHost } from "./components/ui/ask-dialog";
import { AutoApproveConfirmHost } from "./components/agents/auto-approve-confirm";
import { AutoApproveNotice } from "./components/onboarding/auto-approve-notice";
import { isLocalFirstStartDone, LocalFirstStartHost } from "./components/onboarding/local-first-start";
import { isLocalMode } from "./lib/local-mode";
import { isLocalOwner } from "./lib/local-runtime";
import { CrossProjectToaster } from "./components/window/cross-project-toaster";
import HomeView from "./components/home/home-view";
import SettingsDialog from "./components/settings/settings-dialog";
import { useRuntime } from "./lib/runtime/store";
import SkillsPage from "./components/skills/skills-page";
import { TinyDroidHost } from "./components/inbox/chat-browser";
import ArtifactsPage from "./components/artifacts/artifacts-page";
import MemoriesPage from "./components/memories/memories-page";
import SecretsPage from "./components/secrets/secrets-page";
import PermissionsPage from "./components/permissions/permissions-page";
import AgentCanvasPage from "./components/canvas/agent-canvas-page";
import ChannelsPage from "./components/channels/channels-page";
import { useEffect, useState } from "react";
import { useWindowTheme } from "@/lib/window-theme";
import { usePerformancePrefs } from "@/lib/prefs";
import { useIslandBridge } from "./components/island/main-bridge";
import { Skeleton } from "@/components/ui/skeleton";
import ProjectChatPage from "@/components/canvas/project-chat-page";
import BotPage from "./components/bots/bot-page";
import { BotsHost } from "./components/bots/bots-host";
import InboxView from "./components/inbox/inbox-view";
import { NEW_BOT } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { useInboxSync } from "@/lib/inbox-store";
import { PluginViewsKeepAlive, usePlugins } from "@/plugins/host";
import { isTerminalHidden } from "@/lib/view-visibility";

function App() {
  const { ready, client, user, info, infoState, view, pluginViewId, botViewId } = useRuntime();
  const [firstStartSettled, setFirstStartSettled] = useState(() => isLocalFirstStartDone());
  const onThisComputer = isLocalOwner(user) || isLocalMode(info?.server.capabilities);
  const { bots } = useBots();
  const botName = botViewId === NEW_BOT ? "New bot" : bots.find((b) => b.id === botViewId)?.name;
  const infoResolved = infoState !== "loading";
  const pluginViewLabel = usePlugins().views.find((v) => `${v.pluginId}/${v.viewId}` === pluginViewId)?.label;
  const [performancePrefs] = usePerformancePrefs();
  useWindowTheme();

  const islandReady = useIslandBridge();
  const waitingForUser = usePendingApprovals() + useAttentionState().decisions.length;
  useInboxSync(user ? client : null);
  useEffect(() => {
    const title = titleWithPending(view === "plugin" ? `${pluginViewLabel ?? "Plugin"} — Floq` : view === "bot" ? `${botName ?? "Bots"} — Floq` : view === "inbox" ? "Inbox — Floq" : view === "channels" ? "Channels — Floq" : view === "artifacts" ? "Artifacts \u2014 Floq" : view === "memories" ? "Memories — Floq" : view === "skills" ? "Skills — Floq" : view === "secrets" ? "Secrets — Floq" : view === "permissions" ? "Permissions — Floq" : view === "canvas" ? "Canvas — Floq" : view === "chat" ? "Chat — Floq" : view === "terminal" ? "Terminal — Floq" : view === "session" ? "Agent — Floq" : "Floq", waitingForUser);
    document.title = title;
    // Native window title too, so the taskbar shows "(1) Floq" while the window is minimized or unfocused.
    if (isTauri()) void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [view, waitingForUser, pluginViewLabel, botName]);

  useEffect(() => {
    document.documentElement.classList.toggle("floq-reduced-motion", performancePrefs.reduceMotion);
    return () => document.documentElement.classList.remove("floq-reduced-motion");
  }, [performancePrefs.reduceMotion]);

  return (
    <TooltipProvider>
      <TinyDroidHost />
      {user && <AppSidebar />}
      <main data-workspace-view={view}
        className="workspace-frame workspace-surface workspace-view relative min-w-0 flex-1 overflow-hidden">
        {!ready ? (
          <div className="absolute inset-0 overflow-y-auto px-5 py-8 sm:px-10 lg:px-14 lg:py-12" role="status" aria-label="Loading Floq workspace" aria-busy="true">
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
              <div className="flex justify-between border-b border-border/60 pb-5"><Skeleton rows={1} className="h-4 w-20" /><Skeleton rows={1} className="h-7 w-24" /></div>
              <div className="space-y-3"><Skeleton rows={1} className="h-9 w-64 max-w-full" /><Skeleton rows={1} className="h-4 w-96 max-w-full" /></div>
              <div className="material-content space-y-5 rounded-xl p-5"><Skeleton rows={1} className="h-4 w-12" /><Skeleton rows={1} className="h-3 w-3/4" /><div className="h-16" /><div className="flex justify-between border-t border-border/60 pt-4"><Skeleton rows={1} className="h-7 w-32" /><Skeleton rows={1} className="h-8 w-28" /></div></div>
              <div className="grid gap-8 md:grid-cols-2">{[0, 1].map((column) => <div key={column} className="space-y-5"><Skeleton rows={1} className="h-4 w-24" />{[0, 1, 2].map((row) => <Skeleton key={row} rows={1} className="h-4 w-3/4" />)}</div>)}</div>
              <span className="sr-only">Loading workspace?</span>
            </div>
          </div>
        ) : user ? (
          <>
            {view === "home" && <HomeView />}
            {view === "inbox" && <InboxView />}
            {view === "bot" && <BotPage />}
            {view === "channels" && <div className="absolute inset-0 overflow-hidden"><ChannelsPage /></div>}
            {view === "chat" && <ProjectChatPage />}
            {view === "canvas" && <div className="absolute inset-0 overflow-hidden"><AgentCanvasPage /></div>}
            {view === "artifacts" && <div className="absolute inset-0 overflow-hidden"><ArtifactsPage /></div>}
            {view === "memories" && <div className="absolute inset-0 overflow-hidden"><MemoriesPage /></div>}
            {view === "skills" && <div className="absolute inset-0 overflow-y-auto"><SkillsPage /></div>}
            {view === "secrets" && <div className="absolute inset-0 overflow-y-auto"><SecretsPage /></div>}
            {view === "permissions" && <div className="absolute inset-0 overflow-y-auto"><PermissionsPage /></div>}
            {/* Visited plugin screens stay mounted (hidden) so returning to them is instant. */}
            <PluginViewsKeepAlive viewId={pluginViewId} showing={view === "plugin"} />
            {/* Kept mounted so xterm scrollback survives switching views. */}
            <div className={isTerminalHidden(view) ? "hidden" : "absolute inset-0"}>
              <TerminalPanel />
            </div>
          </>
        ) : null}
      </main>
      {user && ready && <RightSidebar />}
      {user && ready && <ChangesDialogHost />}
      {user && ready && <BotsHost />}
      {user && ready && <ActivePortWatcher />}
      {user && ready && <PortRequestHost />}
      {/* Root-level and outside every view: user approvals must reach the user on any screen. */}
      {user && ready && <ApprovalHost suppressed={islandReady} />}
      {user && ready && <SubagentToaster />}
      {user && ready && <FallbackToaster />}
      {ready && <UpdateHost />}
      {user && ready && <NotificationToaster suppressed={islandReady} />}
      {user && ready && <BrowserEgressRelay />}
      {user && ready && <CrossProjectToaster />}
      {user && <ConnectionToast />}
      {user && ready && <EngineUpdateHost />}
      {user && ready && <AskDialogHost />}
      {user && ready && <AutoApproveConfirmHost />}
      {user && ready && <LocalFirstStartHost onSettled={setFirstStartSettled} />}
      {user && ready && infoResolved && (!onThisComputer || firstStartSettled) && <AutoApproveNotice />}
      {ready && !user && <LoginScreen />}
      {user && (
        <>
          <NewAgentDialog />
          <SettingsDialog />
        </>
      )}
      {user && ready && <StandingApprovalHost />}
      <Toaster />
    </TooltipProvider>
  );
}

export default App;
