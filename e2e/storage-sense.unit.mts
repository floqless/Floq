// Run: node --experimental-strip-types --test e2e/storage-sense.unit.mts
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import {
  buildCategoryRows,
  analysisNeedsRefresh,
  compactStatusLine,
  topReclaimable,
  computeDiskSummary,
  computeVirtualRange,
  createThrottle,
  explainEntryReason,
  explainError,
  formatAbsoluteDate,
  formatBytes,
  formatDuration,
  formatLastRunLine,
  formatRelativeTime,
  fullViewStatusLine,
  partitionCategoryRows,
  rule,
  sortEntriesLargestFirst,
  type Entry,
  type StorageSenseState,
} from "../src/plugins/storage-sense/helpers.ts";
import { readCachedState, writeCachedState } from "../src/plugins/storage-sense/cache.ts";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const KB = 1024;

function makeState(overrides: Partial<StorageSenseState> = {}): StorageSenseState {
  return {
    mode: "clean",
    awake: true,
    freePercent: 20,
    disk: { totalBytes: 100 * GB, freeBytes: 20 * GB },
    lastRunAt: null,
    nextRunAt: null,
    report: null,
    analysis: null,
    usage: null,
    config: {
      worktreeDays: 30,
      branchDays: 30,
      scratchpadDays: 7,
      buildDays: 14,
      attachmentDays: 60,
      tmpDays: 3,
      historyDays: 60,
      checkpointDays: 30,
      cacheMaxMB: 2048,
      orphanDays: 14,
      siblingDays: 7,
      gradleDays: 30,
      idleCheckoutDays: 0,
      lowSpacePercent: 15,
    },
    folders: null,
    history: [],
    lastError: null,
    activity: null,
    lowSpace: false,
    ...overrides,
  };
}

test("formatBytes formats B, KB, MB, GB, TB cleanly", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(undefined), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1.5 * KB), "1.5 KB");
  assert.equal(formatBytes(25 * MB), "25 MB");
  assert.equal(formatBytes(2.4 * GB), "2.4 GB");
  assert.equal(formatBytes(12.4 * GB), "12 GB");
});

test("formatRelativeTime, formatDuration, and formatAbsoluteDate handle valid and invalid inputs", () => {
  const now = Date.parse("2026-12-15T12:00:00.000Z");
  assert.equal(formatRelativeTime(now - 20_000, now), "just now");
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5 min ago");
  assert.equal(formatRelativeTime(now - 3 * 3600_000, now), "3 h ago");
  assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), "2 d ago");

  assert.equal(formatDuration(400), "< 1 s");
  assert.equal(formatDuration(4200), "4.2 s");
  assert.equal(formatDuration(90_000), "1 min 30 s");
  assert.equal(formatDuration(null), "—");

  assert.equal(formatAbsoluteDate("not-a-date"), "—");
  assert.match(
    formatAbsoluteDate("2026-12-15T11:30:00.000Z", { locale: "en-US", timeZone: "UTC" }),
    /Dec 15/,
  );
});

test("analysis refresh waits until the cached report is 30 minutes old", () => {
  const now = Date.parse("2026-12-15T12:00:00.000Z");
  assert.equal(analysisNeedsRefresh(null, now), false);
  assert.equal(analysisNeedsRefresh({ at: new Date(now - 29 * 60_000).toISOString() }, now), false);
  assert.equal(analysisNeedsRefresh({ at: new Date(now - 30 * 60_000).toISOString() }, now), true);
  assert.equal(analysisNeedsRefresh({ at: "invalid" }, now), true);
});

test("the module cache retains state for a panel remount", () => {
  const pluginId = "storage-sense-cache-remount-test";
  const state = makeState({ analysis: { at: "2026-12-15T11:00:00.000Z", report: null as never } });
  writeCachedState(pluginId, state);
  assert.equal(readCachedState(pluginId), state);
});

test("rule formats day and MB thresholds in plain English", () => {
  const cfg = makeState().config;
  assert.equal(rule("worktree", cfg), "After 30 days");
  assert.equal(rule("pkgcache", cfg), "Over 2.0 GB");
  assert.equal(rule("idleCheckout", cfg), "Off");
});

test("computeDiskSummary computes used/free/total and threshold levels", () => {
  const ok = computeDiskSummary(makeState({ freePercent: 50, disk: { totalBytes: 200 * GB, freeBytes: 100 * GB } }));
  assert.deepEqual(ok, {
    totalBytes: 200 * GB,
    freeBytes: 100 * GB,
    usedBytes: 100 * GB,
    usedPercent: 50,
    freePercent: 50,
    level: "ok",
  });

  const warn = computeDiskSummary(makeState({ freePercent: 16, disk: { totalBytes: 100 * GB, freeBytes: 16 * GB } }));
  assert.equal(warn?.level, "warning");

  const crit = computeDiskSummary(
    makeState({ freePercent: 8, disk: { totalBytes: 100 * GB, freeBytes: 8 * GB }, lowSpace: true }),
  );
  assert.equal(crit?.level, "critical");
});

