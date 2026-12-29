// Test harness: Accounts section + Antigravity Google-login connect dialog with a stub client. ?connected=1 starts signed in.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { Toaster } from "@/components/ui/sonner";
import { RuntimeError } from "@/lib/runtime/client";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import NewAgentDialog from "@/components/agents/new-agent-dialog";
import AccountsSection from "@/components/settings/accounts-section";
import { useUsableProviders } from "@/components/agents/use-usable-providers";
import type { AntigravityAccount, CodexAccount, ProvidersStatus, UserSettings } from "@/lib/runtime/types";

const q = new URLSearchParams(location.search);
const w = window as unknown as {
  __calls: Array<{ name: string; args: unknown }>;
  __agyConnected: boolean;
  __agySubmitted?: boolean;
  __codexConnected: boolean;
  __codexAttempt: "pending" | "connected";
  __holdStatus: () => void;
  __releaseStatus: (() => void) | undefined;
  __reloadStatus: () => void;
};
w.__calls = [];
w.__agyConnected = q.get("connected") === "1";
w.__codexConnected = q.get("codex") === "1";
w.__codexAttempt = "pending";
let agyAccounts: AntigravityAccount[] = [{ id: "agy_00000001", label: "First Google", active: true, state: "connected" }];
let holdNextStatus = false;
let codexAccounts: CodexAccount[] = w.__codexConnected
  ? [{ id: "primary", label: "Primary account", state: "connected", plan: "Pro", detail: null, expiresAt: null }]
  : [];
w.__holdStatus = () => { holdNextStatus = true; };
const session = { id: "login-1", provider: "antigravity", state: "running", exitCode: null, startedAt: 1, seq: 0, title: "Antigravity login", cwd: "" };
const client = {
  providersStatus: async (): Promise<ProvidersStatus> => {
    const snapshot = { claude: { connected: false }, codex: { connected: w.__codexConnected }, antigravity: { connected: w.__agyConnected } };
    if (holdNextStatus) {
      holdNextStatus = false;
      await new Promise<void>((resolve) => { w.__releaseStatus = resolve; });
    }
    return snapshot;
  },
  providerLogin: async (id: string, options?: { addAccount?: boolean }) => {
    w.__calls.push({ name: "login", args: [id, options?.addAccount ?? false] });
    return { ...session, provider: id };
  },
  codexAccounts: async () => codexAccounts,
  providerLoginStatus: async (provider: string) => {
    if (provider === "antigravity") {
      if (!q.has("agy2") || !w.__agyConnected || !w.__agySubmitted) { if (!q.has("agy2")) throw new RuntimeError(404, "not_found", "No attempt endpoint"); return { state: "pending" }; }
      if (q.has("same")) return { state: "connected", accountId: agyAccounts[0]!.id, renewed: true, label: agyAccounts[0]!.label };
      agyAccounts = [...agyAccounts, { id: "agy_00000002", label: "Second Google", active: false, state: "connected" }];
      return { state: "connected", accountId: "agy_00000002", renewed: false, label: "Second Google" };
    }
    if (q.has("legacy")) throw new RuntimeError(404, "not_found", "No attempt endpoint");
    w.__calls.push({ name: "codexLoginStatus", args: session.id });
    if (w.__codexAttempt !== "connected") return { state: "pending" };
    const id = codexAccounts.length ? "secondary" : "primary";
    codexAccounts = [...codexAccounts, { id, label: id === "primary" ? "Primary account" : "Second account", state: "connected", plan: "Plus", detail: null, expiresAt: null }];
    w.__codexConnected = true;
    return { state: "connected", accountId: id };
  },
  antigravityAccounts: async () => { if (!q.has("agy2")) throw new RuntimeError(404, "not_found", "No accounts endpoint"); return agyAccounts; },
  activateAntigravityAccount: async (id: string) => { w.__calls.push({ name: "agyActivate", args: id }); return (agyAccounts = agyAccounts.map((a) => ({ ...a, active: a.id === id }))); },
  removeAntigravityAccount: async (id: string) => { w.__calls.push({ name: "agyRemove", args: id }); return (agyAccounts = agyAccounts.filter((a) => a.id !== id)); },
  agentRoles: async () => [],
  settings: async () => ({ autoApproveAcknowledged: true }),
  createSession: async (input: unknown) => {
    w.__calls.push({ name: "createSession", args: input });
    return { ...session, id: "created-agent", provider: "codex", projectId: "test-project" };
  },
  providerLogout: async (id: string) => { w.__calls.push({ name: "logout", args: id }); w.__agyConnected = false; },
  sendInput: async (id: string, data: string) => { w.__calls.push({ name: "input", args: [id, data] }); w.__agyConnected = true; w.__agySubmitted = true; },
  deleteSession: async (id: string) => { w.__calls.push({ name: "delete", args: id }); },
  streamUrl: () => "ws://agy.test/stream",
  claudeAccounts: async () => [],
  acpAgents: async () => [],
};
const info = {
  server: { providers: ["claude", "codex", "antigravity", ...(q.has("opencode") ? ["opencode"] : [])] },
  providers: [
    { id: "claude", available: true },
    { id: "codex", available: true },
    { id: "antigravity", available: true, needsApiKey: "GEMINI_API_KEY", apiKeyConfigured: q.has("agyKey"), oauthConnected: q.get("connected") === "1" },
    ...(q.has("opencode") ? [{ id: "opencode", available: true, apiKeyConfigured: q.get("opencode") === "missing" ? false : undefined }] : []),
  ],
};

function Usable() {
  const { usable, reload } = useUsableProviders();
  w.__reloadStatus = () => { void reload(); };
  return <div data-testid="usable">{usable.join(",")}</div>;
}

function App() {
  const [settings] = useState({ claudeAutoApprove: true, codexAutoApprove: true, gitName: null, gitEmail: null, github: null } as UserSettings);
  const [newAgentOpen, setNewAgentOpen] = useState(false);
  const project = { id: "test-project", name: "Test project", workspaces: [] };
  const value = {
    client, info, sessions: [], upsertSession: () => {}, newAgentOpen, setNewAgentOpen,
    projects: [project], projectsLoading: false, activeProjectId: project.id, activeWorkspaceId: null,
    refresh: async () => {}, openSession: () => {}, openSettings: () => {},
  } as never;
  return (
    <RuntimeContext.Provider value={value}>
    <div className="bg-background p-4 text-foreground" style={{ maxWidth: 720 }}>
      <AccountsSection settings={settings} onChange={() => {}} />
      <Usable />
      <button onClick={() => setNewAgentOpen(true)}>New test agent</button>
      <NewAgentDialog />
    </div>
    </RuntimeContext.Provider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider><App /><Toaster /></TooltipProvider>,
);
