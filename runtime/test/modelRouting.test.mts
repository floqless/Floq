/** Jev model routing against recorded OpenRouter Decisions and TypeSafe System One replies, its routes, and the settings it takes over from the old plugin. No live calls. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HttpError } from "../src/errors.ts";
import { DECISIONS_URL, TYPESAFE_URL, parseDecision, resolveModel } from "../src/modelRouting/jev.ts";
import { CACHE_TTL_MS, ModelRouting, REPLY_MAX_BYTES } from "../src/modelRouting/service.ts";
import { PluginSecrets } from "../src/plugins/secrets.ts";
import { fakePool, closeAll } from "./fixtures/plugins/pgPool.mts";

test.after(closeAll);
const OPENROUTER_FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/jev-decision.json", import.meta.url), "utf8"));
const TYPESAFE_FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/jev-systemone.json", import.meta.url), "utf8"));
const OPENROUTER_KEY = "sk-or-v1-testkey-never-logged";
const JEV_KEY = "ts-api-testkey-never-logged";
const MASTER = Buffer.alloc(32, 9);
const KEYS = { OPENROUTER_API_KEY: OPENROUTER_KEY, JEV_API_KEY: JEV_KEY };

/** Everything written to the console (the runtime log) while `fn` runs. */
async function captured(fn: () => Promise<unknown>): Promise<string> {
  const out: string[] = [];
  const original = { stdout: process.stdout.write, stderr: process.stderr.write };
  const tap = (which: "stdout" | "stderr") => { process[which].write = ((chunk: unknown, ...rest: unknown[]) => { out.push(String(chunk)); return (original[which] as Function).call(process[which], chunk, ...rest); }) as never; };
  tap("stdout"); tap("stderr");
  try { await fn(); } finally { process.stdout.write = original.stdout; process.stderr.write = original.stderr; }
  return out.join("");
}

async function setup(reply: (url: string) => Response = (url) => new Response(JSON.stringify(url === TYPESAFE_URL ? TYPESAFE_FIXTURE : OPENROUTER_FIXTURE)), prepare?: (f: Awaited<ReturnType<typeof fakePool>>) => Promise<unknown>) {
  const f = await fakePool();
  await f.addUser("u1");
  await f.addUser("u2");
  await prepare?.(f);
  const calls: { url: string; init: any; headers: Record<string, string>; body: any }[] = [];
  const clock = { now: 1_000 };
  const routing = new ModelRouting({
    pool: f.pool as never, encryptionKey: MASTER, now: () => clock.now,
    fetchImpl: (async (url: unknown, init: any) => {
      calls.push({ url: String(url), init, headers: init.headers, body: JSON.parse(init.body) });
      return reply(String(url));
    }) as never,
  });
  const enable = (secret: keyof typeof KEYS | null = "OPENROUTER_API_KEY") => routing.update("u1", { enabled: true, ...(secret ? { keys: { [secret]: KEYS[secret] } } : {}) });
  const ask = (task: string, userId = "u1") => routing.router.advise({ userId, provider: "claude", role: "implementer", capability: "code-heavy", task, defaultTier: "standard" });
  return { ...f, routing, calls, clock, enable, ask };
}

test("off by default, and per user", async () => {
  const t = await setup();
  assert.equal(await t.routing.router.isActive("u1"), false);
  assert.deepEqual(await t.routing.view("u1"), {
    enabled: false, provider: null, model: "typesafe/jev-1.14", confidenceFloor: 0.6, timeoutMs: 600, applyEffort: true, sendRole: true,
    keys: { JEV_API_KEY: false, OPENROUTER_API_KEY: false },
  });
  await t.routing.update("u1", { enabled: true });
  assert.equal(await t.routing.router.isActive("u1"), true);
  assert.equal(await t.routing.router.isActive("u2"), false);
  await t.routing.update("u1", { enabled: false });
  assert.equal(await t.routing.router.isActive("u1"), false);
  assert.equal(t.calls.length, 0);
});

