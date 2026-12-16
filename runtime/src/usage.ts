import { createHash } from "node:crypto";
import type { CredentialBroker, CredentialData, OAuthProvider } from "./credentials.js";
import { validCredential } from "./credentials.js";
import { log } from "./logger.js";

export interface UsageWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  /** Extra text for the popover, e.g. "$12.30 of $50.00" for overage credits. */
  detail?: string;
}

export interface ProviderUsage {
  connected: boolean;
  plan: string | null;
  windows: UsageWindow[];
  fetchedAt: string;
  error?: string;
  /** Label of the active Claude account when it is not the primary one (set by the route, not cached). */
  accountLabel?: string;
  /** Several Claude logins: each one's state from cached usage (set by the route). */
  accounts?: Array<{ slot: string; label: string; active: boolean; status: "ok" | "limited" | "unknown"; usedPercent: number | null; resetsAt: string | null; fetchedAt: string | null }>;
}

const CACHE_MS = 60_000;
const RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 30 * 60_000;
const MAX_RETRY_AFTER_MS = 60 * 60_000;
/** Answers for one Claude login are shared this long: the footer (active login) and the account fallback (every slot) ask the same endpoint. */
const TOKEN_SHARE_MS = 15_000;

/** The usage endpoint answered 429. `retryAfterMs` is its Retry-After header (null when absent). */
export class RateLimitedError extends Error {
  constructor(readonly retryAfterMs: number | null = null) { super("rate_limited"); }
}

/** Retry-After as seconds or an HTTP date, in ms; null when absent or unreadable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** How long to leave the usage endpoint alone after `failures` consecutive 429s: doubling from 5 minutes (cap 30), never less than Retry-After (cap 1 h). */
export function backoffMs(failures: number, retryAfterMs: number | null | undefined = null): number {
  const exponential = Math.min(MAX_BACKOFF_MS, RATE_LIMIT_BACKOFF_MS * 2 ** Math.max(0, failures - 1));
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(exponential, retryAfterMs ?? 0));
}

// Endpoints and headers as used by the installed CLIs (Claude Code 2.1.319 /usage, codex-cli 0.166.0 /status).
const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_BETA = "oauth-2025-04-20";
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

const CLAUDE_WINDOWS: Array<[string, string]> = [
  ["five_hour", "Current session (5h)"],
  ["seven_day", "Weekly"],
  ["seven_day_opus", "Weekly · Opus"],
  ["seven_day_sonnet", "Weekly · Sonnet"],
  ["seven_day_oauth_apps", "Weekly · OAuth apps"],
];

/** Display name for a Claude plan: Max 5x / Max 20x come from rateLimitTier (e.g. "default_claude_max_5x"). */
export function claudePlanLabel(subscriptionType: unknown, rateLimitTier?: unknown): string | null {
  const type = typeof subscriptionType === "string" ? subscriptionType.trim().toLowerCase() : "";
  const tier = typeof rateLimitTier === "string" ? rateLimitTier.toLowerCase() : "";
  const multiplier = /max_?(\d+)x/.exec(tier)?.[1];
  if (type === "max" || (!type && multiplier)) return multiplier ? `Max ${multiplier}x` : "Max";
  if (!type) return null;
  return type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");
}

function money(cents: number): string {
  return "$" + (cents / 100).toFixed(2);
}

/** Maps the /api/oauth/usage payload to windows: missing/null windows are skipped, null utilization is not 0%. */
export function parseClaudeUsage(body: Record<string, unknown>): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const [id, label] of CLAUDE_WINDOWS) {
    const w = body[id];
    if (!w || typeof w !== "object") continue;
    const used = percent((w as Record<string, unknown>).utilization);
    if (used !== null) windows.push({ id, label, usedPercent: used, resetsAt: isoOf((w as Record<string, unknown>).resets_at) });
  }
  const extra = body.extra_usage as Record<string, unknown> | null | undefined;
  if (extra && typeof extra === "object" && extra.is_enabled !== false) {
    const limit = Number(extra.monthly_limit);
    const usedCredits = Number(extra.used_credits);
    const hasMoney = extra.monthly_limit != null && Number.isFinite(limit) && limit > 0 && extra.used_credits != null && Number.isFinite(usedCredits);
    const used = percent(extra.utilization) ?? (hasMoney ? percent((usedCredits / limit) * 100) : null);
    if (used !== null) {
      windows.push({ id: "extra_usage", label: "Extra usage", usedPercent: used, resetsAt: null, ...(hasMoney ? { detail: `${money(usedCredits)} of ${money(limit)}` } : {}) });
    }
  }
  return windows;
}

