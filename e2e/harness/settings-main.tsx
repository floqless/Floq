// Test harness: full SettingsDialog with a stub client. ?section=browser|accounts|agents|permissions   ?admin=1&latest=1.0.2 the runtime 1.0.1 with an update   ?bots=1 a bot with two chats, and an agent without a bot
import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { PermissionsView, permissionsClient, useSettingsNav } from "./settings-nav";
import { Toaster } from "@/components/ui/sonner";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { putBot } from "@/lib/bots-store";
import SettingsDialog from "@/components/settings/settings-dialog";

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
const w = window as unknown as { __calls: Array<{ name: string; args: unknown }>; __runtime?: string };
w.__calls = [];
let settings: Record<string, unknown> = { claudeAutoApprove: true, codexAutoApprove: true, gitName: null, gitEmail: null, github: null, agentBrowser: true, agentBrowserEgress: "server" };
let compaction: Record<string, unknown> = { installed: false, enabled: false, hasKey: false, compactAtPercent: 60, keepThreshold: 0.5, preserveRecentMessages: 6, minReductionRatio: 0.25 };
const client = {
  ...permissionsClient,
  settings: async () => settings,
  updateSettings: async (u: object) => { w.__calls.push({ name: "updateSettings", args: u }); settings = { ...settings, ...u }; return settings; },
  myRole: async () => (q.has("admin") ? "admin" : "member"),
  checkUpdates: async () => ({ checkedAt: "2026-12-26T12:00:00Z", activeSessions: 0, applying: null, items: [{ target: "runtime", current: w.__runtime ?? "1.0.1", latest: q.get("latest") ?? "1.0.2", updateAvailable: (w.__runtime ?? "1.0.1") !== (q.get("latest") ?? "1.0.2") }] }),
  applyUpdate: async (target: string) => { w.__calls.push({ name: "applyUpdate", args: target }); throw new Error("without access to the Docker socket"); },
  providersStatus: async () => ({ claude: { connected: true, plan: "max" }, codex: { connected: true } }),
  claudeAccounts: async () => [{ slot: "primary", label: "Primary", plan: "max", active: true, status: "connected" }],
  browserStatus: async () => ({ state: "running", agents: 1, tabs: 2, profile: "~/.floq/browser/profile" }),
  browserData: async () => ({ domains: [], bookmarks: 0 }),
  fallbackAction: async () => ({ applied: true }),
  compaction: async () => compaction,
  setCompaction: async ({ key, ...u }: { key?: string | null }) => { w.__calls.push({ name: "setCompaction", args: { ...u, ...(key ? { key: true } : {}) } }); compaction = { ...compaction, ...u, ...(key !== undefined ? { hasKey: !!key } : {}) }; return compaction; },
  acpAgents: async () => [],
  agUiTokens: async () => [],
  baseUrl: "http://127.0.0.1:8787",
};

const chat = (id: string, title: string, botId: string | null) => ({ id, title, botId, provider: "claude", state: "running", projectId: "p1", createdAt: "2026-12-26T12:00:00Z" });
const sessions = q.has("bots") ? [chat("c1", "oi", "nova"), chat("c2", "Second chat", "nova"), chat("a1", "Solo agent", null)] : [];
if (q.has("bots")) putBot({ id: "nova", name: "Nova", job: "Helps with anything", avatarSeed: "face:1", provider: "claude", projectId: null } as never);
const info = { server: { capabilities: ["bots", "ag-ui-bots"] } };

function App() {
  const nav = useSettingsNav({ open: true, section: q.get("section") ?? "account" });
  return (
    <RuntimeContext.Provider value={{ client, sessions, projects: q.has("bots") ? [{ id: "p1", name: "My project" }] : [], ...(q.has("bots") ? { info } : q.get("section") === "compaction" ? { info: { server: { capabilities: ["compaction"] } } } : {}), ...nav } as never}>
      <TooltipProvider><PermissionsView view={nav.view} /><SettingsDialog /><Toaster /></TooltipProvider>
    </RuntimeContext.Provider>
  );
}
ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
