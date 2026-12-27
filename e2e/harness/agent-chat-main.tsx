// Harness: the Inbox agent conversation (AgentChat) with fake runtime data: messages, notification, answered / pending decisions, pending / expired approvals.
//   ?theme=dark   ?cli=claude|codex|antigravity|opencode adds what that CLI recorded (e2e/harness/agent-transcript-fixture.ts)   &state=working|idle|waiting-for-input
//   ?fresh=1 one message, not answered yet   &send=slow|fail how the next message goes
import React from "react";
import ReactDOM from "react-dom/client";
import "./font-shim";
import { RuntimeContext } from "@/lib/runtime/store";
import { RuntimeError } from "@/lib/runtime/client";
import { AskDialogHost } from "@/components/ui/ask-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AgentChat } from "@/components/inbox/agent-chat";
import { upsertApproval } from "@/lib/approvals";
import { replaceDecisions } from "@/lib/attention";
import { TRANSCRIPT_PROMPT, transcriptFixture } from "./agent-transcript-fixture";

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
await import("@/index.css");

const SID = "3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11";
const session = { id: SID, title: "Infra builder", provider: "claude", role: "implementer", state: "running", cwd: "/w", createdAt: 0, model: "m", projectId: "p1" };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const LONG = "Create Supabase project 'lembretim' in org Hub (uwvoddplaewdlrwdlvmj), region sa-east-1, with a vault-generated DB password stored as LEMBRETIM_DB_PASSWORD";
const ref = { id: SID, name: "Infra builder", provider: "claude", projectId: "p1", projectName: "Lembretim" } as const;
const mkApproval = (id: string, action: string, ms: number) => ({ id, requester: ref, target: ref, action, detail: "Runs once with the vault secret SUPABASE_ACCESS_TOKEN. The project cannot be renamed afterwards.", irreversible: false, createdAt: ago(3), expiresAt: new Date(Date.now() + ms).toISOString(), remainingMs: ms, timeoutMs: 600_000 });
upsertApproval(mkApproval("ap-pending", LONG, 540_000) as never);
const decision = (id: string, status: "pending" | "answered", answers?: unknown) => ({
  id, source: "cli", sessionId: SID, projectId: "p1", sessionName: "Infra builder", provider: "claude", status, createdAt: ago(40), expiresAt: ago(-60), answerMode: "direction",
  questions: [{ id: "q1", header: "Region", question: id === "dec-open" ? "Which region should the new database run in? Pick the one closest to your users, or add a direction." : "Which database region?", multiSelect: false, allowText: id === "dec-open",
    options: [{ id: "sa", label: "sa-east-1 (São Paulo)", description: "Lowest latency for Brazil" }, { id: "us", label: "us-east-1 (Virginia)", description: "Cheapest and the default for most tools" }] }],
  ...(answers ? { response: { answers } } : {}),
});
replaceDecisions([decision("dec-open", "pending")] as never);

const msg = (id: string, kind: string, body: string, min: number, direction: "user" | "agent" | null, extra: Record<string, unknown> = {}) => ({ id, kind, eventKind: null, body, status: null, direction, createdAt: ago(min), data: null, ...extra });
const messages = [
  msg("m1", "message", "Starting the Lembretim backend: schema first, then auth.", 60 * 26, "agent"),
  msg("m2", "message", "Sounds good. Keep the secrets in the vault.", 60 * 25, "user"),
  msg("n0", "notification", "Build finished: **api** passed 142 tests in 38s.", 60 * 24, "agent", { eventKind: "notification" }),
  msg("m3", "message", "Schema is ready. I am about to create the database and need three things from you.", 120, "agent"),
  msg("m4", "message", "https://supabase.com/dashboard/project/uwvoddplaewdlrwdlvmj/settings/database-connection-string-with-a-very-long-unbroken-token-1234567890", 118, "agent"),
  msg("m5", "message", "Use São Paulo and go ahead.", 100, "user"),
  msg("decision:dec-done", "decision", "Which database region?", 98, "agent", { status: "answered" }),
  msg("approval:ap-expired", "approval", "Delete the staging database 'lembretim-staging' and all its backups", 70, "agent", { status: "expired" }),
  msg("approval:ap-denied", "approval", "Push the migration to the production branch", 62, "agent", { status: "denied" }),
  msg("approval:ap-pending", "approval", LONG, 3, "agent", { status: "pending" }),
  msg("decision:dec-open", "decision", "Which region should the new database run in?", 2, "agent", { status: "pending" }),
  msg("m6", "progress", "Waiting on both answers before I touch the project.", 1, "agent", { status: "blocked" }),
];
const item = (kind: "decision" | "approval", refId: string, title: string, pending: boolean, min: number) => ({ id: (kind === "decision" ? "d:" : "a:") + refId, refId, kind, title, body: null, createdAt: ago(min), read: true, pending, sessionId: SID, sessionTitle: "Infra builder", projectId: "p1", level: null, category: null });
const items = [
  item("decision", "dec-done", "Which database region?", false, 98), item("decision", "dec-open", "Which region should the new database run in?", true, 2),
  item("approval", "ap-expired", "Delete the staging database 'lembretim-staging' and all its backups", true, 70),
  item("approval", "ap-denied", "Push the migration to the production branch", false, 62), item("approval", "ap-pending", LONG, true, 3),
];
const cli = q.get("cli") as "claude" | null;
if (cli) session.provider = cli;
const client = {
  inbox: async () => items,
  decisions: async () => [decision("dec-open", "pending")],
  agentInboxMessages: async () => ({ provider: "claude", messages }),
  resolveDecision: async () => undefined,
  ...(cli ? { inbox: async () => [], decisions: async () => [], agentInboxMessages: async () => ({ provider: cli, messages: [msg("m-sent", "message", TRANSCRIPT_PROMPT, 9, "user")] }), agentTranscript: async (_id: string, query: { depth?: number }) => transcriptFixture(cli, (q.get("state") ?? "working") as never, query.depth ?? 1) } : {}),
} as never;
const runtime = { client, user: { id: "u1" }, sessions: [session], projects: [{ id: "p1", name: "lembretim", displayName: "Lembretim" }], navigate: () => undefined } as unknown as React.ContextType<typeof RuntimeContext>;
// the answered decision keeps its answer on the stored row
if (!cli) (client as unknown as { decisions: () => Promise<unknown[]> }).decisions = async () => [decision("dec-open", "pending"), decision("dec-done", "answered", [{ questionId: "q1", optionIds: ["sa"], text: "" }])];

