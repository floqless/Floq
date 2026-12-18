// Test harness: mounts the built-in WhatsApp UI (src/plugins/whatsapp) the way the app mounts it,
// against a fake of the plugin's routes (see ./waha-fake.ts). Not part of the app bundle.
//   ?theme=dark            dark theme
//   ?state=connecting|empty|loading|loadingMessages|error|unconfigured|qr|stopped|failed
//   ?engine=WEBJS|NOWEB|GOWS
//   ?frame=1               mount inside the app's .workspace-frame (the host styles every input and textarea in there)
//   ?material=solid|acrylic|mica|vibrancy   data-material on <html>;  ?native=acrylic|mica|vibrancy   data-native-material (translucent window) over a fake desktop backdrop
//   ?accounts=2|3          several WhatsApp accounts attached (default: one); two more WAHA sessions can always be attached
//   ?import=running|done|failed   history import state at the start (running waits at 34 of 120 chats until __fake.of(session).importTick(n));  ?willImport=0;  ?historyError=text
//   ?shell=1               the real host shell: the app's sidebar (ui/sidebar) beside the .workspace-frame, as App.tsx lays them out (implies frame=1)
//   ?uploadBase=URL        send the pending uploads (POST /v1/plugins/<id>/upload) to a real server (e2e/harness/waha-upload-server.ts) instead of keeping them in memory
//   ?notices=1             the Inbox holds system notices only (repeated "Disk filling up" warnings, "Disk almost full", a lone build error) with a Storage Sense action
//   ?bare=1                do not load the app stylesheet at all: proves the plugin's own stylesheet carries its layout
import React from "react";
import ReactDOM from "react-dom/client";
import "./font-shim";
import { RuntimeContext } from "@/lib/runtime/store";
import { NotificationsProvider } from "@/components/notifications/notifications-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Sidebar, SidebarContent, SidebarProvider } from "@/components/ui/sidebar";
import { PluginBoundary } from "@/plugins/host";
import { dispatchPluginFrame } from "@/plugins/events";
import type { PluginInfo } from "@/lib/runtime/types";
import type { UiPluginDefinition } from "@/plugins/sdk";
import "@/plugins/shared-runtime";
import { createFake } from "./waha-fake";
import { uploadHarness } from "./waha-upload-fake";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");
if (params.get("material")) document.documentElement.dataset.material = params.get("material")!;
if (params.get("native")) {
  document.documentElement.dataset.nativeMaterial = params.get("native")!;
  // Stands in for what the OS draws behind a translucent window.
  document.documentElement.style.setProperty("background", "radial-gradient(60% 70% at 15% 20%, #6d5efc 0, transparent 70%), radial-gradient(55% 60% at 85% 15%, #19b5a5 0, transparent 70%), radial-gradient(70% 70% at 60% 95%, #e0567a 0, transparent 70%), #2b3350", "important");
}
const shell = params.get("shell") === "1";
const framed = shell || params.get("frame") === "1";
if (params.get("bare") !== "1") await import("@/index.css");
else document.body.style.margin = "0";

