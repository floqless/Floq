import { PRIMARY_CODEX_ACCOUNT } from "./credentials.js";
import { HttpError } from "./errors.js";
import type { UsageFallback } from "./fallback.js";
import { log } from "./logger.js";
import type { Session } from "./session.js";

const LIMIT_COOLDOWN_MS = 60 * 60_000;

export interface CodexQuotaFailure {
  turnId: string;
  timestamp: number;
}

/** Only the latest turn can trigger recovery, via Codex's durable terminal error. */
export function codexQuotaFailure(text: string): CodexQuotaFailure | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!/"(?:task_complete|turn_complete|task_started|turn_started|turn_aborted|user_message)"/.test(line)) continue;
    try {
      const record = JSON.parse(line);
      if (record?.type !== "event_msg") continue;
      const payload = record.payload;
      if (["task_started", "turn_started", "turn_aborted", "user_message"].includes(payload?.type)) return null;
      if (payload?.type !== "task_complete" && payload?.type !== "turn_complete") continue;
      if (payload.error?.codex_error_info !== "usage_limit_exceeded" || typeof payload.turn_id !== "string" || !payload.turn_id) return null;
      const timestamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
      return Number.isFinite(timestamp) ? { turnId: payload.turn_id, timestamp } : null;
    } catch { /* Ignore a partial or malformed JSONL record. */ }
  }
  return null;
}

interface FallbackHost {
  readTranscript(session: Session, stamp?: string): { text: string; stamp: string } | null;
  settings(session: Session): Promise<UsageFallback | null>;
  listAccounts(userId: string): Promise<Array<{ id: string; state: string }>>;
  hasRoom(userId: string, accountId: string): Promise<boolean>;
  switchAccount(session: Session, from: string, to: string, expectedLastInputAt: number): Promise<Session>;
  proceed(session: Session, failure: CodexQuotaFailure): Promise<void>;
}

interface LaunchState {
  stamp?: string;
  handledTurn?: string;
  checking: boolean;
}

export class CodexAccountFallback {
  private readonly launches = new WeakMap<Session, LaunchState>();
  private readonly limitedUntil = new Map<string, number>();

  constructor(private readonly host: FallbackHost, private readonly now = Date.now) {}

  sweep(sessions: Iterable<Session>): void {
    const now = this.now();
    for (const [key, until] of this.limitedUntil) {
      if (until <= now) this.limitedUntil.delete(key);
    }
    for (const session of sessions) void this.inspect(session).catch((error) => {
      log.warn("fallback.codex_account_failed", { sessionId: session.id, code: error instanceof HttpError ? error.code : "unknown" });
    });
  }

  async inspect(session: Session): Promise<void> {
    if (session.provider !== "codex" || !session.isAlive) return;
    const state = this.launches.get(session) ?? { checking: false };
    if (state.checking) return;
    this.launches.set(session, state);
    state.checking = true;
    try {
      const tail = this.host.readTranscript(session, state.stamp);
      if (!tail) return;
      state.stamp = tail.stamp;
      const failure = codexQuotaFailure(tail.text);
      const lastInput = session.lastInputAt;
      if (!failure || failure.timestamp < Math.max(session.startedAtMs, lastInput) || state.handledTurn === failure.turnId) return;
      state.handledTurn = failure.turnId;
      await this.recover(session, failure, lastInput);
    } finally {
      state.checking = false;
    }
  }

  private async recover(session: Session, failure: CodexQuotaFailure, lastInput: number): Promise<void> {
    const { userId, id } = session;
    const from = session.codexAccountId ?? PRIMARY_CODEX_ACCOUNT;
    const key = (account: string) => `${userId}:${account}`;
    this.limitedUntil.set(key(from), this.now() + LIMIT_COOLDOWN_MS);
    const settings = await this.host.settings(session);
    if (!settings?.enabled || settings.codexAccounts?.enabled === false) return;
    const accounts = await this.host.listAccounts(userId);
    if (!accounts.some((account) => account.id === from)) return;
    const connected = new Set(accounts.filter((account) => account.state === "connected").map((account) => account.id));
    const preferences = settings.codexAccounts?.slots ?? [];
    const order = preferences.length ? preferences : connected;
    for (const account of order) {
      if (!session.isAlive || session.lastInputAt !== lastInput) return;
      if (account === from || !connected.has(account) || (this.limitedUntil.get(key(account)) ?? 0) > this.now()) continue;
      if (!(await this.host.hasRoom(userId, account).catch(() => false))) continue;
      const current = await this.host.settings(session);
      const latest = codexQuotaFailure(this.host.readTranscript(session)?.text ?? "");
      if (!current?.enabled || current.codexAccounts?.enabled === false || latest?.turnId !== failure.turnId || latest.timestamp !== failure.timestamp
        || (current.codexAccounts?.slots ?? []).join(",") !== preferences.join(",")
        || !session.isAlive || session.lastInputAt !== lastInput) return;
      if ((this.limitedUntil.get(key(account)) ?? 0) > this.now()) continue;
      let resumed: Session;
      try {
        resumed = await this.host.switchAccount(session, from, account, lastInput);
      } catch (error) {
        // The manager reports these errors before stopping the original launch, so another candidate is safe.
        if (error instanceof HttpError && ["invalid_codex_account", "provider_not_connected"].includes(error.code)) continue;
        throw error;
      }
      log.info("fallback.codex_account_switched", { sessionId: id, fromAccountId: from, accountId: account });
      await this.host.proceed(resumed, failure);
      return;
    }
  }
}