if (q.has("fresh")) {
  const stored = [msg("m-first", "message", "oi", 0, "user")];
  Object.assign(window, { stored });
  Object.assign(client as object, {
    inbox: async () => [], decisions: async () => [], agentInboxMessages: async () => ({ provider: "claude", messages: [...stored] }),
    agentTranscript: async () => ({ state: "none", status: "idle", stamp: null, entries: [], cut: false }),
    sendInput: async () => { await new Promise((done) => setTimeout(done, 500)); if (q.get("send") === "fail") throw new Error("The agent is gone"); },
    recordAgentInboxMessage: async (_id: string, body: string) => { stored.push(msg("m-next", "message", body, 0, "user")); return { message: { id: "m-next", createdAt: ago(0) } }; },
  });
}

// ?switch=1 offers other models and providers; &busy=1 the runtime says once that the agent is working.   ?asleep=1 the agent sleeps; it wakes at the second try.
const calls: unknown[] = [];
Object.assign(window, { calls });
if (q.has("switch")) {
  let busy = q.has("busy");
  Object.assign(session, { model: "opus" });
  Object.assign(runtime as object, { upsertSession: (s: unknown) => calls.push(["session", s]), refresh: async () => undefined, openSettings: (id: string) => calls.push(["settings", id]),
    info: { server: { providers: ["claude", "codex", "opencode"], capabilities: ["session-provider-switch", "session-provider-switch-force", ...(q.has("old") ? [] : ["session-model-switch"])] },
      providers: [{ id: "claude", available: true, models: [{ id: "default", label: "Default" }, { id: "opus", label: "Opus 5.6", description: "For hard work" }, { id: "haiku", label: "Haiku 5.5", description: "Fast" }] }, { id: "codex", available: true, models: [{ id: "gpt", label: "GPT" }] }, { id: "opencode", available: true, apiKeyConfigured: true, models: [{ id: "opencode/big-pickle", label: "Big Pickle" }] }] } });
  Object.assign(client as object, { providersStatus: async () => ({ claude: { connected: true }, codex: { connected: false } }), switchAgentProvider: async (_id: string, input: unknown) => {
    calls.push(["switch", input]);
    if (busy) { busy = false; throw new RuntimeError(409, "session_busy", "This agent is working."); }
    return { ...session, ...(input as object) };
  } });
}
if (q.has("asleep")) {
  session.state = "sleeping";
  let tries = 0;
  Object.assign(client as object, {
    resumeSession: async () => { calls.push("resume"); await new Promise((done) => setTimeout(done, 900)); if (q.has("refused")) throw new RuntimeError(409, "provider_not_connected", "Connect Claude first."); if (++tries === 1) throw new RuntimeError(503, "session_stopping", "The previous process is still stopping"); return { ...session, state: "running" }; },
    waitSessionReady: async () => { calls.push("ready"); }, sendInput: async (_id: string, data: string) => { calls.push(data); },
    recordAgentInboxMessage: async () => ({ message: { id: "m-woken", createdAt: ago(0) } }),
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <RuntimeContext.Provider value={runtime}>
      <main className="workspace-frame bg-background" style={{ position: "relative", height: "100vh" }}>
        <AgentChat sessionId={SID} />
      </main>
      <AskDialogHost />
      <Toaster />
    </RuntimeContext.Provider>
  </TooltipProvider>,
);
