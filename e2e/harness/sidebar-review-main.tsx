// Test harness: real Titlebar + AppSidebar + HomeView for visual review of compact sidebar & navigation.
// ?theme=dark|light  ?view=home|skills|secrets|terminal|canvas
import { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { AppSidebar } from "@/components/app-sidebar";
import HomeView from "@/components/home/home-view";
import { NotificationsProvider } from "@/components/notifications/notifications-provider";
import Titlebar from "@/components/window/titlebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { saveProjectFolders, projectScope } from "@/lib/prefs";
import { saveLayout } from "@/lib/project-folders";
import { RuntimeContext, type View } from "@/lib/runtime/store";
import { RuntimeError } from "@/lib/runtime/client";
import { USER_PREFERENCE_DEFAULTS } from "@/lib/user-preferences";

const q = new URLSearchParams(location.search);
const dark = q.get("theme") === "dark";
document.documentElement.classList.toggle("dark", dark);
document.documentElement.dataset.theme = dark ? "dark" : "light";
if (q.get("material")) document.documentElement.dataset.material = q.get("material")!;

const baseUrl = "https://runtime.review.test";
const userId = "u1";
const orgId = "org-floq";
const scope = projectScope(baseUrl, userId, orgId);

saveProjectFolders(scope, [
  { id: "f-work", name: "Core Platform" },
  { id: "f-apps", name: "Client Apps" },
]);
saveLayout(scope, {
  root: [
    { kind: "folder", id: "f-work" },
    { kind: "folder", id: "f-apps" },
    { kind: "project", id: "p-sandbox" },
  ],
  folders: {
    "f-work": ["p-floq", "p-gateway"],
    "f-apps": ["p-mobile", "p-docs"],
  },
});

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ws = (id: string, branch: string) => ({ id, name: branch, branch, isWorktree: false });

const projects = [
  { id: "p-floq", name: "floq", displayName: "Floq", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/srv/floq", createdAt: ago(9000), workspaces: [ws("w1", "main")] },
  { id: "p-gateway", name: "api-gateway", displayName: "API Gateway", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/srv/api-gateway", createdAt: ago(9000), workspaces: [ws("w2", "feat/rate-limits")] },
  { id: "p-mobile", name: "mobile-app", displayName: "Mobile App", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/srv/mobile", createdAt: ago(9000), workspaces: [ws("w3", "main")] },
  { id: "p-docs", name: "docs-site", displayName: "Documentation", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/srv/docs", createdAt: ago(9000), workspaces: [ws("w4", "main")] },
  { id: "p-sandbox", name: "design-tokens", displayName: "Design Tokens", imageUrl: null, iconName: null, iconColor: null, gitUrl: null, cwd: "/srv/tokens", createdAt: ago(9000), workspaces: [ws("w5", "main")] },
];

const session = (id: string, title: string, provider: "claude" | "codex", state: string, projectId: string, min: number, role: string | null = null) =>
  ({ id, title, provider, state, projectId, role, cwd: "/srv/floq", cols: 80, rows: 24, createdAt: ago(min), startedAt: ago(min), endedAt: null, exitCode: null, signal: null, pid: 1, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null });

const sessions = [
  session("3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11", "Compact sidebar & navigation", "claude", "running", "p-floq", 3, "orchestrator"),
  session("a91e5c22-12f0-4b7b-8f3a-6d0c4e9b7a02", "Rate limiter middleware", "codex", "sleeping", "p-gateway", 24),
];

const organizations = [
  { id: "org-personal", name: "Personal", slug: null, role: "owner", personal: true, members: [] },
  { id: "org-floq", name: "Floq Studio", slug: "floq-studio", role: "owner", personal: false, members: [] },
];

const client = {
  providersStatus: async () => { throw new RuntimeError(404, "not_found", "no status endpoint"); },
  settings: async () => ({ autoApproveAcknowledged: true }),
  myRole: async () => "admin",
  sessions: async () => sessions,
  projects: async () => projects,
  notifications: async () => [],
  incomingOrganizationInvitations: async () => [],
};

const info = {
  server: { providers: ["claude", "codex"] },
  providers: [
    { id: "claude", available: true, models: [{ id: "default", label: "Default" }, { id: "sonnet", label: "Sonnet" }] },
    { id: "codex", available: true, models: [{ id: "default", label: "Default" }] },
  ],
  githubConfigured: false,
};

function App() {
  const initialView = (q.get("view") as View | null) ?? "home";
  const [view, setView] = useState<View>(initialView);
  const [canvasProjectId, setCanvasProjectId] = useState<string | null>(q.get("canvas") ?? (initialView === "canvas" ? "p-floq" : null));
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeProjectId, setActiveProjectId] = useState<string | null>("p-floq");

  const value = {
    ready: true,
    loaded: true,
    baseUrl,
    client,
    info,
    user: { id: userId, name: "Victor Lima", email: "victor@floq.dev" },
    online: true,
    sessions,
    archivedSessions: [],
    projects,
    projectsLoading: false,
    projectsError: null,
    retryProjects: async () => {},
    organizations,
    organizationsLoading: false,
    organizationsError: null,
    refreshOrganizations: async () => {},
    activeOrganizationId: orgId,
    selectOrganization: () => {},
    activeProjectId,
    activeWorkspaceId: "w1",
    activeWorkspaceCwd: "/srv/floq",
    selectProject: (id: string | null) => setActiveProjectId(id),
    openCanvas: (id: string) => { setActiveProjectId(id); setCanvasProjectId(id); setView("canvas"); },
    focusOnCanvas: () => {},
    navigate: (next: View) => { setView(next); setCanvasProjectId(next === "canvas" ? activeProjectId : null); },
    view,
    canvasProjectId,
    pluginViewId: null,
    searchOpen,
    setSearchOpen,
    newAgentOpen: false,
    setNewAgentOpen: () => {},
    settingsOpen: false,
    settingsSection: "account",
    setSettingsOpen: () => {},
    openSettings: () => {},
    canGoBack: true,
    canGoForward: false,
    goBack: () => {},
    goForward: () => {},
    userPreferences: USER_PREFERENCE_DEFAULTS,
    updateUserPreferences: () => {},
    upsertSession: () => {},
    deleteSession: async () => {},
    refresh: async () => true,
    createProject: async () => projects[0],
    updateProject: async () => projects[0],
    refreshProjects: async () => {},
    setProjectNavExpanded: async () => {},
  };

  return (
    <RuntimeContext.Provider value={value as never}>
      <NotificationsProvider>
        <TooltipProvider>
          <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen} style={{ "--app-footer-height": "0px" } as React.CSSProperties}>
            <Titlebar />
            <AppSidebar />
            <main data-workspace-view={view} className="workspace-frame workspace-surface workspace-view relative min-w-0 flex-1 overflow-hidden">
              <HomeView />
            </main>
          </SidebarProvider>
          <Toaster />
        </TooltipProvider>
      </NotificationsProvider>
    </RuntimeContext.Provider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