/** Turns a failed usage request into text the footer can show. */
export function usageErrorMessage(status: number, provider: string): string {
  const name = provider === "claude" ? "Claude" : "Codex";
  if (status === 401) return `${name} sign-in expired, reconnect it in Settings`;
  if (status === 403) return `${name} token cannot read usage (missing scope), reconnect it in Settings`;
  return "HTTP " + status;
}

interface Entry {
  value: ProviderUsage;
  at: number;
  backoffUntil: number;
  /** Consecutive rate-limited fetches (drives the backoff). */
  failures?: number;
}

function percent(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n * 10) / 10)) : null;
}

function isoOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value > 1e12 ? value : value * 1000).toISOString();
  if (typeof value === "string" && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return null;
}

/** Subscription plan limits ("/usage" in Claude Code, "/status" in Codex), fetched with the stored OAuth credential. */
export class UsageService {
  private readonly cache = new Map<string, Entry>();
  private readonly shapeLogged = new Set<string>();
  /** Per Claude login (hash of its access token, memory only): one request in flight, a short shared answer, and a 429 gate. */
  private readonly tokenInflight = new Map<string, Promise<UsageWindow[]>>();
  private readonly tokenRecent = new Map<string, { at: number; windows: UsageWindow[] }>();
  private readonly tokenLimited = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<ProviderUsage | null>>();
  private readonly codexAccountChecks = new Map<string, Promise<boolean>>();
  private readonly codexAccountUsage = new Map<string, Entry>();
  private readonly codexAccountStamps = new Map<string, string>();
  private readonly codexAccountInflight = new Map<string, Promise<ProviderUsage | null>>();
  private codexApiActive = 0;
  private readonly codexApiQueue: Array<() => void> = [];

  constructor(private readonly credentials: CredentialBroker) {}

  async get(userId: string): Promise<Record<OAuthProvider, ProviderUsage | null>> {
    const [claude, codex] = await Promise.all([this.one(userId, "claude"), this.one(userId, "codex")]);
    return { claude, codex };
  }

  /** Check the specific login before automatic fallback, without reusing stale footer data. */
  codexAccountHasRoom(userId: string, accountId: string): Promise<boolean> {
    const key = `${userId}:${accountId}`;
    const running = this.codexAccountChecks.get(key);
    if (running) return running;
    const check = (async () => {
      await this.credentials.refresh(userId, "codex", false, accountId);
      const data = await this.credentials.get(userId, "codex", undefined, accountId);
      if (!validCredential("codex", data)) return false;
      const { windows, blocked } = await this.codexLimits(data);
      return !blocked && windows.length > 0 && windows.every((window) => window.usedPercent < 100);
    })().finally(() => this.codexAccountChecks.delete(key));
    this.codexAccountChecks.set(key, check);
    return check;
  }

  /** Cached quota for one explicit Codex login, including secondary credentials. */
  async getCodexAccount(userId: string, accountId: string): Promise<ProviderUsage | null> {
    if (accountId === "primary") return (await this.one(userId, "codex")) ?? null;
    const key = `${userId}:${accountId}`;
    const running = this.codexAccountInflight.get(key);
    if (running) return running;
    const task = (async () => {
      await this.credentials.refresh(userId, "codex", false, accountId === "primary" ? null : accountId);
      const data = await this.credentials.get(userId, "codex", undefined, accountId === "primary" ? null : accountId);
      if (!validCredential("codex", data)) { this.codexAccountUsage.delete(key); return null; }
      const tokens = data.tokens as Record<string, unknown>;
      const stamp = createHash("sha256").update(String(tokens.access_token)).digest("hex");
      if (this.codexAccountStamps.get(key) !== stamp) this.codexAccountUsage.delete(key);
      this.codexAccountStamps.set(key, stamp);
      const cachedAfterRead = this.codexAccountUsage.get(key);
      if (cachedAfterRead && (Date.now() - cachedAfterRead.at < CACHE_MS || Date.now() < cachedAfterRead.backoffUntil)) return cachedAfterRead.value;
      const plan = this.codexPlan(data);
      try {
        await this.acquireCodexApi();
        let limits: { windows: UsageWindow[]; blocked: boolean };
        try { limits = await this.codexLimits(data); } finally { this.releaseCodexApi(); }
        const value: ProviderUsage = { connected: true, plan, windows: limits.windows, fetchedAt: new Date().toISOString(), ...(limits.windows.length ? {} : { error: "No plan usage reported for this account" }) };
        this.codexAccountUsage.set(key, { value, at: Date.now(), backoffUntil: 0, failures: 0 });
        return value;
      } catch (error) {
        const rateLimited = error instanceof Error && error.message === "rate_limited";
        const message = rateLimited ? "Rate limited, showing the last value" : error instanceof Error ? error.message : "Could not load usage";
        const prev = this.codexAccountUsage.get(key);
        const value: ProviderUsage = { connected: true, plan, windows: prev?.value.windows ?? [], fetchedAt: prev?.value.fetchedAt ?? new Date().toISOString(), error: message };
        const failures = rateLimited ? (prev?.failures ?? 0) + 1 : 0;
        this.codexAccountUsage.set(key, { value, at: Date.now(), backoffUntil: rateLimited ? Date.now() + backoffMs(failures, error instanceof RateLimitedError ? error.retryAfterMs : null) : 0, failures });
        return value;
      }
    })().finally(() => this.codexAccountInflight.delete(key));
    this.codexAccountInflight.set(key, task);
    return task;
  }

