import assert from "node:assert/strict";
import test from "node:test";
import { CodexAccountFallback, codexActiveModel, codexQuotaFailure, nextCodexModel } from "../dist/codexAccountFallback.js";
import { HttpError } from "../dist/errors.js";
import { codexChainOf, DEFAULT_CODEX_LADDER, defaultUsageFallback, parseUsageFallback, reconcileCodexAccounts, type CodexStep, type FallbackState, type ProviderSwitch } from "../dist/fallback.js";
import { SessionManager } from "../dist/manager.js";
import { PASTE_END, PASTE_START } from "../dist/messageDelivery.js";
import type { Session } from "../dist/session.js";
import { UsageService } from "../dist/usage.js";

const now = Date.parse("2026-12-14T10:30:00Z");
const second = "a1234567-0000-4000-8000-000000000001";
const third = "a1234567-0000-4000-8000-000000000002";

function failedTurn(turnId = "turn-1", timestamp = now, code = "usage_limit_exceeded") {
  return JSON.stringify({ timestamp: new Date(timestamp).toISOString(), type: "event_msg", payload: {
    type: "task_complete", turn_id: turnId, error: { codex_error_info: code },
  } });
}

test("recognizes only the latest turn's structured usage-limit error", () => {
  const event = failedTurn();
  const record = (type: string, data = {}) => JSON.stringify({ type: "event_msg", payload: { type, ...data } });
  assert.deepEqual(codexQuotaFailure(`partial row\n${event}\n${record("token_count")}\n`), { turnId: "turn-1", timestamp: now });
  assert.equal(codexQuotaFailure(failedTurn("turn-2", now, "response_too_many_failed_attempts")), null);
  assert.equal(codexQuotaFailure(record("agent_message", { message: event })), null);
  for (const type of ["task_started", "task_complete", "turn_aborted", "user_message"]) {
    assert.equal(codexQuotaFailure(`${event}\n${record(type)}`), null);
  }
});

test("inspect switches accounts for the current Codex CLI usage-limit error event", async () => {
  const f = fixture();
  // Current Codex CLI writes the rejection as event_msg/error with the diagnostic
  // beside the user-facing message, rather than task_complete/error.
  f.transcript.text = JSON.stringify({ timestamp: new Date(now).toISOString(), type: "event_msg", payload: {
    type: "error", message: "You've hit your usage limit. Upgrade to Pro or try again at 11:00 AM.", codex_error_info: "usage_limit_exceeded",
  } });
  await f.service.inspect(f.started);
  assert.deepEqual(f.calls, { checked: [second], switches: [second], proceeded: [second] });
});

test("accepts independent Codex account preferences and preserves legacy settings", () => {
  const legacy = defaultUsageFallback();
  assert.deepEqual(parseUsageFallback(legacy), legacy);
  const ordered = { ...legacy, codexAccounts: { enabled: false, slots: [second, "primary"] } };
  assert.deepEqual(parseUsageFallback(ordered), ordered);
  for (const slots of [[second, second], ["acct_12345678"], ["unknown"]]) {
    assert.throws(() => parseUsageFallback({ ...legacy, codexAccounts: { enabled: true, slots } }));
  }
});

function fixture() {
  const calls = { checked: [] as string[], switches: [] as string[], proceeded: [] as string[] };
  const source = { id: "same-agent", userId: "user", provider: "codex", codexAccountId: "primary", startedAtMs: now - 1_000, lastInputAt: now - 100, isAlive: true };
  const started = source as unknown as Session;
  const settings = defaultUsageFallback();
  const transcript = { stamp: "1", text: failedTurn() };
  const accounts = ["primary", second, third].map((id) => ({ id, state: "connected" }));
  const host: ConstructorParameters<typeof CodexAccountFallback>[0] = {
    readTranscript: (_session, previous) => transcript.stamp === previous ? null : transcript,
    settings: async () => settings,
    listAccounts: async () => accounts,
    hasRoom: async (_user, id) => { calls.checked.push(id); return true; },
    switchAccount: async (session, _from, id, input) => {
      assert.equal(session.id, source.id);
      assert.equal(input, session.lastInputAt);
      calls.switches.push(id);
      return { ...source, codexAccountId: id, startedAtMs: now + 1 } as unknown as Session;
    },
    proceed: async (session, failure) => {
      assert.equal(session.id, source.id);
      assert.ok(session.codexAccountId);
      assert.ok(failure.turnId === "turn-1" || failure.turnId === `error:${new Date(now).toISOString()}`);
      calls.proceeded.push(session.codexAccountId);
    },
  };
  return { calls, source, started, settings, transcript, accounts, host, service: new CodexAccountFallback(host, () => now + 500) };
}

