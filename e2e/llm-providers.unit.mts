// Run: node --experimental-strip-types --test e2e/llm-providers.unit.mts
import { ACP_RELEASED } from "../src/lib/runtime/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
    PROVIDER_TABS,
    USAGE_ERROR_TEXT,
    USAGE_PROVIDERS,
    clampPercent,
    formatCompactDuration,
    formatRemainingDuration,
    formatResetTime,
    formatUsagePercent,
    groupUsageAccountsByProvider,
    isUsageStale,
    mergeProviderAccounts,
    mostConstrainingWindow,
    orderCodexAccountIds,
    providerTabForSettingId,
    reorderItems,
    usageTone,
    windowTag,
} from "../src/lib/provider-usage.ts";
import type {
    ClaudeAccount,
    CodexAccount,
    ProviderUsageAccount,
    UsageWindow,
} from "../src/lib/runtime/types.ts";

test("USAGE_PROVIDERS includes claude, codex, and antigravity", () => {
    assert.deepEqual([...USAGE_PROVIDERS], ["claude", "codex", "antigravity"]);
    assert.deepEqual([...PROVIDER_TABS], ["claude", "codex", "opencode", "antigravity", ...(ACP_RELEASED ? ["acp"] : [])]);
});

test("providerTabForSettingId maps every provider settingId to its tab", () => {
    assert.equal(providerTabForSettingId("accounts-claude"), "claude");
    assert.equal(providerTabForSettingId("accounts-add-claude"), "claude");
    assert.equal(providerTabForSettingId("accounts-fallback"), "claude");
    assert.equal(providerTabForSettingId("accounts-swapback"), "claude");
    assert.equal(providerTabForSettingId("accounts-codex"), "codex");
    assert.equal(providerTabForSettingId("accounts-add-codex"), "codex");
    assert.equal(providerTabForSettingId("accounts-opencode"), "opencode");
    assert.equal(providerTabForSettingId("accounts-antigravity-google"), "antigravity");
    assert.equal(providerTabForSettingId("accounts-acp"), ACP_RELEASED ? "acp" : null);
    assert.equal(providerTabForSettingId("accounts-acp-custom"), ACP_RELEASED ? "acp" : null);
    assert.equal(providerTabForSettingId("browser-agent"), null);
    assert.equal(providerTabForSettingId(null), null);
});

test("clampPercent, formatUsagePercent, and usageTone handle bounds and thresholds", () => {
    assert.equal(clampPercent(-5), 0);
    assert.equal(clampPercent(42.6), 42.6);
    assert.equal(clampPercent(120), 100);
    assert.equal(clampPercent(Number.NaN), 0);
    assert.equal(clampPercent(Infinity), 0);

    assert.equal(formatUsagePercent(71.5), "72%");
    assert.equal(formatUsagePercent(-10), "0%");
    assert.equal(formatUsagePercent(105), "100%");

    assert.equal(usageTone(0), "normal");
    assert.equal(usageTone(69.9), "normal");
    assert.equal(usageTone(70), "warning");
    assert.equal(usageTone(89.9), "warning");
    assert.equal(usageTone(90), "critical");
    assert.equal(usageTone(100), "critical");
});

test("formatCompactDuration, formatRemainingDuration, and formatResetTime format durations cleanly", () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const inMinutes = (m: number) => new Date(now + m * 60_000).toISOString();

    assert.equal(formatCompactDuration(null, now), null);
    assert.equal(formatCompactDuration("not-a-date", now), null);
    assert.equal(formatCompactDuration(inMinutes(-5), now), "now");
    assert.equal(formatCompactDuration(inMinutes(45), now), "45m");
    assert.equal(formatCompactDuration(inMinutes(80), now), "1h 20m");
    assert.equal(formatCompactDuration(inMinutes(3 * 1440), now), "3d");

    assert.equal(formatRemainingDuration(null, now), null);
    assert.equal(formatRemainingDuration("invalid", now), null);
    assert.equal(formatRemainingDuration(inMinutes(0), now), "now");
    assert.equal(formatRemainingDuration(inMinutes(25), now), "25m");
    assert.equal(formatRemainingDuration(inMinutes(130), now), "2h 10m");
    assert.equal(formatRemainingDuration(inMinutes(3 * 1440 + 240), now), "3d 4h");

    assert.equal(formatResetTime({ id: "w", label: "Weekly", usedPercent: 50, resetsAt: null }, now), null);
    assert.equal(formatResetTime({ id: "w", label: "Weekly", usedPercent: 50, resetsAt: "bad" }, now), null);
    const shortReset = formatResetTime({ id: "5h", label: "5h", usedPercent: 50, resetsAt: inMinutes(95) }, now);
    assert.ok(shortReset?.startsWith("Resets in 1h 35m ("));
    const longReset = formatResetTime({ id: "7d", label: "Weekly", usedPercent: 50, resetsAt: inMinutes(2 * 1440 + 60) }, now);
    assert.ok(longReset?.startsWith("Resets in 2d 1h ("));
});