test("one Decisions call with both questions; the reply maps to tier, effort, confidence and cost", async () => {
  const t = await setup();
  await t.enable("OPENROUTER_API_KEY");
  const out = await t.ask("refactor the parser");
  assert.equal(out.reason, "advice");
  assert.deepEqual(out.advice, { tier: "strong", confidence: 0.85, source: "typesafe/jev-1.14-20261014", effort: "high", costUsd: 0.0000384 });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, DECISIONS_URL);
  assert.equal(t.calls[0].headers.authorization, "Bearer " + OPENROUTER_KEY);
  assert.equal(t.calls[0].body.model, "typesafe/jev-1.14");
  assert.equal(t.calls[0].body.state, "Role: implementer (code-heavy)\nTask:\nrefactor the parser");
  assert.deepEqual(Object.keys(t.calls[0].body.questions), ["tier", "effort"]);
  assert.equal(t.calls[0].init.redirect, "error");
});

test("TypeSafe direct System One call maps tier, effort, confidence and model", async () => {
  const t = await setup();
  await t.enable("JEV_API_KEY");
  const out = await t.ask("refactor the parser");
  assert.equal(out.reason, "advice");
  assert.deepEqual(out.advice, { tier: "strong", confidence: 0.85, source: "jev-1.14.0", effort: "high" });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, TYPESAFE_URL);
  assert.equal(t.calls[0].headers.authorization, "Bearer " + JEV_KEY);
  assert.equal(t.calls[0].body.model, "jev-1.14.0");
  assert.equal(t.calls[0].body.state, "Role: implementer (code-heavy)\nTask:\nrefactor the parser");
  assert.deepEqual(Object.keys(t.calls[0].body.questions), ["tier", "effort"]);
});

test("provider choice: unset prefers JEV_API_KEY over OpenRouter; explicit provider uses only its own key", async () => {
  // Both keys present, provider unset -> TypeSafe direct wins.
  const both = await setup();
  await both.enable("OPENROUTER_API_KEY");
  await both.routing.update("u1", { keys: { JEV_API_KEY: JEV_KEY } });
  const first = await both.ask("triage issue");
  assert.equal(first.reason, "advice");
  assert.equal(both.calls[0].url, TYPESAFE_URL);
  assert.equal(both.calls[0].headers.authorization, "Bearer " + JEV_KEY);

  // Explicit provider=openrouter with both keys -> OpenRouter, and does not hit TypeSafe cache entry.
  await both.routing.update("u1", { provider: "openrouter" });
  const second = await both.ask("triage issue");
  assert.equal(second.reason, "advice");
  assert.equal(both.calls.length, 2);
  assert.equal(both.calls[1].url, DECISIONS_URL);
  assert.equal(both.calls[1].headers.authorization, "Bearer " + OPENROUTER_KEY);

  // Explicit provider=typesafe without JEV_API_KEY -> no-advice, does not fall back to OpenRouter.
  const onlyOr = await setup();
  await onlyOr.enable("OPENROUTER_API_KEY");
  await onlyOr.routing.update("u1", { provider: "typesafe" });
  assert.equal((await onlyOr.ask("triage issue")).reason, "no-advice");
  assert.equal(onlyOr.calls.length, 0);

  // Explicit provider=openrouter without OPENROUTER_API_KEY -> no-advice, does not fall back to TypeSafe.
  const onlyJev = await setup();
  await onlyJev.enable("JEV_API_KEY");
  await onlyJev.routing.update("u1", { provider: "openrouter" });
  assert.equal((await onlyJev.ask("triage issue")).reason, "no-advice");
  assert.equal(onlyJev.calls.length, 0);
});

test("model setting maps pinned and latest names per provider", async () => {
  assert.equal(resolveModel(undefined, "openrouter"), "typesafe/jev-1.14");
  assert.equal(resolveModel("~typesafe/jev-latest", "openrouter"), "~typesafe/jev-latest");
  assert.equal(resolveModel(undefined, "typesafe"), "jev-1.14.0");
  assert.equal(resolveModel("typesafe/jev-1.14", "typesafe"), "jev-1.14.0");
  assert.equal(resolveModel("~typesafe/jev-latest", "typesafe"), "jev-latest");

  const t = await setup();
  await t.enable("JEV_API_KEY");
  await t.routing.update("u1", { provider: "typesafe", model: "~typesafe/jev-latest" });
  await t.ask("check model alias");
  assert.equal(t.calls[0].body.model, "jev-latest");
});