test("sortEntriesLargestFirst sorts largest bytes first and unknown sizes last", () => {
  const entries: Entry[] = [
    { category: "build", label: "small", action: "would-remove", reason: "eligible", detail: "", bytes: 10 * MB },
    { category: "build", label: "unknown", action: "kept", reason: "agent_live", detail: "" },
    { category: "build", label: "huge", action: "would-remove", reason: "eligible", detail: "", bytes: 3 * GB },
  ];
  const sorted = sortEntriesLargestFirst(entries);
  assert.deepEqual(
    sorted.map((e) => e.label),
    ["huge", "small", "unknown"],
  );
});

test("buildCategoryRows keeps idleCheckout preview-only when off by default and sorts largest first", () => {
  const state = makeState({
    analysis: {
      at: "2026-12-15T11:50:00.000Z",
      report: {
        at: "2026-12-15T11:50:00.000Z",
        dryRun: true,
        trigger: "manual",
        durationMs: 1200,
        partial: false,
        freedBytes: 0,
        counts: { removed: 3, kept: 1, failed: 0, attention: 1 },
        byCategory: {
          idleCheckout: { category: "idleCheckout", count: 2, bytes: 5 * GB, truncated: true },
          build: { category: "build", count: 1, bytes: 2 * GB },
        },
        entries: [
          { category: "idleCheckout", label: "workspace/a/node_modules", action: "would-remove", reason: "eligible", detail: "Dependencies or build output in an idle checkout", bytes: 4 * GB },
          { category: "idleCheckout", label: "workspace/b/target", action: "would-remove", reason: "eligible", detail: "Dependencies or build output in an idle checkout", bytes: 1 * GB },
          { category: "build", label: "workspace/c/target", action: "would-remove", reason: "eligible", detail: "Build output", bytes: 2 * GB },
          { category: "worktree", label: ".floq/worktrees/123", action: "kept", reason: "unsaved_work", detail: "Has unsaved work: 2 uncommitted file(s)", attention: true },
        ],
      },
    },
  });

  const rows = buildCategoryRows(state);
  assert.equal(rows[0].key, "idleCheckout");
  assert.equal(rows[0].autoCleanEnabled, false);
  assert.equal(rows[0].previewOnly, true);
  assert.equal(rows[0].canCleanNow, false);
  assert.equal(rows[0].truncated, true);
  assert.deepEqual(
    rows[0].entries.map((e) => e.bytes),
    [4 * GB, 1 * GB],
  );

  assert.equal(rows[1].key, "build");
  assert.equal(rows[1].autoCleanEnabled, true);
  assert.equal(rows[1].previewOnly, false);
  assert.equal(rows[1].canCleanNow, true);

  const worktreeRow = rows.find((r) => r.key === "worktree")!;
  assert.equal(worktreeRow.keptCount, 1);
  assert.equal(worktreeRow.attentionCount, 1);
});

test("explainEntryReason formats kept items with 'Kept because' in plain English", () => {
  assert.equal(
    explainEntryReason({
      category: "worktree",
      label: ".floq/worktrees/a",
      action: "kept",
      reason: "unsaved_work",
      detail: "Has unsaved work: 3 uncommitted file(s)",
      attention: true,
    }),
    "Kept because it has unsaved work: 3 uncommitted file(s)",
  );
  assert.equal(
    explainEntryReason({
      category: "gradle",
      label: ".gradle/caches/8.7",
      action: "kept",
      reason: "newest_kept",
      detail: "",
    }),
    "Kept because the newest generation is always preserved",
  );
  assert.match(
    explainError("Storage Sense stopped after 150 s without finishing (a git command or the filesystem is not responding)").summary,
    /timed out/i,
  );
});

test("computeVirtualRange slices large lists cleanly", () => {
  assert.deepEqual(
    computeVirtualRange({ totalCount: 0, scrollTop: 0, viewportHeight: 270, rowHeight: 54 }),
    { start: 0, end: 0, offsetTop: 0, totalHeight: 0 },
  );

  const mid = computeVirtualRange({
    totalCount: 500,
    scrollTop: 54 * 100,
    viewportHeight: 270,
    rowHeight: 54,
    overscan: 3,
  });
  assert.equal(mid.start, 97);
  assert.equal(mid.end, 108);
  assert.equal(mid.offsetTop, 97 * 54);
  assert.equal(mid.totalHeight, 500 * 54);
});

test("createThrottle coalesces bursts to ~4 updates/sec (250ms)", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: number[] = [];
  const fn = createThrottle((n: number) => calls.push(n), 250);

  try {
    fn(1); // leading edge
    mock.timers.tick(40);
    fn(2);
    mock.timers.tick(40);
    fn(3);
    mock.timers.tick(40);
    fn(4);
    assert.deepEqual(calls, [1]);

    mock.timers.tick(130); // 250ms elapsed since leading call
    assert.deepEqual(calls, [1, 4]);

    fn.cancel();
  } finally {
    mock.timers.reset();
  }
});

