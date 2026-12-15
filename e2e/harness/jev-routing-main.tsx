// Test harness: Jev model routing UI (recruit dialog, canvas node, terminal dialog, session titlebar, settings > plugins privacy notice).
// ?view=recruit|details|terminal|plugins &theme=light|dark &mode=advised|timeout &jev=0|1 &admin=0|1 &install=0|1
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { ReactFlow, ReactFlowProvider, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "@/index.css";
import "./font-shim";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RuntimeContext } from "@/lib/runtime/store";
import { PluginsProvider } from "@/plugins/host";
import NewAgentDialog from "@/components/agents/new-agent-dialog";
import AgentNodeCard from "@/components/canvas/agent-node";
import { CanvasCtx, type CanvasCtxValue } from "@/components/canvas/canvas-context";
import TerminalDialog from "@/components/canvas/terminal-dialog";
import SessionTerminal from "@/components/agents/session-terminal";
import SettingsDialog from "@/components/settings/settings-dialog";
import { setTitlebarSlot } from "@/lib/titlebar-slot";
import type { ModelDecision, PluginInfo, SessionSummary } from "@/lib/runtime/types";

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
const view = q.get("view") ?? "recruit";
const mode = q.get("mode") ?? "advised";
const jevOn = q.get("jev") !== "0";
const isAdmin = q.get("admin") !== "0";
const startInstalled = q.get("install") !== "0";

const w = window as unknown as {
  __calls: Array<{ name: string; args: unknown }>;
  __createdInputs: unknown[];
};
w.__calls = [];
w.__createdInputs = [];

const ADVISED_DECISION: ModelDecision = {
  advisor: "jev-router",
  source: "typesafe/jev-1.14",
  tier: "strong",
  effort: "high",
  confidence: 0.87,
  defaultTier: "standard",
  finalTier: "strong",
  model: "claude-sonnet-4-5",
  reason: "advice",
  latencyMs: 142,
  costUsd: 0.000031,
  taskHash: "sha256:abc",
  taskChars: 120,
};

const TIMEOUT_DECISION: ModelDecision = {
  advisor: "jev-router",
  source: null,
  tier: null,
  effort: null,
  confidence: null,
  defaultTier: "standard",
  finalTier: "standard",
  model: "sonnet",
  reason: "timeout",
  latencyMs: 601,
  costUsd: null,
  taskHash: "sha256:def",
  taskChars: 120,
};

const BASE_SESSION: Omit<SessionSummary, "id" | "title"> = {
  provider: "claude",
  state: "sleeping",
  cwd: "/repo",
  projectId: "p1",
  worktreeId: "w1",
  branch: "main",
  cols: 80,
  rows: 24,
  createdAt: "2026-12-15T00:00:00.000Z",
  startedAt: "2026-12-15T00:00:00.000Z",
  endedAt: null,
  exitCode: null,
  signal: null,
  pid: null,
  seq: 0,
  bufferedBytes: 0,
  droppedBytes: 0,
  resumeCount: 0,
  sleepReason: null,
  model: "claude-sonnet-4-5",
  role: "implementer",
};

const ADVISED_SESSION: SessionSummary = {
  ...BASE_SESSION,
  id: "s-advised",
  title: "Advised builder",
  model: "claude-sonnet-4-5",
  effort: "high",
  modelDecision: ADVISED_DECISION,
};

const TIMEOUT_SESSION: SessionSummary = {
  ...BASE_SESSION,
  id: "s-timeout",
  title: "Fallback builder",
  model: "sonnet",
  effort: null,
  modelDecision: TIMEOUT_DECISION,
};

const roles = [
  { id: "implementer", label: "Implementer", summary: "Writes the code", icon: "implementer", capability: "code-heavy", readOnly: false, whenToUse: "" },
  { id: "reviewer", label: "Reviewer", summary: "Reviews changes", icon: "reviewer", capability: "review-strict", readOnly: true, whenToUse: "" },
  { id: "orchestrator", label: "Orchestrator", summary: "Coordinates other agents", icon: "orchestrator", capability: "reasoning-heavy", readOnly: false, whenToUse: "" },
];

