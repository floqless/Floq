import type { SessionSummary } from "@/lib/runtime/types";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const s = (id: string, title: string, provider: "claude" | "codex", state: string, projectId: string, role: string | null = null) =>
    ({ id, title, provider, state, projectId, role, cwd: "/p", cols: 80, rows: 24, createdAt: ago(60), startedAt: ago(60), endedAt: null, exitCode: null, signal: null, pid: 1, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null }) as unknown as SessionSummary;

const days = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
const tok = [[3.1, 2.0, .4, 0], [4.2, 2.6, .3, 0], [1.2, .8, .1, 0], [.9, .4, 0, 0], [5.0, 3.1, .6, 0], [5.6, 3.9, .4, 0], [5.2, 3.4, .5, 0]];

/** Concept data for the Home ops dashboard (design review only). */
export const opsFixture = {
    totals: { tokens: 48_200_000, tokensDelta: 12, cost: 312.4, costDelta: 18, cacheHit: 0.87, cacheSaved: 1940, active: 14, agents: 31, subagents: 6, waiting: 3, waitingDetail: "2 decisions · 1 approval", headroom: 22, headroomDetail: "Codex weekly · resets Fri" },
    series: days.map((day, i) => ({ day, tokens: { claude: tok[i][0] * 1e6, codex: tok[i][1] * 1e6, opencode: tok[i][2] * 1e6, antigravity: 0 }, cost: { claude: tok[i][0] * 6.1, codex: tok[i][1] * 3.2, opencode: 0, antigravity: 0 } as Record<string, number> })) as { day: string; tokens: Record<string, number>; cost: Record<string, number> }[],
    windows: [
        { provider: "claude", note: "", rows: [{ label: "Max · personal", used: 41, window: "5h" }, { label: "Max · weekly", used: 63, window: "wk" }] },
        { provider: "codex", note: "Switched 2× today", rows: [{ label: "Pro · main", used: 78, window: "wk" }, { label: "Plus · backup", used: 24, window: "wk" }] },
        { provider: "antigravity", note: "", rows: [{ label: "Gemini 3 Pro", used: 35, window: "5h" }, { label: "Claude models", used: 12, window: "5h" }] },
    ],
    topAgents: [
        { session: s("3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11", "Orchestrator", "claude", "running", "p1", "orchestrator"), project: "Floq", stateText: "Running", stateClass: "text-emerald-700 dark:text-emerald-400", tokens: 9_800_000, cost: 64.1, turns: 412 },
        { session: s("a91e5c22-12f0-4b7b-8f3a-6d0c4e9b7a02", "Inbox search: agents and contacts", "codex", "sleeping", "p1"), project: "Floq", stateText: "Sleeping", stateClass: "text-muted-foreground", tokens: 6_100_000, cost: 21.4, turns: 188 },
        { session: s("c0de0000-0000-4000-8000-00000000f00d", "Release v1.0.81", "claude", "failed", "p1"), project: "Floq", stateText: "Failed", stateClass: "text-destructive", tokens: 4_400_000, cost: 30.2, turns: 96 },
        { session: s("b7a1f0e2-3c4d-4e5f-8a9b-0c1d2e3f4a5b", "Add rate limiting to the public API", "codex", "running", "p2"), project: "api-gateway", stateText: "Running", stateClass: "text-emerald-700 dark:text-emerald-400", tokens: 3_900_000, cost: 14.8, turns: 140 },
        { session: s("d4e5f6a7-b8c9-4d0e-8f1a-2b3c4d5e6f70", "Redesign pricing page hero", "claude", "exited", "p3"), project: "Marketing site", stateText: "Exited", stateClass: "text-muted-foreground", tokens: 2_700_000, cost: 18.9, turns: 77 },
    ],
    ops: [
        { label: "Running · 11 sleeping", value: "14", tone: "" },
        { label: "Failed this week", value: "2", tone: "bad" },
        { label: "Median answer time", value: "4m", tone: "" },
        { label: "Tool calls · 2.1% errors", value: "1,284", tone: "" },
    ],
    events: [
        { kind: "warn", text: "Codex reached the weekly limit and switched to the backup account", at: "14:02" },
        { kind: "bad", text: "Release v1.0.81 exited with an error", at: "11:40" },
        { kind: "ok", text: "Approval granted: deploy the runtime", at: "Yesterday" },
    ],
    models: [
        { provider: "claude", model: "claude-opus-5-5", tokens: 21_400_000, cost: 198, pct: 100 },
        { provider: "codex", model: "gpt-6-luna", tokens: 14_900_000, cost: 61, pct: 70 },
        { provider: "claude", model: "claude-sonnet-5-5", tokens: 7_800_000, cost: 38, pct: 36 },
        { provider: "opencode", model: "gemini-3-pro", tokens: 1_500_000, cost: 0, pct: 7 },
    ],
    projects: [
        { name: "Floq", tokens: 36_100_000, cost: 241, pct: 100 },
        { name: "api-gateway", tokens: 6_400_000, cost: 38, pct: 18 },
        { name: "Marketing site", tokens: 3_900_000, cost: 21, pct: 11 },
    ],
    tools: [
        { name: "Bash", calls: 512, err: 3.1, pct: 100 },
        { name: "Edit", calls: 301, err: 0.7, pct: 59 },
        { name: "Read", calls: 264, err: 0, pct: 52 },
        { name: "floq", calls: 121, err: 4.9, pct: 24 },
    ],
};
export type OpsFixture = typeof opsFixture;
