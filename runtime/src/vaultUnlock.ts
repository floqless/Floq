import { randomBytes } from "node:crypto";
import { HttpError } from "./errors.js";

const UNLOCK_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 60_000;

interface Grant { userId: string; authSessionId: string; expiresAt: number }

/**
 * Lets the owner read their own vault values in the app. Being signed in is not enough: the account password is asked
 * again and buys a short in-memory grant, tied to that one sign-in. Agent (per-session) tokens never reach this: they
 * are not accepted on /v1, and there is no /internal route for it.
 */
export class VaultUnlock {
  private readonly grants = new Map<string, Grant>();
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** `verify` answers whether the password is right. Attempts are counted before it runs, so parallel guesses do not slip through. */
  async unlock(userId: string, authSessionId: string, verify: () => Promise<boolean>): Promise<{ unlockToken: string; expiresAt: string }> {
    const at = this.now();
    const recent = (this.attempts.get(userId) ?? []).filter((t) => at - t < ATTEMPT_WINDOW_MS);
    if (recent.length >= MAX_ATTEMPTS) throw new HttpError(429, "rate_limited", "Too many attempts. Wait a minute and try again.");
    this.attempts.set(userId, [...recent, at]);
    if (!(await verify())) throw new HttpError(403, "wrong_password", "That is not your account password.");
    this.attempts.delete(userId);
    for (const [token, grant] of this.grants) if (grant.expiresAt <= at) this.grants.delete(token);
    const unlockToken = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + UNLOCK_MS;
    this.grants.set(unlockToken, { userId, authSessionId, expiresAt });
    return { unlockToken, expiresAt: new Date(expiresAt).toISOString() };
  }

  require(userId: string, authSessionId: string, token: unknown): void {
    const grant = typeof token === "string" ? this.grants.get(token) : undefined;
    if (!grant || grant.userId !== userId || grant.authSessionId !== authSessionId || grant.expiresAt <= this.now()) {
      throw new HttpError(403, "vault_locked", "Enter your password to see this value.");
    }
  }
}