test("topReclaimable keeps the largest three and counts the rest", () => {
  const row = (key: string, b: number) => ({ key, reclaimableBytes: b }) as never;
  const r = topReclaimable([row("a", 5), row("b", 0), row("c", 50), row("d", 20), row("e", 9)], 3);
  assert.deepEqual(r.top.map((x: { key: string }) => x.key), ["c", "d", "e"]);
  assert.equal(r.more, 1);
  assert.deepEqual(topReclaimable([row("z", 0)]), { top: [], more: 0 });
});

test("compactStatusLine gives one sentence per state", () => {
  const base = { awake: true, lowSpace: false, lowSpaceUnfixable: false, hasAnalysis: false, selectedBytes: 0, previewOnlyBytes: 0 };
  assert.equal(compactStatusLine(base), "Analyze to see what can be freed.");
  assert.equal(compactStatusLine({ ...base, hasAnalysis: true }), "Nothing to clean right now.");
  assert.equal(compactStatusLine({ ...base, lowSpace: true, selectedBytes: 2 * GB }), "Low on space. 2.0 GB can be freed.");
  assert.match(compactStatusLine({ ...base, lowSpace: true, lowSpaceUnfixable: true }), /nothing of yours/);
  assert.match(compactStatusLine({ ...base, awake: false }), /asleep/);
});

test("partitionCategoryRows keeps all rows active before analysis and splits empty ones after analysis", () => {
  const mk = (key: string, reclaimableCount: number, reclaimableBytes: number, entriesCount = 0) =>
    ({
      key,
      reclaimableCount,
      reclaimableBytes,
      entries: Array.from({ length: entriesCount }, (_, i) => ({ label: `item-${i}` })),
    }) as never;

  const sample = [
    mk("build", 2, 3 * GB, 2),
    mk("orphan", 0, 0, 1),
    mk("tmp", 0, 0, 0),
    mk("gradle", 0, 0, 0),
  ];

  const beforeScan = partitionCategoryRows(sample, false);
  assert.equal(beforeScan.active.length, 4);
  assert.equal(beforeScan.empty.length, 0);

  const afterScan = partitionCategoryRows(sample, true);
  assert.deepEqual(
    afterScan.active.map((r: { key: string }) => r.key),
    ["build", "orphan"],
  );
  assert.deepEqual(
    afterScan.empty.map((r: { key: string }) => r.key),
    ["tmp", "gradle"],
  );
});

test("fullViewStatusLine prioritizes error, asleep, unfixable, lowSpace, and reclaimable states", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const base = {
    awake: true,
    lowSpace: false,
    lowSpaceUnfixable: false,
    hasAnalysis: false,
    selectedBytes: 0,
    selectedCategories: 0,
    previewOnlyBytes: 0,
    lastError: null,
    now,
  };

  assert.equal(fullViewStatusLine(base).tone, "muted");
  assert.match(fullViewStatusLine(base).text, /Run Analyze/);

  const ready = fullViewStatusLine({ ...base, hasAnalysis: true, selectedBytes: 3 * GB, selectedCategories: 2 });
  assert.equal(ready.tone, "normal");
  assert.equal(ready.text, "3.0 GB ready to clean across 2 categories.");

  const low = fullViewStatusLine({ ...base, lowSpace: true, hasAnalysis: true, selectedBytes: 3 * GB, selectedCategories: 2 });
  assert.equal(low.tone, "critical");
  assert.match(low.text, /Disk space is low — 3\.0 GB can be freed/);

  const unfixable = fullViewStatusLine({ ...base, lowSpace: true, lowSpaceUnfixable: true });
  assert.equal(unfixable.tone, "critical");
  assert.match(unfixable.text, /protected folders/);

  const err = fullViewStatusLine({
    ...base,
    lowSpace: true,
    lastError: { at: "2026-12-16T11:50:00.000Z", trigger: "schedule", message: "timed out" },
  });
  assert.equal(err.tone, "error");
  assert.equal(err.isError, true);
  assert.match(err.text, /Daily run failed \(10 min ago\)/);
});

test("formatLastRunLine handles partial reports, history fallback, and errors without duplicating", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const partial = makeState({
    report: {
      at: "2026-12-16T11:04:00.000Z",
      dryRun: false,
      trigger: "schedule",
      durationMs: 5000,
      partial: true,
      freedBytes: 1 * GB,
      counts: { removed: 2, kept: 1, failed: 0, attention: 0 },
      entries: [],
    },
  });
  assert.equal(formatLastRunLine(partial, now), "Last run 56 min ago (partial)");

  const errored = makeState({
    lastError: { at: "2026-12-16T11:46:00.000Z", trigger: "schedule", message: "timeout" },
    history: [
      {
        at: "2026-12-16T11:46:00.000Z",
        trigger: "schedule",
        dryRun: false,
        status: "error",
        durationMs: 150000,
        scanned: 0,
        removed: 0,
        failed: 0,
        freedBytes: 0,
        freeBefore: 19.8,
        freeAfter: null,
        error: "timeout",
      },
    ],
  });
  assert.equal(formatLastRunLine(errored, now), null);
});
