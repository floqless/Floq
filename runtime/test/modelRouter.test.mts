import test from "node:test";
import assert from "node:assert/strict";
import { CIRCUIT_COOLDOWN_MS, ModelRouter, decideAutoModel, formatDecision, isAutoModel, type Advise, type AutoModelInput } from "../src/modelRouting/router.ts";
import { effortArgs, getProviderDefinition } from "../src/providers.ts";
import type { ModelAdvice } from "../src/modelRouting/types.ts";

const catalog = ["opus", "sonnet", "haiku"].map((id) => ({ id, label: id }));
const advice = (over: Partial<ModelAdvice> = {}): ModelAdvice => ({ tier: "strong", confidence: 0.9, effort: "high", source: "jev-test", ...over });

function setup(advise: Advise, opts: { active?: boolean; settings?: Record<string, unknown> } = {}) {
  const clock = { now: 1_000 };
  const router = new ModelRouter({ isActive: async () => opts.active !== false, settings: async () => opts.settings ?? {}, advise }, () => clock.now);
  return { router, clock };
}

const input = (router: ModelRouter | null, over: Partial<AutoModelInput> = {}): AutoModelInput => ({
  router, userId: "u1", provider: "claude", role: { id: "implementer", capability: "code-heavy" }, task: "add a field",
  secrets: async () => [], catalog: async () => catalog, ...over,
});

const request = { userId: "u1", provider: "claude" as const, role: null, capability: null, task: "t", defaultTier: "standard" as const };