test("skips stale and disconnected preferences and resumes on the first eligible account once", async () => {
  const { service, calls, started, accounts, settings, transcript } = fixture();
  settings.codexAccounts = { enabled: true, slots: ["missing", third, second, "primary"] };
  accounts[2]!.state = "disconnected";
  await Promise.all([service.inspect(started), service.inspect(started)]);
  transcript.stamp = "2";
  await service.inspect(started);
  assert.deepEqual(calls, { checked: [second], switches: [second], proceeded: [second] });
});

test("skips exhausted, unreadable and disconnected candidates without retrying a restart", async () => {
  const { service, calls, started, host, accounts } = fixture();
  accounts.push({ id: "unreadable", state: "connected" }, { id: "available", state: "connected" });
  host.hasRoom = async (_user, id) => {
    calls.checked.push(id);
    if (id === "unreadable") throw new Error("Usage unavailable");
    return id !== second;
  };
  const originalSwitch = host.switchAccount;
  host.switchAccount = async (session, from, id, input) => {
    if (id === third) throw new HttpError(409, "provider_not_connected", "Disconnected since the lookup");
    return originalSwitch(session, from, id, input);
  };
  await service.inspect(started);
  assert.deepEqual(calls, { checked: [second, third, "unreadable", "available"], switches: ["available"], proceeded: ["available"] });
});

test("connected accounts missing from the user's order are still tried, after the listed ones", async () => {
  const { service, calls, started, settings, host } = fixture();
  settings.codexAccounts = { enabled: true, slots: [third, "primary"] };
  host.hasRoom = async (_user, id) => { calls.checked.push(id); return id === second; };
  await service.inspect(started);
  assert.deepEqual(calls.checked, [third, second]);
  assert.deepEqual(calls.switches, [second]);
});

test("unchecked accounts are never tried; a login in neither list still is", async () => {
  const { service, calls, started, settings, host } = fixture();
  settings.codexChain = { steps: [{ kind: "account", enabled: true, slots: ["primary"], excluded: [second] }] };
  host.hasRoom = async (_user, id) => { calls.checked.push(id); return true; };
  await service.inspect(started);
  assert.deepEqual(calls.checked, [third]);
  assert.deepEqual(calls.switches, [third]);
});

test("excluded accounts are parsed, survive an older client's edit and never contradict the order", () => {
  const base = defaultUsageFallback();
  const account = (value: ReturnType<typeof parseUsageFallback>) => value.codexChain!.steps.find((step) => step.kind === "account");
  const parsed = parseUsageFallback({ ...base, codexChain: { steps: [{ kind: "account", enabled: true, slots: [third], excluded: [second, third] }] } });
  assert.deepEqual(account(parsed), { kind: "account", enabled: true, slots: [third], excluded: [second] });
  assert.ok(!("excluded" in account(parseUsageFallback({ ...base, codexChain: { steps: [] } }))!));
  assert.throws(() => parseUsageFallback({ ...base, codexChain: { steps: [{ kind: "account", enabled: true, slots: [], excluded: ["x"] }] } }), /excluded/);
  const older = reconcileCodexAccounts({ ...parsed, codexAccounts: { enabled: false, slots: [third] } }, parsed);
  assert.deepEqual(account(parseUsageFallback(older)), { kind: "account", enabled: false, slots: [third], excluded: [second] });
});

test("honors global disable, account disable and per-agent override", async () => {
  for (const configure of [
    (f: ReturnType<typeof fixture>) => { f.settings.enabled = false; },
    (f: ReturnType<typeof fixture>) => { f.settings.codexAccounts = { enabled: false, slots: [] }; },
    (f: ReturnType<typeof fixture>) => { f.host.settings = async () => null; },
  ]) {
    const f = fixture();
    configure(f);
    await f.service.inspect(f.started);
    assert.deepEqual(f.calls.checked, []);
  }
});

test("ignores an earlier launch's quota error and yields to new input during the usage fetch", async () => {
  const { service, calls, started, source, transcript, host } = fixture();
  transcript.text = failedTurn("old-turn", now - 2_000);
  await service.inspect(started);
  assert.deepEqual(calls.checked, []);
  transcript.text = failedTurn();
  transcript.stamp = "2";
  host.hasRoom = async () => { source.lastInputAt = now + 1; return true; };
  await service.inspect(started);
  assert.deepEqual(calls.switches, []);
});

