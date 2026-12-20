import test from "node:test";
import assert from "node:assert/strict";
import { maxTier, resolveTierModel, tierFromRole, type ModelTier } from "../src/modelTiers.ts";
import { describeRole, getAgentRole, markRecommended, pickModelForCapability, requestedModelFor } from "../src/roles.ts";

const entries = (ids: string) => ids.trim().split(/\s+/).map((id) => ({ id, label: id }));
const TIERS: ModelTier[] = ["top", "strong", "standard", "fast"];
const resolveAll = (provider: string, ids: string) => TIERS.map((tier) => resolveTierModel(provider, tier, entries(ids)));

// The catalogs `floq models` printed when the bad choices were reported.
const CLAUDE = "default opus sonnet haiku fable opusplan";
const CODEX = "default gpt-6.3-astra gpt-6.2-sol gpt-6.2-astra gpt-6.1-terra gpt-6.1-sol gpt-6-astra gpt-6-sol gpt-6-luna gpt-5.6-luna";
const FREE = "opencode/big-pickle opencode/deepseek-v4.1-flash-free opencode/flint-v1.1-free opencode/hy4-flash-free opencode/iceman-free opencode/mimo-v2.6-flash-free opencode/muse-ember-1.1-free opencode/nemotron-3.5-lightning-free opencode/nemotron-3.5-super-vl-free opencode/subq-savant-1.4-free opencode/tidepool-alpha-free";
const GOOGLE = "google/deep-research-max-preview-04-2026 google/deep-research-preview-04-2026 google/gemini-2.5-flash-lite google/gemini-3-flash-preview google/gemini-3-pro-image google/gemini-3.1-flash-lite-image google/gemini-3.1-flash-live-preview google/gemini-3.1-pro-preview google/gemini-3.1-pro-preview-customtools google/gemini-3.5-flash-lite google/gemini-3.5-live-translate-preview google/gemini-3.6-flash google/gemini-3.8-flash google/gemini-4-carbon google/gemini-4-hydrogen google/gemini-4-neon google/gemini-embedding-2 google/gemini-flash-latest google/gemini-flash-lite-latest google/gemini-pro-latest google/gemma-4-26b-a4b-it google/gemma-4-31b-it google/lyria-3-clip-preview google/lyria-3-pro-preview";
const AGY = "default gemini-4-hydrogen-xhigh gemini-4-carbon-high gemini-4-neon-high";

test("claude: aliases by tier, fable only when the catalog has no opus", () => {
  assert.deepEqual(resolveAll("claude", CLAUDE), ["opus", "opus", "sonnet", "haiku"]);
  assert.deepEqual(resolveAll("claude", "fable sonnet"), ["fable", null, "sonnet", null]);
  assert.deepEqual(resolveAll("claude", "claude-opus-5 claude-opus-5-5 claude-sonnet-5-5"), ["claude-opus-5-5", "claude-opus-5-5", "claude-sonnet-5-5", null]);
});