const fake = createFake({ state: params.get("state") ?? "ok", engine: params.get("engine") ?? "WEBJS", accounts: Number(params.get("accounts") ?? 1), import: params.get("import") ?? undefined, willImport: params.get("willImport") !== "0", historyError: params.get("historyError") ?? undefined, emit: (name, data) => dispatchPluginFrame({ type: "plugin", pluginId: "waha", name, data }) });
const uploads = uploadHarness(fake, params.get("uploadBase"));
const inboxItems = [
  { id: "m:inbox-1", kind: "agent-message", title: "Agent done", body: "The API migration is complete.\n\n- Tests pass locally\n- Deployment is ready when you approve the release window", createdAt: "2026-12-16T11:42:00.000Z", read: false, pending: false, sessionId: "session-build", sessionTitle: "Release agent", provider: "codex", projectId: "project-floq", level: "success", category: null, refId: "inbox-1" },
  { id: "m:inbox-5", kind: "agent-message", title: "Agent blocked", body: "I found one choice before continuing. Which database should staging use?", createdAt: "2026-12-16T11:45:00.000Z", read: false, pending: false, sessionId: "session-build", sessionTitle: "Release agent", provider: "codex", projectId: "project-floq", level: "warning", category: null, refId: "inbox-5" },
  { id: "d:inbox-2", kind: "decision", title: "Choose the database for staging", body: "The staging service needs a persistent store.", createdAt: "2026-12-16T11:47:00.000Z", read: false, pending: true, sessionId: "session-build", sessionTitle: "Release agent", provider: "codex", projectId: "project-floq", level: null, category: null, refId: "inbox-2" },
  { id: "a:inbox-3", kind: "approval", title: "Deploy commit 8f4a9c2 to production", body: "Deploy to the production workspace after approval.", createdAt: "2026-12-16T11:48:00.000Z", read: true, pending: true, sessionId: "session-build", sessionTitle: "Release agent", provider: "codex", projectId: "project-floq", level: "warning", category: null, refId: "inbox-3" },
  { id: "n:inbox-4", kind: "notification", title: "Agent session completed", body: "The accessibility review finished with no blocking issues.", createdAt: "2026-12-16T10:58:00.000Z", read: false, pending: false, sessionId: null, sessionTitle: null, projectId: "project-floq", level: "info", category: "agent", refId: "inbox-4" },
];
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const noticeData = [
  { id: "ds-1", level: "warning", category: "system", title: "Disk filling up", body: "The disk holding your workspace is 89.7% full (41 GB free of 400 GB). Clear caches or old worktrees to free space.", min: 60 * 26 + 5, read: true },
  { id: "ds-2", level: "warning", category: "system", title: "Disk filling up", body: "The disk is 89.9% full (40 GB free). Agent worktrees take 62 GB.", min: 60 * 2 + 20, read: false },
  { id: "ds-3", level: "error", category: "system", title: "Disk almost full", body: "The disk is **90.2%** full and builds may start failing. Open Storage Sense to see what can be removed.", min: 7, read: false },
  { id: "bd-1", level: "error", category: "build", title: "Build failed", body: "api: 3 tests failed in 38s.", min: 55, read: false },
  { id: "ok-1", level: "success", category: "release", title: "Release v1.0.86 is ready", body: "The installer finished and is signed.", min: 190, read: true },
];
const notices = params.get("notices") === "1";
const noticeItems = noticeData.map((n) => ({ id: "n:" + n.id, kind: "notification", title: n.title, body: n.body, createdAt: ago(n.min), read: n.read, pending: false, sessionId: null, sessionTitle: null, projectId: null, level: n.level, category: n.category, refId: n.id }));
const appNotifications = noticeData.map((n) => ({ id: n.id, userId: "u1", projectId: null, sessionId: null, sessionName: null, level: n.level, category: n.category, title: n.title, body: n.body, action: n.id === "ds-3" ? { kind: "settings", target: "storage", label: "Open Storage Sense" } : null, createdAt: ago(n.min), readAt: n.read ? ago(n.min) : null }));
const client = {
  notifications: async () => (notices ? appNotifications : []), eventsUrl: () => "ws://127.0.0.1:1/none", markNotificationsRead: async () => undefined, clearNotifications: async () => undefined,
  pluginFetch: (_id: string, path: string, init?: { method?: string; body?: unknown }) => uploads.pluginFetch(path, init), pluginUpload: uploads.pluginUpload, pluginUploadDelete: uploads.pluginUploadDelete,
  inbox: async () => (notices ? noticeItems : inboxItems), inboxRead: async () => undefined, inboxReadAll: async () => undefined,
  agentInboxMessages: async () => ({ provider: "codex", messages: [
    { id: "progress:1", kind: "progress", eventKind: "progress", body: "I finished the migration and checked the main request path.", status: null, direction: "agent", createdAt: "2026-12-16T11:40:00.000Z", data: null },
    { id: "progress:2", kind: "progress", eventKind: "progress", body: "Build and runtime checks are passing.", status: "done", direction: "agent", createdAt: "2026-12-16T11:42:00.000Z", data: null },
    { id: "decision:inbox-2", kind: "decision", eventKind: "decision", body: "Choose the database for staging", status: "pending", direction: "agent", createdAt: "2026-12-16T11:47:00.000Z", data: null },
    { id: "approval:inbox-3", kind: "approval", eventKind: "approval", body: "Deploy commit 8f4a9c2 to production\nDeploy to the production workspace after approval.", status: "pending", direction: "agent", createdAt: "2026-12-16T11:48:00.000Z", data: null },
    { id: "message:user-1", kind: "message", eventKind: "composer", body: "Please stage this and wait for my approval before production.", status: null, direction: "user", createdAt: "2026-12-16T11:50:00.000Z", data: null },
  ] }),
  recordAgentInboxMessage: async () => undefined,
  sendInput: async () => undefined,
  decisions: async () => [{ id: "inbox-2", source: "native", sessionId: "session-build", projectId: "project-floq", sessionName: "Release agent", provider: "codex", questions: [{ id: "db", header: "Staging", question: "Choose the database for staging", options: [{ id: "postgres", label: "PostgreSQL", description: "Managed relational database" }, { id: "sqlite", label: "SQLite", description: "Simple local storage" }], multiSelect: false, allowText: false }], status: "pending", createdAt: "2026-12-16T11:47:00.000Z", expiresAt: "2026-12-17T11:47:00.000Z", answerMode: "direction" }],
  resolveDecision: async () => ({ status: "answered" }), resolveApproval: async () => ({ status: "allowed" }),
};
Object.assign(window, { __calls: fake.calls, __incoming: fake.incoming, __fake: fake });

