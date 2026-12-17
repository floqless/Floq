import { strict as assert } from "node:assert";
import { test } from "node:test";
import { deltaPercent, formatCompact, pickLowestHeadroom, shapeSeries, toOpsViewModel } from "../src/components/home/ops-model.ts";
import type { OpsStats } from "../src/lib/runtime/types.ts";

const stats: OpsStats = {
  range: "7d", from: "2026-12-10T00:00:00Z", to: "2026-12-17T00:00:00Z", generatedAt: "2026-12-17T00:00:00Z", bucket: "day",
  totals: { inputTokens: 10, outputTokens: 15, cacheReadTokens: 5, cacheWriteTokens: 0, totalTokens: 30, estCostUsd: 1.25, cacheHitRate: 0.5, cacheSavingsUsd: 0.2, turns: 3, toolCalls: 4, toolErrors: 1, sessionsActive: 2 },
  previous: { totalTokens: 20, estCostUsd: 2.5, turns: 0 },
  series: [{ t: "2026-12-16T00:00:00Z", byProvider: { claude: { tokens: 20, costUsd: 0.75 }, codex: { tokens: 10, costUsd: 0.5 } } }],
  byModel: [{ provider: "claude", model: "opus", inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 20, estCostUsd: 0.75, turns: 2 }],
  byProject: [{ projectId: "p1", projectName: "Floq", totalTokens: 30, estCostUsd: 1.25, sessions: 2 }],
  topSessions: [{ sessionId: "s1", title: "Agent", provider: "claude", model: "opus", projectId: "p1", state: "running", totalTokens: 20, estCostUsd: 0.75, turns: 2, toolCalls: 3, lastActivityAt: "2026-12-17T00:00:00Z" }],
  tools: [{ name: "Read", calls: 4, errors: 1 }],
  ops: { agents: { running: 1, sleeping: 1, starting: 0, failed: 0, total: 2 }, createdInRange: 1, failedInRange: 0, decisions: { pending: 2, answeredInRange: 1, medianAnswerSeconds: 120 }, approvals: { pending: 1, grantedInRange: 1, deniedInRange: 0, medianAnswerSeconds: null }, subagents: { awake: 1, total: 2 }, accountSwitches: null },
  coverage: { sessionsScanned: 3, sessionsWithoutUsage: 1, providersWithoutTokenData: ["antigravity"] },
};

test("deltaPercent handles positive, negative and missing baselines", () => {
  assert.equal(deltaPercent(30, 20), 50);
  assert.equal(deltaPercent(1, 0), null);
  assert.equal(deltaPercent(0, 0), 0);
});

test("formatCompact renders large token counts without fake precision", () => {
  assert.equal(formatCompact(1_250_000), "1.3M");
  assert.equal(formatCompact(920), "920");
});

test("headroom uses the least remaining provider usage and its reset", () => {
  assert.deepEqual(pickLowestHeadroom({ claude: { connected: true, windows: [{ id: "5h", label: "5h", usedPercent: 40, resetsAt: "2026-12-17T05:00:00Z" }] }, codex: { connected: true, windows: [{ id: "wk", label: "weekly", usedPercent: 75, resetsAt: null }] } }), { remaining: 25, detail: "Codex weekly" });
});

test("shapeSeries converts buckets to per-provider token and cost stacks", () => {
  assert.deepEqual(shapeSeries(stats.series, "cost", "day")[0], { day: "Dec 16", claude: 0.75, codex: 0.5, opencode: 0, antigravity: 0 });
});

test("toOpsViewModel only includes runtime stats and matched real sessions", () => {
  const view = toOpsViewModel(stats, [{ id: "s1", title: "Agent", provider: "claude", state: "running", projectId: "p1" } as never], [], "7d");
  assert.equal(view.totals.tokens, 30);
  assert.equal(view.totals.tokensDelta, 50);
  assert.equal(view.totals.costDelta, -50);
  assert.equal(view.topAgents[0]?.session.id, "s1");
  assert.deepEqual(view.coverageProviders, ["antigravity"]);
});