test("something typed after the limit only postpones the swap: it happens once the user stops, without a new turn", async () => {
  const { calls, started, source, host } = fixture();
  let clock = now + 5_000;
  const service = new CodexAccountFallback(host, () => clock);
  source.lastInputAt = now + 4_000;
  await service.inspect(started);
  assert.deepEqual(calls.switches, [], "not while the user is typing");
  clock = now + 10_000;
  await service.inspect(started);
  assert.deepEqual(calls.switches, []);
  clock = now + 24_001;
  await service.inspect(started);
  assert.deepEqual(calls.switches, [second], "the unchanged transcript is read again");
});

test("does not rotate back to an account that just hit a confirmed limit", async () => {
  const { service, calls, started, source, host, transcript } = fixture();
  host.proceed = async () => {};
  await service.inspect(started);
  transcript.text = failedTurn("turn-2", now + 200);
  transcript.stamp = "2";
  await service.inspect({ ...source, codexAccountId: second, startedAtMs: now + 100, lastInputAt: now + 110 } as unknown as Session);
  assert.deepEqual(calls.switches, [second, third]);
});

test("proceed writes once to the resumed, idle Codex process and yields to manual input or a newer turn", async () => {
  const { source } = fixture();
  const writes: string[] = [];
  const replacement = { ...source, codexAccountId: second, startedAtMs: now + 100, lastInputAt: now + 100, write: (data: string) => writes.push(data) };
  let text = failedTurn();
  const manager = Object.assign(Object.create(SessionManager.prototype) as SessionManager, {
    codexFallbackContinued: new WeakSet(),
    readCodexFallbackTranscript: () => ({ text, stamp: "stamp" }),
  });
  const failure = { turnId: "turn-1", timestamp: now };
  const send = (target = replacement) => manager.proceedAfterCodexFallback(target as unknown as Session, failure);
  await send({ ...replacement, lastInputAt: now + 101 });
  await send({ ...replacement, isAlive: false });
  text += '\n{"type":"event_msg","payload":{"type":"task_started","turn_id":"new"}}';
  await send();
  assert.deepEqual(writes, []);
  text = failedTurn();
  await Promise.all([send(), send()]);
  assert.deepEqual(writes, [PASTE_START + "[Floq] Please continue the last request that was interrupted by the usage limit." + PASTE_END + "\r"]);
});

test("usage checks the requested linked credential and respects the provider's limit flags", async (t) => {
  const reads: Array<string | undefined> = [];
  const broker = {
    refresh: async (_user, _provider, _force, accountId) => reads.push(accountId),
    get: async (_user, _provider, _db, accountId) => {
      reads.push(accountId);
      return accountId === second ? { tokens: { access_token: "linked-fixture", refresh_token: "refresh-fixture", account_id: "linked-provider-id" } } : null;
    },
  };
  let limits: Record<string, unknown> = { allowed: true, primary_window: { used_percent: 25 } };
  const fetch = t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init?.headers?.Authorization, "Bearer linked-fixture");
    assert.equal(init?.headers?.["chatgpt-account-id"], "linked-provider-id");
    return new Response(JSON.stringify({ rate_limit: limits }));
  });
  const usage = new UsageService(broker as never);
  assert.deepEqual(await Promise.all([usage.codexAccountHasRoom("user", second), usage.codexAccountHasRoom("user", second)]), [true, true]);
  assert.deepEqual(reads, [second, second]);
  assert.equal(fetch.mock.callCount(), 1);
  limits = { ...limits, limit_reached: true };
  assert.equal(await usage.codexAccountHasRoom("user", second), false);
  limits = { ...limits, limit_reached: false, secondary_window: { used_percent: 100 } };
  assert.equal(await usage.codexAccountHasRoom("user", second), false);
  limits = { allowed: true };
  assert.equal(await usage.codexAccountHasRoom("user", second), false);
  assert.equal(await usage.codexAccountHasRoom("user", third), false);
  assert.equal(fetch.mock.callCount(), 4);
});

const turnContext = (model: string) => JSON.stringify({ type: "turn_context", payload: { model } });