test("advice raises the tier and sets effort; the decision holds no task text", async () => {
  const { router } = setup(async () => advice({ costUsd: 0.00003 }));
  const out = await decideAutoModel(input(router, { task: "a very private task" }));
  assert.equal(out.model, "opus");
  assert.equal(out.effort, "high");
  assert.equal(out.decision.reason, "advice");
  assert.equal(out.decision.defaultTier, "standard");
  assert.equal(out.decision.finalTier, "strong");
  assert.match(out.decision.taskHash!, /^sha256:[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(out.decision).includes("private"));
  assert.equal(formatDecision(out.decision), "Auto → opus · strong · effort high (jev-router 0.90)");
});

test("never below the role's floor tier, and a doubtful answer never downgrades", async () => {
  const { router } = setup(async () => advice({ tier: "fast", confidence: 0.99 }));
  const review = await decideAutoModel(input(router, { role: { id: "reviewer", capability: "review-strict" } }));
  assert.equal(review.model, "opus");
  assert.equal(review.decision.finalTier, "strong");

  const unroled = setup(async () => advice({ tier: "fast", confidence: 0.4 }));
  const doubtful = await decideAutoModel(input(unroled.router, { role: null }));
  assert.equal(doubtful.decision.finalTier, "standard");
  assert.equal(doubtful.decision.reason, "low-confidence");

  const sure = setup(async () => advice({ tier: "fast", confidence: 0.9 }));
  assert.equal((await decideAutoModel(input(sure.router, { role: null }))).model, "haiku");

  // A confident "simple" lowers an execution role to the fast tier; a doubtful one does not.
  const impl = { role: { id: "implementer", capability: "code-heavy" } };
  const easy = await decideAutoModel(input(sure.router, impl as never));
  assert.equal(easy.decision.finalTier, "fast");
  assert.equal(easy.model, "haiku");
  const unsure = await decideAutoModel(input(unroled.router, impl as never));
  assert.equal(unsure.decision.finalTier, "standard");
});

test("off, absent or without a task: exactly the deterministic choice, and nothing is sent", async () => {
  let calls = 0;
  const off = setup(async () => { calls++; return advice(); }, { active: false });
  for (const router of [off.router, null]) {
    const out = await decideAutoModel(input(router, { secrets: async () => assert.fail("secrets read while off") }));
    assert.equal(out.model, "sonnet");
    assert.equal(out.effort, null);
    assert.equal(out.decision.reason, "disabled");
    const unroled = await decideAutoModel(input(router, { role: null, catalog: async () => assert.fail("catalog read") }));
    assert.equal(unroled.model, null);
  }
  const on = setup(async () => { calls++; return advice(); });
  assert.equal((await decideAutoModel(input(on.router, { task: null }))).decision.reason, "no-task");
  assert.equal(calls, 0);
});

test("the advisor only sees scrubbed text; if the vault cannot be read nothing is sent", async () => {
  const seen: string[] = [];
  const { router } = setup(async (r) => { seen.push(r.task); return advice(); });
  await decideAutoModel(input(router, { task: "deploy with topsecretvalue", secrets: async () => ["topsecretvalue"] }));
  assert.deepEqual(seen, ["deploy with [redacted]"]);
  const locked = await decideAutoModel(input(router, { secrets: async () => { throw new Error("locked"); } }));
  assert.equal(seen.length, 1);
  assert.equal(locked.decision.reason, "error");
  assert.equal(locked.model, "sonnet");
});

test("a state that cannot be read counts as off: nothing is sent", async () => {
  const router = new ModelRouter({ isActive: async () => { throw new Error("database down"); }, settings: async () => ({}), advise: async () => assert.fail("asked while off") });
  const out = await decideAutoModel(input(router));
  assert.equal(out.decision.reason, "disabled");
  assert.equal(out.model, "sonnet");
});

test("an explicit model is not an automatic pick, so the advisor is never asked", () => {
  const role = { id: "implementer" };
  for (const explicit of ["haiku", "default", "claude-opus-5-5"]) assert.equal(isAutoModel(explicit, role), false);
  assert.equal(isAutoModel("auto", null), true);
  assert.equal(isAutoModel(undefined, role), true);
  assert.equal(isAutoModel(undefined, null), false);
});

test("the deadline holds against an advisor that never answers, and aborts its signal", async () => {
  let signal: AbortSignal | undefined;
  const { router } = setup((r) => { signal = r.signal; return new Promise(() => undefined); }, { settings: { timeoutMs: 200 } });
  const started = Date.now();
  const out = await router.advise(request);
  assert.equal(out.reason, "timeout");
  assert.equal(out.advice, null);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(signal!.aborted, true);
});

test("three failures open the circuit for 30 s; a success closes it", async () => {
  let calls = 0;
  let broken = true;
  const { router, clock } = setup(async () => { calls++; if (broken) throw new Error("HTTP 429"); return advice(); });
  for (let i = 0; i < 3; i++) assert.equal((await router.advise(request)).reason, "error");
  assert.equal((await router.advise(request)).reason, "circuit-open");
  assert.equal(calls, 3);
  assert.equal((await router.advise({ ...request, userId: "u2" })).reason, "error", "one user's failures do not block another");
  clock.now += CIRCUIT_COOLDOWN_MS + 1;
  broken = false;
  assert.equal((await router.advise(request)).reason, "advice");
  broken = true;
  assert.equal((await router.advise(request)).reason, "error");
  assert.equal((await router.advise(request)).reason, "error", "the count restarted");
});

test("replies are validated: a bad tier or confidence is an error, an unknown effort is dropped", async () => {
  for (const bad of [{ tier: "huge" }, { confidence: 2 }, { confidence: Number.NaN }]) {
    const { router } = setup(async () => advice(bad as never));
    assert.equal((await router.advise(request)).reason, "error");
  }
  const { router } = setup(async () => advice({ effort: "ultra" as never }));
  assert.equal((await router.advise(request)).advice?.effort, undefined);
  const none = setup(async () => null);
  assert.equal((await none.router.advise(request)).reason, "no-advice");
});

test("settings: the confidence floor is clamped and effort can be switched off", async () => {
  const { router } = setup(async () => advice({ confidence: 0.45 }), { settings: { confidenceFloor: 0.1, applyEffort: false } });
  const out = await decideAutoModel(input(router));
  assert.equal(out.decision.reason, "low-confidence");
  assert.equal(out.effort, null);
});

test("effort flags per CLI, on start and on resume", () => {
  assert.deepEqual(effortArgs("claude", "high"), ["--effort", "high"]);
  assert.deepEqual(effortArgs("codex", "low"), ["-c", "model_reasoning_effort=low"]);
  assert.deepEqual(effortArgs("antigravity", "medium", "gemini-4-neon"), ["--effort", "medium"]);
  assert.deepEqual(effortArgs("antigravity", "medium", "gemini-4-neon-high"), []);
  assert.deepEqual(effortArgs("opencode", "high"), []);
  assert.deepEqual(effortArgs("claude", null), []);
  const config = { providers: { claude: "claude", codex: "codex" } } as never;
  const profile = {} as never;
  assert.deepEqual(getProviderDefinition("claude", config).resumeArgs(profile, "abc", "opus", "low"), ["--permission-mode", "manual", "--model", "opus", "--effort", "low", "--resume", "abc"]);
  assert.deepEqual(getProviderDefinition("codex", config).resumeArgs(profile, "abc", null, "high"), ["--no-daemon", "-c", "check_for_update_on_startup=false", "--sandbox", "read-only", "--ask-for-approval", "on-request", "-c", "model_reasoning_effort=high", "resume", "abc"]);
});