test("isUsageStale flags timestamps older than 5 minutes", () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    assert.equal(isUsageStale(null, now), false);
    assert.equal(isUsageStale("invalid", now), false);
    assert.equal(isUsageStale(new Date(now - 4 * 60_000).toISOString(), now), false);
    assert.equal(isUsageStale(new Date(now - 5 * 60_000).toISOString(), now), false);
    assert.equal(isUsageStale(new Date(now - 5 * 60_000 - 1).toISOString(), now), true);
});

test("mostConstrainingWindow ignores extra_usage and breaks ties by soonest reset", () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const iso = (m: number) => new Date(now + m * 60_000).toISOString();
    const windows: UsageWindow[] = [
        { id: "extra_usage", label: "Extra usage", usedPercent: 99, resetsAt: null },
        { id: "seven_day", label: "Weekly", usedPercent: 80, resetsAt: iso(1440) },
        { id: "five_hour", label: "Current session (5h)", usedPercent: 80, resetsAt: iso(60) },
        { id: "seven_day_opus", label: "Weekly · Opus", usedPercent: 40, resetsAt: iso(1440) },
    ];
    assert.equal(mostConstrainingWindow(windows)?.id, "five_hour");
    assert.equal(mostConstrainingWindow([{ id: "extra_usage", label: "Extra usage", usedPercent: 99, resetsAt: null }]), null);

    assert.equal(windowTag(windows[0]!), "extra");
    assert.equal(windowTag(windows[1]!), "w");
    assert.equal(windowTag(windows[2]!), "5h");
    assert.equal(windowTag(windows[3]!), "w·opus");
});

test("groupUsageAccountsByProvider groups claude, codex, and antigravity rows in order", () => {
    const rows: ProviderUsageAccount[] = [
        { provider: "claude", id: "primary", label: "Primary", plan: "Max", active: true, state: "connected", windows: [], fetchedAt: null },
        { provider: "codex", id: "primary", label: "Work", plan: "Plus", active: true, state: "connected", windows: [], fetchedAt: null },
        { provider: "antigravity", id: "google-1", label: "alice@example.com", plan: "AI Pro", active: true, state: "connected", windows: [], fetchedAt: null },
        { provider: "claude", id: "acct_2", label: "Reserve", plan: "Pro", active: false, state: "connected", windows: [], fetchedAt: null },
    ];
    const grouped = groupUsageAccountsByProvider(rows);
    assert.deepEqual(grouped.claude.map((r) => r.id), ["primary", "acct_2"]);
    assert.deepEqual(grouped.codex.map((r) => r.id), ["primary"]);
    assert.deepEqual(grouped.antigravity.map((r) => r.id), ["google-1"]);
});

test("mergeProviderAccounts merges Claude accounts with usage rows and surfaces per-row errors", () => {
    const claudeAccounts: ClaudeAccount[] = [
        { slot: "primary", label: "Primary", plan: "max", active: true, status: "connected" },
        { slot: "acct_2", label: "Reserve", plan: "pro", active: false, status: "connected" },
        { slot: "acct_3", label: "Expired", plan: "pro", active: false, status: "disconnected" },
    ];
    const usageRows: ProviderUsageAccount[] = [
        {
            provider: "claude",
            id: "primary",
            label: "Primary",
            plan: "Max 5x",
            active: true,
            state: "connected",
            windows: [{ id: "five_hour", label: "Current session (5h)", usedPercent: 42, resetsAt: null }],
            fetchedAt: "2026-12-16T11:59:00.000Z",
        },
        {
            provider: "claude",
            id: "acct_2",
            label: "Reserve",
            plan: "pro",
            active: false,
            state: "connected",
            windows: [],
            fetchedAt: null,
            error: "upstream 429",
        },
    ];

    const merged = mergeProviderAccounts({ provider: "claude", usageRows, claudeAccounts });
    assert.equal(merged.length, 3);
    assert.equal(merged[0]?.plan, "Max 5x");
    assert.equal(merged[0]?.windows.length, 1);
    assert.equal(merged[0]?.error, null);
    assert.equal(merged[0]?.canSetActive, false);
    assert.equal(merged[0]?.canRemove, true);

    assert.equal(merged[1]?.error, USAGE_ERROR_TEXT);
    assert.equal(merged[1]?.canSetActive, true);

    assert.equal(merged[2]?.state, "disconnected");
    assert.equal(merged[2]?.error, "Sign in again");
    assert.equal(merged[2]?.canSetActive, false);
});

