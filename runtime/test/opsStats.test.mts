import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cacheSavingsOfTurn, costOfTurn, parseClaudeUsage, parseCodexUsage, type UsageTurn } from "../src/opsStats.js";

const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf8");

test("Claude streamed assistant records are deduplicated by message and request", () => {
  const turns = parseClaudeUsage(fixture("ops-claude.jsonl"));
  assert.equal(turns.length, 2);
  assert.deepEqual([turns[0]?.inputTokens, turns[0]?.outputTokens, turns[0]?.cacheWriteTokens, turns[0]?.cacheReadTokens], [100, 20, 10, 50]);
  assert.equal(turns[0]?.toolCalls, 1);
  assert.equal(turns[1]?.toolErrors, 1);
});

test("Codex cumulative token counts are converted to nonnegative deltas", () => {
  const turns = parseCodexUsage(fixture("ops-codex.jsonl"));
  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((turn) => [turn.inputTokens, turn.outputTokens, turn.cacheReadTokens]), [[100, 20, 40], [25, 10, 10]]);
});

test("bucket math and API equivalent price estimate include cache savings", () => {
  const turn: UsageTurn = { at: "2026-12-17T10:00:00.000Z", model: "claude-sonnet-4-5", inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 100_000, cacheWriteTokens: 0, toolCalls: 0, toolErrors: 0 };
  assert.equal(costOfTurn(turn), 3.03);
  assert.equal(cacheSavingsOfTurn(turn), 0.27);
  const buckets = new Map<string, number>();
  for (const item of [turn, { ...turn, at: "2026-12-17T11:00:00.000Z", inputTokens: 2 }]) {
    const key = new Date(Math.floor(Date.parse(item.at) / 3_600_000) * 3_600_000).toISOString();
    buckets.set(key, (buckets.get(key) ?? 0) + item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheWriteTokens);
  }
  assert.deepEqual([...buckets.values()], [1_100_000, 100_002]);
});

test("previous window is the same duration immediately before the requested window", () => {
  const now = Date.parse("2026-12-17T12:00:00.000Z"), duration = 24 * 60 * 60 * 1000;
  const previousStart = now - 2 * duration, currentStart = now - duration;
  const stamps = [now - duration - 1, currentStart, now - 2 * duration, now - 3 * duration];
  assert.deepEqual(stamps.filter((at) => at >= previousStart && at < currentStart), [now - duration - 1, now - 2 * duration]);
});
