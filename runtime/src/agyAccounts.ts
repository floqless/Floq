import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Config } from "./config.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { badRequest, notFound } from "./errors.js";
import { log } from "./logger.js";

/**
 * Several Google logins for Antigravity. agy knows only one: the token file in the user's home. Floq keeps every login
 * encrypted here and puts the active one in that file, so switching is writing another token there.
 */
export interface AgyAccount {
  id: string;
  label: string;
  active: boolean;
  /** False when the stored login cannot be read any more. */
  usable: boolean;
}

interface Row {
  id: string;
  label: string;
  email: string | null;
  data_enc: string;
  active: boolean;
}

export const MAX_AGY_ACCOUNTS = 8;
const ID = /^agy_[0-9a-f]{8}$/;
const UNNAMED = "Google account";

/** What stays the same while agy renews a login: its refresh token. A file in an unknown format is compared as a whole. */
export function agyGrant(text: string): string {
  const refresh = /"refresh_?token"\s*:\s*"([^"]+)"/i.exec(text)?.[1];
  return createHash("sha256").update(refresh ?? text.trim()).digest("hex");
}

/** The address in agy's "Logged in as someone@example.com." */
export function agyLoginEmail(output: string): string | null {
  const found = /logged in as\s+([^\s@<>"]+@[^\s@<>"]+)/i.exec(output)?.[1]?.replace(/[.,;:]+$/, "");
  return found && /\.[^.]+$/.test(found) && found.length <= 254 ? found : null;
}

