import type {
  AntigravityAccount, ClaudeAccount,
  CodexAccount,
  ProviderLoginStatus,
  ProviderUsage,
  ProviderUsageAccount,
  ProvidersUsage,
  UsageProviderId,
  UsageWindow,
} from "./runtime/types.ts";
import { ACP_RELEASED } from "./runtime/types.ts";

export type ProviderTabId = "claude" | "codex" | "opencode" | "antigravity" | "acp";
export const PROVIDER_TABS: readonly ProviderTabId[] = ["claude", "codex", "opencode", "antigravity", ...(ACP_RELEASED ? ["acp" as const] : [])];

export const USAGE_PROVIDERS: readonly UsageProviderId[] = ["claude", "codex", "antigravity"];

export const USAGE_ERROR_TEXT = "Could not load usage";

const SETTING_ID_TO_TAB: Record<string, ProviderTabId> = {
  "accounts-claude": "claude",
  "accounts-add-claude": "claude",
  "accounts-fallback": "claude",
  "accounts-swapback": "claude",
  "accounts-codex": "codex",
  "accounts-add-codex": "codex",
  "accounts-opencode": "opencode",
  "accounts-antigravity-google": "antigravity",
  "accounts-add-antigravity": "antigravity",
  "accounts-acp": "acp",
  "accounts-acp-custom": "acp",
};

