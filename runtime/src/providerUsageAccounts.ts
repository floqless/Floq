import type { AccountInfo } from "./claudeAccounts.js";
import type { CodexAccountSummary } from "./credentials.js";
import type { ProviderUsage, UsageWindow } from "./usage.js";

/** Stable row contract for GET /v1/providers/usage/accounts: one provider login per row, per-login windows and fetch time. */
export interface ProviderUsageAccountRow {
  provider: "claude" | "codex" | "antigravity";
  id: string;
  label: string;
  plan: string | null;
  active: boolean;
  state: "connected" | "disconnected";
  windows: UsageWindow[];
  fetchedAt: string | null;
  error?: string | null;
}

export interface AntigravityQuota {
  windows: UsageWindow[];
  fetchedAt: string;
  error?: string;
}

export interface ProviderUsageAccountDeps {
  listClaude: () => Promise<AccountInfo[]>;
  listCodex: () => Promise<CodexAccountSummary[]>;
  getClaudeUsage: (slot: string) => Promise<{ windows: UsageWindow[] | null; fetchedAt: string | null }>;
  getCodexUsage: (id: string) => Promise<ProviderUsage | null>;
  antigravity?: { isLinked: () => Promise<boolean>; getUsage: () => Promise<AntigravityQuota> };
}

/**
 * Build rows independently so a provider, account, or quota read failure never removes other accounts.
 * Disconnected linked accounts remain visible with an empty window list.
 */
export async function buildProviderUsageAccounts(deps: ProviderUsageAccountDeps): Promise<ProviderUsageAccountRow[]> {
  const [claude, codex, antigravityLinked] = await Promise.all([
    deps.listClaude().catch(() => []),
    deps.listCodex().catch(() => []),
    deps.antigravity ? deps.antigravity.isLinked().catch(() => false) : Promise.resolve(false),
  ]);
  const jobs: Array<() => Promise<ProviderUsageAccountRow>> = [
    ...claude.map((account) => async (): Promise<ProviderUsageAccountRow> => {
      if (account.status !== "connected") return { provider: "claude", id: account.slot, label: account.label, plan: account.plan, active: account.active, state: "disconnected", windows: [], fetchedAt: null, error: "Sign in again in Settings" };
      try {
        const result = await deps.getClaudeUsage(account.slot);
        return { provider: "claude", id: account.slot, label: account.label, plan: account.plan, active: account.active, state: "connected", windows: result.windows ?? [], fetchedAt: result.fetchedAt, ...(result.windows ? {} : { error: "Could not load usage" }) };
      } catch {
        return { provider: "claude", id: account.slot, label: account.label, plan: account.plan, active: account.active, state: "connected", windows: [], fetchedAt: null, error: "Could not load usage" };
      }
    }),
    ...codex.map((account) => async (): Promise<ProviderUsageAccountRow> => {
      if (account.state !== "connected") return { provider: "codex", id: account.id, label: account.label, plan: account.plan, active: account.id === "primary", state: "disconnected", windows: [], fetchedAt: null, error: "Sign in again in Settings" };
      try {
        const result = await deps.getCodexUsage(account.id);
        return { provider: "codex", id: account.id, label: account.label, plan: result?.plan ?? account.plan, active: account.id === "primary", state: "connected", windows: result?.windows ?? [], fetchedAt: result?.fetchedAt ?? null, ...(result?.error || !result ? { error: "Could not load usage" } : {}) };
      } catch {
        return { provider: "codex", id: account.id, label: account.label, plan: account.plan, active: account.id === "primary", state: "connected", windows: [], fetchedAt: null, error: "Could not load usage" };
      }
    }),
  ];
  if (antigravityLinked && deps.antigravity) jobs.push(async (): Promise<ProviderUsageAccountRow> => {
    try {
      const usage = await deps.antigravity!.getUsage();
      return { provider: "antigravity", id: "default", label: "Antigravity", plan: null, active: true, state: "connected", windows: usage.windows, fetchedAt: usage.fetchedAt, ...(usage.error ? { error: usage.error } : {}) };
    } catch (error) {
      return { provider: "antigravity", id: "default", label: "Antigravity", plan: null, active: true, state: "connected", windows: [], fetchedAt: null, error: error instanceof Error ? error.message : "Could not load Antigravity usage" };
    }
  });

  const results = new Array<ProviderUsageAccountRow>(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, async () => {
    while (next < jobs.length) {
      const index = next++;
      try { results[index] = await jobs[index]!(); }
      catch { results[index] = { provider: "claude", id: "unknown", label: "Account", plan: null, active: false, state: "connected", windows: [], fetchedAt: null, error: "Could not load usage" }; }
    }
  }));
  return results;
}

/** Maps the documented agy usage JSON quota buckets to percentage used and real reset timestamps. */
export function parseAntigravityUsage(raw: string, fetchedAt = new Date().toISOString()): AntigravityQuota {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid Antigravity usage response");
  const envelope = parsed as Record<string, unknown>;
  // `agy usage --json` wraps command output; quotas live under command.data.groups.
  const command = envelope.command && typeof envelope.command === "object" ? envelope.command as Record<string, unknown> : null;
  const data = command?.data && typeof command.data === "object" ? command.data as Record<string, unknown> : null;
  const root = data ?? envelope;
  const windows: UsageWindow[] = [];
  const addBucket = (id: string, bucket: unknown, groupName = "") => {
    if (!bucket || typeof bucket !== "object") return;
    const record = bucket as Record<string, unknown>;
    const remaining = record.remaining_fraction;
    if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) return;
    const reset = typeof record.reset_time === "string" ? Date.parse(record.reset_time) : NaN;
    windows.push({
      id: `antigravity:${id}`,
      label: groupName ? `${groupName} · ${id}` : id,
      usedPercent: Math.round((1 - remaining) * 1000) / 10,
      resetsAt: Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString() : null,
    });
  };
  // `agy usage --json` wraps quota groups under command.data; statusline payloads expose a bucket map at `quota`.
  if (Array.isArray(root.groups)) for (const group of root.groups) {
    if (!group || typeof group !== "object") continue;
    const record = group as Record<string, unknown>;
    const groupName = typeof record.name === "string" ? record.name : "";
    if (!Array.isArray(record.buckets)) continue;
    for (const bucket of record.buckets) {
      if (!bucket || typeof bucket !== "object") continue;
      const row = bucket as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id : typeof row.name === "string" ? row.name : "";
      if (id) addBucket(id, bucket, groupName);
    }
  }
  if (root.quota && typeof root.quota === "object" && !Array.isArray(root.quota)) {
    for (const [id, bucket] of Object.entries(root.quota as Record<string, unknown>)) addBucket(id, bucket);
  }
  if (!windows.length) throw new Error("No Antigravity quota percentages reported");
  return { windows, fetchedAt };
}
