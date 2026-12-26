import assert from "node:assert/strict";
import { test } from "node:test";
import { GROUPS, categoriesOf, defaultPicks, diskView, formatAgo, formatBytes, groupRows, historyText, keptForUser, lastCleanup, limitChoice, limitOptions, limitSettings, needsCheck, prettyPath, statusLine, type Entry, type HistoryItem, type Report, type StorageSenseState } from "../src/plugins/storage-sense/helpers.ts";
import { CATEGORIES, DEFAULT_CONFIG } from "../runtime/src/storageSense/plan.ts";

const e = (category: string, label: string, action: Entry["action"], bytes?: number, attention?: boolean): Entry => ({ category, label, action, reason: "x", detail: "", bytes, attention });
const report = (entries: Entry[], byCategory?: Report["byCategory"]): Report => ({ at: "2026-01-01T00:00:00Z", dryRun: true, trigger: "manual", partial: false, freedBytes: 0, byCategory, counts: { removed: 0, kept: 0, failed: 0, attention: 0 }, entries });
const run = (over: Partial<HistoryItem>): HistoryItem => ({ at: "2026-01-01T00:00:00Z", trigger: "schedule", dryRun: false, status: "ok", removed: 0, failed: 0, freedBytes: 0, ...over });
const group = (id: string) => GROUPS.find((g) => g.id === id)!;

test("every category of the engine is in exactly one group, and the recommended limits are the engine's", () => {
  assert.deepEqual(GROUPS.flatMap((g) => g.parts.map((p) => p.category)).sort(), [...CATEGORIES].sort());
  for (const g of GROUPS) {
    for (const p of g.parts) if (!g.offByDefault) assert.equal(p.recommended, DEFAULT_CONFIG[p.setting], p.setting); else assert.equal(DEFAULT_CONFIG[p.setting], 0, p.setting);
    assert.equal(limitChoice(g, DEFAULT_CONFIG), g.offByDefault ? "off" : "recommended", g.id);
  }
});

test("rows add up what can go, never what is kept, and use the summary when the list was cut short", () => {
  const rows = groupRows(report([e("worktree", "a", "would-remove", 5), e("branch", "b", "would-remove"), e("worktree", "c", "kept", 999), e("tmp", "t", "would-remove", 9), e("history", "h", "would-remove", 7)], { tmp: { count: 900, bytes: 5000, truncated: true } }));
  assert.deepEqual(rows.map((r) => [r.group.id, r.count, r.bytes]), [["temp", 900, 5000], ["conversations", 1, 7], ["work", 2, 5]]);
  assert.deepEqual(defaultPicks(rows), ["temp", "work"], "the user's own files are never ticked for them");
  assert.deepEqual(categoriesOf(["temp"]), ["tmp", "scratchpad"]);
  assert.deepEqual(groupRows(null), []);
  assert.deepEqual(keptForUser(report([e("tmp", "x", "kept", 1), e("worktree", "y", "kept", 1, true)])).map((x) => x.label), ["y"]);
});

test("limits: one value for a group, a mix, and off", () => {
  const work = group("work");
  assert.equal(limitChoice(work, limitSettings(work, 60)), 60);
  assert.equal(limitChoice(work, limitSettings(work, "off")), "off");
  assert.equal(limitChoice(work, limitSettings(work, "recommended")), "recommended");
  assert.equal(limitChoice(work, { worktreeDays: 1, siblingDays: 2, orphanDays: 3, branchDays: 4 }), "custom");
  assert.equal(limitOptions(group("packages")).includes(2048), false, "the recommended value is not listed twice");
});

test("the disk bar: the selection is part of what is used and never exceeds it", () => {
  assert.deepEqual(diskView({ disk: { totalBytes: 100, freeBytes: 20 } }, 30), { totalBytes: 100, freeBytes: 20, usedPercent: 80, pickedPercent: 30 });
  assert.equal(diskView({ disk: { totalBytes: 100, freeBytes: 90 } }, 30)!.pickedPercent, 10);
  assert.equal(diskView({ disk: null }, 1), null);
});

test("a check starts on opening only when it is missing or old, and never on a sleeping workspace", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const at = (min: number) => ({ at: new Date(now - min * 60_000).toISOString(), report: report([]) });
  assert.equal(needsCheck({ awake: true, activity: null, analysis: null }, now), true);
  assert.equal(needsCheck({ awake: true, activity: null, analysis: at(29) }, now), false);
  assert.equal(needsCheck({ awake: true, activity: null, analysis: at(30) }, now), true);
  assert.equal(needsCheck({ awake: false, activity: null, analysis: null }, now), false);
  assert.equal(needsCheck({ awake: true, activity: { kind: "scan", trigger: "manual", startedAt: now }, analysis: null }, now), false);
});

test("status, history and wording", () => {
  const state = { mode: "clean", awake: true, history: [], lastError: null, lowSpace: false, analysis: null } as unknown as StorageSenseState;
  assert.equal(statusLine(state, []).text, "Floq cleans up once a day.");
  assert.equal(statusLine({ ...state, lowSpace: true }, []).tone, "attention");
  assert.equal(statusLine({ ...state, lastError: { at: "2026-01-01T00:00:00Z", trigger: "schedule", message: "EACCES: x" } }, []).tone, "error");
  assert.equal(lastCleanup([run({ dryRun: true }), run({ status: "error" }), run({ freedBytes: 5 })])!.freedBytes, 5);
  assert.equal(historyText(run({ status: "partial", freedBytes: 1024 })), "Freed 1 KB, not finished");
  assert.equal(historyText(run({ removed: 1 })), "Removed 1 item");
  assert.equal(formatBytes(1023.9 * 1024 ** 2), "1 GB");
  assert.equal(formatBytes(1.5 * 1024 ** 3), "1.5 GB");
  assert.equal(formatAgo(0, 26 * 3600_000), "yesterday");
  assert.equal(prettyPath(".floq/tmp/a"), "/tmp/a");
  assert.equal(prettyPath(".floq/worktrees/aaaaaaaa-0000-4000-8000-000000000001/node_modules"), "~/.floq/worktrees/aaaaaaaa/node_modules");
  assert.equal(prettyPath("floq/aaaaaaaa-0000-4000-8000-000000000001"), "floq/aaaaaaaa");
});