test("codex: execution work goes to luna, the big models only to reasoning and review", () => {
  assert.deepEqual(resolveAll("codex", CODEX), ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna", "gpt-6-luna"]);
  assert.equal(pickModelForCapability("code-heavy", entries(CODEX), "codex"), "gpt-6-luna");
  assert.equal(pickModelForCapability("fast-cheap", entries(CODEX), "codex"), "gpt-6-luna");
});

test("codex: unknown future versions rank numerically", () => {
  assert.deepEqual(resolveAll("codex", CODEX + " gpt-10-astra gpt-7.1-sol gpt-6.10-luna gpt-6.9-luna gpt-11-nova"), ["gpt-10-astra", "gpt-7.1-sol", "gpt-6.10-luna", "gpt-6.10-luna"]);
  assert.equal(resolveTierModel("codex", "standard", entries("gpt-6-astra gpt-6-sol")), null);
});

test("opencode: never a non-chat model, paid upstream before free", () => {
  assert.deepEqual(resolveAll("opencode", FREE + " " + GOOGLE), ["google/gemini-4-hydrogen", "google/gemini-4-carbon", "google/gemini-3.8-flash", "google/gemini-3.8-flash"]);
  assert.deepEqual(resolveAll("opencode", "google/gemini-3-pro-image google/gemini-embedding-2 google/lyria-3-pro-preview"), [null, null, null, null]);
  // A paid upstream without a suitable model keeps the CLI default rather than dropping to a free one.
  assert.equal(resolveTierModel("opencode", "top", entries(FREE + " google/gemini-3.8-flash")), null);
});

test("opencode: free-only catalogs, other upstreams and newer releases", () => {
  assert.deepEqual(resolveAll("opencode", FREE), [null, null, "opencode/deepseek-v4.1-flash-free", "opencode/deepseek-v4.1-flash-free"]);
  assert.deepEqual(resolveAll("opencode", FREE + " anthropic/claude-opus-5-5 anthropic/claude-sonnet-5-5 openai/gpt-6.1-sol"), ["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", null]);
  assert.equal(resolveTierModel("opencode", "top", entries(GOOGLE + " google/gemini-5-pro")), "google/gemini-5-pro");
  assert.deepEqual(resolveAll("opencode", GOOGLE + " google/gemini-5-neon google/gemini-5-hydrogen"), ["google/gemini-5-hydrogen", "google/gemini-4-carbon", "google/gemini-3.8-flash", "google/gemini-3.8-flash"]);
  // Neon is a heavy model: execution never gets it, even when it is the only Gemini 4 left.
  assert.equal(resolveTierModel("opencode", "standard", entries("google/gemini-4-neon google/gemini-3.5-flash-lite")), "google/gemini-3.5-flash-lite");
  assert.equal(resolveTierModel("opencode", "standard", entries("google/gemini-4-neon")), null);
  // Helium (the new light Gemini family) goes first for execution, versioned or not; never for heavy work.
  assert.deepEqual(resolveAll("opencode", GOOGLE + " google/gemini-helium"), ["google/gemini-4-hydrogen", "google/gemini-4-carbon", "google/gemini-helium", "google/gemini-helium"]);
  assert.equal(resolveTierModel("opencode", "standard", entries(GOOGLE + " google/gemini-4.1-helium google/gemini-4-helium")), "google/gemini-4.1-helium");
  assert.equal(resolveTierModel("opencode", "top", entries("google/gemini-helium")), null);
  // Without a gemini-4 generation, 3.x pro / flash / flash-lite are used.
  const older = GOOGLE.split(" ").filter((id) => !id.includes("gemini-4-")).join(" ");
  assert.deepEqual(resolveAll("opencode", older), ["google/gemini-3.1-pro-preview", "google/gemini-3.1-pro-preview", "google/gemini-3.8-flash", "google/gemini-3.8-flash"]);
  assert.equal(resolveTierModel("opencode", "fast", entries("google/gemini-3.5-flash-lite google/gemini-4-neon")), "google/gemini-3.5-flash-lite");
});

test("antigravity: hydrogen and carbon for heavy work, a flash (lower effort first) or the CLI default for execution, never neon", () => {
  assert.deepEqual(resolveAll("antigravity", AGY), ["gemini-4-hydrogen-xhigh", "gemini-4-carbon-high", null, null]);
  assert.deepEqual(resolveAll("antigravity", "gemini-4-neon-medium gemini-4-neon-high gemini-5-neon-low"), [null, null, null, null]);
  assert.deepEqual(resolveAll("antigravity", AGY + " gemini-3-flash-high gemini-3-flash-medium gemini-3-flash-low"), ["gemini-4-hydrogen-xhigh", "gemini-4-carbon-high", "gemini-3-flash-medium", "gemini-3-flash-low"]);
  assert.deepEqual(resolveAll("antigravity", AGY + " gemini-3-flash-medium gemini-helium-high gemini-helium-medium"), ["gemini-4-hydrogen-xhigh", "gemini-4-carbon-high", "gemini-helium-medium", "gemini-helium-medium"]);
  assert.deepEqual(resolveAll("antigravity", "gemini-4-helium-low gemini-4-helium-medium"), [null, null, "gemini-4-helium-medium", "gemini-4-helium-low"]);
});

test("role tiers and maxTier", () => {
  assert.deepEqual(["planner", "reviewer", "implementer", "tester"].map((id) => tierFromRole(getAgentRole(id)!)), ["top", "strong", "standard", "fast"]);
  assert.equal(maxTier("standard", "strong"), "strong");
  assert.equal(maxTier("top", "fast"), "top");
});

test("unknown providers resolve to nothing", () => {
  for (const provider of ["shell", "toString", ""]) assert.equal(resolveTierModel(provider, "top", entries(CODEX)), null);
});

test("a role without a model gets the tier pick on every provider; an explicit choice wins", async () => {
  const implementer = getAgentRole("implementer")!;
  const catalogs = { claude: CLAUDE, codex: CODEX, opencode: GOOGLE, antigravity: AGY };
  const picked = { claude: "sonnet", codex: "gpt-6-luna", opencode: "google/gemini-3.8-flash", antigravity: null };
  for (const [provider, ids] of Object.entries(catalogs)) {
    for (const unset of [undefined, null, "", "auto"]) {
      assert.equal(await requestedModelFor(unset, implementer, provider, async () => entries(ids)), picked[provider as keyof typeof picked], provider + " " + unset);
    }
  }
  const unread = async () => { throw new Error("catalog must not be read"); };
  assert.equal(await requestedModelFor("gpt-6.2-sol", implementer, "codex", unread), "gpt-6.2-sol");
  assert.equal(await requestedModelFor("default", implementer, "codex", unread), "default");
  assert.equal(await requestedModelFor(undefined, null, "codex", unread), undefined);
  assert.equal(await requestedModelFor("auto", null, "codex", unread), null);
  assert.equal(await requestedModelFor(undefined, implementer, "shell", unread), null);
});

test("floq role / floq models show the resolved ids", () => {
  const catalogs = { claude: entries(CLAUDE), codex: entries(CODEX), opencode: entries(FREE) };
  assert.ok(describeRole(getAgentRole("implementer")!, catalogs).includes("Recommended model (pass --model): claude: sonnet, codex: gpt-6-luna, opencode: opencode/deepseek-v4.1-flash-free"));
  assert.match(describeRole(getAgentRole("planner")!, catalogs), /opencode: CLI default/);
  const marked = markRecommended(catalogs);
  assert.deepEqual(marked.codex.find((m) => m.id === "gpt-6-luna")?.recommendedFor, ["implementer", "tester"]);
  assert.equal(marked.codex.find((m) => m.id === "gpt-6-sol")?.recommendedFor, undefined);
});
