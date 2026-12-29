import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import type { Config } from "./config.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { log } from "./logger.js";
import { CLAUDE_SCOPES } from "./claudeOauth.js";

export type OAuthProvider = "claude" | "codex";

/**
 * Canonical shape per provider, exactly what the CLI keeps on disk:
 * - claude: the `claudeAiOauth` object of ~/.claude/.credentials.json (accessToken, refreshToken, expiresAt ms, scopes, subscriptionType, ...)
 * - codex: the whole ~/.codex/auth.json ({tokens:{id_token,access_token,refresh_token,account_id}, last_refresh, ...})
 */
export type CredentialData = Record<string, unknown>;

export interface CredentialStatus {
  connected: boolean;
  detail: string | null;
  expiresAt: string | null;
  plan: string | null;
}

export const PRIMARY_CODEX_ACCOUNT = "primary";

export interface CodexAccountSummary {
  id: string;
  label: string;
  state: "connected" | "disconnected";
  detail: string | null;
  expiresAt: string | null;
  plan: string | null;
}

type CredentialDb = { query: pg.Pool["query"] };
type CodexSlot = string | null;

function credentialSlot(provider: OAuthProvider, accountId: CodexSlot) {
  if (provider === "codex" && accountId && accountId !== PRIMARY_CODEX_ACCOUNT) {
    return { table: "codex_accounts", column: "account_id", value: accountId };
  }
  return { table: "provider_credentials", column: "provider", value: provider };
}

const CLAUDE_REFRESH_BEFORE_MS = 30 * 60_000;
const CODEX_REFRESH_BEFORE_MS = 60 * 60_000;
const CODEX_MAX_AGE_MS = 7 * 24 * 3600_000;
const LOOP_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const SIGN_IN_AGAIN = "Sign in again";