  invalidateCodexAccount(userId: string, accountId: string): void {
    if (accountId === "primary") this.invalidate(userId, "codex");
    else {
      this.codexAccountUsage.delete(`${userId}:${accountId}`);
      this.codexAccountStamps.delete(`${userId}:${accountId}`);
    }
  }

  private async acquireCodexApi(): Promise<void> {
    if (this.codexApiActive >= 4) await new Promise<void>((resolve) => this.codexApiQueue.push(resolve));
    this.codexApiActive++;
  }

  private releaseCodexApi(): void {
    this.codexApiActive--;
    this.codexApiQueue.shift()?.();
  }

  /** When the full limit window(s) of one Codex login reset (the latest of them), or null when unknown. */
  async codexAccountResetsAt(userId: string, accountId: string): Promise<string | null> {
    const data = await this.credentials.get(userId, "codex", undefined, accountId);
    if (!validCredential("codex", data)) return null;
    const { windows } = await this.codexLimits(data);
    const resets = windows.filter((window) => window.usedPercent >= 100 && window.resetsAt).map((window) => window.resetsAt!);
    return resets.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  }

  private one(userId: string, provider: OAuthProvider): Promise<ProviderUsage | null> {
    const key = userId + ":" + provider;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
    if (cached && Date.now() < cached.backoffUntil) return Promise.resolve(cached.value);
    // Several footers and polls at once share one request.
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.load(userId, provider, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async load(userId: string, provider: OAuthProvider, key: string): Promise<ProviderUsage | null> {
    const cached = this.cache.get(key);

    await this.credentials.refresh(userId, provider);
    const data = await this.credentials.get(userId, provider);
    if (!data) {
      this.cache.delete(key);
      return null;
    }
    const plan = provider === "claude" ? claudePlanLabel(data.subscriptionType, data.rateLimitTier) : this.codexPlan(data);
    try {
      const windows = provider === "claude" ? await this.claude(data) : await this.codex(data);
      const value: ProviderUsage = { connected: true, plan, windows, fetchedAt: new Date().toISOString() };
      if (windows.length === 0) value.error = "No plan usage reported for this account";
      this.cache.set(key, { value, at: Date.now(), backoffUntil: 0, failures: 0 });
      return value;
    } catch (error) {
      const rateLimited = error instanceof Error && error.message === "rate_limited";
      const message = rateLimited ? "Rate limited, showing the last value" : error instanceof Error ? error.message : "Could not load usage";
      const last = cached?.value;
      const value: ProviderUsage = {
        connected: true,
        plan,
        windows: last?.windows ?? [],
        fetchedAt: last?.fetchedAt ?? new Date().toISOString(),
        error: message,
      };
      const failures = rateLimited ? (cached?.failures ?? 0) + 1 : 0;
      const wait = rateLimited ? backoffMs(failures, error instanceof RateLimitedError ? error.retryAfterMs : null) : 0;
      this.cache.set(key, { value, at: Date.now(), backoffUntil: rateLimited ? Date.now() + wait : 0, failures });
      log.warn("usage.fetch_failed", { userId, provider, reason: message, ...(rateLimited ? { retryInMs: wait } : {}) });
      return value;
    }
  }

  private async getJson(url: string, headers: Record<string, string>, provider: string): Promise<Record<string, unknown>> {
    const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "floq-runtime", ...headers }, signal: AbortSignal.timeout(15_000) });
    if (response.status === 429) throw new RateLimitedError(parseRetryAfter(response.headers.get("retry-after")));
    if (!response.ok) throw new Error(usageErrorMessage(response.status, provider));
    const body = (await response.json()) as Record<string, unknown>;
    if (!this.shapeLogged.has(provider)) {
      this.shapeLogged.add(provider);
      log.info("usage.shape", { provider, keys: Object.keys(body) }); // key names only, no values
    }
    return body;
  }

  /** Forget the cached usage of a provider (the active Claude account changed: the old account's numbers must not be reported for the new one). */
  invalidate(userId: string, provider: OAuthProvider): void {
    this.cache.delete(userId + ":" + provider);
    if (provider === "claude") this.tokenRecent.clear(); // the next read asks the API (a short shared answer must not outlive a switch)
  }

  /** Windows for a Claude credential that is not necessarily the stored one (a reserve account). Throws on HTTP errors. */
  claudeWindowsOf(data: CredentialData): Promise<UsageWindow[]> {
    return this.claude(data);
  }

  private claude(data: CredentialData): Promise<UsageWindow[]> {
    const token = String(data.accessToken);
    const key = createHash("sha256").update(token).digest("hex").slice(0, 24);
    const now = Date.now();
    const gate = this.tokenLimited.get(key) ?? 0;
    // A login the endpoint just rate-limited is not asked again before its Retry-After (asking anyway extends the limit).
    if (now < gate) return Promise.reject(new RateLimitedError(gate - now));
    const recent = this.tokenRecent.get(key);
    if (recent && now - recent.at < TOKEN_SHARE_MS) return Promise.resolve(recent.windows);
    const running = this.tokenInflight.get(key);
    if (running) return running;
    const task = (async () => {
      try {
        const windows = parseClaudeUsage(await this.getJson(CLAUDE_USAGE_URL, { Authorization: `Bearer ${token}`, "anthropic-beta": CLAUDE_BETA }, "claude"));
        this.tokenRecent.set(key, { at: Date.now(), windows });
        return windows;
      } catch (error) {
        if (error instanceof RateLimitedError) this.tokenLimited.set(key, Date.now() + Math.min(MAX_RETRY_AFTER_MS, Math.max(RATE_LIMIT_BACKOFF_MS, error.retryAfterMs ?? 0)));
        throw error;
      }
    })().finally(() => {
      this.tokenInflight.delete(key);
      this.prune();
    });
    this.tokenInflight.set(key, task);
    return task;
  }

  /** Forget per-login entries of rotated tokens. */
  private prune(): void {
    if (this.tokenRecent.size + this.tokenLimited.size < 64) return;
    const now = Date.now();
    for (const [k, v] of this.tokenRecent) if (now - v.at > TOKEN_SHARE_MS) this.tokenRecent.delete(k);
    for (const [k, until] of this.tokenLimited) if (until < now) this.tokenLimited.delete(k);
  }

  private codexPlan(data: CredentialData): string | null {
    try {
      const idToken = (data.tokens as Record<string, unknown> | undefined)?.id_token;
      const claims = JSON.parse(Buffer.from(String(idToken).split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
      const auth = claims["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
      return typeof auth?.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : null;
    } catch {
      return null;
    }
  }

  private async codex(data: CredentialData): Promise<UsageWindow[]> {
    return (await this.codexLimits(data)).windows;
  }

  private async codexLimits(data: CredentialData): Promise<{ windows: UsageWindow[]; blocked: boolean }> {
    const tokens = (data.tokens ?? {}) as Record<string, unknown>;
    const headers: Record<string, string> = { Authorization: `Bearer ${String(tokens.access_token)}` };
    if (typeof tokens.account_id === "string") headers["chatgpt-account-id"] = tokens.account_id;
    const body = await this.getJson(CODEX_USAGE_URL, headers, "codex");
    const limits = (body.rate_limit ?? body.rate_limits) as Record<string, unknown> | undefined;
    const windows: UsageWindow[] = [];
    for (const [id, fallback] of [["primary_window", "Current session (5h)"], ["secondary_window", "Weekly"]] as const) {
      const w = limits?.[id] as Record<string, unknown> | null | undefined;
      const used = percent(w?.used_percent);
      if (!w || used === null) continue;
      const seconds = Number(w.limit_window_seconds);
      const label = !Number.isFinite(seconds) ? fallback : seconds <= 6 * 3600 ? `Current session (${Math.round(seconds / 3600)}h)` : seconds >= 6 * 86400 ? "Weekly" : `${Math.round(seconds / 3600)}h window`;
      const resetsAt = isoOf(w.reset_at) ?? (Number.isFinite(Number(w.reset_after_seconds)) ? new Date(Date.now() + Number(w.reset_after_seconds) * 1000).toISOString() : null);
      windows.push({ id: id === "primary_window" ? "primary" : "secondary", label, usedPercent: used, resetsAt });
    }
    return { windows, blocked: limits?.allowed === false || limits?.limit_reached === true };
  }
}