test("mergeProviderAccounts marks missing rows with Could not load usage when endpoint fails, but not when unsupported", () => {
    const codexAccounts: CodexAccount[] = [
        { id: "primary", label: "me@example.com", state: "connected", plan: "Plus", expiresAt: null, detail: null },
        { id: "work", label: "work@example.com", state: "connected", plan: "Pro", expiresAt: null, detail: null },
    ];

    const failed = mergeProviderAccounts({
        provider: "codex",
        usageRows: [],
        codexAccounts,
        usageLoadFailed: true,
    });
    assert.equal(failed.length, 2);
    assert.equal(failed[0]?.active, true);
    assert.equal(failed[0]?.canRemove, false);
    assert.equal(failed[0]?.error, USAGE_ERROR_TEXT);
    assert.equal(failed[1]?.active, false);
    assert.equal(failed[1]?.error, USAGE_ERROR_TEXT);

    const unsupported = mergeProviderAccounts({
        provider: "codex",
        usageRows: [],
        codexAccounts: [codexAccounts[0]!],
        usageLoadFailed: true,
        usageUnsupported: true,
    });
    assert.equal(unsupported.length, 1);
    assert.equal(unsupported[0]?.canRemove, true);
    assert.equal(unsupported[0]?.error, null);
});

test("mergeProviderAccounts handles Antigravity usage rows and connected fallback", () => {
    const agyRows: ProviderUsageAccount[] = [
        {
            provider: "antigravity",
            id: "google-primary",
            label: "user@gmail.com",
            plan: "Google AI Pro",
            active: true,
            state: "connected",
            windows: [{ id: "daily", label: "Daily quota", usedPercent: 18, resetsAt: null }],
            fetchedAt: "2026-12-16T11:58:00.000Z",
        },
    ];
    const fromUsage = mergeProviderAccounts({ provider: "antigravity", usageRows: agyRows });
    assert.equal(fromUsage.length, 1);
    assert.equal(fromUsage[0]?.label, "user@gmail.com");
    assert.equal(fromUsage[0]?.windows[0]?.usedPercent, 18);

    const synthesized = mergeProviderAccounts({
        provider: "antigravity",
        usageRows: [],
        antigravityStatus: { connected: true, plan: "Pro", detail: "gemini@gmail.com" },
    });
    assert.equal(synthesized.length, 1);
    assert.equal(synthesized[0]?.label, "gemini@gmail.com");
    assert.equal(synthesized[0]?.plan, "Pro");
    assert.equal(synthesized[0]?.active, true);
    assert.equal(synthesized[0]?.error, null);
});

test("reorderItems moves elements cleanly and ignores out-of-range moves", () => {
    assert.deepEqual(reorderItems(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
    assert.deepEqual(reorderItems(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
    assert.deepEqual(reorderItems(["a", "b", "c"], 1, 1), ["a", "b", "c"]);
    assert.deepEqual(reorderItems(["a", "b", "c"], -1, 1), ["a", "b", "c"]);
    assert.deepEqual(reorderItems(["a", "b", "c"], 0, 5), ["a", "b", "c"]);
});

test("orderCodexAccountIds and mergeProviderAccounts apply fallback slot order without dropping new accounts", () => {
    const codexAccounts: CodexAccount[] = [
        { id: "primary", label: "me@example.com", state: "connected", plan: "Plus", expiresAt: null, detail: null },
        { id: "acct-2", label: "work@example.com", state: "connected", plan: "Pro", expiresAt: null, detail: null },
        { id: "acct-3", label: "backup@example.com", state: "connected", plan: "Plus", expiresAt: null, detail: null },
    ];

    assert.deepEqual(
        orderCodexAccountIds(codexAccounts, { slots: ["acct-3", "missing-id", "primary"], excluded: ["acct-2"] }),
        ["acct-3", "primary", "acct-2"],
    );

    const merged = mergeProviderAccounts({
        provider: "codex",
        usageRows: [],
        codexAccounts,
        codexFallbackStep: { slots: ["acct-2", "primary"] },
    });
    assert.deepEqual(merged.map((a) => a.id), ["acct-2", "primary", "acct-3"]);
    assert.equal(merged[0]?.active, false);
    assert.equal(merged[1]?.active, true);
});

test("mergeProviderAccounts lists every Google account; only the one in use has usage", () => {
    const merged = mergeProviderAccounts({ provider: "antigravity", usageRows: [], antigravityAccounts: [
        { id: "a", label: "First", active: true, state: "connected" }, { id: "b", label: "Second", active: false, state: "connected" }, { id: "c", label: "Out", active: false, state: "disconnected" },
    ] });
    assert.deepEqual(merged.map((m) => [m.id, m.active, m.canSetActive]), [["a", true, false], ["b", false, true], ["c", false, false]]);
});
