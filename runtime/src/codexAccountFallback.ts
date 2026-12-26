import { PRIMARY_CODEX_ACCOUNT } from "./credentials.js";
import { HttpError } from "./errors.js";
import { codexChainOf, MAX_SWAPS_PER_HOUR, providerName, type CodexStep, type FallbackOverride, type FallbackState, type ProviderStepKind, type ProviderSwitch, type UsageFallback } from "./fallback.js";
import { handoffPrompt } from "./handoff.js";
import { log } from "./logger.js";
import type { Session } from "./session.js";

const LIMIT_COOLDOWN_MS = 60 * 60_000;
/** A second limit this soon after a swap means that swap did not help. */
const INEFFECTIVE_WINDOW_MS = 10 * 60_000;
/** While every login is exhausted the failure is looked at again this often. */
const RETRY_MS = 60_000;
const MIN_COOLDOWN_MS = 5 * 60_000;
/** The user typed after the failure without starting a turn: wait until they stop before restarting the agent under them. */
const TYPING_QUIET_MS = 20_000;

type Destination = "claude" | ProviderStepKind;

/** The model of the latest turn (what "default" really resolved to), or null. */
export function codexActiveModel(text: string): string | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"turn_context"')) continue;
    try {
      const record = JSON.parse(lines[i]!);
      if (record?.type === "turn_context" && typeof record.payload?.model === "string") return record.payload.model;
    } catch { /* partial line */ }
  }
  return null;
}

/** The next lower ladder model, or null when the current one is unknown, off the ladder or already the lowest. */
export function nextCodexModel(ladder: string[], current: string | null): string | null {
  const at = current ? ladder.indexOf(current) : -1;
  return at < 0 ? null : ladder[at + 1] ?? null;
}

export interface CodexAgentContext {
  state: FallbackState | null;
  model: string | null;
  override: FallbackOverride;
  conversationId: string | null;
  title: string;
  parentId: string | null;
}

export interface CodexQuotaFailure {
  turnId: string;
  timestamp: number;
}

/** Only the latest turn can trigger recovery, via Codex's durable terminal error. */
export function codexQuotaFailure(text: string): CodexQuotaFailure | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!/"(?:task_complete|turn_complete|task_started|turn_started|turn_aborted|user_message|error)"/.test(line)) continue;
    try {
      const record = JSON.parse(line);
      if (record?.type !== "event_msg") continue;
      const payload = record.payload;
      if (["task_started", "turn_started", "turn_aborted", "user_message"].includes(payload?.type)) return null;
      if (payload?.type !== "task_complete" && payload?.type !== "turn_complete" && payload?.type !== "error") continue;
      const error = payload.type === "error" ? payload : payload.error;
      if (error?.codex_error_info !== "usage_limit_exceeded") return null;
      const timestamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
      // Codex CLI's durable error event omits turn_id; timestamp is unique and
      // remains stable across transcript reads for revalidation after restart.
      const turnId = typeof payload.turn_id === "string" && payload.turn_id ? payload.turn_id : `error:${record.timestamp}`;
      return Number.isFinite(timestamp) ? { turnId, timestamp } : null;
    } catch { /* Ignore a partial or malformed JSONL record. */ }
  }
  return null;
}

interface FallbackHost {
  readTranscript(session: Session, stamp?: string): { text: string; stamp: string } | null;
  settings(session: Session): Promise<UsageFallback | null>;
  listAccounts(userId: string): Promise<Array<{ id: string; state: string; label?: string }>>;
  hasRoom(userId: string, accountId: string): Promise<boolean>;
  switchAccount(session: Session, from: string, to: string, expectedLastInputAt: number): Promise<Session | null>;
  proceed(session: Session, failure: CodexQuotaFailure): Promise<void>;
  // The rest of the chain. Without them only the account step runs.
  context?(session: Session): Promise<CodexAgentContext | null>;
  /** Persist the badge state and arm the swap-back. */
  record?(session: { id: string; userId: string }, state: FallbackState | null): Promise<void>;
  /** When the limit of this login resets, or null when unknown. */
  resetsAt?(userId: string, accountId: string): Promise<string | null>;
  /** Relaunch on the same login and conversation with another model. */
  switchModel?(session: Session, model: string, expectedLastInputAt: number): Promise<Session | null>;
  destination?(userId: string, kind: Destination, model: string): Promise<{ model: string | null } | null>;
  handoff?(session: Session, to: Destination, n: number, previous: string | null): Promise<string>;
  switchProvider?(session: Session, to: ProviderSwitch, expectedLastInputAt: number): Promise<void>;
  /** Bring the Codex agent back after a destination failed to start. */
  resume?(session: Session): Promise<Session>;
  notifyParent?(userId: string, parentId: string, text: string): Promise<void>;
  /** Tell the user the whole chain is exhausted: which logins were skipped and why, and when they reset. */
  exhausted?(session: Session, text: string): Promise<void>;
}