/** A chain fixture: the listed Codex steps enabled, in order, with every port of the full chain faked. */
function chainFixture(kinds: Array<CodexStep["kind"]>, options: { ready?: string[]; room?: boolean; failSwitch?: string[]; model?: string | null; state?: FallbackState | null; override?: "default" | "model" | "pause" } = {}) {
  const f = fixture();
  const all = codexChainOf(f.settings);
  f.settings.codexChain = { steps: [...kinds.map((k) => ({ ...all.find((s) => s.kind === k)!, enabled: true })), ...all.filter((s) => !kinds.includes(s.kind)).map((s) => ({ ...s, enabled: false }))] as CodexStep[] };
  const log: string[] = [];
  const recorded: Array<FallbackState | null> = [];
  const sent: ProviderSwitch[] = [];
  Object.assign(f.host, {
    hasRoom: async () => options.room ?? true,
    context: async () => ({ state: options.state ?? null, model: options.model === undefined ? "gpt-6.2-sol" : options.model, override: options.override ?? "default", conversationId: "conv-1", title: "t", parentId: "parent" }),
    record: async (_s: { id: string; userId: string }, state: FallbackState | null) => { recorded.push(state); },
    resetsAt: async () => new Date(now + 3600_000).toISOString(),
    switchModel: async (session: Session, model: string) => { log.push("model:" + model); return session; },
    destination: async (_u: string, kind: string) => ((options.ready ?? []).includes(kind) ? { model: null } : null),
    handoff: async (_s: Session, kind: string, n: number) => "/h/" + kind + "-" + n + ".md",
    switchProvider: async (_s: Session, to: ProviderSwitch) => { log.push("switch:" + to.provider); if (options.failSwitch?.includes(to.provider)) throw new Error("no start"); sent.push(to); },
    resume: async () => { log.push("resume"); return f.started; },
    notifyParent: async () => { log.push("parent"); },
  });
  return { ...f, log, recorded, sent };
}

test("model ladder: only a known model strictly higher than the lowest moves down; the transcript names a default model", () => {
  const ladder = [...DEFAULT_CODEX_LADDER];
  assert.equal(nextCodexModel(ladder, "gpt-6.2-sol"), "gpt-6.1-terra");
  for (const current of ["gpt-6-luna", "something-else", null]) assert.equal(nextCodexModel(ladder, current), null);
  assert.equal(codexActiveModel(turnContext("gpt-6.3-astra") + "\n" + turnContext("gpt-6.2-sol") + "\nbroken"), "gpt-6.2-sol");
});

test("chain walks the user's order: model step relaunches on the same login, records state and continues the turn", async () => {
  const f = chainFixture(["model", "account"]);
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["model:gpt-6.1-terra", "parent"]);
  assert.deepEqual(f.calls.switches, []);
  assert.deepEqual(f.calls.proceeded, ["primary"]);
  assert.deepEqual(f.recorded[0]!.current, { kind: "model", model: "gpt-6.1-terra" });
  assert.deepEqual(f.recorded[0]!.origin, { provider: "codex", model: "gpt-6.2-sol", codexAccountId: "primary", conversationId: "conv-1" });
  assert.equal(f.recorded[0]!.swaps.length, 1);
});

test("an account rotation records the origin login so it can swap back", async () => {
  const f = chainFixture(["account", "model"]);
  await f.service.inspect(f.started);
  assert.deepEqual(f.calls.switches, [second]);
  assert.deepEqual(f.recorded[0]!.current, { kind: "account", slot: second });
  assert.equal(f.recorded[0]!.origin.codexAccountId, "primary");
});

test("a switch whose replacement is not live still logs, records, tells the parent and skips proceed", async () => {
  const f = chainFixture(["account", "model"]);
  f.host.switchAccount = async (_session, _from, id) => { f.calls.switches.push(id); return null; };
  const { log } = await import("../dist/logger.js");
  const infos: unknown[] = [];
  const warnings: unknown[] = [];
  const originalInfo = log.info;
  const originalWarn = log.warn;
  log.info = ((event: string, fields?: unknown) => { infos.push([event, fields]); }) as typeof log.info;
  log.warn = ((event: string, fields?: unknown) => { warnings.push([event, fields]); }) as typeof log.warn;
  try {
    await f.service.inspect(f.started);
  } finally {
    log.info = originalInfo;
    log.warn = originalWarn;
  }
  assert.deepEqual(f.calls.switches, [second]);
  assert.deepEqual(f.calls.proceeded, [], "proceed is skipped when the replacement is not live");
  assert.ok(infos.some(([event, fields]) => event === "fallback.codex_account_switched" && JSON.stringify(fields) === JSON.stringify({ sessionId: "same-agent", fromAccountId: "primary", accountId: second })));
  assert.ok(warnings.some(([event, fields]) => event === "fallback.codex_switched_not_live" && JSON.stringify(fields) === JSON.stringify({ sessionId: "same-agent" })));
  assert.equal(f.recorded.length, 1, "fallback state is still recorded");
  assert.deepEqual(f.recorded[0]!.current, { kind: "account", slot: second });
  assert.deepEqual(f.log, ["parent"]);
});

