import assert from "node:assert/strict";
import test from "node:test";
import { buildProviderUsageAccounts, parseAntigravityUsage } from "../src/providerUsageAccounts.ts";

const window = { id: "five_hour", label: "Current session (5h)", usedPercent: 42, resetsAt: "2026-12-16T05:00:00.000Z" };

test("usage account rows include every Claude and Codex account and isolate row failures", async () => {
  const rows = await buildProviderUsageAccounts({
    listClaude: async () => [
      { slot: "primary", label: "Claude A", plan: "Pro", active: true, status: "connected" },
      { slot: "acct_deadbeef", label: "Claude B", plan: "Max", active: false, status: "connected" },
    ],
    listCodex: async () => [
      { id: "primary", label: "Codex A", plan: "Plus", state: "connected" },
      { id: "secondary", label: "Codex B", plan: null, state: "connected" },
    ],
    getClaudeUsage: async (slot) => {
      if (slot === "acct_deadbeef") throw new Error("temporary failure");
      return { windows: [window], fetchedAt: "2026-12-16T04:00:00.000Z" };
    },
    getCodexUsage: async (id) => ({ connected: true, plan: id === "primary" ? "Plus" : "Team", windows: [window], fetchedAt: "2026-12-16T04:00:00.000Z" }),
  });

  assert.deepEqual(rows.map(({ provider, id, active }) => [provider, id, active]), [
    ["claude", "primary", true], ["claude", "acct_deadbeef", false],
    ["codex", "primary", true], ["codex", "secondary", false],
  ]);
  assert.deepEqual(rows[0]?.windows, [window]);
  assert.equal(rows[1]?.error, "Could not load usage");
  assert.deepEqual(rows[1]?.windows, []);
  assert.equal(rows[2]?.plan, "Plus");
  assert.equal(rows[3]?.plan, "Team");
});

test("Antigravity usage is present only when linked and maps measured quota/reset values", async () => {
  const quota = { connected: true, plan: null, fetchedAt: "2026-12-16T04:00:00.000Z", windows: [{ id: "gemini-weekly", label: "Gemini Models · Weekly", usedPercent: 37.5, resetsAt: "2026-12-19T00:00:00.000Z" }] };
  const base = {
    listClaude: async () => [], listCodex: async () => [],
    getClaudeUsage: async () => null, getCodexUsage: async () => null,
  };
  assert.deepEqual(await buildProviderUsageAccounts({ ...base, antigravity: { isLinked: async () => false, getUsage: async () => quota } }), []);
  assert.deepEqual(await buildProviderUsageAccounts({ ...base, antigravity: { isLinked: async () => true, getUsage: async () => quota } }), [
    { provider: "antigravity", id: "default", label: "Antigravity", plan: null, active: true, state: "connected", windows: quota.windows, fetchedAt: quota.fetchedAt },
  ]);
});

test("provider list failures do not fail the whole usage account response", async () => {
  const rows = await buildProviderUsageAccounts({
    listClaude: async () => { throw new Error("db unavailable"); },
    listCodex: async () => [{ id: "primary", label: "Codex", plan: null, state: "connected" }],
    getClaudeUsage: async () => null,
    getCodexUsage: async () => null,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.provider, "codex");
  assert.equal(rows[0]?.error, "Could not load usage");
});

test("Antigravity JSON keeps backend percentages and reset times without inventing missing values", () => {
  const usage = parseAntigravityUsage(JSON.stringify({ groups: [{ name: "Gemini Models", buckets: [
    { id: "gemini-weekly", remaining_fraction: 0.625, reset_time: "2026-12-19T00:00:00Z" },
    { id: "gemini-5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
    { id: "unknown", reset_time: "2026-12-19T00:00:00Z" },
  ] }] }), "2026-12-16T04:00:00.000Z");
  assert.deepEqual(usage, { fetchedAt: "2026-12-16T04:00:00.000Z", windows: [
    { id: "antigravity:gemini-weekly", label: "Gemini Models · gemini-weekly", usedPercent: 37.5, resetsAt: "2026-12-19T00:00:00.000Z" },
    { id: "antigravity:gemini-5h", label: "Gemini Models · gemini-5h", usedPercent: 0, resetsAt: null },
  ] });
  assert.deepEqual(parseAntigravityUsage(JSON.stringify({ quota: { "claude-weekly": { remaining_fraction: 0.2, reset_time: "2026-12-20T00:00:00Z" } } }), "stamp").windows, [
    { id: "antigravity:claude-weekly", label: "claude-weekly", usedPercent: 80, resetsAt: "2026-12-20T00:00:00.000Z" },
  ]);
});

test("Antigravity CLI JSON envelope maps command.data quota groups", () => {
  const usage = parseAntigravityUsage(JSON.stringify({
    conversation_id: "",
    status: "SUCCESS",
    response: "Gemini Models\\tWeekly Limit Remaining\\t69%",
    command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [
      { id: "gemini-weekly", name: "Weekly Limit Remaining", remaining_fraction: 0.69, reset_time: "2026-12-22T00:10:13Z" },
      { id: "gemini-5h", name: "Five Hour Limit Remaining", remaining_fraction: 1, reset_time: "2026-12-17T18:54:02Z" },
    ] }] } },
  }), "2026-12-17T12:00:00.000Z");
  assert.deepEqual(usage.windows.map(({ id, label, usedPercent }) => ({ id, label, usedPercent })), [
    { id: "antigravity:gemini-weekly", label: "Gemini Models · gemini-weekly", usedPercent: 31 },
    { id: "antigravity:gemini-5h", label: "Gemini Models · gemini-5h", usedPercent: 0 },
  ]);
});