test("a repeated brief is answered from the cache for 24 h; no task text is stored", async () => {
  const t = await setup();
  await t.enable("JEV_API_KEY");
  await t.ask("Refactor the parser");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const hit = await t.ask("refactor   the PARSER");
  assert.equal(hit.reason, "cache");
  assert.equal(hit.advice?.costUsd, 0);
  assert.equal(t.calls.length, 1);
  const stored = JSON.stringify((await t.db.query("SELECT settings FROM floq_plugin_user_settings")).rows);
  assert.ok(!stored.toLowerCase().includes("parser"));
  t.clock.now += CACHE_TTL_MS + 1;
  assert.equal((await t.ask("refactor the parser")).reason, "advice");
  assert.equal(t.calls.length, 2);
});

test("no key: no request; HTTP and malformed replies are errors; a refusal is no advice", async () => {
  const noKey = await setup();
  await noKey.enable(null);
  assert.equal((await noKey.ask("x")).reason, "no-advice");
  assert.equal(noKey.calls.length, 0);

  for (const secret of ["OPENROUTER_API_KEY", "JEV_API_KEY"] as const) {
    for (const [reply, reason] of [
      [() => new Response("rate limited", { status: 429 }), "error"],
      [() => new Response("<html>"), "error"],
      [() => new Response(JSON.stringify({ answers: { tier: { type: "refusal" } } })), "no-advice"],
    ] as const) {
      const t = await setup(reply);
      await t.enable(secret);
      assert.equal((await t.ask("x")).reason, reason);
    }
  }
});

test("parsing: missing or unexpected tier answers are unanswered; a missing effort is left out", () => {
  const tier = { type: "choice", choice: "simple", confidence: 0.7 };
  assert.equal(parseDecision({ answers: {} }, "m"), null);
  assert.equal(parseDecision({ answers: { tier: { ...tier, choice: "gigantic" } } }, "m"), null);
  assert.equal(parseDecision({ answers: { tier: { ...tier, type: "score" } } }, "m"), null);
  assert.deepEqual(parseDecision({ answers: { tier, effort: { type: "refusal" } } }, "m"), { tier: "fast", confidence: 0.7, source: "m" });
  assert.deepEqual(
    parseDecision(TYPESAFE_FIXTURE, "jev-1.14.0"),
    { tier: "strong", confidence: 0.85, source: "jev-1.14.0", effort: "high" },
  );
  // All four labels map to the expected tiers.
  for (const [label, expected] of [
    ["simple", "fast"],
    ["medium", "standard"],
    ["complex", "strong"],
    ["reasoning", "top"],
  ] as const) {
    assert.equal(parseDecision({ answers: { tier: { type: "choice", choice: label, confidence: 0.8 } } }, "jev-1.14.0")?.tier, expected);
  }
});

test("a reply over the size limit is an error", async () => {
  const t = await setup(() => new Response("x".repeat(REPLY_MAX_BYTES + 1)));
  await t.enable();
  assert.equal((await t.ask("x")).reason, "error");
});

test("a partial update changes only what it names; the cache and the keys stay; null removes a key", async () => {
  const t = await setup();
  await t.enable("JEV_API_KEY");
  await t.ask("Refactor the parser");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const view = await t.routing.update("u1", { confidenceFloor: 0.7, timeoutMs: 1500, applyEffort: false, provider: "typesafe", model: "typesafe/jev-1.14" });
  assert.deepEqual(view, { enabled: true, provider: "typesafe", model: "typesafe/jev-1.14", confidenceFloor: 0.7, timeoutMs: 1500, applyEffort: false, sendRole: true, keys: { JEV_API_KEY: true, OPENROUTER_API_KEY: false } });
  assert.equal((await t.ask("Refactor the parser")).reason, "cache");
  assert.equal((await t.routing.update("u1", { provider: null })).provider, null);
  const removed = await t.routing.update("u1", { keys: { JEV_API_KEY: null } });
  assert.deepEqual([removed.enabled, removed.keys.JEV_API_KEY], [true, false]);
  assert.equal((await t.routing.view("u2")).confidenceFloor, 0.6);
});