export function providerTabForSettingId(settingId: string | null | undefined): ProviderTabId | null {
  if (!settingId) return null;
  const tab = SETTING_ID_TO_TAB[settingId] ?? null;
  return tab && PROVIDER_TABS.includes(tab) ? tab : null;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function formatUsagePercent(value: number): string {
  return `${Math.round(clampPercent(value))}%`;
}

export type UsageTone = "normal" | "warning" | "critical";

export function usageTone(percent: number): UsageTone {
  const clamped = clampPercent(percent);
  if (clamped >= 90) return "critical";
  if (clamped >= 70) return "warning";
  return "normal";
}

/** The window that will block the user first: highest used %, ties broken by soonest reset. */
export function mostConstrainingWindow(windows: readonly UsageWindow[]): UsageWindow | null {
  const planWindows = windows.filter((w) => w.id !== "extra_usage");
  const resetMs = (w: UsageWindow) => {
    if (!w.resetsAt) return Infinity;
    const ms = new Date(w.resetsAt).getTime();
    return Number.isFinite(ms) ? ms : Infinity;
  };
  return planWindows.reduce<UsageWindow | null>((top, w) => {
    if (!top || w.usedPercent > top.usedPercent) return w;
    return w.usedPercent === top.usedPercent && resetMs(w) < resetMs(top) ? w : top;
  }, null);
}

/** Tiny tag for compact meters: "5h" for session windows, "w" (or "w·opus") for weekly ones. */
export function windowTag(w: UsageWindow): string {
  if (w.id === "extra_usage") return "extra";
  const hours = /(\d+)h/.exec(w.label);
  if (/weekly/i.test(w.label) || /seven_day|secondary/.test(w.id)) {
    const model = /weekly\s*\S\s*(\w+)/i.exec(w.label)?.[1] ?? /seven_day_(\w+)/.exec(w.id)?.[1];
    return model ? "w·" + model.toLowerCase() : "w";
  }
  return hours ? hours[1] + "h" : w.label;
}

/** Compact duration: "45m", "1h 20m", "3d". */
export function formatCompactDuration(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return null;
  const ms = target - nowMs;
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  if (days > 0) return days + "d";
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? hours + "h " + (minutes % 60) + "m" : minutes + "m";
}

/** "2h 10m", or "3d 4h" for longer spans. */
export function formatRemainingDuration(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return null;
  const ms = target - nowMs;
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatResetTime(window: UsageWindow, nowMs = Date.now()): string | null {
  const left = formatRemainingDuration(window.resetsAt, nowMs);
  if (!left || !window.resetsAt) return null;
  const at = new Date(window.resetsAt);
  if (!Number.isFinite(at.getTime())) return null;
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const longSpan = at.getTime() - nowMs > 86_400_000;
  const when = longSpan ? `${at.toLocaleDateString([], { weekday: "short" })} ${time}` : time;
  return `Resets in ${left} (${when})`;
}

export function isUsageStale(fetchedAt: string | null, nowMs = Date.now()): boolean {
  if (!fetchedAt) return false;
  const ts = new Date(fetchedAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts > 5 * 60_000;
}

/**
 * The footer's Codex reading for the login an agent really uses. /v1/providers/usage only reports the primary login, so when the
 * selected agent runs on another Codex account (switched per agent in Agents > provider switch) its own row replaces it.
 */
/**
 * The Codex login the footer meter should follow: the focused agent's when it runs on Codex; otherwise the login most of the
 * running Codex agents (of the open project, when there is one) use, so an unfocused canvas does not fall back to the primary
 * login after the agents moved off it. Null = the primary login.
 */
export function codexAccountInUse(
  sessions: readonly { id: string; provider: string; state?: string; projectId?: string | null; codexAccountId?: string | null }[],
  focusedId: string | null | undefined,
  projectId: string | null | undefined,
): string | null {
  const focused = focusedId ? sessions.find((s) => s.id === focusedId) : undefined;
  if (focused?.provider === "codex") return focused.codexAccountId ?? "primary";
  const running = sessions.filter((s) => s.provider === "codex" && s.state === "running");
  const scoped = projectId && running.some((s) => s.projectId === projectId) ? running.filter((s) => s.projectId === projectId) : running;
  const counts = new Map<string, number>();
  for (const s of scoped) counts.set(s.codexAccountId ?? "primary", (counts.get(s.codexAccountId ?? "primary") ?? 0) + 1);
  let best: string | null = null;
  for (const [id, n] of counts) if (best === null || n > counts.get(best)!) best = id;
  return best;
}

export function codexUsageForAccount(usage: ProvidersUsage, rows: readonly ProviderUsageAccount[] | null | undefined, accountId: string | null | undefined): ProviderUsage | null {
  const primary = usage.codex ?? null;
  if (!accountId || accountId === "primary" || !rows) return primary;
  const row = rows.find((r) => r.provider === "codex" && r.id === accountId);
  if (!row) return primary;
  return { connected: row.state === "connected", plan: row.plan, windows: row.windows, fetchedAt: row.fetchedAt, error: row.error ?? null, accountLabel: row.label };
}

export function groupUsageAccountsByProvider(
  rows: readonly ProviderUsageAccount[],
): Record<UsageProviderId, ProviderUsageAccount[]> {
  const grouped: Record<UsageProviderId, ProviderUsageAccount[]> = {
    claude: [],
    codex: [],
    antigravity: [],
  };
  for (const row of rows) {
    if (row.provider === "claude" || row.provider === "codex" || row.provider === "antigravity") {
      grouped[row.provider].push(row);
    }
  }
  return grouped;
}

export interface MergedProviderAccount {
  provider: UsageProviderId;
  id: string;
  label: string;
  plan: string | null;
  active: boolean;
  state: "connected" | "disconnected";
  windows: UsageWindow[];
  fetchedAt: string | null;
  error: string | null;
  canSetActive: boolean;
  canRename: boolean;
  canRemove: boolean;
}

function rowError(
  state: "connected" | "disconnected",
  usageRow: ProviderUsageAccount | undefined,
  usageLoadFailed: boolean,
  usageUnsupported: boolean,
): string | null {
  if (state === "disconnected") return "Sign in again";
  if (usageRow?.error) return USAGE_ERROR_TEXT;
  if (usageLoadFailed && !usageUnsupported && !usageRow) return USAGE_ERROR_TEXT;
  return null;
}

export function reorderItems<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function orderCodexAccountIds(
  accounts: readonly Pick<CodexAccount, "id">[],
  step?: { slots?: readonly string[]; excluded?: readonly string[] } | null,
): string[] {
  const allIds = accounts.map((a) => a.id);
  if (!step) return allIds;
  const known = new Set(allIds);
  const excluded = new Set(step.excluded ?? []);
  const listed = (step.slots ?? []).filter((id, i, arr) => known.has(id) && arr.indexOf(id) === i);
  const listedSet = new Set(listed);
  const unexcludedRest = allIds.filter((id) => !listedSet.has(id) && !excluded.has(id));
  const excludedRest = allIds.filter((id) => !listedSet.has(id) && excluded.has(id));
  return [...listed, ...unexcludedRest, ...excludedRest];
}

export interface MergeProviderAccountsInput {
  provider: UsageProviderId;
  usageRows: readonly ProviderUsageAccount[];
  claudeAccounts?: readonly ClaudeAccount[] | null;
  codexAccounts?: readonly CodexAccount[] | null;
  codexFallbackStep?: { slots?: readonly string[]; excluded?: readonly string[] } | null;
  /** Null or empty on a runtime that knows one Google account only. */
  antigravityAccounts?: readonly AntigravityAccount[] | null;
  antigravityStatus?: ProviderLoginStatus | null;
  antigravityOauthConnected?: boolean;
  usageLoadFailed?: boolean;
  usageUnsupported?: boolean;
}

export function mergeProviderAccounts({
  provider,
  usageRows,
  claudeAccounts,
  codexAccounts,
  codexFallbackStep,
  antigravityAccounts,
  antigravityStatus,
  antigravityOauthConnected = false,
  usageLoadFailed = false,
  usageUnsupported = false,
}: MergeProviderAccountsInput): MergedProviderAccount[] {
  const grouped = groupUsageAccountsByProvider(usageRows);
  const usageForProvider = grouped[provider];
  const byId = new Map(usageForProvider.map((row) => [row.id, row]));

  if (provider === "claude") {
    if (claudeAccounts !== undefined && claudeAccounts !== null) {
      return claudeAccounts.map((acc) => {
        const usage = byId.get(acc.slot);
        return {
          provider: "claude",
          id: acc.slot,
          label: acc.label,
          plan: usage?.plan ?? acc.plan,
          active: acc.active,
          state: acc.status,
          windows: usage?.windows ?? [],
          fetchedAt: usage?.fetchedAt ?? null,
          error: rowError(acc.status, usage, usageLoadFailed, usageUnsupported),
          canSetActive: !acc.active && acc.status === "connected",
          canRename: true,
          canRemove: true,
        };
      });
    }
    return usageForProvider.map((usage) => ({
      provider: "claude",
      id: usage.id,
      label: usage.label,
      plan: usage.plan,
      active: usage.active,
      state: usage.state,
      windows: usage.windows,
      fetchedAt: usage.fetchedAt,
      error: rowError(usage.state, usage, usageLoadFailed, usageUnsupported),
      canSetActive: !usage.active && usage.state === "connected",
      canRename: true,
      canRemove: true,
    }));
  }

  if (provider === "codex") {
    if (codexAccounts !== undefined && codexAccounts !== null) {
      const order = orderCodexAccountIds(codexAccounts, codexFallbackStep);
      const accountById = new Map(codexAccounts.map((acc) => [acc.id, acc]));
      return order
        .map((id) => accountById.get(id))
        .filter((acc): acc is CodexAccount => Boolean(acc))
        .map((acc) => {
          const usage = byId.get(acc.id);
          return {
            provider: "codex",
            id: acc.id,
            label: acc.label,
            plan: usage?.plan ?? acc.plan,
            active: usage?.active ?? acc.id === "primary",
            state: acc.state,
            windows: usage?.windows ?? [],
            fetchedAt: usage?.fetchedAt ?? null,
            error: rowError(acc.state, usage, usageLoadFailed, usageUnsupported),
            canSetActive: false,
            canRename: false,
            canRemove: codexAccounts.length <= 1,
          };
        });
    }
    const order = orderCodexAccountIds(usageForProvider, codexFallbackStep);
    return order
      .map((id) => byId.get(id))
      .filter((usage): usage is ProviderUsageAccount => Boolean(usage))
      .map((usage) => ({
        provider: "codex",
        id: usage.id,
        label: usage.label,
        plan: usage.plan,
        active: usage.active,
        state: usage.state,
        windows: usage.windows,
        fetchedAt: usage.fetchedAt,
        error: rowError(usage.state, usage, usageLoadFailed, usageUnsupported),
        canSetActive: false,
        canRename: false,
        canRemove: usageForProvider.length <= 1,
      }));
  }

  // antigravity
  if (antigravityAccounts?.length) {
    // Google tells the usage of the login in use only.
    const inUse = usageForProvider.find((row) => row.active) ?? usageForProvider[0];
    return antigravityAccounts.map((acc) => {
      const usage = acc.active ? inUse : undefined;
      return {
        provider: "antigravity",
        id: acc.id,
        label: acc.label,
        plan: usage?.plan ?? null,
        active: acc.active,
        state: acc.state,
        windows: usage?.windows ?? [],
        fetchedAt: usage?.fetchedAt ?? null,
        error: acc.active ? rowError(acc.state, usage, usageLoadFailed, usageUnsupported) : null,
        canSetActive: !acc.active && acc.state === "connected",
        canRename: true,
        canRemove: true,
      };
    });
  }
  if (usageForProvider.length > 0) {
    return usageForProvider.map((usage) => ({
      provider: "antigravity",
      id: usage.id,
      label: usage.label,
      plan: usage.plan,
      active: usage.active,
      state: usage.state,
      windows: usage.windows,
      fetchedAt: usage.fetchedAt,
      error: rowError(usage.state, usage, usageLoadFailed, usageUnsupported),
      canSetActive: false,
      canRename: false,
      canRemove: usageForProvider.length <= 1,
    }));
  }

  if (antigravityStatus?.connected || antigravityOauthConnected) {
    return [
      {
        provider: "antigravity",
        id: "google",
        label: antigravityStatus?.detail?.trim() || "Google account",
        plan: antigravityStatus?.plan ?? null,
        active: true,
        state: "connected",
        windows: [],
        fetchedAt: null,
        error: usageLoadFailed && !usageUnsupported ? USAGE_ERROR_TEXT : null,
        canSetActive: false,
        canRename: false,
        canRemove: true,
      },
    ];
  }

  return [];
}