export class AgyAccounts {
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly pool: pg.Pool, private readonly config: Pick<Config, "encryptionKey">) {}

  /** One change at a time per user. */
  private serial<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(userId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.chains.set(userId, next);
    void next.finally(() => { if (this.chains.get(userId) === next) this.chains.delete(userId); }).catch(() => undefined);
    return next;
  }

  private aad(userId: string, id: string): string {
    return `${userId}:antigravity:${id}`;
  }

  private seal(userId: string, id: string, text: string): string {
    return encryptSecret(this.config.encryptionKey, text, this.aad(userId, id));
  }

  private open(userId: string, row: Row): string | null {
    try {
      return decryptSecret(this.config.encryptionKey, row.data_enc, this.aad(userId, row.id));
    } catch {
      log.warn("agy_accounts.unreadable", { userId, id: row.id });
      return null;
    }
  }

  private async rows(userId: string): Promise<Row[]> {
    return (await this.pool.query("SELECT id, label, email, data_enc, active FROM antigravity_accounts WHERE user_id = $1 ORDER BY created_at, id", [userId])).rows as Row[];
  }

  private async insert(userId: string, text: string, label: string, email: string | null): Promise<string> {
    const id = "agy_" + randomBytes(4).toString("hex");
    await this.pool.query("INSERT INTO antigravity_accounts (user_id, id, label, email, data_enc) VALUES ($1,$2,$3,$4,$5)", [userId, id, label, email, this.seal(userId, id, text)]);
    return id;
  }

  private async store(userId: string, id: string, text: string): Promise<void> {
    await this.pool.query("UPDATE antigravity_accounts SET data_enc = $3 WHERE user_id = $1 AND id = $2", [userId, id, this.seal(userId, id, text)]);
  }

  /** In one statement, so there is never a moment with two active accounts or none. */
  private async setActive(userId: string, id: string): Promise<void> {
    await this.pool.query("UPDATE antigravity_accounts SET active = (id = $2) WHERE user_id = $1", [userId, id]);
  }

  async list(userId: string): Promise<AgyAccount[]> {
    return (await this.rows(userId)).map((row) => ({ id: row.id, label: row.label, active: row.active, usable: this.open(userId, row) !== null }));
  }

  /**
   * Compare agy's file with what is stored. Returns the text the file must have instead, or null when it is right.
   * An agent that was already running on another account writes its own token back when it renews it: that renewal is
   * kept with its account, and the active one goes back in the file.
   */
  reconcile(userId: string, file: string | null): Promise<string | null> {
    return this.serial(userId, () => this.reconcileNow(userId, file));
  }

  private async reconcileNow(userId: string, file: string | null): Promise<string | null> {
    if (file === null) return null; // signed out in agy
    const rows = await this.rows(userId);
    const active = rows.find((row) => row.active);
    const grant = agyGrant(file);
    let match: Row | undefined;
    let stored: string | null = null;
    for (const row of rows) {
      const text = this.open(userId, row);
      if (text !== null && agyGrant(text) === grant) { match = row; stored = text; break; }
    }
    if (!match) {
      // A login from before Floq kept several, or one made inside an agy terminal: it is the one in use.
      if (rows.length >= MAX_AGY_ACCOUNTS) return null;
      await this.setActive(userId, await this.insert(userId, file, rows.length ? `${UNNAMED} ${rows.length + 1}` : UNNAMED, null));
      return null;
    }
    if (stored !== file) await this.store(userId, match.id, file);
    if (match.active) return null;
    const wanted = active ? this.open(userId, active) : null;
    if (wanted !== null) return wanted;
    await this.setActive(userId, match.id);
    return null;
  }

  /**
   * Keep a login that just finished. The same account again renews it. `file` is agy's current token (null: signed out).
   * An added account waits in reserve; any other login becomes the active one, and the previous one is kept.
   */
  save(userId: string, login: { text: string; email: string | null; addAccount: boolean; file: string | null }): Promise<{ id: string; label: string; renewed: boolean; active: boolean }> {
    return this.serial(userId, async () => {
      await this.reconcileNow(userId, login.file);
      const rows = await this.rows(userId);
      const email = login.email?.toLowerCase() ?? null;
      const grant = agyGrant(login.text);
      const activeRow = rows.find((row) => row.active);
      const match = rows.find((row) => email !== null && row.email?.toLowerCase() === email)
        ?? rows.find((row) => { const text = this.open(userId, row); return text !== null && agyGrant(text) === grant; })
        // Signing in again to an account whose address was never known.
        ?? (!login.addAccount && activeRow && activeRow.email === null ? activeRow : undefined);
      let id: string;
      let label: string;
      if (match) {
        id = match.id;
        label = match.email === null && login.email && match.label.startsWith(UNNAMED) ? login.email : match.label;
        await this.pool.query("UPDATE antigravity_accounts SET data_enc = $3, email = COALESCE($4, email), label = $5 WHERE user_id = $1 AND id = $2", [userId, id, this.seal(userId, id, login.text), login.email, label]);
      } else {
        if (rows.length >= MAX_AGY_ACCOUNTS) throw badRequest(`At most ${MAX_AGY_ACCOUNTS} Google accounts can be connected`, "too_many_accounts");
        label = login.email ?? (rows.length ? `${UNNAMED} ${rows.length + 1}` : UNNAMED);
        id = await this.insert(userId, login.text, label, login.email);
      }
      const active = !login.addAccount || !activeRow || activeRow.id === id || login.file === null;
      if (active) await this.setActive(userId, id);
      log.info(match ? "agy_accounts.renewed" : "agy_accounts.added", { userId, id, active });
      return { id, label, renewed: Boolean(match), active };
    });
  }

  /** Make an account the one agy uses. Returns the text for its token file. */
  activate(userId: string, id: string, file: string | null): Promise<string> {
    return this.serial(userId, async () => {
      if (!ID.test(id)) throw notFound("Account not found");
      await this.reconcileNow(userId, file);
      const row = (await this.rows(userId)).find((candidate) => candidate.id === id);
      if (!row) throw notFound("Account not found");
      const text = this.open(userId, row);
      if (text === null) throw badRequest("Sign in to that Google account again", "account_signin_required");
      await this.setActive(userId, id);
      return text;
    });
  }

  /** Forget an account. `next` is the text for agy's file when the active one was removed; `last` means none is left. */
  remove(userId: string, id: string, file: string | null): Promise<{ last: boolean; next: string | null }> {
    return this.serial(userId, async () => {
      await this.reconcileNow(userId, file);
      const rows = await this.rows(userId);
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw notFound("Account not found");
      const rest = rows.filter((candidate) => candidate !== row);
      let next: string | null = null;
      if (row.active) {
        for (const candidate of rest) {
          next = this.open(userId, candidate);
          if (next !== null) { await this.setActive(userId, candidate.id); break; }
        }
      }
      await this.pool.query("DELETE FROM antigravity_accounts WHERE user_id = $1 AND id = $2", [userId, id]);
      return { last: rest.length === 0 || (row.active && next === null), next };
    });
  }

  async rename(userId: string, id: string, value: unknown): Promise<void> {
    const label = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (!label) throw badRequest("label is required");
    if ([...label].length > 40 || /[\u0000-\u001f\u007f<>]/.test(label)) throw badRequest("Label must be 40 characters or fewer, without control characters");
    const done = await this.pool.query("UPDATE antigravity_accounts SET label = $3 WHERE user_id = $1 AND id = $2", [userId, id, label]);
    if (!done.rowCount) throw notFound("Account not found");
  }

  reset(userId: string): Promise<void> {
    return this.serial(userId, async () => { await this.pool.query("DELETE FROM antigravity_accounts WHERE user_id = $1", [userId]); });
  }
}