let pluginList: PluginInfo[] = [
  {
    id: "jev-router",
    name: "Jev model routing",
    version: "1.0.0",
    description: "Picks the model tier and effort of \"auto\" recruits with TypeSafe Jev.",
    icon: "Route",
    scope: "user",
    status: startInstalled ? "available" : "disabled",
    enabled: startInstalled,
    userEnabled: false,
    source: "builtin",
    ui: null,
    secrets: [{ name: "OPENROUTER_API_KEY", description: "OpenRouter API key", required: true, present: true }],
    settings: [],
    contributes: { views: [], taskSources: [], rightSidebarTabs: [], settingsPanel: false },
  },
];

function createStubClient() {
  return {
    myRole: async () => (isAdmin ? "admin" : "member"),
    listPlugins: async () =>
      view === "recruit"
        ? [{ ...pluginList[0], enabled: true, userEnabled: jevOn, status: jevOn ? "enabled" : "available" }]
        : pluginList,
    pluginUpdates: async () => [],
    pluginDeprecations: async () => [],
    getPluginSecretMigrations: async () => [],
    getPluginSettings: async () => ({}),
    setPluginEnabled: async (id: string, enabled: boolean, level: "install" | "user" = "install") => {
      w.__calls.push({ name: "setPluginEnabled", args: { id, enabled, level } });
      pluginList = pluginList.map((p) => {
        if (p.id !== id) return p;
        const nextEnabled = level === "install" ? enabled : p.enabled;
        const nextUserEnabled = level === "user" ? enabled : p.userEnabled;
        return {
          ...p,
          enabled: nextEnabled,
          userEnabled: nextUserEnabled,
          status: nextEnabled && nextUserEnabled ? "enabled" : nextEnabled ? "available" : "disabled",
        };
      });
      return { plugin: pluginList.find((p) => p.id === id)!, mcpProblems: [] };
    },
    agentRoles: async () => roles,
    providersStatus: async () => ({ claude: { connected: true }, codex: { connected: true } }),
    settings: async () => ({ claudeAutoApprove: true, codexAutoApprove: true, autoApproveAcknowledged: true, gitName: null, gitEmail: null, github: null }),
    createSession: async (input: unknown) => {
      w.__createdInputs.push(input);
      return mode === "timeout" ? TIMEOUT_SESSION : ADVISED_SESSION;
    },
    sessions: async () => [ADVISED_SESSION, TIMEOUT_SESSION],
  };
}

