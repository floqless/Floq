/** The bundled jev-router plugin against a recorded Decisions reply (the shape of OpenRouter's guide). No live calls. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PluginHost } from "../src/plugins/host.ts";
import { CACHE_TTL_MS, DECISIONS_URL, jevRouterPlugin, parseDecision } from "../src/plugins/jev-router/index.ts";
import { fakePool, closeAll } from "./fixtures/plugins/pgPool.mts";

test.after(closeAll);
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/jev-decision.json", import.meta.url), "utf8"));
const KEY = "sk-or-v1-testkey-never-logged";

async function setup(reply: () => Response = () => new Response(JSON.stringify(FIXTURE))) {
  const f = await fakePool();
  await f.addUser("u1");
  await f.addUser("u2");
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const logs: string[] = [];
  const clock = { now: 1_000 };
  const host = new PluginHost(f.pool as never, {
    plugins: [jevRouterPlugin(() => clock.now)],
    encryptionKey: Buffer.alloc(32, 9),
    fetchImpl: (async (url: URL, init: any) => { calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) }); return reply(); }) as never,
    sink: (_level, event, fields) => logs.push(event + " " + JSON.stringify(fields)),
  });
  await host.load();
  const userSwitch = (userId: string, on: boolean) => f.db.exec(`INSERT INTO floq_plugin_user_settings (plugin_id, user_id, enabled) VALUES ('jev-router', '${userId}', ${on})
    ON CONFLICT (plugin_id, user_id) DO UPDATE SET enabled = ${on}`);
  const enable = async () => { await host.enable("jev-router", "u1"); await userSwitch("u1", true); await host.secrets.set("jev-router", "u1", "OPENROUTER_API_KEY", KEY, "u1"); };
  const ask = (task: string, userId = "u1") => host.modelAdvisors.advise("jev-router", { userId, provider: "claude", role: "implementer", capability: "code-heavy", task, defaultTier: "standard" });
  return { ...f, host, calls, logs, clock, enable, ask, userSwitch };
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
  await t.enable();
  const out = await t.ask("refactor the parser");
  assert.equal(out.reason, "advice");
  assert.deepEqual(out.advice, { tier: "strong", confidence: 0.85, source: "typesafe/jev-1.14-20261014", effort: "high", costUsd: 0.0000384 });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, DECISIONS_URL);
  assert.equal(t.calls[0].headers.authorization, "Bearer " + KEY);
  assert.equal(t.calls[0].body.model, "typesafe/jev-1.14");
  assert.equal(t.calls[0].body.state, "Role: implementer (code-heavy)\nTask:\nrefactor the parser");
  assert.deepEqual(Object.keys(t.calls[0].body.questions), ["tier", "effort"]);
  assert.ok(!t.logs.join("\n").includes(KEY));
});

test("a repeated brief is answered from the cache for 24 h; no task text is stored", async () => {
  const t = await setup();
  await t.enable();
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
  await noKey.host.enable("jev-router", "u1");
  await noKey.userSwitch("u1", true);
  assert.equal((await noKey.ask("x")).reason, "no-advice");
  assert.equal(noKey.calls.length, 0);

  for (const [reply, reason] of [
    [() => new Response("rate limited", { status: 429 }), "error"],
    [() => new Response("<html>"), "error"],
    [() => new Response(JSON.stringify({ answers: { tier: { type: "refusal" } } })), "no-advice"],
  ] as const) {
    const t = await setup(reply);
    await t.enable();
    assert.equal((await t.ask("x")).reason, reason);
  }
});

test("parsing: missing or unexpected tier answers are unanswered; a missing effort is left out", () => {
  const tier = { type: "choice", choice: "simple", confidence: 0.7 };
  assert.equal(parseDecision({ answers: {} }, "m"), null);
  assert.equal(parseDecision({ answers: { tier: { ...tier, choice: "gigantic" } } }, "m"), null);
  assert.equal(parseDecision({ answers: { tier: { ...tier, type: "score" } } }, "m"), null);
  assert.deepEqual(parseDecision({ answers: { tier, effort: { type: "refusal" } } }, "m"), { tier: "fast", confidence: 0.7, source: "m" });
});