function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function codexIdentity(data: CredentialData): string | null {
  const tokens = data.tokens as Record<string, unknown> | undefined;
  const claims = jwtClaims(tokens?.id_token);
  const auth = claims?.["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
  const user = auth?.chatgpt_user_id ?? auth?.user_id ?? claims?.sub;
  const account = tokens?.account_id ?? auth?.chatgpt_account_id;
  return typeof user === "string" && user && typeof account === "string" && account ? JSON.stringify([user, account]) : null;
}

/** Identifies the exact stored grant used to seed a session's auth file, without retaining its tokens. */
export function codexCredentialStamp(data: CredentialData): string {
  const tokens = data.tokens as Record<string, unknown> | undefined;
  return createHash("sha256").update(JSON.stringify([tokens?.access_token, tokens?.refresh_token, tokens?.id_token, tokens?.account_id, tokens?.login_owner_id])).digest("hex");
}

/** Expiry (ms epoch) of a credential, or null if unknown. */
export function expiryOf(provider: OAuthProvider, data: CredentialData): number | null {
  if (provider === "claude") return typeof data.expiresAt === "number" ? data.expiresAt : null;
  const exp = jwtClaims((data.tokens as Record<string, unknown> | undefined)?.access_token)?.exp;
  return typeof exp === "number" ? exp * 1000 : null;
}

export function refreshTokenOf(provider: OAuthProvider, data: CredentialData): string | null {
  const value = provider === "claude" ? data.refreshToken : (data.tokens as Record<string, unknown> | undefined)?.refresh_token;
  return typeof value === "string" && value ? value : null;
}

function planOf(provider: OAuthProvider, data: CredentialData): string | null {
  if (provider === "claude") return typeof data.subscriptionType === "string" ? data.subscriptionType : null;
  const auth = jwtClaims((data.tokens as Record<string, unknown> | undefined)?.id_token)?.["https://api.openai.com/auth"] as
    | Record<string, unknown>
    | undefined;
  return typeof auth?.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : null;
}

/** True when the credential has what a CLI needs to run (and to be refreshed). */
export function validCredential(provider: OAuthProvider, data: unknown): data is CredentialData {
  if (!data || typeof data !== "object") return false;
  const d = data as CredentialData;
  if (provider === "claude") return typeof d.accessToken === "string" && typeof d.refreshToken === "string";
  const tokens = d.tokens as Record<string, unknown> | undefined;
  return typeof tokens?.access_token === "string" && typeof tokens?.refresh_token === "string";
}

export class RefreshFailure extends Error {
  constructor(
    readonly permanent: boolean,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Owns the OAuth credentials of every user's Claude / Codex subscription login. The CLIs never refresh
 * on their own against a stale copy: the server refreshes before expiry (one refresh at a time per user
 * and provider, in-process and across instances via a Postgres advisory lock), persists the rotated
 * refresh token, and hands the fresh credential to live sessions through `onChange`.
 */
export class CredentialBroker {
  private readonly inflight = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | undefined;
  /** Called after the stored credential changed (refresh or adoption) so live sessions get new files. */
  onChange: (userId: string, provider: OAuthProvider, data: CredentialData, accountId?: CodexSlot) => void = () => undefined;
  onReplace: (userId: string, provider: OAuthProvider, accountId?: CodexSlot) => void = () => undefined;

  constructor(
    private readonly pool: pg.Pool,
    private readonly config: Config,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), LOOP_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private aad(userId: string, provider: OAuthProvider, accountId: CodexSlot): string {
    const slot = credentialSlot(provider, accountId);
    return `${userId}:${provider}_oauth${slot.table === "codex_accounts" ? ":" + slot.value : ""}`;
  }

  private decode(userId: string, provider: OAuthProvider, data: string, accountId: CodexSlot): CredentialData {
    return JSON.parse(decryptSecret(this.config.encryptionKey, data, this.aad(userId, provider, accountId))) as CredentialData;
  }

  private readCodexRow(userId: string, row: { account_id: string; data_enc: string }): CredentialData | null {
    try {
      const data = this.decode(userId, "codex", row.data_enc, row.account_id);
      return validCredential("codex", data) ? data : null;
    } catch {
      return null;
    }
  }

  async get(userId: string, provider: OAuthProvider, db: CredentialDb = this.pool, accountId: CodexSlot = null): Promise<CredentialData | null> {
    const { table, column, value } = credentialSlot(provider, accountId);
    const row = (await db.query(`SELECT data_enc, status FROM ${table} WHERE user_id = $1 AND ${column} = $2`, [userId, value])).rows[0];
    if (!row?.data_enc || row.status !== "connected") return null;
    return this.decode(userId, provider, row.data_enc, accountId);
  }

  async save(userId: string, provider: OAuthProvider, data: CredentialData, db: CredentialDb = this.pool, accountId: CodexSlot = null): Promise<void> {
    const { table, column, value } = credentialSlot(provider, accountId);
    const enc = encryptSecret(this.config.encryptionKey, JSON.stringify(data), this.aad(userId, provider, accountId));
    const expires = expiryOf(provider, data);
    await db.query(
      `INSERT INTO ${table} (user_id, ${column}, data_enc, expires_at, status, detail, fail_count, next_attempt_at, plan, updated_at)
       VALUES ($1,$2,$3,$4,'connected',NULL,0,NULL,$5, now())
       ON CONFLICT (user_id, ${column}) DO UPDATE SET data_enc = $3, expires_at = $4, status = 'connected', detail = NULL,
         fail_count = 0, next_attempt_at = NULL, plan = $5, updated_at = now()`,
      [userId, value, enc, expires ? new Date(expires) : null, planOf(provider, data)],
    );
  }

  private async codexRows(userId: string, db: CredentialDb = this.pool) {
    return (await db.query(
      `SELECT * FROM (
         SELECT 'primary' AS account_id, data_enc, status, detail, expires_at, plan, created_at, 0 AS rank
           FROM provider_credentials WHERE user_id = $1 AND provider = 'codex' AND data_enc IS NOT NULL
         UNION ALL
         SELECT account_id, data_enc, status, detail, expires_at, plan, created_at, 1 AS rank
           FROM codex_accounts WHERE user_id = $1
       ) AS accounts ORDER BY rank, created_at, account_id`, [userId],
    )).rows;
  }

  async listCodexAccounts(userId: string): Promise<CodexAccountSummary[]> {
    return (await this.codexRows(userId)).map((row, index) => {
      const data = this.readCodexRow(userId, row);
      const claims = jwtClaims((data?.tokens as Record<string, unknown> | undefined)?.id_token);
      const profile = claims?.["https://api.openai.com/profile"] as Record<string, unknown> | undefined;
      const email = claims?.email ?? profile?.email;
      const connected = data && row.status === "connected";
      return {
        id: row.account_id,
        label: typeof email === "string" && email.trim() ? email.trim().slice(0, 254) : row.account_id === PRIMARY_CODEX_ACCOUNT ? "Primary" : `Account ${index + 1}`,
        state: connected ? "connected" : "disconnected",
        detail: connected ? row.detail ?? null : row.detail ?? SIGN_IN_AGAIN,
        expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
        plan: row.plan ?? null,
      };
    });
  }

  /** Reauth an existing identity in place, or create an isolated slot for a distinct added login. */
  async importCodexLogin(userId: string, data: CredentialData, addAccount: boolean): Promise<string> {
    if (!validCredential("codex", data)) throw new Error("Incomplete Codex login");
    return this.locked(userId, "codex", async (db) => {
      const rows = await this.codexRows(userId, db);
      const identity = codexIdentity(data);
      const match = rows.find((row) => {
        const previous = this.readCodexRow(userId, row);
        return previous && ((identity && codexIdentity(previous) === identity) || refreshTokenOf("codex", previous) === refreshTokenOf("codex", data));
      });
      const primary = rows.find((row) => row.account_id === PRIMARY_CODEX_ACCOUNT);
      const primaryExists = primary !== undefined;
      if (!match && addAccount && primaryExists && !identity) throw new Error("Could not identify the Codex account");
      // A working login is never replaced by another account's, even when the app did not know there was one.
      const kept = primary && primary.status === "connected" && identity !== null ? this.readCodexRow(userId, primary) : null;
      const separate = addAccount || (kept !== null && codexIdentity(kept) !== null);
      const accountId = match?.account_id ?? (separate && primaryExists ? randomUUID() : PRIMARY_CODEX_ACCOUNT);
      await this.save(userId, "codex", data, db, accountId);
      this.onReplace(userId, "codex", accountId);
      return accountId;
    });
  }

  async remove(userId: string, provider: OAuthProvider): Promise<void> {
    await this.locked(userId, provider, async (db) => {
      await db.query("DELETE FROM provider_credentials WHERE user_id = $1 AND provider = $2", [userId, provider]);
      if (provider === "codex") await db.query("DELETE FROM codex_accounts WHERE user_id = $1", [userId]);
    });
  }

  async status(userId: string): Promise<Record<OAuthProvider, CredentialStatus>> {
    const rows = (await this.pool.query("SELECT provider, status, detail, expires_at, plan FROM provider_credentials WHERE user_id = $1", [userId])).rows;
    const one = (id: OAuthProvider): CredentialStatus => {
      const row = rows.find((r) => r.provider === id);
      if (!row) return { connected: false, detail: null, expiresAt: null, plan: null };
      const connected = row.status === "connected";
      return {
        connected,
        detail: connected ? row.detail ?? null : row.detail ?? SIGN_IN_AGAIN,
        expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
        plan: row.plan ?? null,
      };
    };
    return { claude: one("claude"), codex: one("codex") };
  }

  /**
   * A CLI rotated the credential on its own: adopt it under the same lock so the server never refreshes
   * with a rotated-out refresh token. Only adopts when its refresh token differs and it is not older.
   */
  async adopt(userId: string, provider: OAuthProvider, data: CredentialData, accountId: CodexSlot = null, expectedStamp?: string): Promise<boolean> {
    if (!validCredential(provider, data)) return false;
    return this.locked(userId, provider, async (db) => {
      let current = await this.get(userId, provider, db, accountId);
      if (provider === "codex") {
        // A CLI can win the refresh race and leave the server's old grant marked disconnected.
        // The unchanged encrypted row lets us recover that rotation without resurrecting a deleted slot.
        if (!current && expectedStamp) {
          const { table, column, value } = credentialSlot(provider, accountId);
          const row = (await db.query(`SELECT data_enc FROM ${table} WHERE user_id = $1 AND ${column} = $2`, [userId, value])).rows[0];
          if (row?.data_enc) current = this.decode(userId, provider, row.data_enc, accountId);
        }
        if (!current || codexCredentialStamp(current) !== expectedStamp || codexCredentialStamp(data) === expectedStamp) return false;
        const identity = codexIdentity(current);
        if (identity ? codexIdentity(data) !== identity : refreshTokenOf(provider, current) !== refreshTokenOf(provider, data)) return false;
      }
      if (current && refreshTokenOf(provider, current) === refreshTokenOf(provider, data)) {
        // Same refresh token: take it only if its access token is newer (the CLI refreshed within the same grant).
        if ((expiryOf(provider, data) ?? 0) <= (expiryOf(provider, current) ?? 0)) return false;
      } else if (current && (expiryOf(provider, data) ?? 0) < (expiryOf(provider, current) ?? 0)) {
        return false;
      }
      await this.save(userId, provider, data, db, accountId);
      log.info("credentials.adopted", { userId, provider, accountId });
      return true;
    });
  }

  /** Exchange the refresh token of a credential that is NOT the stored one (a reserve Claude account). Throws RefreshFailure; persists nothing. */
  refreshData(provider: OAuthProvider, data: CredentialData): Promise<CredentialData> {
    const refreshToken = refreshTokenOf(provider, data);
    if (!refreshToken) return Promise.reject(new RefreshFailure(true, "no refresh token"));
    return this.exchange(provider, data, refreshToken);
  }

  /** Refresh now if the credential is close to expiry (or `force`). Never throws. */
  async refresh(userId: string, provider: OAuthProvider, force = false, accountId: CodexSlot = null): Promise<void> {
    const slot = credentialSlot(provider, accountId);
    const key = JSON.stringify([userId, slot.table, slot.value]);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const run = this.refreshLocked(userId, provider, force, accountId)
      .catch((error) => log.error("credentials.refresh_error", { userId, provider, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  /** In-process mutex (inflight) plus a transaction-scoped Postgres advisory lock. */
  private async locked<T>(userId: string, provider: OAuthProvider, task: (db: CredentialDb) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["cred:" + userId + ":" + provider]);
      const result = await task(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async refreshLocked(userId: string, provider: OAuthProvider, force: boolean, accountId: CodexSlot): Promise<void> {
    const slot = credentialSlot(provider, accountId);
    const fresh = await this.locked(userId, provider, async (db) => {
      const row = (await db.query(`SELECT status, next_attempt_at, fail_count FROM ${slot.table} WHERE user_id = $1 AND ${slot.column} = $2`, [userId, slot.value])).rows[0];
      if (!row || row.status !== "connected") return;
      if (!force && row.next_attempt_at && new Date(row.next_attempt_at).getTime() > Date.now()) return;
      const data = await this.get(userId, provider, db, accountId); // re-read under the lock: a CLI/another instance may have rotated it
      if (!data || !this.due(provider, data, force)) return;
      const refreshToken = refreshTokenOf(provider, data);
      if (!refreshToken) return this.fail(db, userId, provider, accountId, true, "no refresh token", row.fail_count);
      let fresh: CredentialData;
      try {
        fresh = await this.exchange(provider, data, refreshToken);
      } catch (error) {
        const failure = error instanceof RefreshFailure ? error : new RefreshFailure(false, error instanceof Error ? error.message : String(error));
        return this.fail(db, userId, provider, accountId, failure.permanent, failure.message, row.fail_count);
      }
      await this.save(userId, provider, fresh, db, accountId);
      log.info("credentials.refreshed", { userId, provider, accountId });
      return fresh;
    });
    if (fresh) this.onChange(userId, provider, fresh, accountId);
  }

  private due(provider: OAuthProvider, data: CredentialData, force: boolean): boolean {
    if (force) return true;
    const exp = expiryOf(provider, data);
    if (provider === "claude") return exp === null || exp - Date.now() < CLAUDE_REFRESH_BEFORE_MS;
    const last = typeof data.last_refresh === "string" ? Date.parse(data.last_refresh) : NaN;
    return exp === null || exp - Date.now() < CODEX_REFRESH_BEFORE_MS || (Number.isFinite(last) && Date.now() - last > CODEX_MAX_AGE_MS);
  }

  private async fail(db: CredentialDb, userId: string, provider: OAuthProvider, accountId: CodexSlot, permanent: boolean, message: string, previous: number): Promise<void> {
    const { table, column, value } = credentialSlot(provider, accountId);
    if (permanent) {
      await db.query(`UPDATE ${table} SET status = 'disconnected', detail = $3, updated_at = now() WHERE user_id = $1 AND ${column} = $2`, [userId, value, SIGN_IN_AGAIN]);
      log.warn("credentials.disconnected", { userId, provider, accountId, reason: message });
      return;
    }
    const attempts = Number(previous) + 1;
    const delay = Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (attempts - 1));
    await db.query(
      `UPDATE ${table} SET fail_count = $3, next_attempt_at = $4, detail = 'Refresh failing, retrying' WHERE user_id = $1 AND ${column} = $2`,
      [userId, value, attempts, new Date(Date.now() + delay)],
    );
    log.warn("credentials.refresh_failed", { userId, provider, attempts, retryInMs: delay, reason: message });
  }

  private async exchange(provider: OAuthProvider, data: CredentialData, refreshToken: string): Promise<CredentialData> {
    const oauth = this.config.oauth[provider];
    const body =
      provider === "claude"
        ? {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: oauth.clientId,
            scope: (Array.isArray(data.scopes) && data.scopes.length ? (data.scopes as string[]) : CLAUDE_SCOPES).join(" "),
          }
        : { client_id: oauth.clientId, grant_type: "refresh_token", refresh_token: refreshToken, scope: "openid profile email" };
    let response: Response;
    try {
      response = await fetch(oauth.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "floq-runtime" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new RefreshFailure(false, "network: " + (error instanceof Error ? error.message : String(error)));
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const code = String((payload.error as Record<string, unknown> | undefined)?.code ?? payload.error ?? "");
      const permanent = /invalid_grant|refresh_token_expired|refresh_token_reused|refresh_token_invalidated/.test(code);
      throw new RefreshFailure(permanent, `HTTP ${response.status} ${code}`.trim());
    }
    if (typeof payload.access_token !== "string") throw new RefreshFailure(false, "response without access_token");
    const newRefresh = typeof payload.refresh_token === "string" && payload.refresh_token ? payload.refresh_token : refreshToken;
    if (provider === "claude") {
      const expiresIn = Number(payload.expires_in) || 3600;
      return {
        ...data,
        accessToken: payload.access_token,
        refreshToken: newRefresh,
        expiresAt: Date.now() + expiresIn * 1000,
        ...(typeof payload.scope === "string" && payload.scope ? { scopes: payload.scope.split(" ") } : {}),
      };
    }
    const tokens = { ...((data.tokens as Record<string, unknown>) ?? {}) };
    tokens.access_token = payload.access_token;
    tokens.refresh_token = newRefresh;
    if (typeof payload.id_token === "string") tokens.id_token = payload.id_token;
    const fresh = { ...data, tokens, last_refresh: new Date().toISOString() };
    const identity = codexIdentity(data);
    if (identity && codexIdentity(fresh) !== identity) throw new RefreshFailure(true, "account identity changed during refresh");
    return fresh;
  }

  private async tick(): Promise<void> {
    try {
      const rows = (await this.pool.query(
        `SELECT user_id, provider, NULL AS account_id FROM provider_credentials WHERE status = 'connected' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
         UNION ALL
         SELECT user_id, 'codex' AS provider, account_id FROM codex_accounts WHERE status = 'connected' AND (next_attempt_at IS NULL OR next_attempt_at <= now())`,
      )).rows;
      for (const row of rows) {
        await this.refresh(row.user_id, row.provider as OAuthProvider, false, row.account_id);
      }
    } catch (error) {
      log.error("credentials.tick_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