function RecruitHarness() {
  const [open, setOpen] = useState(true);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const client = React.useMemo(createStubClient, []);
  const value = {
    client,
    user: { id: "u1", name: "Ari", email: "ari@example.test" },
    info: {
      server: { name: "floq-runtime", version: "1.0.0", startedAt: "", providers: ["claude", "codex"], maxSessions: 10, activeSessions: 0 },
      providers: [{ id: "claude", label: "Claude", command: "claude", available: true, version: "1.0", args: [], models: [{ id: "default", label: "Default" }, { id: "sonnet", label: "Sonnet" }] }],
      githubConfigured: false,
    },
    sessions,
    newAgentOpen: open,
    newAgentOrigin: null,
    setNewAgentOpen: setOpen,
    upsertSession: (s: SessionSummary) => setSessions((prev) => [...prev.filter((x) => x.id !== s.id), s]),
    openSession() {},
    focusOnCanvas() {},
    view: "canvas",
    refresh: async () => {},
    projects: [{ id: "p1", name: "Demo", displayName: "Demo", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/repo", createdAt: "", workspaces: [{ id: "w1", cwd: "/repo", name: "main", branch: "main", isWorktree: false, navExpanded: true, sessionIds: [] }] }],
    projectsLoading: false,
    activeProjectId: "p1",
    activeWorkspaceId: "w1",
    selectProject() {},
    createProject: async () => null,
  };
  return (
    <RuntimeContext.Provider value={value as never}>
      <TooltipProvider>
        <PluginsProvider loaders={{}}>
          <div className="min-h-screen bg-background p-4 text-foreground">
            <button type="button" onClick={() => setOpen(true)}>Reopen</button>
            <NewAgentDialog />
          </div>
          <Toaster />
        </PluginsProvider>
      </TooltipProvider>
    </RuntimeContext.Provider>
  );
}

const nodeTypes = { agent: AgentNodeCard };
const canvasCtx = {
  waking: new Set(),
  liveIds: new Set(),
  collapsed: new Set(),
  recruits: new Map(),
  linkMode: null,
  terminalId: null,
  highlightId: null,
  flashIds: new Set(),
  hotIds: new Set(),
  sentIds: new Set(),
  noteCounts: {},
  linkInfo: {},
  activate() {},
  toggleCollapse() {},
  savePlacement() {},
  focus() {},
  wake() {},
  sendMessage: async () => true,
} as unknown as CanvasCtxValue;

function DetailsHarness() {
  const sessions = [ADVISED_SESSION, TIMEOUT_SESSION];
  const [dialogSession, setDialogSession] = useState<SessionSummary | null>(null);
  const client = React.useMemo(createStubClient, []);
  const nodes: Node[] = sessions.map((session, i) => ({
    id: session.id,
    type: "agent",
    data: { session },
    position: { x: 24 + i * 440, y: 24 },
    width: 420,
    height: 200,
  }));
  const value = {
    client,
    user: { id: "u1", name: "Ari", email: "ari@example.test" },
    sessions,
    upsertSession() {},
    resumeRequest: null,
    consumeResumeRequest() {},
  };
  return (
    <RuntimeContext.Provider value={value as never}>
      <TooltipProvider>
        <div className="flex h-screen flex-col bg-background text-foreground">
          <div className="flex items-center gap-2 border-b px-4 py-2">
            <button type="button" onClick={() => setDialogSession(ADVISED_SESSION)}>Open advised dialog</button>
            <button type="button" onClick={() => setDialogSession(TIMEOUT_SESSION)}>Open timeout dialog</button>
          </div>
          <div className="relative min-h-0 flex-1">
            <CanvasCtx.Provider value={{ ...canvasCtx, focus: (s) => setDialogSession(s) }}>
              <ReactFlowProvider>
                <ReactFlow nodes={nodes} nodeTypes={nodeTypes} defaultViewport={{ x: 0, y: 0, zoom: 1 }} proOptions={{ hideAttribution: true }} />
              </ReactFlowProvider>
            </CanvasCtx.Provider>
          </div>
          <TerminalDialog session={dialogSession} waking={false} onClose={() => setDialogSession(null)} onFullView={() => {}} onWake={() => {}} onCloseFocus={() => {}} />
        </div>
        <Toaster />
      </TooltipProvider>
    </RuntimeContext.Provider>
  );
}

function TerminalTitlebarHarness() {
  const session = mode === "timeout" ? TIMEOUT_SESSION : ADVISED_SESSION;
  const client = React.useMemo(createStubClient, []);
  const value = {
    client,
    user: { id: "u1", name: "Ari", email: "ari@example.test" },
    sessions: [session],
    upsertSession() {},
    resumeRequest: null,
    consumeResumeRequest() {},
  };
  return (
    <RuntimeContext.Provider value={value as never}>
      <TooltipProvider>
        <div className="flex h-screen flex-col bg-background text-foreground">
          <div ref={setTitlebarSlot} data-testid="titlebar" className="flex h-10 shrink-0 items-center gap-2 border-b px-3" />
          <div className="relative min-h-0 flex-1">
            <SessionTerminal sessionId={session.id} active titlebarActions titlebarTitle />
          </div>
        </div>
        <Toaster />
      </TooltipProvider>
    </RuntimeContext.Provider>
  );
}

function PluginsHarness() {
  const client = React.useMemo(createStubClient, []);
  const value = {
    client,
    user: { id: "u1", name: "Ari", email: "ari@example.test", role: isAdmin ? "admin" : "member" },
    sessions: [],
    settingsOpen: true,
    setSettingsOpen: () => {},
    settingsSection: "plugins",
    openSettings: () => {},
    navigate: () => {},
  };
  return (
    <RuntimeContext.Provider value={value as never}>
      <TooltipProvider>
        <PluginsProvider loaders={{}}>
          <SettingsDialog />
        </PluginsProvider>
        <Toaster />
      </TooltipProvider>
    </RuntimeContext.Provider>
  );
}

const app =
  view === "details" ? <DetailsHarness /> :
  view === "terminal" ? <TerminalTitlebarHarness /> :
  view === "plugins" ? <PluginsHarness /> :
  <RecruitHarness />;

ReactDOM.createRoot(document.getElementById("root")!).render(app);