test("invalid updates are 400, store nothing and never repeat a value", async () => {
  const t = await setup();
  for (const body of [null, [], "x", { enabled: "yes" }, { provider: "other" }, { model: "gpt" }, { confidenceFloor: 0.2 }, { confidenceFloor: "0.7" }, { timeoutMs: 5000 }, { timeoutMs: null }, { applyEffort: 1 }, { sendRole: "no" },
    { nope: 1 }, { keys: [] }, { keys: { OTHER: "x" } }, { keys: { JEV_API_KEY: "" } }, { keys: { JEV_API_KEY: 5 } }, { keys: { JEV_API_KEY: "sneaky\nheader: x" } }, { keys: { JEV_API_KEY: "s".repeat(9000) } },
    { enabled: true, keys: { JEV_API_KEY: "good-key" }, timeoutMs: 1 }]) {
    await assert.rejects(t.routing.update("u1", body), (e: unknown) => e instanceof HttpError && e.status === 400 && !/sneaky|good-key|sss/.test(e.message), JSON.stringify(body)?.slice(0, 80));
  }
  assert.equal((await t.routing.view("u1")).enabled, false);
  assert.equal((await t.db.query("SELECT * FROM plugin_secrets")).rows.length, 0);
});

test("keys are stored encrypted and never returned or logged", async () => {
  const t = await setup(() => new Response("bad", { status: 500 }));
  let returned = "";
  const logged = await captured(async () => {
    returned = JSON.stringify(await t.routing.update("u1", { enabled: true, keys: KEYS }));
    await t.ask("x");
  });
  const stored = JSON.stringify((await t.db.query("SELECT * FROM plugin_secrets")).rows) + JSON.stringify((await t.db.query("SELECT * FROM plugin_secret_audit")).rows);
  for (const key of Object.values(KEYS)) for (const text of [returned, logged, stored]) assert.ok(!text.includes(key));
});

/** What the old plugin stored for u1 (on, own settings, a key) and the install-wide switch. */
const oldPlugin = (installOn: boolean) => async (f: Awaited<ReturnType<typeof fakePool>>) => {
  await f.db.query("INSERT INTO floq_plugins (id, enabled, version, status) VALUES ('jev-router', $1, '1.0.0', $2)", [installOn, installOn ? "enabled" : "disabled"]);
  await f.db.query("INSERT INTO floq_plugin_user_settings (plugin_id, user_id, enabled, settings) VALUES ('jev-router', 'u1', TRUE, $1::jsonb)", [JSON.stringify({ provider: "openrouter", confidenceFloor: 0.1, timeoutMs: 900, sendRole: false })]);
  const secrets = new PluginSecrets(f.pool as never, MASTER, () => ["OPENROUTER_API_KEY"]);
  await secrets.set("jev-router", "u1", "OPENROUTER_API_KEY", OPENROUTER_KEY, "u1");
};

test("an install that used the plugin keeps its switch, settings and key", async () => {
  const t = await setup(undefined, oldPlugin(true));
  assert.deepEqual(await t.routing.view("u1"), { enabled: true, provider: "openrouter", model: "typesafe/jev-1.14", confidenceFloor: 0.5, timeoutMs: 900, applyEffort: true, sendRole: false, keys: { JEV_API_KEY: false, OPENROUTER_API_KEY: true } });
  assert.equal((await t.ask("refactor the parser")).reason, "advice");
  assert.equal(t.calls[0].headers.authorization, "Bearer " + OPENROUTER_KEY);
  assert.equal(t.calls[0].body.state, "Task:\nrefactor the parser");
});

test("where an administrator had the plugin off, it stays off; the user can then turn it on, and a restart keeps that", async () => {
  const t = await setup(undefined, oldPlugin(false));
  assert.equal(await t.routing.router.isActive("u1"), false);
  assert.equal((await t.routing.view("u1")).keys.OPENROUTER_API_KEY, true);
  await t.routing.update("u1", { enabled: true });
  const restarted = new ModelRouting({ pool: t.pool as never, encryptionKey: MASTER });
  assert.equal(await restarted.router.isActive("u1"), true);
  assert.equal(t.calls.length, 0);
});
