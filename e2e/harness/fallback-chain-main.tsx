// Test harness: both usage-limit fallback chains with a stub client. ?off=opencode (not set up), ?old=1 (runtime without chains), ?theme=dark
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { InlineUsageFallbackRows } from "@/components/settings/usage-fallback-group";
import { SettingsGroup } from "@/components/settings/ui";
import type { CodexAccount, SettingsPatch, UserSettings } from "@/lib/runtime/types";

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
const off = (q.get("off") ?? "").split(",");
const w = window as unknown as { __calls: Array<{ name: string; args: unknown }> };
w.__calls = [];

const account = (id: string, label: string): CodexAccount => ({ id, label, state: "connected", plan: "Plus", detail: null, expiresAt: null });
const codexAccounts = [account("primary", "Primary account"), account("11111111-1111-1111-1111-111111111111", "Work account")];
const provider = (id: string, extra: object = {}) => ({ id, available: true, models: [], ...extra });
const info = {
  server: { providers: ["claude", "codex", "opencode", "antigravity"] },
  providers: [
    provider("claude", { models: [{ id: "default", label: "Default" }, { id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }] }),
    provider("codex", { models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-5.5"].map((id) => ({ id, label: id })) }),
    provider("opencode", { apiKeyConfigured: !off.includes("opencode"), models: [{ id: "openrouter-model", label: "OpenRouter model" }] }),
    provider("antigravity", { apiKeyConfigured: !off.includes("antigravity"), models: [{ id: "gemini-pro", label: "Gemini Pro" }] }),
  ],
};
const client = {
  claudeAccounts: async () => [{ slot: "primary" }, { slot: "acct_b0b0b0b0" }],
  providersStatus: async () => ({ claude: { connected: !off.includes("claude") }, codex: { connected: !off.includes("codex") }, antigravity: { connected: false } }),
};
const oldRuntime = {
  enabled: true, swapBack: true, codexAccounts: { enabled: true, slots: [] },
  steps: [{ kind: "model", enabled: true, ladder: ["opus", "sonnet"] }, { kind: "account", enabled: true, slots: [] }, { kind: "codex", enabled: false, model: "auto" }],
};

function App() {
  const [settings, setSettings] = useState({ usageFallback: q.get("old") ? oldRuntime : undefined } as unknown as UserSettings);
  const patch = async (update: SettingsPatch & Partial<UserSettings>) => { w.__calls.push({ name: "patch", args: update }); setSettings((s) => ({ ...s, ...update } as UserSettings)); };
  return (
    <div className="flex flex-col gap-6 bg-background p-4 text-foreground" style={{ maxWidth: 640 }}>
      <SettingsGroup title="Usage limits"><InlineUsageFallbackRows settings={settings} patch={patch} codexAccounts={codexAccounts} /></SettingsGroup>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <RuntimeContext.Provider value={{ client, info, sessions: [], openSettings: (s?: string) => { w.__calls.push({ name: "openSettings", args: s }); } } as never}>
    <TooltipProvider><App /></TooltipProvider>
  </RuntimeContext.Provider>,
);
