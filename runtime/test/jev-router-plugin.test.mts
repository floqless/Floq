/** The bundled jev-router plugin against recorded OpenRouter Decisions and TypeSafe System One replies. No live calls. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PluginHost } from "../src/plugins/host.ts";
import { CACHE_TTL_MS, DECISIONS_URL, TYPESAFE_URL, jevRouterPlugin, parseDecision, resolveModel } from "../src/plugins/jev-router/index.ts";
import { fakePool, closeAll } from "./fixtures/plugins/pgPool.mts";

test.after(closeAll);
const OPENROUTER_FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/jev-decision.json", import.meta.url), "utf8"));
const TYPESAFE_FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/jev-systemone.json", import.meta.url), "utf8"));
const OPENROUTER_KEY = "sk-or-v1-testkey-never-logged";
const JEV_KEY = "ts-api-testkey-never-logged";

async function setup(reply: (url: string) => Response = (url) => new Response(JSON.stringify(url === TYPESAFE_URL ? TYPESAFE_FIXTURE : OPENROUTER_FIXTURE))) {
  const f = await fakePool();
  await f.addUser("u1");
  await f.addUser("u2");
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const logs: string[] = [];
  const clock = { now: 1_000 };
  const host = new PluginHost(f.pool as never, {
    plugins: [jevRouterPlugin(() => clock.now)],
    encryptionKey: Buffer.alloc(32, 9),
    fetchImpl: (async (url: URL, init: any) => {
      const target = String(url);
      calls.push({ url: target, headers: init.headers, body: JSON.parse(init.body) });
      return reply(target);
    }) as never,
    sink: (_level, event, fields) => logs.push(event + " " + JSON.stringify(fields)),
  });
  await host.load();
  const userSwitch = (userId: string, on: boolean) => f.db.exec(`INSERT INTO floq_plugin_user_settings (plugin_id, user_id, enabled) VALUES ('jev-router', '${userId}', ${on})
    ON CONFLICT (plugin_id, user_id) DO UPDATE SET enabled = ${on}`);
  const setSettings = (settings: Record<string, unknown>, userId = "u1") =>
    f.db.query(
      `INSERT INTO floq_plugin_user_settings (plugin_id, user_id, settings) VALUES ('jev-router', $1, $2::jsonb)
       ON CONFLICT (plugin_id, user_id) DO UPDATE SET settings = $2::jsonb || COALESCE(jsonb_build_object('__kv', floq_plugin_user_settings.settings->'__kv'), '{}'::jsonb)`,
      [userId, JSON.stringify(settings)],
    );
  const enable = async (secret: "OPENROUTER_API_KEY" | "JEV_API_KEY" | null = "OPENROUTER_API_KEY") => {
    await host.enable("jev-router", "u1");
    await userSwitch("u1", true);
    if (secret === "OPENROUTER_API_KEY") await host.secrets.set("jev-router", "u1", "OPENROUTER_API_KEY", OPENROUTER_KEY, "u1");
    if (secret === "JEV_API_KEY") await host.secrets.set("jev-router", "u1", "JEV_API_KEY", JEV_KEY, "u1");
  };
  const ask = (task: string, userId = "u1") => host.modelAdvisors.advise("jev-router", { userId, provider: "claude", role: "implementer", capability: "code-heavy", task, defaultTier: "standard" });
  return { ...f, host, calls, logs, clock, enable, ask, userSwitch, setSettings };
}

test("off by default: nobody reaches it until the install and the user switch it on", async () => {
  const t = await setup();
  assert.equal(await t.host.modelAdvisors.activeFor("u1"), null);
  await t.host.enable("jev-router", "u1");
  assert.equal(await t.host.modelAdvisors.activeFor("u1"), null);
  await t.userSwitch("u1", true);
  assert.equal(await t.host.modelAdvisors.activeFor("u1"), "jev-router");
  assert.equal(await t.host.modelAdvisors.activeFor("u2"), null);
  await t.host.disable("jev-router", "u1");
  assert.equal(await t.host.modelAdvisors.activeFor("u1"), null);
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
  assert.ok(!t.logs.join("\n").includes(OPENROUTER_KEY));
});

test("TypeSafe direct System One call maps tier, effort, confidence and model without logging the key", async () => {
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
  assert.ok(!t.logs.join("\n").includes(JEV_KEY));
});

test("provider choice: unset prefers JEV_API_KEY over OpenRouter; explicit provider uses only its own key", async () => {
  // Both keys present, provider unset -> TypeSafe direct wins.
  const both = await setup();
  await both.enable("OPENROUTER_API_KEY");
  await both.host.secrets.set("jev-router", "u1", "JEV_API_KEY", JEV_KEY, "u1");
  const first = await both.ask("triage issue");
  assert.equal(first.reason, "advice");
  assert.equal(both.calls[0].url, TYPESAFE_URL);
  assert.equal(both.calls[0].headers.authorization, "Bearer " + JEV_KEY);

  // Explicit provider=openrouter with both keys -> OpenRouter, and does not hit TypeSafe cache entry.
  await both.setSettings({ provider: "openrouter" });
  const second = await both.ask("triage issue");
  assert.equal(second.reason, "advice");
  assert.equal(both.calls.length, 2);
  assert.equal(both.calls[1].url, DECISIONS_URL);
  assert.equal(both.calls[1].headers.authorization, "Bearer " + OPENROUTER_KEY);
  assert.ok(!both.logs.join("\n").includes(JEV_KEY));
  assert.ok(!both.logs.join("\n").includes(OPENROUTER_KEY));

  // Explicit provider=typesafe without JEV_API_KEY -> no-advice, does not fall back to OpenRouter.
  const onlyOr = await setup();
  await onlyOr.enable("OPENROUTER_API_KEY");
  await onlyOr.setSettings({ provider: "typesafe" });
  assert.equal((await onlyOr.ask("triage issue")).reason, "no-advice");
  assert.equal(onlyOr.calls.length, 0);

  // Explicit provider=openrouter without OPENROUTER_API_KEY -> no-advice, does not fall back to TypeSafe.
  const onlyJev = await setup();
  await onlyJev.enable("JEV_API_KEY");
  await onlyJev.setSettings({ provider: "openrouter" });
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
  await t.setSettings({ provider: "typesafe", model: "~typesafe/jev-latest" });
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