test("each unavailable step is skipped; the first ready destination gets a fresh conversation with a handoff", async () => {
  const f = chainFixture(["account", "model", "claude", "opencode", "antigravity"], { room: false, model: "gpt-6-luna", ready: ["antigravity"] });
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["switch:antigravity", "parent"]);
  assert.equal(f.sent[0]!.conversation, null);
  assert.match(f.sent[0]!.prompt!, /from a Codex agent.*\/h\/antigravity-1\.md/);
  assert.equal(f.recorded[0]!.current.kind, "antigravity");
  assert.deepEqual(f.calls.proceeded, [], "the handoff prompt is the next message");
  const none = chainFixture(["claude", "opencode"], {});
  await none.service.inspect(none.started);
  assert.deepEqual([none.log, none.recorded], [["parent"], []], "nothing took over: only the parent is told that every login is exhausted");
});

test("a destination that fails to start is marked ineffective, the agent comes back and the next step is tried", async () => {
  const f = chainFixture(["claude", "opencode"], { ready: ["claude", "opencode"], failSwitch: ["claude"] });
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["switch:claude", "resume", "switch:opencode", "parent"]);
  assert.equal(f.recorded[1], null, "nothing to show while the agent is back on its own");
  assert.deepEqual(f.recorded.at(-1)!.ineffective, ["claude@codex"]);
});

test("loop guard, repeated limit after a model step, pause and model-only overrides", async () => {
  const recent = (n: number) => Array.from({ length: n }, () => new Date(now - 60_000).toISOString());
  const state = (swaps: string[], kind: "model" | "account", model?: string): FallbackState => ({ origin: { provider: "codex", model: "gpt-6.3-astra", codexAccountId: "primary" }, current: { kind, ...(model ? { model } : {}) }, scope: { window: "codex", family: null }, resetsAt: null, since: "", swaps, ineffective: [] });
  const loop = chainFixture(["account", "model"], { state: state(recent(4), "account") });
  await loop.service.inspect(loop.started);
  assert.deepEqual([loop.log, loop.calls.switches], [["parent"], []]);
  const again = chainFixture(["model", "claude"], { state: state(recent(1), "model", "gpt-6.2-sol"), ready: ["claude"] });
  await again.service.inspect(again.started);
  assert.deepEqual(again.log, ["switch:claude", "parent"], "a lower model did not help: move on");
  const paused = chainFixture(["account"], { override: "pause" });
  await paused.service.inspect(paused.started);
  assert.deepEqual(paused.calls.checked, []);
  const modelOnly = chainFixture(["account", "claude", "model"], { override: "model", ready: ["claude"] });
  await modelOnly.service.inspect(modelOnly.started);
  assert.deepEqual(modelOnly.log, ["model:gpt-6.1-terra", "parent"]);
});

test("the loop guard tells the user once and tries again when the oldest switch is an hour old", async () => {
  const f = fixture();
  const said: string[] = [];
  let clock = now;
  let swaps = Array.from({ length: 4 }, (_, i) => new Date(now - (i + 1) * 10 * 60_000).toISOString());
  const service = new CodexAccountFallback(Object.assign(f.host, {
    context: async () => ({ state: { origin: { provider: "codex", model: null, codexAccountId: "primary" }, current: { kind: "account" }, scope: { window: "codex", family: null }, resetsAt: null, since: "", swaps, ineffective: [] } as FallbackState, model: null, override: "default" as const, conversationId: null, title: "t", parentId: null }),
    exhausted: async (_s: Session, text: string) => { said.push(text); },
  }), () => clock);
  await service.inspect(f.started);
  clock = now + 10 * 60_000;
  await service.inspect(f.started);
  assert.deepEqual([f.calls.switches, said.length], [[], 1], "still inside the hour: nothing moves and it is said once");
  assert.match(said[0]!, /moved 4 times in an hour/);
  clock = now + 21 * 60_000;
  await service.inspect(f.started);
  assert.deepEqual(f.calls.switches, [second], "the oldest switch no longer counts");
});