interface LaunchState {
  stamp?: string;
  handledTurn?: string;
  /** Set while the chain found nothing: the same failure is re-examined from then on (an account may have reset or its usage read may have failed). */
  retryAt?: number;
  announced?: boolean;
  checking: boolean;
}

export class CodexAccountFallback {
  private readonly launches = new WeakMap<Session, LaunchState>();
  private readonly limitedUntil = new Map<string, number>();
  private readonly failedDestinations = new Map<string, Array<{ key: string; until: number }>>();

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
      const retrying = state.retryAt !== undefined && this.now() >= state.retryAt;
      // A pending retry re-reads the unchanged transcript: the stamp would hide it.
      const tail = this.host.readTranscript(session, retrying ? undefined : state.stamp);
      if (!tail) return;
      state.stamp = tail.stamp;
      const failure = codexQuotaFailure(tail.text);
      const lastInput = session.lastInputAt;
      if (!failure || failure.timestamp < session.startedAtMs) { state.retryAt = undefined; return; }
      // A submitted message starts a turn, and then this is no longer the latest failure. Anything else typed only postpones the recovery.
      if (lastInput > failure.timestamp && this.now() - lastInput < TYPING_QUIET_MS) { state.retryAt = lastInput + TYPING_QUIET_MS; return; }
      if (state.handledTurn === failure.turnId && !retrying) return;
      if (state.handledTurn !== failure.turnId) state.announced = false;
      state.handledTurn = failure.turnId;
      state.retryAt = undefined;
      const outcome = await this.recover(session, failure, lastInput, state);
      if (outcome === "exhausted") state.retryAt = this.now() + RETRY_MS;
      else if (typeof outcome === "number") state.retryAt = outcome;
      // Interrupted by typing halfway: look again once the user stops.
      else if (session.isAlive && session.lastInputAt !== lastInput) state.retryAt = session.lastInputAt + TYPING_QUIET_MS;
    } finally {
      state.checking = false;
    }
  }

  /** Walk the chain in the user's order until one step takes the work over. Nothing available leaves the agent as it is. A number is when to look again. */
  private async recover(session: Session, failure: CodexQuotaFailure, lastInput: number, launch: LaunchState): Promise<"done" | "exhausted" | number> {
    const { userId, id } = session;
    const from = session.codexAccountId ?? PRIMARY_CODEX_ACCOUNT;
    const key = (account: string) => `${userId}:${account}`;
    // The login that just hit its limit stays out until it resets (at most an hour: the usage read decides after that).
    const failedResetsAt = await this.host.resetsAt?.(userId, from).catch(() => null) ?? null;
    const untilReset = failedResetsAt ? Date.parse(failedResetsAt) - this.now() : NaN;
    this.limitedUntil.set(key(from), this.now() + (Number.isFinite(untilReset) ? Math.min(LIMIT_COOLDOWN_MS, Math.max(MIN_COOLDOWN_MS, untilReset)) : LIMIT_COOLDOWN_MS));
    const settings = await this.host.settings(session);
    if (!settings?.enabled) return "done";
    const ctx = await this.host.context?.(session) ?? { state: null, model: null, override: "default" as const, conversationId: null, title: "", parentId: null };
    if (ctx.override === "pause") return "done";
    const state = ctx.state;
    const skipped: Array<{ id: string; label?: string; why: string }> = [{ id: from, why: "hit its usage limit" }];
    // A Claude agent that fell back to Codex stays in the Claude chain: another Codex login, then the steps after Codex.
    const claudeOrigin = state?.origin.provider === "claude";
    const account = codexChainOf(settings).find((step) => step.kind === "account")!;
    let chain: CodexStep[] = claudeOrigin
      ? [account, ...settings.steps.filter((st): st is Extract<CodexStep, { kind: ProviderStepKind }> => st.kind === "opencode" || st.kind === "antigravity")]
      : codexChainOf(settings);
    if (ctx.override === "model") chain = chain.filter((step) => step.kind === "model");
    const fingerprint = (value: UsageFallback) => JSON.stringify([codexChainOf(value), value.steps]);
    const initial = fingerprint(settings);

    const now = this.now();
    const swaps = (state?.swaps ?? []).filter((at) => now - Date.parse(at) < 3_600_000);
    if (swaps.length >= MAX_SWAPS_PER_HOUR) {
      log.warn("fallback.codex_loop", { sessionId: id });
      // Not for good: once the oldest switch is an hour old there is room for another one.
      const again = Math.min(...swaps.map((at) => Date.parse(at))) + 3_600_000;
      if (!launch.announced) {
        launch.announced = true;
        await this.host.exhausted?.(session, `This Codex agent was moved ${swaps.length} times in an hour and hit a usage limit each time, so Floq stopped moving it. It tries again at ${new Date(again).toISOString().slice(11, 16)} UTC.`).catch(() => undefined);
        this.tellParent(ctx, userId, id, "it was moved too often in an hour and waits before the next try");
      }
      return again;
    }
    const ineffective = new Set(state?.ineffective ?? []);
    for (const dead of this.failedDestinations.get(id) ?? []) if (dead.until > now) ineffective.add(dead.key);
    if (state?.current.kind === "model" && swaps.length && now - Date.parse(swaps[swaps.length - 1]!) < INEFFECTIVE_WINDOW_MS) ineffective.add("model@codex");

    let current = session;
    let input = lastInput;
    const model = (state?.current.kind === "model" ? state.current.model : ctx.model) ?? codexActiveModel(this.host.readTranscript(session)?.text ?? "");
    const resetsAt = state ? state.resetsAt : await this.host.resetsAt?.(userId, from).catch(() => null) ?? null;
    const base: FallbackState = {
      ...(state ?? {
        origin: { provider: "codex", model: ctx.model, codexAccountId: from, conversationId: ctx.conversationId },
        current: { kind: "account", slot: from },
        scope: { window: "codex", family: null, slot: from },
        since: new Date(now).toISOString(),
      }),
      resetsAt,
      swaps,
      ineffective: [...ineffective],
    };
    const swapped = () => [...swaps, new Date(this.now()).toISOString()];
    /** The world is still the one the failure happened in: same process, no new input or turn, same settings. */
    const unchanged = async () => {
      const latestSettings = await this.host.settings(current);
      const latest = codexQuotaFailure(this.host.readTranscript(current)?.text ?? "");
      return Boolean(latestSettings?.enabled) && fingerprint(latestSettings!) === initial && latest?.turnId === failure.turnId
        && latest.timestamp === failure.timestamp && current.isAlive && current.lastInputAt === input;
    };

    for (const step of chain) {
      if (!step.enabled) continue;
      if (!current.isAlive || current.lastInputAt !== input) return "done";
      if (step.kind === "account") {
        const accounts = await this.host.listAccounts(userId);
        if (!accounts.some((entry) => entry.id === from)) continue;
        const labelOf = (accountId: string) => accounts.find((entry) => entry.id === accountId)?.label;
        const connected = new Set(accounts.filter((entry) => entry.state === "connected").map((entry) => entry.id));
        // The listed logins first, in the user's order; then any other one (e.g. linked since) that the user did not uncheck.
        const order = [...step.slots, ...[...connected].filter((entry) => !step.slots.includes(entry) && !step.excluded?.includes(entry))];
        for (const candidate of order) {
          if (!current.isAlive || current.lastInputAt !== input) return "done";
          if (candidate === from) continue;
          if (!connected.has(candidate)) { if (!skipped.some((entry) => entry.id === candidate)) skipped.push({ id: candidate, label: labelOf(candidate), why: "is not connected" }); continue; }
          if ((this.limitedUntil.get(key(candidate)) ?? 0) > this.now()) { skipped.push({ id: candidate, label: labelOf(candidate), why: "already hit its usage limit" }); continue; }
          if (!(await this.host.hasRoom(userId, candidate).catch(() => false))) { skipped.push({ id: candidate, label: labelOf(candidate), why: "has no usage left (or its usage could not be read)" }); continue; }
          if (!(await unchanged())) return "done";
          if ((this.limitedUntil.get(key(candidate)) ?? 0) > this.now()) continue;
          let resumed: Session | null;
          try {
            resumed = await this.host.switchAccount(current, from, candidate, input);
          } catch (error) {
            // The manager reports these errors before stopping the original launch, so another candidate is safe.
            if (error instanceof HttpError && ["invalid_codex_account", "provider_not_connected"].includes(error.code)) continue;
            throw error;
          }
          log.info("fallback.codex_account_switched", { sessionId: id, fromAccountId: from, accountId: candidate });
          // Rotating back onto the origin login and model is no fallback at all.
          const home = !claudeOrigin && candidate === base.origin.codexAccountId && base.current.kind !== "model";
          const label = accounts.find((entry) => entry.id === candidate)?.label;
          await this.host.record?.(resumed ?? { id, userId }, home ? null : { ...base, ...(claudeOrigin ? {} : { current: { kind: "account", slot: candidate, ...(label ? { label } : {}) } }), swaps: swapped() });
          this.tellParent(ctx, userId, id, "continuing on another Codex account");
          if (!resumed) {
            log.warn("fallback.codex_switched_not_live", { sessionId: id });
            return "done";
          }
          await this.host.proceed(resumed, failure);
          return "done";
        }
      } else if (step.kind === "model") {
        if (ineffective.has("model@codex") || !this.host.switchModel) continue;
        let candidate = nextCodexModel(step.ladder, model);
        while (candidate) {
          if (!(await unchanged())) return "done";
          let resumed: Session | null;
          try {
            resumed = await this.host.switchModel(current, candidate, input);
          } catch (error) {
            if (error instanceof HttpError && error.code === "invalid_model") {
              candidate = nextCodexModel(step.ladder, candidate);
              continue;
            }
            throw error;
          }
          log.info("fallback.codex_model", { sessionId: id, to: candidate });
          await this.host.record?.(resumed ?? { id, userId }, { ...base, current: { kind: "model", model: candidate }, swaps: swapped() });
          this.tellParent(ctx, userId, id, `now on ${candidate}`);
          if (!resumed) {
            log.warn("fallback.codex_switched_not_live", { sessionId: id });
            return "done";
          }
          await this.host.proceed(resumed, failure);
          return "done";
        }
      } else {
        const kind: Destination = step.kind;
        const mark = kind + "@codex";
        const { destination, handoff, switchProvider, record } = this.host;
        if (ineffective.has(mark) || !destination || !handoff || !switchProvider || !record) continue;
        const ready = await destination.call(this.host, userId, kind, step.model).catch(() => null);
        if (!ready || !(await unchanged())) continue;
        const path = await handoff.call(this.host, current, kind, (base.handoffs?.length ?? 0) + 1, base.handoffs?.at(-1) ?? null);
        if (!(await unchanged())) return "done";
        await record.call(this.host, current, {
          ...base,
          current: { kind, ...(ready.model ? { model: ready.model } : {}) },
          ...(claudeOrigin ? { stashedConversationId: ctx.conversationId } : {}),
          handoffs: [...(base.handoffs ?? []), path],
          swaps: swapped(),
        });
        try {
          await switchProvider.call(this.host, current, { provider: kind, model: ready.model, prompt: handoffPrompt(path, "Codex"), conversation: null }, input);
        } catch (error) {
          if ((error instanceof HttpError && error.code === "session_busy") || !current.isAlive || current.lastInputAt !== input) {
            await record.call(this.host, current, state ?? null);
            return "done";
          }
          log.warn("fallback.codex_destination_failed", { sessionId: id, to: kind, code: error instanceof HttpError ? error.code : "unknown" });
          ineffective.add(mark);
          base.ineffective = [...ineffective];
          this.failedDestinations.set(id, [...(this.failedDestinations.get(id) ?? []), { key: mark, until: this.now() + LIMIT_COOLDOWN_MS }]);
          await record.call(this.host, current, state ? { ...state, ineffective: [...ineffective] } : null);
          if (!this.host.resume) return "done";
          current = await this.host.resume(current);
          input = current.lastInputAt;
          continue;
        }
        log.info("fallback.codex_destination", { sessionId: id, to: kind, model: ready.model });
        this.tellParent(ctx, userId, id, `continuing on ${providerName(kind)} (a new conversation from a handoff file)`);
        return "done";
      }
    }
    return this.announceExhausted(current, launch, skipped, ctx, failure);
  }

