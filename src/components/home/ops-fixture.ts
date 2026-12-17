import type { OpsStats } from "@/lib/runtime/types";

const now = Date.now();
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const tokenBuckets = [[3.1, 2.0, .4], [4.2, 2.6, .3], [1.2, .8, .1], [.9, .4, 0], [5.0, 3.1, .6], [5.6, 3.9, .4], [5.2, 3.4, .5]];
const session = (sessionId: string, title: string, provider: "claude" | "codex", projectId: string, totalTokens: number, estCostUsd: number, turns: number, state: OpsStats["topSessions"][number]["state"]): OpsStats["topSessions"][number] => ({ sessionId, title, provider, model: provider === "claude" ? "claude-opus" : "gpt-6-luna", projectId, state, totalTokens, estCostUsd, turns, toolCalls: turns * 3, lastActivityAt: ago(0) });

/** Design-review fixture only. The app dashboard fetches these values from the runtime. */
export const opsFixture: OpsStats = {
  range: "7d", from: ago(7), to: new Date(now).toISOString(), generatedAt: new Date(now).toISOString(), bucket: "day",
  totals: { inputTokens: 25_000_000, outputTokens: 18_000_000, cacheReadTokens: 5_200_000, cacheWriteTokens: 0, totalTokens: 48_200_000, estCostUsd: 312.4, cacheHitRate: .87, cacheSavingsUsd: 1940, turns: 913, toolCalls: 1284, toolErrors: 27, sessionsActive: 14 },
  previous: { totalTokens: 43_035_714, estCostUsd: 264.75, turns: 811 },
  series: tokenBuckets.map((values, i) => ({ t: ago(6 - i), byProvider: { claude: { tokens: values[0] * 1e6, costUsd: values[0] * 6.1 }, codex: { tokens: values[1] * 1e6, costUsd: values[1] * 3.2 }, opencode: { tokens: values[2] * 1e6, costUsd: 0 }, antigravity: { tokens: 0, costUsd: 0 } } })),
  byModel: [{ provider: "claude", model: "claude-opus", inputTokens: 11e6, outputTokens: 10.4e6, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 21.4e6, estCostUsd: 198, turns: 412 }, { provider: "codex", model: "gpt-6-luna", inputTokens: 8e6, outputTokens: 6.9e6, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 14.9e6, estCostUsd: 61, turns: 188 }, { provider: "claude", model: "claude-sonnet", inputTokens: 4e6, outputTokens: 3.8e6, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 7.8e6, estCostUsd: 38, turns: 188 }, { provider: "opencode", model: "gemini-3-pro", inputTokens: .9e6, outputTokens: .6e6, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1.5e6, estCostUsd: 0, turns: 53 }],
  byProject: [{ projectId: "p1", projectName: "Floq", totalTokens: 36.1e6, estCostUsd: 241, sessions: 18 }, { projectId: "p2", projectName: "api-gateway", totalTokens: 6.4e6, estCostUsd: 38, sessions: 8 }, { projectId: "p3", projectName: "Marketing site", totalTokens: 3.9e6, estCostUsd: 21, sessions: 5 }],
  topSessions: [session("3f2c1b9a-7d4e-4a10-9c55-0b1f6e2a8d11", "Orchestrator", "claude", "p1", 9.8e6, 64.1, 412, "running"), session("a91e5c22-12f0-4b7b-8f3a-6d0c4e9b7a02", "Add rate limiting to the public API", "codex", "p2", 6.1e6, 21.4, 188, "sleeping"), session("c0de0000-0000-4000-8000-00000000f00d", "Fix flaky login test", "claude", "p1", 4.4e6, 30.2, 96, "failed"), session("b7a1f0e2-3c4d-4e5f-8a9b-0c1d2e3f4a5b", "Design API", "codex", "p2", 3.9e6, 14.8, 140, "running"), session("d4e5f6a7-b8c9-4d0e-8f1a-2b3c4d5e6f70", "Redesign pricing page hero", "claude", "p3", 2.7e6, 18.9, 77, "exited")],
  tools: [{ name: "Bash", calls: 512, errors: 16 }, { name: "Edit", calls: 301, errors: 2 }, { name: "Read", calls: 264, errors: 0 }, { name: "floq", calls: 121, errors: 6 }],
  ops: { agents: { running: 14, sleeping: 11, starting: 1, failed: 2, total: 31 }, createdInRange: 8, failedInRange: 2, decisions: { pending: 2, answeredInRange: 12, medianAnswerSeconds: 240 }, approvals: { pending: 1, grantedInRange: 6, deniedInRange: 0, medianAnswerSeconds: 300 }, subagents: { awake: 6, total: 15 }, accountSwitches: 2 },
  coverage: { sessionsScanned: 31, sessionsWithoutUsage: 0, providersWithoutTokenData: ["antigravity"] },
};