test("a Claude agent limited on Codex rotates logins, then takes only the Claude chain's steps after Codex", async () => {
  const state: FallbackState = { origin: { provider: "claude", model: "opus" }, current: { kind: "codex" }, scope: { window: "five_hour", family: null }, resetsAt: null, since: "", swaps: [], ineffective: [] };
  const f = chainFixture(["claude", "model", "account"], { state, room: false, ready: ["claude", "opencode"] });
  f.settings.steps.find((s) => s.kind === "opencode")!.enabled = true;
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["switch:opencode", "parent"]);
  assert.equal(f.recorded[0]!.origin.provider, "claude");
  assert.equal(f.recorded[0]!.stashedConversationId, "conv-1");
});

test("session_busy on destination switch aborts immediately without marking destination ineffective, resuming, or advancing to the next step", async () => {
  const f = chainFixture(["claude", "opencode"], { ready: ["claude", "opencode"] });
  f.host.switchProvider = async () => {
    f.log.push("switch:claude:busy");
    throw new HttpError(409, "session_busy", "The agent's process or input changed.");
  };
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["switch:claude:busy"], "no resume and no fallthrough to opencode");
  assert.deepEqual(f.recorded, [f.recorded[0]!, null], "optimistic fallback state is reverted");
  // A subsequent inspect (new turn failure) still attempts claude rather than treating it as ineffective.
  f.transcript.text = failedTurn("turn-2", now + 200);
  f.transcript.stamp = "2";
  const fSent: ProviderSwitch[] = [];
  f.host.switchProvider = async (_s, to) => { f.log.push("switch:" + to.provider); fSent.push(to); };
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["switch:claude:busy", "switch:claude", "parent"]);
  assert.equal(fSent[0]!.provider, "claude");
});

test("model ladder walks past entries that fail with invalid_model until one succeeds", async () => {
  const f = chainFixture(["model", "claude"], { model: "gpt-6.2-sol", ready: ["claude"] });
  f.host.switchModel = async (session, model) => {
    f.log.push("try:" + model);
    if (model === "gpt-6.1-terra") throw new HttpError(400, "invalid_model", "Unknown model");
    return session;
  };
  await f.service.inspect(f.started);
  assert.deepEqual(f.log, ["try:gpt-6.1-terra", "try:gpt-6-luna", "parent"]);
  assert.deepEqual(f.recorded[0]!.current, { kind: "model", model: "gpt-6-luna" });
  assert.deepEqual(f.calls.proceeded, ["primary"]);
});

test("a second limit on the account it switched to keeps switching to the next login", async () => {
  const { service, calls, started, host } = fixture();
  await service.inspect(started);
  assert.deepEqual(calls.switches, [second]);
  // The resumed launch (new process, same agent) hits the limit again a few minutes later.
  const resumed = { id: started.id, userId: "user", provider: "codex", codexAccountId: second, startedAtMs: now + 1, lastInputAt: now + 2, isAlive: true } as unknown as Session;
  const turn = (name: string) => JSON.stringify({ timestamp: new Date(now + 180_000).toISOString(), type: "event_msg", payload: { type: "task_complete", turn_id: name, error: { codex_error_info: "usage_limit_exceeded" } } });
  host.readTranscript = () => ({ stamp: "9", text: turn("turn-2") });
  host.proceed = async (session) => { calls.proceeded.push(session.codexAccountId!); };
  await service.inspect(resumed);
  assert.deepEqual(calls.switches, [second, third]);
});

test("when every login is exhausted it says so once, keeps checking, and switches when one has room again", async () => {
  const f = fixture();
  let clock = now + 500;
  const messages: string[] = [];
  let room = false;
  f.host.hasRoom = async () => room;
  f.host.resetsAt = async (_user, id) => id === "primary" ? "2026-12-14T15:00:00Z" : null;
  f.host.exhausted = async (_session, text) => { messages.push(text); };
  const service = new CodexAccountFallback(f.host, () => clock);
  await service.inspect(f.started);
  assert.deepEqual(f.calls.switches, []);
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /primary hit its usage limit \(resets 2026-12-14T15:00:00Z\)/);
  assert.match(messages[0]!, new RegExp(second));
  clock += 30_000; // before the retry interval: nothing happens
  await service.inspect(f.started);
  assert.deepEqual(f.calls.switches, []);
  clock += 60_000;
  await service.inspect(f.started);
  assert.equal(messages.length, 1, "announced once per failure");
  room = true;
  clock += 60_000;
  await service.inspect(f.started);
  assert.deepEqual(f.calls.switches, [second]);
});