// The integration's UI is part of the app now (src/plugins/whatsapp): imported like the app imports it, no package, no Blob.
const pkg = { manifest: { id: "waha", name: "WhatsApp", version: "builtin" } };
const def = (await import("@/plugins/whatsapp")).default as UiPluginDefinition;
const Inbox = def.views!.inbox;
const plugin = { id: pkg.manifest.id, name: pkg.manifest.name, version: pkg.manifest.version } as unknown as PluginInfo;
const runtime = {
  client, user: { id: "u1" }, navigate: () => undefined, openSettings: () => undefined,
  sessions: [
    { id: "session-build", provider: "codex", title: "Release agent", role: "implementer", state: "running", cwd: "/workspace/floq", projectId: "project-floq", cols: 120, rows: 32, createdAt: "2026-12-16T10:00:00.000Z", startedAt: "2026-12-16T10:00:00.000Z", endedAt: null, exitCode: null, signal: null, pid: 1, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null },
    { id: "session-plan", provider: "codex", title: "Planning agent", state: "running", cwd: "/workspace/floq", projectId: "project-floq", cols: 120, rows: 32, createdAt: "2026-12-16T10:00:00.000Z", startedAt: "2026-12-16T10:00:00.000Z", endedAt: null, exitCode: null, signal: null, pid: 2, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null },
  ],
  projects: [{ id: "project-floq", name: "Floq", displayName: "Floq", cwd: "/workspace/floq" }],
} as unknown as React.ContextType<typeof RuntimeContext>;

const main = (
  <main className={framed ? "workspace-frame workspace-surface workspace-view relative min-w-0 overflow-hidden" + (shell ? " flex-1" : "") : "bg-background"} style={framed ? { minHeight: 0 } : { position: "relative", height: "100vh", minHeight: 0 }} data-version={pkg.manifest.version} data-workspace-view="plugin">
      <div style={{ position: "absolute", inset: 0 }} data-plugin-view="waha/inbox">
      <PluginBoundary pluginId="waha"><Inbox plugin={plugin} view={{ id: "inbox", label: "Inbox", icon: "IconInbox" } as never} /></PluginBoundary>
    </div>
  </main>
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <RuntimeContext.Provider value={runtime}>
      <NotificationsProvider>
      {shell ? (
        <SidebarProvider>
          <Sidebar aria-label="Workspace navigation" collapsible="offcanvas" className="border-r-0">
            <SidebarContent><ul style={{ padding: 16, display: "grid", gap: 14, fontSize: 14 }}>{["Tasks & Automations", "Skills & MCP", "Secrets", "Terminal", "Inbox", "Projects"].map((t) => <li key={t}>{t}</li>)}</ul></SidebarContent>
          </Sidebar>
          {main}
        </SidebarProvider>
      ) : main}
      </NotificationsProvider>
      <Toaster />
    </RuntimeContext.Provider>
  </TooltipProvider>,
);