/** Nothing took the work over: say which logins were skipped and when they reset, once per failure. */
  private async announceExhausted(session: Session, launch: LaunchState, skipped: Array<{ id: string; label?: string; why: string }>, ctx: CodexAgentContext, failure: CodexQuotaFailure): Promise<"exhausted"> {
    if (launch.announced) return "exhausted";
    launch.announced = true;
    const parts: string[] = [];
    for (const entry of skipped) {
      const resets = await this.host.resetsAt?.(session.userId, entry.id).catch(() => null) ?? null;
      parts.push(`${entry.label ?? entry.id} ${entry.why}${resets ? ` (resets ${resets})` : ""}`);
    }
    const text = `Codex usage limit: no other Codex account has room, so the agent stays stopped: ${parts.join("; ")}. Floq keeps checking and continues on the first account with room.`;
    log.warn("fallback.codex_exhausted", { sessionId: session.id, turn: failure.turnId, accounts: skipped.map((entry) => entry.id), reasons: skipped.map((entry) => entry.why) });
    await this.host.exhausted?.(session, text).catch(() => undefined);
    this.tellParent(ctx, session.userId, session.id, "every Codex account is at its usage limit");
    return "exhausted";
  }

  private tellParent(ctx: CodexAgentContext, userId: string, id: string, what: string): void {
    if (!ctx.parentId) return;
    void this.host.notifyParent?.(userId, ctx.parentId, `[Floq] Your subagent ${ctx.title} (${id}) hit a Codex usage limit: ${what}.`).catch(() => undefined);
  }
}
